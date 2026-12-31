import type { ChatMessage, ChatSnapshot, MessageExclusions, MessageIdentity } from '../../muse/main-chat.ts';
import type { ChatObserver } from '../../muse/managed-chat.ts';
import { appendedMessages, excludeTurnsWithOldIds, REPLY_PROVENANCE_HELD, type ChatObservation, type PromptContext } from './prompt.ts';
import { DeliveryCoolingDown, deliverStoredReply, isStoredReplyDelivered, type DeliverText } from './text-delivery.ts';

export async function mirrorMessage(context: PromptContext, message: ChatMessage, position: number, send: DeliverText,
  role: 'muse' | 'conversation' = 'muse') {
  const { store, principal, task } = context;
  const prior = store.listMessages(principal, task.taskId).findLast(row => row.museMessageId === message.id);
  if (prior && (prior.position !== position || prior.role !== role)) throw new Error('Reply position changed');
  if (context.signal.aborted) return;
  const saved = prior?.content === message.text ? prior : store.saveMessage(principal, {
    taskId: task.taskId, museMessageId: message.id, role, position,
    version: (prior?.version ?? 0) + 1, content: message.text,
  });
  await deliverStoredReply(context, saved, send);
}

export async function mirrorReplies(context: PromptContext, accepted: {
  chat: ChatObserver; snapshot: ChatSnapshot; outgoing: ChatMessage;
  baseline: Parameters<typeof appendedMessages>[0]; observation?: ChatObservation; exclusions?: MessageExclusions; live?: true;
}, send: DeliverText): Promise<void> {
  const { chat, outgoing } = accepted;
  const { store, principal, task, signal } = context;
  if (store.getTask(principal, task.taskId).problemCode === REPLY_PROVENANCE_HELD) throw new Error('Reply provenance held');
  const { baseline, observation, exclusions } = accepted;
  if (observation && observation.targetId !== chat.targetId) throw new Error('Observation target changed');
  const canReadUnlinked = !!observation && accepted.live === true;
  const priorTurns = new Set([...(exclusions?.turns ?? []), ...baseline.messages.map(message => message.turn)]);
  const priorIds = new Set(exclusions?.ids);
  if (priorTurns.has(outgoing.turn) || priorIds.has(outgoing.id)) throw new Error('Turn changed');
  let snapshot = accepted.snapshot;
  let observed = observation?.following;
  const verifiedUnlinked = new Set<string>();
  const identity: MessageIdentity = { id: outgoing.id, turn: outgoing.turn, role: 'user' };
  const savedMessages = new Map(store.listMessages(principal, task.taskId)
    .filter(row => row.role !== 'requester').map(row => [row.museMessageId, row]));
  const mirrored = new Map<string, string | undefined>([...savedMessages.keys()].map(id => [id, undefined]));
  const resolvedUnlinked = new Set<string>();
  if (!canReadUnlinked) {
    // A durable receipt can resolve an existing observation even though recovery cannot read its body.
    const excludedTurns = excludeTurnsWithOldIds(priorTurns, priorIds, observation?.following ?? []);
    for (const row of observation?.following ?? []) {
      if (row.turn === outgoing.turn || excludedTurns.has(row.turn)) continue;
      const saved = savedMessages.get(row.id);
      if (saved?.role === 'conversation' && isStoredReplyDelivered(context, saved)) resolvedUnlinked.add(row.id);
    }
  }
  async function read() {
    return chat.read(baseline.messages, identity, observed, exclusions);
  }
  while (true) {
    const [request, ...following] = appendedMessages(baseline, snapshot);
    if (request?.id !== outgoing.id || request.role !== 'user' || request.turn !== outgoing.turn ||
        !('text' in request) || request.text !== outgoing.text) throw new Error('Turn changed');
    if (following.some(row => row.role !== 'assistant')) throw new Error('Turn changed');
    const excludedTurns = excludeTurnsWithOldIds(priorTurns, priorIds, following);
    const unlinked = following.filter(row => row.turn !== outgoing.turn && !excludedTurns.has(row.turn) && !resolvedUnlinked.has(row.id));
    if (observation && observed) {
      appendedMessages({ messages: [...baseline.messages, identity, ...observed] }, snapshot);
      if (following.length > observed.length) {
        observed = following.map(({ id, turn, role }) => ({ id, turn, role }));
        const saved = store.getTask(principal, task.taskId);
        store.recordTaskCheckpoint(principal, task.taskId, { expectedRevision: saved.checkpointRevision,
          checkpoint: JSON.stringify({ history: baseline.messages, outgoingId: outgoing.id, turn: outgoing.turn,
            observation: { targetId: observation.targetId, following: observed } }), problemCode: saved.problemCode });
      }
    }
    const newUnlinked = unlinked.filter(row => !verifiedUnlinked.has(row.id));
    // Persist the hold even when shutdown races with an in-flight read.
    if (unlinked.some(row => !canReadUnlinked || (verifiedUnlinked.has(row.id) && !('text' in row)))) {
      const saved = store.getTask(principal, task.taskId);
      if (saved.problemCode !== REPLY_PROVENANCE_HELD) {
        store.recordTaskCheckpoint(principal, task.taskId, { expectedRevision: saved.checkpointRevision,
          checkpoint: saved.checkpoint, problemCode: REPLY_PROVENANCE_HELD });
      }
      throw new Error('Turn changed');
    }
    if (signal.aborted) return;
    // Require the same identities in a second managed read before reading unlinked text.
    if (newUnlinked.length) {
      for (const row of newUnlinked) verifiedUnlinked.add(row.id);
      snapshot = await read();
      continue;
    }
    const replies: ChatSnapshot['messages'] = [];
    for (const row of following) {
      if (excludedTurns.has(row.turn)) continue;
      if (!resolvedUnlinked.has(row.id) && (!('text' in row) || typeof row.text !== 'string')) throw new Error('Unverified message text');
      replies.push(row);
    }
    if ([...mirrored.keys()].some((id, index) => replies[index]?.id !== id)) throw new Error('Reply order changed');
    for (const [index, reply] of replies.entries()) {
      if (resolvedUnlinked.has(reply.id)) continue;
      if (!('text' in reply)) throw new Error('Unverified message text');
      if (signal.aborted || (!reply.text.trim() && !mirrored.has(reply.id))) break;
      if (mirrored.get(reply.id) === reply.text) continue;
      try {
        await mirrorMessage(context, reply, index + 1, send, reply.turn === outgoing.turn ? 'muse' : 'conversation');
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
    snapshot = await read();
  }
}
