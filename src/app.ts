import { fileURLToPath } from 'node:url';
import { Api } from 'grammy';
import { AbortController, type AbortSignal } from 'abort-controller';
import { readTelegramConfig } from './config/telegram.ts';
import { openBridgeStore } from './database/bridge-store.ts';
import { createMessaging } from './features/messaging/service.ts';
import { WorkspaceBlocked } from './muse/main-chat.ts';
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
  preflight = false,
} = {}): Promise<number> {
  try {
    const config = readConfig();
    const api = transport(config.token);
    const bot = await api.getMe(signal);
    if (bot.is_bot !== true || !Number.isSafeInteger(bot.id) || String(bot.id) !== config.binding.botId) {
      throw new Error('Bot mismatch');
    }
    if (signal.aborted) return 0;
    async function notify(text: string) {
      await api.sendMessage(config.ownerTelegramUserId, text);
    }
    let preflighting = preflight;
    const muse = workspace(config.binding, async () => {
      if (!preflighting) await notify('BridgeMuse: silakan login manual di profil 01.');
    }, preflight ? stage => {
      if (preflighting) report(`BridgeMuse preflight: stage ${stage}.`);
    } : undefined, reason => report(`BridgeMuse: Muse Send (${reason}).`));
    try {
      if (preflight) {
        report('BridgeMuse preflight: bot verified; preparing workspace.');
        try {
          const status = await muse.prepare(true);
          if (signal.aborted) return 0;
          report(`BridgeMuse preflight: UI ${status}.`);
          if (status !== 'ready') return 1;
        } catch (error) {
          if (signal.aborted) return 0;
          report(error instanceof WorkspaceBlocked ? `BridgeMuse preflight: blocked (${error.reason}).` :
            'BridgeMuse preflight: workspace unavailable.');
          return 1;
        }
        preflighting = false;
      }
      const path = fileURLToPath(new URL('../storage/private/bridge.sqlite', import.meta.url));
      using store = openStore(path, config.access);
      const send = generalSender(api, String(bot.id), config.ownerTelegramUserId);
      const worker = new globalThis.AbortController();
      const stopping = () => worker.abort();
      signal.addEventListener('abort', stopping);
      const messaging = createMessaging({ store, access: config.access, muse, notify, send, signal: worker.signal, report });
      try {
        if (preflight) report('BridgeMuse preflight: ready to poll.');
        messaging.recoverAtStartup({ kind: 'telegram', botId: String(bot.id), senderUserId: config.ownerTelegramUserId,
          chatId: config.ownerTelegramUserId, chatType: 'private', location: { kind: 'main' } });
        await pollTelegram(api, signal, async update => {
          const input = readGeneralText(String(bot.id), update);
          if (input) await messaging.receive(input);
        });
      } finally {
        signal.removeEventListener('abort', stopping);
        worker.abort();
        await messaging.drain();
      }
    } finally {
      await muse.disconnect();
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
  process.exitCode = await runApp(shutdown.signal, { preflight: process.env.BRIDGEMUSE_PREFLIGHT === '1' });
}
