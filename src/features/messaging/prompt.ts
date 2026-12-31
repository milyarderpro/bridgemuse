import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import { excludeTurnsWithOldIds, hasHistory, isMessageIdentity, sameIdentity } from '../../database/general-checkpoint.ts';
import type { Task } from '../../database/tasks.ts';
import { PromptNotDispatched, WorkspaceBlocked, type ChatSnapshot, type MessageExclusions, type MessageIdentity } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import type { BridgeStore } from './general.ts';

export interface PromptContext {
  principal: TelegramPrincipal;
  store: BridgeStore;
  task: Task;
  signal: Pick<AbortSignal, 'aborted'>;
}

export const REPLY_PROVENANCE_HELD = 'reply-provenance-held';
export const KNOWN_HISTORY_UNVERIFIED = 'known-history-unverified';
export class KnownHistoryUnverified extends Error {
  constructor(options?: ErrorOptions) { super(KNOWN_HISTORY_UNVERIFIED, options); }
}

const OBSERVED_HISTORY_WINDOW = 40;
const MAX_LEADING_ASSISTANT_TRIM = 2;
const MAX_LEADING_ASSISTANT_RELABELS = 2;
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

/** Admission allows the observed leading rollover, with continuity anchored in the rows, not a past CDP target. */
function verifyKnownHistory(context: PromptContext, history: MessageIdentity[], targetId?: string): MessageExclusions {
  if (!hasHistory({ history })) throw new KnownHistoryUnverified();
  const { exclusions, checkpoints } = readKnownHistory(context);
  const checkpointIds = new Set<string>();
  let current = history;
  let retainedEnd = 0;
  for (const { rows: known, history: previousBaseline, confirmed, released } of checkpoints.reverse()) {
    for (const row of known) checkpointIds.add(row.id);
    const spansObservedWindow = released ? known.length >= OBSERVED_HISTORY_WINDOW : confirmed && previousBaseline.length === OBSERVED_HISTORY_WINDOW;
    const windowRollover = !!targetId && spansObservedWindow && current.length === OBSERVED_HISTORY_WINDOW;
    const trim = known.findIndex(row => row.id === current[0]?.id);
    const allowedTrim = released ? trim <= previousBaseline.length : trim <= MAX_LEADING_ASSISTANT_TRIM &&
      known.slice(0, trim).every(row => row.role === 'assistant');
    if (trim < 0 || (trim > 0 && (!windowRollover || !allowedTrim))) throw new KnownHistoryUnverified();
    let canRelabel = windowRollover;
    const retained = known.slice(trim);
    for (const [index, row] of retained.entries()) {
      const rowInWindow = current[index];
      if (rowInWindow?.id !== row.id || rowInWindow.role !== row.role) throw new KnownHistoryUnverified();
      canRelabel = canRelabel && row.role === 'assistant' && index < MAX_LEADING_ASSISTANT_RELABELS;
      if (rowInWindow.turn !== row.turn && !canRelabel) {
        throw new KnownHistoryUnverified();
      }
    }
    if (released && current.length !== retained.length) throw new KnownHistoryUnverified();
    if (trim || (windowRollover && retained[0].turn !== current[0].turn)) {
      const tail = current.slice(retained.length);
      if (tail.length > 1 || tail.some(row => row.role !== 'assistant')) throw new KnownHistoryUnverified();
    }
    retainedEnd = Math.max(retainedEnd, retained.length);
    if (released) {
      // Compare older proofs to the next proven baseline, even after their prompt anchors roll out of today's window.
      current = previousBaseline;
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
  if (signal.aborted) throw new Error('Stopping');
  const { baseline } = chat;
  const history = baseline.messages.map(({ id, turn, role }) => ({ id, turn, role }));
  const targetId = baseline.documentEpoch !== undefined ? chat.targetId : undefined;
  const exclusions = verifyKnownHistory(context, history, targetId);
  const priorTurns = new Set([...exclusions.turns, ...history.map(row => row.turn)]);
  const priorIds = new Set(exclusions.ids);
  const prepared = store.recordTaskCheckpoint(principal, taskId, {
    expectedRevision: task.checkpointRevision, checkpoint: JSON.stringify({ history }), problemCode: null,
  });
  const claim = store.claimAction(principal, { kind: 'prompt', taskId }, randomUUID());
  if (!claim.won) return;
  const { action, claimToken } = claim;
  try {
    await chat.submit(instruction, signal);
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
    for (let attempt = 0; attempt < 30 && !signal.aborted; attempt++) {
      const snapshot = await chat.read(history, pending, pendingFollowing, exclusions);
      const [outgoing, ...following] = appendedMessages(baseline, snapshot);
      if (pending && (!sameIdentity(pending, outgoing) ||
          pendingFollowing?.some((row, index) => !sameIdentity(row, following[index])))) break;
      if (!outgoing) {
        await delay(500);
        continue;
      }
      if (outgoing.role !== 'user' ||
          priorTurns.has(outgoing.turn) || priorIds.has(outgoing.id) || following.some(row => row.role !== 'assistant')) break;
      if (targetId && snapshot.pendingOutgoing && !('text' in outgoing) && hydrationReads < MAX_OUTGOING_HYDRATION_READS) {
        pending = outgoing;
        pendingFollowing = following.map(({ id, turn, role }) => ({ id, turn, role }));
        hydrationReads++;
        await delay(500);
        continue;
      }
      if (!('text' in outgoing) || outgoing.text !== instruction) break;
      const observation = targetId ? {
        targetId, following: following.map(({ id, turn, role }) => ({ id, turn, role })),
      } : undefined;
      const excludedTurns = excludeTurnsWithOldIds(priorTurns, priorIds, following);
      const unlinked = following.some(row => row.turn !== outgoing.turn && !excludedTurns.has(row.turn));
      store.confirmPrompt(principal, { actionId: action.actionId, claimToken, outgoingId: outgoing.id }, {
        expectedRevision: prepared.checkpointRevision,
        checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn, observation }),
        problemCode: !observation && unlinked ? REPLY_PROVENANCE_HELD : null });
      return { chat, baseline, snapshot, outgoing, observation, exclusions };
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
