import { validateAccountBindings, type AccountBinding } from './account-bindings.ts';

export type AgentProfile = Readonly<Pick<AccountBinding, 'profileId' | 'museAccountId'>>;

export interface AccountAccess {
  /** Use the receiving bot and sender identities supplied by the Telegram adapter. */
  resolveTelegramBinding(botId: unknown, senderUserId: unknown, chatType: unknown): Readonly<AccountBinding> | undefined;
  /** The agent ID comes from the authenticated caller context. This grants profile access only. */
  resolveAgentProfile(trustedAgentId: string, profileId: string): AgentProfile | undefined;
}

export function compileAccountAccess(input: unknown): AccountAccess {
  try {
    const [ownerInput, bindingsInput, agentsInput] = readConfigFields(input, ['ownerTelegramUserId', 'bindings', 'agents']);
    const ownerTelegramUserId = readConfigId(ownerInput);
    const bindingEntries = readConfigArray(bindingsInput).map((entry) => {
      const [botId, museAccountId, profileId] = readConfigFields(entry, ['botId', 'museAccountId', 'profileId']);
      return { botId, museAccountId, profileId };
    });
    const bindings = validateAccountBindings(bindingEntries);
    const bindingsByBotId = new Map<string, Readonly<AccountBinding>>();
    const profilesById = new Map<string, AgentProfile>();
    for (const binding of bindings) {
      const { botId, museAccountId, profileId } = binding;
      if (botId === ownerTelegramUserId) {
        throw invalidConfig();
      }
      bindingsByBotId.set(botId, Object.freeze(binding));
      profilesById.set(profileId, Object.freeze({ profileId, museAccountId }));
    }
    const grantsByAgentId = readAgentGrants(agentsInput, profilesById);

    const access: AccountAccess = {
      resolveTelegramBinding(botId, senderUserId, chatType) {
        if (chatType !== 'private' || senderUserId !== ownerTelegramUserId || typeof botId !== 'string') {
          return undefined;
        }
        return bindingsByBotId.get(botId);
      },
      resolveAgentProfile(trustedAgentId, profileId) {
        return grantsByAgentId.get(trustedAgentId)?.get(profileId);
      },
    };
    return Object.freeze(access);
  } catch {
    // Errors from inspecting an unknown object can contain arbitrary input text.
    throw invalidConfig();
  }
}

function readAgentGrants(input: unknown, profilesById: ReadonlyMap<string, AgentProfile>) {
  const grantsByAgentId = new Map<string, ReadonlyMap<string, AgentProfile>>();
  for (const entry of readConfigArray(input)) {
    const [agentInput, profileIdsInput] = readConfigFields(entry, ['agentId', 'profileIds']);
    const agentId = readConfigId(agentInput);
    const profileIds = readConfigArray(profileIdsInput);
    if (grantsByAgentId.has(agentId) || profileIds.length === 0) {
      throw invalidConfig();
    }

    const grants = new Map<string, AgentProfile>();
    for (const profileInput of profileIds) {
      const profileId = readConfigId(profileInput);
      const profile = profilesById.get(profileId);
      if (profile === undefined || grants.has(profileId)) {
        throw invalidConfig();
      }
      grants.set(profileId, profile);
    }
    grantsByAgentId.set(agentId, grants);
  }
  return grantsByAgentId;
}

function readConfigFields(input: unknown, fields: readonly string[]): unknown[] {
  if (typeof input !== 'object' || input === null) {
    throw invalidConfig();
  }
  const prototype: unknown = Object.getPrototypeOf(input);
  if ((prototype !== Object.prototype && prototype !== null) || Reflect.ownKeys(input).length !== fields.length) {
    throw invalidConfig();
  }
  return fields.map((field) => readOwnConfigValue(input, field));
}

function readConfigArray(input: unknown): unknown[] {
  if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype) {
    throw invalidConfig();
  }
  const length = input.length;
  // A JSON array has one own property per index, plus its length.
  if (Reflect.ownKeys(input).length !== length + 1) {
    throw invalidConfig();
  }
  return Array.from({ length }, (_, index) => readOwnConfigValue(input, String(index)));
}

function readOwnConfigValue(input: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(input, key);
  if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
    throw invalidConfig();
  }
  return descriptor.value;
}

function readConfigId(input: unknown): string {
  const id = typeof input === 'string' ? input.trim() : '';
  if (id === '') {
    throw invalidConfig();
  }
  return id;
}

function invalidConfig(): Error {
  return new Error('Invalid account access configuration');
}
