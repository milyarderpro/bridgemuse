import { compileAccountAccess } from './account-access.ts';
import { parsePrivateConfig, readBrowserProfileBinding, readPrivateConfig } from './browser-profile-bindings.ts';

export function parseTelegramConfig(json: string, profileId: string) {
  const input = parsePrivateConfig(json, 4);
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 4 ||
      !('token' in input && 'botId' in input && 'ownerTelegramUserId' in input && 'museAccountId' in input)) {
    throw new Error('Invalid Telegram configuration');
  }
  const { token, botId, ownerTelegramUserId, museAccountId } = input;
  if (typeof token !== 'string' || !/^[1-9]\d*:[\w-]+$/u.test(token) || token.split(':')[0] !== botId ||
      typeof botId !== 'string' || !Number.isSafeInteger(Number(botId)) || typeof ownerTelegramUserId !== 'string' ||
      !/^[1-9]\d*$/u.test(ownerTelegramUserId) || !Number.isSafeInteger(Number(ownerTelegramUserId))) {
    throw new Error('Invalid Telegram identity');
  }
  const access = compileAccountAccess({ ownerTelegramUserId, bindings: [{ botId, museAccountId, profileId }], agents: [] });
  const binding = access.resolveTelegramBinding(botId, ownerTelegramUserId, 'private');
  if (!binding || binding.profileId !== profileId || binding.museAccountId !== museAccountId) {
    throw new Error('Invalid Telegram binding');
  }
  return { token, ownerTelegramUserId, binding, access };
}

export function readTelegramConfig() {
  return parseTelegramConfig(readPrivateConfig('telegram.json'), readBrowserProfileBinding());
}
