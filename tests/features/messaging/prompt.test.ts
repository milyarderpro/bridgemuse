import assert from 'node:assert/strict';
import test from 'node:test';
import { openBridgeStore } from '../../../src/database/bridge-store.ts';
import { submitPrompt } from '../../../src/features/messaging/prompt.ts';
import { owner, trustedAccess } from '../../database/fixtures.ts';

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

test('only the prompt winner submits; lost confirmation remains uncertain without replay', async () => {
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
    async read(): Promise<never> { throw new Error('Lost confirmation'); },
  };
  const muse = { async prepare() { return chat; }, async disconnect() {} };
  await assert.rejects(submitPrompt(context, muse), /unknown/);
  const latest = store.getTask(principal, task.taskId);
  assert.equal(store.listTaskActions(principal, task.taskId)[0].status, 'uncertain');
  assert.equal(await submitPrompt({ ...context, task: latest }, muse), undefined);
  assert.equal(attempts, 1);
  assert.equal(store.listMessages(principal, task.taskId).length, 0);
});
