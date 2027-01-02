import { GrammyError, HttpError } from 'grammy';
import type { Task } from '../database/tasks.ts';
import type { TelegramApi } from './polling.ts';
import { readNetworkFailure, retryAfterSeconds } from './request-failure.ts';

const TRANSIENT_CONNECT_CODES = new Set(['ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNRESET']);

export type TextPartChange = { kind: 'edit'; messageId: string } | { kind: 'delete'; messageId: string };

type DeliveryFailureCode = 'destination-mismatch' | 'mapping-invalid' | 'api-rejected' | 'transport-before-send' | 'transport-unconfirmed' |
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

export function telegramDeliveryRetryDelayMs(error: unknown): bigint | undefined {
  if (error instanceof TelegramRateLimited) return BigInt(error.retryAfterSeconds) * 1_000n;
  if (error instanceof TelegramDeliveryFailure && error.code === 'transport-before-send') return 250n;
}

export function isTelegramSendRejection(error: unknown) {
  return error instanceof TelegramRateLimited || (error instanceof TelegramDeliveryFailure && error.code === 'api-rejected' &&
    (error.apiCode === 400 || error.apiCode === 401 || error.apiCode === 403 || error.apiCode === 404 || error.apiCode === 429));
}

function privateReceipt(sent: Awaited<ReturnType<TelegramApi['sendMessage']>> | true | undefined, chatId: string) {
  if (!sent || sent === true || !Number.isSafeInteger(sent.message_id) || sent.message_id <= 0 || sent.chat?.type !== 'private' ||
      String(sent.chat.id) !== chatId) throw new TelegramDeliveryFailure('receipt-invalid');
  return String(sent.message_id);
}

export function generalNotifier(api: TelegramApi, ownerId: string) {
  return (text: string) => verifyDelivery(async () => privateReceipt(await api.sendMessage(ownerId, text), ownerId));
}

async function verifyDelivery(send: () => Promise<string>): Promise<string> {
  try {
    return await send();
  } catch (error) {
    const retryAfter = retryAfterSeconds(error);
    if (retryAfter !== undefined) throw new TelegramRateLimited(retryAfter);
    if (error instanceof TelegramDeliveryFailure) throw error;
    if (error instanceof GrammyError) {
      const code = /^(4|5)\d\d$/u.test(String(error.error_code)) ? error.error_code : undefined;
      throw new TelegramDeliveryFailure('api-rejected', code);
    }
    if (error instanceof HttpError) {
      // The real client does not follow redirects. DNS temporary failure or connection
      // refusal cannot have sent the request. node-fetch drops the syscall, so a bare
      // ETIMEDOUT or ECONNRESET cannot rule out a lost response instead.
      const failure = readNetworkFailure(error);
      const beforeSend = failure && (failure.code === 'EAI_AGAIN' || failure.code === 'ECONNREFUSED' ||
        (failure.syscall === 'connect' && TRANSIENT_CONNECT_CODES.has(failure.code)));
      throw new TelegramDeliveryFailure(beforeSend ? 'transport-before-send' : 'transport-unconfirmed');
    }
    throw new TelegramDeliveryFailure('unexpected');
  }
}

export function generalSender(api: TelegramApi, botId: string, ownerId: string) {
  return async (destination: Task['destination'], text: string, change?: TextPartChange, replyToMessageId?: number) => {
    if (destination.kind !== 'telegram' || destination.botId !== botId || destination.chatId !== ownerId ||
        destination.location.kind !== 'main') throw new TelegramDeliveryFailure('destination-mismatch');
    const { chatId } = destination;
    const options = { link_preview_options: { is_disabled: true } };
    const messageId = Number(change?.messageId);
    if (replyToMessageId !== undefined && (change || !Number.isSafeInteger(replyToMessageId) || replyToMessageId <= 0)) {
      throw new TelegramDeliveryFailure('mapping-invalid');
    }
    if (change && (!Number.isSafeInteger(messageId) || messageId <= 0 || String(messageId) !== change.messageId)) {
      throw new TelegramDeliveryFailure('mapping-invalid');
    }
    return verifyDelivery(async () => {
      if (change?.kind === 'delete') {
        if (await api.deleteMessage?.(chatId, messageId) === true) return change.messageId;
        throw new TelegramDeliveryFailure('receipt-invalid');
      }
      const sent = change ? await api.editMessageText?.(chatId, messageId, text, options) :
        await api.sendMessage(chatId, text, replyToMessageId === undefined ? options : { ...options,
          reply_parameters: { message_id: replyToMessageId, allow_sending_without_reply: false } });
      const receipt = privateReceipt(sent, chatId);
      if (change && receipt !== change.messageId) {
        throw new TelegramDeliveryFailure('receipt-invalid');
      }
      return receipt;
    });
  };
}
