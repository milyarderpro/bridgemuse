import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openBridgeStore } from '../../../src/database/bridge-store.ts';
import { submitPrompt } from '../../../src/features/messaging/prompt.ts';
import { mirrorMessage, mirrorReplies } from '../../../src/features/messaging/replies.ts';
import { createMessaging } from '../../../src/features/messaging/service.ts';
import type { ChatObserver } from '../../../src/muse/managed-chat.ts';
import type { ChatMessage, ChatSnapshot, MessageIdentity } from '../../../src/muse/main-chat.ts';
import { databaseFile, owner, trustedAccess } from '../../database/fixtures.ts';

for (const loseReceipt of [false, true]) {
  test(`VS2 marker-only handoff and neutral startup (${loseReceipt ? 'ambiguous receipt' : 'edit and C'})`, { timeout: 8_000 }, async t => {
    const path = databaseFile(t);
    const principal = owner('bot-a', { kind: 'main' });
    const access = trustedAccess();
    const targetId = 'main-tab';
    const documentEpoch = 1000;
    const rows: ChatMessage[] = [];
    const submissions: string[] = [];
    const operations: { text: string; edit?: string; parent?: number }[] = [];
    const notices: string[] = [];
    let hasTaskMarker = true;
    let quietReadyReads = 0;
    let nextReceipt = 20;
    const late = { id: 'late-a', turn: 'answer-b', role: 'assistant', text: 'Unlinked result' } as const;
    const neutralRows = [late, { ...late, id: 'under-a-progress', turn: 'answer-a', text: 'Grouped with A progress' },
      { ...late, id: 'under-a-request', turn: 'request-a', text: 'Grouped with A request' }];

    function start(store: ReturnType<typeof openBridgeStore>) {
      const stop = new AbortController();
      t.after(() => stop.abort());
      function snapshot(messages = rows.slice()): ChatSnapshot {
        return { messages, documentEpoch, busy: false, activity: hasTaskMarker && rows.length ? 'background' : undefined,
          backgroundProgress: hasTaskMarker ? rows.at(-1) : undefined };
      }
      const read: ChatObserver['read'] = async (history, outgoing, following, exclusions) => {
        const messages = rows.map((row, index) => {
          if (index === history.length || (outgoing && following?.some(known => known.id === row.id) &&
              (exclusions?.allowReusedAssistantTurns || !history.some(known => known.turn === row.turn)))) return row;
          const { id, role, turn } = row;
          return { id, role, turn };
        });
        return { ...snapshot(), messages };
      };
      const observer = { targetId, read, readReady(...args: Parameters<typeof read>) {
        if (!hasTaskMarker) quietReadyReads++;
        return read(...args);
      }, async waitForChange() { await delay(10); } };
      const messaging = createMessaging({ store, access, signal: stop.signal, report() {},
        async notify(text) { notices.push(text); },
        async send(_destination, text, change, parent) {
          operations.push({ text, edit: change?.messageId, parent });
          if (loseReceipt && text === late.text) throw new Error('Synthetic lost receipt');
          return change?.messageId ?? String(++nextReceipt);
        },
        muse: {
          async prepare() {
            return { ...observer, baseline: snapshot(), async submit(text) {
              submissions.push(text);
              const request: ChatMessage = { id: `prompt-${text}`, turn: `request-${text}`, role: 'user', text };
              rows.push(request, { id: `reply-${text}`, turn: `answer-${text}`, role: 'assistant', text: `Reply ${text}` });
              if (text === 'c') {
                rows.push({ id: 'looks-like-c', turn: request.turn, role: 'assistant', text: 'No origin for C' },
                  { id: 'proved-c', turn: 'answer-b', role: 'assistant', text: 'Proved C', requestOrigin: request, replyTo: rows[0] });
              }
            } };
          },
          async recover() {
            return { ...observer, async resume() { return { ...observer, baseline: snapshot() }; } };
          },
          async disconnect() {},
        },
      });
      return { messaging, stop, async submit(id: number, text: string) {
        await messaging.receive({ principal, updateId: id, messageId: id, text });
        await messaging.drain();
      } };
    }

    {
      using store = openBridgeStore(path, access);
      const { submit, stop, messaging } = start(store);
      await submit(1, 'a');
      // No transcript mutation: exercise both the idle refresh and the handoff before an idle poll.
      hasTaskMarker = false;
      if (loseReceipt) {
        for (let attempt = 0; attempt < 60 && quietReadyReads < 2; attempt++) await delay(25);
        assert.equal(quietReadyReads, 2);
      }
      await submit(2, 'b');
      assert.deepEqual(submissions, ['a', 'b']);
      assert.deepEqual(notices, []);
      stop.abort();
      await messaging.drain();
    }

    rows.push(...neutralRows); // The first row shares B's answer group, distinct from both requester groups.
    {
      using store = openBridgeStore(path, access);
      const { messaging, stop, submit } = start(store);
      assert.equal(await messaging.prepareToPoll(principal), !loseReceipt);
      const route = store.findTelegramRoute(principal);
      assert.ok(route);
      const [a, b] = store.listTasks(principal, route.conversationId);
      assert.equal(a.status, 'running');
      assert.equal(store.isGeneralSlotReleased(principal, a.taskId), true);
      assert.equal(store.isGeneralSlotReleased(principal, b.taskId), !loseReceipt);
      assert.deepEqual(store.readLateGeneralReplies(principal, b.taskId), []);
      assert.equal(store.listMessages(principal, b.taskId).find(row => row.museMessageId === late.id)?.role, 'conversation');
      if (!loseReceipt) {
        const firstNeutralReceipt = nextReceipt - neutralRows.length + 1;
        rows.splice(-neutralRows.length, neutralRows.length, ...neutralRows.map(row => ({ ...row, text: `Edited: ${row.text}` })));
        for (let attempt = 0; attempt < 60; attempt++) {
          if (operations.filter(operation => operation.edit).length === neutralRows.length && store.isGeneralSlotReleased(principal, b.taskId)) break;
          await delay(25);
        }
        assert.deepEqual(operations.filter(operation => operation.edit), neutralRows.map((row, index) =>
          ({ text: `Edited: ${row.text}`, edit: String(firstNeutralReceipt + index), parent: undefined })));
        const versions = store.listMessages(principal, b.taskId);
        for (const row of neutralRows) {
          assert.deepEqual(versions.filter(saved => saved.museMessageId === row.id).map(saved => saved.role),
            ['conversation', 'conversation']);
        }
        await submit(3, 'c');
        assert.deepEqual(submissions, ['a', 'b', 'c']);
        const c = store.listTasks(principal, route.conversationId)[2];
        assert.deepEqual(store.listMessages(principal, c.taskId).map(row => [row.museMessageId, row.role]),
          [['prompt-c', 'requester'], ['reply-c', 'conversation'], ['looks-like-c', 'conversation'], ['proved-c', 'muse']]);
        assert.deepEqual(operations.slice(-3), [
          { text: 'Reply c', edit: undefined, parent: undefined },
          { text: 'No origin for C', edit: undefined, parent: undefined },
          { text: 'Proved C', edit: undefined, parent: 1 },
        ]);
        assert.equal(store.isGeneralSlotReleased(principal, c.taskId), true);
      }
      stop.abort();
      await messaging.drain();
    }
    using store = openBridgeStore(path, access);
    const { messaging, stop } = start(store);
    assert.equal(await messaging.prepareToPoll(principal), !loseReceipt);
    assert.deepEqual(operations.filter(operation => operation.text === late.text),
      [{ text: late.text, edit: undefined, parent: undefined }]);
    stop.abort();
    await messaging.drain();
  });
}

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
  let recoveries = 0;
  const restartMayRead = Promise.withResolvers<void>();

  function start(store: ReturnType<typeof openBridgeStore>, targetId: string) {
    const stop = new AbortController();
    const messaging = createMessaging({ store, access, signal: stop.signal,
      report() {}, async notify(text) { notices.push(text); },
      async send(destination, text, change) {
        assert.deepEqual(destination, { kind: 'telegram', botId: principal.botId, chatId: principal.chatId, location: principal.location });
        if (change) {
          assert.deepEqual(change, { kind: 'edit', messageId: text === 'Edited reply 1' ? '1' : '4' });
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
              readyReads++;
              return snapshot();
            },
            async waitForChange() { assert.fail('A stable delivered observation should release without waiting for a mutation'); },
          };
        },
        async recover() {
          recoveries++;
          if (targetId === 'restart-target') await restartMayRead.promise;
          const snapshot = () => ({ messages: rows.map(row => ({ ...row })), busy: false, documentEpoch: 2 });
          const reader = { targetId, async read() { return snapshot(); }, async readReady() { return snapshot(); },
            async waitForChange() { assert.fail('unexpected wait'); } };
          return { ...reader, async resume() { return { ...reader, baseline: snapshot() }; } };
        },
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
    assert.equal(readyReads, 7); // Three stable pairs and a fresh handoff check.
    stop.abort();
    await messaging.drain();
  }
  using reopened = openBridgeStore(path, access);
  const route = reopened.findTelegramRoute(principal);
  assert.ok(route);
  const { messaging, receive, stop } = start(reopened, 'restart-target');
  t.after(() => stop.abort());
  let pollingReady = false;
  const startup = messaging.prepareToPoll(principal).then(() => { pollingReady = true; });
  await delay(15);
  assert.equal(pollingReady, false);
  restartMayRead.resolve();
  await startup;
  assert.equal(recoveries, 1);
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
  const third = reopened.listTasks(principal, route.conversationId)[2];
  for (let attempt = 0; attempt < 30; attempt++) {
    if (edits.length === 2 && reopened.isGeneralSlotReleased(principal, third.taskId)) break;
    await delay(50);
  }
  assert.deepEqual(edits, ['Edited reply 1', 'Edit immediately before handoff']);
  assert.ok(reopened.isGeneralSlotReleased(principal, third.taskId));
  await receive(40);
  await receive(41);
  await messaging.drain();
  assert.equal(submissions, 4);
  const [original] = rows.splice(12, 1, { id: 'unexpected', turn: 'unexpected', role: 'assistant' });
  await receive(5);
  await messaging.drain();
  assert.equal(submissions, 4);
  assert.match(notices.at(-1) ?? '', /belum dikirim/);
  rows.splice(rows.findIndex(row => row.id === 'unexpected'), 1, original);
  const anchor = rows.findIndex(row => row.id === 'out-4');
  assert.ok(anchor >= 0);
  rows.splice(anchor, 1, { id: 'foreign-out', turn: 'foreign-turn', role: 'user' });
  await receive(6);
  await messaging.drain();
  assert.equal(submissions, 4);
  stop.abort();
  await messaging.drain();
});

test('idle observation survives repeated errors; startup follows delivered changes across rollover and busy recovery', async t => {
  const path = databaseFile(t);
  const access = trustedAccess();
  const principal = owner('bot-a', { kind: 'main' });
  const rows: ChatMessage[] = Array.from({ length: 40 }, (_, index) => ({
    role: 'assistant', id: `old-${index}`, turn: `turn-${index}`, text: 'previous',
  }));
  const idleFailure = Promise.withResolvers<void>();
  const edits: string[] = [];
  const notices: string[] = [];
  const stages: string[] = [];
  let sent = 0;
  let prompts = 0;
  let failedReads = 0;
  let ready = true;
  let busy = false;
  const busyRead = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  function start(store: ReturnType<typeof openBridgeStore>, targetId: string) {
    const stop = new AbortController();
    t.after(() => stop.abort());
    const snapshot = (): ChatSnapshot => ({ busy, documentEpoch: 1,
      messages: rows.map(row => row.id.startsWith('old-') ? { id: row.id, role: row.role, turn: row.turn } : { ...row }) });
    const reader = { targetId, async read() {
      if (failedReads < 2 && sent) {
        if (++failedReads === 2) idleFailure.resolve();
        throw new Error('transient read');
      }
      return snapshot();
    }, async readReady() { return ready && !busy ? snapshot() : undefined; }, async waitForChange() {
      assert.ok(busy);
      busyRead.resolve();
      await finished.promise;
    } };
    const messaging = createMessaging({ store, access, signal: stop.signal, report() {},
      timing(stage, start) { assert.ok(start <= performance.now()); stages.push(stage); },
      async notify(text) { notices.push(text); }, async send(_, text, change) {
        if (!change) return String(++sent);
        assert.deepEqual(change, { kind: 'edit', messageId: '1' });
        edits.push(text);
        return change.messageId;
      },
      muse: {
        async prepare() { return { ...reader, baseline: snapshot(), async submit(text) {
          prompts++;
          rows.push({ id: `user-${prompts}`, turn: `request-${prompts}`, role: 'user', text },
            { id: `reply-${prompts}`, turn: `answer-${prompts}`, role: 'assistant', text: `response ${prompts}` });
        } }; },
        async recover() { return { ...reader, async resume(text) {
          assert.equal(text, 'synthetic');
          return { ...reader, baseline: snapshot() };
        } }; }, async disconnect() {},
      } });
    return { ...messaging, async close() { stop.abort(); await messaging.drain(); } };
  }
  const input = { principal, updateId: 1, messageId: 1, text: 'synthetic' };
  {
    using store = openBridgeStore(path, access);
    const service = start(store, 'original');
    await service.receive(input);
    await service.drain();
    await Promise.race([idleFailure.promise, delay(2500)]);
    assert.equal(failedReads, 2);
    assert.deepEqual(stages, ['prepared', 'submitted', 'confirmed', 'observed', 'dispatch', 'ack']);
    const route = store.findTelegramRoute(principal);
    assert.ok(route);
    const [task] = store.listTasks(principal, route.conversationId);
    assert.equal(store.isGeneralSlotReleased(principal, task.taskId), true);
    rows[41].text = 'edited during outage';
    for (let attempt = 0; attempt < 60; attempt++) {
      if (edits.length && store.isGeneralSlotReleased(principal, task.taskId)) break;
      await delay(50);
    }
    await service.close();
    assert.deepEqual(edits, ['edited during outage']);
    assert.equal(store.isGeneralSlotReleased(principal, task.taskId), true);
    const restored = start(store, 'original');
    rows[41].text = 'edited while offline';
    restored.recoverAtStartup(principal);
    await restored.drain();
    assert.deepEqual(edits, ['edited during outage', 'edited while offline']);
    rows[41].text = 'edited after normal restart';
    for (let attempt = 0; attempt < 30; attempt++) {
      if (edits.length === 3 && store.isGeneralSlotReleased(principal, task.taskId)) break;
      await delay(50);
    }
    await restored.close();
    assert.equal(edits[2], 'edited after normal restart');
    assert.ok(store.resumeReleasedGeneralSlot(principal, task.taskId));
    const latest = store.getTask(principal, task.taskId);
    store.recordTaskCheckpoint(principal, task.taskId, { expectedRevision: latest.checkpointRevision,
      checkpoint: latest.checkpoint, problemCode: 'observation-held' });
  }
  rows.splice(0, 2);
  rows[0].turn = 'leading-alias';
  using store = openBridgeStore(path, access);
  const route = store.findTelegramRoute(principal);
  assert.ok(route);
  const [task] = store.listTasks(principal, route.conversationId);
  const last = rows[39];
  rows[38].text = 'different request';
  const wrongRequest = start(store, 'replacement');
  wrongRequest.recoverAtStartup(principal);
  await wrongRequest.drain();
  await wrongRequest.close();
  assert.equal(store.isGeneralSlotReleased(principal, task.taskId), false);
  rows[38].text = input.text;
  for (const change of [{ id: 'foreign' }, { turn: 'wrong' }, {}]) {
    ready = Object.keys(change).length > 0;
    rows[39] = { ...last, ...change };
    const blocked = start(store, 'replacement');
    blocked.recoverAtStartup(principal);
    await blocked.drain();
    await blocked.close();
    assert.equal(store.isGeneralSlotReleased(principal, task.taskId), false);
  }
  ready = true;
  busy = true;
  rows[39] = { ...last, text: 'changed before recovery' };
  rows.shift();
  rows.push({ id: 'more', role: 'assistant', turn: 'another', text: 'appended before recovery' });
  // Simulate interruption after persisting the next identity but before saving its body.
  const interrupted = store.getTask(principal, task.taskId);
  assert.ok(interrupted.checkpoint);
  const checkpoint: unknown = JSON.parse(interrupted.checkpoint);
  assert.ok(checkpoint && typeof checkpoint === 'object' && 'observation' in checkpoint);
  const observation = checkpoint.observation;
  assert.ok(observation && typeof observation === 'object' && 'following' in observation && Array.isArray(observation.following));
  observation.following.push({ id: 'more', role: 'assistant', turn: 'another' });
  store.recordTaskCheckpoint(principal, task.taskId, { expectedRevision: interrupted.checkpointRevision,
    checkpoint: JSON.stringify(checkpoint), problemCode: 'observation-held' });
  const service = start(store, 'replacement');
  service.recoverAtStartup(principal);
  await Promise.race([busyRead.promise, delay(2000)]);
  assert.equal(store.isGeneralSlotReleased(principal, task.taskId), false);
  assert.deepEqual([sent, prompts, edits.at(-1)], [2, 1, 'changed before recovery']);
  await service.receive({ ...input, updateId: 11, messageId: 11 });
  assert.equal(prompts, 1);
  assert.equal(notices.length, 1);
  busy = false;
  finished.resolve();
  await service.drain();
  assert.equal(store.isGeneralSlotReleased(principal, task.taskId), true);
  assert.deepEqual([sent, prompts, notices.length], [2, 1, 1]);
  rows[38] = { ...last, text: 'edited after recovery' };
  for (let attempt = 0; attempt < 35; attempt++) {
    if (edits.length === 5 && store.isGeneralSlotReleased(principal, task.taskId)) break;
    await delay(50);
  }
  assert.deepEqual(edits, ['edited during outage', 'edited while offline', 'edited after normal restart',
    'changed before recovery', 'edited after recovery']);
  assert.equal(store.isGeneralSlotReleased(principal, task.taskId), true);
  await service.receive(input);
  await service.receive({ ...input, updateId: 2, messageId: 2 });
  await service.drain();
  await service.close();
  assert.deepEqual([sent, prompts, notices.length], [3, 2, 1]);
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
