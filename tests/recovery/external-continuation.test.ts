import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { lockLinuxController } from '../../src/browser/linux-controller-lock.ts';
import { parseTelegramConfig } from '../../src/config/telegram.ts';
import { openBridgeStore } from '../../src/database/bridge-store.ts';
import type { TelegramPrincipal } from '../../src/database/conversation-routes.ts';
import { sameIdentity, type MessageBody, type MessageIdentity } from '../../src/database/general-checkpoint.ts';
import { createMessaging } from '../../src/features/messaging/service.ts';
import { submitPrompt } from '../../src/features/messaging/prompt.ts';
import { releaseHeldDeliverySlot } from '../../src/features/messaging/recover.ts';
import type { MainChat } from '../../src/muse/main-chat.ts';
import type { ManagedChat } from '../../src/muse/managed-chat.ts';
import { reconcileExternalTurn } from '../../src/recovery/external-continuation.ts';

const config = (profile: string) => parseTelegramConfig(JSON.stringify({ token: '123:synthetic_token', botId: '123',
  ownerTelegramUserId: '456', museAccountId: 'test-account' }), profile);
const { access, binding } = config('test-profile');
const principal: TelegramPrincipal = { kind: 'telegram', botId: '123', chatId: '456', senderUserId: '456',
  chatType: 'private', location: { kind: 'main' } };
const sourceUpdate = { updateId: 20, messageId: 200, text: 'Diagnostic instruction' };
const originalUpdate = { updateId: 10, messageId: 100, text: 'Original instruction' };
const originalHistory = Array.from({ length: 40 }, (_, index): MessageIdentity =>
  ({ id: `old-${index}`, turn: `old-turn-${index}`, role: 'assistant' }));

function pair(id: string, text: string): [MessageBody, MessageBody] {
  return [{ id: `${id}-prompt`, turn: `${id}-turn`, role: 'user', text },
    { id: `${id}-reply`, turn: `${id}-reply-turn`, role: 'assistant', text: `${id} reply` }];
}

function finishDelivery(store: ReturnType<typeof openBridgeStore>, taskId: string, reply: MessageBody, held: boolean) {
  store.saveMessage(principal, { taskId, museMessageId: reply.id, role: 'conversation', position: 1, version: 1, content: reply.text });
  const delivery = store.prepareDelivery(principal, { taskId, deliveryId: `delivery-${reply.id}`,
    source: { kind: 'conversation-message', museMessageId: reply.id }, version: 1, part: 0,
    telegramTextPart: { kind: 'send', text: reply.text } });
  const claim = store.claimAction(principal, { kind: 'delivery', deliveryId: delivery.deliveryId }, 'synthetic-sender');
  assert.ok(claim.won);
  store.recordOutcome(principal, claim.action.actionId, claim.claimToken, held ? 'uncertain' : 'confirmed', held ? 'lost-ack' : '250');
}

function seed(store: ReturnType<typeof openBridgeStore>, conversationId: string, profileId: string, input: typeof sourceUpdate,
  history: MessageIdentity[], [outgoing, reply]: [MessageBody, MessageBody], held: boolean, operator = false) {
  store.saveRoute(principal, { conversationId, profileId, title: 'General' });
  const received = store.admitGeneral(principal, { conversationId, ...(operator ? originalUpdate : input) });
  assert.equal(received.decision, 'accepted');
  if (operator) store.finishTask(principal, received.task.taskId, 'cancelled');
  const admitted = operator ? store.admitGeneralOperatorProbe(principal, { conversationId, text: input.text }) : received;
  assert.equal(admitted.decision, 'accepted');
  const { taskId } = admitted.task;
  const claim = store.claimAction(principal, { kind: 'prompt', taskId }, 'synthetic-prompt');
  assert.ok(claim.won);
  store.confirmPrompt(principal, { actionId: claim.action.actionId, claimToken: claim.claimToken, outgoingId: outgoing.id }, {
    expectedRevision: 0, problemCode: null, checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn,
      observation: { targetId: 'previous-target', following: [{ id: reply.id, role: reply.role, turn: reply.turn }] } }),
  });
  finishDelivery(store, taskId, reply, held);
  if (held) store.recordTaskCheckpoint(principal, taskId, { expectedRevision: 1,
    checkpoint: store.getTask(principal, taskId).checkpoint, problemCode: 'observation-held' });
  else store.releaseGeneralSlot(principal, taskId, { expectedRevision: 1, targetId: 'previous-target', replies: [reply] });
  return taskId;
}

function fixture(directory: string, mode: 'safe' | 'operator' | 'missing' | 'wrong-route' | 'changed' | 'extra' | 'changed-second-read') {
  const primaryPath = join(directory, 'primary.sqlite');
  const evidencePath = join(directory, 'diagnostic.sqlite');
  const original = pair('original', originalUpdate.text);
  const successor = pair('diagnostic', sourceUpdate.text);
  const successorHistory = [...originalHistory, ...original].slice(2).map(({ id, role, turn }) => ({ id, role, turn }));
  const sourceBinding = mode === 'wrong-route' ? config('other-profile') : { binding, access };
  let taskId: string;
  let externalTaskId: string;
  {
    using store = openBridgeStore(primaryPath, access);
    using evidence = openBridgeStore(evidencePath, sourceBinding.access);
    taskId = seed(store, 'original-general', binding.profileId, originalUpdate, originalHistory, original, true);
    externalTaskId = seed(evidence, 'diagnostic-general', sourceBinding.binding.profileId, sourceUpdate, successorHistory, successor,
      false, mode === 'operator');
  }
  let visible: (MessageIdentity | MessageBody)[] = [...successorHistory.slice(2, -2), ...original, ...successor];
  if (mode === 'changed') visible[37] = { ...original[1], text: 'Changed original reply' };
  if (mode === 'extra') visible = [...visible.slice(1), pair('extra', 'Undocumented instruction')[0]];
  const submitted: string[] = [];
  let proofs = 0;
  const muse: ManagedChat = {
    async recover() {
      const chat = await muse.prepare();
      return { ...chat, async resume() { return chat; } };
    },
    async prepare(): Promise<MainChat> {
      const baseline = { messages: visible.map(({ id, role, turn }) => ({ id, role, turn })), documentEpoch: 1, busy: false };
      return { targetId: 'reopened-target', baseline,
        async proveHeldTranscript(history, bodies) {
          if (++proofs === 2 && mode === 'changed-second-read') visible[39] = { ...successor[1], text: 'Late edit' };
          return history.length === visible.length && history.every((row, index) => sameIdentity(row, visible[index])) &&
            bodies.every(expected => visible.some(row => sameIdentity(expected, row) && 'text' in row && row.text === expected.text));
        },
        async submit(text, _signal, bodies) {
          assert.deepEqual(bodies, submitted.length ? undefined : [...original, ...successor]);
          visible.push(...pair(`new-${submitted.length}`, text));
          submitted.push(text);
        },
        async read() { return { busy: false, documentEpoch: 1, messages: visible }; },
        async waitForChange() { assert.fail('Unexpected wait'); },
      };
    },
    async disconnect() {},
  };
  return { primaryPath, evidencePath, taskId, externalTaskId: mode === 'missing' ? 'missing-evidence' : externalTaskId, muse,
    edit: () => { visible[39] = { ...successor[1], text: 'Late edit' }; }, submitted, trim: () => { visible = visible.slice(2); } };
}

for (const mode of ['safe', 'operator'] as const) test(`explicit continuation (${mode}) preserves the hold through restart`, async () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-external-turn-'));
  using controller = lockLinuxController(join(directory.path, 'controller.lock'));
  const f = fixture(directory.path, mode);
  for (const path of [f.primaryPath, f.evidencePath]) {
    using database = new DatabaseSync(path);
    database.exec(`ALTER TABLE telegram_updates DROP COLUMN notice_state;
      ALTER TABLE telegram_updates DROP COLUMN notice_attempt;
      ALTER TABLE telegram_updates DROP COLUMN notice_retry_at_ms;
      DROP TABLE telegram_edits; DROP TABLE general_late_replies; DROP TABLE general_external_successors; PRAGMA user_version = 12`);
  }
  const signal = new AbortController().signal;
  using store = openBridgeStore(f.primaryPath, access, { readOnly: true });
  using evidence = openBridgeStore(f.evidencePath, access, { readOnly: true });
  const args = { store, evidence, principal, taskId: f.taskId, externalTaskId: f.externalTaskId, muse: f.muse, signal };
  const original = store.readTaskRecoverySnapshot(principal, f.taskId);
  const external = evidence.readReleasedExternalTurn(principal, f.externalTaskId);
  const openWriter = () => openBridgeStore(f.primaryPath, access);
  assert.equal(await reconcileExternalTurn(args), 'verified');
  assert.deepEqual(store.readTaskRecoverySnapshot(principal, f.taskId), original);
  {
    using database = new DatabaseSync(f.primaryPath, { readOnly: true });
    assert.equal(database.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'general_external_successors'").get(), undefined);
  }
  assert.equal(await reconcileExternalTurn({ ...args, openWriter }), 'applied');
  await assert.rejects(reconcileExternalTurn({ ...args, openWriter }));
  assert.deepEqual(evidence.readReleasedExternalTurn(principal, f.externalTaskId), external);
  {
    using database = new DatabaseSync(f.primaryPath, { readOnly: true });
    for (const table of ['tasks', 'telegram_updates', 'deliveries']) {
      assert.equal(database.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count, 1);
    }
    assert.equal(database.prepare('SELECT count(*) AS count FROM action_claims').get()?.count, 2);
  }

  {
    using restarted = openWriter();
    const task = restarted.getTask(principal, f.taskId);
    assert.deepEqual(restarted.listTaskActions(principal, f.taskId), original.actions);
    assert.equal(task.checkpoint, original.task.checkpoint);
    assert.equal(task.problemCode, 'telegram-delivery-held');
    assert.equal(await releaseHeldDeliverySlot({ store: restarted, principal, task, signal }, f.muse, signal), true);
    if (mode === 'safe') {
      assert.deepEqual(restarted.admitGeneral(principal, { ...sourceUpdate, conversationId: task.conversationId }), { decision: 'duplicate' });
    }
    const probe = restarted.admitGeneralOperatorProbe(principal, { conversationId: task.conversationId, text: 'Authorized probe' });
    assert.equal(probe.decision, 'accepted');
    const accepted = await submitPrompt({ store: restarted, principal, task: probe.task, signal }, f.muse);
    assert.ok(accepted);
    const reply = pair('new-0', probe.task.instruction)[1];
    finishDelivery(restarted, probe.task.taskId, reply, false);
    restarted.releaseGeneralSlot(principal, probe.task.taskId, { targetId: 'reopened-target',
      expectedRevision: restarted.getTask(principal, probe.task.taskId).checkpointRevision, replies: [reply] });
  }
  f.trim();
  {
    using restarted = openWriter();
    const next = restarted.admitGeneral(principal, { conversationId: 'original-general', updateId: 30, messageId: 300, text: 'New input' });
    assert.equal(next.decision, 'accepted');
    assert.ok(await submitPrompt({ store: restarted, principal, task: next.task, signal }, f.muse));
    assert.deepEqual(restarted.listTaskActions(principal, f.taskId), original.actions);
    assert.equal(restarted.listTasks(principal, 'original-general').length, 3);
  }
  assert.deepEqual(f.submitted, ['Authorized probe', 'New input']);
});

test('preflight with a changed external reply never advertises input readiness', async () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-external-turn-'));
  const f = fixture(directory.path, 'safe');
  using store = openBridgeStore(f.primaryPath, access);
  using evidence = openBridgeStore(f.evidencePath, access, { readOnly: true });
  const signal = new AbortController().signal;
  await reconcileExternalTurn({ store, evidence, principal, taskId: f.taskId, externalTaskId: f.externalTaskId,
    muse: f.muse, signal, openWriter: () => openBridgeStore(f.primaryPath, access) });
  f.edit();
  const messaging = createMessaging({ store, access, muse: f.muse, signal, report() {},
    async send() { return assert.fail('no replay'); }, async notify() {} });
  assert.equal(await messaging.prepareToPoll(principal, true), false);
  await messaging.drain();
  assert.deepEqual(f.submitted, []);
});

for (const mode of ['missing', 'wrong-route', 'changed', 'extra', 'changed-second-read'] as const) {
  test(`external continuation stays held with ${mode} evidence`, async () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-external-turn-'));
    const f = fixture(directory.path, mode);
    using store = openBridgeStore(f.primaryPath, access, { readOnly: true });
    using evidence = openBridgeStore(f.evidencePath, access, { readOnly: true });
    const before = store.readTaskRecoverySnapshot(principal, f.taskId);
    await assert.rejects(reconcileExternalTurn({ store, evidence, principal, taskId: f.taskId, externalTaskId: f.externalTaskId,
      muse: f.muse, signal: new AbortController().signal, openWriter: () => assert.fail('Must fail before opening a writer') }));
    assert.deepEqual(store.readTaskRecoverySnapshot(principal, f.taskId), before);
    assert.deepEqual(f.submitted, []);
    assert.equal(store.isHeldDeliverySlotReleased(principal, f.taskId), false);
  });
}
