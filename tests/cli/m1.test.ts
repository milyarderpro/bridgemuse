import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Browser, CDPSession } from 'puppeteer-core';
import { openWorkspace, runM1 } from '../../src/cli/m1.ts';

function fixture(initialUrl: string, options: { signedIn?: boolean; loseOpenReply?: boolean; draft?: boolean } = {}) {
  const calls: string[] = [];
  const messages: string[] = [];
  let url = initialUrl;
  let opened = false;
  let picker = true;
  const page = {
    browser: () => browser,
    isClosed: () => false,
    url: () => url,
    close() { assert.fail('unexpected close'); },
    async goto(destination: string) { calls.push(`goto ${destination}`); url = destination; },
    async waitForSelector() {},
    async evaluate() { return { login: 'logged-in', editorReady: !options.draft }; },
    async bringToFront() { calls.push('front'); },
  };
  const target = { id: () => 'work', _targetId: 'work', type: () => 'page', url: page.url, page: async () => page };
  const pickerTarget = { _targetId: 'picker', type: () => 'other', url: () => 'chrome://profile-picker/' };
  const targets = () => [...(picker ? [pickerTarget] : []), ...(opened ? [target] : [])];
  const browser = new Proxy(Browser.prototype, {
    get(_prototype, member) {
      if (member === 'connected') return true;
      if (member === 'targets') return targets;
      if (member === 'waitForTarget') return async () => target;
      if (member === 'on' || member === 'off') return () => browser;
      throw new Error('unexpected browser operation');
    },
  });
  const cdp = new Proxy(CDPSession.prototype, {
    get(_prototype, member) {
      if (member === 'detached') return false;
      assert.equal(member, 'send');
      return async (command: string, params: unknown) => {
        switch (command) {
          case 'Browser.getAuthState':
            calls.push('auth');
            assert.deepEqual(params, { validateOnline: true });
            return { signedIn: options.signedIn ?? true };
          case 'Browser.getProfiles':
            calls.push('profiles');
            return { profiles: [{ id: 'trusted' }] };
          case 'Browser.createWindowForProfile':
            calls.push('open');
            assert.deepEqual(params, { profileId: 'trusted' });
            opened = true;
            if (options.loseOpenReply) throw new Error('private payload');
            return { targetId: 'work' };
          case 'Browser.getWindowForTarget':
            assert.ok(params && typeof params === 'object' && 'targetId' in params);
            return { windowId: params.targetId === 'work' ? 7 : 6 };
          case 'Target.getTargets':
            return { targetInfos: targets().map(t => ({ targetId: t._targetId, url: t.url(), type: t.type() })) };
          default: throw new Error('unexpected CDP command');
        }
      };
    },
  });
  const desktop = {
    owns: () => true,
    windows: () => [...(picker ? ['0x1'] : []), ...(opened ? ['0x2'] : [])],
    deletePicker(window: string) { assert.equal(window, '0x1'); calls.push('picker'); picker = false; },
  };
  const launch = async () => {
    calls.push('launch');
    return {
      prepare: (opening: () => void) => openWorkspace(browser, cdp, 'trusted', desktop, opening, async () => {}),
      async closeStartup() { calls.push('close'); return true; },
      async wait() { calls.push('wait'); },
      async disconnect() { calls.push('disconnect'); },
    };
  };
  return { calls, messages, run: () => runM1(launch, message => messages.push(message)) };
}

test('npm run m1 uses project Node and opens exactly one profile, then waits for owner exit', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts.m1, '/usr/bin/flock --nonblock --no-fork src/cli/m1.ts .tools/node24/bin/node src/cli/m1.ts');
  const session = fixture('chrome://new-tab-page/');
  assert.equal(await session.run(), 0);
  assert.deepEqual(session.calls, ['launch', 'auth', 'profiles', 'open', 'goto https://muse.ai/?aymh_complete=1',
    'picker', 'front', 'wait', 'disconnect']);
});

test('restored Muse page is reused without navigation', async () => {
  const session = fixture('https://muse.ai/');
  assert.equal(await session.run(), 0);
  assert.deepEqual(session.calls, ['launch', 'auth', 'profiles', 'open', 'picker', 'front', 'wait', 'disconnect']);
});

test('SDK login required stops before profile access and closes startup once', async () => {
  const session = fixture('about:blank', { signedIn: false });
  assert.equal(await session.run(), 1);
  assert.deepEqual(session.calls, ['launch', 'auth', 'close', 'disconnect']);
  assert.deepEqual(session.messages, ['M1: sdk-login-required']);
});

test('unconfirmed CDP handshake preserves the browser without a process signal', async () => {
  const source = readFileSync(new URL('../../src/cli/m1.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /child\.kill\(|process\.kill\(/);
  let cleanupChecks = 0;
  const messages: string[] = [];
  const exit = await runM1(async () => ({
    async prepare() { throw new Error('cdp-timeout'); },
    async closeStartup() { cleanupChecks += 1; return false; },
    async wait() { assert.fail('no browser control'); },
    async disconnect() {},
  }), message => messages.push(message));
  assert.equal(exit, 1);
  assert.equal(cleanupChecks, 1);
  assert.deepEqual(messages, [
    'M1: cdp-timeout',
    'M1: graceful shutdown unconfirmed; check the desktop before retrying.',
  ]);
});

test('lost open confirmation never retries or closes a possibly restored window', async () => {
  const session = fixture('about:blank', { loseOpenReply: true });
  assert.equal(await session.run(), 1);
  assert.deepEqual(session.calls, ['launch', 'auth', 'profiles', 'open', 'disconnect']);
  assert.doesNotMatch(session.messages.join(), /private|trusted/);
});

test('restored draft blocks readiness without navigation or closing the picker', async () => {
  const session = fixture('https://muse.ai/', { draft: true });
  assert.equal(await session.run(), 1);
  assert.deepEqual(session.calls, ['launch', 'auth', 'profiles', 'open', 'disconnect']);
  assert.equal(session.messages[0], 'M1: muse-unverified');
});

test('unknown restored page is preserved without retry, navigation or private output', async () => {
  const session = fixture('chrome://settings/private');
  assert.equal(await session.run(), 1);
  assert.deepEqual(session.calls, ['launch', 'auth', 'profiles', 'open', 'disconnect']);
  assert.doesNotMatch(session.messages.join(), /private|trusted|settings/);
});
