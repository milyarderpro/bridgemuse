import type { DatabaseSync } from 'node:sqlite';
import type { Principal } from './conversation-routes.ts';
import type { taskRecords } from './tasks.ts';
import { conflict, integer, isIdentifier, requireId, requireInteger, text, transaction, type Row } from './sqlite.ts';

interface Message {
  taskId: string;
  museMessageId: string;
  role: 'requester' | 'muse' | 'conversation';
  position: number;
  version: number;
  content: string;
}

interface Question {
  taskId: string;
  museMessageId: string;
  version: number;
  options: readonly string[];
}

function readMessage(row: Row): Message {
  if (row.role !== 'requester' && row.role !== 'muse') conflict();
  return {
    taskId: text(row, 'task_id'), museMessageId: text(row, 'muse_message_id'),
    role: row.conversation_only === 1 ? 'conversation' : row.role,
    position: integer(row, 'position'), version: integer(row, 'version'), content: text(row, 'content'),
  };
}

function readQuestion(row: Row): Question {
  const options: unknown = JSON.parse(text(row, 'options'));
  if (!Array.isArray(options) || !options.every(isIdentifier)) conflict();
  return { taskId: text(row, 'task_id'), museMessageId: text(row, 'muse_message_id'), version: integer(row, 'version'), options };
}

/** Store operations authorize the task before reading its current question. */
export function selectCurrentQuestion(database: DatabaseSync, taskId: string): Row | undefined {
  return database.prepare(`SELECT * FROM questions WHERE task_id = ? AND consumed = 0
    AND version = (SELECT max(version) FROM message_versions
      WHERE task_id = questions.task_id AND muse_message_id = questions.muse_message_id)`).get(taskId);
}

export function messageRecords(database: DatabaseSync, tasks: ReturnType<typeof taskRecords>) {
  const selectMessages = `SELECT messages.*, version, content FROM messages JOIN message_versions USING (task_id, muse_message_id)`;

  function saveMessage(principal: Principal, input: Message): Message {
    return transaction(database, () => writeMessage(principal, input));
  }

  function writeMessage(principal: Principal, input: Message): Message {
    const { taskId, museMessageId, role, position, version, content } = input;
    requireId(museMessageId);
    requireInteger(position, 0);
    requireInteger(version, 1);
    if ((role !== 'requester' && role !== 'muse' && role !== 'conversation') || typeof content !== 'string') conflict();
    const task = tasks.getTask(principal, taskId);
    const conversationOnly = role === 'conversation';
    if (conversationOnly && (task.destination.kind !== 'telegram' || task.destination.location.kind !== 'main')) conflict();
    // The task is a storage/delivery anchor for conversation-only text, never its origin.
    database.prepare(`INSERT INTO messages (task_id, conversation_id, muse_message_id, role, position, conversation_only)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
      .run(taskId, task.conversationId, museMessageId, conversationOnly ? 'muse' : role, position, Number(conversationOnly));
    database.prepare(`INSERT INTO message_versions VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(taskId, museMessageId, version, content);
    const row = database.prepare(`${selectMessages} WHERE task_id = ? AND muse_message_id = ? AND version = ?`)
      .get(taskId, museMessageId, version);
    if (!row) conflict();
    const message = readMessage(row);
    if (message.role !== role || message.position !== position || message.content !== content) conflict();
    return message;
  }

  function listMessages(principal: Principal, taskId: string): Message[] {
    tasks.getTask(principal, taskId);
    return database.prepare(`${selectMessages} WHERE task_id = ? ORDER BY position, version`).all(taskId).map(readMessage);
  }

  function listMessageIds(principal: Principal, taskId: string): string[] {
    tasks.getTask(principal, taskId);
    return database.prepare('SELECT muse_message_id FROM messages WHERE task_id = ?').all(taskId)
      .map(row => text(row, 'muse_message_id'));
  }

  function getActiveQuestion(principal: Principal, taskId: string): Question | undefined {
    tasks.getTask(principal, taskId);
    const row = selectCurrentQuestion(database, taskId);
    return row ? readQuestion(row) : undefined;
  }

  function activateQuestion(principal: Principal, input: Question): Question {
    const { taskId, museMessageId, version, options } = input;
    requireId(museMessageId);
    requireInteger(version, 1);
    if (!Array.isArray(options) || !Array.from(options).every(isIdentifier) || new Set(options).size !== options.length) conflict();
    const encodedOptions = JSON.stringify(options);
    return transaction(database, () => {
      const task = tasks.getTask(principal, taskId);
      // A replay acknowledges the original observation, even after the answer was consumed.
      const existing = database.prepare('SELECT * FROM questions WHERE task_id = ? AND muse_message_id = ? AND version = ?')
        .get(taskId, museMessageId, version);
      if (existing) {
        if (existing.options !== encodedOptions) conflict();
        if (existing.consumed === 0 && !selectCurrentQuestion(database, taskId)) conflict();
        return readQuestion(existing);
      }
      // A superseded question stays in storage so it can be upgraded after a restart.
      const pending = database.prepare('SELECT * FROM questions WHERE task_id = ? AND consumed = 0').get(taskId);
      const active = pending ? readQuestion(pending) : undefined;
      if (active) {
        if (active.museMessageId !== museMessageId || active.version >= version) conflict();
        const claimed = database.prepare("SELECT 1 FROM action_claims WHERE kind = 'choice' AND task_id = ? AND muse_message_id = ?")
          .get(taskId, museMessageId);
        if (task.status !== 'waiting-input' || claimed) conflict();
      } else if (task.status !== 'running') conflict();
      const message = database.prepare(`${selectMessages} WHERE task_id = ? AND muse_message_id = ? ORDER BY version DESC LIMIT 1`)
        .get(taskId, museMessageId);
      if (message?.role !== 'muse' || message.conversation_only !== 0 || message.version !== version) conflict();
      if (active) {
        database.prepare('UPDATE questions SET version = ?, options = ? WHERE task_id = ? AND muse_message_id = ?')
          .run(version, encodedOptions, taskId, museMessageId);
      } else {
        const inserted = database.prepare(`INSERT INTO questions (task_id, muse_message_id, version, options)
          VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(taskId, museMessageId, version, encodedOptions);
        if (inserted.changes !== 1) conflict();
        database.prepare("UPDATE tasks SET status = 'waiting-input' WHERE task_id = ?").run(taskId);
      }
      return { taskId, museMessageId, version, options: [...options] };
    });
  }

  return { saveMessage, writeMessage, listMessages, listMessageIds, activateQuestion, getActiveQuestion };
}
