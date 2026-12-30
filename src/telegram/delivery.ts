import type { Task } from '../database/tasks.ts';
import type { TelegramApi } from './polling.ts';

export function generalSender(api: TelegramApi, botId: string, ownerId: string) {
  return async (destination: Task['destination'], text: string) => {
    if (destination.kind !== 'telegram' || destination.botId !== botId || destination.chatId !== ownerId ||
        destination.location.kind !== 'main') throw new Error('General destination mismatch');
    const sent = await api.sendMessage(destination.chatId, text, { link_preview_options: { is_disabled: true } });
    if (!Number.isSafeInteger(sent.message_id) || sent.message_id <= 0 || sent.chat.type !== 'private' ||
        String(sent.chat.id) !== destination.chatId) throw new Error('General delivery unconfirmed');
    return String(sent.message_id);
  };
}
