import { fileURLToPath } from 'node:url';
import { Api } from 'grammy';
import { AbortController, type AbortSignal } from 'abort-controller';
import { readTelegramConfig } from './config/telegram.ts';
import { openBridgeStore } from './database/bridge-store.ts';
import { createMessaging } from './features/messaging/service.ts';
import { createManagedChat } from './muse/managed-chat.ts';
import { readGeneralText } from './telegram/general.ts';
import { generalSender } from './telegram/delivery.ts';
import { pollTelegram, type TelegramApi } from './telegram/polling.ts';

export async function runApp(signal: AbortSignal, {
  readConfig = readTelegramConfig,
  transport = (token: string): TelegramApi => new Api(token),
  openStore = openBridgeStore,
  workspace = createManagedChat,
  report = console.error,
} = {}): Promise<number> {
  try {
    const config = readConfig();
    const api = transport(config.token);
    const bot = await api.getMe(signal);
    if (bot.is_bot !== true || !Number.isSafeInteger(bot.id) || String(bot.id) !== config.binding.botId) {
      throw new Error('Bot mismatch');
    }
    const path = fileURLToPath(new URL('../storage/private/bridge.sqlite', import.meta.url));
    using store = openStore(path, config.access);
    async function notify(text: string) {
      await api.sendMessage(config.ownerTelegramUserId, text);
    }
    const muse = workspace(config.binding, () => notify('BridgeMuse: silakan login manual di profil 01.'));
    const send = generalSender(api, String(bot.id), config.ownerTelegramUserId);
    const worker = new AbortController();
    const stopping = () => worker.abort();
    signal.addEventListener('abort', stopping);
    const messaging = createMessaging({ store, access: config.access, muse, notify, send, signal: worker.signal, report });
    try {
      await pollTelegram(api, signal, async update => {
        const input = readGeneralText(String(bot.id), update);
        if (input) await messaging.receive(input);
      });
    } finally {
      signal.removeEventListener('abort', stopping);
      worker.abort();
      try {
        await messaging.drain();
      } finally {
        await muse.disconnect();
      }
    }
    return 0;
  } catch {
    if (signal.aborted) return 0;
    report('BridgeMuse: configuration or service unavailable.');
    return 1;
  }
}

if (import.meta.main) {
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.exitCode = await runApp(shutdown.signal);
}
