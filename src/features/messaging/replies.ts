import { setTimeout as delay } from 'node:timers/promises';
import type { ChatMessage, ChatSnapshot, MessageExclusions, MessageIdentity } from '../../muse/main-chat.ts';
import type { ChatObserver } from '../../muse/managed-chat.ts';
import { excludeTurnsWithOldIds, sameIdentity, type ChatObservation } from '../../database/general-checkpoint.ts';
import { appendedMessages, REPLY_PROVENANCE_HELD, type PromptContext } from './prompt.ts';
import { DeliveryCoolingDown, deliverStoredReply, isStoredReplyDelivered, type DeliverText } from './text-delivery.ts';

export const READY_STABILITY_MS = 150;
const IDLE_RECHECK_MS = 300;
const MAX_IDLE_BACKOFF_MS = 2_400;

function sameTranscript(before: ChatSnapshot, after: ChatSnapshot): boolean {
  return !after.pendingOutgoing && before.messages.length === after.messages.length &&
    before.messages.every((row, index) => {
      const next = after.messages[index];
      return sameIdentity(row, next) && ('text' in row ? 'text' in next && row.text === next.text : !('text' in next));
    });
}

export function sameIdleSnapshot(before: ChatSnapshot, after: ChatSnapshot | undefined): boolean {
  return !!after && !before.busy && !after.busy && sameTranscript(before, after);
}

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

export type IdleObserver = (observe: (signal: AbortSignal, immediate?: boolean) => Promise<void>, unchanged: () => Promise<boolean>) => void;

export async function mirrorReplies(context: PromptContext, accepted: {
  chat: ChatObserver; snapshot: ChatSnapshot; outgoing: ChatMessage; observedAt?: number;
  baseline: Parameters<typeof appendedMessages>[0]; observation?: ChatObservation; exclusions?: MessageExclusions; live?: true;
  restored?: { history: MessageIdentity[]; targetId: string; released: boolean };
}, send: DeliverText, onIdle?: IdleObserver): Promise<void> {
  const { chat, outgoing } = accepted;
  const { store, principal, task } = context;
  if (store.getTask(principal, task.taskId).problemCode === REPLY_PROVENANCE_HELD) throw new Error('Reply provenance held');
  const { baseline, observation, exclusions } = accepted;
  if (observation && observation.targetId !== chat.targetId) throw new Error('Observation target changed');
  const canReadUnlinked = !!observation && accepted.live === true;
  const priorTurns = new Set([...(exclusions?.turns ?? []), ...baseline.messages.map(message => message.turn)]);
  const priorIds = new Set(exclusions?.ids);
  if (priorTurns.has(outgoing.turn) || priorIds.has(outgoing.id)) throw new Error('Turn changed');
  let snapshot = accepted.snapshot;
  let observedAt = accepted.observedAt ?? performance.now();
  let observed = observation?.following;
  // A body-only edit keeps the original checkpoint. An appended row binds a new observation
  // to the current target, while retaining old IDs that have already rolled off the page.
  let checkpointTarget = accepted.restored?.targetId ?? observation?.targetId;
  const verifiedUnlinked = new Set<string>();
  const identity: MessageIdentity = { id: outgoing.id, turn: outgoing.turn, role: 'user' };
  const savedMessages = new Map(store.listMessages(principal, task.taskId)
    .filter(row => row.role !== 'requester').map(row => [row.museMessageId, row]));
  const mirrored = new Map<string, string | undefined>([...savedMessages.keys()].map(id => [id, undefined]));
  const resolvedUnlinked = new Set<string>();
  if (accepted.restored) {
    const excluded = excludeTurnsWithOldIds(priorTurns, priorIds, observed ?? []);
    const eligible = observed?.filter(row => !excluded.has(row.turn));
    // Checkpointing new identities precedes delivery. Only the saved prefix has receipts.
    if (!eligible || !savedMessages.size || eligible.length < savedMessages.size ||
        (accepted.restored.released && eligible.length !== savedMessages.size)) throw new Error('Recovery receipts incomplete');
    for (const [index, row] of eligible.slice(0, savedMessages.size).entries()) {
      const saved = savedMessages.get(row.id);
      if (!saved || saved.position !== index + 1 || saved.role !== (row.turn === outgoing.turn ? 'muse' : 'conversation') ||
          !isStoredReplyDelivered(context, saved)) throw new Error('Recovery receipt unverified');
      mirrored.set(row.id, saved.content);
      verifiedUnlinked.add(row.id);
    }
  }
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
  function readReady() {
    return chat.readReady?.(baseline.messages, identity, observed ?? [], exclusions);
  }
  function verifyTurn(next: ChatSnapshot) {
    const [request, ...following] = appendedMessages(baseline, next);
    if (next.pendingOutgoing || !request || !sameIdentity(identity, request) ||
        !('text' in request) || request.text !== outgoing.text || following.some(row => row.role !== 'assistant') ||
        observed?.some((row, index) => !sameIdentity(row, following[index]))) throw new Error('Turn changed');
    const excludedTurns = excludeTurnsWithOldIds(priorTurns, priorIds, following);
    const replies = following.filter(row => !excludedTurns.has(row.turn));
    for (const [index, id] of [...mirrored.keys()].entries()) {
      const reply = replies[index];
      if (reply?.id !== id || (mirrored.get(id) !== undefined && (!('text' in reply) || typeof reply.text !== 'string'))) {
        throw new Error('Reply prefix changed');
      }
    }
    return { following, replies };
  }
  async function observe(signal: PromptContext['signal'], idleSignal?: AbortSignal, immediate = false) {
    let released = !!idleSignal || !!accepted.restored?.released;
    let recheckMs = immediate ? 0 : IDLE_RECHECK_MS;
    while (true) {
      if (released && idleSignal) {
        try {
          if (recheckMs) await delay(recheckMs, undefined, { signal: idleSignal, ref: false });
          const next = await read();
          if (signal.aborted) return;
          recheckMs = IDLE_RECHECK_MS;
          if (sameTranscript(snapshot, next)) continue;
          // An invalid read is not a late effect. Only reclaim for a verified change on the original turn.
          verifyTurn(next);
          snapshot = next;
          observedAt = performance.now();
        } catch {
          // Keep the durable release. Handoff still performs a fresh read, including reply bodies.
          if (signal.aborted) return;
          recheckMs = Math.min(MAX_IDLE_BACKOFF_MS, Math.max(IDLE_RECHECK_MS, recheckMs * 2));
          continue;
        }
      }
      const { following, replies } = verifyTurn(snapshot);
      const priorFollowing = observed ?? [];
      const hasLateUnlinked = released && replies.some(row => row.turn !== outgoing.turn &&
        following.indexOf(row) >= priorFollowing.length &&
        priorFollowing.some(prior => prior.turn === row.turn && mirrored.get(prior.id) !== undefined));
      if (hasLateUnlinked && checkpointTarget !== observation?.targetId) throw new Error('Late reply target unverified');
      if (released) {
        const changed = snapshot.busy || following.length !== observed?.length ||
          replies.some(row => 'text' in row && mirrored.get(row.id) !== row.text);
        if (changed) {
          if (!store.resumeReleasedGeneralSlot(principal, task.taskId)) throw new Error('Observation superseded');
          released = false;
        } else if (idleSignal) continue;
      }
      const unlinked = replies.filter(row => row.turn !== outgoing.turn && !resolvedUnlinked.has(row.id));
      if (observation && observed) {
        if (following.length > observed.length) {
          observed = following.map(({ id, turn, role }) => ({ id, turn, role }));
          const saved = store.getTask(principal, task.taskId);
          store.recordTaskCheckpoint(principal, task.taskId, { expectedRevision: saved.checkpointRevision,
            checkpoint: JSON.stringify({ history: accepted.restored?.history ?? baseline.messages, outgoingId: outgoing.id, turn: outgoing.turn,
              observation: { targetId: observation.targetId, following: observed } }), problemCode: saved.problemCode });
          checkpointTarget = observation.targetId;
        }
      }
      const newUnlinked = unlinked.filter(row => !verifiedUnlinked.has(row.id));
      // Persist the hold even when shutdown races with an in-flight read.
      if (hasLateUnlinked || unlinked.some(row => !canReadUnlinked || (verifiedUnlinked.has(row.id) && !('text' in row)))) {
        store.holdGeneralObservation(principal, task.taskId, REPLY_PROVENANCE_HELD);
        throw new Error('Turn changed');
      }
      if (signal.aborted) return;
      // Require the same identities in a second managed read before reading unlinked text.
      if (newUnlinked.length) {
        for (const row of newUnlinked) verifiedUnlinked.add(row.id);
        snapshot = await read();
        observedAt = performance.now();
        continue;
      }
      if (replies.some(row => !resolvedUnlinked.has(row.id) && (!('text' in row) || typeof row.text !== 'string'))) {
        throw new Error('Unverified message text');
      }
      for (const [index, reply] of replies.entries()) {
        if (resolvedUnlinked.has(reply.id)) continue;
        if (!('text' in reply)) throw new Error('Unverified message text');
        if (signal.aborted || (!reply.text.trim() && !mirrored.has(reply.id))) break;
        if (mirrored.get(reply.id) === reply.text) continue;
        try {
          context.timing?.('observed', observedAt);
          await mirrorMessage({ ...context, signal, observedAt }, reply, index + 1, send, reply.turn === outgoing.turn ? 'muse' : 'conversation');
        } catch (error) {
          if (!(error instanceof DeliveryCoolingDown)) throw error;
          // Inspect the turn again before retrying: Muse can supersede this part during cooldown.
          mirrored.set(reply.id, undefined);
          break;
        }
        mirrored.set(reply.id, reply.text);
      }
      if (signal.aborted) return;
      // Stable delivered text plus a freshly verified composer can free the slot without a result verdict.
      if (canReadUnlinked && checkpointTarget && observed && chat.readReady && !snapshot.busy && replies.length &&
          replies.every(reply => 'text' in reply && mirrored.get(reply.id) === reply.text)) {
        const { checkpointRevision, problemCode } = store.getTask(principal, task.taskId);
        if (problemCode === null || (accepted.restored && problemCode === 'observation-held')) {
          const ready = await readReady();
          if (signal.aborted) return;
          if (!ready && accepted.restored) throw new Error('Recovery composer unverified');
          if (sameIdleSnapshot(snapshot, ready)) {
            await delay(READY_STABILITY_MS, undefined, { signal: idleSignal });
            if (signal.aborted) return;
            const repeated = await readReady();
            if (signal.aborted) return;
            if (!repeated && accepted.restored) throw new Error('Recovery composer unverified');
            if (sameIdleSnapshot(snapshot, repeated)) {
              if (!store.isGeneralSlotReleased(principal, task.taskId)) {
                store.releaseGeneralSlot(principal, task.taskId, { expectedRevision: checkpointRevision, targetId: checkpointTarget,
                  replies: replies.filter((reply): reply is ChatMessage => 'text' in reply) });
              }
              if (idleSignal) {
                released = true;
                continue;
              }
              watchReleased();
              return;
            }
            if (repeated) {
              snapshot = repeated;
              observedAt = performance.now();
              continue;
            }
          } else if (ready) {
            snapshot = ready;
            observedAt = performance.now();
            continue;
          }
        }
      }
      if (idleSignal) await delay(IDLE_RECHECK_MS, undefined, { signal: idleSignal, ref: false });
      else await chat.waitForChange();
      if (signal.aborted) return;
      snapshot = await read();
      observedAt = performance.now();
    }
  }
  function watchReleased() {
    onIdle?.((nextSignal, immediate) => observe(nextSignal, nextSignal, immediate), async () =>
      store.isGeneralSlotReleased(principal, task.taskId) && sameIdleSnapshot(snapshot, await readReady()));
  }
  await observe(context.signal);
}
