import type { MessageIdentity } from '../../muse/main-chat.ts';
import type { ManagedChat } from '../../muse/managed-chat.ts';
import { REPLY_PROVENANCE_HELD, type PromptContext } from './prompt.ts';
import { mirrorReplies } from './replies.ts';
import { deliverPart, retryDeadline, type DeliverText } from './text-delivery.ts';

function isMessageIdentity(value: unknown): value is MessageIdentity {
  return !!value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' && !!value.id.trim() &&
    'turn' in value && typeof value.turn === 'string' && !!value.turn.trim() &&
    'role' in value && (value.role === 'user' || value.role === 'assistant');
}

function waitForRetry(waitMs: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise(resolve => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(finish, waitMs);
    signal?.addEventListener('abort', finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    }
  });
}

/** A Telegram retry needs the original authorized route and persisted operation, not a browser. */
export async function recoverStoredDelivery(context: PromptContext, send: DeliverText): Promise<boolean> {
  const { store, principal, signal } = context;
  const { taskId } = context.task;

  function findRetry() {
    const { task, route, actions } = store.readTaskRecoverySnapshot(principal, taskId);
    if (task.status !== 'running' || route.navigation.kind !== 'main' ||
        !actions.some(action => action.kind === 'prompt' && action.status === 'confirmed') ||
        actions.some(action => action.status === 'claimed' || action.status === 'uncertain')) return;

    const latest = new Map(store.listMessages(principal, taskId).map(message => [message.museMessageId, message.version]));
    for (const action of actions) {
      const due = retryDeadline(action);
      if (due === undefined || !action.deliveryId) continue;
      const delivery = store.getDelivery(principal, action.deliveryId);
      if (delivery.source.kind !== 'message' || !delivery.telegramTextPart ||
          latest.get(delivery.source.museMessageId) !== delivery.version) continue;
      return { due, delivery, operation: delivery.telegramTextPart };
    }
  }

  const original = findRetry();
  if (!original || signal.aborted) return false;
  const timerSignal = signal instanceof AbortSignal ? signal : undefined;
  while (!signal.aborted) {
    const remaining = original.due - BigInt(Date.now());
    if (remaining <= 0n) break;
    // Node clamps oversized timeouts to 1ms. Sleep in bounded chunks instead.
    const waitMs = Math.min(Number(remaining), 2_147_483_647);
    await waitForRetry(waitMs, timerSignal);
  }
  if (signal.aborted) return true;
  const current = findRetry();
  if (current?.delivery.deliveryId === original.delivery.deliveryId) {
    await deliverPart(context, current.delivery, current.operation, send);
  }
  return true;
}

export async function recoverGeneralTask(context: PromptContext, muse: ManagedChat, send: DeliverText) {
  const { store, principal, signal } = context;
  const { task, route, actions } = store.readTaskRecoverySnapshot(principal, context.task.taskId);
  if (signal.aborted) return;
  if (route.navigation.kind !== 'main') throw new Error('Recovery route unverified');
  if (task.status === 'queued' && !actions.length) {
    // Admission was persisted, but nothing was attempted. Never replay the old update.
    store.finishTask(principal, task.taskId, 'cancelled');
    return;
  }
  if (await recoverStoredDelivery(context, send)) return;
  if (task.problemCode === REPLY_PROVENANCE_HELD) throw new Error('Reply provenance held');
  const prompt = actions.find(action => action.kind === 'prompt');
  if (task.status !== 'running' || prompt?.status !== 'confirmed' || !task.checkpoint || !muse.recover ||
      actions.some(action => (action.kind !== 'prompt' && action.kind !== 'delivery') ||
        action.status === 'claimed' || action.status === 'uncertain')) throw new Error('Task held');
  const checkpoint: unknown = JSON.parse(task.checkpoint);
  if (!checkpoint || typeof checkpoint !== 'object' || !('history' in checkpoint) ||
      !Array.isArray(checkpoint.history) || !checkpoint.history.every(isMessageIdentity) ||
      !('outgoingId' in checkpoint) || typeof checkpoint.outgoingId !== 'string' || checkpoint.outgoingId !== prompt.evidence ||
      !('turn' in checkpoint) || typeof checkpoint.turn !== 'string' || !checkpoint.turn.trim()) {
    throw new Error('Checkpoint unverified');
  }
  const { outgoingId, turn } = checkpoint;
  const history = checkpoint.history.map(({ id, turn, role }) => ({ id, turn, role }));
  const request = store.listMessages(principal, task.taskId).find(row => row.role === 'requester');
  if (history.some(row => row.turn === turn) || request?.museMessageId !== outgoingId || request.position !== 0 ||
      request.version !== 1 || request.content !== task.instruction) throw new Error('Prompt mapping unverified');

  const chat = await muse.recover(store, principal, task.taskId);
  if (signal.aborted) return;
  const snapshot = await chat.read(history, { id: outgoingId, turn, role: 'user' });
  await mirrorReplies(context, { chat, snapshot, baseline: { messages: history },
    outgoing: { id: outgoingId, turn, role: 'user', text: request.content } }, send);
}
