import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import { isIdentifier } from '../../database/sqlite.ts';
import type { Task } from '../../database/tasks.ts';
import { PromptNotDispatched, WorkspaceBlocked, type ChatSnapshot, type MessageIdentity } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import type { BridgeStore } from './general.ts';

export interface PromptContext {
  principal: TelegramPrincipal;
  store: BridgeStore;
  task: Task;
  signal: Pick<AbortSignal, 'aborted'>;
}

export const REPLY_PROVENANCE_HELD = 'reply-provenance-held';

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

export function hasUnlinkedReply(priorTurns: ReadonlySet<string>, outgoingTurn: string, following: MessageIdentity[]) {
  return following.some(row => row.role === 'assistant' && row.turn !== outgoingTurn && !priorTurns.has(row.turn));
}

/** Require an append to the observed history, never just a matching last line. */
export function appendedMessages(baseline: { messages: MessageIdentity[] }, snapshot: ChatSnapshot): ChatSnapshot['messages'] {
  if (baseline.messages.some((previous, index) => {
    const current = snapshot.messages[index];
    return current?.id !== previous.id || current.turn !== previous.turn || current.role !== previous.role;
  })) throw new Error('History changed');
  const ids = new Set<string>();
  for (const message of snapshot.messages) {
    if (!message.id || message.id !== message.id.trim() || !message.turn || message.turn !== message.turn.trim() ||
        ids.has(message.id)) throw new Error('Ambiguous message');
    ids.add(message.id);
  }
  return snapshot.messages.slice(baseline.messages.length);
}

/** A truncated or relabeled baseline must not hide an earlier known task turn. */
function coversKnownRequests(context: PromptContext, history: MessageIdentity[]) {
  const { store, principal, task } = context;
  const identities = new Map(history.map((row, position) => [row.id, { row, position }]));
  return store.listTasks(principal, task.conversationId).every(previous => {
    if (previous.taskId === task.taskId) return true;
    const prompt = store.listTaskActions(principal, previous.taskId)
      .find(action => action.kind === 'prompt' && action.status === 'confirmed');
    if (!previous.checkpoint) return !prompt;
    const saved: unknown = JSON.parse(previous.checkpoint);
    if (!hasHistory(saved)) return false;
    const known: MessageIdentity[] = [...saved.history];
    if (prompt) {
      const { outgoingId, turn, observation } = readConfirmedCheckpoint(saved, prompt.evidence);
      known.push({ id: outgoingId, turn, role: 'user' });
      for (const row of observation?.following ?? []) known.push(row);
    }
    let lastPosition = -1;
    return known.every(row => {
      const current = identities.get(row.id);
      if (!current || current.position <= lastPosition || current.row.turn !== row.turn || current.row.role !== row.role) return false;
      lastPosition = current.position;
      return true;
    });
  });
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
  if (targetId && !coversKnownRequests(context, history)) throw new Error('Known history missing');
  const priorTurns = new Set(history.map(row => row.turn));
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
      const snapshot = await chat.read(history);
      const [outgoing, ...following] = appendedMessages(baseline, snapshot);
      if (!outgoing) {
        await delay(500);
        continue;
      }
      if (outgoing.role !== 'user' || !('text' in outgoing) || outgoing.text !== instruction ||
          priorTurns.has(outgoing.turn) || following.some(row => row.role !== 'assistant')) break;
      const observation = targetId ? {
        targetId, following: following.map(({ id, turn, role }) => ({ id, turn, role })),
      } : undefined;
      store.confirmPrompt(principal, { actionId: action.actionId, claimToken, outgoingId: outgoing.id }, {
        expectedRevision: prepared.checkpointRevision,
        checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn, observation }),
        problemCode: !observation && hasUnlinkedReply(priorTurns, outgoing.turn, following) ? REPLY_PROVENANCE_HELD : null });
      return { chat, baseline, snapshot, outgoing, observation };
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
