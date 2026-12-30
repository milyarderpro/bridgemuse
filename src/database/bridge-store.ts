import { DatabaseSync } from 'node:sqlite';
import type { AccountAccess } from '../config/account-access.ts';
import { actionClaims } from './action-claims.ts';
import { conversationRoutes, type Principal } from './conversation-routes.ts';
import { deliveryRecords } from './deliveries.ts';
import { fileRecords } from './files.ts';
import { messageRecords } from './messages.ts';
import { migrate } from './migrations.ts';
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
    const tasks = taskRecords(database, routes);
    const messages = messageRecords(database, tasks);
    const files = fileRecords(database, tasks);
    const deliveries = deliveryRecords(database, { ...tasks, ...files });
    const records = { ...routes, ...tasks, ...messages, ...files, ...deliveries };
    const actions = actionClaims(database, {
      getRoute: routes.getRoute,
      getTask: tasks.getTask,
      getDelivery: deliveries.getDelivery,
    });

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

    return { ...records, ...actions, readTaskRecoverySnapshot, close, [Symbol.dispose]: close };
  } catch (error) {
    database.close();
    throw error;
  }
}