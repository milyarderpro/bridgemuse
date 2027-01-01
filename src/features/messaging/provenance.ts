import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { KnownHistoryUnverified, readConversationAppend } from '../../database/general-checkpoint.ts';
import type { ChatBaseline, MainChat } from '../../muse/main-chat.ts';
import type { PromptContext } from './prompt.ts';
import { READY_STABILITY_MS } from './replies.ts';
import { deliverStoredReply, isStoredReplyDelivered, type DeliverText } from './text-delivery.ts';

class ConversationObservationChanged extends Error {
  readonly baseline: ChatBaseline;
  readonly targetId: string;
  readonly historyLength: number;

  constructor(baseline: ChatBaseline, targetId: string, historyLength: number) {
    super('Conversation observation changed');
    this.baseline = baseline;
    this.targetId = targetId;
    this.historyLength = historyLength;
  }
}

/** Bound retries with no proven progress; a genuine append is further observation of the same conversation. */
export async function recheckConversation<T>(signal: PromptContext['signal'], read: (epoch?: number) => Promise<T>, epoch?: number) {
  let last: ConversationObservationChanged | undefined;
  let unchangedFailures = 0;
  while (true) {
    try {
      return await read(epoch);
    } catch (error) {
      if (!(error instanceof ConversationObservationChanged) || signal.aborted) throw error;
      if (last?.targetId === error.targetId && readConversationAppend(error.baseline.messages, { rows: last.baseline.messages,
        history: last.baseline.messages.slice(0, last.historyLength), trimThrough: last.baseline.messages.length },
      error.targetId).appended.length) unchangedFailures = 0;
      else if (++unchangedFailures >= 3) throw error;
      last = error;
      epoch ??= last.baseline.documentEpoch;
    }
  }
}

/** A released task provides the storage anchor, never a prompt association for new text. */
export async function refreshConversation(context: PromptContext, chat: Pick<MainChat, 'baseline' | 'targetId' | 'readConversation'>,
  send: DeliverText, successorId?: string) {
  const { store, principal, task, signal } = context;
  const proof = store.readProvenanceAnchor(principal, task.taskId);
  const { baseline, targetId } = chat;
  if (targetId !== proof.targetId || !chat.readConversation || !baseline.documentEpoch || baseline.busy || signal.aborted) {
    throw new KnownHistoryUnverified();
  }
  const { trim, prefix, appended } = readConversationAppend(baseline.messages, proof, targetId);
  const historyLength = prefix + Math.max(0, proof.history.length - trim);
  if (appended.length) {
    const knownIds = new Set(store.readEarlierGeneralHistory(principal, task.taskId).exclusions.ids);
    if (appended.some(row => knownIds.has(row.id))) throw new KnownHistoryUnverified();
  }
  const hiddenIds = new Set(proof.rows.slice(0, trim).map(row => row.id));
  if ([...proof.replies.values()].some(reply => hiddenIds.has(reply.museMessageId) && !isStoredReplyDelivered(context, reply))) {
    throw new KnownHistoryUnverified();
  }
  const bodies = proof.bodies.filter(row => !hiddenIds.has(row.id));
  const unclassified = [...(proof.classified ? [] : proof.following.filter(row => !proof.replies.has(row.id))), ...appended];
  const { messages: history } = baseline;
  const first = await chat.readConversation(history, bodies, unclassified);
  if (!first || first.busy || signal.aborted) throw new ConversationObservationChanged(baseline, targetId, historyLength);
  // In the unchanged case there are no new bodies to authorize. The Send guard repeats this proof.
  if (prefix || unclassified.length || !store.isProvenanceSlotReleased(principal, task.taskId)) {
    await delay(READY_STABILITY_MS, undefined, { signal: signal instanceof AbortSignal ? signal : undefined });
    if (signal.aborted) throw new ConversationObservationChanged(baseline, targetId, historyLength);
    const repeated = await chat.readConversation(history, bodies, unclassified);
    if (signal.aborted || !isDeepStrictEqual(first, repeated)) throw new ConversationObservationChanged(baseline, targetId, historyLength);
  }
  if (prefix || unclassified.length || !proof.classified) {
    const observed = new Map(first.messages.map(row => [row.id, row]));
    const classified = unclassified.map(row => {
      const result = observed.get(row.id);
      if (!result) throw new KnownHistoryUnverified();
      return result;
    });
    store.stageProvenanceAppend(principal, proof, history, classified, successorId);
  }
  if (!store.isProvenanceSlotReleased(principal, task.taskId)) {
    const staged = store.readProvenanceAnchor(principal, task.taskId);
    for (const reply of staged.replies.values()) await deliverStoredReply(context, reply, send);
    if (signal.aborted) throw new ConversationObservationChanged(baseline, targetId, historyLength);
    const delivered = store.readProvenanceAnchor(principal, task.taskId);
    store.releaseProvenanceSlot(principal, delivered, successorId);
    return { bodies: delivered.bodies.filter(row => !hiddenIds.has(row.id)), historyLength };
  }
  return { bodies, historyLength };
}
