import { DatabaseSync } from 'node:sqlite';
import type { AccountAccess } from '../config/account-access.ts';
import { actionClaims } from './action-claims.ts';
import { conversationRoutes, type Principal } from './conversation-routes.ts';
import { deliveryRecords } from './deliveries.ts';
import { fileRecords } from './files.ts';
import { excludeTurnsWithOldIds, hasHistory, readConfirmedCheckpoint, sameIdentity, type MessageIdentity } from './general-checkpoint.ts';
import { messageRecords } from './messages.ts';
import { migrate } from './migrations.ts';
import { conflict, transaction } from './sqlite.ts';
import { GENERAL_SLOT_RELEASED, taskRecords, type Task } from './tasks.ts';

/** Opens the local store in a private directory with the caller's current trusted authorization policy. */
export function openBridgeStore(path: string, access: AccountAccess) {
  if (typeof access?.resolveTelegramBinding !== 'function' || typeof access.resolveAgentProfile !== 'function') {
    throw new Error('Trusted account access is required');
  }
  const database = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  try {
    database.exec('PRAGMA busy_timeout = 5000');
    migrate(database);
    const routes = conversationRoutes(database, access);
    let isClosed = false;
    function close(): void {
      if (isClosed) return;
      database.close();
      isClosed = true;
    }
    const taskStore = taskRecords(database, routes);
    const { writeTaskCheckpoint, writeTaskOutcome, ...tasks } = taskStore;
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
      });
    }

    function expectGeneralText(principal: Principal, task: Task) {
      if (!tasks.isGeneralTextTask(principal, task.taskId)) conflict();
    }

    function readEarlierGeneralHistory(principal: Principal, taskId: string, requireLatest = false) {
      const task = tasks.getTask(principal, taskId);
      if (routes.getRoute(principal, task.conversationId).navigation.kind !== 'main') conflict();
      const ids = new Set<string>();
      const turns = new Set<string>();
      const checkpoints: { rows: MessageIdentity[]; history: MessageIdentity[]; released: boolean; confirmed: boolean }[] = [];
      const conversationTasks = tasks.listTasks(principal, task.conversationId);
      if (requireLatest && conversationTasks.at(-1)?.taskId !== taskId) conflict();
      for (const previous of conversationTasks) {
        if (previous.queuePosition >= task.queuePosition) break;
        const released = tasks.isGeneralSlotReleased(principal, previous.taskId);
        if (!released && !['completed', 'cancelled', 'failed'].includes(previous.status)) conflict();
        const earlierActions = actions.listTaskActions(principal, previous.taskId);
        if (earlierActions.some(action => action.status === 'claimed' || action.status === 'uncertain')) conflict();
        const prompt = earlierActions.find(action => action.kind === 'prompt' && action.status === 'confirmed');
        const durableIds = messages.listMessageIds(principal, previous.taskId);
        if (!prompt && durableIds.length) conflict();
        for (const id of durableIds) ids.add(id);
        if (!previous.checkpoint && !prompt && !durableIds.length) continue;
        const saved: unknown = JSON.parse(previous.checkpoint ?? 'null');
        if (!hasHistory(saved)) conflict();
        const rows = [...saved.history];
        if (prompt) {
          const { outgoingId, turn, observation } = readConfirmedCheckpoint(saved, prompt.evidence);
          rows.push({ id: outgoingId, turn, role: 'user' }, ...(observation?.following ?? []));
        }
        for (const row of rows) {
          ids.add(row.id);
          turns.add(row.turn);
        }
        if (rows.length) checkpoints.push({ rows, history: saved.history, released, confirmed: !!prompt });
      }
      return { exclusions: { ids: [...ids], turns: [...turns] }, checkpoints };
    }

    /** The old executor must be stopped. The caller verifies the exact text on the original main target. */
    function reconcileObservedPrompt(principal: Principal, receipt: { actionId: string; attempt: number; outgoingId: string },
      checkpoint: CheckpointUpdate & { checkpoint: string; problemCode: null }): void {
      transaction(database, () => {
        const action = actions.getAction(principal, receipt.actionId);
        const task = tasks.getTask(principal, action.taskId);
        expectGeneralText(principal, task);
        if (task.status !== 'queued' || task.problemCode !== 'observation-held' || checkpoint.problemCode !== null ||
            !database.prepare('SELECT 1 FROM telegram_updates WHERE task_id = ?').get(task.taskId) ||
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

    /** Caller has stopped the original observer or is that observer, and verified stable ready UI on this target. */
    function releaseGeneralSlot(principal: Principal, taskId: string, proof: {
      expectedRevision: number; targetId: string; replies: readonly { id: string; text: string }[];
    }): void {
      transaction(database, () => {
        const task = tasks.getTask(principal, taskId);
        expectGeneralText(principal, task);
        if (task.status !== 'running' || (task.problemCode !== null && task.problemCode !== 'observation-held') ||
            task.checkpointRevision !== proof.expectedRevision || tasks.isGeneralSlotReleased(principal, taskId) ||
            database.prepare(`SELECT 1 FROM tasks WHERE conversation_id = ? AND task_id <> ?
              AND status NOT IN ('completed', 'failed', 'cancelled') AND NOT (${GENERAL_SLOT_RELEASED})`)
              .get(task.conversationId, taskId)) conflict();
        const taskActions = actions.listTaskActions(principal, taskId);
        const prompts = taskActions.filter(action => action.kind === 'prompt');
        if (prompts.length !== 1 || taskActions.some(action => action.status !== 'confirmed' ||
            (action.kind !== 'prompt' && action.kind !== 'delivery'))) conflict();
        const { history, outgoingId, turn, observation } = readConfirmedCheckpoint(JSON.parse(task.checkpoint ?? 'null'), prompts[0].evidence);
        if (!observation || observation.targetId !== proof.targetId) conflict();
        const versions = messages.listMessages(principal, taskId);
        const request = versions.filter(row => row.role === 'requester');
        if (request.length !== 1 || request[0].museMessageId !== outgoingId || request[0].position !== 0 ||
            request[0].version !== 1 || request[0].content !== task.instruction) conflict();
        const latestReplies = new Map(versions.filter(row => row.role !== 'requester').map(row => [row.museMessageId, row]));
        const taskDeliveries = deliveries.listDeliveries(principal, taskId);
        const receipts = new Map(taskActions.map(action => [action.deliveryId, action.evidence]));
        verifyConfirmedText(taskDeliveries, latestReplies, receipts);
        const { exclusions } = readEarlierGeneralHistory(principal, taskId);
        const oldTurns = new Set([...exclusions.turns, ...history.map(row => row.turn)]);
        const oldIds = new Set([...exclusions.ids, ...history.map(row => row.id)]);
        if (oldTurns.has(turn) || oldIds.has(outgoingId)) conflict();
        const excluded = excludeTurnsWithOldIds(oldTurns, oldIds, observation.following);
        const eligible = observation.following.filter(row => !excluded.has(row.turn));
        if (eligible.length !== latestReplies.size || eligible.length !== proof.replies.length || eligible.some((row, index) => {
          const reply = latestReplies.get(row.id);
          const observed = proof.replies[index];
          return !reply || observed?.id !== row.id || observed.text !== reply.content || reply.position !== index + 1 ||
            reply.role !== (row.turn === turn ? 'muse' : 'conversation');
        })) conflict();
        const checkpoint = writeTaskCheckpoint(principal, taskId, { expectedRevision: proof.expectedRevision,
          checkpoint: task.checkpoint, problemCode: null });
        database.prepare(`INSERT INTO general_slot_releases VALUES (?, ?, ?, ?)
          ON CONFLICT (task_id) DO UPDATE SET checkpoint_revision = excluded.checkpoint_revision,
            message_versions = excluded.message_versions, deliveries = excluded.deliveries`)
          .run(taskId, checkpoint.checkpointRevision, versions.length, taskDeliveries.length);
        if (!tasks.isGeneralSlotReleased(principal, taskId)) conflict();
      });
    }

    /** Reclaim a released observation before changing its checkpoint or delivering a late edit. */
    function resumeReleasedGeneralSlot(principal: Principal, taskId: string): boolean {
      return transaction(database, () => {
        const task = tasks.getTask(principal, taskId);
        if (!tasks.isGeneralSlotReleased(principal, taskId) || database.prepare(`SELECT 1 FROM tasks
          WHERE conversation_id = ? AND queue_position > ?`).get(task.conversationId, task.queuePosition)) return false;
        database.prepare('DELETE FROM general_slot_releases WHERE task_id = ?').run(taskId);
        return true;
      });
    }

    function cancelUnsentPrompt(principal: Principal, actionId: string, claimToken: string) {
      transaction(database, () => {
        const action = actions.getAction(principal, actionId);
        if (action.kind !== 'prompt' || action.status !== 'claimed' || tasks.getTask(principal, action.taskId).status !== 'queued') conflict();
        writeOutcome(principal, actionId, claimToken, 'failed', 'muse-logout-before-send');
        writeTaskOutcome(principal, action.taskId, 'cancelled');
      });
    }

    /** Reads the authorized recovery state in one snapshot that ends before returning. */
    function readTaskRecoverySnapshot(principal: Principal, taskId: string) {
      database.exec('BEGIN DEFERRED');
      try {
        const task = tasks.getTask(principal, taskId);
        const route = routes.getRoute(principal, task.conversationId);
        const taskActions = actions.listTaskActions(principal, taskId);
        database.exec('COMMIT');
        return { task, route, actions: taskActions };
      } catch (error) {
        if (database.isTransaction) database.exec('ROLLBACK');
        throw error;
      }
    }

    return { ...records, ...actions, readTaskRecoverySnapshot, readEarlierGeneralHistory, confirmPrompt, reconcileObservedPrompt,
      releaseGeneralSlot, resumeReleasedGeneralSlot,
      cancelUnsentPrompt, close, [Symbol.dispose]: close };
  } catch (error) {
    database.close();
    throw error;
  }
}
