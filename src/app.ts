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
import { classifyGetMeFailure, readBotIdentity } from './telegram/bot-identity.ts';

type PreflightMode = boolean | 'check';

export async function runApp(signal: AbortSignal, {
  readConfig = readTelegramConfig,
  transport = (token: string): TelegramApi => new Api(token),
  openStore = openBridgeStore,
  workspace = createManagedChat,
  report = console.error,
  timing = false,
  preflight = false,
}: {
  readConfig?: typeof readTelegramConfig;
  transport?: (token: string) => TelegramApi;
  openStore?: typeof openBridgeStore;
  workspace?: typeof createManagedChat;
  report?: (line: string) => void;
  timing?: boolean;
  preflight?: PreflightMode;
} = {}): Promise<number> {
  const checkOnly = preflight === 'check';
  let stage: 'config' | 'transport' | 'getMe' | 'identity' | 'workspace' | 'service' = 'config';
  try {
    if (signal.aborted) throw new Error('Startup cancelled');
    const config = readConfig();
    stage = 'transport';
    const api = transport(config.token);
    stage = 'getMe';
    const bot = await readBotIdentity(api, signal);
    stage = 'identity';
    if (bot.is_bot !== true || !Number.isSafeInteger(bot.id) || String(bot.id) !== config.binding.botId) {
      throw new Error('Bot mismatch');
    }
    if (signal.aborted) {
      if (checkOnly) report('BridgeMuse preflight: cancelled.');
      return checkOnly ? 1 : 0;
    }
    async function notify(text: string) {
      await api.sendMessage(config.ownerTelegramUserId, text);
    }
    let preflighting = Boolean(preflight);
    stage = 'workspace';
    const muse = workspace(config.binding, async () => {
      if (!preflighting) await notify('BridgeMuse: silakan login manual di profil 01.');
    }, preflight ? stage => {
      if (preflighting) report(`BridgeMuse preflight: stage ${stage}.`);
    } : undefined, reason => report(`BridgeMuse: Muse Send (${reason}).`), checkOnly);
    async function checkWorkspace() {
      report('BridgeMuse preflight: bot verified; preparing workspace.');
      try {
        const status = await muse.prepare(true);
        if (!signal.aborted) {
          report(`BridgeMuse preflight: UI ${status}.`);
          return status === 'ready';
        }
      } catch (error) {
        if (!signal.aborted) {
          report(error instanceof WorkspaceBlocked ? `BridgeMuse preflight: blocked (${error.reason}).` :
            'BridgeMuse preflight: workspace unavailable.');
        }
      }
      return false;
    }
    if (checkOnly) {
      const ready = await checkWorkspace();
      if (signal.aborted) report('BridgeMuse preflight: cancelled.');
      let cleaned = false;
      try {
        if (!ready || !muse.closePreflight) throw new Error('Guarded close unavailable');
        await muse.closePreflight();
        cleaned = true;
        report('BridgeMuse preflight cleanup: normal close verified.');
      } catch {
        report('BridgeMuse preflight cleanup: normal close held or unconfirmed.');
      } finally {
        try {
          await muse.disconnect();
        } catch {
          cleaned = false;
          report('BridgeMuse preflight cleanup: disconnect failed.');
        }
      }
      return ready && cleaned && !signal.aborted ? 0 : 1;
    }
    try {
      if (preflight) {
        const ready = await checkWorkspace();
        if (signal.aborted) return 0;
        if (!ready) return 1;
        preflighting = false;
      }
      stage = 'service';
      const path = fileURLToPath(new URL('../storage/private/bridge.sqlite', import.meta.url));
      using store = openStore(path, config.access);
      const send = generalSender(api, String(bot.id), config.ownerTelegramUserId);
      const worker = new globalThis.AbortController();
      const stopping = () => worker.abort();
      signal.addEventListener('abort', stopping);
      const messaging = createMessaging({ store, access: config.access, muse, notify, send, signal: worker.signal, report,
        timing: timing ? (stage, start) => report(`BridgeMuse timing: ${stage} ${(performance.now() - start).toFixed(1)} ms`) : undefined });
      try {
        await messaging.prepareToPoll({ kind: 'telegram', botId: String(bot.id), senderUserId: config.ownerTelegramUserId,
          chatId: config.ownerTelegramUserId, chatType: 'private', location: { kind: 'main' } });
        if (signal.aborted) return 0;
        if (preflight) report('BridgeMuse preflight: ready to poll.');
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
  } catch (error) {
    if (signal.aborted) {
      if (checkOnly) report('BridgeMuse preflight: cancelled.');
      return checkOnly ? 1 : 0;
    }
    const category = stage === 'getMe' ? classifyGetMeFailure(error) :
      stage === 'identity' ? 'mismatch' : 'unavailable';
    report(`${preflight ? 'BridgeMuse preflight' : 'BridgeMuse'}: ${stage} (${category}).`);
    return 1;
  }
}

if (import.meta.main) {
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const preflight = process.env.BRIDGEMUSE_PREFLIGHT;
  process.exitCode = await runApp(shutdown.signal, { preflight: preflight === 'check' ? 'check' : preflight === '1',
    timing: process.env.BRIDGEMUSE_TIMING === '1' });
}
