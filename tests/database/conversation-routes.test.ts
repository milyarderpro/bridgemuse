import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openBridgeStore } from '../../src/database/bridge-store.ts';
import { databaseFile, owner, agent, trustedAccess } from './fixtures.ts';

test('restores explicit main and pending side routes without title or topic collisions', (context) => {
  const path = databaseFile(context);
  using first = openBridgeStore(path, trustedAccess());
  const otherBot = owner('bot-b');
  const main = owner('bot-a', { kind: 'main' });
  const requester = agent('agent-x');

  first.saveRoute(owner(), { conversationId: 'a', profileId: 'profile-a', title: 'Same' });
  first.saveRoute(otherBot, { conversationId: 'b', profileId: 'profile-b', title: 'Same' });
  first.saveRoute(main, { conversationId: 'main', profileId: 'profile-a', title: 'Same' });
  first.saveRoute(requester, { conversationId: 'agent', profileId: 'profile-a', title: 'Same' });
  first.close();

  using restored = openBridgeStore(path, trustedAccess());
  assert.deepEqual(restored.findTelegramRoute(owner()), restored.getRoute(owner(), 'a'));
  assert.equal(restored.findTelegramRoute(otherBot)?.conversationId, 'b');
  assert.deepEqual(restored.getRoute(main, 'main').navigation, { kind: 'main' });
  assert.deepEqual(restored.getRoute(requester, 'agent'), {
    conversationId: 'agent', profileId: 'profile-a', museAccountId: 'account-a',
    title: 'Same', navigation: { kind: 'side', binding: 'pending' },
  });
  assert.equal(restored.findTelegramRoute(owner('bot-a', { kind: 'topic', telegramTopicId: '2' })), undefined);
  assert.deepEqual(restored.listTelegramSideRoutes(main).map(({ conversationId }) => conversationId), ['a']);
  assert.deepEqual(restored.listTelegramSideRoutes(otherBot).map(({ conversationId }) => conversationId), ['b']);
  assert.throws(() => restored.getRoute(owner(), 'agent'), /denied/);
  assert.throws(() => restored.getRoute(requester, 'a'), /denied/);
  assert.throws(() => restored.getRoute(agent('agent-y'), 'agent'), /denied/);
  assert.throws(() => restored.getRoute(otherBot, 'a'), /denied/);
});

test('rejects invalid and mismatched identities and checks current access after reopening', (context) => {
  const path = databaseFile(context);
  using first = openBridgeStore(path, trustedAccess());
  const telegram = owner();
  first.saveRoute(telegram, { conversationId: 'personal', profileId: 'profile-a', title: 'Personal' });
  first.saveRoute(agent('agent-x'), { conversationId: 'agent', profileId: 'profile-a', title: 'Private' });
  assert.throws(() => first.getRoute({ ...telegram, chatId: '99' }, 'personal'), /denied/);
  assert.throws(() => first.getRoute({ ...telegram, senderUserId: '99' }, 'personal'), /denied/);
  assert.throws(() => first.getRoute({ ...telegram, chatType: 'group' }, 'personal'), /denied/);
  assert.throws(() => first.getRoute(agent('  '), 'agent'), /denied/);
  assert.throws(() => first.findTelegramRoute(owner('bot-a', { kind: 'topic', telegramTopicId: '0' })), /denied/);
  assert.throws(() => first.findTelegramRoute(owner('bot-a', { kind: 'topic', telegramTopicId: '1\n' })), /denied/);
  assert.throws(() => first.saveRoute(agent('agent-x'), { conversationId: 'agent', profileId: 'profile-b', title: '' }), /conflict/);
  assert.throws(() => first.saveRoute(telegram, { conversationId: 'other', profileId: 'profile-b', title: '' }), /denied/);
  assert.equal(first.saveRoute(telegram, { conversationId: 'other', profileId: 'profile-a', title: '' }).conversationId, 'personal');
  first.close();

  using restored = openBridgeStore(path, trustedAccess({ grantAgentX: false, accountA: 'changed-account' }));
  assert.throws(() => restored.getRoute(agent('agent-x'), 'agent'), /denied/);
  assert.throws(() => restored.findTelegramRoute(telegram), /denied/);
  assert.throws(() => restored.saveRoute(telegram, { conversationId: 'personal', profileId: 'profile-a', title: 'Personal' }), /denied/);
});
