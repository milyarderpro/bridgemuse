import { randomUUID } from 'node:crypto';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import { excludeTurnsWithOldIds, hasHistory, isMessageIdentity, sameIdentity, retainedHistory, KnownHistoryUnverified } from '../../database/general-checkpoint.ts';
import type { Task } from '../../database/tasks.ts';
import { HeldTranscriptChanged, PromptNotDispatched, PromptRejectedBeforeInsert, WorkspaceBlocked, type ChatMessage, type ChatSnapshot, type ChatTiming, type MainChat, type MessageExclusions, type MessageIdentity } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import type { BridgeStore } from './general.ts';

export interface PromptContext {
  principal: TelegramPrincipal;
  store: BridgeStore;
  task: Task;
  signal: Pick<AbortSignal, 'aborted'>;
  timing?: (stage: Parameters<ChatTiming>[0] | 'prepared' | 'submitted' | 'visible' | 'confirmed' | 'observed' | 'dispatch' | 'ack', start: number) => void;
  report?: (code: string) => void;
  receivedAt?: number;
  observedAt?: number;
}

export { KnownHistoryUnverified, KNOWN_HISTORY_UNVERIFIED } from '../../database/general-checkpoint.ts';

export const REPLY_PROVENANCE_HELD = 'reply-provenance-held';
const MAX_OUTGOING_HYDRATION_READS = 3;

/** Require an append to the observed history, never just a matching last line. */
export function appendedMessages(baseline: { messages: MessageIdentity[] }, snapshot: ChatSnapshot): ChatSnapshot['messages'] {
  if (baseline.messages.some((previous, index) => !sameIdentity(previous, snapshot.messages[index]))) throw new Error('History changed');
  const ids = new Set<string>();
  for (const message of snapshot.messages) {
    if (!isMessageIdentity(message) || ids.has(message.id)) throw new Error('Ambiguous message');
    ids.add(message.id);
  }
  return snapshot.messages.slice(baseline.messages.length);
}

function readKnownHistory(context: PromptContext) {
  const { store, principal, task } = context;
  try {
    return store.readEarlierGeneralHistory(principal, task.taskId, true);
  } catch (error) {
    throw new KnownHistoryUnverified({ cause: error });
  }
}

export function collectKnownExclusions(context: PromptContext): MessageExclusions {
  return readKnownHistory(context).exclusions;
}

function verifyKnownHistory(context: PromptContext, history: MessageIdentity[], targetId?: string) {
  if (!hasHistory({ history })) throw new KnownHistoryUnverified();
  const { exclusions, checkpoints, heldHandoff } = readKnownHistory(context);
  if (heldHandoff && targetId !== heldHandoff.targetId) throw new KnownHistoryUnverified();
  const checkpointIds = new Set<string>();
  let current = history;
  let retainedEnd = 0;
  for (const checkpoint of checkpoints.reverse()) {
    for (const row of checkpoint.rows) checkpointIds.add(row.id);
    const retained = retainedHistory(current, checkpoint, targetId);
    retainedEnd = Math.max(retainedEnd, retained.length);
    if (checkpoint.released) {
      // Compare older proofs to the next proven baseline, even after their prompt anchors roll out of today's window.
      current = checkpoint.history;
      retainedEnd = 0;
      checkpointIds.clear();
    }
  }
  if (current.slice(retainedEnd).some(row => checkpointIds.has(row.id))) throw new KnownHistoryUnverified();
  return { exclusions, heldHandoff };
}

async function verifyHeldTurn(context: PromptContext, muse: ManagedChat, chat: MainChat, history: MessageIdentity[],
  handoff: NonNullable<ReturnType<typeof verifyKnownHistory>['heldHandoff']>) {
  const { store, principal } = context;
  const { outgoingId, turn, taskId } = handoff;
  const index = history.findIndex(row => row.id === outgoingId && row.turn === turn && row.role === 'user');
  if (index < 0 || !muse.recover) throw new KnownHistoryUnverified();
  const observer = await muse.recover(store, principal, taskId);
  const saved = new Map(store.listMessages(principal, taskId).map(row => [row.museMessageId, row]));
  const prompt = saved.get(outgoingId);
  if (!prompt || observer.targetId !== handoff.targetId || !observer.resume) throw new KnownHistoryUnverified();
  // An anchored read exposes the bodies of verified replies with a different turn label.
  const resumed = await observer.resume(prompt.content);
  if (resumed.targetId !== chat.targetId || resumed.baseline.documentEpoch !== chat.baseline.documentEpoch) {
    throw new KnownHistoryUnverified();
  }
  if (handoff.externalBodies) {
    if (!await resumed.proveHeldTranscript?.(history, handoff.externalBodies)) throw new KnownHistoryUnverified();
    return handoff.externalBodies;
  }
  const snapshot = await resumed.readReady?.(history.slice(0, index), history[index], history.slice(index + 1));
  if (!snapshot || snapshot.busy || snapshot.pendingOutgoing || appendedMessages({ messages: history }, snapshot).length) {
    throw new KnownHistoryUnverified();
  }
  const observed = new Map(snapshot.messages.slice(index).map(row => [row.id, row]));
  const bodies: ChatMessage[] = [];
  for (const [id, message] of saved) {
    const row = observed.get(id);
    if (!row || !('text' in row) || message.content !== row.text) throw new KnownHistoryUnverified();
    bodies.push(row);
  }
  return bodies;
}

export async function submitPrompt(context: PromptContext, muse: ManagedChat) {
  const { principal, task, store, signal } = context;
  const { taskId, instruction } = task;
  if (task.problemCode === REPLY_PROVENANCE_HELD) return;
  const preparedChat = await muse.prepare();
  if (context.receivedAt !== undefined) context.timing?.('prepared', context.receivedAt);
  if (signal.aborted) throw new Error('Stopping');
  const initial = preparedChat.baseline;
  let known = verifyKnownHistory(context, initial.messages, initial.documentEpoch !== undefined ? preparedChat.targetId : undefined);
  const refreshed = await preparedChat.wakeIfIdle?.(signal, context.timing);
  if (signal.aborted) throw new Error('Stopping');
  if (refreshed) {
    const { baseline, targetId } = refreshed;
    if (!targetId || targetId !== preparedChat.targetId || initial.documentEpoch === undefined ||
        baseline.documentEpoch !== initial.documentEpoch || baseline.busy) throw new KnownHistoryUnverified();
    // Wake may clip the leading history, but must never add or change a retained row.
    if (initial.messages.length || baseline.messages.length) {
      const { trim } = retainedHistory(baseline.messages,
        { rows: initial.messages, history: initial.messages, confirmed: false, released: true }, targetId);
      if (!initial.messages.slice(trim).every((row, index) => sameIdentity(row, baseline.messages[index]))) {
        throw new KnownHistoryUnverified();
      }
    }
    known = verifyKnownHistory(context, baseline.messages, targetId);
  }
  const chat = refreshed ?? preparedChat;
  const { baseline } = chat;
  const history = baseline.messages.map(({ id, turn, role }) => ({ id, turn, role }));
  const targetId = baseline.documentEpoch !== undefined ? chat.targetId : undefined;
  const { exclusions, heldHandoff } = known;
  const priorTurns = new Set([...exclusions.turns, ...history.map(row => row.turn)]);
  const priorIds = new Set(exclusions.ids);
  const heldBodies = heldHandoff && !signal.aborted ? await verifyHeldTurn(context, muse, chat, history, heldHandoff) : undefined;
  if (signal.aborted) throw new Error('Stopping');
  const prepared = store.recordTaskCheckpoint(principal, taskId, {
    expectedRevision: task.checkpointRevision, checkpoint: JSON.stringify({ history }), problemCode: null,
  });
  const claim = store.claimAction(principal, { kind: 'prompt', taskId }, randomUUID());
  if (!claim.won) return;
  const { action, claimToken } = claim;
  try {
    await chat.submit(instruction, signal, heldBodies, context.timing);
    if (context.receivedAt !== undefined) context.timing?.('submitted', context.receivedAt);
  } catch (error) {
    if (error instanceof PromptNotDispatched || error instanceof HeldTranscriptChanged || error instanceof PromptRejectedBeforeInsert) {
      const reason = error instanceof PromptRejectedBeforeInsert ? 'muse-rejected-before-insert' :
        error instanceof HeldTranscriptChanged ? 'held-transcript-changed-before-send' : 'muse-logout-before-send';
      store.cancelUnsentPrompt(principal, action.actionId, claimToken, reason);
      throw error;
    }
    store.recordOutcome(principal, action.actionId, claimToken, 'uncertain');
    throw new Error('Prompt outcome unknown');
  }
  try {
    let pending: MessageIdentity | undefined;
    let pendingFollowing: MessageIdentity[] | undefined;
    let hydrationReads = 0;
    let provisional: string | undefined;
    for (let attempt = 0; attempt < 30 && !signal.aborted; attempt++) {
      const snapshot = await chat.read(history, pending, pendingFollowing, exclusions);
      const observedAt = performance.now();
      const [outgoing, ...following] = appendedMessages(baseline, snapshot);
      if (pending && (!sameIdentity(pending, outgoing) ||
          pendingFollowing?.some((row, index) => !sameIdentity(row, following[index])))) break;
      if (!outgoing) {
        await chat.waitForChange(350);
        continue;
      }
      if (outgoing.role !== 'user' ||
          priorTurns.has(outgoing.turn) || priorIds.has(outgoing.id) || following.some(row => row.role !== 'assistant')) break;
      if (targetId && snapshot.pendingOutgoing && !('text' in outgoing) && hydrationReads < MAX_OUTGOING_HYDRATION_READS) {
        pending = outgoing;
        pendingFollowing = following.map(({ id, turn, role }) => ({ id, turn, role }));
        hydrationReads++;
        await chat.waitForChange(350);
        continue;
      }
      if (!('text' in outgoing) || outgoing.text !== instruction) break;
      // The live composer briefly appends a client UUID, then replaces it on server acceptance.
      // Keep the original baseline, target, document and exact text checks on every read.
      if (targetId && !pending && !following.length && outgoing.turn === outgoing.id &&
          /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(outgoing.id) &&
          (!provisional || provisional === outgoing.id)) {
        if (!provisional && context.receivedAt !== undefined) context.timing?.('visible', context.receivedAt);
        provisional = outgoing.id;
        await chat.waitForChange(350);
        continue;
      }
      const observation = targetId ? {
        targetId, following: following.map(({ id, turn, role }) => ({ id, turn, role })),
      } : undefined;
      const excludedTurns = excludeTurnsWithOldIds(priorTurns, priorIds, following);
      const unlinked = following.some(row => row.turn !== outgoing.turn && !excludedTurns.has(row.turn));
      store.confirmPrompt(principal, { actionId: action.actionId, claimToken, outgoingId: outgoing.id }, {
        expectedRevision: prepared.checkpointRevision,
        checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn, observation }),
        problemCode: !observation && unlinked ? REPLY_PROVENANCE_HELD : null });
      if (context.receivedAt !== undefined) context.timing?.('confirmed', context.receivedAt);
      return { chat, baseline, snapshot, outgoing, observation, exclusions, observedAt };
    }
  } catch (error) {
    // Neither a control error nor a lost click response rules out acceptance.
    store.recordOutcome(principal, action.actionId, claimToken, 'uncertain');
    if (error instanceof WorkspaceBlocked && error.reason === 'muse-login-required') throw error;
    throw new Error('Prompt outcome unknown');
  }
  store.recordOutcome(principal, action.actionId, claimToken, 'uncertain');
  throw new Error('Prompt unconfirmed');
}
