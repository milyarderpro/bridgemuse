import { setTimeout as delay } from 'node:timers/promises';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import { excludeTurnsWithOldIds, readConfirmedCheckpoint, retainedHistory, sameIdentity } from '../../database/general-checkpoint.ts';
import { WorkspaceBlocked, type ChatMessage, type MessageIdentity } from '../../muse/main-chat.ts';
import { proveExternalContinuation } from '../../recovery/external-continuation.ts';
import { appendedMessages, collectKnownExclusions, confirmedRequester, REPLY_PROVENANCE_HELD, type PromptContext } from './prompt.ts';
import { mirrorReplies, READY_STABILITY_MS, sameIdleSnapshot, type IdleObserver } from './replies.ts';
import { deliverStoredReply, isStoredReplyDelivered, recoverLateDelivery, retryDeadline, waitForDeliveryRetry, type DeliverText } from './text-delivery.ts';
import { recheckConversation, refreshConversation } from './provenance.ts';

/** A Telegram retry needs the original authorized route and persisted operation, not a browser. */
export async function recoverStoredDelivery(context: PromptContext, send: DeliverText): Promise<boolean> {
  const { store, principal, signal } = context;
  const { taskId } = context.task;

  function readSavedReplies() {
    const { task, route, actions } = store.readTaskRecoverySnapshot(principal, taskId);
    if (task.status !== 'running' || route.navigation.kind !== 'main' ||
        !actions.some(action => action.kind === 'prompt' && action.status === 'confirmed') ||
        actions.some(action => action.status === 'claimed' || action.status === 'uncertain')) return;

    const latest = new Map(store.listMessages(principal, taskId).filter(message => message.role === 'muse' ||
      (message.role === 'conversation' && task.problemCode !== REPLY_PROVENANCE_HELD))
      .map(message => [message.museMessageId, message]));
    const retries = actions.flatMap(action => {
      const due = retryDeadline(action);
      const resumed = action.kind === 'delivery' && action.status === 'confirmed' && action.attempt > 1;
      if ((!resumed && due === undefined) || !action.deliveryId) return [];
      const delivery = store.getDelivery(principal, action.deliveryId);
      if ((delivery.source.kind !== 'message' && delivery.source.kind !== 'conversation-message') || !delivery.telegramTextPart) return [];
      const message = latest.get(delivery.source.museMessageId);
      if (message?.version !== delivery.version) return [];
      return [{ due, position: message.position }];
    });
    return { latest, retries };
  }

  if (signal.aborted) return false;
  const saved = readSavedReplies();
  if (!saved?.retries.length) return false;
  // A receipt can outlive the worker that was sending this reply and the verified replies after it.
  const firstPosition = Math.min(...saved.retries.map(retry => retry.position));
  const replies = [...saved.latest.values()].filter(message => message.position >= firstPosition);
  let handled = false;
  for (const reply of replies) {
    const current = readSavedReplies();
    if (!current || signal.aborted) return true;
    if (current.latest.get(reply.museMessageId)?.version !== reply.version) return true;
    const retries = current.retries.filter(retry => retry.position === reply.position);
    // Unlinked observations without a persisted delivery retry are not a recovery queue.
    if (reply.role === 'conversation' && !retries.length) {
      if (!isStoredReplyDelivered(context, reply)) return handled;
      continue;
    }
    for (const { due } of retries) {
      if (due === undefined) continue;
      handled = true;
      await waitForDeliveryRetry(due, signal);
    }
    if (signal.aborted || readSavedReplies()?.latest.get(reply.museMessageId)?.version !== reply.version) return true;
    if (await deliverStoredReply(context, reply, send)) handled = true;
  }
  return handled;
}

export function findHeldDeliveryCandidate(context: PromptContext) {
  const { store, principal } = context;
  const { task, actions, route } = store.readTaskRecoverySnapshot(principal, context.task.taskId);
  const lastAction = actions.at(-1);
  if (task.status !== 'running' || (task.problemCode !== 'observation-held' && !store.isHeldDeliverySlotReleased(principal, task.taskId)) ||
      route.navigation.kind !== 'main' ||
      !task.checkpoint || lastAction?.kind !== 'delivery' || lastAction.status !== 'uncertain' ||
      actions.slice(0, -1).some(action => action.status !== 'confirmed')) return;
  const prompt = actions.find(action => action.kind === 'prompt' && action.status === 'confirmed');
  if (prompt) return { task, checkpoint: task.checkpoint, outgoingId: prompt.evidence };
}

/** Prove a new turn can start without resolving or dispatching the previous Telegram action. */
export async function releaseHeldDeliverySlot(context: PromptContext, muse: ManagedChat, signal: AbortSignal,
  allowRebind?: true) {
  const held = findHeldDeliveryCandidate(context);
  if (!held || !muse.recover || signal.aborted) return false;
  const { store, principal } = context;
  const { task } = held;
  const external = store.readExternalContinuation(principal, task.taskId);
  if (external) {
    return external.targetId === await proveExternalContinuation(store, principal, task.taskId, muse, external, signal);
  }
  const { history, outgoingId, turn, observation } = readConfirmedCheckpoint(JSON.parse(held.checkpoint), held.outgoingId);
  if (!observation?.following.length || observation.requiresExplicitOrigin) return false;
  const savedRequest = confirmedRequester(store.listMessages(principal, task.taskId), outgoingId, task.instruction);
  if (!savedRequest) return false;
  const outgoing: MessageIdentity = { id: outgoingId, turn, role: 'user' };
  const exclusions = collectKnownExclusions(context);
  const chat = await muse.recover(store, principal, task.taskId, allowRebind);
  if (!chat.targetId || !chat.resume || signal.aborted) return false;
  const targetId = chat.targetId;
  const rebinding = targetId !== observation.targetId;
  if (rebinding && !allowRebind) return false;
  const resumed = await chat.resume(savedRequest.content, outgoing);
  if (!resumed.readReady || resumed.targetId !== targetId || !resumed.baseline.documentEpoch) return false;
  const readReady = () => resumed.readReady?.(history, outgoing, observation.following, exclusions);
  const ready = await readReady();
  if (!ready || ready.backgroundProgress || ready.busy || ready.pendingOutgoing ||
      ready.documentEpoch !== resumed.baseline.documentEpoch || signal.aborted) return false;
  const [request, ...following] = appendedMessages({ messages: history }, ready);
  if (!request || !sameIdentity(outgoing, request) || !('text' in request) || request.text !== task.instruction ||
      following.length !== observation.following.length ||
      observation.following.some((row, index) => !sameIdentity(row, following[index]))) return false;
  const excluded = excludeTurnsWithOldIds(new Set([...exclusions.turns, ...history.map(row => row.turn)]),
    new Set([...exclusions.ids, ...history.map(row => row.id)]), following);
  const replies = following.filter(row => !excluded.has(row.turn));
  if (rebinding && replies.length !== following.length) return false;
  if (!replies.every((row): row is ChatMessage => 'text' in row && typeof row.text === 'string')) return false;
  await delay(READY_STABILITY_MS, undefined, { signal });
  const stable = await readReady();
  if (stable?.documentEpoch !== ready.documentEpoch || !sameIdleSnapshot(ready, stable) || signal.aborted) return false;
  store.releaseGeneralSlot(principal, task.taskId, { expectedRevision: task.checkpointRevision,
    targetId, previousTargetId: rebinding ? observation.targetId : undefined, replies, keepDeliveryHeld: true });
  return true;
}

export async function recoverGeneralTask(context: PromptContext, muse: ManagedChat, send: DeliverText, onIdle?: IdleObserver) {
  const { store, principal, signal } = context;
  if (!signal.aborted && store.readPendingLateGeneralReply(principal, context.task.taskId)) await recoverLateDelivery(context, send);
  const initial = store.readTaskRecoverySnapshot(principal, context.task.taskId);
  const { route } = initial;
  let { task, actions } = initial;
  if (signal.aborted) return;
  const released = store.isGeneralSlotReleased(principal, task.taskId);
  if (released && !onIdle) return;
  if (route.navigation.kind !== 'main') throw new Error('Recovery route unverified');
  if (task.status === 'queued' && !actions.length) {
    // Admission was persisted, but nothing was attempted. Never replay the old update.
    store.finishTask(principal, task.taskId, 'cancelled');
    return;
  }
  if (!released && await recoverStoredDelivery(context, send)) {
    if (signal.aborted) return;
    // A receipt does not prove the chat is ready. Restore observation before releasing it.
    ({ task, actions } = store.readTaskRecoverySnapshot(principal, context.task.taskId));
    const confirmed = actions.find(action => action.kind === 'prompt' && action.status === 'confirmed');
    const checkpoint = confirmed && task.checkpoint && readConfirmedCheckpoint(JSON.parse(task.checkpoint), confirmed.evidence);
    if (!checkpoint || !checkpoint.observation || !muse.recover) {
      if (task.problemCode === null) store.recordTaskCheckpoint(principal, task.taskId, {
        expectedRevision: task.checkpointRevision, checkpoint: task.checkpoint, problemCode: 'observation-held',
      });
      return;
    }
  }
  const prompt = actions.find(action => action.kind === 'prompt');
  const checkpoint = prompt?.status === 'confirmed' && task.checkpoint ?
    readConfirmedCheckpoint(JSON.parse(task.checkpoint), prompt.evidence) : undefined;
  const held = task.problemCode === REPLY_PROVENANCE_HELD;
  if (held && !(checkpoint?.observation?.requiresExplicitOrigin && checkpoint.observation.backgroundProgress)) {
    try {
      await recoverProvenanceSlot(context, muse, send);
    } catch (error) {
      if (error instanceof WorkspaceBlocked) throw error;
      throw new Error('Reply provenance held', { cause: error });
    }
    return;
  }
  if (task.status !== 'running' || !checkpoint || !muse.recover ||
      actions.some(action => (action.kind !== 'prompt' && action.kind !== 'delivery') ||
        action.status === 'claimed' || action.status === 'uncertain')) throw new Error('Task held');
  const { history, outgoingId, turn, observation } = checkpoint;
  const request = confirmedRequester(store.listMessages(principal, task.taskId), outgoingId, task.instruction);
  if (!request) throw new Error('Prompt mapping unverified');
  const exclusions = collectKnownExclusions(context);
  if (exclusions.ids.includes(outgoingId) || exclusions.turns.includes(turn)) throw new Error('Prompt mapping unverified');

  const chat = await muse.recover(store, principal, task.taskId);
  if (signal.aborted) return;
  const outgoing: ChatMessage = { id: outgoingId, turn, role: 'user', text: request.content };
  const identity: MessageIdentity = { id: outgoingId, turn, role: 'user' };
  const backgroundRelease = released && !actions.some(action => action.kind === 'delivery');
  if (observation && chat.resume && (backgroundRelease || actions.some(action => action.kind === 'delivery')) &&
      actions.every(action => action.status === 'confirmed')) {
    // Read-only recovery: a different CDP target is acceptable only after proving the whole retained turn.
    const resumed = await chat.resume(request.content, identity);
    const { baseline, targetId, readReady } = resumed;
    if (!targetId || targetId !== chat.targetId || !baseline.documentEpoch || !readReady) {
      throw new Error('Recovery composer unverified');
    }
    const known = [...history, identity, ...observation.following];
    const { trim, prefix } = retainedHistory(baseline.messages, { rows: known, history }, targetId, true);
    const visible = baseline.messages.slice(0, prefix + history.length - trim).map(({ id, role, turn }) => ({ id, role, turn }));
    const priorTurns = new Set([...exclusions.turns, ...history.map(row => row.turn)]);
    const priorIds = new Set([...exclusions.ids, ...history.map(row => row.id)]);
    // Preserve even rows outside the visible window for late-reply exclusions.
    const late = new Set(store.readLateGeneralReplies(principal, task.taskId).map(row => row.id));
    const retainedExclusions = { turns: [...priorTurns], ids: [...priorIds].filter(id => !late.has(id)),
      allowReusedAssistantTurns: targetId === observation.targetId && baseline.documentEpoch === observation.documentEpoch ?
        observation.requiresExplicitOrigin : undefined };
    const snapshot = await resumed.read(visible, identity, observation.following, retainedExclusions);
    if (signal.aborted) return;
    if (backgroundRelease && (baseline.documentEpoch !== observation.documentEpoch || targetId !== observation.targetId ||
        snapshot.busy || (snapshot.activity !== 'background' && snapshot.activity !== undefined))) {
      throw new Error('Background release unverified');
    }
    await mirrorReplies(context, { chat: resumed, snapshot, baseline: { messages: visible, documentEpoch: baseline.documentEpoch }, outgoing,
      observation: { ...observation, targetId }, exclusions: retainedExclusions, live: true,
      restored: { history, targetId: observation.targetId, released, backgroundRelease } }, send, onIdle);
    return;
  }
  if (released || held) throw new Error('Released transcript unverified');
  if (observation && observation.targetId !== chat.targetId) throw new Error('Observation target changed');
  const observer = observation?.documentEpoch && chat.resume ? await chat.resume(request.content, identity) : chat;
  if (observer.targetId !== chat.targetId) throw new Error('Observation target changed');
  const snapshot = await observer.read(history, identity, observation?.following, exclusions);
  await mirrorReplies(context, { chat: observer, snapshot, baseline: { messages: history }, observation, exclusions,
    outgoing }, send);
}

async function recoverProvenanceSlot(context: PromptContext, muse: ManagedChat, send: DeliverText) {
  const { store, principal, task, signal } = context;
  const proof = store.readProvenanceAnchor(principal, task.taskId);
  const chat = await muse.recover?.(store, principal, task.taskId);
  const resume = chat?.resume?.bind(chat);
  if (chat?.targetId !== proof.targetId || !resume || signal.aborted) throw new Error('Provenance target unverified');
  await recheckConversation(signal, async documentEpoch => {
    const resumed = await resume(proof.outgoing.text);
    if (documentEpoch !== undefined && documentEpoch !== resumed.baseline.documentEpoch) throw new Error('Provenance document changed');
    await refreshConversation(context, resumed, send);
  });
}
