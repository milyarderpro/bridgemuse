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
