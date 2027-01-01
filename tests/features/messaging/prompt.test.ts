import assert from 'node:assert/strict';
import test from 'node:test';
import { openBridgeStore } from '../../../src/database/bridge-store.ts';
import { submitPrompt } from '../../../src/features/messaging/prompt.ts';
import { PromptRejectedBeforeInsert, WorkspaceBlocked, type ChatMessage, type MainChat, type MessageIdentity } from '../../../src/muse/main-chat.ts';
import { owner, trustedAccess } from '../../database/fixtures.ts';

test('an idle workspace that cannot wake stops before claiming or submitting the prompt', async () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const principal = owner('bot-a', { kind: 'main' });
  store.saveRoute(principal, { conversationId: 'general', profileId: 'profile-a', title: 'General' });
  const admitted = store.admitGeneral(principal, { conversationId: 'general', updateId: 1, messageId: 1, text: 'sample' });
  assert.ok(admitted.decision === 'accepted');
  const { task } = admitted;
  const stages: string[] = [];
  const chat: MainChat = { baseline: { messages: [], busy: false, documentEpoch: 1 },
    async wakeIfIdle(_signal, timing) {
      timing?.('idle-wake', performance.now());
      throw new Error('Muse idle');
    }, async submit() { assert.fail('Unexpected submission'); },
    async read() { return assert.fail('No prompt to read'); }, async waitForChange() {} };
  await assert.rejects(submitPrompt({ store, principal, task, signal: { aborted: false }, timing: stage => stages.push(stage) },
    { async prepare() { return chat; }, async disconnect() {} }), /Muse idle/);
  assert.deepEqual(stages, ['idle-wake']);
  assert.deepEqual(store.listTaskActions(principal, task.taskId), []);
  assert.equal(store.getTask(principal, task.taskId).checkpoint, null);
});

for (const mode of ['released', 'held delivery', 'changed turn', 'new row', 'unknown failure',
  'quoted parent proved', 'quoted parent wrong', 'quoted parent absent'] as const) {
  test(`post-wake 44-to-40 rollover after a cancelled attempt (${mode})`, async () => {
    using store = openBridgeStore(':memory:', trustedAccess());
    const principal = owner('bot-a', { kind: 'main' });
    const conversationId = 'general';
    const targetId = 'original-target';
    const signal = { aborted: false };
    const held = mode === 'held delivery';
    const isQuoted = mode.startsWith('quoted parent');
    store.saveRoute(principal, { conversationId, profileId: 'profile-a', title: 'General' });
    const original = store.admitGeneral(principal, { conversationId, updateId: 1, messageId: 1, text: 'Original' });
    assert.equal(original.decision, 'accepted');
    const { taskId } = original.task;
    const history = Array.from({ length: 42 }, (_, index): MessageIdentity => ({
      id: `prior-${index}`, turn: `turn-${index}`, role: index % 2 ? 'assistant' : 'user',
    }));
    const request: ChatMessage = { id: 'original', turn: 'original-turn', role: 'user', text: original.task.instruction };
    const reply: ChatMessage = { id: 'reply', turn: request.turn, role: 'assistant', text: 'Original reply' };
    const claim = store.claimAction(principal, { kind: 'prompt', taskId }, 'original-worker');
    assert.ok(claim.won);
    store.confirmPrompt(principal, { actionId: claim.action.actionId, claimToken: claim.claimToken, outgoingId: request.id }, {
      expectedRevision: 0, problemCode: null, checkpoint: JSON.stringify({ history, outgoingId: request.id, turn: request.turn,
        observation: { targetId, following: [{ id: reply.id, turn: reply.turn, role: reply.role }] } }),
    });
    store.saveMessage(principal, { taskId, museMessageId: reply.id, role: 'muse', position: 1, version: 1, content: reply.text });
    const delivery = store.prepareDelivery(principal, { taskId, deliveryId: 'original-delivery',
      source: { kind: 'message', museMessageId: reply.id }, version: 1, part: 0, telegramTextPart: { kind: 'send', text: reply.text } });
    const deliveryClaim = store.claimAction(principal, { kind: 'delivery', deliveryId: delivery.deliveryId }, 'original-worker');
    assert.ok(deliveryClaim.won);
    store.recordOutcome(principal, deliveryClaim.action.actionId, deliveryClaim.claimToken, held ? 'uncertain' : 'confirmed', held ? 'lost-ack' : '2');
    if (held) store.holdGeneralObservation(principal, taskId, 'observation-held');
    store.releaseGeneralSlot(principal, taskId, { targetId, expectedRevision: store.getTask(principal, taskId).checkpointRevision,
      replies: [reply], keepDeliveryHeld: held ? true : undefined });

    const stale = [...history, request, reply];
    const cancelled = held ? store.admitGeneral(principal, { conversationId, updateId: 3, messageId: 3, text: 'Abandoned' }) :
      store.admitGeneralOperatorProbe(principal, { conversationId, text: 'Abandoned' });
    assert.equal(cancelled.decision, 'accepted');
    store.recordTaskCheckpoint(principal, cancelled.task.taskId, { expectedRevision: 0, checkpoint: JSON.stringify({ history: stale }), problemCode: null });
    const failed = store.claimAction(principal, { kind: 'prompt', taskId: cancelled.task.taskId }, 'old-worker');
    assert.ok(failed.won);
    store.recordOutcome(principal, failed.action.actionId, failed.claimToken, 'uncertain');
    store.reconcileAction(principal, failed.action.actionId, failed.action.attempt, 'failed',
      mode === 'unknown failure' ? 'unverified-failure' : 'idle-rollover-before-insert');
    store.finishTask(principal, cancelled.task.taskId, 'cancelled');
    assert.equal(store.latestGeneralTurn(principal, conversationId)?.taskId, mode === 'unknown failure' ? cancelled.task.taskId : taskId);

    const next = store.admitGeneral(principal, { conversationId, updateId: 4, messageId: 4, text: 'Next' });
    assert.equal(next.decision, 'accepted');
    const fresh = stale.slice(4);
    if (mode === 'changed turn') fresh[0] = { ...fresh[0], turn: 'different' };
    if (mode === 'new row') fresh[1] = { ...fresh[1], id: 'unexpected' };
    const parent: MessageIdentity = { id: request.id, turn: request.turn, role: request.role };
    const replyTo = mode === 'quoted parent proved' ? parent : mode === 'quoted parent wrong' ? reply : undefined;
    const outgoing: ChatMessage = { id: 'next', turn: 'next-turn', role: 'user', text: next.task.instruction };
    let submits = 0;
    const refreshed: MainChat = {
      targetId, baseline: { messages: fresh, documentEpoch: 1, busy: false },
      async submit(_text, _signal, bodies, _timing, _conversationOnly, _historyLength, replyParent) {
        assert.deepEqual(bodies, held ? [request, reply] : undefined);
        assert.deepEqual(replyParent, isQuoted ? parent : undefined);
        assert.deepEqual(JSON.parse(store.getTask(principal, next.task.taskId).checkpoint ?? 'null').history,
          fresh.map(({ id, turn, role }) => ({ id, turn, role })));
        submits++;
      },
      async read() { return { busy: true, messages: [...fresh, { ...outgoing, replyTo }] }; },
      async readReady() { return this.baseline; },
      async waitForChange() { assert.fail('Unexpected wait'); },
    };
    const result = submitPrompt({ store, principal, task: next.task, signal, replyToMessageId: isQuoted ? 1 : undefined }, {
      async prepare() {
        return { ...refreshed, baseline: { ...refreshed.baseline, messages: stale },
          async wakeIfIdle() { return refreshed; }, async submit() { assert.fail('Stale submit closure'); } };
      },
      async recover() { return { ...refreshed, async resume() { return refreshed; } }; },
      async disconnect() {},
    });
    if (mode === 'released' || held || mode === 'quoted parent proved') {
      assert.equal((await result)?.outgoing.id, outgoing.id);
      assert.equal(submits, 1);
      assert.equal(store.listTaskActions(principal, next.task.taskId)[0]?.status, 'confirmed');
    } else if (isQuoted) {
      await assert.rejects(result, /Prompt unconfirmed/u);
      assert.equal(submits, 1);
      assert.equal(store.listTaskActions(principal, next.task.taskId)[0]?.status, 'uncertain');
    } else {
      await assert.rejects(result, /known-history-unverified/);
      assert.deepEqual(store.listTaskActions(principal, next.task.taskId), []);
      assert.equal(store.getTask(principal, next.task.taskId).checkpoint, null);
    }
  });
}

test('a cancelled first insert still pins the next prompt to the original transcript', async () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const principal = owner('bot-a', { kind: 'main' });
  const conversationId = 'general';
  store.saveRoute(principal, { conversationId, profileId: 'profile-a', title: 'General' });
  for (const id of [1, 2]) {
    const input = store.admitGeneral(principal, { conversationId, updateId: id, messageId: id, text: 'sample' });
    assert.equal(input.decision, 'accepted');
    const result = submitPrompt({ store, principal, task: input.task, signal: { aborted: false } }, {
      async prepare() {
        return { baseline: { messages: [{ id: `row-${id}`, turn: 'turn', role: 'user' as const }], busy: false },
          async submit() { assert.equal(id, 1); throw new PromptRejectedBeforeInsert(); },
          async read() { return assert.fail('No prompt inserted'); }, async waitForChange() {} };
      }, async disconnect() {},
    });
    if (id === 1) await assert.rejects(result, PromptRejectedBeforeInsert);
    else {
      await assert.rejects(result, /known-history-unverified/);
      assert.deepEqual(store.listTaskActions(principal, input.task.taskId), []);
    }
  }
});

for (const mode of ['mapped quote', 'regrouped mapped quote', 'relabeled legacy quote', 'ordinary input after legacy relabel'] as const) {
  test(`a Telegram reply uses the recorded Muse identity (${mode})`, async () => {
    using store = openBridgeStore(':memory:', trustedAccess());
    const principal = owner('bot-a', { kind: 'main' });
    const conversationId = 'general';
    const targetId = 'same-target';
    store.saveRoute(principal, { conversationId, profileId: 'profile-a', title: 'General' });
    const original = store.admitGeneral(principal, { conversationId, updateId: 1, messageId: 1, text: 'Original' });
    assert.ok(original.decision === 'accepted');
    const { taskId } = original.task;
    const outgoing: MessageIdentity = { id: 'original', turn: 'original-turn', role: 'user' };
    const reply: MessageIdentity = { id: 'reply', turn: outgoing.turn, role: 'assistant' };
    const regroups = mode === 'regrouped mapped quote';
    const observed = mode === 'mapped quote' || regroups;
    const firstReply: MessageIdentity = { ...reply, id: 'first-reply' };
    const following = regroups ? [firstReply, reply] : [reply];
    const prompt = store.claimAction(principal, { kind: 'prompt', taskId }, 'worker');
    assert.ok(prompt.won);
    store.confirmPrompt(principal, { actionId: prompt.action.actionId, claimToken: prompt.claimToken, outgoingId: outgoing.id }, {
      expectedRevision: 0, problemCode: null, checkpoint: JSON.stringify({ history: [], outgoingId: outgoing.id, turn: outgoing.turn,
        observation: observed ? { targetId, following } : undefined }),
    });
    store.saveMessage(principal, { taskId, museMessageId: reply.id, role: 'muse', position: 1, version: 1, content: 'Original reply' });
    const delivery = store.prepareDelivery(principal, { taskId, deliveryId: 'delivery',
      source: { kind: 'message', museMessageId: reply.id }, version: 1, part: 0, telegramTextPart: { kind: 'send', text: 'Original reply' } });
    const sent = store.claimAction(principal, { kind: 'delivery', deliveryId: delivery.deliveryId }, 'worker');
    assert.ok(sent.won);
    store.recordOutcome(principal, sent.action.actionId, sent.claimToken, 'confirmed', '2');
    store.finishTask(principal, taskId, 'completed');

    let history = [outgoing, observed ? reply : { ...reply, turn: 'relabeled' }];
    if (regroups) {
      const intervening = store.admitGeneral(principal, { conversationId, updateId: 3, messageId: 3, text: 'Intervening' });
      assert.ok(intervening.decision === 'accepted');
      const { taskId } = intervening.task;
      const request: MessageIdentity = { id: 'intervening', turn: 'intervening-turn', role: 'user' };
      const answer: ChatMessage = { id: 'intervening-answer', turn: request.turn, role: 'assistant', text: 'Intervening reply' };
      const claim = store.claimAction(principal, { kind: 'prompt', taskId }, 'worker');
      assert.ok(claim.won);
      store.confirmPrompt(principal, { actionId: claim.action.actionId, claimToken: claim.claimToken, outgoingId: request.id }, {
        expectedRevision: 0, problemCode: null, checkpoint: JSON.stringify({ history: [outgoing, ...following], outgoingId: request.id,
          turn: request.turn, observation: { targetId, following: [answer] } }),
      });
      store.saveMessage(principal, { taskId, museMessageId: answer.id, position: 1, version: 1, content: answer.text, role: 'muse' });
      const part = store.prepareDelivery(principal, { taskId, deliveryId: 'intervening-delivery',
        source: { kind: 'message', museMessageId: answer.id }, version: 1, part: 0, telegramTextPart: { kind: 'send', text: answer.text } });
      const send = store.claimAction(principal, { kind: 'delivery', deliveryId: part.deliveryId }, 'worker');
      assert.ok(send.won);
      store.recordOutcome(principal, send.action.actionId, send.claimToken, 'confirmed', '4');
      store.releaseGeneralSlot(principal, taskId, { expectedRevision: 1, targetId, replies: [answer] });
      // Ordinary history accepts this regroup. The earlier Telegram receipt still maps to the original turn.
      history = [{ ...reply, turn: reply.id }, request, answer];
    }
    const next = store.admitGeneral(principal, { conversationId, updateId: 5, messageId: 5, text: 'Next' });
    assert.ok(next.decision === 'accepted');
    const wantsQuote = mode !== 'ordinary input after legacy relabel';
    const posted: ChatMessage = { id: 'next', turn: 'next-turn', role: 'user', text: 'Next', replyTo: observed ? reply : undefined };
    let submissions = 0;
    const result = submitPrompt({ store, principal, task: next.task, signal: { aborted: false }, replyToMessageId: wantsQuote ? 2 : undefined }, {
      async prepare() {
        return { targetId, baseline: { messages: history, busy: false, documentEpoch: 1 },
          async submit(_text, _signal, _bodies, _timing, _conversation, _historyLength, parent) {
            submissions++;
            assert.deepEqual(parent, observed ? reply : undefined);
          },
          async read() { return { busy: false, messages: [...history, posted] }; },
          async waitForChange() { assert.fail('Unexpected wait'); } };
      }, async disconnect() {},
    });
    if (mode === 'relabeled legacy quote' || regroups) {
      await assert.rejects(result, error => error instanceof PromptRejectedBeforeInsert && error.reason === 'quote-unverified');
      assert.equal(submissions, 0);
    } else {
      assert.equal((await result)?.outgoing.id, posted.id);
      assert.equal(submissions, 1);
    }
  });
}

test('an explicit insert rejection cancels its claimed prompt with no uncertain action', async () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const principal = owner('bot-a', { kind: 'main' });
  store.saveRoute(principal, { conversationId: 'general', profileId: 'profile-a', title: 'General' });
  const admitted = store.admitGeneral(principal, { conversationId: 'general', updateId: 1, messageId: 1, text: 'sample' });
  assert.equal(admitted.decision, 'accepted');
  const { task } = admitted;
  await assert.rejects(submitPrompt({ store, principal, task, signal: { aborted: false } }, {
    async prepare() {
      return { baseline: { messages: [], busy: false }, async submit() { throw new PromptRejectedBeforeInsert('chat-changed'); },
        async read() { return assert.fail('No prompt inserted'); }, async waitForChange() {} };
    },
    async disconnect() {},
  }), PromptRejectedBeforeInsert);
  const [action] = store.listTaskActions(principal, task.taskId);
  assert.equal(action.status, 'failed');
  assert.equal(action.evidence, 'muse-rejected-before-insert');
  assert.equal(store.getTask(principal, task.taskId).status, 'cancelled');
  assert.equal(store.latestGeneralTurn(principal, task.conversationId), undefined);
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
