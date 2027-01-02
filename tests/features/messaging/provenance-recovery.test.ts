import assert from 'node:assert/strict';
import test from 'node:test';
import { openBridgeStore } from '../../../src/database/bridge-store.ts';
import { sameIdentity } from '../../../src/database/general-checkpoint.ts';
import { REPLY_PROVENANCE_HELD } from '../../../src/database/tasks.ts';
import { createMessaging } from '../../../src/features/messaging/service.ts';
import { ConversationAppendedBeforeSend, type ChatMessage, type ChatSnapshot, type MainChat, type MessageIdentity } from '../../../src/muse/main-chat.ts';
import { databaseFile, owner, trustedAccess } from '../../database/fixtures.ts';

for (const mode of ['verified', 'idle append', 'expanded idle append', 'expanded history moves to tail after reopen',
  'append at Send', 'leading relabel at Send', 'interior relabel at Send',
  'rollover after reopen', 'target changed', 'row changed', 'late body edit',
  'changed after release', 'unknown user', 'unknown body', 'unconfirmed', 'ambiguous delivery', 'live late rows'] as const) {
  // Replaying the rollover window after reopening performs many durable SQLite commits.
  const timeoutMs = mode === 'rollover after reopen' ? 30_000 : 6_000;
  test(`General refreshes the held conversation and preserves the next input (${mode})`, { timeout: timeoutMs }, async t => {
    const path = databaseFile(t);
    const access = trustedAccess();
    const principal = owner('bot-a', { kind: 'main' });
    const conversationId = 'general';
    const targetId = 'original-target';
    const history = Array.from({ length: 46 }, (_, index): MessageIdentity => ({
      id: `old-${index}`, turn: index >= 11 && index <= 13 ? 'leading-turn' : `old-turn-${index}`,
      role: index % 2 || (index >= 10 && index <= 13) ? 'assistant' : 'user',
    }));
    const outgoing: ChatMessage = { id: 'outgoing', turn: 'request-turn', role: 'user', text: 'First prompt' };
    const answer: ChatMessage = { id: 'answer', turn: 'conversation-turn', role: 'assistant', text: '0123456789' };
    const lateText: ChatMessage = { ...answer, id: 'late-text', text: 'x'.repeat(453) };
    // The final row is a widget; the managed reader exposes only its identity.
    const widget: MessageIdentity = { id: 'widget', turn: answer.turn, role: 'assistant' };
    const following = (mode === 'live late rows' ? [answer] : [answer, lateText, widget]).map(({ id, turn, role }) => ({ id, turn, role }));
    let originalTaskId: string;
    {
      using store = openBridgeStore(path, access);
      store.saveRoute(principal, { conversationId, profileId: 'profile-a', title: 'General' });
      const admitted = store.admitGeneral(principal, { conversationId, updateId: 1, messageId: 1, text: outgoing.text });
      assert.equal(admitted.decision, 'accepted');
      originalTaskId = admitted.task.taskId;
      const prompt = store.claimAction(principal, { kind: 'prompt', taskId: originalTaskId }, 'seed');
      assert.ok(prompt.won);
      store.confirmPrompt(principal, { actionId: prompt.action.actionId, claimToken: prompt.claimToken, outgoingId: outgoing.id }, {
        expectedRevision: 0, problemCode: null, checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn,
          observation: { targetId, following } }),
      });
      store.saveMessage(principal, { taskId: originalTaskId, museMessageId: answer.id, role: 'conversation', position: 1,
        version: 1, content: answer.text });
      const delivery = store.prepareDelivery(principal, { taskId: originalTaskId, deliveryId: 'original-delivery',
        source: { kind: 'conversation-message', museMessageId: answer.id }, version: 1, part: 0,
        telegramTextPart: { kind: 'send', text: answer.text } });
      const claim = store.claimAction(principal, { kind: 'delivery', deliveryId: delivery.deliveryId }, 'seed');
      assert.ok(claim.won);
      store.recordOutcome(principal, claim.action.actionId, claim.claimToken, mode === 'unconfirmed' ? 'uncertain' : 'confirmed', '2');
      if (mode === 'live late rows') {
        store.releaseGeneralSlot(principal, originalTaskId, { expectedRevision: 1, targetId, replies: [answer] });
      } else store.holdGeneralObservation(principal, originalTaskId, REPLY_PROVENANCE_HELD);
    }

    using store = openBridgeStore(path, access);
    const prior = store.readTaskRecoverySnapshot(principal, originalTaskId);
    const priorMessages = store.listMessages(principal, originalTaskId);
    const priorDeliveries = store.listDeliveries(principal, originalTaskId);
    const complete: (MessageIdentity | ChatMessage)[] = [...history, outgoing, answer, lateText, widget];
    const rows = complete.slice(-40);
    const revealed = { ...answer, id: 'revealed', text: 'Previously hidden history' };
    const movesRevealedRow = mode === 'expanded history moves to tail after reopen';
    if (mode === 'row changed') rows[39] = { ...widget, id: 'different-widget' };
    const stop = new AbortController();
    const readyRead = Promise.withResolvers<void>();
    const mayFinish = Promise.withResolvers<void>();
    const idleReading = Promise.withResolvers<void>();
    const finishIdleRead = Promise.withResolvers<void>();
    const reports: string[] = [], notices: string[] = [], sent: string[] = [];
    let proofs = 0, submits = 0;
    let appendedAtSend = false;
    const spontaneous: ChatMessage = { id: 'spontaneous', turn: outgoing.turn, role: 'assistant', text: 'Daily message' };
    const another: ChatMessage = { ...spontaneous, id: 'another', turn: 'different-turn', text: 'Another daily message' };
    const expandsWhileIdle = mode === 'expanded idle append';
    const appendsWhileIdle = mode === 'idle append' || expandsWhileIdle;
    function appendSpontaneous() {
      rows.splice(0, 2);
      rows.push(spontaneous, another);
    }
    const snapshot = (): ChatSnapshot => ({ messages: rows.slice(), busy: false, documentEpoch: 1 });
    const visibleTarget = mode === 'target changed' ? 'replacement' : targetId;
    const prepared = (): MainChat => ({ targetId: visibleTarget, baseline: snapshot(),
      async readConversation(expected, bodies, candidates) {
        if (++proofs === 1 && mode === 'verified') {
          readyRead.resolve();
          await mayFinish.promise;
        }
        if (appendsWhileIdle && candidates.some(row => row.id === spontaneous.id)) {
          idleReading.resolve();
          await finishIdleRead.promise;
        }
        if (proofs === 2 && mode === 'late body edit') rows[37] = { ...answer, text: 'changed' };
        if (rows.length !== expected.length || !expected.every((row, index) => sameIdentity(row, rows[index])) ||
            !bodies.every(body => rows.some(row => sameIdentity(body, row) && 'text' in row && row.text === body.text)) ||
            (mode === 'unknown body' && candidates.some(row => row.id === lateText.id))) return;
        return { ...snapshot(), messages: expected.map(({ id, turn, role }, index) => {
          const row = rows[index];
          return candidates.some(candidate => candidate.id === id) && 'text' in row ? { id, turn, role, text: row.text } : { id, turn, role };
        }) };
      },
      async submit(text, _signal, bodies, _timing, conversationOnly) {
        assert.equal(conversationOnly, true);
        assert.ok(bodies?.some(row => row.id === lateText.id));
        if ((mode === 'append at Send' || mode === 'leading relabel at Send' || mode === 'interior relabel at Send') && !appendedAtSend) {
          appendedAtSend = true;
          appendSpontaneous();
          if (mode === 'leading relabel at Send') {
            rows[0] = { ...rows[0], turn: rows[0].id };
            rows[1] = { ...rows[1], turn: rows[0].id };
          }
          if (mode === 'interior relabel at Send') rows[3] = { ...rows[3], turn: 'unrelated-interior' };
          throw new ConversationAppendedBeforeSend();
        }
        submits++;
        rows.push({ id: 'new-outgoing', turn: 'new-turn', role: 'user', text },
          { id: 'new-answer', turn: 'new-turn', role: 'assistant', text: 'New answer' });
      },
      async read() { return snapshot(); }, async readReady() { return snapshot(); },
      async waitForChange() { assert.fail('Unexpected mutation wait'); },
    });
    const muse = { async prepare() { return prepared(); }, async disconnect() {},
      async recover() { return { ...prepared(), async resume() { return prepared(); } }; } };
    function serviceFor(database: typeof store, signal: AbortSignal) { return createMessaging({ store: database, access, signal,
      report: code => reports.push(code), async notify(text) { notices.push(text); },
      async send(_destination, text) {
        sent.push(text);
        if (mode === 'ambiguous delivery') throw new Error('Synthetic lost receipt');
        return String(4 + sent.length);
      }, muse,
    }); }
    let service = serviceFor(store, stop.signal);
    let runtimeStop = stop;
    t.after(() => stop.abort());
    // A five-second startup timer must not let the poller consume the next queued update.
    t.mock.method(AbortSignal, 'timeout', (ms: number) => {
      assert.notEqual(ms, 5_000);
      return new AbortController().signal;
    });
    let polling = false;
    const startup = service.prepareToPoll(principal).then(ready => { polling = true; return ready; });
    if (mode === 'verified') {
      await readyRead.promise;
      assert.equal(polling, false);
      mayFinish.resolve();
    }
    const restored = appendsWhileIdle || movesRevealedRow || ['verified', 'live late rows', 'changed after release', 'unknown user', 'append at Send',
      'leading relabel at Send', 'interior relabel at Send',
      'rollover after reopen'].some(value => value === mode);
    assert.equal(await startup, restored);
    assert.equal(store.isProvenanceSlotReleased(principal, originalTaskId), restored);
    assert.deepEqual(store.listTaskActions(principal, originalTaskId).slice(0, prior.actions.length), prior.actions);
    assert.deepEqual(store.listMessages(principal, originalTaskId).slice(0, priorMessages.length), priorMessages);
    assert.deepEqual(store.listDeliveries(principal, originalTaskId).slice(0, priorDeliveries.length), priorDeliveries);
    assert.ok(!store.listMessageIds(principal, originalTaskId).includes(widget.id));
    assert.equal(store.getTask(principal, originalTaskId).problemCode, REPLY_PROVENANCE_HELD);
    if (!restored && mode !== 'ambiguous delivery') assert.equal(store.getTask(principal, originalTaskId).checkpoint, prior.task.checkpoint);
    const expected = restored || mode === 'ambiguous delivery' ? [lateText.text] : [];
    assert.deepEqual(sent, expected);
    assert.equal(notices.length, restored ? 0 : 1);
    if (movesRevealedRow) {
      stop.abort();
      await service.drain();
      store.close();
      rows.unshift(revealed, ...complete.slice(0, -40));
      {
        using expandedStore = openBridgeStore(path, access);
        const expanded = new AbortController();
        t.after(() => expanded.abort());
        const observation = serviceFor(expandedStore, expanded.signal);
        assert.equal(await observation.prepareToPoll(principal), true);
        assert.deepEqual(sent, expected);
        expanded.abort();
        await observation.drain();
      }
      assert.equal(rows.shift(), revealed);
      rows.push(revealed);
      using reopened = openBridgeStore(path, access);
      const restarted = new AbortController();
      t.after(() => restarted.abort());
      const next = serviceFor(reopened, restarted.signal);
      assert.equal(await next.prepareToPoll(principal), false);
      assert.deepEqual(sent, expected);
      assert.equal(submits, 0);
      return;
    }
    const rollover = Array.from({ length: 38 }, (_, index) => ({ ...spontaneous, id: `spontaneous-${index}`,
      text: `Daily message ${index}`, turn: index % 2 ? 'day-one' : outgoing.turn }));
    if (mode === 'rollover after reopen') {
      stop.abort();
      await service.drain();
      store.close();
      rows.splice(0, rollover.length);
      rows.push(...rollover);
    }
    using rolledStore = mode === 'rollover after reopen' ? openBridgeStore(path, access) : undefined;
    if (rolledStore) {
      runtimeStop = new AbortController();
      t.after(() => runtimeStop.abort());
      service = serviceFor(rolledStore, runtimeStop.signal);
      assert.equal(await service.prepareToPoll(principal), true);
      expected.push(...rollover.map(row => row.text));
      assert.deepEqual(sent, expected);
    }
    if (mode === 'changed after release') rows[39] = { ...widget, turn: 'different-turn' };
    if (mode === 'unknown user') rows.push({ id: 'unknown', turn: 'other-user', role: 'user' });
    const input = { principal, updateId: 3, messageId: 3, text: 'Next ordinary input' };
    if (appendsWhileIdle) {
      if (expandsWhileIdle) {
        rows.unshift(revealed, ...complete.slice(0, -40));
        rows.push(spontaneous);
      } else appendSpontaneous();
      await idleReading.promise;
      const receiving = service.receive(input);
      assert.equal(submits, 0);
      finishIdleRead.resolve();
      await receiving;
    } else await service.receive(input);
    await service.drain();
    const safe = restored && mode !== 'changed after release' && mode !== 'unknown user' && mode !== 'interior relabel at Send';
    if (appendsWhileIdle || mode === 'append at Send' || mode === 'leading relabel at Send') expected.push(spontaneous.text);
    if (mode === 'idle append' || mode === 'append at Send' || mode === 'leading relabel at Send') expected.push(another.text);
    if (safe) expected.push('New answer');
    assert.equal(submits, Number(safe));
    assert.deepEqual(sent, expected);
    if (appendedAtSend) {
      const activeStore = rolledStore ?? store;
      const nextTask = activeStore.listTasks(principal, conversationId).find(task => task.taskId !== originalTaskId);
      assert.ok(nextTask);
      const actions = activeStore.listTaskActions(principal, nextTask.taskId).filter(action => action.kind === 'prompt');
      assert.deepEqual(actions.map(action => [action.attempt, action.status]), [[1, safe ? 'confirmed' : 'failed']]);
    }
    if (!restored) assert.ok(reports.includes('messaging: reply provenance held'));
    runtimeStop.abort();
    await service.drain();
    if (safe || mode === 'ambiguous delivery') {
      store.close();
      rolledStore?.close();
      using reopened = openBridgeStore(path, access);
      const restart = new AbortController();
      const restarted = serviceFor(reopened, restart.signal);
      assert.equal(await restarted.prepareToPoll(principal), safe);
      await restarted.receive(input);
      restart.abort();
      await restarted.drain();
      assert.deepEqual(sent, expected);
      assert.equal(submits, Number(safe));
    }
  });
}
