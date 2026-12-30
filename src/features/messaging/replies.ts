import { randomUUID } from 'node:crypto';
import type { Task } from '../../database/tasks.ts';
import type { ChatMessage, ChatSnapshot, MainChat } from '../../muse/main-chat.ts';
import { newMessages, type PromptContext } from './prompt.ts';

export type DeliverText = (destination: Task['destination'], text: string) => Promise<string>;

async function deliverReply(context: PromptContext, message: ChatMessage, position: number, send: DeliverText) {
  const { store, principal, task } = context;
  const taskId = task.taskId;
  const saved = store.saveMessage(principal, { taskId, museMessageId: message.id, role: 'muse',
    position, version: 1, content: message.text });
  const delivery = store.prepareDelivery(principal, { deliveryId: randomUUID(), taskId,
    source: { kind: 'message', museMessageId: saved.museMessageId }, version: saved.version, part: 0 });
  const claim = store.claimAction(principal, { kind: 'delivery', deliveryId: delivery.deliveryId }, randomUUID());
  if (!claim.won) {
    if (claim.action.status === 'confirmed') return;
    throw new Error('Earlier delivery unresolved');
  }
  const { action, claimToken } = claim;
  let telegramId: string;
  try {
    telegramId = await send(action.destination, saved.content);
  } catch {
    store.recordOutcome(principal, action.actionId, claimToken, 'uncertain');
    throw new Error('Delivery unconfirmed');
  }
  store.recordOutcome(principal, action.actionId, claimToken, 'confirmed', telegramId);
}

export async function mirrorReplies(context: PromptContext, accepted: {
  chat: MainChat; snapshot: ChatSnapshot; outgoing: ChatMessage;
}, send: DeliverText): Promise<void> {
  const { chat, outgoing } = accepted;
  let snapshot = accepted.snapshot;
  const knownTurns = new Set(chat.baseline.messages.map(row => row.turn));
  const mirrored: ChatMessage[] = [];
  while (!context.signal.aborted) {
    const [request, ...following] = newMessages(chat.baseline, snapshot);
    if (request?.id !== outgoing.id || request.role !== 'user' || request.turn !== outgoing.turn ||
        request.text !== outgoing.text || following.some(row => row.role !== 'assistant' ||
          (row.turn !== request.turn && !knownTurns.has(row.turn)))) throw new Error('Turn changed');
    const replies = following.filter(row => row.turn === request.turn);
    if (mirrored.some((prior, index) => replies[index]?.id !== prior.id || replies[index].text !== prior.text)) {
      throw new Error('Reply order or version changed');
    }
    for (const reply of replies.slice(mirrored.length)) {
      if (!reply.text.trim() || context.signal.aborted) break;
      await deliverReply(context, reply, mirrored.length + 1, send);
      mirrored.push(reply);
    }
    // VS1 has no proven completion signal. A DOM mutation only triggers another authorized read.
    if (context.signal.aborted) return;
    await chat.waitForChange();
    if (!context.signal.aborted) snapshot = await chat.read();
  }
}
