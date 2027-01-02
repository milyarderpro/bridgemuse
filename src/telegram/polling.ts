import { GrammyError, HttpError, type Api } from 'grammy';
import type { AbortSignal } from 'abort-controller';
import type { Update } from 'grammy/types';
import { retryAfterSeconds, waitForTelegramRetry } from './request-failure.ts';

const MAX_POLL_RETRIES = 2;
const MAX_POLL_RETRY_DELAY_MS = 30_000;
const STARTUP_BATCH_SIZE = 10;
const MAX_STARTUP_BATCHES = 4;

class StartupBacklogRemaining extends Error {}
class InvalidUpdateBatch extends Error {}

export interface TelegramApi extends Pick<Api, 'getUpdates'> {
  getMe(signal: AbortSignal): Promise<{ id: number; is_bot: boolean }>;
  sendMessage(chatId: string, text: string, options?: {
    link_preview_options: { is_disabled: boolean }; reply_parameters?: { message_id: number; allow_sending_without_reply: false };
  }):
    Promise<{ message_id: number; chat: { id: number; type: string } }>;
  editMessageText?: Api['editMessageText'];
  deleteMessage?: Api['deleteMessage'];
  sendChatAction?: Api['sendChatAction'];
}

export function classifyPollingFailure(error: unknown) {
  if (error instanceof StartupBacklogRemaining) return 'startup-backlog-remaining';
  if (error instanceof InvalidUpdateBatch) return 'invalid-update-batch';
  if (error instanceof HttpError) return 'transport';
  if (!(error instanceof GrammyError)) return 'unexpected';
  if (error.error_code === 429) return 'rate-limited';
  if (error.error_code === 409) return 'conflict';
  if (error.error_code >= 500 && error.error_code < 600) return 'telegram-unavailable';
  return 'api-rejected';
}

function nextBatchOffset(updates: unknown, offset: number): number {
  if (!Array.isArray(updates)) throw new InvalidUpdateBatch();
  let nextOffset = offset;
  for (const update of updates) {
    if (!update || typeof update !== 'object' || Array.isArray(update) || !('update_id' in update)) {
      throw new InvalidUpdateBatch();
    }
    const id: unknown = update.update_id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(id + 1)) {
      throw new InvalidUpdateBatch();
    }
    nextOffset = Math.max(nextOffset, id + 1);
  }
  return nextOffset;
}

/** Validate the entire batch first, and acknowledge it only after every decision is durable. */
export async function pollTelegram(api: TelegramApi, signal: AbortSignal,
  receive: (update: Update, isStartupBacklog: boolean) => Promise<void>, onAdmissionReady?: () => void): Promise<void> {
  let offset = 0;
  let failures = 0;
  let isCatchingUp = true;
  let startupBatches = 0;
  while (!signal.aborted) {
    let updates: Update[];
    try {
      updates = await api.getUpdates({ offset, timeout: isCatchingUp ? 0 : 25,
        ...(isCatchingUp && { limit: STARTUP_BATCH_SIZE }), allowed_updates: ['message', 'edited_message'] }, signal);
    } catch (error) {
      if (signal.aborted) return;
      if (failures >= MAX_POLL_RETRIES) throw error;
      const transient = error instanceof HttpError ||
        (error instanceof GrammyError && error.error_code >= 500 && error.error_code < 600);
      const retryAfter = retryAfterSeconds(error);
      if (!transient && retryAfter === undefined) throw error;
      const waitMs = retryAfter === undefined ? (failures + 1) * 250 : retryAfter * 1_000;
      // Stop rather than retry earlier than Telegram allows.
      if (waitMs > MAX_POLL_RETRY_DELAY_MS) throw error;
      failures++;
      await waitForTelegramRetry(waitMs, signal);
      continue;
    }
    failures = 0;
    if (signal.aborted) return;
    const nextOffset = nextBatchOffset(updates, offset);
    if (isCatchingUp && updates.length === 0) {
      // Only a successful empty response at the current offset establishes the admission boundary.
      isCatchingUp = false;
      onAdmissionReady?.();
    } else if (isCatchingUp) {
      if (startupBatches >= MAX_STARTUP_BATCHES) throw new StartupBacklogRemaining();
      startupBatches++;
    }
    for (const update of updates) {
      if (signal.aborted) return;
      await receive(update, isCatchingUp);
    }
    offset = nextOffset;
  }
}
