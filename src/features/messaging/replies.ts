import type { ChatMessage, ChatSnapshot } from '../../muse/main-chat.ts';
import type { ChatObserver } from '../../muse/managed-chat.ts';
import { newMessages, type PromptContext } from './prompt.ts';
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
  baseline: Parameters<typeof newMessages>[0];
}, send: DeliverText): Promise<void> {
  const { chat, outgoing } = accepted;
  const baseline = accepted.baseline;
  let snapshot = accepted.snapshot;
  const knownTurns = new Set(baseline.messages.map(row => row.turn));
  const mirrored = new Map<string, string | undefined>(context.store.listMessages(context.principal, context.task.taskId)
    .filter(row => row.role === 'muse').map(row => [row.museMessageId, undefined]));
  while (!context.signal.aborted) {
    const [request, ...following] = newMessages(baseline, snapshot);
    if (request?.id !== outgoing.id || request.role !== 'user' || request.turn !== outgoing.turn ||
        request.text !== outgoing.text || following.some(row => row.role !== 'assistant' ||
          (row.turn !== request.turn && !knownTurns.has(row.turn)))) throw new Error('Turn changed');
    const replies = following.filter(row => row.turn === request.turn);
    if ([...mirrored.keys()].some((id, index) => replies[index]?.id !== id)) throw new Error('Reply order changed');
    for (const [index, reply] of replies.entries()) {
      if (context.signal.aborted || (!reply.text.trim() && !mirrored.has(reply.id))) break;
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
    if (context.signal.aborted) return;
    await chat.waitForChange();
    if (!context.signal.aborted) snapshot = await chat.read();
  }
}
