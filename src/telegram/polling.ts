import { setTimeout as delay } from 'node:timers/promises';
import { HttpError, type Api } from 'grammy';
import type { AbortSignal } from 'abort-controller';
import type { Update } from 'grammy/types';

export interface TelegramApi extends Pick<Api, 'getUpdates'> {
  getMe(signal: AbortSignal): Promise<{ id: number; is_bot: boolean }>;
  sendMessage(chatId: string, text: string, options?: { link_preview_options: { is_disabled: boolean } }):
    Promise<{ message_id: number; chat: { id: number; type: string } }>;
  editMessageText?: Api['editMessageText'];
  deleteMessage?: Api['deleteMessage'];
}

/** Advance the offset only after the receiver has persisted its decision. */
export async function pollTelegram(api: TelegramApi, signal: AbortSignal,
  receive: (update: Update) => Promise<void>): Promise<void> {
  let offset = 0;
  let failures = 0;
  while (!signal.aborted) {
    let updates: Update[];
    try {
      updates = await api.getUpdates({ offset, timeout: 25, allowed_updates: ['message'] }, signal);
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof HttpError) || failures >= 2) throw error;
      failures++;
      await delay(failures * 250);
      continue;
    }
    failures = 0;
    for (const update of updates) {
      if (signal.aborted) return;
      await receive(update);
      offset = update.update_id + 1;
    }
  }
}
