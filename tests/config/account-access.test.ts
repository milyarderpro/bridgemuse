import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileAccountAccess } from '../../src/config/account-access.ts';

function accountAccessConfig() {
  return {
    ownerTelegramUserId: ' owner ',
    bindings: [
      { botId: 'bot-a', museAccountId: 'muse-a', profileId: 'profile-a' },
      { botId: 'bot-b', museAccountId: 'muse-b', profileId: 'profile-b' },
    ],
    agents: [
      { agentId: ' agent-x ', profileIds: [' profile-a ', 'profile-b'] },
      { agentId: 'agent-y', profileIds: ['profile-b'] },
    ],
  };
}

test('account access routes only the exact owner in private chats to the receiving bot', () => {
  const access = compileAccountAccess(accountAccessConfig());

  assert.deepEqual(access.resolveTelegramBinding('bot-a', 'owner', 'private'), {
    botId: 'bot-a', museAccountId: 'muse-a', profileId: 'profile-a',
  });
  assert.deepEqual(access.resolveTelegramBinding('bot-b', 'owner', 'private'), {
    botId: 'bot-b', museAccountId: 'muse-b', profileId: 'profile-b',
  });
  assert.equal(access.resolveTelegramBinding('unknown', 'owner', 'private'), undefined);
  assert.equal(access.resolveTelegramBinding('bot-a', 'bot-a', 'private'), undefined);
  assert.equal(access.resolveTelegramBinding('bot-a', ' owner ', 'private'), undefined);
  assert.equal(access.resolveTelegramBinding(' bot-a ', 'owner', 'private'), undefined);
  assert.equal(access.resolveTelegramBinding('bot-a', 'owner', 'group'), undefined);
  assert.equal(access.resolveTelegramBinding('bot-a', 'owner', undefined), undefined);
});

test('account access resolves only granted agent profiles and omits Telegram identity', () => {
  const config = accountAccessConfig();
  const access = compileAccountAccess(config);

  assert.deepEqual(access.resolveAgentProfile('agent-x', 'profile-a'), {
    museAccountId: 'muse-a', profileId: 'profile-a',
  });
  assert.deepEqual(access.resolveAgentProfile('agent-x', 'profile-b'), {
    museAccountId: 'muse-b', profileId: 'profile-b',
  });
  assert.deepEqual(access.resolveAgentProfile('agent-y', 'profile-b'), {
    museAccountId: 'muse-b', profileId: 'profile-b',
  });
  assert.equal(access.resolveAgentProfile('agent-y', 'profile-a'), undefined);
  assert.equal(access.resolveAgentProfile('agent-x', 'bot-a'), undefined);
  assert.equal(access.resolveAgentProfile(' agent-x ', 'profile-a'), undefined);
  assert.equal(access.resolveAgentProfile('constructor', 'profile-a'), undefined);
  assert.equal(access.resolveAgentProfile('owner', 'profile-a'), undefined);

  const telegramOnlyAccess = compileAccountAccess({ ...config, agents: [] });
  assert.equal(telegramOnlyAccess.resolveAgentProfile('agent-x', 'profile-a'), undefined);
  assert.ok(telegramOnlyAccess.resolveTelegramBinding('bot-a', 'owner', 'private'));
});

test('account access rejects malformed config and conflicting grants without echoing input', () => {
  const config = accountAccessConfig();
  const [firstBinding, secondBinding] = config.bindings;
  const [firstAgent] = config.agents;
  const bindingIdFields: (keyof typeof firstBinding)[] = ['botId', 'museAccountId', 'profileId'];
  const invalidConfigs = [
    null,
    [],
    { bindings: config.bindings, agents: [] },
    { ...config, ownerTelegramUserId: ' \t ' },
    { ...config, ownerTelegramUserId: 42 },
    { ...config, ownerTelegramUserId: ' bot-a ' },
    { ...config, 'private-input': true },
    { ...config, bindings: [] },
    { ...config, bindings: [{ ...firstBinding, 'private-input': true }] },
    ...bindingIdFields.map((field) => ({
      ...config,
      bindings: [firstBinding, { ...secondBinding, [field]: ` ${firstBinding[field]} ` }],
    })),
    { ...config, agents: {} },
    { ...config, agents: [null] },
    { ...config, agents: new Array(1) },
    { ...config, agents: [{ ...firstAgent, 'private-input': true }] },
    { ...config, agents: [{ ...firstAgent, agentId: '\n' }] },
    { ...config, agents: [firstAgent, { ...firstAgent, agentId: 'agent-x' }] },
    ...[[], 'profile-a', [42], [' '], ['private-input'], ['profile-a', ' profile-a ']].map((profileIds) => ({
      ...config,
      agents: [{ ...firstAgent, profileIds }],
    })),
  ];

  for (const input of invalidConfigs) {
    assert.throws(() => compileAccountAccess(input), /^Error: Invalid account access configuration$/);
  }
});

test('account access rejects inherited fields, extra array keys and accessors', () => {
  const config = accountAccessConfig();
  const [firstBinding] = config.bindings;
  const [firstAgent] = config.agents;
  let accessorCalls = 0;
  const accessorConfig = {
    ...config,
    get ownerTelegramUserId() {
      accessorCalls += 1;
      return 'owner';
    },
  };
  const invalidConfigs = [
    Object.setPrototypeOf({ ...config }, { inherited: true }),
    Object.assign(Object.create({ ownerTelegramUserId: 'owner' }), { bindings: config.bindings, agents: [] }),
    { ...config, bindings: [Object.setPrototypeOf({ ...firstBinding }, { inherited: true })] },
    { ...config, agents: [Object.create(firstAgent)] },
    { ...config, agents: Object.assign([...config.agents], { extra: true }) },
    { ...config, agents: [{ ...firstAgent, profileIds: Object.assign(['profile-a'], { extra: true }) }] },
    accessorConfig,
  ];

  for (const input of invalidConfigs) {
    assert.throws(() => compileAccountAccess(input), /^Error: Invalid account access configuration$/);
  }
  assert.equal(accessorCalls, 0);
});

test('account access snapshots config and prevents result mutations from changing permissions', () => {
  const config = accountAccessConfig();
  const access = compileAccountAccess(config);

  config.ownerTelegramUserId = 'someone-else';
  config.bindings[0].botId = 'another-bot';
  config.bindings[0].museAccountId = 'another-account';
  config.agents[0].agentId = 'another-agent';
  config.agents[1].profileIds.push('profile-a');

  const binding = access.resolveTelegramBinding('bot-a', 'owner', 'private');
  const profile = access.resolveAgentProfile('agent-x', 'profile-a');
  assert.ok(binding);
  assert.ok(profile);
  Reflect.set(binding, 'profileId', 'profile-b');
  Reflect.set(profile, 'museAccountId', 'another-account');

  assert.deepEqual(access.resolveTelegramBinding('bot-a', 'owner', 'private'), {
    botId: 'bot-a', museAccountId: 'muse-a', profileId: 'profile-a',
  });
  assert.deepEqual(access.resolveAgentProfile('agent-x', 'profile-a'), {
    museAccountId: 'muse-a', profileId: 'profile-a',
  });
  assert.equal(access.resolveTelegramBinding('bot-a', 'someone-else', 'private'), undefined);
  assert.equal(access.resolveTelegramBinding('another-bot', 'owner', 'private'), undefined);
  assert.equal(access.resolveAgentProfile('another-agent', 'profile-a'), undefined);
  assert.equal(access.resolveAgentProfile('agent-y', 'profile-a'), undefined);
});
