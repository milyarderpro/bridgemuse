import { GrammyError, HttpError } from 'grammy';
import type { Task } from '../database/tasks.ts';
import type { TelegramApi } from './polling.ts';

export type TextPartChange = { kind: 'edit'; messageId: string } | { kind: 'delete'; messageId: string };

type DeliveryFailureCode = 'destination-mismatch' | 'mapping-invalid' | 'api-rejected' | 'transport-unconfirmed' |
  'receipt-invalid' | 'unexpected';

export class TelegramDeliveryFailure extends Error {
  readonly code: DeliveryFailureCode;
  readonly apiCode?: number;

  constructor(code: DeliveryFailureCode, apiCode?: number) {
    super(`Telegram delivery ${code}`);
    this.code = code;
    if (apiCode !== undefined) this.apiCode = apiCode;
  }
}

/** The Bot API explicitly rejected the request before applying it. */
export class TelegramRateLimited extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('Telegram rate limited');
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function generalSender(api: TelegramApi, botId: string, ownerId: string) {
  return async (destination: Task['destination'], text: string, change?: TextPartChange) => {
    if (destination.kind !== 'telegram' || destination.botId !== botId || destination.chatId !== ownerId ||
        destination.location.kind !== 'main') throw new TelegramDeliveryFailure('destination-mismatch');
    const { chatId } = destination;
    const options = { link_preview_options: { is_disabled: true } };
    const messageId = Number(change?.messageId);
    if (change && (!Number.isSafeInteger(messageId) || messageId <= 0 || String(messageId) !== change.messageId)) {
      throw new TelegramDeliveryFailure('mapping-invalid');
    }
    try {
      if (change?.kind === 'delete') {
        if (await api.deleteMessage?.(chatId, messageId) === true) return change.messageId;
        throw new TelegramDeliveryFailure('receipt-invalid');
      }
      const sent = change ? await api.editMessageText?.(chatId, messageId, text, options) :
        await api.sendMessage(chatId, text, options);
      if (!sent || sent === true || !Number.isSafeInteger(sent.message_id) || sent.message_id <= 0 || sent.chat?.type !== 'private' ||
          String(sent.chat.id) !== chatId || (change && sent.message_id !== messageId)) {
        throw new TelegramDeliveryFailure('receipt-invalid');
      }
      return String(sent.message_id);
    } catch (error) {
      if (error instanceof GrammyError && error.error_code === 429) {
        const seconds = error.parameters?.retry_after;
        if (typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0) {
          throw new TelegramRateLimited(seconds);
        }
      }
      if (error instanceof TelegramDeliveryFailure) throw error;
      if (error instanceof GrammyError) {
        const code = /^(4|5)\d\d$/u.test(String(error.error_code)) ? error.error_code : undefined;
        throw new TelegramDeliveryFailure('api-rejected', code);
      }
      if (error instanceof HttpError) throw new TelegramDeliveryFailure('transport-unconfirmed');
      throw new TelegramDeliveryFailure('unexpected');
    }
  };
}
