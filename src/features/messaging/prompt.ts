import { randomUUID } from 'node:crypto';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import { excludeTurnsWithOldIds, hasHistory, isMessageIdentity, readConversationAppend, sameIdentity, retainedHistory, KnownHistoryUnverified,
  OBSERVED_HISTORY_WINDOW } from '../../database/general-checkpoint.ts';
import { REPLY_PROVENANCE_HELD, type Task } from '../../database/tasks.ts';
import { BusyChat, ConversationAppendedBeforeSend, HeldTranscriptChanged, PromptNotDispatched, PromptRejectedBeforeInsert, WorkspaceBlocked, type ChatMessage, type ChatSnapshot, type ChatTiming, type MainChat, type MessageExclusions, type MessageIdentity } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import type { BridgeStore } from './general.ts';
import { recheckConversation, refreshConversation } from './provenance.ts';
import type { DeliverText } from './text-delivery.ts';

export interface PromptContext {
  principal: TelegramPrincipal;
  store: BridgeStore;
  task: Task;
  signal: Pick<AbortSignal, 'aborted'>;
  timing?: (stage: Parameters<ChatTiming>[0] | 'prepared' | 'submitted' | 'visible' | 'confirmed' | 'observed' | 'dispatch' | 'ack', start: number) => void;
  report?: (code: string) => void;
  receivedAt?: number;
  observedAt?: number;
  replyToMessageId?: number;
}

export { KnownHistoryUnverified, KNOWN_HISTORY_UNVERIFIED } from '../../database/general-checkpoint.ts';

export { REPLY_PROVENANCE_HELD };
const MAX_OUTGOING_HYDRATION_READS = 3;

/** Require an append to the observed history, never just a matching last line. */
export function appendedMessages(baseline: { messages: MessageIdentity[] }, snapshot: ChatSnapshot): ChatSnapshot['messages'] {
  if (baseline.messages.some((previous, index) => !sameIdentity(previous, snapshot.messages[index]))) throw new Error('History changed');
  const ids = new Set<string>();
  for (const message of snapshot.messages) {
    if (!isMessageIdentity(message) || ids.has(message.id)) throw new Error('Ambiguous message');
    ids.add(message.id);
  }
  return snapshot.messages.slice(baseline.messages.length);
}

function readKnownHistory(context: PromptContext) {
  const { store, principal, task } = context;
  try {
    return store.readEarlierGeneralHistory(principal, task.taskId, true);
  } catch (error) {
    throw new KnownHistoryUnverified({ cause: error });
  }
}

export function collectKnownExclusions(context: PromptContext): MessageExclusions {
  return readKnownHistory(context).exclusions;
}

export function confirmedRequester(messages: ReturnType<BridgeStore['listMessages']>, outgoingId: string, instruction: string) {
  const [request, ...others] = messages.filter(row => row.role === 'requester');
  if (!others.length && request?.museMessageId === outgoingId && request.position === 0 &&
      request.version === 1 && request.content === instruction) return request;
}

function isExactHistoryRollover(previous: MessageIdentity[], current: MessageIdentity[]) {
  return previous.length > OBSERVED_HISTORY_WINDOW && current.length === OBSERVED_HISTORY_WINDOW &&
    previous.slice(-OBSERVED_HISTORY_WINDOW).every((row, index) => sameIdentity(row, current[index]));
}

function verifyKnownHistory(context: PromptContext, history: MessageIdentity[], targetId?: string, proof = readKnownHistory(context)) {
  if (!hasHistory({ history })) throw new KnownHistoryUnverified();
  const { exclusions, checkpoints, heldHandoff } = proof;
  if (heldHandoff && targetId !== heldHandoff.targetId) throw new KnownHistoryUnverified();
  const checkpointIds = new Set<string>();
  let current = history;
  let retainedEnd = 0;
  for (const checkpoint of checkpoints.toReversed()) {
    for (const row of checkpoint.rows) checkpointIds.add(row.id);
    // An unsent baseline adds no turn. Check its exact suffix and still verify the older release against the same view.
    if (checkpoint.cancelledUnsent && targetId && isExactHistoryRollover(checkpoint.rows, current)) {
      retainedEnd = current.length;
      continue;
    }
    const retained = retainedHistory(current, checkpoint, targetId);
    retainedEnd = Math.max(retainedEnd, retained.length);
    if (checkpoint.released) {
      // Compare older proofs to the next proven baseline, even after their prompt anchors roll out of today's window.
      current = checkpoint.history;
      retainedEnd = 0;
      checkpointIds.clear();
    }
  }
  if (current.slice(retainedEnd).some(row => checkpointIds.has(row.id))) throw new KnownHistoryUnverified();
  return { exclusions, heldHandoff };
}

async function verifyHeldTurn(context: PromptContext, muse: ManagedChat, chat: MainChat, history: MessageIdentity[],
  handoff: NonNullable<ReturnType<typeof verifyKnownHistory>['heldHandoff']>) {
  const { store, principal } = context;
  const { outgoingId, turn, taskId } = handoff;
  const outgoing: MessageIdentity = { id: outgoingId, turn, role: 'user' };
  const index = history.findIndex(row => sameIdentity(outgoing, row));
  if (index < 0 || !muse.recover) throw new KnownHistoryUnverified();
  const observer = await muse.recover(store, principal, taskId);
  const messages = store.listMessages(principal, taskId);
  const saved = new Map(messages.map(row => [row.museMessageId, row]));
  const prompt = confirmedRequester(messages, outgoingId, store.getTask(principal, taskId).instruction);
  if (!prompt || observer.targetId !== handoff.targetId || !observer.resume) throw new KnownHistoryUnverified();
  // An anchored read exposes the bodies of verified replies with a different turn label.
  const resumed = await observer.resume(prompt.content, outgoing);
  if (resumed.targetId !== chat.targetId || resumed.baseline.documentEpoch !== chat.baseline.documentEpoch) {
    throw new KnownHistoryUnverified();
  }
  if (handoff.exactBodies) {
    if (!await resumed.proveHeldTranscript?.(history, handoff.exactBodies)) throw new KnownHistoryUnverified();
    return handoff.exactBodies;
  }
  const snapshot = await resumed.readReady?.(history.slice(0, index), outgoing, history.slice(index + 1));
  if (!snapshot || snapshot.busy || snapshot.pendingOutgoing || appendedMessages({ messages: history }, snapshot).length) {
    throw new KnownHistoryUnverified();
  }
  const observed = new Map(snapshot.messages.slice(index).map(row => [row.id, row]));
  const bodies: ChatMessage[] = [];
  for (const [id, message] of saved) {
    const row = observed.get(id);
    if (!row || !('text' in row) || message.content !== row.text) throw new KnownHistoryUnverified();
    bodies.push(row);
  }
  return bodies;
}

async function prepareSubmission(context: PromptContext, muse: ManagedChat, send?: DeliverText, expectedEpoch?: number, expectedTargetId?: string) {
  const { principal, task, store, signal } = context;
  const preparedChat = await muse.prepare();
  if (context.receivedAt !== undefined) context.timing?.('prepared', context.receivedAt);
  if (signal.aborted) throw new Error('Stopping');
  const initial = preparedChat.baseline;
  if (initial.busy) throw new BusyChat('Chat locked');
  const initialProof = readKnownHistory(context);
  const handoff = initialProof.heldHandoff;
  let conversationHistoryLength: number | undefined;
  const initialTarget = initial.documentEpoch !== undefined ? preparedChat.targetId : undefined;
  if ((expectedTargetId !== undefined && (initialTarget !== expectedTargetId || initial.busy)) ||
      (expectedEpoch !== undefined && initial.documentEpoch !== expectedEpoch)) throw new KnownHistoryUnverified();
  if (handoff?.conversationOnly) {
    if (!initialTarget || initialTarget !== handoff.targetId) throw new KnownHistoryUnverified();
    const anchor = store.readProvenanceAnchor(principal, handoff.taskId);
    const { trim } = readConversationAppend(initial.messages, anchor, initialTarget);
    conversationHistoryLength = Math.max(0, anchor.history.length - trim);
  } else verifyKnownHistory(context, initial.messages, initialTarget, initialProof);
  const refreshed = await preparedChat.wakeIfIdle?.(signal, context.timing);
  if (signal.aborted) throw new Error('Stopping');
  if (refreshed) {
    const { baseline, targetId } = refreshed;
    if (!targetId || targetId !== preparedChat.targetId || initial.documentEpoch === undefined ||
        baseline.documentEpoch !== initial.documentEpoch || baseline.busy) throw new KnownHistoryUnverified();
    // Only an anchored conversation may accept appends or a leading relabel during wake.
    if (initial.messages.length || baseline.messages.length) {
      if (handoff?.conversationOnly) {
        readConversationAppend(baseline.messages, { rows: initial.messages, history: initial.messages.slice(0, conversationHistoryLength),
          trimThrough: initial.messages.length }, targetId);
      } else {
        const { trim } = retainedHistory(baseline.messages,
          { rows: initial.messages, history: initial.messages, confirmed: false, released: true }, targetId);
        if (!initial.messages.slice(trim).every((row, index) => sameIdentity(row, baseline.messages[index]))) throw new KnownHistoryUnverified();
      }
    }
  }
  const chat = refreshed ?? preparedChat;
  const { baseline } = chat;
  const history = baseline.messages.map(({ id, turn, role }) => ({ id, turn, role }));
  const targetId = baseline.documentEpoch !== undefined ? chat.targetId : undefined;
  if (baseline.backgroundProgress && (!targetId || handoff || context.replyToMessageId !== undefined ||
      !store.hasReleasedBackgroundProgress(principal, task.taskId, history,
        { targetId, documentEpoch: baseline.documentEpoch }, baseline.backgroundProgress))) throw new BusyChat('Chat locked');
  let heldBodies;
  if (handoff?.conversationOnly) {
    if (!send) throw new KnownHistoryUnverified();
    const conversation = await refreshConversation({ ...context, task: store.getTask(principal, handoff.taskId) }, chat, send, task.taskId);
    heldBodies = conversation.bodies;
    conversationHistoryLength = conversation.historyLength;
  } else if (handoff) heldBodies = await verifyHeldTurn(context, muse, chat, history, handoff);
  const { exclusions } = refreshed || handoff?.conversationOnly ? verifyKnownHistory(context, history, targetId) : initialProof;
  if (signal.aborted) throw new Error('Stopping');
  return { chat, baseline, history, targetId, exclusions, heldBodies, conversationOnly: handoff?.conversationOnly, conversationHistoryLength };
}

export async function submitPrompt(context: PromptContext, muse: ManagedChat, send?: DeliverText) {
  const { principal, task, store, signal } = context;
  const { taskId, instruction } = task;
  if (task.problemCode === REPLY_PROVENANCE_HELD) return;
  function prepareWithRechecks(expectedEpoch?: number, expectedTargetId?: string) {
    return recheckConversation(signal, epoch => prepareSubmission(context, muse, send, epoch, expectedTargetId), expectedEpoch);
  }
  let submission = await prepareWithRechecks();
  const parentMappings = context.replyToMessageId === undefined ? [] : store.listGeneralReplyMappings(principal, task.conversationId)
    .filter(mapping => mapping.messageId === context.replyToMessageId);
  if (parentMappings.length > 1) throw new KnownHistoryUnverified();
  const [parentMapping] = parentMappings;
  let prepared = store.recordTaskCheckpoint(principal, taskId, {
    expectedRevision: task.checkpointRevision, checkpoint: JSON.stringify({ history: submission.history }), problemCode: null,
  });
  const claim = store.claimAction(principal, { kind: 'prompt', taskId }, randomUUID());
  if (!claim.won) return;
  const { action, claimToken } = claim;
  let retriedRollover = false;
  let submittedParent: MessageIdentity | undefined;
  while (true) {
    try {
      const parent = parentMapping && submission.history.find(row => row.id === parentMapping.museMessageId);
      if (parentMapping && (!parent || !submission.targetId)) throw new PromptRejectedBeforeInsert('quote-unverified');
      await submission.chat.submit(instruction, signal, submission.heldBodies, context.timing, submission.conversationOnly,
        submission.conversationHistoryLength, parent);
      submittedParent = parent;
      break;
    } catch (error) {
      const appendedBeforeSend = submission.conversationOnly && error instanceof ConversationAppendedBeforeSend;
      const rolledBeforeInsert = !submission.conversationOnly && error instanceof PromptRejectedBeforeInsert &&
        error.reason === 'idle-rollover-before-insert';
      if (appendedBeforeSend || (rolledBeforeInsert && !retriedRollover)) {
        // Keep the same claim and owner input; the adapter proved that no click ran.
        try {
          const { targetId, baseline: { documentEpoch } } = submission;
          if (!targetId || documentEpoch === undefined) throw new KnownHistoryUnverified();
          const fresh = await prepareWithRechecks(documentEpoch, targetId);
          if (rolledBeforeInsert) {
            if (!isExactHistoryRollover(submission.history, fresh.history)) throw new KnownHistoryUnverified();
            retriedRollover = true;
          } else if (!readConversationAppend(fresh.history, { rows: submission.history,
            history: submission.history.slice(0, submission.conversationHistoryLength),
            trimThrough: submission.history.length }, targetId).appended.length) throw new KnownHistoryUnverified();
          submission = fresh;
          prepared = store.recordTaskCheckpoint(principal, taskId, { expectedRevision: prepared.checkpointRevision,
            checkpoint: JSON.stringify({ history: submission.history }), problemCode: null });
        } catch (cause) {
          store.cancelUnsentPrompt(principal, action.actionId, claimToken,
            rolledBeforeInsert ? 'muse-rejected-before-insert' : 'held-transcript-changed-before-send');
          throw cause;
        }
        continue;
      }
      if (error instanceof PromptNotDispatched || error instanceof HeldTranscriptChanged || error instanceof PromptRejectedBeforeInsert) {
        const reason = error instanceof PromptRejectedBeforeInsert ? 'muse-rejected-before-insert' :
          error instanceof HeldTranscriptChanged ? 'held-transcript-changed-before-send' : 'muse-logout-before-send';
        store.cancelUnsentPrompt(principal, action.actionId, claimToken, reason);
        throw error;
      }
      store.recordOutcome(principal, action.actionId, claimToken, 'uncertain');
      throw new Error('Prompt outcome unknown');
    }
  }
  if (context.receivedAt !== undefined) context.timing?.('submitted', context.receivedAt);
  const { chat, baseline, history, targetId, exclusions } = submission;
  const priorTurns = new Set([...exclusions.turns, ...history.map(row => row.turn)]);
  const priorIds = new Set([...exclusions.ids, ...history.map(row => row.id)]);
  try {
    let pending: MessageIdentity | undefined;
    let pendingFollowing: MessageIdentity[] | undefined;
    let hydrationReads = 0;
    let provisional: string | undefined;
    for (let attempt = 0; attempt < 30 && !signal.aborted; attempt++) {
      const snapshot = await chat.read(history, pending, pendingFollowing, exclusions);
      const observedAt = performance.now();
      const [outgoing, ...following] = appendedMessages(baseline, snapshot);
      if (pending && (!sameIdentity(pending, outgoing) ||
          pendingFollowing?.some((row, index) => !sameIdentity(row, following[index])))) break;
      if (!outgoing) {
        await chat.waitForChange(350);
        continue;
      }
      if (outgoing.role !== 'user' ||
          priorTurns.has(outgoing.turn) || priorIds.has(outgoing.id) || following.some(row => row.role !== 'assistant')) break;
      if (targetId && snapshot.pendingOutgoing && !('text' in outgoing) && hydrationReads < MAX_OUTGOING_HYDRATION_READS) {
        pending = outgoing;
        pendingFollowing = following.map(({ id, turn, role }) => ({ id, turn, role }));
        hydrationReads++;
        await chat.waitForChange(350);
        continue;
      }
      if (!('text' in outgoing) || outgoing.text !== instruction) break;
      // The live composer briefly appends a client UUID, then replaces it on server acceptance.
      // Keep the original baseline, target, document and exact text checks on every read.
      if (targetId && (!pending || submittedParent) && !following.length && outgoing.turn === outgoing.id &&
          /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(outgoing.id) &&
          (submittedParent || !provisional || provisional === outgoing.id)) {
        if (!provisional && context.receivedAt !== undefined) context.timing?.('visible', context.receivedAt);
        provisional = outgoing.id;
        // Hydration proved the text, but this client row may still be replaced before the quote is proven.
        pending = undefined;
        pendingFollowing = undefined;
        await chat.waitForChange(350);
        continue;
      }
      if (submittedParent && (signal.aborted || !sameIdentity(submittedParent, outgoing.replyTo))) break;
      const observation = targetId ? {
        targetId, documentEpoch: baseline.documentEpoch, following: following.map(({ id, turn, role }) => ({ id, turn, role })),
      } : undefined;
      const excludedTurns = excludeTurnsWithOldIds(priorTurns, priorIds, following);
      const unlinked = following.some(row => row.turn !== outgoing.turn && !excludedTurns.has(row.turn));
      store.confirmPrompt(principal, { actionId: action.actionId, claimToken, outgoingId: outgoing.id }, {
        expectedRevision: prepared.checkpointRevision,
        checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn, observation }),
        problemCode: !observation && unlinked ? REPLY_PROVENANCE_HELD : null });
      if (context.receivedAt !== undefined) context.timing?.('confirmed', context.receivedAt);
      return { chat, baseline, snapshot, outgoing, observation, exclusions, observedAt };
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
