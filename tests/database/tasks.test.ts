import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openBridgeStore } from '../../src/database/bridge-store.ts';
import { agent, databaseFile, owner, trustedAccess } from './fixtures.ts';

test('conversation-only Muse text cannot complete a task; a linked Muse result can', () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const principal = owner('bot-a', { kind: 'main' });
  const conversationId = 'general';
  store.saveRoute(principal, { conversationId, profileId: 'profile-a', title: 'General' });
  const admitted = store.admitGeneral(principal, { conversationId, updateId: 1, messageId: 1, text: 'prompt' });
  assert.ok(admitted.decision === 'accepted');
  const { taskId } = admitted.task;
  const claim = store.claimAction(principal, { kind: 'prompt', taskId }, 'worker');
  assert.ok(claim.won);
  store.recordOutcome(principal, claim.action.actionId, claim.claimToken, 'confirmed', 'outgoing');
  store.saveMessage(principal, { taskId, role: 'conversation', museMessageId: 'unlinked', position: 1, version: 1, content: 'Other text' });
  assert.throws(() => store.finishTask(principal, taskId, 'completed'), /conflicts/);
  assert.equal(store.getTask(principal, taskId).status, 'running');
  store.saveMessage(principal, { taskId, role: 'muse', museMessageId: 'linked', position: 2, version: 1, content: 'Task result' });
  assert.equal(store.finishTask(principal, taskId, 'completed').status, 'completed');
});

test('keeps task identity, origin and queue position across request replays and reopen', (context) => {
  const path = databaseFile(context);
  const requester = agent('agent-x');
  const origin = { sessionId: 'session-1', notificationTarget: 'target-1' };
  const firstInput = {
    taskId: 'task-1', requestId: 'request-1', conversationId: 'side', instruction: 'same',
    inputCount: 0, mode: 'manual', agentOrigin: origin,
  } satisfies Parameters<ReturnType<typeof openBridgeStore>['enqueueTask']>[1];
  using store = openBridgeStore(path, trustedAccess());
  store.saveRoute(requester, { conversationId: 'side', profileId: 'profile-a', title: '' });
  store.saveRoute(requester, { conversationId: 'other', profileId: 'profile-b', title: '' });
  const first = store.enqueueTask(requester, firstInput);
  assert.deepEqual(store.enqueueTask(requester, firstInput), first);
  assert.throws(() => store.enqueueTask(requester, { ...firstInput, agentOrigin: { ...origin, sessionId: 'session-2' } }), /conflict/);
  assert.throws(() => store.enqueueTask(requester, { ...firstInput, agentOrigin: { ...origin, notificationTarget: 'target-2' } }), /conflict/);
  assert.throws(() => store.enqueueTask(requester, { ...firstInput, conversationId: 'other' }), /conflict/);
  assert.throws(() => store.enqueueTask(requester, { ...firstInput, requestId: 'request-2' }), /conflict/);
  assert.deepEqual(store.enqueueTask(requester, { ...firstInput, taskId: 'task-other' }), first);
  const second = store.enqueueTask(requester, {
    ...firstInput, taskId: 'task-2', requestId: 'request-2',
    agentOrigin: { sessionId: 'session-2', notificationTarget: 'target-2' },
  });
  assert.ok(second.queuePosition > first.queuePosition);
  assert.throws(() => store.enqueueTask(requester, { ...firstInput, taskId: 'task-2' }), /conflict/);
  store.close();

  using restored = openBridgeStore(path, trustedAccess());
  assert.deepEqual(restored.listQueue(requester, 'side'), [first, second]);
  assert.deepEqual(restored.getTask(requester, 'task-1').destination, { kind: 'agent', agentId: 'agent-x', ...origin });
  assert.throws(() => restored.getTask(agent('agent-y'), 'task-1'), /denied/);
  assert.throws(() => restored.getTask(owner(), 'task-1'), /denied/);
  using revoked = openBridgeStore(path, trustedAccess({ grantAgentX: false }));
  assert.throws(() => revoked.getTask(requester, 'task-1'), /denied/);
  assert.throws(() => revoked.enqueueTask(requester, firstInput), /denied/);
});

test('recovery lists durable attempts and checkpoints only for the current task owner', (context) => {
  const path = databaseFile(context);
  const principal = agent('agent-x');
  using store = openBridgeStore(path, trustedAccess());
  store.saveRoute(principal, { conversationId: 'side', profileId: 'profile-a', title: '' });
  store.enqueueTask(principal, {
    taskId: 'one', requestId: 'request', conversationId: 'side', mode: 'manual', inputCount: 0, instruction: 'hello',
    agentOrigin: { sessionId: 'session', notificationTarget: 'target' },
  });
  using rival = openBridgeStore(path, trustedAccess());
  const stale = rival.getTask(principal, 'one');
  const blocked = store.recordTaskCheckpoint(principal, 'one', {
    checkpoint: 'before-create', problemCode: 'needs-login', expectedRevision: stale.checkpointRevision,
  });
  assert.throws(() => rival.recordTaskCheckpoint(principal, 'one', {
    checkpoint: 'stale-clear', problemCode: null, expectedRevision: stale.checkpointRevision,
  }), /conflict/);
  assert.deepEqual(rival.getTask(principal, 'one'), blocked);
  assert.equal(blocked.checkpointRevision, 1);
  const create = { kind: 'create', taskId: 'one' } satisfies Parameters<typeof store.claimAction>[1];
  assert.throws(() => store.claimAction(principal, create, 'worker'), /conflict/);
  store.recordTaskCheckpoint(principal, 'one', { checkpoint: 'before-create', problemCode: null, expectedRevision: blocked.checkpointRevision });
  const claim = store.claimAction(principal, create, 'worker');
  assert.ok(claim.won);
  store.close();

  using restored = openBridgeStore(path, trustedAccess());
  assert.equal(restored.listTasks(principal, 'side')[0].checkpoint, 'before-create');
  assert.equal(restored.getTask(principal, 'one').checkpointRevision, 2);
  assert.deepEqual(restored.listTaskActions(principal, 'one'), [claim.action]);
  using revoked = openBridgeStore(path, trustedAccess({ grantAgentX: false }));
  assert.throws(() => revoked.listTaskActions(principal, 'one'), /denied/);
  assert.throws(() => revoked.claimAction(principal, create, 'worker'), /denied/);
  assert.throws(() => revoked.reconcileAction(principal, claim.action.actionId, 1, 'confirmed', 'observed'), /denied/);
});
