import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openBridgeStore } from '../../src/database/bridge-store.ts';
import { databaseFile, owner, prompt, trustedAccess } from './fixtures.ts';

test('two receivers share one decision; busy input stays rejected after restart and release', context => {
  const path = databaseFile(context);
  const principal = owner('bot-a', { kind: 'main' });
  const first = openBridgeStore(path, trustedAccess());
  const second = openBridgeStore(path, trustedAccess());
  first.saveRoute(principal, { conversationId: 'general', profileId: 'profile-a', title: 'General' });
  const input = { conversationId: 'general', messageId: 10, updateId: 11, text: 'sample' };
  const accepted = first.admitGeneral(principal, input);
  assert.ok(accepted.decision === 'accepted');
  assert.equal(second.admitGeneral(principal, input).decision, 'duplicate');
  assert.equal(second.admitGeneral(principal, { ...input, updateId: 12 }).decision, 'duplicate');
  const busy = { ...input, messageId: 11, updateId: 13 };
  assert.equal(second.admitGeneral(principal, busy).decision, 'busy');
  assert.equal(first.listQueue(principal, 'general').length, 1);
  first.finishTask(principal, accepted.task.taskId, 'cancelled');
  first.close();
  second.close();
  using reopened = openBridgeStore(path, trustedAccess());
  assert.equal(reopened.admitGeneral(principal, busy).decision, 'duplicate');
  assert.equal(reopened.admitGeneral(principal, input).decision, 'duplicate');
  assert.deepEqual(reopened.listQueue(principal, 'general'), []);
  assert.equal(reopened.admitGeneral(principal, { ...input, updateId: 14, messageId: 12 }).decision, 'accepted');
});

test('upgrade preserves existing route and outstanding prompt claim', context => {
  const path = databaseFile(context);
  const principal = owner('bot-a', { kind: 'main' });
  const store = openBridgeStore(path, trustedAccess());
  const route = store.saveRoute(principal, { conversationId: 'general', profileId: 'profile-a', title: 'General' });
  const task = store.enqueueTask(principal, prompt('old', 'general'));
  const request = { kind: 'prompt', taskId: task.taskId } satisfies { kind: 'prompt'; taskId: string };
  const original = store.claimAction(principal, request, 'old-holder');
  store.saveMessage(principal, { taskId: task.taskId, museMessageId: 'old-reply', role: 'muse', position: 1,
    version: 1, content: 'old reply' });
  const delivery = store.prepareDelivery(principal, { taskId: task.taskId, deliveryId: 'old-delivery',
    source: { kind: 'message', museMessageId: 'old-reply' }, version: 1, part: 0 });
  const claim = store.claimAction(principal, { kind: 'delivery', deliveryId: delivery.deliveryId }, 'sender');
  assert.ok(claim.won);
  store.recordOutcome(principal, claim.action.actionId, claim.claimToken, 'confirmed', '17');
  store.close();
  const database = new DatabaseSync(path);
  database.exec(`DROP TABLE general_late_replies; DROP TABLE general_external_successors; DROP TABLE general_hold_notices; DROP TABLE general_operator_probes; DROP TABLE general_slot_releases;
    ALTER TABLE deliveries DROP COLUMN telegram_text_part;
    ALTER TABLE messages DROP COLUMN conversation_only;
    DROP TABLE telegram_edits; DROP TABLE telegram_updates; PRAGMA user_version = 6`);
  database.close();
  using migrated = openBridgeStore(path, trustedAccess());
  assert.deepEqual(migrated.findTelegramRoute(principal), route);
  assert.deepEqual(migrated.claimAction(principal, request, 'new-holder'), { won: false, action: original.action });
  assert.equal(migrated.listMessages(principal, task.taskId)[0]?.role, 'muse');
  assert.deepEqual(migrated.getDelivery(principal, delivery.deliveryId), { ...delivery, status: 'confirmed' });
  assert.equal(migrated.getAction(principal, claim.action.actionId).evidence, '17');
  assert.equal(migrated.admitGeneral(principal, {
    conversationId: 'general', updateId: 1, messageId: 2, text: 'sample',
  }).decision, 'busy');
});

test('an old durable rejection cannot acquire a notice claim without prior delivery evidence', context => {
  const path = databaseFile(context);
  const principal = owner('bot-a', { kind: 'main' });
  const input = { conversationId: 'general', updateId: 3, messageId: 7, text: 'Synthetic rejected text' };
  {
    using store = openBridgeStore(path, trustedAccess());
    store.saveRoute(principal, { conversationId: input.conversationId, profileId: 'profile-a', title: 'General' });
    assert.equal(store.admitGeneral(principal, input, true).decision, 'held');
  }
  {
    using database = new DatabaseSync(path);
    database.exec(`ALTER TABLE telegram_updates DROP COLUMN notice_state;
      ALTER TABLE telegram_updates DROP COLUMN notice_attempt;
      ALTER TABLE telegram_updates DROP COLUMN notice_retry_at_ms;
      PRAGMA user_version = 16`);
  }
  using migrated = openBridgeStore(path, trustedAccess());
  const replay = migrated.admitGeneral(principal, input);
  assert.equal(replay.decision, 'duplicate');
  assert.ok(replay.notice);
  assert.equal(migrated.readGeneralRejectionNotice(principal, replay.notice).state, 'in-flight');
  assert.equal(migrated.claimGeneralRejectionNotice(principal, replay.notice, 0, Date.now()), false);
  assert.deepEqual(migrated.listTasks(principal, input.conversationId), []);
});

for (const operator of [false, true]) test(`reconcile only the original observed prompt (${operator ? 'probe' : 'owner'})`, () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const principal = owner('bot-a', { kind: 'main' });
  const conversationId = 'general';
  store.saveRoute(principal, { conversationId, profileId: 'profile-a', title: 'General' });
  const input = { conversationId, updateId: 1, messageId: 1, text: 'exact text' };
  const original = store.admitGeneral(principal, input);
  assert.ok(original.decision === 'accepted');
  if (operator) store.finishTask(principal, original.task.taskId, 'cancelled');
  const admitted = operator ? store.admitGeneralOperatorProbe(principal, { conversationId, text: input.text }) : original;
  assert.ok(admitted.decision === 'accepted');
  const { taskId } = admitted.task;
  const history = Array.from({ length: 40 }, (_, index) => ({ id: `old-${index}`, turn: `past-${index}`, role: 'assistant' }));
  const claim = store.claimAction(principal, { kind: 'prompt', taskId }, 'stopped-executor');
  assert.ok(claim.won);
  store.recordOutcome(principal, claim.action.actionId, claim.claimToken, 'uncertain');
  const held = store.recordTaskCheckpoint(principal, taskId, { expectedRevision: 0, checkpoint: JSON.stringify({ history }),
    problemCode: 'observation-held' });
  const receipt = { actionId: claim.action.actionId, attempt: 1, outgoingId: 'outgoing' };
  const reply = { id: 'answer', turn: 'split-reply', role: 'assistant' };
  const verified = { history, outgoingId: 'outgoing', turn: 'new-turn', observation: { targetId: 'main-target', following: [reply] } };
  const checkpoint = { expectedRevision: held.checkpointRevision, checkpoint: JSON.stringify(verified), problemCode: null };
  assert.throws(() => store.reconcileObservedPrompt(owner(), receipt, checkpoint), /denied/);
  assert.throws(() => store.reconcileObservedPrompt(principal, { ...receipt, attempt: 2 }, checkpoint), /conflicts/);
  assert.throws(() => store.reconcileObservedPrompt(principal, receipt, { ...checkpoint, expectedRevision: 0 }), /conflicts/);
  assert.throws(() => store.reconcileObservedPrompt(principal, receipt, { ...checkpoint, checkpoint: JSON.stringify({ ...verified,
    observation: { ...verified.observation, following: [reply, { ...reply, id: 'other' }] } }) }), /conflicts/);
  assert.deepEqual(store.listMessages(principal, taskId), []);
  assert.deepEqual(store.getTask(principal, taskId), held);
  assert.equal(store.admitGeneral(principal, { ...input, updateId: 2, messageId: 2 }).decision, 'held');
  store.reconcileObservedPrompt(principal, receipt, checkpoint);
  assert.equal(store.getTask(principal, taskId).status, 'running');
  assert.equal(store.getAction(principal, receipt.actionId).evidence, 'outgoing');
  assert.deepEqual(store.listMessages(principal, taskId).map(row => [row.role, row.museMessageId, row.content]),
    [['requester', 'outgoing', input.text]]);
  assert.throws(() => store.reconcileObservedPrompt(principal, receipt, checkpoint), /conflicts/);
  assert.throws(() => store.releaseGeneralSlot(principal, taskId, { expectedRevision: 2, targetId: 'main-target', replies: [] }), /conflicts/);
});
