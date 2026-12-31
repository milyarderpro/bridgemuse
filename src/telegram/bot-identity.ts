import { setTimeout as delay } from 'node:timers/promises';
import type { AbortSignal } from 'abort-controller';
import { GrammyError, HttpError } from 'grammy';
import type { TelegramApi } from './polling.ts';

const GET_ME_RETRY_DELAY_MS = 250;
const TRANSIENT_NETWORK_CODES = new Set(['EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT']);

export function classifyGetMeFailure(error: unknown) {
  if (error instanceof GrammyError) return 'api-rejected';
  if (!(error instanceof HttpError)) return 'unexpected';
  const cause = error.error;
  const networkError = cause instanceof Error && !('code' in cause) ? cause.cause : cause;
  if (networkError instanceof Error && 'code' in networkError && typeof networkError.code === 'string' &&
      TRANSIENT_NETWORK_CODES.has(networkError.code)) return 'transport-transient';
  return 'transport-unclassified';
}

export async function readBotIdentity(api: TelegramApi, signal: AbortSignal) {
  if (signal.aborted) throw new Error('Bot identity read cancelled');
  try {
    return await api.getMe(signal);
  } catch (error) {
    if (signal.aborted || classifyGetMeFailure(error) !== 'transport-transient') throw error;
  }

  // grammY uses abort-controller; Node's promise timer uses the native signal.
  const timer = new globalThis.AbortController();
  const cancel = () => timer.abort();
  signal.addEventListener('abort', cancel);
  try {
    if (signal.aborted) cancel();
    await delay(GET_ME_RETRY_DELAY_MS, undefined, { signal: timer.signal });
  } finally {
    signal.removeEventListener('abort', cancel);
  }
  if (signal.aborted) throw new Error('Bot identity read cancelled');
  return api.getMe(signal);
}
