import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openBridgeStore } from '../../src/database/bridge-store.ts';
import { agent, databaseFile, owner, prompt, trustedAccess } from './fixtures.ts';

test('restores ordered message revisions and active question; competing options share one decision', (context) => {
  const path = databaseFile(context);
  const principal = owner();
  using store = openBridgeStore(path, trustedAccess());
  store.saveRoute(principal, { conversationId: 'side', profileId: 'profile-a', title: '' });
  store.bindThread(principal, 'side', 'native');
  store.enqueueTask(principal, prompt('one'));
  const send = store.claimAction(principal, { kind: 'prompt', taskId: 'one' }, 'sender');
  assert.ok(send.won);
  store.recordOutcome(principal, send.action.actionId, send.claimToken, 'confirmed');
  const message = {
    taskId: 'one', museMessageId: 'q1', role: 'muse', position: 1, version: 1, content: 'Choose',
  } satisfies Parameters<typeof store.saveMessage>[1];
  store.saveMessage(principal, message);
  store.saveMessage(principal, { ...message, version: 2, content: 'Choose now' });
  assert.throws(() => store.saveMessage(principal, { ...message, content: 'Changed' }), /conflict/);
  const question = { taskId: 'one', museMessageId: 'q1', version: 2, options: ['red', 'blue'] };
  store.activateQuestion(principal, question);
  store.close();

  using restored = openBridgeStore(path, trustedAccess());
  using rival = openBridgeStore(path, trustedAccess());
  assert.equal(restored.getTask(principal, 'one').status, 'waiting-input');
  assert.deepEqual(restored.listMessages(principal, 'one'), [message, { ...message, version: 2, content: 'Choose now' }]);
  assert.deepEqual(restored.getActiveQuestion(principal, 'one'), question);
  const deliveryInput = { deliveryId: 'v1', taskId: 'one', source: { kind: 'message', museMessageId: 'q1' }, version: 1, part: 0 } satisfies
    Parameters<typeof restored.prepareDelivery>[1];
  const firstVersion = restored.prepareDelivery(principal, deliveryInput);
  assert.deepEqual(rival.prepareDelivery(principal, { ...deliveryInput, deliveryId: 'same-v1' }), firstVersion);
  const secondVersion = restored.prepareDelivery(principal, { ...deliveryInput, deliveryId: 'v2', version: 2 });
  assert.equal(restored.claimAction(principal, { kind: 'delivery', deliveryId: firstVersion.deliveryId }, 'worker').won, true);
  assert.equal(rival.claimAction(principal, { kind: 'delivery', deliveryId: firstVersion.deliveryId }, 'rival').won, false);
  assert.equal(rival.claimAction(principal, { kind: 'delivery', deliveryId: secondVersion.deliveryId }, 'rival').won, true);
  const click = { kind: 'choice', taskId: 'one', museMessageId: 'q1', version: 2, optionId: 'red' } satisfies
    Parameters<typeof restored.claimAction>[1];
  assert.throws(() => restored.claimAction(agent('agent-x'), click, 'worker'), /denied/);
  assert.throws(() => restored.claimAction(principal, { ...click, optionId: 'absent' }, 'worker'), /conflict/);
  assert.throws(() => restored.claimAction(principal, { ...click, version: 1 }, 'worker'), /conflict/);
  const chosen = restored.claimAction(principal, click, 'worker');
  assert.ok(chosen.won);
  const loser = rival.claimAction(principal, { ...click, optionId: 'blue' }, 'rival');
  assert.equal(loser.won, false);
  assert.equal(loser.action.optionId, 'red');
  assert.equal(loser.action.museMessageId, 'q1');
  assert.equal(loser.action.questionVersion, 2);
  assert.throws(() => rival.claimAction(principal, { ...click, version: 1 }, 'rival'), /conflict/);
  restored.recordOutcome(principal, chosen.action.actionId, chosen.claimToken, 'confirmed');
  assert.equal(rival.getActiveQuestion(principal, 'one'), undefined);
  assert.equal(rival.getTask(principal, 'one').status, 'running');
  assert.equal(rival.claimAction(principal, click, 'late').won, false);
  assert.deepEqual(rival.activateQuestion(principal, question), question);
  assert.throws(() => rival.activateQuestion(principal, { ...question, options: ['changed'] }), /conflict/);
  assert.equal(rival.getActiveQuestion(principal, 'one'), undefined);
  assert.equal(rival.getTask(principal, 'one').status, 'running');
});

test('reopening between message and question revisions hides stale controls and permits the update', (context) => {
  const path = databaseFile(context);
  using store = openBridgeStore(path, trustedAccess());
  const principal = owner('bot-a', { kind: 'main' });
  const taskId = 'one';
  store.saveRoute(principal, { conversationId: 'main', profileId: 'profile-a', title: '' });
  store.enqueueTask(principal, prompt(taskId, 'main'));
  const send = store.claimAction(principal, { kind: 'prompt', taskId }, 'sender');
  assert.ok(send.won);
  store.recordOutcome(principal, send.action.actionId, send.claimToken, 'confirmed');
  const message = { taskId, museMessageId: 'q', role: 'muse', position: 0, version: 1, content: 'Choose' } satisfies
    Parameters<typeof store.saveMessage>[1];
  store.saveMessage(principal, message);
  store.activateQuestion(principal, { taskId, museMessageId: 'q', version: 1, options: ['old'] });
  store.saveMessage(principal, { ...message, version: 2, content: 'Explain' });
  store.close();

  using reopened = openBridgeStore(path, trustedAccess());
  assert.equal(reopened.getActiveQuestion(principal, taskId), undefined);
  assert.equal(reopened.getTask(principal, taskId).status, 'waiting-input');
  assert.throws(() => reopened.claimAction(principal, { kind: 'choice', taskId, museMessageId: 'q', version: 1, optionId: 'old' }, 'worker'), /conflict/);
  const revised = { taskId, museMessageId: 'q', version: 2, options: [] };
  assert.deepEqual(reopened.activateQuestion(principal, revised), revised);
  assert.deepEqual(reopened.getActiveQuestion(principal, taskId), revised);
  const answer = { kind: 'choice', taskId, museMessageId: 'q', version: 2, answerText: 'My answer' } satisfies
    Parameters<typeof reopened.claimAction>[1];
  const first = reopened.claimAction(principal, answer, 'worker');
  assert.ok(first.won);
  assert.equal(first.action.answerText, 'My answer');
  assert.equal(reopened.claimAction(principal, { ...answer, answerText: 'Different answer' }, 'rival').won, false);
  reopened.recordOutcome(principal, first.action.actionId, first.claimToken, 'confirmed');
  assert.equal(reopened.getActiveQuestion(principal, taskId), undefined);
});

test('retains files and original session delivery across crash, definite failure and retry', (context) => {
  const path = databaseFile(context);
  const principal = agent('agent-x');
  using store = openBridgeStore(path, trustedAccess());
  store.saveRoute(principal, { conversationId: 'side', profileId: 'profile-a', title: '' });
  store.bindThread(principal, 'side', 'native');
  store.enqueueTask(principal, { ...prompt('one'), agentOrigin: { sessionId: 's1', notificationTarget: 'target1' } });
  store.enqueueTask(principal, { ...prompt('two'), agentOrigin: { sessionId: 's2', notificationTarget: 'target2' } });
  const send = store.claimAction(principal, { kind: 'prompt', taskId: 'one' }, 'sender');
  assert.ok(send.won);
  store.recordOutcome(principal, send.action.actionId, send.claimToken, 'confirmed');
  const file = { fileId: 'private-1', taskId: 'one', direction: 'output', position: 0, displayName: 'same.txt' } satisfies
    Parameters<typeof store.registerFile>[1];
  store.registerFile(principal, file);
  assert.throws(() => store.finishTask(principal, 'one', 'completed'), /conflict/);
  assert.throws(() => store.prepareDelivery(principal, {
    deliveryId: 'first-part', taskId: 'one', source: { kind: 'file', fileId: file.fileId }, version: 1, part: 0,
  }), /conflict/);
  store.recordFileState(principal, file.fileId, { state: 'stored', storageKey: 'private/first', mediaType: 'text/plain', sizeBytes: 20 });
  store.finishTask(principal, 'one', 'completed');
  store.registerFile(principal, { ...file, fileId: 'private-2', taskId: 'two' });
  assert.throws(() => store.recordFileState(principal, 'private-2', {
    state: 'stored', storageKey: 'private/first', mediaType: 'text/plain', sizeBytes: 20,
  }), /conflict/);
  store.recordFileState(principal, 'private-2', {
    state: 'stored', storageKey: 'private/second', mediaType: 'text/plain', sizeBytes: 25,
  });
  const part = { deliveryId: 'first-part', taskId: 'one', source: { kind: 'file', fileId: file.fileId }, version: 1, part: 0 } satisfies
    Parameters<typeof store.prepareDelivery>[1];
  store.prepareDelivery(principal, part);
  const delivery = { kind: 'delivery', deliveryId: part.deliveryId } satisfies Parameters<typeof store.claimAction>[1];
  const first = store.claimAction(principal, delivery, 'sender');
  assert.ok(first.won);
  using rival = openBridgeStore(path, trustedAccess());
  assert.equal(rival.claimAction(principal, delivery, 'rival').won, false);
  assert.deepEqual(first.action.destination, { kind: 'agent', agentId: principal.agentId, sessionId: 's1', notificationTarget: 'target1' });
  store.close();

  using restored = openBridgeStore(path, trustedAccess());
  assert.equal(restored.getTask(principal, 'one').status, 'completed');
  assert.equal(restored.getFile(principal, file.fileId).state, 'stored');
  assert.throws(() => restored.getFile(agent('agent-y'), file.fileId), /denied/);
  assert.throws(() => restored.getAction(owner(), first.action.actionId), /denied/);
  assert.equal(restored.claimAction(principal, delivery, 'retry').won, false);
  for (const evidence of [undefined, '', '  ', 'raw response body', 'https://service.invalid/receipt']) {
    assert.throws(() => restored.recordOutcome(principal, first.action.actionId, first.claimToken, 'failed', evidence), /evidence/);
  }
  assert.equal(restored.getAction(principal, first.action.actionId).status, 'claimed');
  restored.reconcileAction(principal, first.action.actionId, 1, 'uncertain', 'receipt-unknown');
  assert.equal(restored.claimAction(principal, delivery, 'retry').won, false);
  assert.throws(() => restored.reconcileAction(principal, first.action.actionId, 1, 'failed', 'raw response body'), /evidence/);
  assert.throws(() => restored.retryDelivery(principal, first.action.actionId, {
    expectedAttempt: 1, evidence: 'receipt-unknown', holderId: 'retry',
  }), /conflict/);
  restored.reconcileAction(principal, first.action.actionId, 1, 'failed', 'recipient-rejected');
  assert.equal(restored.claimAction(principal, delivery, 'replayed').won, false);
  const request = { expectedAttempt: 1, evidence: 'recipient-rejected', holderId: 'retry' };
  assert.throws(() => restored.retryDelivery(principal, first.action.actionId, { ...request, evidence: 'unrelated' }), /conflict/);
  assert.throws(() => rival.retryDelivery(principal, first.action.actionId, { ...request, expectedAttempt: 2 }), /conflict/);
  const retry = restored.retryDelivery(principal, first.action.actionId, request);
  assert.ok(retry.won);
  assert.notEqual(retry.claimToken, first.claimToken);
  assert.throws(() => rival.retryDelivery(principal, first.action.actionId, { ...request, holderId: 'rival' }), /conflict/);
  assert.equal(rival.claimAction(principal, delivery, 'rival').won, false);
  assert.equal(retry.action.attempt, 2);
  assert.throws(() => restored.recordOutcome(principal, retry.action.actionId, first.claimToken, 'confirmed'), /conflict/);
  assert.throws(() => rival.reconcileAction(principal, retry.action.actionId, 1, 'confirmed', 'old-receipt'), /conflict/);
  restored.recordOutcome(principal, retry.action.actionId, retry.claimToken, 'confirmed');
  assert.equal(restored.getAction(principal, retry.action.actionId).status, 'confirmed');
  assert.equal(restored.listDeliveries(principal, 'one')[0].status, 'confirmed');
  assert.equal(restored.claimAction(principal, delivery, 'duplicate').won, false);
  assert.equal(restored.prepareDelivery(principal, { ...part, deliveryId: 'alternate-id' }).deliveryId, 'first-part');
  assert.throws(() => restored.claimAction(principal, { ...delivery, deliveryId: 'missing' }, 'sender'), /denied/);
  restored.prepareDelivery(principal, { ...part, deliveryId: 'second-part', part: 1 });
  assert.equal(restored.claimAction(principal, { ...delivery, deliveryId: 'second-part' }, 'sender').won, true);
  assert.equal(restored.getTask(principal, 'one').status, 'completed');
});

test('attachment-only input must be stored before claiming the first side chat', (context) => {
  using store = openBridgeStore(databaseFile(context), trustedAccess());
  const principal = owner();
  store.saveRoute(principal, { conversationId: 'side', profileId: 'profile-a', title: '' });
  store.enqueueTask(principal, { ...prompt('one'), instruction: '', inputCount: 1 });
  const create = { kind: 'create', taskId: 'one' } satisfies Parameters<typeof store.claimAction>[1];
  assert.throws(() => store.claimAction(principal, create, 'worker'), /conflict/);
  store.registerFile(principal, { fileId: 'input-one', taskId: 'one', direction: 'input', position: 0, displayName: 'hello.txt' });
  assert.throws(() => store.claimAction(principal, create, 'worker'), /conflict/);
  store.recordFileState(principal, 'input-one', { state: 'stored', storageKey: 'input/one', mediaType: 'text/plain', sizeBytes: 10 });
  assert.equal(store.claimAction(principal, create, 'worker').won, true);
});

test('notifications that become ready out of order keep their original agent sessions', (context) => {
  using store = openBridgeStore(databaseFile(context), trustedAccess());
  const principal = agent('agent-x');
  for (const taskId of ['one', 'two']) {
    store.saveRoute(principal, { conversationId: taskId, profileId: 'profile-a', title: 'Same' });
    store.enqueueTask(principal, {
      ...prompt(taskId, taskId), agentOrigin: { sessionId: `session-${taskId}`, notificationTarget: `target-${taskId}` },
    });
  }
  for (const taskId of ['two', 'one']) {
    const event = { deliveryId: `event-${taskId}`, taskId, source: { kind: 'notification', event: 'failed' }, version: 1, part: 0 } satisfies
      Parameters<typeof store.prepareDelivery>[1];
    assert.throws(() => store.prepareDelivery(principal, event), /conflict/);
    store.finishTask(principal, taskId, 'failed');
    const delivery = store.prepareDelivery(principal, event);
    assert.equal(store.prepareDelivery(principal, { ...event, deliveryId: `repeat-${taskId}` }).deliveryId, delivery.deliveryId);
    const claim = store.claimAction(principal, { kind: 'delivery', deliveryId: delivery.deliveryId }, 'worker');
    assert.ok(claim.won);
    assert.deepEqual(claim.action.destination, {
      kind: 'agent', agentId: principal.agentId, sessionId: `session-${taskId}`, notificationTarget: `target-${taskId}`,
    });
  }
});

test('a pending clarification notification is blocked after the question is answered', (context) => {
  using store = openBridgeStore(databaseFile(context), trustedAccess());
  const principal = agent('agent-x');
  const taskId = 'one';
  store.saveRoute(principal, { conversationId: 'side', profileId: 'profile-a', title: '' });
  store.bindThread(principal, 'side', 'native');
  store.enqueueTask(principal, { ...prompt(taskId), agentOrigin: { sessionId: 's', notificationTarget: 'target' } });
  const send = store.claimAction(principal, { kind: 'prompt', taskId }, 'sender');
  assert.ok(send.won);
  store.recordOutcome(principal, send.action.actionId, send.claimToken, 'confirmed');
  store.saveMessage(principal, { taskId, museMessageId: 'q', role: 'muse', position: 0, version: 1, content: 'Choose' });
  store.activateQuestion(principal, { taskId, museMessageId: 'q', version: 1, options: ['yes'] });
  const notification = {
    deliveryId: 'question', taskId, source: { kind: 'notification', event: 'question', museMessageId: 'q' }, version: 1, part: 0,
  } satisfies Parameters<typeof store.prepareDelivery>[1];
  const prepared = store.prepareDelivery(principal, notification);
  const choice = store.claimAction(principal, { kind: 'choice', taskId, museMessageId: 'q', version: 1, optionId: 'yes' }, 'claimant');
  assert.ok(choice.won);
  store.recordOutcome(principal, choice.action.actionId, choice.claimToken, 'confirmed');
  assert.deepEqual(store.prepareDelivery(principal, notification), prepared);
  assert.deepEqual(store.prepareDelivery(principal, { ...notification, deliveryId: 'new-candidate' }), prepared);
  assert.throws(() => store.prepareDelivery(principal, { ...notification, version: 2 }), /conflict/);
  assert.throws(() => store.prepareDelivery(principal, { ...notification, source: { kind: 'message', museMessageId: 'q' } }), /conflict/);
  assert.throws(() => store.claimAction(principal, { kind: 'delivery', deliveryId: 'question' }, 'sender'), /conflict/);
});

test('an explicit retry rechecks that the clarification is still active', (context) => {
  using store = openBridgeStore(databaseFile(context), trustedAccess());
  const principal = agent('agent-x');
  const taskId = 'one';
  store.saveRoute(principal, { conversationId: 'side', profileId: 'profile-a', title: '' });
  store.bindThread(principal, 'side', 'native');
  store.enqueueTask(principal, { ...prompt(taskId), agentOrigin: { sessionId: 's', notificationTarget: 'target' } });
  const send = store.claimAction(principal, { kind: 'prompt', taskId }, 'sender');
  assert.ok(send.won);
  store.recordOutcome(principal, send.action.actionId, send.claimToken, 'confirmed');
  store.saveMessage(principal, { taskId, museMessageId: 'q', role: 'muse', position: 0, version: 1, content: 'Choose' });
  store.activateQuestion(principal, { taskId, museMessageId: 'q', version: 1, options: ['yes'] });
  store.prepareDelivery(principal, {
    deliveryId: 'question', taskId, source: { kind: 'notification', event: 'question', museMessageId: 'q' }, version: 1, part: 0,
  });
  const delivery = { kind: 'delivery', deliveryId: 'question' } satisfies Parameters<typeof store.claimAction>[1];
  const attempt = store.claimAction(principal, delivery, 'sender');
  assert.ok(attempt.won);
  store.recordOutcome(principal, attempt.action.actionId, attempt.claimToken, 'failed', 'recipient-rejected');
  const choice = store.claimAction(principal, { kind: 'choice', taskId, museMessageId: 'q', version: 1, optionId: 'yes' }, 'claimant');
  assert.ok(choice.won);
  store.recordOutcome(principal, choice.action.actionId, choice.claimToken, 'confirmed');
  assert.equal(store.claimAction(principal, delivery, 'replayed').won, false);
  assert.throws(() => store.retryDelivery(principal, attempt.action.actionId, {
    expectedAttempt: 1, evidence: 'recipient-rejected', holderId: 'sender',
  }), /conflict/);
});
