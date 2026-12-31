import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openBridgeStore } from '../../../src/database/bridge-store.ts';
import { submitPrompt } from '../../../src/features/messaging/prompt.ts';
import { recoverGeneralTask, recoverStoredDelivery } from '../../../src/features/messaging/recover.ts';
import { mirrorMessage } from '../../../src/features/messaging/replies.ts';
import type { ChatMessage, MessageIdentity } from '../../../src/muse/main-chat.ts';
import { TelegramRateLimited } from '../../../src/telegram/delivery.ts';
import { owner, trustedAccess } from '../../database/fixtures.ts';

const principal = owner('bot-a', { kind: 'main' });
const seed = { conversationId: 'main', messageId: 1, updateId: 1, text: 'synthetic\n質問' };
const old: MessageIdentity = { id: 'old', turn: 'old-turn', role: 'assistant' };
const outgoing: ChatMessage = { id: 'out', turn: 'turn', role: 'user', text: seed.text };
const answer: ChatMessage = { id: 'answer', turn: 'turn', role: 'assistant', text: `${'a'.repeat(4096)}tail` };

for (const mode of ['definite', 'superseded', 'ambiguous', 'question', 'foreign'] as const) {
  test(`restart holds or resumes only the original General turn: ${mode}`, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'bridge-recovery-'));
    t.after(() => rmSync(directory, { recursive: true }));
    const path = join(directory, 'bridge.sqlite');
    const signal = { aborted: false };
    let submits = 0;
    let observations = 0;
    const afterRestart = [old, outgoing, answer];
    if (mode === 'foreign') afterRestart.push({ ...outgoing, id: 'foreign', turn: 'foreign' });
    const muse = {
      async prepare() {
        return { baseline: { busy: false, messages: [old] }, async submit() { submits++; },
          async read() { return { busy: true, messages: [old, outgoing, answer] }; },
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
      assert.ok(await submitPrompt(context, muse));
      assert.deepEqual(JSON.parse(store.getTask(principal, taskId).checkpoint ?? 'null'),
        { history: [old], outgoingId: outgoing.id, turn: outgoing.turn });
      if (mode === 'question') {
        store.saveMessage(principal, { taskId, museMessageId: answer.id, position: 1, version: 1, role: 'muse', content: 'Continue?' });
        store.activateQuestion(principal, { taskId, museMessageId: answer.id, version: 1, options: [] });
      } else {
        await assert.rejects(mirrorMessage(context, answer, 1, async (_target, text) => {
          sent.push(text);
          if (text !== 'tail') return '5';
          if (mode === 'definite' || mode === 'superseded') throw new TelegramRateLimited(60);
          throw new Error('No receipt');
        }), /Delivery (retry pending|unconfirmed)/);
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
    if (mode === 'definite' || mode === 'superseded') {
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
      assert.equal(retried?.attempt, mode === 'definite' ? 2 : 1);
      assert.equal(retried?.status, mode === 'definite' ? 'confirmed' : 'failed');
    } else if (mode === 'question') {
      await assert.rejects(resume(), /Task held/);
      assert.equal(store.getActiveQuestion(principal, taskId)?.museMessageId, answer.id);
    } else {
      await assert.rejects(resume(), mode === 'foreign' ? /Turn changed/ : /unresolved/);
    }
    assert.equal(submits, 1);
    assert.equal(observations, mode === 'ambiguous' || mode === 'foreign' ? 1 : 0);
    assert.deepEqual(sent, mode === 'question' ? [] : ['a'.repeat(4096), 'tail', ...(mode === 'definite' ? ['tail'] : [])]);
  });
}
