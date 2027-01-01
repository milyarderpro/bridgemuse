import type { TelegramPrincipal } from '../database/conversation-routes.ts';

export interface GeneralText {
  principal: TelegramPrincipal;
  updateId: number;
  messageId: number;
  text: string;
  replyToMessageId?: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function readGeneralText(botId: string, update: unknown): GeneralText | undefined {
  if (!isObject(update) || Object.keys(update).length !== 2 || !positiveId(update.update_id) ||
      !isObject(update.message)) return;
  const message = update.message;
  const { from, chat, text, entities } = message;
  if (!isObject(from) || from.is_bot !== false || !positiveId(from.id) || !isObject(chat) ||
      chat.type !== 'private' || chat.id !== from.id || !positiveId(message.message_id) ||
      'sender_chat' in message || 'via_bot' in message || 'business_connection_id' in message ||
      'message_thread_id' in message || 'is_topic_message' in message || 'direct_messages_topic' in message ||
      'edit_date' in message || typeof text !== 'string' || !text.trim() || text.trimStart().startsWith('/')) return;
  if (entities !== undefined && (!Array.isArray(entities) || entities.some(entity =>
    !isObject(entity) || entity.type === 'bot_command'))) return;
  const parent = message.reply_to_message;
  const replyToMessageId = !('external_reply' in message) && isObject(parent) && isObject(parent.chat) &&
    parent.chat.id === chat.id && parent.chat.type === 'private' && positiveId(parent.message_id) &&
    parent.message_id < message.message_id && !('message_thread_id' in parent) && !('is_topic_message' in parent) &&
    !('direct_messages_topic' in parent) && !('business_connection_id' in parent) ? parent.message_id : undefined;
  return {
    updateId: update.update_id, messageId: message.message_id, text,
    ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
    principal: { kind: 'telegram', botId, senderUserId: String(from.id), chatId: String(chat.id),
      chatType: chat.type, location: { kind: 'main' } },
  };
}
