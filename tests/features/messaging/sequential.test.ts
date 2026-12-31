import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openBridgeStore } from '../../../src/database/bridge-store.ts';
import { submitPrompt } from '../../../src/features/messaging/prompt.ts';
import { mirrorMessage, mirrorReplies } from '../../../src/features/messaging/replies.ts';
import { createMessaging } from '../../../src/features/messaging/service.ts';
import type { ChatMessage, ChatSnapshot, MessageIdentity } from '../../../src/muse/main-chat.ts';
import { databaseFile, owner, trustedAccess } from '../../database/fixtures.ts';

test('General observes idle edits and replies, hands off in order, and verifies the retained restart suffix', async t => {
  const path = databaseFile(t);
  const principal = owner('bot-a', { kind: 'main' });
  const access = trustedAccess();
  const notices: string[] = [];
  const deliveries: string[] = [];
  const edits: string[] = [];
  const rows: (MessageIdentity | ChatMessage)[] = Array.from({ length: 40 }, (_, index) => ({
    id: `old-${index}`, turn: `old-turn-${index}`, role: index !== 0 && index !== 4 && (index < 10 || index % 2) ? 'assistant' : 'user',
  }));
  const maySubmit = Promise.withResolvers<void>();
  let submissions = 0;
  let readyReads = 0;
  let firstReadyRead = 0;

  function start(store: ReturnType<typeof openBridgeStore>, targetId: string) {
    const stop = new AbortController();
    const messaging = createMessaging({ store, access, signal: stop.signal,
      report() {}, async notify(text) { notices.push(text); },
      async send(destination, text, change) {
        assert.deepEqual(destination, { kind: 'telegram', botId: principal.botId, chatId: principal.chatId, location: principal.location });
        if (change) {
          assert.deepEqual(change, { kind: 'edit', messageId: '1' });
          edits.push(text);
          return change.messageId;
        }
        deliveries.push(text);
        return String(deliveries.length);
      },
      muse: {
        async prepare() {
          rows.splice(0, Math.max(0, rows.length - 40));
          for (const [index, row] of rows.slice(0, 2).entries()) {
            if (row.role !== 'assistant') break;
            rows[index] = { ...row, turn: `${targetId}-alias-${submissions}-${index}` };
          }
          const snapshot = (): ChatSnapshot => ({ busy: false, messages: rows.map(row => ({ ...row })) });
          return { baseline: { ...snapshot(), documentEpoch: 1 }, targetId,
            async submit(text) {
              await maySubmit.promise;
              const index = ++submissions;
              rows.push({ id: `out-${index}`, turn: `prompt-${index}`, role: 'user', text },
                { id: `reply-${index}`, turn: `reply-turn-${index}`, role: 'assistant', text: `Reply ${index}` });
              if (index === 2) rows.push({ id: 'late-from-first', turn: 'reply-turn-1', role: 'assistant' });
            },
            async read() { return snapshot(); },
            async readReady() {
              if (++readyReads % 2) firstReadyRead = performance.now();
              else assert.ok(performance.now() - firstReadyRead >= 100, 'Ready reads must be separated');
              return snapshot();
            },
            async waitForChange() { assert.fail('A stable delivered observation should release without waiting for a mutation'); },
          };
        },
        async recover() { return assert.fail('Released tasks must not restart a worker'); },
        async disconnect() {},
      } });
    return { messaging, stop, receive: (id: number) => messaging.receive({ principal, updateId: id, messageId: id, text: 'Same text' }) };
  }

  {
    using store = openBridgeStore(path, access);
    const { messaging, receive, stop } = start(store, 'first-target');
    t.after(() => stop.abort());
    await receive(1);
    await receive(2);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /masih sibuk/);
    maySubmit.resolve();
    await messaging.drain();
    const route = store.findTelegramRoute(principal);
    assert.ok(route);
    const [first] = store.listTasks(principal, route.conversationId);
    assert.ok(store.isGeneralSlotReleased(principal, first.taskId));
    const initialReply = rows.at(-1);
    assert.ok(initialReply);
    rows[rows.length - 1] = { ...initialReply, text: 'Edited reply 1' };
    rows.push({ id: 'idle-reply', turn: 'reply-turn-idle', role: 'assistant', text: 'Idle reply' });
    for (let attempt = 0; attempt < 30; attempt++) {
      if (deliveries.length === 2 && store.isGeneralSlotReleased(principal, first.taskId)) break;
      await delay(50);
    }
    assert.deepEqual(edits, ['Edited reply 1']);
    assert.deepEqual(deliveries, ['Reply 1', 'Idle reply']);
    assert.equal(store.listMessageIds(principal, first.taskId).includes('idle-reply'), true);
    await receive(3);
    await messaging.drain();
    assert.deepEqual(deliveries, ['Reply 1', 'Idle reply', 'Reply 2'], JSON.stringify({ notices, submissions }));
    assert.equal(readyReads, 6);
    stop.abort();
    await messaging.drain();
  }
  using reopened = openBridgeStore(path, access);
  const route = reopened.findTelegramRoute(principal);
  assert.ok(route);
  const { messaging, receive, stop } = start(reopened, 'restart-target');
  t.after(() => stop.abort());
  messaging.recoverAtStartup(principal);
  await messaging.drain();
  await receive(2); // The simultaneous rejection stays rejected after release and restart.
  await receive(4);
  await messaging.drain();
  assert.deepEqual(deliveries, ['Reply 1', 'Idle reply', 'Reply 2', 'Reply 3']);
  for (const task of reopened.listTasks(principal, route.conversationId)) {
    assert.equal(task.status, 'running');
    assert.equal(reopened.isGeneralSlotReleased(principal, task.taskId), true);
    assert.ok(reopened.listMessages(principal, task.taskId).slice(1).every(row => row.role === 'conversation'));
  }
  const lastReply = rows.at(-1);
  assert.ok(lastReply);
  rows[rows.length - 1] = { ...lastReply, text: 'Edit immediately before handoff' };
  await receive(40);
  await messaging.drain();
  assert.equal(submissions, 3);
  assert.match(notices.at(-1) ?? '', /belum dikirim/);
  rows[rows.length - 1] = lastReply;
  const [original] = rows.splice(12, 1, { id: 'unexpected', turn: 'unexpected', role: 'assistant' });
  await receive(5);
  await messaging.drain();
  assert.equal(submissions, 3);
  assert.match(notices.at(-1) ?? '', /belum dikirim/);
  rows.splice(rows.findIndex(row => row.id === 'unexpected'), 1, original);
  const anchor = rows.findIndex(row => row.id === 'out-3');
  assert.ok(anchor >= 0);
  rows.splice(anchor, 1, { id: 'foreign-out', turn: 'foreign-turn', role: 'user' });
  await receive(6);
  await messaging.drain();
  assert.equal(submissions, 3);
  stop.abort();
  await messaging.drain();
});

test('two local probes use the real prompt path without consuming an update; a later owner update can send', async t => {
  const path = databaseFile(t);
  const access = trustedAccess();
  using store = openBridgeStore(path, access);
  using rival = openBridgeStore(path, access);
  const principal = owner('bot-a', { kind: 'main' });
  const conversationId = 'general';
  const route = store.saveRoute(principal, { conversationId, profileId: 'profile-a', title: 'General' });
  const input = { conversationId, text: 'Local synthetic probe' };
  assert.throws(() => store.admitGeneralOperatorProbe(principal, input), /denied/);
  const ownerInput = { conversationId, updateId: 1, messageId: 1, text: 'Owner message' };
  const original = store.admitGeneral(principal, ownerInput);
  assert.ok(original.decision === 'accepted');
  assert.equal(rival.admitGeneralOperatorProbe(principal, input).decision, 'busy');
  store.finishTask(principal, original.task.taskId, 'cancelled');
  assert.throws(() => rival.admitGeneralOperatorProbe(owner(), input), /denied/);
  assert.throws(() => rival.admitGeneralOperatorProbe(owner('bot-b', { kind: 'main' }), input), /denied/);
  assert.throws(() => store.enqueueTask(principal, { ...input, taskId: 'operator-probe:fake', requestId: 'fake',
    instruction: 'fake', mode: 'manual', inputCount: 0 }), /conflicts/);

  const rows: ChatMessage[] = [];
  const sent: string[] = [];
  let submits = 0;
  const muse = {
    async prepare() {
      const snapshot = () => ({ messages: rows.slice(), busy: false, documentEpoch: 1 });
      return { baseline: snapshot(), targetId: 'target',
        async submit(text: string) {
          const index = ++submits;
          rows.push({ id: `probe-out-${index}`, turn: `prompt-${index}`, role: 'user', text },
            { id: `probe-reply-${index}`, turn: `answer-${index}`, role: 'assistant', text: `Reply ${index}` });
          if (index === 1) rows.push({ id: 'second-reply', turn: 'other-reply-turn', role: 'assistant', text: 'Second reply' });
        },
        async read() { return snapshot(); }, async readReady() { return snapshot(); },
        async waitForChange() { assert.fail('Expected durable release'); },
      };
    },
    async disconnect() {},
  };
  const send = async (destination: typeof original.task.destination, text: string) => {
    assert.deepEqual(destination, original.task.destination);
    sent.push(text);
    return String(sent.length);
  };
  for (const index of [1, 2, 3]) {
    const admission = index === 3 ? store.admitGeneral(principal, { ...ownerInput, updateId: 2, messageId: 2 }) :
      store.admitGeneralOperatorProbe(principal, input);
    assert.ok(admission.decision === 'accepted');
    const { task } = admission;
    if (index < 3) assert.match(task.requestId, /^operator-probe:[a-f0-9-]{36}$/u);
    assert.equal(rival.admitGeneralOperatorProbe(principal, input).decision, 'busy');
    const context = { store, principal, task, signal: { aborted: false } };
    const accepted = await submitPrompt(context, muse);
    assert.ok(accepted);
    if (index === 1) {
      const answer = rows[1];
      const second = rows[2];
      await mirrorMessage(context, answer, 1, send, 'conversation');
      const { checkpointRevision } = store.getTask(principal, task.taskId);
      assert.throws(() => store.releaseGeneralSlot(principal, task.taskId, { expectedRevision: checkpointRevision,
        targetId: 'target', replies: [answer] }), /conflicts/); // The second eligible answer has no delivery.
      await mirrorMessage(context, second, 2, send, 'conversation');
      assert.throws(() => store.releaseGeneralSlot(principal, task.taskId, { expectedRevision: checkpointRevision,
        targetId: 'target', replies: [answer, { ...second, text: 'Different live text' }] }), /conflicts/);
    }
    await mirrorReplies(context, { ...accepted, live: true }, send);
    assert.equal(store.isGeneralSlotReleased(principal, task.taskId), true);
  }
  assert.deepEqual(sent, ['Reply 1', 'Second reply', 'Reply 2', 'Reply 3']);
  assert.equal(store.admitGeneral(principal, ownerInput).decision, 'duplicate');
  assert.deepEqual(store.listActiveGeneralTasks(principal, route.conversationId), []);
});
