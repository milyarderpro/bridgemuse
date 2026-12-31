import { addAbortListener } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { AccountAccess } from '../../config/account-access.ts';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import { BusyChat, WorkspaceBlocked } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import type { GeneralText } from '../../telegram/general.ts';
import { admitGeneralText, type BridgeStore } from './general.ts';
import { KNOWN_HISTORY_UNVERIFIED, KnownHistoryUnverified, REPLY_PROVENANCE_HELD, submitPrompt, type PromptContext } from './prompt.ts';
import { mirrorReplies } from './replies.ts';
import type { DeliverText } from './text-delivery.ts';
import { recoverGeneralTask, recoverStoredDelivery } from './recover.ts';

const BUSY = 'Muse masih sibuk. Pesan ini belum dikirim. Silakan kirim lagi nanti.';
const HELD = 'BridgeMuse: status belum pasti. Perlu pemeriksaan.';
const UNSENT = 'BridgeMuse: pesan belum dikirim. Periksa sesi dan editor Muse.';
const RESUMED_UNSENT = 'BridgeMuse: sesi Muse siap. Pesan ini belum dikirim; silakan kirim ulang.';
const MANUAL_LOGIN_WINDOW_MS = 120_000;
const MANUAL_LOGIN_RECHECK_MS = 2_000;

function needsManualLogin(error: unknown) {
  return error instanceof WorkspaceBlocked && error.reason === 'muse-login-required';
}

function needsReconnect(error: unknown) {
  return error instanceof WorkspaceBlocked && (error.reason === 'control-disconnected' || error.reason === 'control-unavailable');
}

export function createMessaging(options: {
  store: BridgeStore;
  access: AccountAccess;
  muse: ManagedChat;
  send: DeliverText;
  notify(text: string): Promise<void>;
  signal: AbortSignal;
  report(code: string): void;
}) {
  const { store, access, muse, signal, notify, report } = options;
  const workers = new Set<Promise<void>>();
  let manualLogin: { original?: PromptContext; checking: boolean } | undefined;
  let idle: { stop: AbortController; done: Promise<void>; unchanged: () => Promise<boolean> } | undefined;

  function startWorker(work: Promise<void>) {
    const worker = work.catch(() => report('messaging: operation held')).finally(() => workers.delete(worker));
    workers.add(worker);
  }

  async function waitForManualLogin(once: boolean): Promise<boolean> {
    if (!muse.recheckManualLogin || signal.aborted) return false;
    const recheck = AbortSignal.any([signal, AbortSignal.timeout(MANUAL_LOGIN_WINDOW_MS)]);
    const stopped = Promise.withResolvers<false>();
    using listener = addAbortListener(recheck, () => stopped.resolve(false));
    async function check() {
      while (!recheck.aborted) {
        const status = await muse.recheckManualLogin?.(recheck);
        if (status === 'ready') return !recheck.aborted;
        if (once || (status !== 'muse-login-required' && status !== 'editor-not-ready')) return false;
        await delay(MANUAL_LOGIN_RECHECK_MS, undefined, { signal: recheck });
      }
      return false;
    }
    // An in-flight read may finish after expiry, but the session cannot publish its cancelled proof.
    return Promise.race([check(), stopped.promise]).catch(() => false);
  }

  async function resumeManualLogin(original?: PromptContext, once = false): Promise<boolean> {
    const pending = manualLogin ??= { original, checking: false };
    if (pending.checking) return false;
    pending.checking = true;
    try {
      const ready = await waitForManualLogin(once);
      if (ready) manualLogin = undefined;
      return ready;
    } finally {
      pending.checking = false;
    }
  }

  async function recover(context: PromptContext, loginRequired = false) {
    let canReconnect = true;
    let canWaitForLogin = true;
    while (!signal.aborted) {
      if (loginRequired) {
        if (!await resumeManualLogin(context)) throw new Error('Manual login held');
        canWaitForLogin = false;
        loginRequired = false;
      }
      try {
        await recoverGeneralTask(context, muse, options.send);
        return;
      } catch (error) {
        if (needsManualLogin(error)) {
          if (canWaitForLogin) {
            loginRequired = true;
            continue;
          }
          manualLogin ??= { original: context, checking: false };
        }
        if (!canReconnect || !needsReconnect(error) || signal.aborted) throw error;
        canReconnect = false;
        await delay(1_000, undefined, { signal });
      }
    }
  }

  function recoverAtStartup(principal: TelegramPrincipal) {
    const route = store.findTelegramRoute(principal);
    if (!route || route.navigation.kind !== 'main') return;
    const tasks = store.listActiveGeneralTasks(principal, route.conversationId);
    if (tasks.length > 1) return report('messaging: recovery held');
    const [task] = tasks;
    if (task) startWorker(recover({ store, principal, task, signal }).catch(async () => {
      hold({ store, principal, task, signal });
      if (!signal.aborted) await notify(HELD);
    }));
  }

  function hold({ principal, task }: PromptContext) {
    if (store.isGeneralSlotReleased(principal, task.taskId)) return;
    const saved = store.getTask(principal, task.taskId);
    if (saved.problemCode === 'observation-held' || saved.problemCode === REPLY_PROVENANCE_HELD) return;
    store.recordTaskCheckpoint(principal, task.taskId, { expectedRevision: saved.checkpointRevision,
      checkpoint: saved.checkpoint, problemCode: 'observation-held' });
  }

  function observeIdle(context: PromptContext, observe: (signal: AbortSignal) => Promise<void>,
    unchanged: () => Promise<boolean>) {
    const stop = new AbortController();
    const idleSignal = AbortSignal.any([signal, stop.signal]);
    const done = observe(idleSignal).catch(async () => {
      if (idleSignal.aborted) return;
      hold(context);
      await notify(HELD);
    }).catch(() => report('messaging: idle observation held')).finally(() => {
      if (idle?.stop === stop) idle = undefined;
    });
    idle = { stop, done, unchanged };
  }

  async function processText(context: PromptContext, previous?: typeof idle) {
    const { principal, task } = context;
    try {
      if (previous) {
        await previous.done;
        // The last edit can land between idle checks without changing the message ID.
        if (signal.aborted || !await previous.unchanged()) throw new KnownHistoryUnverified();
      }
      const accepted = await submitPrompt(context, muse);
      if (accepted) await mirrorReplies(context, { ...accepted, live: true }, options.send,
        (observe, unchanged) => observeIdle(context, observe, unchanged));
    } catch (error) {
      const snapshot = store.readTaskRecoverySnapshot(principal, task.taskId);
      const attempted = snapshot.actions.some(action => action.kind === 'prompt');
      const loginRequired = needsManualLogin(error);
      const confirmed = snapshot.actions.some(action => action.kind === 'prompt' && action.status === 'confirmed');
      const cancelled = snapshot.task.status === 'cancelled';
      if (loginRequired && !confirmed) await resumeManualLogin();
      if (!attempted) {
        if (error instanceof KnownHistoryUnverified) report(`messaging: ${KNOWN_HISTORY_UNVERIFIED}`);
        store.finishTask(principal, task.taskId, 'cancelled');
      } else if (!cancelled) {
        if (!signal.aborted && confirmed && (loginRequired || needsReconnect(error))) {
          try {
            await recover(context, loginRequired);
            return;
          } catch {
            report('messaging: recovery held');
          }
        } else if (!signal.aborted) {
          try {
            await recoverStoredDelivery(context, options.send);
          } catch {
            report('messaging: delivery recovery held');
          }
        }
        hold(context);
      }
      if (signal.aborted) return;
      if (error instanceof BusyChat && !attempted) return notify(BUSY);
      await notify(attempted && !cancelled ? HELD : UNSENT);
    }
  }

  async function recheckOnOwnerMessage(original?: PromptContext) {
    const ready = await resumeManualLogin(original, true);
    if (signal.aborted) return;
    if (!ready) return notify(HELD);
    if (original) {
      // Report the discarded update independently: a notice failure must not block original recovery.
      await notify(RESUMED_UNSENT).catch(() => report('messaging: notice unavailable'));
      try {
        await recoverGeneralTask(original, muse, options.send);
      } catch (error) {
        if (needsManualLogin(error)) manualLogin ??= { original, checking: false };
        hold(original);
        if (!signal.aborted) await notify(HELD);
      }
    } else await notify(RESUMED_UNSENT);
  }

  async function receive(input: GeneralText) {
    const pending = manualLogin;
    const result = admitGeneralText(store, access, input, !!pending);
    if (pending && result?.decision === 'held' && !pending.checking) {
      startWorker(recheckOnOwnerMessage(pending.original));
      return;
    }
    if (result?.decision === 'held') {
      return notify('Pesan baru ini tidak dikirim ke Muse dan tidak masuk antrean. Pesan sebelumnya masih perlu diperiksa. Jangan kirim ulang dulu.');
    }
    if (result?.decision === 'busy') return notify(BUSY);
    if (result?.decision !== 'accepted') return;
    // The durable slot is occupied before the first browser await. Polling can reject the next update now.
    const previous = idle;
    previous?.stop.abort();
    const context = { store, principal: input.principal, task: result.task, signal };
    startWorker(processText(context, previous));
  }

  return { receive, recoverAtStartup, drain: async () => {
    await Promise.all(workers);
    if (signal.aborted) await idle?.done;
  } };
}
