import { OneBrowser } from '@1browser/sdk';
import type { Browser, CDPSession } from 'puppeteer-core';
import type { ProfilePage, ProfileSdk } from './session-control.ts';

interface ControlledSdkClient<Page> extends Pick<OneBrowser, 'ensureAuthenticated' | 'getProfiles'> {
  openProfilePage(profileId: string): Promise<ProfilePage<Page>>;
}

/** Use the existing browser-level CDP session. SDK 0.2.0 launch() would create a bootstrap page. */
export function createOneBrowserSdkAdapter(control: { browser: Browser; cdp: CDPSession },
  profileNames?: ReadonlyMap<string, string>,
) {
  const { browser, cdp } = control;
  // The pinned SDK exports this constructor at runtime but omits its arguments from index.d.ts.
  // Keep the version-sensitive call here and set the default too, for SDK-internal auth checks.
  const client: unknown = Reflect.construct(OneBrowser, [browser, cdp, {
    auth: { mode: 'error' },
  }]);
  if (!(client instanceof OneBrowser)) throw new Error('Unexpected 1Browser SDK client');
  const adapter = adaptOneBrowserClient(client, profileNames);
  return {
    ...adapter,
    async openProfilePage(profileId: string) {
      if (!browser.connected || cdp.detached) throw new Error('1Browser control is disconnected');
      return adapter.openProfilePage(profileId);
    },
  };
}

export function adaptOneBrowserClient<Page>(client: ControlledSdkClient<Page>,
  profileNames?: ReadonlyMap<string, string>,
): ProfileSdk<Page> {
  return {
    async authenticate() {
      try {
        const state = await client.ensureAuthenticated({ mode: 'error' });
        return state.signedIn === true ? 'authenticated' : 'login-required';
      } catch (error) {
        if (error instanceof Error && 'code' in error &&
            error.code === 'ERR_ONE_BROWSER_AUTH_INTERACTIVE_DISABLED') {
          return 'login-required';
        }
        throw error;
      }
    },
    async hasExactProfile(profileId) {
      const profiles = await client.getProfiles();
      const matches = profiles.filter((profile) => profile.id === profileId);
      if (matches.length !== 1) return false;
      const [profile] = matches;
      const expectedName = profileNames?.get(profileId);
      if (expectedName !== undefined) {
        const names = [profile.name, profile.localName];
        if (names.some((name) => name !== undefined && name !== expectedName)) return false;
      }
      return !profile.omitted && !profile.signinRequired && !profile.ephemeral;
    },
    async openProfilePage(profileId) {
      const opened = await client.openProfilePage(profileId);
      return { profileId: opened.profileId, targetId: opened.targetId, page: opened.page };
    },
  };
}
