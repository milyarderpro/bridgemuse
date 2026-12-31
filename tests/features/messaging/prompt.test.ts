import assert from 'node:assert/strict';
import test from 'node:test';
import { openBridgeStore } from '../../../src/database/bridge-store.ts';
import { submitPrompt } from '../../../src/features/messaging/prompt.ts';
import { WorkspaceBlocked } from '../../../src/muse/main-chat.ts';
import { owner, trustedAccess } from '../../database/fixtures.ts';

test('an idle workspace that cannot wake stops before claiming or submitting the prompt', async () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const principal = owner('bot-a', { kind: 'main' });
  store.saveRoute(principal, { conversationId: 'general', profileId: 'profile-a', title: 'General' });
  const admitted = store.admitGeneral(principal, { conversationId: 'general', updateId: 1, messageId: 1, text: 'sample' });
  assert.ok(admitted.decision === 'accepted');
  const { task } = admitted;
  const chat = { baseline: { messages: [], busy: false, documentEpoch: 1 },
    async wakeIfIdle() { throw new Error('Muse idle'); }, async submit() { assert.fail('Unexpected submission'); },
    async read() { return assert.fail('No prompt to read'); }, async waitForChange() {} };
  await assert.rejects(submitPrompt({ store, principal, task, signal: { aborted: false } },
    { async prepare() { return chat; }, async disconnect() {} }), /Muse idle/);
  assert.deepEqual(store.listTaskActions(principal, task.taskId), []);
  assert.equal(store.getTask(principal, task.taskId).checkpoint, null);
});

test('a provisional UUID is never bound as the delivered prompt when Muse replaces it', async () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const principal = owner('bot-a', { kind: 'main' });
  store.saveRoute(principal, { conversationId: 'general', profileId: 'profile-a', title: 'General' });
  const admitted = store.admitGeneral(principal, { conversationId: 'general', updateId: 1, messageId: 1, text: 'sample' });
  assert.ok(admitted.decision === 'accepted');
  const { task } = admitted;
  let submits = 0;
  let reads = 0;
  const chat = { targetId: 'test', baseline: { messages: [], busy: false, documentEpoch: 1 },
    async submit() { submits++; }, async waitForChange() {}, async read() {
      const id = ++reads < 3 ? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' : 'bbbbbbbb-bbbb-4bbb-9bbb-bbbbbbbbbbbb';
      return { busy: true, messages: [{ id, turn: id, role: 'user' as const, text: task.instruction }] };
    } };
  const result = await submitPrompt({ store, principal, task, signal: { aborted: false } },
    { async prepare() { return chat; }, async disconnect() {} });
  assert.equal(submits, 1);
  assert.equal(result?.outgoing.id, 'bbbbbbbb-bbbb-4bbb-9bbb-bbbbbbbbbbbb');
  assert.equal(store.listTaskActions(principal, task.taskId)[0].evidence, result?.outgoing.id);
});

for (const mode of ['hydrates', 'different identity', 'control lost'] as const) {
  test(`outgoing hydration re-observes one dispatched prompt (${mode})`, async () => {
    using store = openBridgeStore(':memory:', trustedAccess());
    const principal = owner('bot-a', { kind: 'main' });
    store.saveRoute(principal, { conversationId: 'general', profileId: 'profile-a', title: 'General' });
    const admitted = store.admitGeneral(principal, { conversationId: 'general', updateId: 1, messageId: 1, text: 'sample' });
    assert.ok(admitted.decision === 'accepted');
    const { task } = admitted;
    const outgoing = { id: 'outgoing', turn: 'new-turn', role: 'user' } as const;
    let submits = 0;
    let reads = 0;
    const chat = {
      targetId: 'same-target', baseline: { busy: false, documentEpoch: 1, messages: [] },
      async submit() { submits++; }, async waitForChange() {},
      async read(_history: unknown, pending?: typeof outgoing | { id: string; turn: string; role: string }) {
        if (++reads === 1) return { busy: true, pendingOutgoing: true as const, messages: [outgoing] };
        assert.deepEqual(pending, outgoing);
        if (mode === 'control lost') throw new WorkspaceBlocked('control-unavailable', 'Synthetic control loss');
        return { busy: true, messages: [{ ...outgoing, id: mode === 'hydrates' ? outgoing.id : 'different', text: task.instruction }] };
      },
    };
    const submitted = submitPrompt({ principal, store, task, signal: { aborted: false } },
      { async prepare() { return chat; }, async disconnect() {} });
    if (mode === 'hydrates') assert.ok(await submitted);
    else await assert.rejects(submitted, /Prompt unconfirmed|Prompt outcome unknown/);
    assert.equal(submits, 1);
    assert.equal(reads, 2);
    assert.equal(store.listTaskActions(principal, task.taskId)[0].status, mode === 'hydrates' ? 'confirmed' : 'uncertain');
  });
}

test('identical history, ambiguous new turns and duplicate outgoing IDs never confirm the prompt', async () => {
  const old = { id: 'old', turn: 'first', role: 'user', text: 'sample' } as const;
  const current = { ...old, id: 'new', turn: 'second' };
  const unrelated = { id: 'late', turn: 'first', role: 'assistant' } as const;
  for (const messages of [[old, unrelated, current], [old, { ...current, turn: 'first' }], [old, current, current], [old, current,
    { ...current, id: 'other', turn: 'third' }], [current], [old, { ...current, text: 'different' }]]) {
    using store = openBridgeStore(':memory:', trustedAccess());
    const principal = owner('bot-a', { kind: 'main' });
    store.saveRoute(principal, { conversationId: 'general', profileId: 'profile-a', title: 'General' });
    const accepted = store.admitGeneral(principal, { conversationId: 'general', updateId: 1, messageId: 1, text: 'sample' });
    assert.ok(accepted.decision === 'accepted');
    const { task } = accepted;
    const context = { principal, store, task, signal: { aborted: false } };
    const chat = { baseline: { busy: false, messages: [old] }, async submit() {},
      async read() { return { busy: true, messages }; }, async waitForChange() {} };
    await assert.rejects(submitPrompt(context, { async prepare() { return chat; }, async disconnect() {} }));
    assert.equal(store.listTaskActions(principal, task.taskId)[0].status, 'uncertain');
    assert.deepEqual(store.listMessages(principal, task.taskId), []);
  }
});

for (const afterSend of [new Error('Lost confirmation'), new WorkspaceBlocked('muse-login-required', 'Logout after Send')]) {
  test(`only the prompt winner submits; ${afterSend.message} remains uncertain without replay`, async () => {
    using store = openBridgeStore(':memory:', trustedAccess());
    const principal = owner('bot-a', { kind: 'main' });
    store.saveRoute(principal, { conversationId: 'general', profileId: 'profile-a', title: 'General' });
    const accepted = store.admitGeneral(principal, { conversationId: 'general', updateId: 1, messageId: 1, text: 'sample' });
    assert.ok(accepted.decision === 'accepted');
    const { task } = accepted;
    const context = { principal, store, task, signal: { aborted: false } };
    let attempts = 0;
    const chat = {
      baseline: { busy: false, messages: [] },
      async waitForChange() {},
      async submit() {
        assert.equal(store.listTaskActions(principal, task.taskId)[0].status, 'claimed');
        assert.ok(store.getTask(principal, task.taskId).checkpoint);
        attempts++;
      },
      async read(): Promise<never> { throw afterSend; },
    };
    const muse = { async prepare() { return chat; }, async disconnect() {} };
    await assert.rejects(submitPrompt(context, muse), afterSend instanceof WorkspaceBlocked ? /Logout after Send/ : /unknown/);
    const latest = store.getTask(principal, task.taskId);
    assert.equal(store.listTaskActions(principal, task.taskId)[0].status, 'uncertain');
    assert.equal(await submitPrompt({ ...context, task: latest }, muse), undefined);
    assert.equal(attempts, 1);
    assert.equal(store.listMessages(principal, task.taskId).length, 0);
  });
}

test('outgoing mapping and checkpoint roll back when the prompt receipt is rejected', () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const principal = owner('bot-a', { kind: 'main' });
  store.saveRoute(principal, { conversationId: 'general', profileId: 'profile-a', title: 'General' });
  const admitted = store.admitGeneral(principal, { conversationId: 'general', updateId: 1, messageId: 1, text: 'sample' });
  assert.ok(admitted.decision === 'accepted');
  const { taskId } = admitted.task;
  const claim = store.claimAction(principal, { kind: 'prompt', taskId }, 'original-worker');
  assert.ok(claim.won);
  const receipt = { actionId: claim.action.actionId, outgoingId: 'out' };
  const checkpoint = { expectedRevision: 0, checkpoint: '{"history":[],"outgoingId":"out","turn":"turn"}', problemCode: null };
  assert.throws(() => store.confirmPrompt(principal, { ...receipt, claimToken: 'wrong-token' }, checkpoint), /conflicts/);
  assert.deepEqual(store.listMessages(principal, taskId), []);
  assert.equal(store.getTask(principal, taskId).checkpointRevision, 0);
  assert.equal(store.getAction(principal, receipt.actionId).status, 'claimed');
  store.confirmPrompt(principal, { ...receipt, claimToken: claim.claimToken }, checkpoint);
  assert.equal(store.listMessages(principal, taskId)[0].museMessageId, 'out');
  assert.equal(store.getTask(principal, taskId).checkpoint, checkpoint.checkpoint);
  assert.equal(store.getTask(principal, taskId).status, 'running');
  assert.equal(store.getAction(principal, receipt.actionId).evidence, 'out');
});

for (const missing of ['history', 'observation'] as const) {
  test(`a lost earlier checkpoint ${missing} blocks Send before a fresh-ID late row can be mistaken for new text`, async () => {
    using store = openBridgeStore(':memory:', trustedAccess());
    const principal = owner('bot-a', { kind: 'main' });
    const conversationId = 'general';
    store.saveRoute(principal, { conversationId, profileId: 'profile-a', title: 'General' });
    const earlier = store.admitGeneral(principal, { conversationId, updateId: 1, messageId: 1, text: 'earlier' });
    assert.ok(earlier.decision === 'accepted');
    const taskId = earlier.task.taskId;
    const claim = store.claimAction(principal, { kind: 'prompt', taskId }, 'earlier-worker');
    assert.ok(claim.won);
    const outgoing = { id: 'earlier-out', turn: 'earlier-turn', role: 'user' } as const;
    const missingRow = { id: 'missing-older-row', turn: 'remembered-turn', role: 'assistant' } as const;
    const targetId = 'target';
    store.confirmPrompt(principal, { actionId: claim.action.actionId, claimToken: claim.claimToken, outgoingId: outgoing.id }, {
      expectedRevision: 0, problemCode: null, checkpoint: JSON.stringify({ outgoingId: outgoing.id, turn: outgoing.turn,
        history: missing === 'history' ? [missingRow] : [],
        observation: { targetId, following: missing === 'observation' ? [missingRow] : [] } }),
    });
    store.finishTask(principal, taskId, 'cancelled');
    const current = store.admitGeneral(principal, { conversationId, updateId: 2, messageId: 2, text: 'next' });
    assert.ok(current.decision === 'accepted');
    const chat = { targetId, baseline: { busy: false, documentEpoch: 1, messages: [outgoing] },
      async submit() { assert.fail('Send with missing checkpoint identities'); },
      async read() {
        return { busy: false, messages: [outgoing, { id: 'next-out', turn: 'next-turn', role: 'user' as const, text: 'next' },
          { ...missingRow, id: 'late-with-fresh-id', text: 'Earlier delivery' }] };
      },
      async waitForChange() {},
    };
    await assert.rejects(submitPrompt({ store, principal, task: current.task, signal: { aborted: false } },
      { async prepare() { return chat; }, async disconnect() {} }), /known-history-unverified/);
    assert.deepEqual(store.listTaskActions(principal, current.task.taskId), []);
  });
}
