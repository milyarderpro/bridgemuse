import type { DatabaseSync } from 'node:sqlite';
import type { Principal } from './conversation-routes.ts';
import type { taskRecords } from './tasks.ts';
import { conflict, denied, integer, nullableText, requireId, requireInteger, text, transaction, type Row } from './sqlite.ts';

interface FileInput {
  fileId: string;
  taskId: string;
  museMessageId?: string;
  direction: 'input' | 'output';
  position: number;
  displayName: string;
}

type FileState = { state: 'pending' | 'partial' | 'failed' }
  | { state: 'stored'; storageKey: string; mediaType: string; sizeBytes: number };

function readFile(row: Row): FileInput & FileState {
  const { state, direction } = row;
  if (direction !== 'input' && direction !== 'output') conflict();
  const base: FileInput = {
    direction, fileId: text(row, 'file_id'), taskId: text(row, 'task_id'),
    position: integer(row, 'position'), displayName: text(row, 'display_name'),
  };
  const messageId = nullableText(row, 'muse_message_id');
  if (messageId !== null) base.museMessageId = messageId;
  if (state === 'pending' || state === 'partial' || state === 'failed') return { ...base, state };
  if (state !== 'stored') conflict();
  return { ...base, state, storageKey: text(row, 'storage_key'), mediaType: text(row, 'media_type'), sizeBytes: integer(row, 'size_bytes') };
}

export function fileRecords(database: DatabaseSync, tasks: ReturnType<typeof taskRecords>) {
  function getFile(principal: Principal, fileId: string): FileInput & FileState {
    requireId(fileId);
    const row = database.prepare('SELECT * FROM files WHERE file_id = ?').get(fileId);
    if (!row) denied();
    tasks.getTask(principal, text(row, 'task_id'));
    return readFile(row);
  }

  function listFiles(principal: Principal, taskId: string): (FileInput & FileState)[] {
    tasks.getTask(principal, taskId);
    return database.prepare('SELECT * FROM files WHERE task_id = ? ORDER BY direction, position').all(taskId).map(readFile);
  }

  function registerFile(principal: Principal, input: FileInput): FileInput & FileState {
    const { fileId, taskId, museMessageId, direction, position, displayName } = input;
    requireId(fileId);
    requireId(displayName);
    requireInteger(position, 0);
    if (museMessageId !== undefined) requireId(museMessageId);
    if (direction !== 'input' && direction !== 'output') conflict();
    return transaction(database, () => {
      const task = tasks.getTask(principal, taskId);
      if (direction === 'input' && position >= task.inputCount) conflict();
      if (museMessageId !== undefined && database.prepare(`SELECT 1 FROM messages
        WHERE task_id = ? AND muse_message_id = ? AND conversation_only = 1`).get(taskId, museMessageId)) conflict();
      database.prepare(`INSERT INTO files (file_id, task_id, muse_message_id, direction, position, display_name)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(fileId, taskId, museMessageId ?? null, direction, position, displayName);
      const file = getFile(principal, fileId);
      if (file.taskId !== taskId || file.museMessageId !== museMessageId || file.direction !== direction
        || file.position !== position || file.displayName !== displayName) conflict();
      return file;
    });
  }

  function recordFileState(principal: Principal, fileId: string, update: FileState): FileInput & FileState {
    return transaction(database, () => {
      const file = getFile(principal, fileId);
      if (file.state === 'stored') {
        if (update.state !== 'stored' || file.storageKey !== update.storageKey || file.mediaType !== update.mediaType
          || file.sizeBytes !== update.sizeBytes) conflict();
        return file;
      }
      if (update.state === 'stored') {
        requireId(update.storageKey);
        requireId(update.mediaType);
        requireInteger(update.sizeBytes, 0);
        if (update.storageKey.split('/').some((part) => !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(part))) conflict();
        if (database.prepare('SELECT 1 FROM files WHERE storage_key = ?').get(update.storageKey)) conflict();
        database.prepare("UPDATE files SET state = 'stored', storage_key = ?, media_type = ?, size_bytes = ? WHERE file_id = ?")
          .run(update.storageKey, update.mediaType, update.sizeBytes, fileId);
      } else {
        if (update.state !== 'pending' && update.state !== 'partial' && update.state !== 'failed') conflict();
        database.prepare('UPDATE files SET state = ? WHERE file_id = ?').run(update.state, fileId);
      }
      return getFile(principal, fileId);
    });
  }

  return { registerFile, getFile, listFiles, recordFileState };
}
