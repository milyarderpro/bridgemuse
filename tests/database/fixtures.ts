import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { compileAccountAccess } from '../../src/config/account-access.ts';
import type { TaskInput } from '../../src/database/tasks.ts';
import type { AgentPrincipal, TelegramPrincipal, TelegramLocation } from '../../src/database/conversation-routes.ts';

export function databaseFile(context: TestContext): string {
  const directory = mkdtempDisposableSync(join(tmpdir(), 'bridgemuse-database-'));
  context.after(() => directory.remove());
  return join(directory.path, 'bridge.sqlite');
}

export function trustedAccess({ grantAgentX = true, accountA = 'account-a' } = {}) {
  return compileAccountAccess({
    ownerTelegramUserId: '42',
    bindings: [
      { botId: 'bot-a', profileId: 'profile-a', museAccountId: accountA },
      { botId: 'bot-b', profileId: 'profile-b', museAccountId: 'account-b' },
    ],
    agents: [
      ...(grantAgentX ? [{ agentId: 'agent-x', profileIds: ['profile-a', 'profile-b'] }] : []),
      { agentId: 'agent-y', profileIds: ['profile-a'] },
    ],
  });
}

export function owner(
  botId = 'bot-a',
  location: TelegramLocation = { kind: 'topic', telegramTopicId: '1' },
): TelegramPrincipal {
  return { kind: 'telegram', botId, chatId: '42', senderUserId: '42', chatType: 'private', location };
}

export function agent(agentId: string): AgentPrincipal {
  return { kind: 'agent', agentId };
}

export function prompt(taskId: string, conversationId = 'side'): TaskInput {
  return { taskId, requestId: `request-${taskId}`, conversationId, instruction: 'same', inputCount: 0, mode: 'manual' };
}
