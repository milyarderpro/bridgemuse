import { randomUUID } from 'node:crypto';
import type { TelegramTextPart } from '../../database/deliveries.ts';
import type { Task } from '../../database/tasks.ts';
import { TelegramDeliveryFailure, TelegramRateLimited, type TextPartChange } from '../../telegram/delivery.ts';
import type { PromptContext } from './prompt.ts';

export type DeliverText = (destination: Task['destination'], text: string, change?: TextPartChange, replyToMessageId?: number) => Promise<string>;
type SavedMessage = ReturnType<PromptContext['store']['saveMessage']>;
type Delivery = ReturnType<PromptContext['store']['getDelivery']>;

const TEXT_PART_LIMIT = 4096;
const DELETED = 'deleted';
const MAX_DELIVERY_ATTEMPTS = 2;
const CONNECTION_RETRY_DELAY_MS = 250;
export class DeliveryCoolingDown extends Error {
  constructor() { super('Delivery retry pending'); }
}

export function splitText(text: string): string[] {
  const characters: { start: number; end: number; blank: boolean }[] = [];
  let offset = 0;
  for (const character of text) {
    characters.push({ start: offset, end: offset + character.length, blank: !character.trim() });
    offset += character.length;
  }

  // Work backwards so each cut leaves a suffix that can also be partitioned.
  const feasible = [text.length];
  const cuts = new Map<number, number>();
  let furthest = 0;
  let firstNonblankEnd = Infinity;
  for (const { start, end, blank } of characters.reverse()) {
    if (!blank) firstNonblankEnd = end;
    while (feasible[furthest] > start + TEXT_PART_LIMIT) furthest++;
    const cut = feasible[furthest];
    if (cut === undefined || cut < firstNonblankEnd) continue;
    cuts.set(start, cut);
    feasible.push(start);
  }
  const parts: string[] = [];
  for (let start = 0; start < text.length;) {
    const cut = cuts.get(start);
    if (cut === undefined) return [];
    parts.push(text.slice(start, cut));
    start = cut;
  }
  return parts;
}

function positiveMessageId(value: string | null): string | undefined {
  if (!value || !/^[1-9]\d*$/u.test(value) || !Number.isSafeInteger(Number(value))) return;
  return value;
}

function assertAppendOrder(context: PromptContext, message: SavedMessage, ownMessageId: string) {
  const { store, principal, task } = context;
  for (const current of store.listTasks(principal, task.conversationId)) {
    const actions = store.listTaskActions(principal, current.taskId);
    const deliveries = store.listDeliveries(principal, current.taskId);
    if (actions.some(action => action.kind === 'delivery' && action.status === 'confirmed' &&
      Number(action.evidence) > Number(ownMessageId) && deliveries.some(row => row.deliveryId === action.deliveryId &&
        (row.source.kind === 'message' || row.source.kind === 'conversation-message') &&
        (row.taskId !== message.taskId || row.source.museMessageId !== message.museMessageId)))) {
      throw new Error('Additional part cannot preserve Telegram order');
    }
  }
}

type Action = ReturnType<PromptContext['store']['getAction']>;

export function retryDeadline(action: Action): bigint | undefined {
  if (action.kind !== 'delivery' || action.status !== 'failed' || action.attempt >= MAX_DELIVERY_ATTEMPTS) return;
  const due = /^telegram-(?:rate-limited|transport-before-send)\.(\d+)$/u.exec(action.evidence ?? '');
  if (due) return BigInt(due[1]);
}

export async function waitForDeliveryRetry(due: bigint, signal: PromptContext['signal']) {
  const abort = signal instanceof AbortSignal ? signal : undefined;
  while (!signal.aborted) {
    const remaining = due - BigInt(Date.now());
    if (remaining <= 0n) return;
    // Node clamps oversized timeouts to 1ms.
    await new Promise<void>(resolve => {
      const timer = setTimeout(finish, Math.min(Number(remaining), 2_147_483_647));
      abort?.addEventListener('abort', finish, { once: true });
      function finish() {
        clearTimeout(timer);
        abort?.removeEventListener('abort', finish);
        resolve();
      }
    });
  }
}

/** The saved association authorizes only this version of A, even when B owns the browser observation. */
export async function recoverLateDelivery(context: PromptContext, send: DeliverText) {
  const { store, principal, signal } = context;
  const successorId = context.task.taskId;
  while (!signal.aborted) {
    const pending = store.readPendingLateGeneralReply(principal, successorId);
    if (!pending) return;
    const { task, message, replyToMessageId } = pending;
    const actions = store.listTaskActions(principal, task.taskId);
    let due: bigint | undefined;
    for (const action of actions) {
      if (action.status === 'confirmed') continue;
      const retry = retryDeadline(action);
      if (retry === undefined || !action.deliveryId) throw new Error('Late delivery held');
      const { source, version } = store.getDelivery(principal, action.deliveryId);
      if (source.kind !== 'message' || source.museMessageId !== message.museMessageId || version !== message.version) {
        throw new Error('Late delivery changed');
      }
      if (due === undefined || retry > due) due = retry;
    }
    if (due !== undefined && due > BigInt(Date.now())) {
      await waitForDeliveryRetry(due, signal);
      continue;
    }
    try {
      await deliverStoredReply({ ...context, task }, message, send, replyToMessageId);
    } catch (error) {
      if (error instanceof DeliveryCoolingDown) continue;
      throw error;
    }
    if (!signal.aborted) store.confirmLateGeneralReplyDelivery(principal, successorId);
    return;
  }
}

export async function deliverPart(context: PromptContext, delivery: Delivery, operation: TelegramTextPart, send: DeliverText) {
  const { store, principal, signal } = context;
  if (signal.aborted) return;
  let claim = store.claimAction(principal, { kind: 'delivery', deliveryId: delivery.deliveryId }, randomUUID());
  if (!claim.won) {
    const { action } = claim;
    if (action.status === 'confirmed') return;
    const due = retryDeadline(action);
    if (due === undefined || !action.evidence) throw new Error('Earlier delivery unresolved');
    if (due > BigInt(Date.now())) throw new DeliveryCoolingDown();
    claim = store.retryDelivery(principal, action.actionId, {
      expectedAttempt: action.attempt, holderId: randomUUID(), evidence: action.evidence,
    });
  }
  const { action, claimToken } = claim;
  const change = operation.kind === 'send' ? undefined : { kind: operation.kind, messageId: operation.messageId };
  const content = operation.kind === 'delete' ? '' : operation.text;
  let telegramId: string;
  if (context.observedAt !== undefined) context.timing?.('dispatch', context.observedAt);
  try {
    const receipt = positiveMessageId(operation.kind === 'send' && operation.replyToMessageId !== undefined ?
      await send(action.destination, content, undefined, operation.replyToMessageId) : await send(action.destination, content, change));
    if (!receipt || (change && receipt !== change.messageId)) throw new TelegramDeliveryFailure('receipt-invalid');
    telegramId = receipt;
  } catch (error) {
    const failure = error instanceof TelegramDeliveryFailure ? error : new TelegramDeliveryFailure('unexpected');
    const { code, apiCode } = failure;
    let retry: { reason: string; delayMs: bigint } | undefined;
    if (error instanceof TelegramRateLimited) {
      retry = { reason: 'rate-limited', delayMs: BigInt(error.retryAfterSeconds) * 1_000n };
    } else if (code === 'transport-before-send') {
      retry = { reason: code, delayMs: BigInt(CONNECTION_RETRY_DELAY_MS) };
    }
    if (retry) {
      const retryAt = BigInt(Date.now()) + retry.delayMs;
      store.recordOutcome(principal, action.actionId, claimToken, 'failed', `telegram-${retry.reason}.${retryAt}`);
      context.report?.(`messaging: Telegram delivery ${retry.reason}`);
      if (action.attempt < MAX_DELIVERY_ATTEMPTS) throw new DeliveryCoolingDown();
      throw new Error('Delivery rejected');
    }
    const diagnostic = apiCode === undefined ? code : `${code}.${apiCode}`;
    // Only an explicit rejection of a new message rules out delivery here. An edit can
    // be rejected even when the destination already contains the desired text.
    const rejected = code === 'destination-mismatch' || code === 'mapping-invalid' ||
      (operation.kind === 'send' && code === 'api-rejected' &&
        (apiCode === 400 || apiCode === 401 || apiCode === 403 || apiCode === 404 || apiCode === 429));
    store.recordOutcome(principal, action.actionId, claimToken, rejected ? 'failed' : 'uncertain', `telegram-${diagnostic}`);
    context.report?.(`messaging: Telegram delivery ${diagnostic}`);
    throw new Error(rejected ? 'Delivery rejected' : 'Delivery unconfirmed');
  }
  try {
    store.recordOutcome(principal, action.actionId, claimToken, 'confirmed', change?.kind === 'delete' ? DELETED : telegramId);
  } catch (error) {
    context.report?.('messaging: Telegram receipt persistence failed');
    throw error;
  }
  if (context.observedAt !== undefined) context.timing?.('ack', context.observedAt);
}

/** Rebuild the same per-part operations from immutable message versions and confirmed claims. */
function planStoredReply(context: PromptContext, message: SavedMessage, replyToMessageId?: number) {
  const { store, principal, task } = context;
  const sourceKind: 'conversation-message' | 'message' = message.role === 'conversation' ? 'conversation-message' : 'message';
  const versions = store.listMessages(principal, task.taskId).filter(row => row.museMessageId === message.museMessageId);
  const deliveries = store.listDeliveries(principal, task.taskId).filter(row =>
    row.source.kind === sourceKind && row.source.museMessageId === message.museMessageId);
  const firstSend = deliveries.find(row => !row.telegramTextPart || row.telegramTextPart.kind === 'send');
  const parent = firstSend ? (firstSend.telegramTextPart?.kind === 'send' ? firstSend.telegramTextPart.replyToMessageId : undefined) : replyToMessageId;
  const actions = new Map(store.listTaskActions(principal, task.taskId).map(action => [action.deliveryId, action]));
  const prior = new Map<number, { id: string; text: string }>();
  const current = new Map<number, Delivery>();
  for (const delivery of deliveries.sort((a, b) => a.version - b.version)) {
    if (delivery.status === 'claimed' || delivery.status === 'uncertain') throw new Error('Earlier delivery unresolved');
    if (delivery.version === message.version) current.set(delivery.part, delivery);
    if (delivery.version >= message.version) continue;
    const action = actions.get(delivery.deliveryId);
    if (!action || action.status === 'failed') continue;
    if (action.status !== 'confirmed') throw new Error('Earlier delivery unresolved');
    if (action.evidence === DELETED) {
      prior.delete(delivery.part);
      continue;
    }
    const id = positiveMessageId(action.evidence);
    const operation = delivery.telegramTextPart;
    const legacy = versions.find(row => row.version === delivery.version)?.content;
    const text = operation ? (operation.kind === 'delete' ? undefined : operation.text) :
      delivery.part === 0 && legacy && legacy.length <= TEXT_PART_LIMIT ? legacy : undefined;
    if (!id || text === undefined) throw new Error('Earlier message mapping unverified');
    prior.set(delivery.part, { id, text });
  }
  const parts = splitText(message.content);
  if (!parts.length || parts.some(part => !part.trim())) throw new Error('Text part cannot be delivered');
  const tail = prior.get(prior.size - 1);
  const currentTail = [...current.values()].filter(delivery => delivery.status === 'confirmed' &&
    delivery.telegramTextPart?.kind === 'send').sort((a, b) => b.part - a.part)[0];
  const confirmedTailId = currentTail && positiveMessageId(actions.get(currentTail.deliveryId)?.evidence ?? null);
  if (currentTail && !confirmedTailId) throw new Error('Current message mapping unverified');
  const appendAfter = tail?.id ?? confirmedTailId;
  if ([...prior.keys()].some(part => part >= prior.size)) throw new Error('Earlier message mapping has gaps');
  if (appendAfter && parts.slice(prior.size).some((_, index) => current.get(prior.size + index)?.status !== 'confirmed')) {
    assertAppendOrder(context, message, appendAfter);
  }
  // Remove from the end so a partial deletion still leaves a contiguous confirmed prefix.
  const removedParts = [...prior.keys()].filter(part => part >= parts.length).sort((a, b) => b - a);
  const changes: { part: number; operation: TelegramTextPart; existing: Delivery | undefined }[] = [];
  for (const part of [...parts.keys(), ...removedParts]) {
    const previous = prior.get(part);
    const text = parts[part];
    if (previous?.text === text) continue;
    const existing = current.get(part);
    const operation = planPart(text, previous?.id, parent);
    if (existing && !existing.telegramTextPart && (part !== 0 || parts.length !== 1 || operation.kind !== 'send')) {
      throw new Error('Legacy delivery mapping unverified');
    }
    if (existing?.telegramTextPart && JSON.stringify(existing.telegramTextPart) !== JSON.stringify(operation)) {
      throw new Error('Stored text operation changed');
    }
    if (existing?.status !== 'confirmed') changes.push({ part, operation, existing });
  }
  return { sourceKind, changes };
}

export function isStoredReplyDelivered(context: PromptContext, message: SavedMessage) {
  return planStoredReply(context, message).changes.length === 0;
}

export async function deliverStoredReply(context: PromptContext, message: SavedMessage, send: DeliverText, replyToMessageId?: number) {
  const { store, principal, task, signal } = context;
  const { sourceKind, changes } = planStoredReply(context, message, replyToMessageId);
  let delivered = false;
  for (const { part, operation, existing } of changes) {
    if (signal.aborted) return delivered;
    const delivery = existing ?? store.prepareDelivery(principal, { deliveryId: randomUUID(), taskId: task.taskId,
      source: { kind: sourceKind, museMessageId: message.museMessageId }, version: message.version, part,
      telegramTextPart: operation });
    if (delivery.status === 'confirmed') continue;
    await deliverPart(context, delivery, operation, send);
    delivered = true;
  }
  return delivered;
}

function planPart(text: string | undefined, messageId: string | undefined, replyToMessageId?: number): TelegramTextPart {
  if (text !== undefined && messageId === undefined) return replyToMessageId === undefined ? { kind: 'send', text } : { kind: 'send', text, replyToMessageId };
  if (messageId === undefined) throw new Error('Missing Telegram part mapping');
  return text === undefined ? { kind: 'delete', messageId } : { kind: 'edit', messageId, text };
}
