import type { ChatMessage, ChatSnapshot } from '../../muse/main-chat.ts';
import type { ChatObserver } from '../../muse/managed-chat.ts';
import { appendedMessages, hasUnlinkedReply, REPLY_PROVENANCE_HELD, type PromptContext } from './prompt.ts';
import { DeliveryCoolingDown, deliverStoredReply, type DeliverText } from './text-delivery.ts';

export async function mirrorMessage(context: PromptContext, message: ChatMessage, position: number, send: DeliverText) {
  const { store, principal, task } = context;
  const prior = store.listMessages(principal, task.taskId).findLast(row => row.museMessageId === message.id);
  if (prior && (prior.position !== position || prior.role !== 'muse')) throw new Error('Reply position changed');
  if (context.signal.aborted) return;
  const saved = prior?.content === message.text ? prior : store.saveMessage(principal, {
    taskId: task.taskId, museMessageId: message.id, role: 'muse', position,
    version: (prior?.version ?? 0) + 1, content: message.text,
  });
  if (saved.position !== position || saved.role !== 'muse') throw new Error('Reply position changed');
  await deliverStoredReply(context, saved, send);
}

export async function mirrorReplies(context: PromptContext, accepted: {
  chat: ChatObserver; snapshot: ChatSnapshot; outgoing: ChatMessage;
  baseline: Parameters<typeof appendedMessages>[0];
}, send: DeliverText): Promise<void> {
  const { chat, outgoing } = accepted;
  const { store, principal, task, signal } = context;
  if (store.getTask(principal, task.taskId).problemCode === REPLY_PROVENANCE_HELD) throw new Error('Reply provenance held');
  const baseline = accepted.baseline;
  const priorTurns = new Set(baseline.messages.map(message => message.turn));
  let snapshot = accepted.snapshot;
  const mirrored = new Map<string, string | undefined>(store.listMessages(principal, task.taskId)
    .filter(row => row.role === 'muse').map(row => [row.museMessageId, undefined]));
  while (true) {
    const [request, ...following] = appendedMessages(baseline, snapshot);
    if (request?.id !== outgoing.id || request.role !== 'user' || request.turn !== outgoing.turn ||
        !('text' in request) || request.text !== outgoing.text) throw new Error('Turn changed');
    // Persist the hold even when shutdown races with an in-flight read.
    if (hasUnlinkedReply(priorTurns, outgoing.turn, following)) {
      const saved = store.getTask(principal, task.taskId);
      if (saved.problemCode !== REPLY_PROVENANCE_HELD) {
        store.recordTaskCheckpoint(principal, task.taskId, { expectedRevision: saved.checkpointRevision,
          checkpoint: saved.checkpoint, problemCode: REPLY_PROVENANCE_HELD });
      }
      throw new Error('Turn changed');
    }
    if (signal.aborted) return;
    const replies: ChatMessage[] = [];
    for (const row of following) {
      if (row.role !== 'assistant') throw new Error('Turn changed');
      if (priorTurns.has(row.turn)) continue;
      if (!('text' in row) || typeof row.text !== 'string') throw new Error('Unverified message text');
      replies.push(row);
    }
    if ([...mirrored.keys()].some((id, index) => replies[index]?.id !== id)) throw new Error('Reply order changed');
    for (const [index, reply] of replies.entries()) {
      if (signal.aborted || (!reply.text.trim() && !mirrored.has(reply.id))) break;
      if (mirrored.get(reply.id) === reply.text) continue;
      try {
        await mirrorMessage(context, reply, index + 1, send);
      } catch (error) {
        if (!(error instanceof DeliveryCoolingDown)) throw error;
        // Inspect the turn again before retrying: Muse can supersede this part during cooldown.
        mirrored.set(reply.id, undefined);
        break;
      }
      mirrored.set(reply.id, reply.text);
    }
    // VS1 has no proven completion signal. A DOM mutation only triggers another authorized read.
    if (signal.aborted) return;
    await chat.waitForChange();
    if (signal.aborted) return;
    snapshot = await chat.read(baseline.messages, { id: outgoing.id, turn: outgoing.turn, role: 'user' });
  }
}
