import { addAbortListener } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { AccountAccess } from '../../config/account-access.ts';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import type { GeneralRejectionNotice } from '../../database/tasks.ts';
import { BusyChat, PromptRejectedBeforeInsert, SendBlockedBeforeClick, WorkspaceBlocked } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import type { GeneralText } from '../../telegram/general.ts';
import { admitGeneralText, claimGeneralEdit, type BridgeStore } from './general.ts';
import { KNOWN_HISTORY_UNVERIFIED, KnownHistoryUnverified, REPLY_PROVENANCE_HELD, submitPrompt, type PromptContext } from './prompt.ts';
import { mirrorReplies, MuseResponseFailed, type IdleObserver } from './replies.ts';
import { recoverLateDelivery, type DeliverText } from './text-delivery.ts';
import { findHeldDeliveryCandidate, recoverGeneralTask, recoverStoredDelivery, releaseHeldDeliverySlot } from './recover.ts';
import { trackTyping } from './typing.ts';
import { deliverRejectionNotice } from './rejection-notice.ts';

const EDIT_NOTICE = 'Suntingan tidak diteruskan ke Muse. Kirim pesan baru untuk mengoreksi.';
const HELD = 'BridgeMuse: status belum pasti. Perlu pemeriksaan.';
const HELD_DELIVERY_NOTICE = 'BridgeMuse: pengiriman balasan ke Telegram belum terkonfirmasi. Perlu pemeriksaan.';
const MANUAL_LOGIN_WINDOW_MS = 120_000;
const MANUAL_LOGIN_RECHECK_MS = 2_000;
const CONVERSATION_RECHECK_MS = 1_000;

function needsManualLogin(error: unknown) {
  return (error instanceof WorkspaceBlocked || error instanceof PromptRejectedBeforeInsert) && error.reason === 'muse-login-required';
}

function isManualLoginPaused(error: unknown) {
  return (error instanceof WorkspaceBlocked || error instanceof PromptRejectedBeforeInsert) && error.reason === 'manual-login-paused';
}

function needsReconnect(error: unknown) {
  return error instanceof WorkspaceBlocked && (error.reason === 'control-disconnected' || error.reason === 'control-unavailable');
}

export function createMessaging(options: {
  store: BridgeStore;
  access: AccountAccess;
  muse: ManagedChat;
  send: DeliverText;
  /** Only a validated private Telegram message ID is evidence of delivery. */
  notify(text: string): Promise<string | void>;
  typing?(destination: PromptContext['task']['destination'], signal: AbortSignal): Promise<unknown>;
  signal: AbortSignal;
  report(code: string): void;
  timing?: PromptContext['timing'];
}) {
  const { store, access, muse, signal, notify, report } = options;
  const workers = new Set<Promise<void>>();
  let manualLogin: { original?: PromptContext; checking: boolean } | undefined;
  let idle: { stop: AbortController; done: Promise<void>; unchanged: () => Promise<boolean>; restart: () => void;
    workspace?: PromptContext['verifiedHandoff'] } | undefined;
  let restoringRelease: Promise<void> | undefined;
  let restoringConversation: Promise<void> | undefined;
  let restoringLogin: Promise<void> | undefined;
  let conversationWatch: NodeJS.Timeout | undefined;
  let needsReleaseProof = false;

  async function rejectPrompt(principal: TelegramPrincipal, notice: GeneralRejectionNotice, reason?: string) {
    if (reason) report(`messaging: prompt not sent (${reason})`);
    await deliverRejectionNotice(options, principal, notice);
  }

  function startWorker(work: Promise<void>) {
    const worker = work.catch(error => report(needsManualLogin(error) ? 'messaging: worker login held' :
      needsReconnect(error) ? 'messaging: worker workspace held' : 'messaging: worker failed')).finally(() => workers.delete(worker));
    workers.add(worker);
    return worker;
  }

  function restoreTaskRejectionNotices(principal: TelegramPrincipal) {
    const notices = store.listUnresolvedTaskNotices(principal);
    if (!notices.length) return;
    startWorker((async () => {
      for (const notice of notices) {
        if (signal.aborted) return;
        await rejectPrompt(principal, notice).catch(() => report('messaging: task rejection notice held'));
      }
    })());
  }

  async function waitForManualLogin(once: boolean, finishPreparation?: true): Promise<boolean> {
    if (!muse.recheckManualLogin || signal.aborted) return false;
    const recheck = AbortSignal.any([signal, AbortSignal.timeout(MANUAL_LOGIN_WINDOW_MS)]);
    const stopped = Promise.withResolvers<false>();
    using listener = addAbortListener(recheck, () => stopped.resolve(false));
    const options = finishPreparation ? { finishPreparation } : undefined;
    async function check() {
      while (!recheck.aborted) {
        const status = await muse.recheckManualLogin?.(recheck, options);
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
    if (original) pending.original ??= original;
    if (pending.checking) return false;
    pending.checking = true;
    try {
      const ready = await waitForManualLogin(once, once && !pending.original ? true : undefined);
      if (ready) manualLogin = undefined;
      return ready;
    } finally {
      pending.checking = false;
    }
  }

  function noteWorkspaceBlock(error: unknown) {
    if (muse.recheckManualLogin && (needsManualLogin(error) || isManualLoginPaused(error))) {
      manualLogin ??= { checking: false };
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
          (observe, unchanged, workspace) => observeIdle(context, observe, unchanged, workspace));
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

  async function recoverHeldDelivery(context: PromptContext, allowRebind?: true) {
    try {
      if (!await releaseHeldDeliverySlot(context, muse, signal, allowRebind)) throw new Error('Held delivery handoff unverified');
    } catch (error) {
      if (needsManualLogin(error) || isManualLoginPaused(error)) {
        manualLogin ??= { original: context, checking: false };
      }
      throw error;
    }
  }

  function watchConversation(principal: TelegramPrincipal, taskId: string) {
    clearTimeout(conversationWatch);
    if (signal.aborted) return;
    conversationWatch = setTimeout(() => {
      if (signal.aborted || manualLogin || workers.size) return;
      const route = store.findTelegramRoute(principal);
      if (route && store.latestGeneralTurn(principal, route.conversationId)?.taskId === taskId) {
        recoverAtStartup(principal, 'input');
      }
    }, CONVERSATION_RECHECK_MS).unref();
  }

  function recoverAtStartup(principal: TelegramPrincipal, trigger: 'startup' | 'preflight' | 'input' = 'startup') {
    if (restoringRelease) return restoringRelease;
    const route = store.findTelegramRoute(principal);
    if (!route || route.navigation.kind !== 'main') return;
    const tasks = store.listActiveGeneralTasks(principal, route.conversationId);
    const latest = store.latestGeneralTurn(principal, route.conversationId);
    const late = latest && store.isGeneralTextTask(principal, latest.taskId) &&
      store.readLateGeneralReplies(principal, latest.taskId).find(reply => reply.pending);
    if (trigger === 'input' && late && idle) return; // The current observer still owns this delivery.
    if (tasks.length > 1 && (!late || tasks.some(task => task.taskId !== latest?.taskId && task.taskId !== late.ownerId))) {
      return report('messaging: recovery held');
    }
    const task = late ? latest : tasks[0] ?? latest;
    if (!task || !store.isGeneralTextTask(principal, task.taskId)) return;
    const released = store.isGeneralSlotReleased(principal, task.taskId);
    const heldReleased = store.isHeldDeliverySlotReleased(principal, task.taskId);
    const provenance = task.problemCode === REPLY_PROVENANCE_HELD;
    const provenanceReleased = provenance && store.isProvenanceSlotReleased(principal, task.taskId);
    if (!late && !tasks.length && !released && !heldReleased && !provenanceReleased) return;
    // Wait for a released slot, a verifiable hold or an unsent reservation to be restored.
    // Unresolved work keeps the usual slot guard.
    const unsent = task.status === 'queued' && !store.listTaskActions(principal, task.taskId).length;
    const context = { store, principal, task, signal, report };
    const heldDelivery = !!findHeldDeliveryCandidate(context);
    if (trigger === 'input' && !late && !heldDelivery && !provenance && !needsReleaseProof) return;
    if (provenance && muse.hasWorkspace?.() === false) {
      needsReleaseProof = provenanceReleased;
      return;
    }
    if (heldDelivery && trigger === 'startup' && muse.hasWorkspace?.() === false) {
      needsReleaseProof = heldReleased;
      startWorker(notifyHold(context));
      return;
    }
    const restoreBeforePolling = released || unsent || heldDelivery || provenance;
    let heldRestored = false;
    const recovery = (async () => {
      if (!provenance && !late) await notifyHold(context);
      if (heldDelivery) {
        if (late) await recoverLateDelivery(context, options.send);
        await recoverHeldDelivery(context, trigger === 'startup' ? undefined : true);
        heldRestored = true;
      } else {
        try {
          await recover(context);
        } catch (error) {
          if (provenance || store.getTask(principal, task.taskId).problemCode !== REPLY_PROVENANCE_HELD) throw error;
          await recover(context);
        }
        if (store.isProvenanceSlotReleased(principal, task.taskId)) heldRestored = true;
      }
    })();
    const worker = startWorker(recovery.catch(async () => {
      if (signal.aborted) return;
      const lateHeld = await notifyLateHold(context);
      if (store.isGeneralSlotReleased(principal, task.taskId)) return;
      if (heldDelivery) report('messaging: held delivery handoff unverified');
      hold(context);
      if (store.getTask(principal, task.taskId).problemCode === REPLY_PROVENANCE_HELD) {
        report('messaging: reply provenance held');
      }
      if (!lateHeld) await notifyHold(context);
    }).finally(async () => {
      if (restoreBeforePolling) restoringRelease = undefined;
      if (restoringConversation === worker) restoringConversation = undefined;
      if (unsent && !signal.aborted && store.getTask(principal, task.taskId).status === 'cancelled') {
        await recoverAtStartup(principal, trigger);
      } else if (restoreBeforePolling) {
        needsReleaseProof = !idle && !signal.aborted && (store.isGeneralSlotReleased(principal, task.taskId) ||
          ((heldReleased || store.isProvenanceSlotReleased(principal, task.taskId)) && !heldRestored));
      }
      if (store.isProvenanceSlotReleased(principal, task.taskId)) watchConversation(principal, task.taskId);
    }));
    if (restoreBeforePolling) {
      restoringRelease = worker;
      if (provenance) restoringConversation = worker;
      return worker;
    }
  }

  async function prepareToPoll(principal: TelegramPrincipal, preflight = false) {
    const restore = recoverAtStartup(principal, preflight ? 'preflight' : 'startup');
    // Report the end of startup recovery; Telegram keeps receiving while the restoration owns admission.
    if (restore) {
      const stopped = Promise.withResolvers<void>();
      using listener = addAbortListener(signal, () => stopped.resolve());
      await Promise.race([restore, stopped.promise]);
    }
    if (!signal.aborted) report('messaging: startup recovery checked');
    return canAcceptInput(principal);
  }

  function canAcceptInput(principal: TelegramPrincipal) {
    if (manualLogin || restoringRelease || needsReleaseProof || signal.aborted) return false;
    const route = store.findTelegramRoute(principal);
    return !route || store.listActiveGeneralTasks(principal, route.conversationId).length === 0;
  }

  function hold({ principal, task }: PromptContext) {
    store.holdGeneralObservation(principal, task.taskId, 'observation-held');
  }

  async function notifyHold({ principal, task }: PromptContext) {
    if (signal.aborted) return;
    const claim = store.claimGeneralHoldNotice(principal, task.taskId);
    if (claim) await notify(claim === 'delivery' ? HELD_DELIVERY_NOTICE : HELD)
      .catch(() => report('messaging: notice unavailable'));
  }

  async function notifyLateHold({ principal, task }: PromptContext) {
    if (signal.aborted || !store.readLateGeneralReplies(principal, task.taskId).some(reply => reply.pending)) return false;
    if (store.claimLateGeneralHoldNotice(principal, task.taskId)) {
      await notify(HELD_DELIVERY_NOTICE).catch(() => report('messaging: notice unavailable'));
    }
    return true;
  }

  function observeIdle(context: PromptContext, observe: Parameters<IdleObserver>[0], unchanged: () => Promise<boolean>,
    workspace?: PromptContext['verifiedHandoff'], immediate = false) {
    const stop = new AbortController();
    const idleSignal = AbortSignal.any([signal, stop.signal]);
    const done = observe(idleSignal, immediate).catch(async () => {
      if (idleSignal.aborted) return;
      if (store.readLateGeneralReplies(context.principal, context.task.taskId).some(reply => reply.pending)) {
        idle = undefined;
        recoverAtStartup(context.principal);
        return;
      }
      if (store.isGeneralSlotReleased(context.principal, context.task.taskId)) return;
      if (store.getTask(context.principal, context.task.taskId).problemCode === REPLY_PROVENANCE_HELD) {
        idle = undefined;
        recoverAtStartup(context.principal);
        return;
      }
      hold(context);
      await notifyHold(context);
    }).catch(() => report('messaging: idle observation held'));
    idle = { stop, done, unchanged, workspace, restart: () => observeIdle(context, observe, unchanged, workspace, true) };
  }

  async function processText(context: PromptContext, notice: GeneralRejectionNotice, previous?: typeof idle) {
    const { principal, task } = context;
    using typing = trackTyping(request => options.typing?.(task.destination, request) ?? Promise.resolve(), signal, report);
    try {
      if (manualLogin && !manualLogin.original && !await resumeManualLogin(undefined, true)) {
        throw new WorkspaceBlocked('manual-login-paused', 'Muse unavailable');
      }
      if (previous) {
        await previous.done;
        // Recheck bodies and stable readiness after stopping the idle reader, including marker-only changes.
        if (signal.aborted || !await previous.unchanged()) throw new KnownHistoryUnverified();
      }
      const accepted = await submitPrompt({ ...context, verifiedHandoff: previous?.workspace }, muse, options.send);
      if (accepted) await mirrorReplies(context, { ...accepted, live: true }, options.send,
        (observe, unchanged, workspace) => observeIdle(context, observe, unchanged, workspace), options.typing ? typing.setActive : undefined);
    } catch (error) {
      typing.setActive(false);
      if (error instanceof MuseResponseFailed) {
        hold(context);
        if (!signal.aborted && store.claimGeneralHoldNotice(principal, task.taskId)) {
          await notify('BridgeMuse: Muse tidak berhasil menyiapkan balasan. Status instruksi perlu diperiksa.');
        }
        return;
      }
      const snapshot = store.readTaskRecoverySnapshot(principal, task.taskId);
      const attempted = snapshot.actions.some(action => action.kind === 'prompt');
      const loginRequired = needsManualLogin(error);
      const confirmed = snapshot.actions.some(action => action.kind === 'prompt' && action.status === 'confirmed');
      const cancelled = snapshot.task.status === 'cancelled';
      if (!attempted || cancelled) noteWorkspaceBlock(error);
      if (!attempted) {
        store.cancelUnstartedPrompt(principal, task.taskId);
      }
      if (!attempted || cancelled) {
        // The rejected successor has no prompt effect. Let the old observer reconcile edits from the handoff read.
        if (!signal.aborted && previous) {
          if (muse.recover && needsReconnect(error)) recoverAtStartup(principal);
          else previous.restart();
        }
      } else {
        if (snapshot.task.problemCode === REPLY_PROVENANCE_HELD && !signal.aborted) {
          await recoverAtStartup(principal);
          return;
        }
        if (!signal.aborted && confirmed && (loginRequired || needsReconnect(error))) {
          try {
            await recover(context, loginRequired);
            return;
          } catch {
            report('messaging: recovery held');
          }
        } else if (!signal.aborted) {
          try {
            if (store.readPendingLateGeneralReply(principal, task.taskId)) await recoverLateDelivery(context, options.send);
            if (await recoverStoredDelivery(context, options.send) && confirmed && muse.recover) {
              await recover(context);
              if (store.isGeneralSlotReleased(principal, task.taskId)) return;
            }
          } catch {
            report('messaging: delivery recovery held');
          }
        }
        hold(context);
        if (await notifyLateHold(context)) return;
        if (!signal.aborted && confirmed && findHeldDeliveryCandidate(context)) {
          // This notice describes the uncertain receipt, independently of whether the next turn can proceed.
          await notifyHold(context);
          try {
            await recoverHeldDelivery(context);
          } catch {
            report('messaging: held delivery handoff unverified');
          }
          return;
        }
      }
      if (attempted && !cancelled) {
        if (!signal.aborted) await notifyHold(context);
      } else await rejectPrompt(principal, notice,
        error instanceof WorkspaceBlocked || error instanceof PromptRejectedBeforeInsert || error instanceof SendBlockedBeforeClick ? error.reason ?? 'unavailable' :
        error instanceof KnownHistoryUnverified ? KNOWN_HISTORY_UNVERIFIED :
          error instanceof BusyChat ? 'editor-busy' : 'unavailable');
    }
  }

  async function recheckOnOwnerMessage(original: PromptContext) {
    const ready = await resumeManualLogin(original, true);
    if (signal.aborted || !ready) return;
    if (findHeldDeliveryCandidate(original)) {
      try {
        await recoverHeldDelivery(original, true);
        needsReleaseProof = false;
      } catch {
        if (!signal.aborted) report('messaging: held delivery handoff unverified');
      }
      return;
    }
    try {
      await recoverGeneralTask(original, muse, options.send,
        (observe, unchanged, workspace) => observeIdle(original, observe, unchanged, workspace));
      if (store.isProvenanceSlotReleased(original.principal, original.task.taskId)) {
        needsReleaseProof = false;
        watchConversation(original.principal, original.task.taskId);
      }
    } catch (error) {
      if (needsManualLogin(error)) manualLogin ??= { original, checking: false };
      hold(original);
      await notifyHold(original);
    }
  }

  async function receive(input: GeneralText, polling?: { isCheckingWorkspace: boolean; isStartupBacklog?: boolean }) {
    if (signal.aborted) return;
    const { principal } = input;
    if (polling && (polling.isStartupBacklog || polling.isCheckingWorkspace || restoringRelease)) {
      const result = admitGeneralText(store, access, input, true);
      if (result?.decision !== 'accepted' && result?.notice) {
        const reason = polling.isStartupBacklog ? 'telegram-startup-catch-up' :
          polling.isCheckingWorkspace ? 'startup-workspace-check' : 'recovery-held';
        await rejectPrompt(principal, result.notice, result.decision === 'duplicate' ? undefined : reason);
      }
      return;
    }
    const receivedAt = performance.now();
    if (principal.location.kind === 'main' && access.resolveTelegramBinding(principal.botId, principal.senderUserId, principal.chatType)) {
      if (restoringConversation && !manualLogin) await restoringConversation;
      else if (!manualLogin && !workers.size) {
        const route = store.findTelegramRoute(principal);
        const latest = route && store.latestGeneralTurn(principal, route.conversationId);
        if (latest?.problemCode === REPLY_PROVENANCE_HELD &&
            (needsReleaseProof || !store.isProvenanceSlotReleased(principal, latest.taskId))) {
          const recovery = recoverAtStartup(principal, 'input');
          if (!polling) await recovery;
        }
      }
      if (signal.aborted) return;
    }
    const pending = manualLogin?.original ? manualLogin : undefined;
    const result = admitGeneralText(store, access, input, !!pending || !!restoringRelease || !!restoringLogin || needsReleaseProof);
    if (result?.decision === 'held') {
      if (pending?.original && !pending.checking && !restoringLogin) {
        restoringLogin = startWorker(recheckOnOwnerMessage(pending.original).finally(() => { restoringLogin = undefined; }));
      } else if (!restoringRelease && !workers.size && !pending) recoverAtStartup(input.principal, 'input');
    }
    if (result?.decision !== 'accepted') {
      if (result?.notice) return rejectPrompt(principal, result.notice,
        result.decision === 'busy' ? 'editor-busy' : result.decision === 'held' ? 'recovery-held' : undefined);
      return;
    }
    clearTimeout(conversationWatch);
    // The durable slot is occupied before the first browser await. Polling can reject the next update now.
    const previous = idle;
    idle = undefined;
    previous?.stop.abort();
    const context = { store, principal: input.principal, task: result.task, signal, receivedAt,
      replyToMessageId: input.replyToMessageId, timing: options.timing, report };
    startWorker(processText(context, { conversationId: result.task.conversationId, updateId: input.updateId }, previous));
  }

  async function receiveEdit(input: GeneralText, isStartupBacklog = false) {
    if (!signal.aborted && claimGeneralEdit(store, access, input) && !isStartupBacklog) {
      await notify(EDIT_NOTICE).catch(() => report('messaging: notice unavailable'));
    }
  }

  return { receive, receiveEdit, recoverAtStartup, prepareToPoll, restoreTaskRejectionNotices, noteWorkspaceBlock, drain: async () => {
    while (workers.size) await Promise.all(workers);
    if (signal.aborted) await idle?.done;
  } };
}
