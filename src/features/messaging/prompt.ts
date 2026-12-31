import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import type { Task } from '../../database/tasks.ts';
import type { ChatMessage, ChatSnapshot, MessageIdentity } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import type { BridgeStore } from './general.ts';

export interface PromptContext {
  principal: TelegramPrincipal;
  store: BridgeStore;
  task: Task;
  signal: Pick<AbortSignal, 'aborted'>;
}

/** Require an append to the observed history, never just a matching last line. */
export function newMessages(baseline: { messages: MessageIdentity[] }, snapshot: ChatSnapshot): ChatMessage[] {
  if (baseline.messages.some((previous, index) => {
    const current = snapshot.messages[index];
    return current?.id !== previous.id || current.turn !== previous.turn || current.role !== previous.role;
  })) throw new Error('History changed');
  const ids = new Set<string>();
  for (const message of snapshot.messages) {
    if (!message.id.trim() || !message.turn.trim() || ids.has(message.id)) throw new Error('Ambiguous message');
    ids.add(message.id);
  }
  const previousTurns = new Set(baseline.messages.map(row => row.turn));
  const added: ChatMessage[] = [];
  for (const row of snapshot.messages.slice(baseline.messages.length)) {
    if (row.role === 'assistant' && previousTurns.has(row.turn)) {
      if (!added.length) throw new Error('Unexpected append before prompt');
      continue;
    }
    if (!('text' in row) || typeof row.text !== 'string') throw new Error('Unverified message text');
    added.push(row);
  }
  return added;
}

export async function submitPrompt(context: PromptContext, muse: ManagedChat) {
  const { principal, task, store, signal } = context;
  const { taskId, instruction } = task;
  const chat = await muse.prepare();
  if (signal.aborted) throw new Error('Stopping');
  const { baseline } = chat;
  const history = baseline.messages.map(({ id, turn, role }) => ({ id, turn, role }));
  const prepared = store.recordTaskCheckpoint(principal, taskId, {
    expectedRevision: task.checkpointRevision, checkpoint: JSON.stringify({ history }), problemCode: null,
  });
  const claim = store.claimAction(principal, { kind: 'prompt', taskId }, randomUUID());
  if (!claim.won) return;
  const { action, claimToken } = claim;
  try {
    await chat.submit(instruction, signal);
    for (let attempt = 0; attempt < 30 && !signal.aborted; attempt++) {
      const snapshot = await chat.read(history);
      const added = newMessages(baseline, snapshot);
      if (!added.length) {
        await delay(500);
        continue;
      }
      const [outgoing] = added;
      if (outgoing.role !== 'user' || outgoing.text !== instruction || history.some(row => row.turn === outgoing.turn) ||
          added.slice(1).some(row => row.role === 'user')) break;
      store.saveMessage(principal, { taskId, museMessageId: outgoing.id, role: 'requester', position: 0,
        version: 1, content: instruction });
      store.recordTaskCheckpoint(principal, taskId, { expectedRevision: prepared.checkpointRevision,
        checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn }), problemCode: null });
      store.recordOutcome(principal, action.actionId, claimToken, 'confirmed', outgoing.id);
      return { chat, baseline, snapshot, outgoing };
    }
  } catch {
    // Neither a control error nor a lost click response rules out acceptance.
    store.recordOutcome(principal, action.actionId, claimToken, 'uncertain');
    throw new Error('Prompt outcome unknown');
  }
  store.recordOutcome(principal, action.actionId, claimToken, 'uncertain');
  throw new Error('Prompt unconfirmed');
}
