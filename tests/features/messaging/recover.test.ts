import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openBridgeStore } from '../../../src/database/bridge-store.ts';
import { submitPrompt } from '../../../src/features/messaging/prompt.ts';
import { recoverGeneralTask, recoverStoredDelivery } from '../../../src/features/messaging/recover.ts';
import { mirrorMessage, mirrorReplies } from '../../../src/features/messaging/replies.ts';
import type { ChatMessage, MessageIdentity } from '../../../src/muse/main-chat.ts';
import { TelegramRateLimited } from '../../../src/telegram/delivery.ts';
import { owner, trustedAccess } from '../../database/fixtures.ts';

const principal = owner('bot-a', { kind: 'main' });
const seed = { conversationId: 'main', messageId: 1, updateId: 1, text: 'synthetic\n質問' };
const old: MessageIdentity = { id: 'old', turn: 'old-turn', role: 'assistant' };
const outgoing: ChatMessage = { id: 'out', turn: 'turn', role: 'user', text: seed.text };
const answer: ChatMessage = { id: 'answer', turn: 'turn', role: 'assistant', text: `${'a'.repeat(4096)}tail` };
const unlinked: MessageIdentity = { id: 'unlinked', turn: 'unlinked', role: 'assistant' };

test('legacy recovery accepts its exact saved prefix with an intervening row and excludes old-turn siblings', async () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  store.saveRoute(principal, { conversationId: 'main', profileId: 'profile-a', title: 'General' });
  const previous = store.admitGeneral(principal, { ...seed, updateId: 10, messageId: 10 });
  assert.ok(previous.decision === 'accepted');
  const priorOutgoing = { id: 'prior-out', turn: 'prior-turn', role: 'user' } as const;
  const priorClaim = store.claimAction(principal, { kind: 'prompt', taskId: previous.task.taskId }, 'prior-worker');
  assert.ok(priorClaim.won);
  store.confirmPrompt(principal, { actionId: priorClaim.action.actionId, claimToken: priorClaim.claimToken, outgoingId: priorOutgoing.id }, {
    expectedRevision: 0, problemCode: null, checkpoint: JSON.stringify({ history: [old], outgoingId: priorOutgoing.id,
      turn: priorOutgoing.turn, observation: { targetId: 'retired-target', following: [] } }),
  });
  store.saveMessage(principal, { taskId: previous.task.taskId, museMessageId: 'old-result', position: 1,
    version: 1, content: 'Old result', role: 'muse' });
  store.finishTask(principal, previous.task.taskId, 'completed');

  const current = store.admitGeneral(principal, seed);
  assert.ok(current.decision === 'accepted');
  const { taskId } = current.task;
  const claim = store.claimAction(principal, { kind: 'prompt', taskId }, 'worker');
  assert.ok(claim.won);
  const history: MessageIdentity[] = [old, { id: 'intervening', turn: 'intervening-turn', role: 'assistant' }, priorOutgoing];
  store.confirmPrompt(principal, { actionId: claim.action.actionId, claimToken: claim.claimToken, outgoingId: outgoing.id }, {
    expectedRevision: 0, problemCode: null, checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn }),
  });
  const controller = new AbortController();
  const sent: string[] = [];
  await recoverGeneralTask({ store, principal, task: current.task, signal: controller.signal }, {
    async prepare(): Promise<never> { return assert.fail('No prompt replay'); },
    async recover() {
      return { targetId: 'current-target', async read(prefix: MessageIdentity[]) {
        assert.deepEqual(prefix, history);
        return { busy: false, messages: [...history, outgoing,
          { ...answer, id: 'fresh-sibling', turn: 'reassigned-old-turn' },
          { ...answer, id: 'old-result', turn: 'reassigned-old-turn' }, { ...answer, text: 'Linked result' }] };
      }, async waitForChange() { controller.abort(); } };
    },
    async disconnect() {},
  }, async (_, text) => { sent.push(text); return '12'; });
  assert.deepEqual(sent, ['Linked result']);
  assert.deepEqual(store.listMessages(principal, taskId).map(row => [row.museMessageId, row.role]),
    [[outgoing.id, 'requester'], [answer.id, 'muse']]);
});

test('retrying a rejected reply restores the original chat without another prompt or delivery', async t => {
  using store = openBridgeStore(':memory:', trustedAccess());
  store.saveRoute(principal, { conversationId: 'main', profileId: 'profile-a', title: 'General' });
  const admission = store.admitGeneral(principal, seed);
  assert.ok(admission.decision === 'accepted');
  const { task } = admission;
  const context = { store, principal, task, signal: new AbortController().signal };
  const reply = { ...answer, text: 'One stored reply' };
  const baseline = { messages: [old], busy: false, documentEpoch: 1 };
  const full = { ...baseline, messages: [old, outgoing, reply] };
  const reader = { targetId: 'original-target', async read() { return full; }, async readReady() { return full; },
    async waitForChange() { assert.fail('Expected a stable observation'); } };
  let submissions = 0;
  const accepted = await submitPrompt(context, { async prepare() { return { ...reader, baseline,
    async submit() { submissions++; } }; }, async disconnect() {} });
  assert.ok(accepted);
  await assert.rejects(mirrorMessage(context, reply, 1, async () => { throw new TelegramRateLimited(1); }), /retry pending/);
  const failed = store.listTaskActions(principal, task.taskId).find(a => a.status === 'failed');
  assert.ok(failed?.evidence);
  t.mock.timers.enable({ apis: ['Date'], now: Number(failed.evidence.split('.')[1]) });
  let retries = 0;
  let observers = 0;
  await recoverGeneralTask(context, {
    async prepare(): Promise<never> { return assert.fail('No prompt replay'); },
    async recover() { return { ...reader, async resume() { return { ...reader, baseline: full }; } }; },
    async disconnect() {},
  }, async (_destination, text) => { assert.equal(text, reply.text); retries++; return '17'; }, () => { observers++; });
  assert.deepEqual([submissions, retries, observers], [1, 1, 1]);
  assert.ok(store.isGeneralSlotReleased(principal, task.taskId));
  assert.deepEqual(store.listTaskActions(principal, task.taskId).map(a => [a.kind, a.status, a.attempt]),
    [['prompt', 'confirmed', 1], ['delivery', 'confirmed', 2]]);
});

for (const restart of [false, true]) {
  test(`stored retry continues later saved replies in order (restart: ${restart})`, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'bridge-recovery-'));
    t.after(() => rmSync(directory, { recursive: true }));
    const path = join(directory, 'bridge.sqlite');
    const first = { ...answer, text: 'First reply' };
    const correction = { ...first, text: 'Corrected first reply' };
    const later = { ...answer, id: 'later', text: 'Later reply' };
    const controller = new AbortController();
    const calls: string[] = [];
    let taskId: string;
    const muse = {
      async prepare() {
        return { baseline: { messages: [], busy: false }, async submit() {},
          async read() { return { messages: [outgoing, first, later], busy: true }; }, async waitForChange() {} };
      },
      async recover(): Promise<never> { return assert.fail('Stored delivery must not read Muse'); },
      async disconnect() {},
    };
    {
      using store = openBridgeStore(path, trustedAccess());
      store.saveRoute(principal, { conversationId: 'main', profileId: 'profile-a', title: 'General' });
      const admitted = store.admitGeneral(principal, seed);
      assert.ok(admitted.decision === 'accepted');
      const { task } = admitted;
      taskId = task.taskId;
      const context = { store, principal, task, signal: controller.signal };
      const accepted = await submitPrompt(context, muse);
      assert.ok(accepted);
      let reads = 0;
      await assert.rejects(mirrorReplies(context, { ...accepted, chat: {
        async read() { return { messages: [outgoing, correction, later], busy: true }; },
        async waitForChange() { if (++reads === 2) throw new Error('Observation interrupted'); },
      } }, async (_, text) => {
        calls.push(text);
        if (text === first.text) return '10';
        throw new TelegramRateLimited(1);
      }), /Observation interrupted/);
      assert.deepEqual(calls, [first.text, later.text, correction.text]);
      const failed = store.listTaskActions(principal, taskId).filter(action => action.status === 'failed');
      assert.equal(failed.length, 2);
      t.mock.timers.enable({ apis: ['Date'], now: Math.max(...failed.map(action => Number(action.evidence?.split('.')[1]))) });
      await recoverGeneralTask(context, muse, async (destination, text, change) => {
        assert.deepEqual(destination, task.destination);
        calls.push(text);
        if (text === correction.text) {
          assert.deepEqual(change, { kind: 'edit', messageId: '10' });
          if (restart) controller.abort();
          return '10';
        }
        assert.equal(change, undefined);
        return '11';
      });
    }
    using store = openBridgeStore(path, trustedAccess());
    const task = store.getTask(principal, taskId);
    if (restart) {
      assert.deepEqual(calls, [first.text, later.text, correction.text, correction.text]);
      await recoverGeneralTask({ store, principal, task, signal: { aborted: false } }, muse, async (destination, text, change) => {
        assert.deepEqual(destination, task.destination);
        assert.equal(change, undefined);
        calls.push(text);
        return '11';
      });
    }
    assert.deepEqual(calls, [first.text, later.text, correction.text, correction.text, later.text]);
    assert.deepEqual(store.listTaskActions(principal, taskId).filter(action => action.attempt === 2)
      .map(action => [action.status, action.evidence]), [['confirmed', '11'], ['confirmed', '10']]);
  });
}

for (const interrupted of [false, true]) {
  test(`multipart retry continues saved suffix without resending its prefix (interrupted: ${interrupted})`, async t => {
    using store = openBridgeStore(':memory:', trustedAccess());
    store.saveRoute(principal, { conversationId: 'main', profileId: 'profile-a', title: 'General' });
    const admitted = store.admitGeneral(principal, seed);
    assert.ok(admitted.decision === 'accepted');
    const { task } = admitted;
    const controller = new AbortController();
    const context = { store, principal, task, signal: controller.signal };
    await submitPrompt(context, {
      async prepare() { return { baseline: { busy: false, messages: [] }, async submit() {},
        async read() { return { busy: false, messages: [outgoing] }; }, async waitForChange() {} }; },
      async disconnect() {},
    });
    const prefix = 'a'.repeat(4096);
    const middle = 'b'.repeat(4096);
    const attempts: string[] = [];
    await assert.rejects(mirrorMessage(context, { ...answer, text: prefix + middle + 'tail' }, 1, async (_, text) => {
      attempts.push(text);
      if (text === prefix) return '10';
      throw new TelegramRateLimited(1);
    }), /retry pending/);
    const failed = store.listTaskActions(principal, task.taskId).find(action => action.status === 'failed');
    assert.ok(failed);
    t.mock.timers.enable({ apis: ['Date'], now: Number(failed.evidence?.split('.')[1]) });
    assert.equal(await recoverStoredDelivery(context, async (destination, text) => {
      assert.deepEqual(destination, task.destination);
      attempts.push(text);
      if (interrupted) controller.abort();
      return text === middle ? '11' : '12';
    }), true);
    if (interrupted) {
      assert.deepEqual(attempts, [prefix, middle, middle]);
      assert.equal(await recoverStoredDelivery({ ...context, signal: { aborted: false } }, async (destination, text) => {
        assert.deepEqual(destination, task.destination);
        attempts.push(text);
        return '12';
      }), true);
    }
    assert.deepEqual(attempts, [prefix, middle, middle, 'tail']);
    assert.equal(await recoverStoredDelivery({ ...context, signal: { aborted: false } }, async () => {
      return assert.fail('Confirmed parts cannot be replayed');
    }), false);
  });
}

for (const mode of ['definite', 'superseded', 'ambiguous', 'question', 'foreign', 'held-retry'] as const) {
  test(`restart holds or resumes only the original General turn: ${mode}`, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'bridge-recovery-'));
    t.after(() => rmSync(directory, { recursive: true }));
    const path = join(directory, 'bridge.sqlite');
    const signal = { aborted: false };
    let submits = 0;
    let observations = 0;
    const initial = [old, outgoing, answer];
    const canRetry = mode === 'definite' || mode === 'superseded' || mode === 'held-retry';
    const afterRestart = [...initial];
    if (mode === 'foreign') afterRestart.push({ ...outgoing, id: 'foreign', turn: 'foreign' });
    const muse = {
      async prepare() {
        return { baseline: { busy: false, messages: [old] }, async submit() { submits++; },
          async read() { return { busy: true, messages: initial }; },
          async waitForChange() { throw new Error('Unexpected wait'); } };
      },
      async recover() {
        observations++;
        return {
          async read(history: MessageIdentity[], confirmed?: MessageIdentity) {
            assert.deepEqual(history, [old]);
            assert.deepEqual(confirmed, { id: outgoing.id, turn: outgoing.turn, role: 'user' });
            return { busy: true, messages: afterRestart };
          },
          async waitForChange() { signal.aborted = true; },
        };
      },
      async disconnect() {},
    };
    const sent: string[] = [];
    let taskId: string;
    {
      using store = openBridgeStore(path, trustedAccess());
      store.saveRoute(principal, { conversationId: 'main', profileId: 'profile-a', title: 'General' });
      const admitted = store.admitGeneral(principal, seed);
      assert.equal(admitted.decision, 'accepted');
      if (admitted.decision !== 'accepted') throw new Error('Admission failed');
      taskId = admitted.task.taskId;
      const context = { store, principal, task: admitted.task, signal };
      const accepted = await submitPrompt(context, muse);
      assert.ok(accepted);
      assert.deepEqual(JSON.parse(store.getTask(principal, taskId).checkpoint ?? 'null'),
        { history: [old], outgoingId: outgoing.id, turn: outgoing.turn });
      if (mode === 'question') {
        store.saveMessage(principal, { taskId, museMessageId: answer.id, position: 1, version: 1, role: 'muse', content: 'Continue?' });
        store.activateQuestion(principal, { taskId, museMessageId: answer.id, version: 1, options: [] });
      } else if (mode !== 'foreign') {
        await assert.rejects(mirrorMessage(context, answer, 1, async (_target, text) => {
          sent.push(text);
          if (text !== 'tail') return '5';
          if (canRetry) throw new TelegramRateLimited(60);
          throw new Error('No receipt');
        }), /Delivery (retry pending|unconfirmed)/);
      }
      if (mode === 'held-retry') {
        await assert.rejects(mirrorReplies(context, { ...accepted,
          snapshot: { busy: false, messages: [...initial, unlinked] } }, async () => assert.fail('Unexpected delivery')),
        /Turn changed/);
        assert.equal(store.getTask(principal, taskId).problemCode, 'reply-provenance-held');
      }
    }
    using store = openBridgeStore(path, trustedAccess());
    const task = store.getTask(principal, taskId);
    const resume = () => recoverGeneralTask({ store, principal, task, signal }, muse, async (destination, text) => {
      assert.deepEqual(destination, task.destination);
      sent.push(text);
      return '6';
    });
    // The durable update decision is independent of the new executor.
    assert.deepEqual(store.admitGeneral(principal, seed), { decision: 'duplicate' });
    if (canRetry) {
      using deniedStore = openBridgeStore(path, trustedAccess({ accountA: 'other-account' }));
      await assert.rejects(recoverStoredDelivery({ store: deniedStore, principal, task, signal }, async () => {
        assert.fail('Unauthorized retry');
      }));
      const controller = new AbortController();
      const stopping = recoverStoredDelivery({ store, principal, task, signal: controller.signal }, async () => {
        assert.fail('Retry before the deadline');
      });
      controller.abort();
      await stopping;
      assert.equal(store.listTaskActions(principal, taskId).at(-1)?.attempt, 1);

      const action = store.listTaskActions(principal, taskId).at(-1);
      const due = Number(action?.evidence?.split('.')[1]);
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: due - 59_000 });
      const work = resume();
      t.mock.timers.tick(58_999);
      assert.deepEqual(sent, ['a'.repeat(4096), 'tail']);
      if (mode === 'superseded') {
        await mirrorMessage({ store, principal, task, signal }, { ...answer, text: 'new' }, 1, async (_target, text, change) => {
          assert.equal(text, 'new');
          assert.equal(change?.messageId, '5');
          return '5';
        });
      }
      t.mock.timers.tick(1);
      await work;
      const retried = action && store.getAction(principal, action.actionId);
      assert.equal(retried?.attempt, mode === 'superseded' ? 1 : 2);
      assert.equal(retried?.status, mode === 'superseded' ? 'failed' : 'confirmed');
    } else if (mode === 'question') {
      await assert.rejects(resume(), /Task held/);
      assert.equal(store.getActiveQuestion(principal, taskId)?.museMessageId, answer.id);
    } else {
      await assert.rejects(resume(), mode === 'foreign' ? /Turn changed/ : /Task held/);
    }
    assert.equal(submits, 1);
    assert.equal(observations, mode === 'foreign' ? 1 : 0);
    assert.deepEqual(sent, mode === 'question' || mode === 'foreign' ? [] :
      ['a'.repeat(4096), 'tail', ...(canRetry && mode !== 'superseded' ? ['tail'] : [])]);
  });
}

for (const firstRead of [true, false]) {
  test(`restart refuses the same unlinked reply after a turn relabel (${firstRead ? 'initial' : 'during observation'})`, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'bridge-recovery-'));
    t.after(() => rmSync(directory, { recursive: true }));
    const path = join(directory, 'bridge.sqlite');
    const signal = { aborted: false };
    let submissions = 0;
    let reads = 0;
    let recoveryOpens = 0;
    const chat = {
      baseline: { busy: false, messages: [old] },
      async submit() { submissions++; },
      async read() {
        if (reads++ === 0 && !firstRead) return { busy: true, messages: [old, outgoing] };
        if (!firstRead) signal.aborted = true; // Shutdown while the first unlinked observation is in flight.
        return { busy: false, messages: [old, outgoing, unlinked] };
      },
      async waitForChange() {},
    };
    const relabeled: ChatMessage = { ...unlinked, turn: outgoing.turn,
      get text(): string { return assert.fail('Read relabeled reply body'); } };
    const muse = {
      async prepare() { return chat; },
      async recover() {
        recoveryOpens++;
        return { async read() { return { busy: false, messages: [old, outgoing, relabeled] }; }, async waitForChange() {} };
      },
      async disconnect() {},
    };
    const send = async () => assert.fail('Unexpected delivery or receipt');
    let taskId: string;
    {
      using store = openBridgeStore(path, trustedAccess());
      store.saveRoute(principal, { conversationId: 'main', profileId: 'profile-a', title: 'General' });
      const admitted = store.admitGeneral(principal, seed);
      assert.ok(admitted.decision === 'accepted');
      taskId = admitted.task.taskId;
      const context = { store, principal, task: admitted.task, signal };
      const accepted = await submitPrompt(context, muse);
      assert.ok(accepted);
      // Initial hold must survive a restart even if reply observation has not started yet.
      if (!firstRead) await assert.rejects(mirrorReplies(context, accepted, send), /Turn changed/);
      assert.equal(store.getTask(principal, taskId).problemCode, 'reply-provenance-held');
    }
    using store = openBridgeStore(path, trustedAccess());
    const task = store.getTask(principal, taskId);
    const restarted = { store, principal, task, signal: { aborted: false } };
    assert.deepEqual(store.admitGeneral(principal, seed), { decision: 'duplicate' });
    await assert.rejects(recoverGeneralTask(restarted, muse, send), /Reply provenance held/);
    assert.equal(recoveryOpens, 0);
    assert.equal(submissions, 1);
    assert.deepEqual(store.listDeliveries(principal, taskId), []);
    assert.deepEqual(store.listMessages(principal, taskId).map(row => row.museMessageId), [outgoing.id]);
    assert.deepEqual(store.listTaskActions(principal, taskId).map(({ kind, status, evidence }) => ({ kind, status, evidence })),
      [{ kind: 'prompt', status: 'confirmed', evidence: outgoing.id }]);
  });
}
