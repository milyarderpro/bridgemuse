import { DatabaseSync } from 'node:sqlite';
import type { AccountAccess } from '../config/account-access.ts';
import { actionClaims } from './action-claims.ts';
import { conversationRoutes, type Principal } from './conversation-routes.ts';
import { deliveryRecords } from './deliveries.ts';
import { fileRecords } from './files.ts';
import { messageRecords } from './messages.ts';
import { migrate } from './migrations.ts';
import { conflict, transaction } from './sqlite.ts';
import { taskRecords } from './tasks.ts';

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
    const deliveries = deliveryRecords(database, { ...taskStore, ...files });
    const records = { ...routes, ...tasks, ...messages, ...files, ...deliveries };
    const { writeOutcome, ...actions } = actionClaims(database, {
      getRoute: routes.getRoute,
      getTask: tasks.getTask,
      getDelivery: deliveries.getDelivery,
    });

    /** Commit the outgoing mapping and the winner's receipt as one authorized transition. */
    function confirmPrompt(principal: Principal, receipt: { actionId: string; claimToken: string; outgoingId: string },
      checkpoint: Parameters<typeof writeTaskCheckpoint>[2]) {
      transaction(database, () => {
        const action = actions.getAction(principal, receipt.actionId);
        if (action.kind !== 'prompt' || action.status !== 'claimed') conflict();
        const task = tasks.getTask(principal, action.taskId);
        writeMessage(principal, { taskId: task.taskId, museMessageId: receipt.outgoingId, role: 'requester',
          position: 0, version: 1, content: task.instruction });
        writeTaskCheckpoint(principal, task.taskId, checkpoint);
        writeOutcome(principal, action.actionId, receipt.claimToken, 'confirmed', receipt.outgoingId);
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

    return { ...records, ...actions, readTaskRecoverySnapshot, confirmPrompt, cancelUnsentPrompt, close, [Symbol.dispose]: close };
  } catch (error) {
    database.close();
    throw error;
  }
}
