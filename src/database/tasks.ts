import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { conversationRoutes, Principal, TelegramLocation, TelegramPrincipal } from './conversation-routes.ts';
import { conflict, denied, integer, nullableText, requireId, requireInteger, text, transaction, type Row } from './sqlite.ts';

interface AgentOrigin {
  sessionId: string;
  notificationTarget: string;
}

export interface TaskInput {
  taskId: string;
  conversationId: string;
  requestId: string;
  instruction: string;
  inputCount: number;
  mode: 'auto' | 'manual' | 'continue';
  /** Required only for Hermes. Both fields come from the trusted session context. */
  agentOrigin?: AgentOrigin;
}

type Destination = { kind: 'agent'; agentId: string } & AgentOrigin
  | { kind: 'telegram'; botId: string; chatId: string; location: TelegramLocation };

export type TaskStatus = 'queued' | 'running' | 'waiting-input' | 'completed' | 'failed' | 'cancelled';

export interface GeneralRejectionNotice {
  conversationId: string;
  updateId: number;
}

// Correlated with the task row; an ID prefix alone cannot grant General execution rights.
const GENERAL_TEXT_ORIGIN = `(EXISTS (SELECT 1 FROM telegram_updates WHERE task_id = tasks.task_id
  AND conversation_id = tasks.conversation_id) OR EXISTS (SELECT 1 FROM general_operator_probes WHERE task_id = tasks.task_id))`;

// A changed checkpoint, message set or delivery set invalidates the release proof.
const GENERAL_RELEASE_SNAPSHOT = `status = 'running' AND ${GENERAL_TEXT_ORIGIN}
  AND EXISTS (SELECT 1 FROM action_claims WHERE task_id = tasks.task_id AND kind = 'prompt' AND status = 'confirmed') AND EXISTS (
  SELECT 1 FROM general_slot_releases AS release WHERE release.task_id = tasks.task_id
    AND release.checkpoint_revision = tasks.checkpoint_revision
    AND release.message_versions = (SELECT count(*) FROM message_versions WHERE task_id = tasks.task_id)
    AND release.deliveries = (SELECT count(*) FROM deliveries WHERE task_id = tasks.task_id)
) AND NOT EXISTS (SELECT 1 FROM files WHERE task_id = tasks.task_id)
  AND NOT EXISTS (SELECT 1 FROM questions WHERE task_id = tasks.task_id AND consumed = 0)`;

export const GENERAL_SLOT_RELEASED = `${GENERAL_RELEASE_SNAPSHOT} AND problem_code IS NULL
  AND NOT EXISTS (SELECT 1 FROM action_claims WHERE task_id = tasks.task_id AND status <> 'confirmed')`;

export const REPLY_PROVENANCE_HELD = 'reply-provenance-held';
export const GENERAL_PROVENANCE_SLOT_RELEASED = `${GENERAL_RELEASE_SNAPSHOT} AND problem_code IS '${REPLY_PROVENANCE_HELD}'
  AND NOT EXISTS (SELECT 1 FROM action_claims WHERE task_id = tasks.task_id AND status <> 'confirmed')`;
export const GENERAL_CHAT_RELEASED = `(${GENERAL_SLOT_RELEASED}) OR (${GENERAL_PROVENANCE_SLOT_RELEASED})`;

export const GENERAL_DELIVERY_HELD = 'telegram-delivery-held';
export const GENERAL_HELD_DELIVERY_RELEASED = `${GENERAL_RELEASE_SNAPSHOT} AND problem_code IS '${GENERAL_DELIVERY_HELD}'
  AND NOT EXISTS (SELECT 1 FROM action_claims WHERE task_id = tasks.task_id AND status <> 'confirmed'
    AND NOT (kind = 'delivery' AND status = 'uncertain'))`;

export const GENERAL_PROMPT_SLOT_RELEASED = `(${GENERAL_CHAT_RELEASED}) OR (${GENERAL_HELD_DELIVERY_RELEASED})`;

const CANCELLED_WITHOUT_PROMPT_EFFECT = `status = 'cancelled' AND NOT EXISTS (
  SELECT 1 FROM action_claims WHERE task_id = tasks.task_id AND NOT (kind = 'prompt' AND status = 'failed'
    AND (evidence IS 'muse-logout-before-send' OR evidence IS 'held-transcript-changed-before-send'
      OR evidence IS 'muse-draft-mismatch' OR evidence IS 'muse-send-disabled' OR evidence IS 'muse-send-missing' OR evidence IS 'muse-control-lost-before-send'
      OR evidence IS 'muse-rejected-before-insert' OR evidence IS 'idle-rollover-before-insert')))
  AND NOT EXISTS (SELECT 1 FROM message_versions WHERE task_id = tasks.task_id)
  AND NOT EXISTS (SELECT 1 FROM deliveries WHERE task_id = tasks.task_id)
  AND NOT EXISTS (SELECT 1 FROM files WHERE task_id = tasks.task_id)
  AND NOT EXISTS (SELECT 1 FROM questions WHERE task_id = tasks.task_id)`;

export interface Task extends Omit<TaskInput, 'agentOrigin'> {
  destination: Destination;
  queuePosition: number;
  status: TaskStatus;
  checkpoint: string | null;
  checkpointRevision: number;
  problemCode: string | null;
}

function readDestination(row: Row): Destination {
  if (row.owner_kind === 'agent') {
    return {
      kind: 'agent', agentId: text(row, 'owner_id'), sessionId: text(row, 'session_id'),
      notificationTarget: text(row, 'notification_target'),
    };
  }
  const location: TelegramLocation = row.location === 'main'
    ? { kind: 'main' } : { kind: 'topic', telegramTopicId: text(row, 'topic_id') };
  return { kind: 'telegram', botId: text(row, 'bot_id'), chatId: text(row, 'chat_id'), location };
}

function readTask(row: Row): Task {
  const { mode, status } = row;
  if (mode !== 'manual' && mode !== 'auto' && mode !== 'continue') conflict();
  if (status !== 'queued' && status !== 'running' && status !== 'waiting-input'
    && status !== 'completed' && status !== 'failed' && status !== 'cancelled') conflict();
  return {
    taskId: text(row, 'task_id'), conversationId: text(row, 'conversation_id'), requestId: text(row, 'request_id'),
    queuePosition: integer(row, 'queue_position'), instruction: text(row, 'instruction'), inputCount: integer(row, 'input_count'),
    mode, status, destination: readDestination(row), checkpoint: nullableText(row, 'checkpoint'), problemCode: nullableText(row, 'problem_code'),
    checkpointRevision: integer(row, 'checkpoint_revision'),
  };
}

function validateTask(principal: Principal, input: TaskInput): void {
  requireId(input.taskId);
  requireId(input.requestId);
  requireInteger(input.inputCount, 0);
  if (typeof input.instruction !== 'string' || (!input.instruction.trim() && !input.inputCount)) conflict();
  if (input.mode !== 'manual' && input.mode !== 'auto' && input.mode !== 'continue') conflict();
  if (principal.kind === 'agent') {
    requireId(input.agentOrigin?.sessionId);
    requireId(input.agentOrigin?.notificationTarget);
  } else if (input.agentOrigin !== undefined) denied();
}

function verifyReplay(task: Task, input: TaskInput): void {
  if (task.requestId !== input.requestId || task.conversationId !== input.conversationId
    || task.instruction !== input.instruction || task.inputCount !== input.inputCount || task.mode !== input.mode) conflict();
  const destination = task.destination;
  const origin = input.agentOrigin;
  if (destination.kind === 'agent' && (!origin || destination.sessionId !== origin.sessionId
    || destination.notificationTarget !== origin.notificationTarget)) conflict();
}

export function taskRecords(database: DatabaseSync, routes: ReturnType<typeof conversationRoutes>) {
  const selectTask = `SELECT tasks.*, owner_kind, owner_id, bot_id, chat_id, location, topic_id
    FROM tasks JOIN conversations USING (conversation_id)`;

  function getTask(principal: Principal, taskId: string): Task {
    requireId(taskId);
    const row = database.prepare(`${selectTask} WHERE task_id = ?`).get(taskId);
    if (!row) denied();
    routes.getRoute(principal, text(row, 'conversation_id'));
    return readTask(row);
  }

  function listQueue(principal: Principal, conversationId: string): Task[] {
    routes.getRoute(principal, conversationId);
    return database.prepare(`${selectTask} WHERE conversation_id = ? AND status = 'queued' ORDER BY queue_position`)
      .all(conversationId).map(readTask);
  }

  function listTasks(principal: Principal, conversationId: string): Task[] {
    routes.getRoute(principal, conversationId);
    return database.prepare(`${selectTask} WHERE conversation_id = ? ORDER BY queue_position`).all(conversationId).map(readTask);
  }

  function listActiveGeneralTasks(principal: TelegramPrincipal, conversationId: string): Task[] {
    if (principal.kind !== 'telegram' || routes.getRoute(principal, conversationId).navigation.kind !== 'main') denied();
    return database.prepare(`${selectTask} WHERE conversation_id = ? AND status IN ('queued', 'running', 'waiting-input')
      AND NOT (${GENERAL_PROMPT_SLOT_RELEASED})
      AND ${GENERAL_TEXT_ORIGIN} ORDER BY queue_position`).all(conversationId).map(readTask);
  }

  /** A rejected handoff with no effects never supersedes the last actual turn. */
  function latestGeneralTurn(principal: Principal, conversationId: string): Task | undefined {
    if (routes.getRoute(principal, conversationId).navigation.kind !== 'main') denied();
    const row = database.prepare(`${selectTask} WHERE conversation_id = ? AND NOT (${CANCELLED_WITHOUT_PROMPT_EFFECT})
      ORDER BY queue_position DESC LIMIT 1`).get(conversationId);
    return row && readTask(row);
  }

  /** Ignore a stored pre-submit baseline only when the failed prompt proves it never became a turn. */
  function isCancelledUnsentPrompt(principal: Principal, taskId: string) {
    const task = getTask(principal, taskId);
    return task.status === 'cancelled' && !!database.prepare(`SELECT 1 FROM tasks WHERE task_id = ?
      AND (${CANCELLED_WITHOUT_PROMPT_EFFECT}) AND EXISTS (SELECT 1 FROM action_claims WHERE task_id = tasks.task_id)`).get(taskId);
  }

  function isGeneralTextTask(principal: Principal, taskId: string): boolean {
    const task = getTask(principal, taskId);
    return task.destination.kind === 'telegram' && task.destination.location.kind === 'main' &&
      task.inputCount === 0 && task.mode === 'manual' &&
      !!database.prepare(`SELECT 1 FROM tasks WHERE task_id = ? AND ${GENERAL_TEXT_ORIGIN}`).get(taskId);
  }

  function isGeneralSlotReleased(principal: Principal, taskId: string): boolean {
    const task = getTask(principal, taskId);
    return task.destination.kind === 'telegram' && task.destination.location.kind === 'main' &&
      !!database.prepare(`SELECT 1 FROM tasks WHERE task_id = ? AND (${GENERAL_SLOT_RELEASED})`).get(taskId);
  }

  function isHeldDeliverySlotReleased(principal: Principal, taskId: string): boolean {
    return isGeneralTextTask(principal, taskId) &&
      !!database.prepare(`SELECT 1 FROM tasks WHERE task_id = ? AND (${GENERAL_HELD_DELIVERY_RELEASED})`).get(taskId);
  }

  function isProvenanceSlotReleased(principal: Principal, taskId: string): boolean {
    return isGeneralTextTask(principal, taskId) &&
      !!database.prepare(`SELECT 1 FROM tasks WHERE task_id = ? AND (${GENERAL_PROVENANCE_SLOT_RELEASED})`).get(taskId);
  }

  function enqueueTask(principal: Principal, input: TaskInput): Task {
    routes.getRoute(principal, input.conversationId);
    validateTask(principal, input);
    if (input.taskId.startsWith('operator-probe:') || input.requestId.startsWith('operator-probe:')) conflict();
    return transaction(database, () => insertTask(principal, input));
  }

  function occupiedGeneralSlot(conversationId: string, allowHeldDelivery: 'none' | 'external' | 'all') {
    return database.prepare(`SELECT problem_code, EXISTS (SELECT 1 FROM action_claims WHERE task_id = tasks.task_id
      AND status = 'uncertain') AS uncertain FROM tasks WHERE conversation_id = ?
      AND status NOT IN ('completed', 'failed', 'cancelled') AND NOT (${GENERAL_CHAT_RELEASED})
      AND NOT ((${GENERAL_HELD_DELIVERY_RELEASED}) AND (? = 'all' OR (? = 'external' AND EXISTS (
        SELECT 1 FROM general_external_successors WHERE task_id = tasks.task_id)))) LIMIT 1`)
      .get(conversationId, allowHeldDelivery, allowHeldDelivery);
  }

  /** Trusted local nonproduction caller only. Never creates an update or a destination. */
  function admitGeneralOperatorProbe(principal: TelegramPrincipal, input: { conversationId: string; text: string }):
    { decision: 'busy' | 'held' } | { decision: 'accepted'; task: Task } {
    return transaction(database, () => {
      const { conversationId } = input;
      if (principal.kind !== 'telegram' || routes.getRoute(principal, conversationId).navigation.kind !== 'main' ||
          !database.prepare(`SELECT 1 FROM telegram_updates WHERE conversation_id = ? AND bot_id = ? AND task_id IS NOT NULL`)
            .get(conversationId, principal.botId)) denied();
      const id = `operator-probe:${randomUUID()}`;
      const request: TaskInput = { taskId: id, requestId: id, instruction: input.text, conversationId, inputCount: 0, mode: 'manual' };
      validateTask(principal, request);
      const active = occupiedGeneralSlot(conversationId, 'external');
      if (active) return { decision: active.problem_code || active.uncertain ? 'held' : 'busy' };
      const task = insertTask(principal, request);
      database.prepare('INSERT INTO general_operator_probes (task_id) VALUES (?)').run(task.taskId);
      return { decision: 'accepted', task };
    });
  }

  function insertTask(principal: Principal, input: TaskInput): Task {
    const requesterId = principal.kind === 'agent' ? principal.agentId : JSON.stringify([principal.botId, principal.chatId]);
    const inserted = database.prepare(`INSERT INTO tasks (task_id, conversation_id, requester_kind, requester_id,
      request_id, instruction, input_count, mode, session_id, notification_target)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(input.taskId, input.conversationId,
      principal.kind, requesterId, input.requestId, input.instruction, input.inputCount, input.mode,
      input.agentOrigin?.sessionId ?? null, input.agentOrigin?.notificationTarget ?? null);
    let taskId = input.taskId;
    if (inserted.changes === 0) {
      const existing = database.prepare(`SELECT task_id FROM tasks
        WHERE requester_kind = ? AND requester_id = ? AND request_id = ?`).get(principal.kind, requesterId, input.requestId);
      if (!existing) conflict();
      taskId = text(existing, 'task_id');
      if (taskId !== input.taskId && database.prepare('SELECT 1 FROM tasks WHERE task_id = ?').get(input.taskId)) conflict();
    }
    const task = getTask(principal, taskId);
    verifyReplay(task, input);
    return task;
  }

  /** A null task is a durable rejection, never a queue entry. Only the inserter can start work. */
  function admitGeneral(principal: TelegramPrincipal, input: {
    conversationId: string; updateId: number; messageId: number; text: string;
  }, holdForLogin = false): { decision: 'busy' | 'held' | 'duplicate'; notice?: GeneralRejectionNotice } | { decision: 'accepted'; task: Task } {
    const { conversationId, updateId, messageId } = input;
    requireInteger(updateId, 1);
    requireInteger(messageId, 1);
    if (principal.kind !== 'telegram' || routes.getRoute(principal, conversationId).navigation.kind !== 'main') denied();
    return transaction(database, () => {
      const previous = database.prepare(`SELECT CASE WHEN task_id IS NULL AND conversation_id = ? AND bot_id = ?
          THEN update_id END AS notice_update_id FROM telegram_updates WHERE (bot_id = ? AND update_id = ?)
        OR (conversation_id = ? AND message_id = ?)
        UNION ALL SELECT NULL FROM telegram_edits WHERE bot_id = ? AND update_id = ?
        UNION ALL SELECT NULL FROM general_external_successors JOIN tasks USING (task_id)
        WHERE conversation_id = ? AND (source_update_id = ? OR source_message_id = ?)`)
        .all(conversationId, principal.botId, principal.botId, updateId, conversationId, messageId,
          principal.botId, updateId, conversationId, updateId, messageId);
      if (previous.length) {
        const rejected = previous.filter(row => row.notice_update_id !== null);
        if (rejected.length > 1) conflict();
        const [row] = rejected;
        return row ? { decision: 'duplicate', notice: { conversationId, updateId: integer(row, 'notice_update_id') } } : { decision: 'duplicate' };
      }
      const active = occupiedGeneralSlot(conversationId, 'all');
      const taskId = `telegram:${principal.botId}:${updateId}`;
      const request: TaskInput = { taskId, conversationId, requestId: `message:${messageId}`,
        instruction: input.text, inputCount: 0, mode: 'manual' };
      validateTask(principal, request);
      const task = active || holdForLogin ? undefined : insertTask(principal, request);
      if (task && task.taskId !== taskId) conflict();
      database.prepare(`INSERT INTO telegram_updates (bot_id, update_id, conversation_id, message_id, task_id, notice_state)
        VALUES (?, ?, ?, ?, ?, ?)`).run(principal.botId, updateId, conversationId, messageId, task?.taskId ?? null, task ? null : 'pending');
      if (!task) return { decision: holdForLogin || active?.problem_code || active?.uncertain ? 'held' : 'busy',
        notice: { conversationId, updateId } };
      return { decision: 'accepted', task };
    });
  }

  /** Claim the correction hint, without persisting chat text or admitting a prompt. */
  function claimTelegramEdit(principal: TelegramPrincipal, conversationId: string, updateId: number): boolean {
    requireInteger(updateId, 1);
    if (principal.kind !== 'telegram' || routes.getRoute(principal, conversationId).navigation.kind !== 'main') denied();
    return database.prepare(`INSERT INTO telegram_edits (bot_id, update_id)
      SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM telegram_updates WHERE bot_id = ? AND update_id = ?)
      ON CONFLICT DO NOTHING`).run(principal.botId, updateId, principal.botId, updateId).changes === 1;
  }

  /** Record a terminal outcome only after it is supported by the Muse observation. */
  function finishTask(principal: Principal, taskId: string, outcome: 'completed' | 'failed' | 'cancelled'): Task {
    return transaction(database, () => writeTaskOutcome(principal, taskId, outcome));
  }

  function writeTaskOutcome(principal: Principal, taskId: string, outcome: 'completed' | 'failed' | 'cancelled'): Task {
    if (outcome !== 'completed' && outcome !== 'failed' && outcome !== 'cancelled') conflict();
    const task = getTask(principal, taskId);
    if (task.status === outcome) return task;
    if (task.status !== 'running' && task.status !== 'queued' && task.status !== 'waiting-input') conflict();
    if (outcome === 'completed') {
      if (task.status !== 'running') conflict();
      const result = database.prepare(`SELECT 1 FROM messages WHERE task_id = ? AND role = 'muse' AND conversation_only = 0
        UNION ALL SELECT 1 FROM files WHERE task_id = ? AND direction = 'output' AND state = 'stored' LIMIT 1`).get(taskId, taskId);
      const incomplete = database.prepare("SELECT 1 FROM files WHERE task_id = ? AND direction = 'output' AND state <> 'stored'").get(taskId);
      if (!result || incomplete) conflict();
    }
    const unresolved = database.prepare(`SELECT 1 FROM action_claims
      WHERE task_id = ? AND kind <> 'delivery' AND status IN ('claimed', 'uncertain')`).get(taskId);
    if (unresolved) conflict();
    if (task.status === 'waiting-input') database.prepare('UPDATE questions SET consumed = 1 WHERE task_id = ? AND consumed = 0').run(taskId);
    database.prepare('UPDATE tasks SET status = ? WHERE task_id = ?').run(outcome, taskId);
    return getTask(principal, taskId);
  }

  /** Save recovery state only if it has not changed since the caller last read it. */
  function recordTaskCheckpoint(principal: Principal, taskId: string,
    update: Pick<Task, 'checkpoint' | 'problemCode'> & { expectedRevision: number }): Task {
    return transaction(database, () => writeTaskCheckpoint(principal, taskId, update));
  }

  function writeTaskCheckpoint(principal: Principal, taskId: string,
    update: Pick<Task, 'checkpoint' | 'problemCode'> & { expectedRevision: number }): Task {
    requireInteger(update.expectedRevision, 0);
    if (update.checkpoint !== null) requireId(update.checkpoint);
    if (update.problemCode !== null) requireId(update.problemCode);
    const task = getTask(principal, taskId);
    if (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') conflict();
    const updated = database.prepare(`UPDATE tasks SET checkpoint = ?, problem_code = ?, checkpoint_revision = checkpoint_revision + 1
      WHERE task_id = ? AND checkpoint_revision = ?`).run(update.checkpoint, update.problemCode, taskId, update.expectedRevision);
    if (updated.changes !== 1) conflict();
    return getTask(principal, taskId);
  }

  return { admitGeneral, claimTelegramEdit, admitGeneralOperatorProbe, enqueueTask, getTask, listTasks, listQueue, listActiveGeneralTasks, isCancelledUnsentPrompt,
    isGeneralTextTask, isGeneralSlotReleased, isHeldDeliverySlotReleased, isProvenanceSlotReleased, latestGeneralTurn, finishTask, recordTaskCheckpoint,
    writeTaskCheckpoint, writeTaskOutcome };
}
