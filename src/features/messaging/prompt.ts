import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import type { Task } from '../../database/tasks.ts';
import type { ChatSnapshot, MessageIdentity } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import type { BridgeStore } from './general.ts';

export interface PromptContext {
  principal: TelegramPrincipal;
  store: BridgeStore;
  task: Task;
  signal: Pick<AbortSignal, 'aborted'>;
}

export const REPLY_PROVENANCE_HELD = 'reply-provenance-held';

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
    if (!message.id.trim() || !message.turn.trim() || ids.has(message.id)) throw new Error('Ambiguous message');
    ids.add(message.id);
  }
  return snapshot.messages.slice(baseline.messages.length);
}

export async function submitPrompt(context: PromptContext, muse: ManagedChat) {
  const { principal, task, store, signal } = context;
  const { taskId, instruction } = task;
  if (task.problemCode === REPLY_PROVENANCE_HELD) return;
  const chat = await muse.prepare();
  if (signal.aborted) throw new Error('Stopping');
  const { baseline } = chat;
  const history = baseline.messages.map(({ id, turn, role }) => ({ id, turn, role }));
  const priorTurns = new Set(history.map(row => row.turn));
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
      const [outgoing, ...following] = appendedMessages(baseline, snapshot);
      if (!outgoing) {
        await delay(500);
        continue;
      }
      if (outgoing.role !== 'user' || !('text' in outgoing) || outgoing.text !== instruction ||
          priorTurns.has(outgoing.turn) || following.some(row => row.role !== 'assistant')) break;
      store.saveMessage(principal, { taskId, museMessageId: outgoing.id, role: 'requester', position: 0,
        version: 1, content: instruction });
      store.recordTaskCheckpoint(principal, taskId, { expectedRevision: prepared.checkpointRevision,
        checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn }),
        problemCode: hasUnlinkedReply(priorTurns, outgoing.turn, following) ? REPLY_PROVENANCE_HELD : null });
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
