import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import type { GeneralRejectionNotice } from '../../database/tasks.ts';
import { isTelegramSendRejection, telegramDeliveryRetryDelayMs } from '../../telegram/delivery.ts';
import type { BridgeStore } from './general.ts';
import { waitForDeliveryRetry } from './text-delivery.ts';

const MUSE_NOT_READY = '⚠️ Muse not ready. Silakan coba lagi nanti.';
const MAX_NOTICE_ATTEMPTS = 2;
const MAX_NOTICE_RETRY_WAIT_MS = 30_000;

export async function deliverRejectionNotice({ store, notify, signal, report }: {
  store: BridgeStore;
  notify(text: string): Promise<string | void>;
  signal: AbortSignal;
  report(code: string): void;
}, principal: TelegramPrincipal, notice: GeneralRejectionNotice) {
  function hold(reason: string): never {
    report(`messaging: rejection notice ${reason}`);
    throw new Error('Rejection notice held');
  }

  while (!signal.aborted) {
    const { state, attempts, retryAtMs } = store.readGeneralRejectionNotice(principal, notice);
    if (state === 'confirmed') return;
    // The rejection is durable. Only this notice is held, not the Telegram queue.
    if (state === 'in-flight') return report('messaging: rejection notice unconfirmed');
    if (state === 'rejected' || attempts >= MAX_NOTICE_ATTEMPTS) hold('rejected');
    const nowMs = Date.now();
    if (retryAtMs !== undefined && retryAtMs > nowMs) {
      if (retryAtMs - nowMs > MAX_NOTICE_RETRY_WAIT_MS) hold('retry pending');
      await waitForDeliveryRetry(BigInt(retryAtMs), signal);
      continue;
    }
    // A crash after this claim is indistinguishable from losing the Bot API response.
    if (!store.claimGeneralRejectionNotice(principal, notice, attempts, nowMs)) hold('claim changed');
    const attempt = attempts + 1;
    if (signal.aborted) {
      // Only the live claimant knows it stopped before calling Telegram.
      store.finishGeneralRejectionNotice(principal, notice, attempt, 'skipped');
      return;
    }
    try {
      const receipt = await notify(MUSE_NOT_READY);
      if (!receipt) return report('messaging: rejection notice unconfirmed');
    } catch (error) {
      const delayMs = telegramDeliveryRetryDelayMs(error);
      if (delayMs !== undefined) {
        const retryAtMs = Number(BigInt(Date.now()) + delayMs);
        if (attempt < MAX_NOTICE_ATTEMPTS && Number.isSafeInteger(retryAtMs)) {
          store.finishGeneralRejectionNotice(principal, notice, attempt, { retryAtMs });
          continue;
        }
      } else if (!isTelegramSendRejection(error)) {
        return report('messaging: rejection notice unconfirmed');
      }
      store.finishGeneralRejectionNotice(principal, notice, attempt, 'rejected');
      hold('rejected');
    }
    store.finishGeneralRejectionNotice(principal, notice, attempt, 'confirmed');
    return;
  }
}
