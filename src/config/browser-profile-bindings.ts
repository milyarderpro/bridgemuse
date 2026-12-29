import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';

export const PROVISIONED_PROFILE_LABEL = '01';

export function parseBrowserProfileBinding(json: string): string {
  const binding: unknown = JSON.parse(json);
  if (!binding || typeof binding !== 'object' || !Object.hasOwn(binding, PROVISIONED_PROFILE_LABEL) ||
      !(PROVISIONED_PROFILE_LABEL in binding) || Object.keys(binding).length !== 1) {
    throw new Error('Expected one binding for profile 01');
  }
  const profileId = binding[PROVISIONED_PROFILE_LABEL];
  // JSON.parse collapses repeated keys, including keys spelled with JSON escapes.
  const keys = [...json.matchAll(/"(?:\\[\s\S]|[^"\\])*"\s*(:)?/gu)].filter((match) => match[1]);
  if (keys.length !== 1 || typeof profileId !== 'string' || !profileId || profileId.trim() !== profileId) {
    throw new Error('Expected one exact browser profile ID');
  }
  return profileId;
}

export function readBrowserProfileBinding(): string {
  const path = new URL('../../storage/private/browser-profile-bindings.json', import.meta.url);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.uid !== process.getuid?.() || (file.mode & 0o077) !== 0) {
      throw new Error('Browser profile binding is not private');
    }
    return parseBrowserProfileBinding(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}
