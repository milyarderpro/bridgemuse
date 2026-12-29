import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestContext } from 'node:test';
import { compileAccountAccess } from '../../src/config/account-access.ts';
import type { TaskInput } from '../../src/database/tasks.ts';
import type { AgentPrincipal, TelegramPrincipal, TelegramLocation } from '../../src/database/conversation-routes.ts';

export function databaseFile(context: TestContext): string {
  const storage = new URL('../../storage/', import.meta.url);
  mkdirSync(storage, { recursive: true });
  const folder = mkdtempSync(fileURLToPath(new URL('m1-t02-', storage)));
  context.after(() => rmSync(folder, { recursive: true }));
  return join(folder, 'bridge.sqlite');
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
