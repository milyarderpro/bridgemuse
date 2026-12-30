import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTelegramConfig } from '../../src/config/telegram.ts';
import { openBridgeStore } from '../../src/database/bridge-store.ts';
import { admitGeneralText } from '../../src/features/messaging/general.ts';
import { readGeneralText } from '../../src/telegram/general.ts';

test('only the authenticated bot and private General owner reach the main route', () => {
  const { access } = parseTelegramConfig(JSON.stringify({
    token: '123:sample', botId: '123', ownerTelegramUserId: '456', museAccountId: 'sample',
  }), 'profile');
  using store = openBridgeStore(':memory:', access);
  const message = { message_id: 9, chat: { type: 'private', id: 456 }, from: { id: 456, is_bot: false }, text: 'A\nB' };
  const update = { update_id: 10, message };
  const reached: string[] = [];
  function receive(botId: string, payload: unknown) {
    const input = readGeneralText(botId, payload);
    if (!input) return;
    const result = admitGeneralText(store, access, input);
    if (result?.decision !== 'accepted') return;
    const route = store.getRoute(input.principal, result.task.conversationId);
    reached.push(`${route.profileId}:${route.navigation.kind}:${result.task.instruction}`);
  }
  receive('999', update);
  receive('123', { update_id: 11, edited_message: message });
  for (const change of [
    { chat: { type: 'group', id: 456 } }, { chat: { type: 'private', id: 789 } },
    { from: { id: 789, is_bot: false }, chat: { type: 'private', id: 789 } },
    { from: { id: 456, is_bot: true } }, { from: { id: 123, is_bot: true } }, { from: undefined },
    { is_topic_message: true }, { message_thread_id: 1 }, { text: ' /main' }, { edit_date: 1 },
    { entities: [{ type: 'bot_command', offset: 0 }] }, { text: ' ' }, { message_id: 0 },
  ]) receive('123', { ...update, message: { ...message, ...change } });
  assert.deepEqual(reached, []);
  receive('123', update);
  assert.deepEqual(reached, ['profile:main:A\nB']);
});
