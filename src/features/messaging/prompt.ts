import { randomUUID } from 'node:crypto';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import { excludeTurnsWithOldIds, hasHistory, isMessageIdentity, sameIdentity, retainedHistory, KnownHistoryUnverified } from '../../database/general-checkpoint.ts';
import type { Task } from '../../database/tasks.ts';
import { PromptNotDispatched, WorkspaceBlocked, type ChatSnapshot, type MessageExclusions, type MessageIdentity } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import type { BridgeStore } from './general.ts';

export interface PromptContext {
  principal: TelegramPrincipal;
  store: BridgeStore;
  task: Task;
  signal: Pick<AbortSignal, 'aborted'>;
  timing?: (stage: 'prepared' | 'submitted' | 'visible' | 'confirmed' | 'observed' | 'dispatch' | 'ack', start: number) => void;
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

function verifyKnownHistory(context: PromptContext, history: MessageIdentity[], targetId?: string): MessageExclusions {
  if (!hasHistory({ history })) throw new KnownHistoryUnverified();
  const { exclusions, checkpoints } = readKnownHistory(context);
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
  return exclusions;
}

export async function submitPrompt(context: PromptContext, muse: ManagedChat) {
  const { principal, task, store, signal } = context;
  const { taskId, instruction } = task;
  if (task.problemCode === REPLY_PROVENANCE_HELD) return;
  const chat = await muse.prepare();
  if (context.receivedAt !== undefined) context.timing?.('prepared', context.receivedAt);
  if (signal.aborted) throw new Error('Stopping');
  const { baseline } = chat;
  const history = baseline.messages.map(({ id, turn, role }) => ({ id, turn, role }));
  const targetId = baseline.documentEpoch !== undefined ? chat.targetId : undefined;
  const exclusions = verifyKnownHistory(context, history, targetId);
  const priorTurns = new Set([...exclusions.turns, ...history.map(row => row.turn)]);
  const priorIds = new Set(exclusions.ids);
  await chat.wakeIfIdle?.(signal);
  if (signal.aborted) throw new Error('Stopping');
  const prepared = store.recordTaskCheckpoint(principal, taskId, {
    expectedRevision: task.checkpointRevision, checkpoint: JSON.stringify({ history }), problemCode: null,
  });
  const claim = store.claimAction(principal, { kind: 'prompt', taskId }, randomUUID());
  if (!claim.won) return;
  const { action, claimToken } = claim;
  try {
    await chat.submit(instruction, signal);
    if (context.receivedAt !== undefined) context.timing?.('submitted', context.receivedAt);
  } catch (error) {
    if (error instanceof PromptNotDispatched) {
      store.cancelUnsentPrompt(principal, action.actionId, claimToken);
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
