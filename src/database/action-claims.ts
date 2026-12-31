import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { conversationRoutes, Navigation, Principal } from './conversation-routes.ts';
import type { deliveryRecords } from './deliveries.ts';
import { selectCurrentQuestion } from './messages.ts';
import { GENERAL_DELIVERY_HELD, GENERAL_HELD_DELIVERY_RELEASED, GENERAL_SLOT_RELEASED, type taskRecords, type Task } from './tasks.ts';
import { conflict, denied, integer, nullableText, requireId, requireInteger, text, transaction, type Row } from './sqlite.ts';

type ActionKind = 'create' | 'prompt' | 'choice' | 'delivery';
type Outcome = 'uncertain' | 'confirmed' | 'failed';

type ChoiceRequest = { kind: 'choice'; taskId: string; museMessageId: string; version: number }
  & ({ optionId: string; answerText?: never } | { answerText: string; optionId?: never });

type ActionRequest = { kind: 'create' | 'prompt'; taskId: string }
  | ChoiceRequest
  | { kind: 'delivery'; deliveryId: string };

interface Action {
  actionId: string;
  kind: ActionKind;
  taskId: string;
  status: 'claimed' | Outcome;
  attempt: number;
  holderId: string;
  museMessageId?: string;
  questionVersion?: number;
  optionId?: string;
  answerText?: string;
  destination: Task['destination'];
  deliveryId?: string;
  evidence: string | null;
}

type ClaimResult = { won: true; claimToken: string; action: Action } | { won: false; action: Action };

interface DeliveryRetry {
  expectedAttempt: number;
  holderId: string;
  /** Safe evidence code or reference recorded after the adapter verified non-delivery. */
  evidence: string;
}

function requireFailureEvidence(evidence: unknown): asserts evidence is string {
  // Store an opaque reference or code, never a response body or URL.
  if (typeof evidence !== 'string' || evidence.length > 128 || !/^[a-z0-9]/i.test(evidence) || /[^a-z0-9._-]/i.test(evidence)) {
    throw new Error('Safe delivery failure evidence is required');
  }
}

function readAction(row: Row, task: Task): Action {
  const { kind, status } = row;
  if (kind !== 'create' && kind !== 'prompt' && kind !== 'choice' && kind !== 'delivery') conflict();
  if (status !== 'claimed' && status !== 'uncertain' && status !== 'confirmed' && status !== 'failed') conflict();
  return {
    kind, status, actionId: text(row, 'action_id'), taskId: task.taskId, destination: task.destination,
    attempt: integer(row, 'attempt'), holderId: text(row, 'holder_id'), evidence: nullableText(row, 'evidence'),
    ...(kind === 'choice' ? { museMessageId: text(row, 'muse_message_id'), questionVersion: integer(row, 'question_version') } : {}),
    ...(row.option_id !== null ? { optionId: text(row, 'option_id') } : {}),
    ...(row.answer_text !== null ? { answerText: text(row, 'answer_text') } : {}),
    ...(kind === 'delivery' ? { deliveryId: text(row, 'delivery_id') } : {}),
  };
}

export function actionClaims(
  database: DatabaseSync,
  records: Pick<ReturnType<typeof conversationRoutes>, 'getRoute'>
    & Pick<ReturnType<typeof taskRecords>, 'getTask' | 'isGeneralTextTask'>
    & Pick<ReturnType<typeof deliveryRecords>, 'getDelivery'>,
) {
  const selectLogical = database.prepare('SELECT * FROM action_claims WHERE kind = ? AND logical_key = ?');
  const selectById = database.prepare('SELECT * FROM action_claims WHERE action_id = ?');

  function authorizedAction(principal: Principal, actionId: string): { row: Row; task: Task } {
    requireId(actionId);
    const row = selectById.get(actionId);
    if (!row) denied();
    const task = records.getTask(principal, text(row, 'task_id'));
    return { row, task };
  }

  function getAction(principal: Principal, actionId: string): Action {
    const { row, task } = authorizedAction(principal, actionId);
    return readAction(row, task);
  }

  function listTaskActions(principal: Principal, taskId: string): Action[] {
    const task = records.getTask(principal, taskId);
    return database.prepare('SELECT * FROM action_claims WHERE task_id = ? ORDER BY rowid').all(taskId)
      .map((row) => readAction(row, task));
  }

  function expectFirstReadyTask(task: Task, isGeneralPrompt: boolean): void {
    if (task.status !== 'queued' || task.problemCode !== null) conflict();
    const earlier = database.prepare(`SELECT 1 FROM tasks WHERE conversation_id = ? AND queue_position < ?
      AND status NOT IN ('completed', 'failed', 'cancelled')
      AND NOT (? AND ((${GENERAL_SLOT_RELEASED}) OR (${GENERAL_HELD_DELIVERY_RELEASED})))`)
      .get(task.conversationId, task.queuePosition, Number(isGeneralPrompt));
    if (earlier) conflict();
    const ready = database.prepare("SELECT count(*) AS total FROM files WHERE task_id = ? AND direction = 'input' AND state = 'stored'")
      .get(task.taskId);
    if (ready?.total !== task.inputCount) conflict();
  }

  function verifyPromptRoute(principal: Principal, kind: 'create' | 'prompt', task: Task, navigation: Navigation): void {
    const isGeneralPrompt = kind === 'prompt' && navigation.kind === 'main' &&
      records.isGeneralTextTask(principal, task.taskId);
    expectFirstReadyTask(task, isGeneralPrompt);
    const isPending = navigation.kind === 'side' && navigation.binding === 'pending';
    if (kind === 'create') {
      if (!isPending) conflict();
      return;
    }
    const create = selectLogical.get('create', task.conversationId);
    if (create?.status === 'claimed' || create?.status === 'uncertain') conflict();
    if (isPending) {
      // The first prompt can use a verified new editor before a permanent ID appears.
      if (create?.status !== 'confirmed' || create.task_id !== task.taskId) conflict();
    }
  }

  function verifyChoice(task: Task, request: ChoiceRequest, isReplay: boolean): void {
    const question = database.prepare(`SELECT consumed FROM questions
      WHERE task_id = ? AND muse_message_id = ? AND version = ? AND
        ((? IS NULL AND json_array_length(options) = 0) OR EXISTS (SELECT 1 FROM json_each(questions.options) WHERE value = ?))`)
      .get(task.taskId, request.museMessageId, request.version, request.optionId ?? null, request.optionId ?? null);
    if (!question) conflict();
    if (isReplay) return;
    const latest = database.prepare('SELECT max(version) AS version FROM message_versions WHERE task_id = ? AND muse_message_id = ?')
      .get(task.taskId, request.museMessageId);
    if (question.consumed !== 0 || task.status !== 'waiting-input' || task.problemCode !== null || latest?.version !== request.version) conflict();
  }

  function resolveAction(principal: Principal, request: ActionRequest) {
    if (request.kind === 'delivery') {
      const delivery = records.getDelivery(principal, request.deliveryId);
      return { key: delivery.deliveryId, task: records.getTask(principal, delivery.taskId) };
    }
    const task = records.getTask(principal, request.taskId);
    if (request.kind === 'create') return { key: task.conversationId, task };
    if (request.kind === 'prompt') return { key: task.taskId, task };
    if (request.kind === 'choice') {
      requireId(request.museMessageId);
      if (request.optionId === undefined) {
        if (typeof request.answerText !== 'string' || !request.answerText.trim()) conflict();
      } else {
        requireId(request.optionId);
        if (request.answerText !== undefined) conflict();
      }
      requireInteger(request.version, 1);
      return { key: JSON.stringify([task.taskId, request.museMessageId]), task };
    }
    return conflict();
  }

  function verifyDelivery(principal: Principal, deliveryId: string): void {
    const delivery = records.getDelivery(principal, deliveryId);
    if (records.getTask(principal, delivery.taskId).problemCode === GENERAL_DELIVERY_HELD) conflict();
    const { source } = delivery;
    if (delivery.destination.kind === 'telegram' && delivery.destination.location.kind === 'main' &&
        (source.kind === 'message' || source.kind === 'conversation-message')) {
      const latest = database.prepare(`SELECT max(version) AS version FROM message_versions
        WHERE task_id = ? AND muse_message_id = ?`).get(delivery.taskId, source.museMessageId);
      if (latest?.version !== delivery.version) conflict();
    }
    if (source.kind !== 'notification' || source.event !== 'question') return;
    const active = selectCurrentQuestion(database, delivery.taskId);
    if (active?.muse_message_id !== source.museMessageId || active.version !== delivery.version) conflict();
  }

  function claimAction(principal: Principal, request: ActionRequest, holderId: string): ClaimResult {
    requireId(holderId);
    return transaction(database, () => {
      const { kind } = request;
      const { key, task } = resolveAction(principal, request);
      const existing = selectLogical.get(kind, key);
      if (kind === 'choice') verifyChoice(task, request, existing !== undefined);
      if (existing) {
        return { won: false, action: getAction(principal, text(existing, 'action_id')) };
      }
      if (kind === 'prompt' || kind === 'create') {
        verifyPromptRoute(principal, kind, task, records.getRoute(principal, task.conversationId).navigation);
      }
      if (kind === 'delivery') verifyDelivery(principal, request.deliveryId);
      const actionId = randomUUID();
      const claimToken = randomUUID();
      database.prepare(`INSERT INTO action_claims
          (action_id, kind, logical_key, task_id, holder_id, claim_token, attempt, status,
            muse_message_id, question_version, option_id, answer_text, delivery_id)
          VALUES (?, ?, ?, ?, ?, ?, 1, 'claimed', ?, ?, ?, ?, ?)`).run(actionId, kind, key, task.taskId, holderId, claimToken,
        kind === 'choice' ? request.museMessageId : null, kind === 'choice' ? request.version : null,
        kind === 'choice' ? request.optionId ?? null : null,
        kind === 'choice' ? request.answerText ?? null : null,
        kind === 'delivery' ? request.deliveryId : null);
      return { won: true, claimToken, action: getAction(principal, actionId) };
    });
  }

  /** Explicitly claim a new attempt against one verified, definitively failed delivery. */
  function retryDelivery(principal: Principal, actionId: string, retry: DeliveryRetry): Extract<ClaimResult, { won: true }> {
    const { expectedAttempt, holderId, evidence } = retry;
    requireInteger(expectedAttempt, 1);
    requireId(holderId);
    requireFailureEvidence(evidence);
    return transaction(database, () => {
      const { row } = authorizedAction(principal, actionId);
      if (row.kind !== 'delivery' || row.status !== 'failed' || row.attempt !== expectedAttempt || row.evidence !== evidence) conflict();
      verifyDelivery(principal, text(row, 'delivery_id'));
      const claimToken = randomUUID();
      const updated = database.prepare(`UPDATE action_claims SET holder_id = ?, claim_token = ?, attempt = attempt + 1,
        status = 'claimed', evidence = NULL WHERE action_id = ? AND status = 'failed' AND attempt = ?`)
        .run(holderId, claimToken, actionId, expectedAttempt);
      if (updated.changes !== 1) conflict();
      return { won: true, claimToken, action: getAction(principal, actionId) };
    });
  }

  function saveOutcome(row: Row, action: Action, outcome: Outcome, evidence: string | undefined): void {
    if (outcome !== 'uncertain' && outcome !== 'confirmed' && outcome !== 'failed') conflict();
    if (action.kind === 'delivery' && outcome === 'failed') requireFailureEvidence(evidence);
    else if (evidence !== undefined) requireId(evidence);
    if (action.status === outcome) {
      if (evidence !== undefined && action.evidence === null) {
        database.prepare('UPDATE action_claims SET evidence = ? WHERE action_id = ?').run(evidence, action.actionId);
      }
      return;
    }
    if (action.status !== 'claimed' && action.status !== 'uncertain') conflict();
    database.prepare('UPDATE action_claims SET status = ?, evidence = ? WHERE action_id = ?')
      .run(outcome, evidence ?? null, action.actionId);
    if (outcome === 'confirmed' && action.kind === 'prompt') {
      const updated = database.prepare("UPDATE tasks SET status = 'running' WHERE task_id = ? AND status = 'queued'").run(action.taskId);
      if (updated.changes !== 1) conflict();
    }
    if (outcome === 'confirmed' && action.kind === 'choice') {
      const consumed = database.prepare('UPDATE questions SET consumed = 1 WHERE task_id = ? AND muse_message_id = ? AND consumed = 0')
        .run(action.taskId, text(row, 'muse_message_id'));
      const advanced = database.prepare("UPDATE tasks SET status = 'running' WHERE task_id = ? AND status = 'waiting-input'").run(action.taskId);
      if (consumed.changes !== 1 || advanced.changes !== 1) conflict();
    }
  }

  /** Record the effect observed by the winner, using its one-attempt token. */
  function recordOutcome(principal: Principal, actionId: string, claimToken: string, outcome: Outcome, evidence?: string): void {
    transaction(database, () => writeOutcome(principal, actionId, claimToken, outcome, evidence));
  }

  function writeOutcome(principal: Principal, actionId: string, claimToken: string, outcome: Outcome, evidence?: string): void {
    requireId(claimToken);
    const { row, task } = authorizedAction(principal, actionId);
    if (row.claim_token !== claimToken) conflict();
    saveOutcome(row, readAction(row, task), outcome, evidence);
  }

  /** After the old executor is stopped, record external evidence against the observed attempt. */
  function reconcileAction(principal: Principal, actionId: string, attempt: number, outcome: Outcome, evidence: string): void {
    transaction(database, () => writeReconciliation(principal, actionId, attempt, outcome, evidence));
  }

  function writeReconciliation(principal: Principal, actionId: string, attempt: number, outcome: Outcome, evidence: string): void {
    requireInteger(attempt, 1);
    const { row, task } = authorizedAction(principal, actionId);
    if (row.attempt !== attempt) conflict();
    if (!(row.kind === 'delivery' && outcome === 'failed')) requireId(evidence);
    saveOutcome(row, readAction(row, task), outcome, evidence);
  }

  return { claimAction, retryDelivery, getAction, listTaskActions, recordOutcome, reconcileAction, writeOutcome, writeReconciliation };
}
