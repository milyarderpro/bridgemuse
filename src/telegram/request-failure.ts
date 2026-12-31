import { setTimeout as delay } from 'node:timers/promises';
import type { AbortSignal } from 'abort-controller';
import { GrammyError, HttpError } from 'grammy';

export function readNetworkFailure(error: unknown) {
  if (!(error instanceof HttpError)) return;
  const cause = error.error;
  const networkError = cause instanceof Error && !('code' in cause) ? cause.cause : cause;
  if (networkError instanceof Error && 'code' in networkError && typeof networkError.code === 'string') {
    return { code: networkError.code, syscall: 'syscall' in networkError ? networkError.syscall : undefined };
  }
}

export function retryAfterSeconds(error: unknown) {
  if (!(error instanceof GrammyError) || error.error_code !== 429) return;
  const seconds = error.parameters.retry_after;
  if (typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0) return seconds;
}

export async function waitForTelegramRetry(waitMs: number, signal: AbortSignal) {
  // grammY uses abort-controller; Node's promise timer uses the native signal.
  const timer = new globalThis.AbortController();
  const cancel = () => timer.abort();
  signal.addEventListener('abort', cancel);
  try {
    if (signal.aborted) cancel();
    await delay(waitMs, undefined, { signal: timer.signal });
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
