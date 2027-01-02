import { fileURLToPath } from 'node:url';
import { Agent } from 'node:https';
import { Api } from 'grammy';
import { AbortController, type AbortSignal } from 'abort-controller';
import type { WorkspaceStage } from './browser/local-browser-platform.ts';
import { ControllerAlreadyRunning, lockBridgeController } from './browser/linux-controller-lock.ts';
import { readTelegramConfig } from './config/telegram.ts';
import { openBridgeStore } from './database/bridge-store.ts';
import { createMessaging } from './features/messaging/service.ts';
import { WorkspaceBlocked } from './muse/main-chat.ts';
import { createManagedChat } from './muse/managed-chat.ts';
import { readGeneralUpdate } from './telegram/general.ts';
import { generalSender } from './telegram/delivery.ts';
import { classifyPollingFailure, pollTelegram, type TelegramApi } from './telegram/polling.ts';
import { classifyGetMeFailure, readBotIdentity } from './telegram/bot-identity.ts';

type PreflightMode = boolean | 'check';
const TELEGRAM_CLOCK_SKEW_MS = 1_000;

export async function runApp(signal: AbortSignal, {
  readConfig = readTelegramConfig,
  transport,
  openStore = openBridgeStore,
  workspace = createManagedChat,
  report = console.error,
  timing = false,
  preflight = false,
  acquireController = workspace === createManagedChat ? lockBridgeController : undefined,
}: {
  readConfig?: typeof readTelegramConfig;
  transport?: (token: string) => TelegramApi;
  openStore?: typeof openBridgeStore;
  workspace?: typeof createManagedChat;
  report?: (line: string) => void;
  timing?: boolean;
  preflight?: PreflightMode;
  acquireController?: () => Disposable;
} = {}): Promise<number> {
  const checkOnly = preflight === 'check';
  let telegramAgent: Agent | undefined;
  let workspaceStage: WorkspaceStage | undefined;
  let stage: 'config' | 'transport' | 'getMe' | 'identity' | 'controller' | 'workspace' | 'store' |
    'polling' | 'receive' | 'worker-drain' | 'disconnect' = 'config';
  try {
    if (signal.aborted) throw new Error('Startup cancelled');
    const config = readConfig();
    stage = 'transport';
    if (!transport) telegramAgent = new Agent({ family: 4, keepAlive: true });
    const api = transport ? transport(config.token) : new Api(config.token, {
      baseFetchConfig: { agent: telegramAgent, redirect: 'error' },
    });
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
    stage = 'controller';
    using controller = acquireController?.();
    let preflighting = Boolean(preflight);
    stage = 'workspace';
    const muse = workspace(config.binding, async () => {
      if (stage !== 'workspace' && !preflighting) await notify('BridgeMuse: silakan login manual di profil 01.');
    }, stage => {
      workspaceStage = stage;
      if (preflighting) report(`BridgeMuse preflight: stage ${stage}.`);
      else if (stage === 'startup-reconnect-verified') report(`BridgeMuse: stage ${stage}.`);
    }, reason => report(`BridgeMuse: Muse Send (${reason}).`), checkOnly);
    async function checkWorkspace(onBlocked?: (error: unknown) => void) {
      report('BridgeMuse preflight: bot verified; preparing workspace.');
      try {
        const status = await muse.prepare(true);
        if (!signal.aborted) {
          report(`BridgeMuse preflight: UI ${status}.`);
          return status === 'ready';
        }
      } catch (error) {
        if (!signal.aborted) {
          onBlocked?.(error);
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
      stage = 'store';
      const path = fileURLToPath(new URL('../storage/private/bridge.sqlite', import.meta.url));
      using store = openStore(path, config.access);
      const send = generalSender(api, String(bot.id), config.ownerTelegramUserId);
      const worker = new globalThis.AbortController();
      const stopping = () => worker.abort();
      signal.addEventListener('abort', stopping);
      const messaging = createMessaging({ store, access: config.access, muse, notify, send, signal: worker.signal, report,
        typing: api.sendChatAction && (async (destination, signal) => {
          if (destination.kind !== 'telegram' || destination.botId !== String(bot.id) ||
              destination.chatId !== config.ownerTelegramUserId || destination.location.kind !== 'main' || signal.aborted) return;
          const request = new AbortController();
          const stopTyping = () => request.abort();
          signal.addEventListener('abort', stopTyping, { once: true });
          try {
            await api.sendChatAction?.(destination.chatId, 'typing', undefined, request.signal);
          } finally {
            signal.removeEventListener('abort', stopTyping);
          }
        }),
        timing: timing ? (stage, start) => report(`BridgeMuse timing: ${stage} ${(performance.now() - start).toFixed(1)} ms`) : undefined });
      let checkingWorkspace = Boolean(preflight || muse.reconnectAtStartup);
      const startup = (async () => {
        try {
          if (preflight) await checkWorkspace(messaging.noteWorkspaceBlock);
          else if (muse.reconnectAtStartup) await muse.reconnectAtStartup();
        } catch (error) {
          if (!signal.aborted) {
            messaging.noteWorkspaceBlock(error);
            report(`BridgeMuse: workspace (${workspaceStage ?? (error instanceof WorkspaceBlocked ? error.reason : 'unavailable')}).`);
          }
        } finally {
          checkingWorkspace = false;
          preflighting = false;
        }
        if (!worker.signal.aborted) {
          await messaging.prepareToPoll({ kind: 'telegram', botId: String(bot.id), senderUserId: config.ownerTelegramUserId,
            chatId: config.ownerTelegramUserId, chatType: 'private', location: { kind: 'main' } }, preflight);
        }
      })().catch(() => { if (!worker.signal.aborted) report('BridgeMuse: startup-recovery (unavailable).'); });
      try {
        stage = 'polling';
        if (preflight) report('BridgeMuse preflight: ready to poll.');
        // Only the authenticated, exclusive receiver establishes the cutoff. Keep it across long polls
        // and retries, excluding seconds that could contain pre-admission traffic with modest clock skew.
        const firstOnlineSecond = Math.ceil((Date.now() + TELEGRAM_CLOCK_SKEW_MS) / 1_000);
        await pollTelegram(api, signal, async update => {
          stage = 'receive';
          const general = readGeneralUpdate(String(bot.id), update, firstOnlineSecond);
          if (general?.isEdit) await messaging.receiveEdit(general.input);
          else if (general) await messaging.receive(general.input, { isCheckingWorkspace: checkingWorkspace });
          stage = 'polling';
        });
      } finally {
        signal.removeEventListener('abort', stopping);
        worker.abort();
        await startup;
        await messaging.drain().catch(error => { stage = 'worker-drain'; throw error; });
      }
    } finally {
      await muse.disconnect().catch(error => { stage = 'disconnect'; throw error; });
    }
    return 0;
  } catch (error) {
    if (signal.aborted) {
      if (checkOnly) report('BridgeMuse preflight: cancelled.');
      return checkOnly ? 1 : 0;
    }
    const category = stage === 'getMe' ? classifyGetMeFailure(error) :
      stage === 'polling' ? classifyPollingFailure(error) :
      stage === 'controller' && error instanceof ControllerAlreadyRunning ? 'already-running' :
      stage === 'workspace' && workspaceStage ? workspaceStage :
      stage === 'identity' ? 'mismatch' : 'unavailable';
    report(`${preflight ? 'BridgeMuse preflight' : 'BridgeMuse'}: ${stage} (${category}).`);
    return 1;
  } finally {
    telegramAgent?.destroy();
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
