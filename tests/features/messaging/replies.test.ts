import assert from 'node:assert/strict';
import test from 'node:test';
import { openBridgeStore } from '../../../src/database/bridge-store.ts';
import { mirrorReplies } from '../../../src/features/messaging/replies.ts';
import { submitPrompt } from '../../../src/features/messaging/prompt.ts';
import type { ChatMessage } from '../../../src/muse/main-chat.ts';
import { generalSender } from '../../../src/telegram/delivery.ts';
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
  await assert.rejects(send(target, 'sample'), /unconfirmed/);
  assert.equal(calls, 1);
});
