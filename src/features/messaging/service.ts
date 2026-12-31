import { addAbortListener } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { AccountAccess } from '../../config/account-access.ts';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import { BusyChat, WorkspaceBlocked } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import type { GeneralText } from '../../telegram/general.ts';
import { admitGeneralText, type BridgeStore } from './general.ts';
import { KNOWN_HISTORY_UNVERIFIED, KnownHistoryUnverified, REPLY_PROVENANCE_HELD, submitPrompt, type PromptContext } from './prompt.ts';
import { mirrorReplies, type IdleObserver } from './replies.ts';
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
  timing?: PromptContext['timing'];
}) {
  const { store, access, muse, signal, notify, report } = options;
  const workers = new Set<Promise<void>>();
  let manualLogin: { original?: PromptContext; checking: boolean } | undefined;
  let idle: { stop: AbortController; done: Promise<void>; unchanged: () => Promise<boolean>; restart: () => void } | undefined;
  let restoringRelease: Promise<void> | undefined;
  let needsReleaseProof = false;

  function startWorker(work: Promise<void>) {
    const worker = work.catch(() => report('messaging: operation held')).finally(() => workers.delete(worker));
    workers.add(worker);
    return worker;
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
        await recoverGeneralTask(context, muse, options.send,
          (observe, unchanged) => observeIdle(context, observe, unchanged));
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
    if (restoringRelease) return restoringRelease;
    const route = store.findTelegramRoute(principal);
    if (!route || route.navigation.kind !== 'main') return;
    const tasks = store.listActiveGeneralTasks(principal, route.conversationId);
    if (tasks.length > 1) return report('messaging: recovery held');
    const task = tasks[0] ?? store.latestGeneralTurn(principal, route.conversationId);
    if (!task || !store.isGeneralTextTask(principal, task.taskId)) return;
    const released = store.isGeneralSlotReleased(principal, task.taskId);
    if (!tasks.length && !released) return;
    // Wait briefly for a previously released slot or an unsent reservation to be restored.
    // Unresolved work keeps the usual slot guard.
    const unsent = task.status === 'queued' && !store.listTaskActions(principal, task.taskId).length;
    const restoreBeforePolling = released || unsent;
    const context = { store, principal, task, signal, report };
    const worker = startWorker(recover(context).catch(async () => {
      if (signal.aborted || store.isGeneralSlotReleased(principal, task.taskId)) return;
      hold({ store, principal, task, signal });
      const actions = store.listTaskActions(principal, task.taskId);
      const confirmedDelivery = actions.some(action => action.kind === 'delivery') &&
        actions.every(action => action.status === 'confirmed');
      if (task.problemCode !== 'observation-held' || !confirmedDelivery) await notify(HELD);
    }).finally(async () => {
      if (restoreBeforePolling) restoringRelease = undefined;
      if (unsent && !signal.aborted && store.getTask(principal, task.taskId).status === 'cancelled') {
        await recoverAtStartup(principal);
      } else if (restoreBeforePolling) {
        needsReleaseProof = !idle && !signal.aborted && store.isGeneralSlotReleased(principal, task.taskId);
      }
    }));
    if (restoreBeforePolling) {
      restoringRelease = worker;
      return worker;
    }
  }

  async function prepareToPoll(principal: TelegramPrincipal) {
    const restore = recoverAtStartup(principal);
    if (!restore) return;
    // Recovery can run into a busy turn or need manual login. Never wait indefinitely before polling.
    const ready = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
    const stopped = Promise.withResolvers<void>();
    using listener = addAbortListener(ready, () => stopped.resolve());
    await Promise.race([restore, stopped.promise]);
  }

  function hold({ principal, task }: PromptContext) {
    if (store.isGeneralSlotReleased(principal, task.taskId)) return;
    const saved = store.getTask(principal, task.taskId);
    if (saved.problemCode === 'observation-held' || saved.problemCode === REPLY_PROVENANCE_HELD) return;
    store.recordTaskCheckpoint(principal, task.taskId, { expectedRevision: saved.checkpointRevision,
      checkpoint: saved.checkpoint, problemCode: 'observation-held' });
  }

  function observeIdle(context: PromptContext, observe: Parameters<IdleObserver>[0], unchanged: () => Promise<boolean>, immediate = false) {
    const stop = new AbortController();
    const idleSignal = AbortSignal.any([signal, stop.signal]);
    const done = observe(idleSignal, immediate).catch(async () => {
      if (idleSignal.aborted || store.isGeneralSlotReleased(context.principal, context.task.taskId)) return;
      hold(context);
      await notify(HELD);
    }).catch(() => report('messaging: idle observation held'));
    idle = { stop, done, unchanged, restart: () => observeIdle(context, observe, unchanged, true) };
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
      }
      if (!attempted || cancelled) {
        // The rejected successor has no prompt effect. Let the old observer reconcile edits from the handoff read.
        if (!signal.aborted && previous) {
          if (muse.recover && needsReconnect(error)) recoverAtStartup(principal);
          else previous.restart();
        }
      } else {
        if (!signal.aborted && confirmed && (loginRequired || needsReconnect(error))) {
          try {
            await recover(context, loginRequired);
            return;
          } catch {
            report('messaging: recovery held');
          }
        } else if (!signal.aborted) {
          try {
            if (await recoverStoredDelivery(context, options.send) && confirmed && muse.recover) {
              await recover(context);
              if (store.isGeneralSlotReleased(principal, task.taskId)) return;
            }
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
        await recoverGeneralTask(original, muse, options.send,
          (observe, unchanged) => observeIdle(original, observe, unchanged));
      } catch (error) {
        if (needsManualLogin(error)) manualLogin ??= { original, checking: false };
        hold(original);
        if (!signal.aborted) await notify(HELD);
      }
    } else await notify(RESUMED_UNSENT);
  }

  async function receive(input: GeneralText) {
    const receivedAt = performance.now();
    const pending = manualLogin;
    const result = admitGeneralText(store, access, input, !!pending || !!restoringRelease || needsReleaseProof);
    if (pending && result?.decision === 'held' && !pending.checking) {
      startWorker(recheckOnOwnerMessage(pending.original));
      return;
    }
    if (result?.decision === 'held') {
      if (needsReleaseProof && !restoringRelease) recoverAtStartup(input.principal);
      return notify('Pesan baru ini tidak dikirim ke Muse dan tidak masuk antrean. Pesan sebelumnya masih perlu diperiksa. Jangan kirim ulang dulu.');
    }
    if (result?.decision === 'busy') return notify(BUSY);
    if (result?.decision !== 'accepted') return;
    // The durable slot is occupied before the first browser await. Polling can reject the next update now.
    const previous = idle;
    idle = undefined;
    previous?.stop.abort();
    const context = { store, principal: input.principal, task: result.task, signal, receivedAt, timing: options.timing, report };
    startWorker(processText(context, previous));
  }

  return { receive, recoverAtStartup, prepareToPoll, drain: async () => {
    while (workers.size) await Promise.all(workers);
    if (signal.aborted) await idle?.done;
  } };
}
