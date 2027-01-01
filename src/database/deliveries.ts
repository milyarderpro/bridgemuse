import type { DatabaseSync } from 'node:sqlite';
import type { Principal } from './conversation-routes.ts';
import type { fileRecords } from './files.ts';
import { selectCurrentQuestion } from './messages.ts';
import { GENERAL_DELIVERY_HELD, type Task, type taskRecords } from './tasks.ts';
import { conflict, denied, integer, requireId, requireInteger, text, transaction, type Row } from './sqlite.ts';

type Notification = { kind: 'notification'; event: 'ready' | 'failed' }
  | { kind: 'notification'; event: 'question'; museMessageId: string };

export type TelegramTextPart = { kind: 'send'; text: string; replyToMessageId?: number } | { kind: 'edit'; messageId: string; text: string }
  | { kind: 'delete'; messageId: string };

interface DeliveryInput {
  deliveryId: string;
  taskId: string;
  source: { kind: 'file'; fileId: string } | { kind: 'message' | 'conversation-message'; museMessageId: string } | Notification;
  version: number;
  part: number;
  telegramTextPart?: TelegramTextPart;
}

interface Delivery extends DeliveryInput {
  destination: Task['destination'];
  status: 'pending' | 'claimed' | 'uncertain' | 'confirmed' | 'failed';
}

function readSource(row: Row): DeliveryInput['source'] {
  const { notification_event: event } = row;
  if (event === 'failed' || event === 'ready') return { kind: 'notification', event };
  if (event === 'question') return { kind: 'notification', event, museMessageId: text(row, 'muse_message_id') };
  if (row.file_id !== null) return { kind: 'file', fileId: text(row, 'file_id') };
  return { kind: row.conversation_only === 1 ? 'conversation-message' : 'message', museMessageId: text(row, 'muse_message_id') };
}

function readDelivery(row: Row, task: Task): Delivery {
  const status = row.status ?? 'pending';
  if (status !== 'pending' && status !== 'claimed' && status !== 'uncertain' && status !== 'confirmed' && status !== 'failed') conflict();
  return {
    deliveryId: text(row, 'delivery_id'), taskId: task.taskId, destination: task.destination, status,
    version: integer(row, 'version'), part: integer(row, 'part'),
    source: readSource(row), ...(row.telegram_text_part === null ? {} : {
      telegramTextPart: parseTextPart(JSON.parse(text(row, 'telegram_text_part'))),
    }),
  };
}

function parseTextPart(input: unknown): TelegramTextPart {
  if (!input || typeof input !== 'object' || !('kind' in input)) conflict();
  if (input.kind === 'send' && 'text' in input && typeof input.text === 'string' && input.text.trim()) {
    if (!('replyToMessageId' in input)) return { kind: 'send', text: input.text };
    requireInteger(input.replyToMessageId, 1);
    return { kind: 'send', text: input.text, replyToMessageId: input.replyToMessageId };
  }
  if (!('messageId' in input) || typeof input.messageId !== 'string' || !/^[1-9]\d*$/u.test(input.messageId) ||
      !Number.isSafeInteger(Number(input.messageId))) conflict();
  if (input.kind === 'delete') return { kind: 'delete', messageId: input.messageId };
  if (input.kind === 'edit' && 'text' in input && typeof input.text === 'string' && input.text.trim()) {
    return { kind: 'edit', messageId: input.messageId, text: input.text };
  }
  return conflict();
}

function validateNotification(database: DatabaseSync, task: Task, input: DeliveryInput, source: Notification): void {
  if (task.destination.kind !== 'agent' || input.part !== 0) conflict();
  if (source.event === 'question') {
    const question = selectCurrentQuestion(database, task.taskId);
    if (question?.muse_message_id !== source.museMessageId || question.version !== input.version || task.status !== 'waiting-input') conflict();
    return;
  }
  if (input.version !== 1) conflict();
  if (source.event === 'ready' && task.status === 'completed') return;
  if (source.event === 'failed' && task.status === 'failed') return;
  conflict();
}

export function deliveryRecords(database: DatabaseSync, records: ReturnType<typeof taskRecords> & ReturnType<typeof fileRecords>) {
  const selectDeliveries = `SELECT deliveries.*, action_claims.status, messages.conversation_only FROM deliveries
    LEFT JOIN action_claims USING (delivery_id)
    LEFT JOIN messages ON messages.task_id = deliveries.task_id AND messages.muse_message_id = deliveries.muse_message_id`;

  function getDelivery(principal: Principal, deliveryId: string): Delivery {
    requireId(deliveryId);
    const row = database.prepare(`${selectDeliveries} WHERE deliveries.delivery_id = ?`).get(deliveryId);
    if (!row) denied();
    return readDelivery(row, records.getTask(principal, text(row, 'task_id')));
  }

  function listDeliveries(principal: Principal, taskId: string): Delivery[] {
    const task = records.getTask(principal, taskId);
    return database.prepare(`${selectDeliveries} WHERE deliveries.task_id = ? ORDER BY deliveries.rowid`).all(taskId)
      .map((row) => readDelivery(row, task));
  }

  /** Reconstruct Telegram text, allowing only an explicitly identified, unresolved final append. */
  function verifyConfirmedText(deliveries: Delivery[], replies: ReadonlyMap<string, { version: number; content: string }>,
    receipts: ReadonlyMap<string | undefined, string | null>, heldDeliveryId?: string) {
    if (!replies.size || !deliveries.length) conflict();
    const activeParts = new Map<string, Map<number, { id: string | undefined; text: string }>>();
    const sentIds = new Set<string>();
    const lastReplyId = [...replies.keys()].at(-1);
    let heldPart: { messageId: string; part: number } | undefined;
    for (const delivery of [...deliveries].sort((a, b) => a.version - b.version)) {
      const { source, telegramTextPart: operation, part } = delivery;
      if (source.kind !== 'message' && source.kind !== 'conversation-message') conflict();
      const reply = replies.get(source.museMessageId);
      if (!reply || delivery.version > reply.version) conflict();
      const receipt = receipts.get(delivery.deliveryId);
      const parts = activeParts.get(source.museMessageId) ?? new Map();
      activeParts.set(source.museMessageId, parts);
      const before = parts.get(part);
      if (delivery.deliveryId === heldDeliveryId) {
        if (delivery.status !== 'uncertain' || source.kind !== 'message' || operation?.kind !== 'send' ||
            delivery.version !== reply.version || before) conflict();
        heldPart = { messageId: source.museMessageId, part };
        parts.set(part, { id: undefined, text: operation.text });
        continue;
      }
      if (!operation || delivery.status !== 'confirmed') conflict();
      if (operation.kind === 'send') {
        if (before || !receipt || !/^[1-9]\d*$/u.test(receipt) || !Number.isSafeInteger(Number(receipt)) || sentIds.has(receipt)) conflict();
        sentIds.add(receipt);
        parts.set(part, { id: receipt, text: operation.text });
      } else {
        if (before?.id !== operation.messageId) conflict();
        if (operation.kind === 'edit' && receipt === before.id) parts.set(part, { id: before.id, text: operation.text });
        else if (operation.kind === 'delete' && receipt === 'deleted') parts.delete(part);
        else conflict();
      }
    }
    let previousTelegramId = 0;
    for (const [id, reply] of replies) {
      const parts = [...(activeParts.get(id) ?? [])].sort(([a], [b]) => a - b);
      if (!parts.length || parts.some(([part], index) => part !== index) ||
          parts.map(([, part]) => part.text).join('') !== reply.content) conflict();
      for (const [index, part] of parts) {
        if (part.id === undefined && heldPart?.messageId === id && heldPart.part === index &&
            id === lastReplyId && index === parts.length - 1) continue;
        if (!part.id || Number(part.id) <= previousTelegramId) conflict();
        previousTelegramId = Number(part.id);
      }
    }
    if (heldDeliveryId && !heldPart) conflict();
  }

  function prepareDelivery(principal: Principal, input: DeliveryInput): Delivery {
    const { deliveryId, taskId, source, version, part, telegramTextPart } = input;
    requireId(deliveryId);
    requireInteger(version, 1);
    requireInteger(part, 0);
    return transaction(database, () => {
      const task = records.getTask(principal, taskId);
      if (task.problemCode === GENERAL_DELIVERY_HELD) conflict();
      if (telegramTextPart && (task.destination.kind !== 'telegram' || task.destination.location.kind !== 'main' ||
          (source.kind !== 'message' && source.kind !== 'conversation-message'))) conflict();
      const encodedPart = telegramTextPart ? JSON.stringify(parseTextPart(telegramTextPart)) : null;
      let fileId: string | null = null;
      let messageId: string | null = null;
      let event: Notification['event'] | null = null;
      if (source.kind === 'file') {
        const file = records.getFile(principal, source.fileId);
        if (file.taskId !== taskId || file.direction !== 'output' || file.state !== 'stored' || version !== 1) conflict();
        fileId = file.fileId;
      } else if (source.kind === 'message' || source.kind === 'conversation-message') {
        requireId(source.museMessageId);
        const message = database.prepare(`SELECT role, conversation_only FROM messages JOIN message_versions USING (task_id, muse_message_id)
          WHERE task_id = ? AND muse_message_id = ? AND version = ?`).get(taskId, source.museMessageId, version);
        if (message?.role !== 'muse' || message.conversation_only !== Number(source.kind === 'conversation-message') ||
            (source.kind === 'conversation-message' && !telegramTextPart)) conflict();
        messageId = source.museMessageId;
      } else if (source.kind === 'notification') {
        if (source.event === 'question') {
          requireId(source.museMessageId);
          messageId = source.museMessageId;
        } else if (source.event !== 'ready' && source.event !== 'failed') conflict();
        event = source.event;
      } else conflict();
      const row = database.prepare(`SELECT delivery_id, telegram_text_part FROM deliveries
        WHERE task_id = ? AND file_id IS ? AND muse_message_id IS ? AND notification_event IS ? AND version = ? AND part = ?`)
        .get(taskId, fileId, messageId, event, version, part);
      const byId = database.prepare('SELECT 1 FROM deliveries WHERE delivery_id = ?').get(deliveryId);
      if (byId && row?.delivery_id !== deliveryId) conflict();
      if (row) {
        if (row.telegram_text_part !== encodedPart) conflict();
        return getDelivery(principal, text(row, 'delivery_id'));
      }
      // Only new notifications require an active event. Execution checks freshness separately.
      if (source.kind === 'notification') validateNotification(database, task, input, source);
      database.prepare(`INSERT INTO deliveries
        (delivery_id, task_id, file_id, muse_message_id, notification_event, version, part, telegram_text_part)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(deliveryId, taskId, fileId, messageId, event, version, part, encodedPart);
      return getDelivery(principal, deliveryId);
    });
  }

  return { prepareDelivery, getDelivery, listDeliveries, verifyConfirmedText };
}
