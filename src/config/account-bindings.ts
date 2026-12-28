export interface AccountBinding {
  botId: string;
  museAccountId: string;
  profileId: string;
}

export function validateAccountBindings(input: unknown): AccountBinding[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new Error('Account bindings must be a non-empty array');
  }

  const seenBotIds = new Set<string>();
  const seenMuseAccountIds = new Set<string>();
  const seenProfileIds = new Set<string>();
  const bindings: AccountBinding[] = [];

  for (let index = 0; index < input.length; index += 1) {
    const entry: unknown = input[index];
    const label = `Account binding at index ${index}`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`${label} must be an object`);
    }

    for (const field of Reflect.ownKeys(entry)) {
      if (field !== 'botId' && field !== 'museAccountId' && field !== 'profileId') {
        throw new Error(`${label} contains an unexpected property`);
      }
    }

    bindings.push({
      botId: readUniqueId(entry, 'botId', seenBotIds, label),
      museAccountId: readUniqueId(entry, 'museAccountId', seenMuseAccountIds, label),
      profileId: readUniqueId(entry, 'profileId', seenProfileIds, label),
    });
  }

  return bindings;
}

function readUniqueId(
  entry: object,
  field: keyof AccountBinding,
  seenIds: Set<string>,
  label: string,
): string {
  const value: unknown = Object.getOwnPropertyDescriptor(entry, field)?.value;
  const id = typeof value === 'string' ? value.trim() : '';
  if (id === '') {
    throw new Error(`${label} must have a non-empty string ${field}`);
  }
  if (seenIds.has(id)) {
    throw new Error(`${label} has a duplicate ${field}`);
  }

  seenIds.add(id);
  return id;
}
