import { setTimeout as delay } from 'node:timers/promises';
import { WorkspaceBlocked } from '../../muse/main-chat.ts';
import type { ChatMessage, ChatSnapshot, MessageExclusions, MessageIdentity } from '../../muse/main-chat.ts';
import type { ChatObserver } from '../../muse/managed-chat.ts';
import { eligibleGeneralReplies, excludeTurnsWithOldIds, sameIdentity, type ChatObservation } from '../../database/general-checkpoint.ts';
import { appendedMessages, REPLY_PROVENANCE_HELD, type PromptContext } from './prompt.ts';
import { DeliveryCoolingDown, deliverStoredReply, isStoredReplyDelivered, recoverLateDelivery, type DeliverText } from './text-delivery.ts';

export const READY_STABILITY_MS = 150;
const IDLE_RECHECK_MS = 300;
const MAX_IDLE_BACKOFF_MS = 2_400;
export class MuseResponseFailed extends Error {}

function sameReference(before: MessageIdentity | undefined, after: MessageIdentity | undefined) {
  return before ? sameIdentity(before, after) : after === undefined;
}

function sameTranscript(before: ChatSnapshot, after: ChatSnapshot): boolean {
  return !after.pendingOutgoing && before.messages.length === after.messages.length &&
    before.messages.every((row, index) => {
      const next = after.messages[index];
      if (!sameIdentity(row, next)) return false;
      if (!('text' in row)) return !('text' in next);
      return 'text' in next && row.text === next.text &&
        sameReference(row.replyTo, next.replyTo) && sameReference(row.requestOrigin, next.requestOrigin);
    });
}

function isIdleReady(snapshot: ChatSnapshot): boolean {
  return !snapshot.busy && (snapshot.activity === undefined || snapshot.activity === 'background');
}

export function sameIdleSnapshot(before: ChatSnapshot, after: ChatSnapshot | undefined): boolean {
  return !!after && isIdleReady(before) && isIdleReady(after) && before.activity === after.activity &&
    (before.documentEpoch === undefined || after.documentEpoch === undefined || before.documentEpoch === after.documentEpoch) &&
    sameReference(before.backgroundProgress, after.backgroundProgress) &&
    before.backgroundProgress?.text === after.backgroundProgress?.text &&
    (!before.backgroundProgress || (!!before.documentEpoch && before.documentEpoch === after.documentEpoch)) && sameTranscript(before, after);
}

export async function mirrorMessage(context: PromptContext, message: ChatMessage, position: number, send: DeliverText,
  role: 'muse' | 'conversation' = 'muse', replyToMessageId?: number) {
  const { store, principal, task } = context;
  const prior = store.listMessages(principal, task.taskId).findLast(row => row.museMessageId === message.id);
  if (prior && (prior.position !== position || prior.role !== role)) throw new Error('Reply position changed');
  if (context.signal.aborted) return;
  const saved = prior?.content === message.text ? prior : store.saveMessage(principal, {
    taskId: task.taskId, museMessageId: message.id, role, position,
    version: (prior?.version ?? 0) + 1, content: message.text,
  });
  await deliverStoredReply(context, saved, send, replyToMessageId);
}

export type IdleObserver = (observe: (signal: AbortSignal, immediate?: boolean) => Promise<void>, unchanged: () => Promise<boolean>,
  workspace?: PromptContext['verifiedHandoff']) => void;

export async function mirrorReplies(context: PromptContext, accepted: {
  chat: ChatObserver; snapshot: ChatSnapshot; outgoing: ChatMessage; observedAt?: number;
  baseline: Parameters<typeof appendedMessages>[0] & Pick<ChatSnapshot, 'documentEpoch' | 'backgroundProgress'>;
  observation?: ChatObservation; exclusions?: MessageExclusions; live?: true;
  restored?: { history: MessageIdentity[]; targetId: string; released: boolean; backgroundRelease: boolean };
}, send: DeliverText, onIdle?: IdleObserver, typing?: (active: boolean) => void): Promise<void> {
  const { chat, outgoing } = accepted;
  const { store, principal, task } = context;
  const held = store.getTask(principal, task.taskId).problemCode === REPLY_PROVENANCE_HELD;
  const { baseline, observation, exclusions } = accepted;
  if (observation && observation.targetId !== chat.targetId) throw new Error('Observation target changed');
  const canReadUnlinked = !!observation && accepted.live === true;
  const sameDocument = canReadUnlinked && !!observation.documentEpoch && observation.documentEpoch === baseline.documentEpoch &&
    (!accepted.restored || accepted.restored.targetId === chat.targetId);
  const earlier = observation ? store.listReleasedGeneralTurns(principal, task.taskId) : [];
  const savedLate = new Map(store.readLateGeneralReplies(principal, task.taskId).map(row => [row.id, row]));
  let checkpointObservation = observation;
  // Once background work was possible, subsequent visual groups cannot restore task provenance.
  let overlap = !!(observation?.requiresExplicitOrigin || observation?.backgroundProgress || baseline.backgroundProgress ||
    accepted.restored?.backgroundRelease || accepted.snapshot.activity === 'background' || earlier.some(turn => turn.wasBackground));
  const observedLinks = new Map<string, Pick<ChatMessage, 'replyTo' | 'requestOrigin'>>();
  const priorTurns = new Set([...(exclusions?.turns ?? []), ...baseline.messages.map(message => message.turn)]);
  const priorIds = new Set((exclusions?.ids ?? []).filter(id => !savedLate.has(id)));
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
  const progressAnchor = observation?.backgroundProgress;
  const hasNewBackgroundRow = accepted.restored?.released && observation?.following.length === 1 &&
    snapshot.messages.length > baseline.messages.length + 2;
  const hasCheckpointedBackgroundRow = accepted.restored && !accepted.restored.released &&
    observation?.following.length === 2 && savedMessages.size === 1;
  let recoveringAppend = !!(accepted.restored && progressAnchor && observation.requiresExplicitOrigin &&
    (held || hasNewBackgroundRow || hasCheckpointedBackgroundRow));
  if (held && !recoveringAppend) throw new Error('Reply provenance held');
  let verifiedBackgroundSnapshot: ChatSnapshot | undefined;
  if (accepted.restored) {
    const eligible = observation && eligibleGeneralReplies(priorTurns, priorIds, observation).filter(row => !savedLate.has(row.id));
    // Checkpointing new identities precedes delivery. Only the saved prefix has receipts.
    if (recoveringAppend && (!sameDocument || !progressAnchor || observation?.conversationCount || savedMessages.size !== 1 ||
        !sameIdentity(progressAnchor, observation?.following[0]) || observation.following.length !== (accepted.restored.released ? 1 : 2) ||
        priorTurns.has(progressAnchor.turn) || progressAnchor.turn === outgoing.turn || eligible?.length !== observation.following.length)) {
      throw new Error('Background reply prefix unverified');
    }
    if (!eligible || (!savedMessages.size && snapshot.activity !== 'background' && !accepted.restored.released) || eligible.length < savedMessages.size ||
        (accepted.restored.released && eligible.length !== savedMessages.size)) throw new Error('Recovery receipts incomplete');
    for (const [index, row] of eligible.slice(0, savedMessages.size).entries()) {
      const saved = savedMessages.get(row.id);
      if (!saved || saved.position !== index + 1 ||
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
  function readExclusions(): MessageExclusions {
    return { ids: [...priorIds], turns: exclusions?.turns ?? [], allowReusedAssistantTurns: sameDocument && overlap ? true : undefined };
  }
  async function read() {
    return chat.read(baseline.messages, identity, observed, readExclusions());
  }
  function readReady() {
    return chat.readReady?.(baseline.messages, identity, observed ?? [], readExclusions());
  }
  function verifyTurn(next: ChatSnapshot) {
    const [request, ...following] = appendedMessages(baseline, next);
    if (next.pendingOutgoing || !request || !sameIdentity(identity, request) ||
        (next.documentEpoch !== undefined && baseline.documentEpoch !== undefined && next.documentEpoch !== baseline.documentEpoch) ||
        !('text' in request) || request.text !== outgoing.text || following.some(row => row.role !== 'assistant') ||
        observed?.some((row, index) => !sameIdentity(row, following[index]))) throw new Error('Turn changed');
    const late = new Map<string, typeof earlier[number]>();
    const tainted = excludeTurnsWithOldIds(new Set(), priorIds, following);
    let hasUnverifiedOrigin = false;
    for (const row of following) {
      const links = observedLinks.get(row.id);
      if (links && (!('text' in row) || !sameReference(links.replyTo, row.replyTo) || !sameReference(links.requestOrigin, row.requestOrigin))) {
        hasUnverifiedOrigin = true;
      }
      const saved = savedLate.get(row.id);
      if (saved && saved.turn !== row.turn) throw new Error('Late provenance changed');
      if (sameDocument && saved && 'text' in row && !row.requestOrigin) {
        const delivered = store.listMessages(principal, saved.ownerId).findLast(message => message.museMessageId === row.id);
        if (delivered?.content !== row.text) hasUnverifiedOrigin = true;
      }
      if (!('text' in row) || !row.requestOrigin || priorIds.has(row.id)) continue;
      const origin = row.requestOrigin;
      const owners = earlier.filter(turn => sameIdentity(origin, turn.outgoing));
      const [owner] = owners;
      if (!sameDocument || owners.length > 1 || (!owner && !sameIdentity(origin, identity)) ||
          (saved && (!owner || owner.task.taskId !== saved.ownerId)) || (owner && mirrored.has(row.id))) {
        hasUnverifiedOrigin = true;
      } else if (owner) {
        if (tainted.has(row.turn)) hasUnverifiedOrigin = true;
        late.set(row.id, owner);
      }
    }
    const eligible = eligibleGeneralReplies(priorTurns, priorIds, { following,
      requiresExplicitOrigin: overlap ? true : undefined });
    const replies = eligible.filter(row => !late.has(row.id) && !savedLate.has(row.id));
    if (overlap && following.some(row => !priorIds.has(row.id) && tainted.has(row.turn))) hasUnverifiedOrigin = true;
    for (const [index, id] of [...mirrored.keys()].entries()) {
      const reply = replies[index];
      if (reply?.id !== id || (mirrored.get(id) !== undefined && (!('text' in reply) || typeof reply.text !== 'string'))) {
        throw new Error('Reply prefix changed');
      }
    }
    return { following, replies, late, hasUnverifiedOrigin };
  }
  async function confirmReleasedReadiness(ready: ChatSnapshot | undefined, signal?: AbortSignal) {
    if (!store.isGeneralSlotReleased(principal, task.taskId)) return false;
    if (sameIdleSnapshot(snapshot, ready)) return !signal?.aborted;
    if (snapshot.activity !== 'background' || ready?.activity !== undefined ||
        !ready?.documentEpoch || ready.documentEpoch !== baseline.documentEpoch ||
        !sameTranscript(snapshot, ready) || !isIdleReady(ready)) return false;
    await delay(READY_STABILITY_MS, undefined, { signal });
    const repeated = await readReady();
    if (signal?.aborted || repeated?.documentEpoch !== ready.documentEpoch || !sameIdleSnapshot(ready, repeated) ||
        !store.isGeneralSlotReleased(principal, task.taskId)) return false;
    snapshot = ready;
    return true;
  }
  async function observe(signal: PromptContext['signal'], idleSignal?: AbortSignal, immediate = false) {
    let released = !!idleSignal || !!accepted.restored?.released;
    let verifyingLinks = false;
    let recheckMs = immediate ? 0 : IDLE_RECHECK_MS;
    while (true) {
      if (released && idleSignal && !verifyingLinks) {
        try {
          if (recheckMs) await delay(recheckMs, undefined, { signal: idleSignal, ref: false });
          const next = await read();
          if (signal.aborted) return;
          recheckMs = IDLE_RECHECK_MS;
          if (sameTranscript(snapshot, next)) {
            if (!sameIdleSnapshot(snapshot, next)) await confirmReleasedReadiness(await readReady(), idleSignal);
            continue;
          }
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
      verifyingLinks = false;
      overlap ||= snapshot.activity === 'background' || !!snapshot.backgroundProgress;
      const { following, replies, late, hasUnverifiedOrigin } = verifyTurn(snapshot);
      if (verifiedBackgroundSnapshot && !sameIdleSnapshot(verifiedBackgroundSnapshot, snapshot)) {
        throw new Error('Background append changed');
      }
      if (recoveringAppend && !verifiedBackgroundSnapshot) {
        const [progress, final] = following;
        if (following.length !== 2 || replies.length !== 2 || !sameIdentity(progress, progressAnchor) || final.turn !== progress.turn ||
            late.size || hasUnverifiedOrigin || snapshot.activity || snapshot.busy || snapshot.backgroundProgress ||
            !('text' in progress) || progress.requestOrigin || progress.replyTo ||
            savedMessages.get(progress.id)?.content !== progress.text ||
            ('text' in final && (final.replyTo || final.requestOrigin))) throw new Error('Background append unverified');
      }
      const waitingForOwner = snapshot.activity === 'waiting-owner' || !!store.getActiveQuestion(principal, task.taskId);
      if (!idleSignal) typing?.(!released && !waitingForOwner && snapshot.activity === 'responding');
      if (snapshot.activity === 'failed') throw new MuseResponseFailed();
      const priorFollowing = observed ?? [];
      const hasLateUnlinked = !overlap && released && replies.some(row => row.turn !== outgoing.turn &&
        following.indexOf(row) >= priorFollowing.length &&
        priorFollowing.some(prior => prior.turn === row.turn && mirrored.get(prior.id) !== undefined));
      if (hasLateUnlinked && checkpointTarget !== observation?.targetId) throw new Error('Late reply target unverified');
      if (released) {
        const changed = snapshot.busy || following.length !== observed?.length ||
          replies.some(row => 'text' in row && mirrored.get(row.id) !== row.text) || hasUnverifiedOrigin;
        if (changed) {
          if (!store.resumeReleasedGeneralSlot(principal, task.taskId)) throw new Error('Observation superseded');
          released = false;
        } else if (idleSignal && !late.size) continue;
      }
      const unlinked = replies.filter(row => (overlap || row.turn !== outgoing.turn) && !resolvedUnlinked.has(row.id));
      if (checkpointObservation && observed) {
        if (following.length > observed.length || (!released && sameDocument && overlap && !checkpointObservation.requiresExplicitOrigin)) {
          observed = following.map(({ id, turn, role }) => ({ id, turn, role }));
          checkpointObservation = { ...checkpointObservation, following: observed,
            requiresExplicitOrigin: sameDocument && overlap ? true : checkpointObservation.requiresExplicitOrigin };
          const saved = store.getTask(principal, task.taskId);
          store.recordTaskCheckpoint(principal, task.taskId, { expectedRevision: saved.checkpointRevision,
            checkpoint: JSON.stringify({ history: accepted.restored?.history ?? baseline.messages, outgoingId: outgoing.id, turn: outgoing.turn,
              observation: checkpointObservation }), problemCode: saved.problemCode });
          checkpointTarget = checkpointObservation.targetId;
        }
      }
      const newUnlinked = unlinked.filter(row => !verifiedUnlinked.has(row.id));
      const newLate = following.filter(row => late.has(row.id) && !verifiedUnlinked.has(row.id));
      const newLinks = following.filter((row): row is ChatMessage => sameDocument && 'text' in row &&
        !!(row.replyTo || row.requestOrigin) && !observedLinks.has(row.id));
      if (recoveringAppend && !verifiedBackgroundSnapshot) store.holdGeneralObservation(principal, task.taskId, REPLY_PROVENANCE_HELD);
      // Persist the hold even when shutdown races with an in-flight read.
      if (hasLateUnlinked || hasUnverifiedOrigin || unlinked.some(row => !canReadUnlinked || (overlap && !sameDocument) ||
          (verifiedUnlinked.has(row.id) && (!('text' in row) || typeof row.text !== 'string' || row.text.includes('\0'))))) {
        store.holdGeneralObservation(principal, task.taskId, REPLY_PROVENANCE_HELD);
        throw new Error('Turn changed');
      }
      if (signal.aborted) return;
      // Require the same identities in a second managed read before reading unlinked text.
      if (newUnlinked.length || newLate.length || newLinks.length) {
        for (const row of [...newUnlinked, ...newLate]) verifiedUnlinked.add(row.id);
        for (const { id, replyTo, requestOrigin } of newLinks) observedLinks.set(id, { replyTo, requestOrigin });
        snapshot = await read();
        observedAt = performance.now();
        verifyingLinks = true;
        continue;
      }
      if (replies.some(row => !resolvedUnlinked.has(row.id) && (!('text' in row) || typeof row.text !== 'string'))) {
        throw new Error('Unverified message text');
      }
      if (recoveringAppend && !verifiedBackgroundSnapshot) {
        const [progress, final] = following;
        const saved = store.getTask(principal, task.taskId);
        await delay(READY_STABILITY_MS, undefined, { signal: idleSignal });
        const ready = await readReady();
        if (signal.aborted) return;
        if (!('text' in progress) || !('text' in final) || !final.text.trim() || final.text.includes('\0') ||
            ready?.documentEpoch !== baseline.documentEpoch || !sameIdleSnapshot(snapshot, ready) ||
            store.getTask(principal, task.taskId).checkpointRevision !== saved.checkpointRevision) throw new Error('Background append changed');
        store.verifyBackgroundReceipt(principal, task.taskId, progress);
        verifiedBackgroundSnapshot = snapshot;
      }
      for (const reply of following) {
        const owner = late.get(reply.id);
        const index = replies.indexOf(reply);
        if (!owner && index < 0) continue;
        if (resolvedUnlinked.has(reply.id)) continue;
        if (!('text' in reply)) {
          if (owner && savedLate.has(reply.id)) continue;
          throw new Error('Unverified message text');
        }
        const priorLate = owner && store.listMessages(principal, owner.task.taskId).findLast(row => row.museMessageId === reply.id);
        if (owner && priorLate && !isStoredReplyDelivered({ ...context, task: owner.task }, priorLate)) throw new Error('Late receipt unverified');
        const prior = owner ? priorLate?.content : mirrored.get(reply.id);
        if (signal.aborted || (!reply.text.trim() && prior === undefined)) break;
        if (owner && !reply.text.trim()) throw new Error('Late text unverified');
        const previousParent = observedLinks.get(reply.id)?.replyTo;
        if (prior === reply.text) continue;
        const parent = previousParent && snapshot.messages.slice(0, snapshot.messages.indexOf(reply))
          .find(row => sameIdentity(previousParent, row));
        const parentMappings = parent ? store.listGeneralReplyMappings(principal, task.conversationId)
          .filter(mapping => mapping.museMessageId === parent.id && mapping.part === 0) : [];
        const [mapping] = parentMappings;
        const replyToMessageId = parentMappings.length === 1 ? mapping.messageId : undefined;
        try {
          context.timing?.('observed', observedAt);
          if (owner) {
            const saved = store.saveLateGeneralReply(principal, task.taskId, owner.task.taskId, reply, replyToMessageId);
            if (saved) {
              await recoverLateDelivery({ ...context, signal, observedAt }, send);
              const association = store.readLateGeneralReplies(principal, task.taskId).find(row => row.id === reply.id);
              if (association) savedLate.set(reply.id, association);
            }
            if (signal.aborted) return;
          } else {
            const storedRole = store.listMessages(principal, task.taskId).findLast(row => row.museMessageId === reply.id)?.role;
            const explicitCurrent = sameIdentity(identity, reply.requestOrigin);
            const role = storedRole === 'conversation' || storedRole === 'muse' ? storedRole :
              explicitCurrent || (!overlap && reply.turn === outgoing.turn) ? 'muse' : 'conversation';
            if (overlap && role === 'muse' && !explicitCurrent) throw new Error('Reply origin unverified');
            await mirrorMessage({ ...context, signal, observedAt }, reply, index + 1, send, role, replyToMessageId);
          }
        } catch (error) {
          if (owner || !(error instanceof DeliveryCoolingDown)) throw error;
          // Inspect the turn again before retrying: Muse can supersede this part during cooldown.
          mirrored.set(reply.id, undefined);
          break;
        }
        if (!owner) mirrored.set(reply.id, reply.text);
      }
      if (signal.aborted || waitingForOwner) return;
      if (released && idleSignal) continue;
      // Stable delivered text plus a freshly verified composer can free the slot without a result verdict.
      const restoredEmptyRelease = released && overlap && sameDocument && snapshot.activity === undefined;
      let backgroundReady = !replies.length && (snapshot.activity === 'background' || restoredEmptyRelease) && !snapshot.busy && sameDocument;
      const progress = snapshot.backgroundProgress;
      const progressConfirmed = !progress || (snapshot.activity === 'background' && sameDocument && snapshot.documentEpoch === baseline.documentEpoch &&
        (replies.some(reply => sameIdentity(progress, reply) && 'text' in reply && reply.text === progress.text) ||
          store.readReleasedLateProgress(principal, task.taskId, progress) === progress.text));
      if (backgroundReady && following.length) {
        const receipts = store.readLateGeneralReplies(principal, task.taskId);
        backgroundReady = following.every(row => receipts.some(saved => saved.id === row.id && saved.turn === row.turn &&
          !saved.pending && store.isGeneralSlotReleased(principal, saved.ownerId)));
      }
      if (canReadUnlinked && checkpointTarget && observed && chat.readReady && !snapshot.busy && progressConfirmed && (replies.length || backgroundReady) &&
          replies.every(reply => 'text' in reply && mirrored.get(reply.id) === reply.text)) {
        const { checkpointRevision, problemCode } = store.getTask(principal, task.taskId);
        if (problemCode === null || (accepted.restored && problemCode === 'observation-held') ||
            (verifiedBackgroundSnapshot && problemCode === REPLY_PROVENANCE_HELD)) {
          const ready = await readReady();
          if (signal.aborted) return;
          if (!ready && accepted.restored) throw new Error('Recovery composer unverified');
          if (sameIdleSnapshot(snapshot, ready) && (!backgroundReady || ready?.documentEpoch === baseline.documentEpoch)) {
            await delay(READY_STABILITY_MS, undefined, { signal: idleSignal });
            if (signal.aborted) return;
            const repeated = await readReady();
            if (signal.aborted) return;
            if (!repeated && accepted.restored) throw new Error('Recovery composer unverified');
            if (sameIdleSnapshot(snapshot, repeated) && (!backgroundReady || repeated?.documentEpoch === baseline.documentEpoch)) {
              if (!store.isGeneralSlotReleased(principal, task.taskId)) {
                store.releaseGeneralSlot(principal, task.taskId, { expectedRevision: checkpointRevision, targetId: checkpointTarget,
                  replies: replies.filter((reply): reply is ChatMessage => 'text' in reply), backgroundReady: backgroundReady ? true : undefined,
                  backgroundProgress: progress, verifiedBackgroundAppend: verifiedBackgroundSnapshot ? true : undefined });
              }
              recoveringAppend = false;
              verifiedBackgroundSnapshot = undefined;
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
    const { targetId } = chat;
    const { documentEpoch } = baseline;
    onIdle?.((nextSignal, immediate) => observe(nextSignal, nextSignal, immediate), async () => {
      try {
        return await confirmReleasedReadiness(await readReady());
      } catch (error) {
        if (!(error instanceof WorkspaceBlocked) || !chat.readReadyAfterReconnect || context.signal.aborted ||
            (error.reason !== 'control-disconnected' && error.reason !== 'control-unavailable' && error.reason !== 'surface-unsafe')) {
          throw error;
        }
        const ready = await chat.readReadyAfterReconnect(baseline.messages, identity, observed ?? [], readExclusions());
        if (!ready || context.signal.aborted || !store.isGeneralSlotReleased(principal, task.taskId)) throw error;
        // A changed reply rejects this successor. Restart the live observer on the new wrapper
        // to verify provenance and reconcile the original delivery before another handoff.
        return await confirmReleasedReadiness(ready) && !context.signal.aborted;
      }
    }, targetId && documentEpoch ? { targetId, documentEpoch } : undefined);
  }
  try {
    await observe(context.signal);
  } finally {
    typing?.(false);
  }
}
