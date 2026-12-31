import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import { isIdentifier } from '../../database/sqlite.ts';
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

export interface ChatObservation {
  targetId: string;
  following: MessageIdentity[];
}

function isMessageIdentity(value: unknown): value is MessageIdentity {
  return !!value && typeof value === 'object' && 'id' in value && isIdentifier(value.id) &&
    'turn' in value && isIdentifier(value.turn) && 'role' in value && (value.role === 'user' || value.role === 'assistant');
}

function hasHistory(value: unknown): value is { history: MessageIdentity[] } {
  return !!value && typeof value === 'object' && 'history' in value && Array.isArray(value.history) &&
    value.history.every(isMessageIdentity) && new Set(value.history.map(row => row.id)).size === value.history.length;
}

function isChatObservation(value: unknown): value is ChatObservation {
  return !!value && typeof value === 'object' && 'targetId' in value && isIdentifier(value.targetId) &&
    'following' in value && Array.isArray(value.following) && value.following.every(row => isMessageIdentity(row) && row.role === 'assistant');
}

export function readConfirmedCheckpoint(value: unknown, outgoingId: unknown) {
  if (!hasHistory(value) || !('outgoingId' in value) || !isIdentifier(value.outgoingId) || value.outgoingId !== outgoingId ||
      !('turn' in value) || !isIdentifier(value.turn)) throw new Error('Checkpoint unverified');
  const observation = 'observation' in value ? value.observation : undefined;
  if (observation !== undefined && !isChatObservation(observation)) throw new Error('Observation checkpoint unverified');
  const identities = [...value.history, ...(observation?.following ?? [])];
  if (identities.some(row => row.id === outgoingId) || value.history.some(row => row.turn === value.turn) ||
      new Set(identities.map(row => row.id)).size !== identities.length) throw new Error('Checkpoint identities unverified');
  return { history: value.history, outgoingId: value.outgoingId, turn: value.turn, observation };
}

/** Require an append to the observed history, never just a matching last line. */
export function appendedMessages(baseline: { messages: MessageIdentity[] }, snapshot: ChatSnapshot): ChatSnapshot['messages'] {
  if (baseline.messages.some((previous, index) => {
    const current = snapshot.messages[index];
    return current?.id !== previous.id || current.turn !== previous.turn || current.role !== previous.role;
  })) throw new Error('History changed');
  const ids = new Set<string>();
  for (const message of snapshot.messages) {
    if (!isMessageIdentity(message) || ids.has(message.id)) throw new Error('Ambiguous message');
    ids.add(message.id);
  }
  return snapshot.messages.slice(baseline.messages.length);
}

function readKnownHistory(context: PromptContext) {
  const { store, principal, task } = context;
  const ids = new Set<string>();
  const turns = new Set<string>();
  const checkpoints: { rows: MessageIdentity[]; spansObservedWindow: boolean }[] = [];
  try {
    if (store.getRoute(principal, task.conversationId).navigation.kind !== 'main') throw new KnownHistoryUnverified();
    for (const previous of store.listTasks(principal, task.conversationId)) {
      if (previous.taskId === task.taskId) continue;
      if (previous.queuePosition >= task.queuePosition || !['completed', 'cancelled', 'failed'].includes(previous.status)) {
        throw new KnownHistoryUnverified();
      }
      const actions = store.listTaskActions(principal, previous.taskId);
      if (actions.some(action => action.status === 'claimed' || action.status === 'uncertain')) throw new KnownHistoryUnverified();
      const prompt = actions.find(action => action.kind === 'prompt' && action.status === 'confirmed');
      const durableIds = store.listMessageIds(principal, previous.taskId);
      if (!prompt && durableIds.length) throw new KnownHistoryUnverified();
      for (const id of durableIds) ids.add(id);
      if (!previous.checkpoint && !prompt && !durableIds.length) continue;
      const saved: unknown = JSON.parse(previous.checkpoint ?? 'null');
      if (!hasHistory(saved)) throw new KnownHistoryUnverified();
      const known = [...saved.history];
      if (prompt) {
        const { outgoingId, turn, observation } = readConfirmedCheckpoint(saved, prompt.evidence);
        known.push({ id: outgoingId, turn, role: 'user' });
        for (const row of observation?.following ?? []) known.push(row);
      }
      for (const row of known) {
        ids.add(row.id);
        turns.add(row.turn);
      }
      if (known.length) checkpoints.push({ rows: known, spansObservedWindow: !!prompt && saved.history.length === OBSERVED_HISTORY_WINDOW });
    }
  } catch (error) {
    if (error instanceof KnownHistoryUnverified) throw error;
    throw new KnownHistoryUnverified({ cause: error });
  }
  return { exclusions: { ids: [...ids], turns: [...turns] }, checkpoints };
}

export function collectKnownExclusions(context: PromptContext): MessageExclusions {
  return readKnownHistory(context).exclusions;
}

/** Admission allows the observed leading rollover, with continuity anchored in the rows, not a past CDP target. */
function verifyKnownHistory(context: PromptContext, history: MessageIdentity[], targetId?: string): MessageExclusions {
  if (!hasHistory({ history })) throw new KnownHistoryUnverified();
  const { exclusions, checkpoints } = readKnownHistory(context);
  const checkpointIds = new Set<string>();
  let retainedEnd = 0;
  for (const { rows: known, spansObservedWindow } of checkpoints) {
    for (const row of known) checkpointIds.add(row.id);
    const windowRollover = !!targetId && spansObservedWindow && history.length === OBSERVED_HISTORY_WINDOW;
    const trim = known.findIndex(row => row.id === history[0]?.id);
    if (trim < 0 || (trim > 0 && (!windowRollover || trim > MAX_LEADING_ASSISTANT_TRIM ||
        known.slice(0, trim).some(row => row.role !== 'assistant')))) throw new KnownHistoryUnverified();
    let canRelabel = windowRollover;
    const retained = known.slice(trim);
    for (const [index, row] of retained.entries()) {
      const current = history[index];
      if (current?.id !== row.id || current.role !== row.role) throw new KnownHistoryUnverified();
      if (current.turn === row.turn) {
        canRelabel = false;
      } else if (!canRelabel || index >= MAX_LEADING_ASSISTANT_RELABELS || row.role !== 'assistant') {
        throw new KnownHistoryUnverified();
      }
    }
    if (trim || (windowRollover && retained[0].turn !== history[0].turn)) {
      const tail = history.slice(retained.length);
      if (tail.length > 1 || tail.some(row => row.role !== 'assistant')) throw new KnownHistoryUnverified();
    }
    retainedEnd = Math.max(retainedEnd, retained.length);
  }
  if (history.slice(retainedEnd).some(row => checkpointIds.has(row.id))) throw new KnownHistoryUnverified();
  return exclusions;
}

export function excludeTurnsWithOldIds(turns: ReadonlySet<string>, ids: ReadonlySet<string>, following: MessageIdentity[]) {
  const excluded = new Set(turns);
  for (const row of following) if (ids.has(row.id)) excluded.add(row.turn);
  return excluded;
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
    for (let attempt = 0; attempt < 30 && !signal.aborted; attempt++) {
      const snapshot = await chat.read(history, undefined, undefined, exclusions);
      const [outgoing, ...following] = appendedMessages(baseline, snapshot);
      if (!outgoing) {
        await delay(500);
        continue;
      }
      if (outgoing.role !== 'user' || !('text' in outgoing) || outgoing.text !== instruction ||
          priorTurns.has(outgoing.turn) || priorIds.has(outgoing.id) || following.some(row => row.role !== 'assistant')) break;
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
