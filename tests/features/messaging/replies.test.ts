import assert from 'node:assert/strict';
import test from 'node:test';
import { GrammyError } from 'grammy';
import { openBridgeStore } from '../../../src/database/bridge-store.ts';
import { mirrorReplies } from '../../../src/features/messaging/replies.ts';
import { submitPrompt } from '../../../src/features/messaging/prompt.ts';
import type { ChatMessage } from '../../../src/muse/main-chat.ts';
import { generalSender, TelegramDeliveryFailure, TelegramRateLimited } from '../../../src/telegram/delivery.ts';
import { owner, trustedAccess } from '../../database/fixtures.ts';

test('uncertain Telegram delivery stops later parts and cannot be repeated by another observer', async () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const principal = owner('bot-a', { kind: 'main' });
  store.saveRoute(principal, { conversationId: 'main', profileId: 'profile-a', title: 'General' });
  const input = store.admitGeneral(principal, { conversationId: 'main', messageId: 1, updateId: 2, text: 'ask' });
  assert.ok(input.decision === 'accepted');
  const context = { store, principal, task: input.task, signal: { aborted: false } };
  const messages: ChatMessage[] = [
    { id: 'request', turn: 'one', role: 'user', text: 'ask' },
    { id: 'first', turn: 'one', role: 'assistant', text: 'first' },
    { id: 'second', turn: 'one', role: 'assistant', text: 'second' },
  ];
  const muse = {
    async prepare() {
      return { baseline: { busy: false, messages: [] }, async submit() {},
        async read() { return { messages, busy: false }; },
        async waitForChange() { throw new Error('Unexpected read'); } };
    },
    async disconnect() {},
  };
  const accepted = await submitPrompt(context, muse);
  assert.ok(accepted);
  const sent: string[] = [];
  async function send(_destination: unknown, text: string): Promise<never> {
    sent.push(text);
    throw new Error('Confirmation lost');
  }
  await assert.rejects(mirrorReplies(context, accepted, send), /unconfirmed/);
  await assert.rejects(mirrorReplies(context, accepted, send), /unresolved/);
  assert.deepEqual(sent, ['first']);
  assert.deepEqual(store.listDeliveries(principal, input.task.taskId).map(row => row.status), ['uncertain']);
  assert.deepEqual(store.listMessages(principal, input.task.taskId).map(row => row.content), ['ask', 'first']);
  const changedTurn = { ...accepted, snapshot: { busy: false, messages: [messages[0], { ...messages[1], turn: 'other' }] } };
  await assert.rejects(mirrorReplies(context, changedTurn, send), /Turn changed/);
  assert.deepEqual(sent, ['first']);
});

test('wrong delivery destination never reaches the API and wrong receipt is not a confirmation', async () => {
  let calls = 0;
  const send = generalSender({
    async getMe(): Promise<never> { throw new Error('Unexpected getMe'); },
    async getUpdates(): Promise<never> { throw new Error('Unexpected poll'); },
    async sendMessage() { calls++; return { message_id: 4, chat: { id: 999, type: 'private' } }; },
  }, '123', '456');
  const target = { kind: 'telegram', botId: '123', chatId: '456', location: { kind: 'main' } } as const;
  await assert.rejects(send({ ...target, botId: '789' }, 'sample'));
  await assert.rejects(send({ ...target, chatId: '999' }, 'sample'));
  await assert.rejects(send({ ...target, location: { kind: 'topic', telegramTopicId: '2' } }, 'sample'));
  assert.equal(calls, 0);
  await assert.rejects(send(target, 'sample'), error => error instanceof TelegramDeliveryFailure && error.code === 'receipt-invalid');
  assert.equal(calls, 1);
});

test('only an explicit rate-limit response supplies definite retry evidence', async () => {
  const rateLimit = new GrammyError('fixture', { ok: false, error_code: 429, description: 'fixture',
    parameters: { retry_after: 10 } }, 'sendMessage', {});
  let failure: Error = rateLimit;
  const send = generalSender({
    async getMe(): Promise<never> { throw new Error('Unexpected getMe'); },
    async getUpdates(): Promise<never> { throw new Error('Unexpected poll'); },
    async sendMessage() { throw failure; },
  }, '123', '456');
  const destination = { kind: 'telegram', botId: '123', chatId: '456', location: { kind: 'main' } } as const;
  await assert.rejects(send(destination, 'sample'), error => error instanceof TelegramRateLimited && error.retryAfterSeconds === 10);
  failure = new Error('Sample connection lost');
  await assert.rejects(send(destination, 'sample'), error =>
    error instanceof TelegramDeliveryFailure && error.code === 'unexpected' && !error.message.includes(failure.message));
});

test('a live snapshot correction edits the first reply without re-sending the second or attributing an older turn', async () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const principal = owner('bot-a', { kind: 'main' });
  store.saveRoute(principal, { conversationId: 'main', profileId: 'profile-a', title: 'General' });
  const input = store.admitGeneral(principal, { conversationId: 'main', messageId: 1, updateId: 1, text: 'ask' });
  assert.ok(input.decision === 'accepted');
  const signal = { aborted: false };
  const context = { store, principal, task: input.task, signal };
  const older: ChatMessage = { id: 'old', turn: 'prior', role: 'assistant', text: 'history' };
  const outgoing: ChatMessage = { id: 'out', turn: 'now', role: 'user', text: 'ask' };
  const response: ChatMessage = { id: 'one', turn: 'now', role: 'assistant', text: 'avant\n旧' };
  const second: ChatMessage = { id: 'two', turn: 'now', role: 'assistant', text: 'second' };
  const late = { ...older, id: 'late', text: 'older result' };
  let waits = 0;
  const calls: [string, string | undefined][] = [];
  await mirrorReplies(context, { outgoing, baseline: { messages: [older] },
    snapshot: { busy: true, messages: [older, outgoing, response, second] }, chat: {
      async read() { return { busy: true, messages: [older, outgoing, { ...response, text: 'après\n新' }, second, late] }; },
      async waitForChange() { if (++waits === 2) signal.aborted = true; },
    } }, async (_target, text, change) => {
    calls.push([text, change?.messageId]);
    return change?.messageId ?? String(calls.length);
  });
  assert.deepEqual(calls, [['avant\n旧', undefined], ['second', undefined], ['après\n新', '1']]);
});
