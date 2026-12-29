import assert from 'node:assert/strict';
import test from 'node:test';
import { Browser, CDPSession } from 'puppeteer-core';
import { adaptOneBrowserClient, createOneBrowserSdkAdapter } from '../../src/browser/one-browser-sdk.ts';

test('pinned SDK constructor uses the injected control and opens only the requested profile window', async () => {
  const commands: string[] = [];
  const events: string[] = [];
  const page = { close() { throw new Error('unexpected page close'); } };
  const target = { id: () => 'target-a', page: async () => page };
  const browser = new Proxy(Browser.prototype, {
    get(_prototype, member) {
      switch (member) {
        case 'connected': return true;
        case 'targets': return () => [target];
        case 'on': return (event: string) => { events.push(`on:${event}`); };
        case 'off': return (event: string) => { events.push(`off:${event}`); };
        default: throw new Error(`Unexpected browser operation: ${String(member)}`);
      }
    },
  });
  let signedIn = false;
  const cdp = new Proxy(CDPSession.prototype, {
    get(_prototype, member) {
      if (member === 'detached') return false;
      assert.equal(member, 'send');
      return async (command: string, parameters: unknown) => {
        commands.push(command);
        switch (command) {
          case 'Browser.getAuthState':
            assert.deepEqual(parameters, { validateOnline: true });
            return { signedIn, state: signedIn ? 'signed_in' : 'expired' };
          case 'Browser.getProfiles': return { profiles: [{ id: 'profile-a' }] };
          case 'Browser.createWindowForProfile':
            assert.deepEqual(parameters, { profileId: 'profile-a' });
            return { targetId: 'target-a', windowId: 7 };
          default: throw new Error(`Unexpected CDP command: ${command}`);
        }
      };
    },
  });

  const adapter = createOneBrowserSdkAdapter({ browser, cdp });
  assert.equal(await adapter.authenticate(), 'login-required');
  signedIn = true;
  assert.equal(await adapter.authenticate(), 'authenticated');
  assert.equal(await adapter.hasExactProfile('profile-a'), true);
  assert.deepEqual(await adapter.openProfilePage('profile-a'), { profileId: 'profile-a', targetId: 'target-a', page });
  assert.deepEqual(commands, [
    'Browser.getAuthState', 'Browser.getAuthState', 'Browser.getProfiles', 'Browser.createWindowForProfile',
  ]);
  assert.deepEqual(events, ['on:targetcreated', 'off:targetcreated']);
});

test('review: the SDK refuses an open on a disconnected browser or detached CDP session', async () => {
  for (const state of [{ connected: false, detached: false }, { connected: true, detached: true }]) {
    const accesses: string[] = [];
    const browser = new Proxy(Browser.prototype, {
      get(_prototype, member) {
        if (member === 'connected') return state.connected;
        accesses.push(`browser:${String(member)}`);
        throw new Error('unexpected browser call');
      },
    });
    const cdp = new Proxy(CDPSession.prototype, {
      get(_prototype, member) {
        if (member === 'detached') return state.detached;
        accesses.push(`cdp:${String(member)}`);
        throw new Error('unexpected CDP call');
      },
    });
    const adapter = createOneBrowserSdkAdapter({ browser, cdp });
    await assert.rejects(() => adapter.openProfilePage('profile-a'), /control is disconnected/);
    assert.deepEqual(accesses, []);
  }
});

test('uses error-mode authentication, exact eligible profile lookup and SDK openProfilePage', async () => {
  const calls: unknown[] = [];
  const control = adaptOneBrowserClient({
    async ensureAuthenticated(options) {
      calls.push(options);
      return { signedIn: true };
    },
    async getProfiles() {
      return [
        { id: 'other', name: 'profile-a' }, { id: 'profile-a' },
        { id: 'omitted', omitted: true }, { id: 'locked', signinRequired: true },
        { id: 'ephemeral', ephemeral: true }, { id: 'duplicate' },
        { id: 'duplicate', omitted: true },
      ];
    },
    async openProfilePage(profileId) {
      calls.push(profileId);
      return { profileId, targetId: 'target-a', page: 'page-a' };
    },
  });
  assert.equal(await control.authenticate(), 'authenticated');
  assert.equal(await control.hasExactProfile('profile-a'), true);
  for (const profileId of ['missing', 'Profile-A', 'omitted', 'locked', 'ephemeral', 'duplicate']) {
    assert.equal(await control.hasExactProfile(profileId), false);
  }
  assert.deepEqual(await control.openProfilePage('profile-a'), {
    profileId: 'profile-a', targetId: 'target-a', page: 'page-a',
  });
  assert.deepEqual(calls, [{ mode: 'error' }, 'profile-a']);
});

test('profile 01 is corroborated by its exact SDK name when exposed and never resolved by name', async () => {
  let boundProfiles: Array<{ id: string; name?: string; localName?: string }> = [];
  const sdk = adaptOneBrowserClient({
    async ensureAuthenticated() { return { signedIn: true }; },
    async getProfiles() { return [{ id: 'other-id', name: '01' }, ...boundProfiles]; },
    async openProfilePage() { assert.fail('lookup must not open a window'); },
  }, new Map([['bound-id', '01']]));
  assert.equal(await sdk.hasExactProfile('bound-id'), false);
  for (const name of ['1', '01 ', '', 'previous-name']) {
    boundProfiles = [{ id: 'bound-id', name }];
    assert.equal(await sdk.hasExactProfile('bound-id'), false);
  }
  boundProfiles = [{ id: 'bound-id', name: '01' }];
  assert.equal(await sdk.hasExactProfile('bound-id'), true);
  boundProfiles = [{ id: 'bound-id', name: '01', localName: 'previous-name' }];
  assert.equal(await sdk.hasExactProfile('bound-id'), false);
  boundProfiles = [{ id: 'bound-id', localName: '01' }];
  assert.equal(await sdk.hasExactProfile('bound-id'), true);
  boundProfiles.push({ id: 'bound-id' });
  assert.equal(await sdk.hasExactProfile('bound-id'), false);
  boundProfiles = [{ id: 'bound-id' }];
  assert.equal(await sdk.hasExactProfile('bound-id'), true);
});

test('distinguishes manual SDK login from a transport failure', async () => {
  const loginError = Object.assign(new Error('synthetic private detail'), {
    code: 'ERR_ONE_BROWSER_AUTH_INTERACTIVE_DISABLED',
  });
  const transportError = new Error('synthetic disconnect');
  let failure = loginError;
  const control = adaptOneBrowserClient({
    async ensureAuthenticated() { throw failure; },
    async getProfiles() { throw new Error('unexpected lookup'); },
    async openProfilePage() { throw new Error('unexpected open'); },
  });
  assert.equal(await control.authenticate(), 'login-required');
  failure = Object.assign(transportError, { code: 'TRANSPORT_ERROR' });
  await assert.rejects(() => control.authenticate(), (error) => error === transportError);
});
