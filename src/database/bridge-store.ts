import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import type { AccountAccess } from '../config/account-access.ts';
import { actionClaims } from './action-claims.ts';
import { conversationRoutes, type ConversationRoute, type Principal, type TelegramPrincipal } from './conversation-routes.ts';
import { deliveryRecords } from './deliveries.ts';
import { fileRecords } from './files.ts';
import { eligibleGeneralReplies, hasHistory, readCheckpointWorkspace, readConfirmedCheckpoint, readConversationAppend, readExternalSuccessor, retainedHistory, sameIdentity,
  type ChatObservation, type MessageBody, type MessageIdentity } from './general-checkpoint.ts';
import { messageRecords } from './messages.ts';
import { migrate } from './migrations.ts';
import { conflict, integer, isIdentifier, text, transaction } from './sqlite.ts';
import { GENERAL_DELIVERY_HELD, GENERAL_PROMPT_SLOT_RELEASED, REPLY_PROVENANCE_HELD, taskRecords,
  type GeneralRejectionNotice, type Task } from './tasks.ts';

/** Opens the local store in a private directory with the caller's current trusted authorization policy. */
export function openBridgeStore(path: string, access: AccountAccess, { readOnly = false } = {}) {
  if (typeof access?.resolveTelegramBinding !== 'function' || typeof access.resolveAgentProfile !== 'function') {
    throw new Error('Trusted account access is required');
  }
  const database = new DatabaseSync(path, { enableForeignKeyConstraints: true, readOnly });
  try {
    database.exec('PRAGMA busy_timeout = 5000');
    if (!readOnly) migrate(database);
    const routes = conversationRoutes(database, access);
    let isClosed = false;
    function close(): void {
      if (isClosed) return;
      database.close();
      isClosed = true;
    }
    const taskStore = taskRecords(database, routes);
    const { writeTaskCheckpoint, writeTaskOutcome, isCancelledUnsentPrompt, ...tasks } = taskStore;
    const { writeMessage, ...messages } = messageRecords(database, taskStore);
    const files = fileRecords(database, taskStore);
    const { verifyConfirmedText, ...deliveries } = deliveryRecords(database, { ...taskStore, ...files });
    const records = { ...routes, ...tasks, ...messages, ...files, ...deliveries };
    const { writeOutcome, writeReconciliation, ...actions } = actionClaims(database, {
      getRoute: routes.getRoute,
      getTask: tasks.getTask,
      isGeneralTextTask: tasks.isGeneralTextTask,
      getDelivery: deliveries.getDelivery,
    });
    type CheckpointUpdate = Parameters<typeof writeTaskCheckpoint>[2];

    /** Only a live, confirmed part (or an admitted Owner message with a confirmed prompt) is a parent. */
    function listGeneralReplyMappings(principal: TelegramPrincipal, conversationId: string) {
      if (routes.getRoute(principal, conversationId).navigation.kind !== 'main') conflict();
      const mappings: { taskId: string; messageId: number; museMessageId: string; part: number }[] = [];
      for (const task of tasks.listTasks(principal, conversationId)) {
        if (!tasks.isGeneralTextTask(principal, task.taskId)) continue;
        const taskActions = actions.listTaskActions(principal, task.taskId);
        const prompt = taskActions.find(action => action.kind === 'prompt' && action.status === 'confirmed');
        if (!prompt?.evidence) continue;
        const update = database.prepare('SELECT message_id FROM telegram_updates WHERE task_id = ? AND bot_id = ?')
          .get(task.taskId, principal.botId);
        if (update && messages.listMessages(principal, task.taskId).some(row =>
          row.role === 'requester' && row.museMessageId === prompt.evidence)) {
          mappings.push({ taskId: task.taskId, messageId: integer(update, 'message_id'), museMessageId: prompt.evidence, part: 0 });
        }
        const receipts = new Map(taskActions.filter(action => action.kind === 'delivery').map(action => [action.deliveryId, action]));
        const taskDeliveries = deliveries.listDeliveries(principal, task.taskId);
        const removed = new Set(taskDeliveries.flatMap(delivery => {
          const operation = delivery.telegramTextPart;
          return operation?.kind === 'delete' && delivery.status !== 'failed' && delivery.status !== 'pending' ? [operation.messageId] : [];
        }));
        for (const delivery of taskDeliveries) {
          const { source, telegramTextPart: operation } = delivery;
          if ((source.kind !== 'message' && source.kind !== 'conversation-message') || (operation && operation.kind !== 'send')) continue;
          const action = receipts.get(delivery.deliveryId);
          const id = Number(action?.evidence);
          if (action?.status === 'confirmed' && Number.isSafeInteger(id) && id > 0 && String(id) === action.evidence && !removed.has(action.evidence)) {
            mappings.push({ taskId: task.taskId, messageId: id, museMessageId: source.museMessageId, part: delivery.part });
          }
        }
      }
      return mappings;
    }

    function readGeneralReplyIdentity(principal: TelegramPrincipal, taskId: string, museMessageId: string): MessageIdentity | undefined {
      const task = tasks.getTask(principal, taskId);
      if (!task.checkpoint) return;
      const { outgoingId, turn, observation } = readGeneralTurn(principal, task);
      if (outgoingId === museMessageId) return { id: outgoingId, turn, role: 'user' };
      const observed = observation?.following.find(row => row.id === museMessageId);
      if (observed) return observed;
      const late = database.prepare('SELECT DISTINCT turn_id FROM general_late_replies WHERE owner_id = ? AND message_id = ?')
        .all(taskId, museMessageId);
      if (late.length === 1) return { id: museMessageId, turn: text(late[0], 'turn_id'), role: 'assistant' };
    }

    function writePromptMapping(principal: Principal, task: Task, outgoingId: string, checkpoint: CheckpointUpdate) {
      writeMessage(principal, { taskId: task.taskId, museMessageId: outgoingId, role: 'requester',
        position: 0, version: 1, content: task.instruction });
      writeTaskCheckpoint(principal, task.taskId, checkpoint);
    }

    /** Commit the outgoing mapping and the winner's receipt as one authorized transition. */
    function confirmPrompt(principal: Principal, receipt: { actionId: string; claimToken: string; outgoingId: string },
      checkpoint: CheckpointUpdate) {
      transaction(database, () => {
        const action = actions.getAction(principal, receipt.actionId);
        if (action.kind !== 'prompt' || action.status !== 'claimed') conflict();
        const task = tasks.getTask(principal, action.taskId);
        writePromptMapping(principal, task, receipt.outgoingId, checkpoint);
        writeOutcome(principal, action.actionId, receipt.claimToken, 'confirmed', receipt.outgoingId);
        if (checkpoint.problemCode === REPLY_PROVENANCE_HELD && tasks.isGeneralTextTask(principal, task.taskId)) {
          saveHoldNotice(task.taskId, 'observation');
        }
      });
    }

    function expectGeneralText(principal: Principal, task: Task) {
      if (!tasks.isGeneralTextTask(principal, task.taskId)) conflict();
    }

    function saveHoldNotice(taskId: string, kind: 'observation' | 'delivery') {
      database.prepare('INSERT INTO general_hold_notices (task_id, kind) VALUES (?, ?) ON CONFLICT DO NOTHING').run(taskId, kind);
    }

    function holdGeneralObservation(principal: Principal, taskId: string, reason: 'observation-held' | typeof REPLY_PROVENANCE_HELD) {
      transaction(database, () => {
        const task = tasks.getTask(principal, taskId);
        expectGeneralText(principal, task);
        if (['completed', 'failed', 'cancelled'].includes(task.status) || tasks.isGeneralSlotReleased(principal, taskId) ||
            task.problemCode === GENERAL_DELIVERY_HELD || task.problemCode === REPLY_PROVENANCE_HELD ||
            task.problemCode === reason) return;
        const taskActions = actions.listTaskActions(principal, taskId);
        if (!taskActions.some(action => action.kind === 'prompt' && action.status !== 'failed')) return;
        const last = taskActions.at(-1);
        writeTaskCheckpoint(principal, taskId, { expectedRevision: task.checkpointRevision,
          checkpoint: task.checkpoint, problemCode: reason });
        // An older hold has no evidence of whether a notice was already sent.
        if (task.problemCode !== 'observation-held') {
          saveHoldNotice(taskId, last?.kind === 'delivery' && last.status === 'uncertain' ? 'delivery' : 'observation');
        }
      });
    }

    function claimGeneralHoldNotice(principal: Principal, taskId: string) {
      return transaction(database, () => {
        const task = tasks.getTask(principal, taskId);
        expectGeneralText(principal, task);
        if (['completed', 'failed', 'cancelled'].includes(task.status) || (task.problemCode !== 'observation-held' &&
            task.problemCode !== REPLY_PROVENANCE_HELD && task.problemCode !== GENERAL_DELIVERY_HELD)) return;
        return claimHoldNotice(taskId);
      });
    }

    function claimHoldNotice(taskId: string) {
      const kind = database.prepare('UPDATE general_hold_notices SET claimed = 1 WHERE task_id = ? AND claimed = 0 RETURNING kind')
        .get(taskId)?.kind;
      if (kind === 'delivery' || kind === 'observation') return kind;
    }

    function readEarlierGeneralHistory(principal: Principal, taskId: string, requireLatest = false) {
      const task = tasks.getTask(principal, taskId);
      if (routes.getRoute(principal, task.conversationId).navigation.kind !== 'main') conflict();
      const ids = new Set<string>();
      const turns = new Set<string>();
      const checkpoints: { rows: MessageIdentity[]; history: MessageIdentity[]; released: boolean; trimThrough?: number;
        observation?: ChatObservation; cancelledUnsent?: true; workspace?: ReturnType<typeof readCheckpointWorkspace>;
        completedReplyIds?: string[]; hasConfirmedDelivery?: true }[] = [];
      let heldHandoff: { taskId: string; targetId: string; outgoingId: string; turn: string;
        exactBodies?: MessageBody[]; conversationOnly?: true } | undefined;
      const conversationTasks = tasks.listTasks(principal, task.conversationId);
      if (requireLatest && tasks.latestGeneralTurn(principal, task.conversationId)?.taskId !== taskId) conflict();
      for (const previous of conversationTasks) {
        if (previous.queuePosition >= task.queuePosition) break;
        const heldDelivery = tasks.isHeldDeliverySlotReleased(principal, previous.taskId);
        const provenanceReleased = previous.problemCode === REPLY_PROVENANCE_HELD && tasks.isProvenanceSlotReleased(principal, previous.taskId);
        const released = heldDelivery || provenanceReleased || tasks.isGeneralSlotReleased(principal, previous.taskId);
        if (!released && !['completed', 'cancelled', 'failed'].includes(previous.status)) conflict();
        const earlierActions = actions.listTaskActions(principal, previous.taskId);
        if (earlierActions.some(action => action.status === 'claimed' ||
            (action.status === 'uncertain' && !(heldDelivery && action.kind === 'delivery')))) conflict();
        const prompt = earlierActions.find(action => action.kind === 'prompt' && action.status === 'confirmed');
        const durableIds = messages.listMessageIds(principal, previous.taskId);
        if (!prompt && durableIds.length) conflict();
        for (const id of durableIds) ids.add(id);
        if (!previous.checkpoint && !prompt && !durableIds.length) continue;
        const saved: unknown = JSON.parse(previous.checkpoint ?? 'null');
        if (!hasHistory(saved)) conflict();
        // A failed first prompt may still be our only transcript anchor.
        const prior = checkpoints.at(-1);
        const cancelledUnsent = previous.status === 'cancelled' && (prior?.released || prior?.cancelledUnsent) &&
          isCancelledUnsentPrompt(principal, previous.taskId);
        const rows = [...saved.history];
        const checkpoint = prompt && readConfirmedCheckpoint(saved, prompt.evidence);
        const observation = checkpoint?.observation;
        if (checkpoint) {
          const { outgoingId, turn } = checkpoint;
          if (heldDelivery && !observation) conflict();
          heldHandoff = heldDelivery && observation ? { taskId: previous.taskId, targetId: observation.targetId, outgoingId, turn } : undefined;
          rows.push({ id: outgoingId, turn, role: 'user' }, ...(observation?.following ?? []));
        }
        for (const row of rows) {
          ids.add(row.id);
          turns.add(row.turn);
        }
        const anchor = provenanceReleased ? readProvenanceAnchor(principal, previous.taskId) : undefined;
        // Older completed tasks can have stored replies but no following identities in their checkpoint.
        const completedReplyIds = previous.status === 'completed' && checkpoint ? durableIds.filter(id => id !== checkpoint.outgoingId) : undefined;
        const hasConfirmedDelivery = completedReplyIds && earlierActions.some(action => action.kind === 'delivery') &&
          earlierActions.every(action => action.status === 'confirmed');
        if (rows.length) checkpoints.push({ rows, history: saved.history, released, observation, trimThrough: anchor?.trimThrough,
          cancelledUnsent: cancelledUnsent ? true : undefined, workspace: cancelledUnsent ? readCheckpointWorkspace(saved) : undefined,
          completedReplyIds, hasConfirmedDelivery: hasConfirmedDelivery ? true : undefined });
        const external = heldDelivery && readExternalContinuation(principal, previous.taskId);
        if (external) {
          if (!heldHandoff) conflict();
          heldHandoff = { ...heldHandoff, targetId: external.targetId, exactBodies: external.bodies };
          const externalRows = [...external.history, ...external.pair];
          for (const row of externalRows) {
            ids.add(row.id);
            turns.add(row.turn);
          }
          checkpoints.push({ rows: externalRows, history: external.history, released: true });
        }
        if (anchor) {
          const [request] = anchor.bodies;
          heldHandoff = { taskId: previous.taskId, targetId: anchor.targetId, outgoingId: request.id, turn: request.turn,
            conversationOnly: true };
        }
      }
      return { exclusions: { ids: [...ids], turns: [...turns] }, checkpoints, heldHandoff };
    }

    /** The old executor must be stopped. The caller verifies the exact text on the original main target. */
    function reconcileObservedPrompt(principal: Principal, receipt: { actionId: string; attempt: number; outgoingId: string },
      checkpoint: CheckpointUpdate & { checkpoint: string; problemCode: null }): void {
      transaction(database, () => {
        const action = actions.getAction(principal, receipt.actionId);
        const task = tasks.getTask(principal, action.taskId);
        expectGeneralText(principal, task);
        if (task.status !== 'queued' || task.problemCode !== 'observation-held' || checkpoint.problemCode !== null ||
            action.kind !== 'prompt' || action.status !== 'uncertain' || action.attempt !== receipt.attempt ||
            actions.listTaskActions(principal, task.taskId).length !== 1 || messages.listMessageIds(principal, task.taskId).length ||
            deliveries.listDeliveries(principal, task.taskId).length) conflict();
        const original: unknown = JSON.parse(task.checkpoint ?? 'null');
        const verified = readConfirmedCheckpoint(JSON.parse(checkpoint.checkpoint), receipt.outgoingId);
        const [reply] = verified.observation?.following ?? [];
        if (!hasHistory(original) || original.history.length !== verified.history.length ||
            original.history.some((row, index) => !sameIdentity(row, verified.history[index])) ||
            verified.observation?.following.length !== 1 || !reply || reply.turn === verified.turn ||
            verified.history.some(row => row.turn === reply.turn)) conflict();
        writePromptMapping(principal, task, receipt.outgoingId, checkpoint);
        writeReconciliation(principal, action.actionId, receipt.attempt, 'confirmed', receipt.outgoingId);
      });
    }

    /** Confirm the saved progress, including the exact text left by Telegram edits, before accepting a neutral append. */
    function verifyBackgroundReceipt(principal: TelegramPrincipal, taskId: string, progress: MessageBody) {
      const task = tasks.getTask(principal, taskId);
      if (tasks.latestGeneralTurn(principal, task.conversationId)?.taskId !== taskId ||
          files.listFiles(principal, taskId).length ||
          readLateGeneralReplies(principal, taskId).length) conflict();
      const replies = messages.listMessages(principal, taskId).filter(row => row.role !== 'requester');
      const latest = replies.at(-1);
      if (!latest || latest.content !== progress.text || replies.some(row => row.museMessageId !== progress.id ||
          row.position !== 1 || row.role !== 'conversation')) conflict();
      const parts = deliveries.listDeliveries(principal, taskId);
      const claims = actions.listTaskActions(principal, taskId);
      if (claims.length !== parts.length + 1 || claims.filter(action => action.kind === 'prompt').length !== 1 ||
          claims.some(action => action.status !== 'confirmed' || (action.kind !== 'prompt' && action.kind !== 'delivery')) ||
          parts.some(part => part.source.kind !== 'conversation-message')) conflict();
      verifyConfirmedText(parts, new Map([[progress.id, latest]]), new Map(claims.map(action => [action.deliveryId, action.evidence])));
    }

    /** Caller has stopped the original observer or is that observer, and verified stable ready UI on this target. */
    function releaseGeneralSlot(principal: Principal, taskId: string, proof: {
      expectedRevision: number; targetId: string; replies: readonly Pick<MessageBody, 'id' | 'text' | 'requestOrigin'>[]; keepDeliveryHeld?: true;
      previousTargetId?: string; backgroundReady?: true; backgroundProgress?: MessageBody; verifiedBackgroundAppend?: true;
    }): void {
      transaction(database, () => {
        const task = tasks.getTask(principal, taskId);
        expectGeneralText(principal, task);
        const problemAllowed = proof.keepDeliveryHeld ? task.problemCode === 'observation-held' || tasks.isHeldDeliverySlotReleased(principal, taskId) :
          task.problemCode === null || task.problemCode === 'observation-held' ||
          (proof.verifiedBackgroundAppend && task.problemCode === REPLY_PROVENANCE_HELD);
        if (task.status !== 'running' || !problemAllowed || task.checkpointRevision !== proof.expectedRevision ||
            (proof.keepDeliveryHeld && readExternalRow(taskId)) ||
            tasks.isGeneralSlotReleased(principal, taskId) ||
            database.prepare(`SELECT 1 FROM tasks WHERE conversation_id = ? AND task_id <> ?
              AND status NOT IN ('completed', 'failed', 'cancelled') AND NOT (${GENERAL_PROMPT_SLOT_RELEASED})`)
              .get(task.conversationId, taskId)) conflict();
        const taskActions = actions.listTaskActions(principal, taskId);
        const prompts = taskActions.filter(action => action.kind === 'prompt');
        const lastAction = taskActions.at(-1);
        const heldDeliveryId = proof.keepDeliveryHeld && lastAction?.kind === 'delivery' && lastAction.status === 'uncertain' ?
          lastAction.deliveryId : undefined;
        if (prompts.length !== 1 || (proof.keepDeliveryHeld && !heldDeliveryId) ||
            taskActions.some(action => (action.status !== 'confirmed' && !(heldDeliveryId && action === lastAction)) ||
            (action.kind !== 'prompt' && action.kind !== 'delivery'))) conflict();
        const { history, outgoingId, turn, observation } = readConfirmedCheckpoint(JSON.parse(task.checkpoint ?? 'null'), prompts[0].evidence);
        if (!observation || observation.targetId !== (proof.previousTargetId ?? proof.targetId) ||
            (proof.previousTargetId !== undefined && !heldDeliveryId)) conflict();
        const versions = messages.listMessages(principal, taskId);
        const request = versions.filter(row => row.role === 'requester');
        if (request.length !== 1 || request[0].museMessageId !== outgoingId || request[0].position !== 0 ||
            request[0].version !== 1 || request[0].content !== task.instruction) conflict();
        const latestReplies = new Map(versions.filter(row => row.role !== 'requester').map(row => [row.museMessageId, row]));
        if (task.problemCode === REPLY_PROVENANCE_HELD && (!observation.requiresExplicitOrigin || !observation.backgroundProgress ||
            observation.following.length !== 2 || !sameIdentity(observation.backgroundProgress, observation.following[0]) ||
            observation.following[1].turn !== observation.backgroundProgress.turn || observation.backgroundProgress.turn === turn ||
            latestReplies.size !== 2 || [...latestReplies.values()].some(row => row.role !== 'conversation'))) conflict();
        const taskDeliveries = deliveries.listDeliveries(principal, taskId);
        const receipts = new Map(taskActions.map(action => [action.deliveryId, action.evidence]));
        if (latestReplies.size) verifyConfirmedText(taskDeliveries, latestReplies, receipts, heldDeliveryId);
        else {
          if (principal.kind !== 'telegram' || !proof.backgroundReady || !observation.documentEpoch ||
              taskActions.length !== 1 || taskDeliveries.length || heldDeliveryId) conflict();
          const late = readLateGeneralReplies(principal, taskId);
          if (observation.following.some(row => !late.some(saved => saved.id === row.id && saved.turn === row.turn &&
              !saved.pending && tasks.isGeneralSlotReleased(principal, saved.ownerId)))) conflict();
        }
        const { exclusions } = readEarlierGeneralHistory(principal, taskId, proof.keepDeliveryHeld);
        const oldTurns = new Set([...exclusions.turns, ...history.map(row => row.turn)]);
        const oldIds = new Set([...exclusions.ids, ...history.map(row => row.id)]);
        if (oldTurns.has(turn) || oldIds.has(outgoingId)) conflict();
        const lateReceipts = principal.kind === 'telegram' ? readLateGeneralReplies(principal, taskId) : [];
        const late = new Set(lateReceipts.map(row => row.id));
        for (const id of late) oldIds.delete(id);
        const eligible = eligibleGeneralReplies(oldTurns, oldIds, observation).filter(row => !late.has(row.id));
        // A new target requires every following identity and body to be backed by the original task.
        if (proof.previousTargetId !== undefined && eligible.length !== observation.following.length) conflict();
        if (eligible.length !== latestReplies.size || eligible.length !== proof.replies.length || eligible.some((row, index) => {
          const reply = latestReplies.get(row.id);
          const observed = proof.replies[index];
          return !reply || observed?.id !== row.id || observed.text !== reply.content || reply.position !== index + 1 ||
            (reply.role === 'muse' && row.turn !== turn && !sameIdentity({ id: outgoingId, turn, role: 'user' }, observed.requestOrigin)) ||
            (reply.role === 'conversation' && row.turn === turn && !observation.requiresExplicitOrigin);
        })) conflict();
        const progress = proof.backgroundProgress;
        if (progress && (!observation.documentEpoch || proof.previousTargetId || heldDeliveryId ||
            !sameIdentity(progress, observation.following.at(-1)) ||
            (latestReplies.get(progress.id)?.content !== progress.text &&
              (principal.kind !== 'telegram' || readReleasedLateProgress(principal, taskId, progress) !== progress.text)))) conflict();
        let savedCheckpoint = task.checkpoint;
        if (progress || observation.backgroundProgress || proof.previousTargetId !== undefined) {
          const backgroundProgress = progress && { id: progress.id, turn: progress.turn, role: progress.role };
          savedCheckpoint = JSON.stringify({ history, outgoingId, turn, observation: {
            ...observation, targetId: proof.targetId, backgroundProgress,
          } });
        }
        const checkpoint = writeTaskCheckpoint(principal, taskId, { expectedRevision: proof.expectedRevision,
          checkpoint: savedCheckpoint, problemCode: heldDeliveryId ? GENERAL_DELIVERY_HELD : null });
        saveSlotRelease(checkpoint, versions.length, taskDeliveries.length);
        const released = heldDeliveryId ? tasks.isHeldDeliverySlotReleased(principal, taskId) : tasks.isGeneralSlotReleased(principal, taskId);
        if (!released) conflict();
      });
    }

    function saveSlotRelease(task: Task, messageVersions: number, deliveryCount: number) {
      database.prepare(`INSERT INTO general_slot_releases VALUES (?, ?, ?, ?)
        ON CONFLICT (task_id) DO UPDATE SET checkpoint_revision = excluded.checkpoint_revision,
          message_versions = excluded.message_versions, deliveries = excluded.deliveries`)
        .run(task.taskId, task.checkpointRevision, messageVersions, deliveryCount);
    }

    function readGeneralTurn(principal: Principal, task: Task) {
      expectGeneralText(principal, task);
      const prompt = actions.listTaskActions(principal, task.taskId).find(action => action.kind === 'prompt' && action.status === 'confirmed');
      if (!prompt) conflict();
      return readConfirmedCheckpoint(JSON.parse(task.checkpoint ?? 'null'), prompt.evidence);
    }

    function listReleasedGeneralTurns(principal: TelegramPrincipal, successorId: string) {
      const successor = tasks.getTask(principal, successorId);
      const current = readGeneralTurn(principal, successor);
      return tasks.listTasks(principal, successor.conversationId).flatMap(task => {
        if (task.queuePosition >= successor.queuePosition || !tasks.isGeneralSlotReleased(principal, task.taskId)) return [];
        const prior = readGeneralTurn(principal, task);
        const wasBackground = !!(prior.observation?.requiresExplicitOrigin || prior.observation?.backgroundProgress ||
          (prior.observation?.documentEpoch && messages.listMessages(principal, task.taskId).every(row => row.role === 'requester')));
        return [{ task, outgoing: earlierOutgoing(prior, current), wasBackground }];
      });
    }

    function releasedBackgroundProgress(principal: TelegramPrincipal, task: Task, prior: ReturnType<typeof readConfirmedCheckpoint>, history: MessageIdentity[],
      document: Pick<ChatObservation, 'targetId' | 'documentEpoch'> | undefined) {
      const { observation, outgoingId, turn } = prior;
      const progress = observation?.backgroundProgress;
      if (!progress || !document?.documentEpoch || document.documentEpoch !== observation.documentEpoch ||
          document.targetId !== observation.targetId) return;
      const index = history.findIndex(row => sameIdentity({ id: outgoingId, turn, role: 'user' }, row));
      if (index < 0 || !observation.following.every((row, offset) => sameIdentity(row, history[index + 1 + offset]))) return;
      const message = messages.listMessages(principal, task.taskId).findLast(row => row.museMessageId === progress.id);
      const text = message?.content ?? readReleasedLateProgress(principal, task.taskId, progress);
      if (text !== undefined) return { ...progress, text };
    }

    function readReleasedLateProgress(principal: TelegramPrincipal, successorId: string, row: MessageIdentity) {
      const saved = readLateGeneralReplies(principal, successorId).find(receipt =>
        receipt.id === row.id && receipt.turn === row.turn && !receipt.pending && receipt.requestOriginId);
      if (!saved || !tasks.isGeneralSlotReleased(principal, saved.ownerId)) return;
      return messages.listMessages(principal, saved.ownerId).findLast(message =>
        message.museMessageId === row.id && message.version === saved.version)?.content;
    }

    function hasReleasedBackgroundProgress(principal: TelegramPrincipal, successorId: string, history: MessageIdentity[],
      document: Pick<ChatObservation, 'targetId' | 'documentEpoch'>, progress: MessageBody) {
      if (!sameIdentity(progress, history.at(-1))) return false;
      const successor = tasks.getTask(principal, successorId);
      const owners = tasks.listTasks(principal, successor.conversationId).filter(task => {
        if (task.queuePosition >= successor.queuePosition || !tasks.isGeneralSlotReleased(principal, task.taskId)) return false;
        const saved = releasedBackgroundProgress(principal, task, readGeneralTurn(principal, task), history, document);
        return saved && sameIdentity(progress, saved) && saved.text === progress.text;
      });
      return owners.length === 1;
    }

    function earlierOutgoing(turn: ReturnType<typeof readConfirmedCheckpoint>, current: ReturnType<typeof readConfirmedCheckpoint>) {
      const outgoing: MessageIdentity = { id: turn.outgoingId, turn: turn.turn, role: 'user' };
      if (current.observation?.documentEpoch && turn.observation?.targetId === current.observation.targetId &&
          turn.observation.documentEpoch === current.observation.documentEpoch && current.history.some(row => sameIdentity(outgoing, row))) return outgoing;
    }

    function checkLateGeneralReply(principal: TelegramPrincipal, successorId: string, task: Task, reply: MessageIdentity) {
      const successor = tasks.getTask(principal, successorId);
      if (successor.status !== 'running' || successor.conversationId !== task.conversationId || successor.queuePosition <= task.queuePosition ||
          tasks.latestGeneralTurn(principal, task.conversationId)?.taskId !== successorId || reply.role !== 'assistant') conflict();
      const current = readGeneralTurn(principal, successor);
      const outgoing = earlierOutgoing(readGeneralTurn(principal, task), current);
      if (!outgoing ||
          !current.observation?.following.some(row => sameIdentity(row, reply)) || current.history.some(row => row.id === reply.id)) conflict();
      return outgoing;
    }

    /** A late result changes the older release snapshot until its own delivery receipts are confirmed. */
    function saveLateGeneralReply(principal: TelegramPrincipal, successorId: string, ownerId: string, reply: MessageBody,
      replyToMessageId?: number) {
      return transaction(database, () => {
        const task = tasks.getTask(principal, ownerId);
        if (!tasks.isGeneralSlotReleased(principal, ownerId)) conflict();
        const outgoing = checkLateGeneralReply(principal, successorId, task, reply);
        if (reply.conversationOnly || !sameIdentity(outgoing, reply.requestOrigin)) conflict();
        const role = 'muse';
        const saved = messages.listMessages(principal, ownerId);
        const prior = saved.findLast(row => row.museMessageId === reply.id);
        const association = database.prepare('SELECT * FROM general_late_replies WHERE successor_id = ? AND message_id = ?')
          .get(successorId, reply.id);
        if (association && (association.owner_id !== ownerId || association.turn_id !== reply.turn ||
            association.reply_to_message_id !== (replyToMessageId ?? null) || association.pending !== 0 ||
            association.version !== prior?.version)) conflict();
        if (prior && prior.role !== role) conflict();
        if (prior?.content === reply.text) return;
        const message = writeMessage(principal, { taskId: ownerId, museMessageId: reply.id, role,
          position: prior?.position ?? (saved.at(-1)?.position ?? 0) + 1,
          version: (prior?.version ?? 0) + 1, content: reply.text });
        database.prepare(`INSERT INTO general_late_replies VALUES (?, ?, ?, ?, ?, ?, 1, ?)
          ON CONFLICT (successor_id, message_id) DO UPDATE SET version = excluded.version, pending = 1,
            request_origin_id = excluded.request_origin_id`)
          .run(successorId, ownerId, reply.id, message.version, reply.turn, replyToMessageId ?? null, outgoing.id);
        // A new late version can be held even if an earlier hold on this task was already reported.
        database.prepare(`UPDATE general_hold_notices SET kind = 'delivery', claimed = 0 WHERE task_id = ?`).run(ownerId);
        return message;
      });
    }

    function readLateGeneralReplies(principal: TelegramPrincipal, successorId: string) {
      expectGeneralText(principal, tasks.getTask(principal, successorId));
      return database.prepare('SELECT * FROM general_late_replies WHERE successor_id = ?').all(successorId).map(row => ({
        ownerId: text(row, 'owner_id'), id: text(row, 'message_id'), turn: text(row, 'turn_id'),
        version: integer(row, 'version'), pending: row.pending === 1,
        requestOriginId: row.request_origin_id === null ? undefined : text(row, 'request_origin_id'),
        replyToMessageId: row.reply_to_message_id === null ? undefined : integer(row, 'reply_to_message_id'),
      }));
    }

    function readPendingLateGeneralReply(principal: TelegramPrincipal, successorId: string) {
      const pending = readLateGeneralReplies(principal, successorId).find(row => row.pending);
      if (!pending) return;
      const task = tasks.getTask(principal, pending.ownerId);
      const outgoing = checkLateGeneralReply(principal, successorId, task, { id: pending.id, turn: pending.turn, role: 'assistant' });
      const release = database.prepare('SELECT checkpoint_revision FROM general_slot_releases WHERE task_id = ?').get(task.taskId);
      const message = messages.listMessages(principal, task.taskId).findLast(row => row.museMessageId === pending.id);
      if (pending.requestOriginId !== outgoing.id || release?.checkpoint_revision !== task.checkpointRevision ||
          task.status !== 'running' || task.problemCode !== null || message?.version !== pending.version || message.role !== 'muse') conflict();
      return { task, message, replyToMessageId: pending.replyToMessageId };
    }

    function claimLateGeneralHoldNotice(principal: TelegramPrincipal, successorId: string) {
      return transaction(database, () => {
        const pending = readLateGeneralReplies(principal, successorId).find(row => row.pending);
        if (!pending) return false;
        // Keep the owner's release revision intact: safe receipt recovery still needs that anchor.
        const taskId = pending.ownerId;
        saveHoldNotice(taskId, 'delivery');
        return !!claimHoldNotice(taskId);
      });
    }

    function confirmLateGeneralReplyDelivery(principal: TelegramPrincipal, successorId: string) {
      transaction(database, () => {
        const pending = readPendingLateGeneralReply(principal, successorId);
        if (!pending) conflict();
        const { task, message } = pending;
        const ownerId = task.taskId;
        const versions = messages.listMessages(principal, ownerId);
        const latest = new Map(versions.filter(row => row.role !== 'requester').map(row => [row.museMessageId, row]));
        const parts = deliveries.listDeliveries(principal, ownerId);
        const receipts = new Map(actions.listTaskActions(principal, ownerId).map(action => [action.deliveryId, action.evidence]));
        verifyConfirmedText(parts, latest, receipts);
        saveSlotRelease(task, versions.length, parts.length);
        if (!tasks.isGeneralSlotReleased(principal, ownerId)) conflict();
        database.prepare('UPDATE general_late_replies SET pending = 0 WHERE successor_id = ? AND message_id = ?')
          .run(successorId, message.museMessageId);
      });
    }

    function readProvenanceAnchor(principal: Principal, taskId: string) {
      const task = tasks.getTask(principal, taskId);
      expectGeneralText(principal, task);
      const taskActions = actions.listTaskActions(principal, taskId);
      const [prompt, ...deliveryActions] = taskActions;
      if (task.status !== 'running' || task.problemCode !== REPLY_PROVENANCE_HELD || prompt?.kind !== 'prompt' ||
          prompt.status !== 'confirmed' || !deliveryActions.length || deliveryActions.some(action => action.kind !== 'delivery' ||
            action.status === 'claimed' || action.status === 'uncertain')) conflict();
      const { history, outgoingId, turn, observation } = readConfirmedCheckpoint(JSON.parse(task.checkpoint ?? 'null'), prompt.evidence);
      const following = observation?.following;
      if (!following?.length || !observation || observation.requiresExplicitOrigin) conflict();
      const versions = messages.listMessages(principal, taskId);
      const requests = versions.filter(row => row.role === 'requester');
      const [request] = requests;
      if (requests.length !== 1 || request.museMessageId !== outgoingId || request.position !== 0 || request.version !== 1 ||
          request.content !== task.instruction) conflict();
      const replies = new Map(versions.filter(row => row.role !== 'requester').map(row => [row.museMessageId, row]));
      const taskDeliveries = deliveries.listDeliveries(principal, taskId);
      if (!replies.size || taskDeliveries.some(({ source }) => {
        if (source.kind !== 'message' && source.kind !== 'conversation-message') return true;
        const reply = replies.get(source.museMessageId);
        return !reply || (reply.role === 'conversation') !== (source.kind === 'conversation-message');
      })) conflict();
      const receipts = new Map(deliveryActions.map(action => [action.deliveryId, action.evidence]));
      if (!observation.conversationCount) verifyConfirmedText(taskDeliveries, replies, receipts);
      const outgoing: MessageBody = { id: outgoingId, turn, role: 'user', text: request.content };
      const bodies: MessageBody[] = [outgoing];
      const followingPositions = new Map(following.map((row, index) => [row.id, index]));
      let lastPosition = -1;
      for (const [position, reply] of [...replies.values()].entries()) {
        const index = followingPositions.get(reply.museMessageId);
        if (index === undefined || index <= lastPosition || reply.position !== position + 1) conflict();
        const row = following[index];
        bodies.push({ ...row, text: reply.content, ...(reply.role === 'conversation' ? { conversationOnly: true } : {}) });
        lastPosition = index;
      }
      // Only previously classified and fully delivered rows may leave the visible window.
      const allConfirmed = taskDeliveries.length === deliveryActions.length && deliveryActions.every(action => action.status === 'confirmed');
      const firstUnknown = following.findIndex(row => !replies.has(row.id));
      const trimThrough = history.length + 1 + (observation.conversationCount ?? (firstUnknown < 0 ? following.length : firstUnknown));
      return { task, history, outgoing, following, rows: [...history, outgoing, ...following], bodies, replies, receipts,
        targetId: observation.targetId, trimThrough, classified: !!observation.conversationCount, allConfirmed, lastPosition,
        messageVersions: versions.length, taskDeliveries };
    }

    function verifyProvenanceReservation(principal: Principal, proof: ReturnType<typeof readProvenanceAnchor>, successorId?: string) {
      const { task } = proof;
      const fresh = readProvenanceAnchor(principal, task.taskId);
      if (!isDeepStrictEqual(fresh, proof)) conflict();
      const latest = tasks.latestGeneralTurn(principal, task.conversationId);
      if (latest?.taskId !== (successorId ?? task.taskId) || (successorId && latest.status !== 'queued')) conflict();
      if (principal.kind !== 'telegram' || tasks.listActiveGeneralTasks(principal, task.conversationId)
        .some(active => active.taskId !== task.taskId && active.taskId !== successorId)) conflict();
      return readEarlierGeneralHistory(principal, task.taskId).exclusions;
    }

    function stageProvenanceAppend(principal: Principal, proof: ReturnType<typeof readProvenanceAnchor>,
      current: MessageIdentity[], observed: (MessageIdentity | MessageBody)[], successorId?: string) {
      transaction(database, () => {
        const { task, history, outgoing, following, replies, targetId } = proof;
        const knownIds = new Set(verifyProvenanceReservation(principal, proof, successorId).ids);
        const { prefix, appended } = readConversationAppend(current, proof, targetId);
        // Keep newly verified older IDs in the checkpoint even when they are subsequently clipped.
        const updatedHistory = prefix ? current.slice(0, prefix + history.length).map(({ id, role, turn }) => ({ id, role, turn })) : history;
        if (prefix && updatedHistory.some(row => row.turn === outgoing.turn)) conflict();
        if ([outgoing, ...following, ...appended].some(row => knownIds.has(row.id))) conflict();
        const next = [...following, ...appended];
        const expected = [...(proof.classified ? [] : following.filter(row => !replies.has(row.id))), ...appended];
        if (expected.length !== observed.length || expected.some((row, i) => !sameIdentity(row, observed[i]))) conflict();
        let position = replies.size;
        for (const row of observed) {
          if (!('text' in row)) continue;
          // Sending behind a later confirmed message would change Telegram's conversation order.
          const index = next.findIndex(identity => identity.id === row.id);
          if (index <= proof.lastPosition) conflict();
          writeMessage(principal, { taskId: task.taskId, museMessageId: row.id, role: 'conversation',
            position: ++position, version: 1, content: row.text });
        }
        writeTaskCheckpoint(principal, task.taskId, { expectedRevision: task.checkpointRevision, problemCode: REPLY_PROVENANCE_HELD,
          checkpoint: JSON.stringify({ history: updatedHistory, outgoingId: outgoing.id, turn: outgoing.turn,
            observation: { targetId, following: next, conversationCount: next.length } }) });
      });
    }

    function releaseProvenanceSlot(principal: Principal, proof: ReturnType<typeof readProvenanceAnchor>, successorId?: string) {
      transaction(database, () => {
        verifyProvenanceReservation(principal, proof, successorId);
        if (!proof.classified || !proof.allConfirmed) conflict();
        verifyConfirmedText(proof.taskDeliveries, proof.replies, proof.receipts);
        saveSlotRelease(proof.task, proof.messageVersions, proof.taskDeliveries.length);
        if (!tasks.isProvenanceSlotReleased(principal, proof.task.taskId)) conflict();
      });
    }

    function readOperatorTurn(principal: TelegramPrincipal, taskId: string, kind: 'held' | 'external' | 'released-hold'): OperatorTurn {
      const task = tasks.getTask(principal, taskId);
      const route = routes.getRoute(principal, task.conversationId);
      expectGeneralText(principal, task);
      const released = kind === 'external' ? tasks.isGeneralSlotReleased(principal, taskId) :
        kind === 'released-hold' ? tasks.isHeldDeliverySlotReleased(principal, taskId) : task.problemCode === 'observation-held';
      const held = kind !== 'external';
      if (!released || task.status !== 'running' || route.navigation.kind !== 'main' ||
          (kind !== 'released-hold' && (tasks.latestGeneralTurn(principal, task.conversationId)?.taskId !== taskId ||
            tasks.listActiveGeneralTasks(principal, task.conversationId).some(active => active.taskId !== taskId))) ||
          database.prepare(`SELECT 1 FROM files WHERE task_id = ? UNION ALL
            SELECT 1 FROM questions WHERE task_id = ?`).get(taskId, taskId)) conflict();
      const taskActions = actions.listTaskActions(principal, taskId);
      const [prompt, deliveryAction] = taskActions;
      const taskDeliveries = deliveries.listDeliveries(principal, taskId);
      const [delivery] = taskDeliveries;
      const versions = messages.listMessages(principal, taskId);
      const [request, reply] = versions;
      if (taskActions.length !== 2 || prompt.kind !== 'prompt' || prompt.status !== 'confirmed' ||
          deliveryAction.kind !== 'delivery' || deliveryAction.status !== (held ? 'uncertain' : 'confirmed') ||
          taskDeliveries.length !== 1 || deliveryAction.deliveryId !== delivery.deliveryId || delivery.part !== 0 || delivery.version !== 1 ||
          versions.length !== 2 || request.role !== 'requester' || request.version !== 1 || request.position !== 0 ||
          request.content !== task.instruction || reply.version !== 1 || reply.position !== 1) conflict();
      const { history, outgoingId, turn, observation } = readConfirmedCheckpoint(JSON.parse(task.checkpoint ?? 'null'), prompt.evidence);
      const following = observation?.following[0];
      if (!observation || observation.following.length !== 1 || !following || outgoingId !== request.museMessageId ||
          following.id !== reply.museMessageId || reply.role !== (following.turn === turn ? 'muse' : 'conversation') ||
          (delivery.source.kind !== 'message' && delivery.source.kind !== 'conversation-message') ||
          delivery.source.kind !== (reply.role === 'muse' ? 'message' : 'conversation-message') ||
          delivery.source.museMessageId !== reply.museMessageId || delivery.telegramTextPart?.kind !== 'send' ||
          delivery.telegramTextPart.text !== reply.content || delivery.status !== deliveryAction.status) conflict();
      const pair: OperatorTurn['pair'] = [{ id: outgoingId, role: 'user', turn, text: request.content },
        { ...following, text: reply.content }];
      readExternalSuccessor({ history, pair });
      if (!held) verifyConfirmedText(taskDeliveries, new Map([[reply.museMessageId, reply]]),
        new Map([[delivery.deliveryId, deliveryAction.evidence]]));
      const update = database.prepare('SELECT update_id, message_id FROM telegram_updates WHERE task_id = ?').get(taskId);
      return { route, task, history, targetId: observation.targetId, pair,
        promptActionId: prompt.actionId, deliveryActionId: deliveryAction.actionId, deliveryId: delivery.deliveryId,
        receipt: deliveryAction.evidence, update: update && { updateId: integer(update, 'update_id'), messageId: integer(update, 'message_id') } };
    }

    function readReleasedExternalTurn(principal: TelegramPrincipal, taskId: string) {
      return readSnapshot(() => readOperatorTurn(principal, taskId, 'external'));
    }

    function readExternalRow(taskId: string) {
      if (readOnly && !database.prepare(`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'general_external_successors'`).get()) return;
      return database.prepare('SELECT target_id, proof FROM general_external_successors WHERE task_id = ?').get(taskId);
    }

    function readExternalContinuation(principal: Principal, taskId: string) {
      if (principal.kind !== 'telegram') return;
      tasks.getTask(principal, taskId);
      const saved = readExternalRow(taskId);
      if (!saved) return;
      const original = readOperatorTurn(principal, taskId, 'released-hold');
      const external = readExternalSuccessor(JSON.parse(text(saved, 'proof')));
      const targetId = text(saved, 'target_id');
      if (!isIdentifier(targetId) || targetId === original.targetId) conflict();
      return { ...external, targetId, bodies: [...original.pair, ...external.pair] };
    }

    function inspectExternalContinuation(principal: TelegramPrincipal, taskId: string, external: OperatorTurn) {
      const original = readOperatorTurn(principal, taskId, 'held');
      if (readExternalRow(taskId) ||
          !original.update || original.route.conversationId === external.route.conversationId ||
          original.route.profileId !== external.route.profileId || original.route.museAccountId !== external.route.museAccountId ||
          external.route.navigation.kind !== 'main' || original.targetId !== external.targetId ||
          (external.update && (external.update.updateId <= original.update.updateId || external.update.messageId <= original.update.messageId ||
            Number(external.receipt) <= external.update.messageId)) ||
          Number(external.receipt) <= original.update.messageId || database.prepare(`SELECT 1 FROM tasks WHERE task_id = ?
            UNION ALL SELECT 1 FROM conversations WHERE conversation_id = ?
            UNION ALL SELECT 1 FROM action_claims WHERE action_id IN (?, ?) OR (kind = 'delivery' AND status = 'confirmed' AND evidence = ?)
            UNION ALL SELECT 1 FROM deliveries WHERE delivery_id = ?
            UNION ALL SELECT 1 FROM telegram_updates WHERE bot_id = ? AND (update_id = ? OR (conversation_id = ? AND message_id IN (?, ?)))`)
            .get(external.task.taskId, external.route.conversationId, external.promptActionId, external.deliveryActionId,
              external.receipt, external.deliveryId, principal.botId, external.update?.updateId ?? null, original.route.conversationId,
              external.update?.messageId ?? null, Number(external.receipt))) conflict();
      const { exclusions } = readEarlierGeneralHistory(principal, taskId, true);
      const originalRows = [...original.history, ...original.pair];
      const ids = new Set([...exclusions.ids, ...originalRows.map(row => row.id)]);
      const turns = new Set([...exclusions.turns, ...originalRows.map(row => row.turn)]);
      if (original.pair.some(row => exclusions.ids.includes(row.id) || exclusions.turns.includes(row.turn)) ||
          external.pair.some(row => ids.has(row.id) || turns.has(row.turn))) conflict();
      retainedHistory(external.history, { history: original.history, rows: originalRows }, original.targetId);
      return original;
    }

    function reconcileExternalContinuation(principal: TelegramPrincipal, original: OperatorTurn,
      external: OperatorTurn, targetId: string) {
      transaction(database, () => {
        const fresh = inspectExternalContinuation(principal, original.task.taskId, external);
        if (!isDeepStrictEqual(original, fresh) || !isIdentifier(targetId) || targetId === fresh.targetId) conflict();
        const checkpoint = writeTaskCheckpoint(principal, fresh.task.taskId, { expectedRevision: fresh.task.checkpointRevision,
          checkpoint: fresh.task.checkpoint, problemCode: GENERAL_DELIVERY_HELD });
        saveSlotRelease(checkpoint, 2, 1);
        database.prepare(`INSERT INTO general_external_successors (task_id, target_id, source_conversation_id, source_task_id,
          source_prompt_action, source_delivery_action, source_update_id, source_message_id, proof) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(fresh.task.taskId, targetId, external.route.conversationId, external.task.taskId, external.promptActionId,
            external.deliveryActionId, external.update?.updateId ?? null, external.update?.messageId ?? null,
            JSON.stringify({ history: external.history, pair: external.pair }));
        if (!tasks.isHeldDeliverySlotReleased(principal, fresh.task.taskId)) conflict();
      });
    }

    /** Reclaim a released observation before changing its checkpoint or delivering a late edit. */
    function resumeReleasedGeneralSlot(principal: Principal, taskId: string): boolean {
      return transaction(database, () => {
        const task = tasks.getTask(principal, taskId);
        if (!tasks.isGeneralSlotReleased(principal, taskId) ||
            tasks.latestGeneralTurn(principal, task.conversationId)?.taskId !== taskId) return false;
        database.prepare('DELETE FROM general_slot_releases WHERE task_id = ?').run(taskId);
        return true;
      });
    }

    function armRejectedTaskNotice(task: Task) {
      database.prepare(`UPDATE telegram_updates SET notice_state = 'pending' WHERE task_id = ? AND notice_state IS NULL`)
        .run(task.taskId);
    }

    function cancelUnstartedPrompt(principal: TelegramPrincipal, taskId: string) {
      transaction(database, () => {
        const task = tasks.getTask(principal, taskId);
        if (task.status !== 'queued' || actions.listTaskActions(principal, taskId).length) conflict();
        armRejectedTaskNotice(writeTaskOutcome(principal, taskId, 'cancelled'));
      });
    }

    function cancelUnsentPrompt(principal: Principal, actionId: string, claimToken: string,
      reason: 'muse-logout-before-send' | 'held-transcript-changed-before-send' | 'muse-rejected-before-insert' |
        'muse-draft-mismatch' | 'muse-send-disabled' | 'muse-send-missing' | 'muse-control-lost-before-send' = 'muse-logout-before-send') {
      transaction(database, () => {
        const action = actions.getAction(principal, actionId);
        if (action.kind !== 'prompt' || action.status !== 'claimed' || tasks.getTask(principal, action.taskId).status !== 'queued') conflict();
        writeOutcome(principal, actionId, claimToken, 'failed', reason);
        armRejectedTaskNotice(writeTaskOutcome(principal, action.taskId, 'cancelled'));
      });
    }

    function noticeKey(principal: TelegramPrincipal, notice: GeneralRejectionNotice) {
      if (routes.getRoute(principal, notice.conversationId).navigation.kind !== 'main') conflict();
      return [principal.botId, notice.conversationId, notice.updateId] as const;
    }

    function readGeneralRejectionNotice(principal: TelegramPrincipal, notice: GeneralRejectionNotice) {
      const row = database.prepare(`SELECT notice_state, notice_attempt, notice_retry_at_ms FROM telegram_updates
        WHERE bot_id = ? AND conversation_id = ? AND update_id = ?`).get(...noticeKey(principal, notice));
      if (!row) conflict();
      // A pre-migration rejection had no receipt journal. It is also unsafe to resend.
      const state = row.notice_state ?? 'in-flight';
      if (state !== 'pending' && state !== 'in-flight' && state !== 'confirmed' && state !== 'rejected') conflict();
      return { state, attempts: integer(row, 'notice_attempt'),
        retryAtMs: row.notice_retry_at_ms === null ? undefined : integer(row, 'notice_retry_at_ms') };
    }

    function claimGeneralRejectionNotice(principal: TelegramPrincipal, notice: GeneralRejectionNotice, priorAttempts: number, nowMs: number) {
      return database.prepare(`UPDATE telegram_updates SET notice_state = 'in-flight', notice_attempt = notice_attempt + 1,
        notice_retry_at_ms = NULL WHERE bot_id = ? AND conversation_id = ? AND update_id = ? AND notice_state = 'pending'
        AND notice_attempt = ? AND (notice_retry_at_ms IS NULL OR notice_retry_at_ms <= ?)`)
        .run(...noticeKey(principal, notice), priorAttempts, nowMs).changes === 1;
    }

    function finishGeneralRejectionNotice(principal: TelegramPrincipal, notice: GeneralRejectionNotice, attempt: number,
      outcome: 'confirmed' | 'rejected' | 'skipped' | { retryAtMs: number }) {
      const outcomeState = outcome === 'confirmed' || outcome === 'rejected' ? outcome : 'pending';
      const retryAtMs = typeof outcome === 'string' ? null : outcome.retryAtMs;
      const attempts = outcome === 'skipped' ? attempt - 1 : attempt;
      if (database.prepare(`UPDATE telegram_updates SET notice_state = ?, notice_retry_at_ms = ?, notice_attempt = ?
        WHERE bot_id = ? AND conversation_id = ? AND update_id = ? AND notice_state = 'in-flight' AND notice_attempt = ?`)
        .run(outcomeState, retryAtMs, attempts, ...noticeKey(principal, notice), attempt).changes !== 1) conflict();
    }

    function listUnresolvedTaskNotices(principal: TelegramPrincipal): GeneralRejectionNotice[] {
      const route = routes.findTelegramRoute(principal);
      if (!route || route.navigation.kind !== 'main') return [];
      return database.prepare(`SELECT update_id FROM telegram_updates WHERE bot_id = ? AND conversation_id = ?
        AND task_id IS NOT NULL AND notice_state IN ('pending', 'in-flight', 'rejected') ORDER BY update_id`)
        .all(principal.botId, route.conversationId).map(row => ({ conversationId: route.conversationId, updateId: integer(row, 'update_id') }));
    }

    /** Reads the authorized recovery state in one snapshot that ends before returning. */
    function readSnapshot<T>(read: () => T): T {
      database.exec('BEGIN DEFERRED');
      try {
        const snapshot = read();
        database.exec('COMMIT');
        return snapshot;
      } catch (error) {
        if (database.isTransaction) database.exec('ROLLBACK');
        throw error;
      }
    }

    function readTaskRecoverySnapshot(principal: Principal, taskId: string) {
      return readSnapshot(() => {
        const task = tasks.getTask(principal, taskId);
        return { task, route: routes.getRoute(principal, task.conversationId), actions: actions.listTaskActions(principal, taskId) };
      });
    }

    return { ...records, ...actions, listGeneralReplyMappings, readGeneralReplyIdentity, listReleasedGeneralTurns, hasReleasedBackgroundProgress, saveLateGeneralReply,
      readReleasedLateProgress,
      confirmLateGeneralReplyDelivery, readLateGeneralReplies, readPendingLateGeneralReply, claimLateGeneralHoldNotice, readTaskRecoverySnapshot,
      readEarlierGeneralHistory, confirmPrompt, reconcileObservedPrompt,
      releaseGeneralSlot, resumeReleasedGeneralSlot, holdGeneralObservation, claimGeneralHoldNotice, verifyBackgroundReceipt,
      readProvenanceAnchor: (principal: Principal, taskId: string) => readSnapshot(() => readProvenanceAnchor(principal, taskId)),
      stageProvenanceAppend, releaseProvenanceSlot,
      readExternalContinuation, readReleasedExternalTurn, reconcileExternalContinuation,
      inspectExternalContinuation: (principal: TelegramPrincipal, taskId: string, external: OperatorTurn) =>
        readSnapshot(() => inspectExternalContinuation(principal, taskId, external)),
      cancelUnstartedPrompt, cancelUnsentPrompt, readGeneralRejectionNotice, claimGeneralRejectionNotice, finishGeneralRejectionNotice,
      listUnresolvedTaskNotices, close, [Symbol.dispose]: close };
  } catch (error) {
    database.close();
    throw error;
  }
}

interface OperatorTurn {
  task: Task;
  route: ConversationRoute;
  history: MessageIdentity[];
  pair: [MessageBody, MessageBody];
  targetId: string;
  promptActionId: string;
  deliveryActionId: string;
  deliveryId: string;
  receipt: string | null;
  update?: { updateId: number; messageId: number };
}
