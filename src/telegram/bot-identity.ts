import type { AbortSignal } from 'abort-controller';
import { GrammyError, HttpError } from 'grammy';
import type { TelegramApi } from './polling.ts';
import { readNetworkFailure, waitForTelegramRetry } from './request-failure.ts';

const GET_ME_RETRY_DELAY_MS = 250;
const TRANSIENT_NETWORK_CODES = new Set(['EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT']);

export function classifyGetMeFailure(error: unknown) {
  if (error instanceof GrammyError) return 'api-rejected';
  if (!(error instanceof HttpError)) return 'unexpected';
  const code = readNetworkFailure(error)?.code;
  if (code && TRANSIENT_NETWORK_CODES.has(code)) return 'transport-transient';
  return 'transport-unclassified';
}

export async function readBotIdentity(api: TelegramApi, signal: AbortSignal) {
  if (signal.aborted) throw new Error('Bot identity read cancelled');
  try {
    return await api.getMe(signal);
  } catch (error) {
    if (signal.aborted || classifyGetMeFailure(error) !== 'transport-transient') throw error;
  }

  await waitForTelegramRetry(GET_ME_RETRY_DELAY_MS, signal);
  if (signal.aborted) throw new Error('Bot identity read cancelled');
  return api.getMe(signal);
}
