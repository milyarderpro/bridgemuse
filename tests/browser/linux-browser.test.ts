import assert from 'node:assert/strict';
import fs, { mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { readLoopbackEndpoint } from '../../src/browser/linux-browser-process.ts';
import { join } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  closeVerifiedBrowser, closeVerifiedStartupPicker, linuxBrowserLaunchOptions, matchesLinuxTargets, observeLinuxStartup,
} from '../../src/browser/linux-browser-control.ts';
import type { WindowTarget } from '../../src/browser/local-browser-inventory.ts';
import type { WorkspaceStage } from '../../src/browser/local-browser-platform.ts';
import {
  inspectLinuxDirectory, linuxDirectoryStatus, parseX11ClientIds, parseX11WindowPid, matchesOwnedLock, usesLocalBrowserDataDir,
} from '../../src/browser/linux-browser-evidence.ts';

function authorityFixture(context: TestContext) {
  const directory = mkdtempDisposableSync(join(tmpdir(), 'bridgemuse-xauthority-'));
  context.after(() => directory.remove());
  return { DISPLAY: ':90', HOME: directory.path } satisfies { DISPLAY: ':90'; HOME: string };
}

test('picker recovery: raw CDP permits the exact Linux companions only around the SDK work page', async () => {
  const targets: WindowTarget[] = [
    { id: 'picker', kind: 'picker', url: 'chrome://profile-picker/' },
    { id: 'work', kind: 'page', url: 'https://muse.ai/' },
  ];
  const picker = { targetId: 'picker', type: 'browser_ui', url: targets[0].url };
  const work = { targetId: 'work', type: 'page', url: targets[1].url };
  const tab = { targetId: 'work-tab', type: 'tab', url: work.url };
  const iframe = {
    targetId: 'frame', type: 'iframe', url: 'chrome-untrusted://new-tab-page/?fixture=1',
    parentId: work.targetId, parentFrameId: 'work-main-frame',
  };
  const omnibox = { targetId: 'omnibox-1', type: 'browser_ui', url: 'chrome://omnibox-popup.top-chrome/' };
  const secondOmnibox = {
    targetId: 'omnibox-2', type: 'browser_ui', url: 'chrome://omnibox-popup.top-chrome/omnibox_popup_aim.html',
  };
  const museInventory = [work, tab, omnibox, secondOmnibox];
  const newTabUrl = 'chrome://newtab/';
  const newTab = { ...tab, url: newTabUrl };
  const initialTargets: WindowTarget[] = [
    targets[0], { ...targets[1], url: newTabUrl },
    { id: secondOmnibox.targetId, kind: 'unknown', url: secondOmnibox.url },
  ];
  const initialInventory = [picker, { ...work, url: newTabUrl }, newTab, iframe, omnibox, secondOmnibox];
  const commands: string[] = [];
  let owned = true;
  const startupPicker = { targetId: 'picker', xWindow: '0x100a' };
  const proof = { targets, authorize: () => owned };
  const send = (xWindow: string) => { commands.push(xWindow); };

  assert.equal(matchesLinuxTargets(initialTargets, initialInventory, work.targetId), true,
    'the new-tab inventory accepts the exact omnibox AIM document in Puppeteer and raw CDP');
  assert.equal(matchesLinuxTargets(initialTargets, initialInventory.map((target) =>
    target === newTab ? { ...newTab, url: 'chrome://new-tab-page/' } : target), work.targetId), true);
  const googleBar = { ...iframe, url: 'chrome-untrusted://new-tab-page/one-google-bar' };
  const withGoogleBar = initialInventory.map(target => target === iframe ? googleBar : target);
  assert.equal(matchesLinuxTargets(initialTargets, withGoogleBar, work.targetId), true);
  assert.equal(matchesLinuxTargets(initialTargets,
    withGoogleBar.map(target => target === googleBar ? { ...googleBar, parentId: 'foreign' } : target), work.targetId), false);
  assert.equal(matchesLinuxTargets(initialTargets,
    withGoogleBar.map(target => target === googleBar ? { ...googleBar, url: `${googleBar.url}?fixture=1` } : target), work.targetId), true);
  assert.equal(matchesLinuxTargets(initialTargets,
    withGoogleBar.map(target => target === googleBar ? { ...googleBar, url: `${googleBar.url}/unknown` } : target), work.targetId), false);
  assert.equal(matchesLinuxTargets(initialTargets,
    initialInventory.map((target) => target === iframe ? { ...iframe, url: 'https://example.invalid/' } : target),
    work.targetId), false);
  assert.equal(matchesLinuxTargets(initialTargets, [...initialInventory, { ...iframe, targetId: 'extra-frame' }],
    work.targetId), false);
  assert.equal(matchesLinuxTargets(initialTargets,
    initialInventory.map((target) => target === iframe ? { ...iframe, url: `${iframe.url}${'x'.repeat(2_048)}` } : target),
    work.targetId), false);
  assert.equal(matchesLinuxTargets([targets[1]], museInventory, work.targetId), true);
  assert.equal(matchesLinuxTargets([targets[1]], museInventory, 'different-sdk-page'), false);

  for (const actual of [
    [{ ...picker, type: 'page' }, work, tab],
    [{ ...picker, url: 'about:blank' }, work, tab],
    [{ ...picker, targetId: 'replacement' }, work, tab],
    [picker, work, { ...tab, url: 'https://example.invalid/' }, omnibox, secondOmnibox],
    [picker, ...museInventory, { ...tab, targetId: 'extra-tab' }],
    [picker, ...museInventory, { ...work, targetId: 'foreign-page' }],
    [picker, ...museInventory, { ...omnibox, targetId: 'extra-omnibox' }],
    [picker, work, tab, omnibox, { ...secondOmnibox, url: `${secondOmnibox.url}?other=1` }],
    [picker, work, tab, omnibox, { ...secondOmnibox, url: `${omnibox.url}other.html` }],
    [picker, work, tab, { ...omnibox, url: 'chrome://settings/' }],
    [picker, work, tab, { ...omnibox, type: 'unknown' }],
    [picker, ...museInventory, { ...iframe, url: 'https://example.invalid/' }],
  ]) {
    await assert.rejects(() => closeVerifiedStartupPicker(startupPicker, proof, async () => actual, send, work.targetId));
  }
  await assert.rejects(() => closeVerifiedStartupPicker({ ...startupPicker, targetId: 'work' }, proof,
    async () => [picker, ...museInventory], send, work.targetId));
  await assert.rejects(() => closeVerifiedStartupPicker(startupPicker, proof, async () => {
    owned = false;
    return [picker, ...museInventory];
  }, send, work.targetId));
  assert.deepEqual(commands, []);
  owned = true;
  await assert.rejects(() => closeVerifiedStartupPicker(startupPicker, {
    ...proof,
    async refreshDraft() { owned = false; },
  }, async () => [picker, ...museInventory], send, work.targetId));
  assert.deepEqual(commands, []);
  owned = true;
  await closeVerifiedStartupPicker(startupPicker, proof, async () => [picker, ...museInventory], send, work.targetId);
  assert.deepEqual(commands, ['0x100a']);
});

test('startup audit requires repeated empty CDP and X11 evidence after auth', async () => {
  let authChecked = false;
  let reads = 0;
  let waitMs = 0;
  const stages: WorkspaceStage[] = [];
  const pickerId = await observeLinuxStartup({
    async authenticate() { authChecked = true; return 'login-required'; },
    hasControl: () => true,
    targets: () => [],
    windows: () => [],
    async readTargets() {
      assert.equal(authChecked, true);
      reads += 1;
      return [];
    },
    reportStage: stage => stages.push(stage),
  }, async (delayMs) => { waitMs += delayMs; });
  assert.equal(pickerId, undefined);
  assert.ok(reads > 1);
  assert.ok(waitMs >= 3_900);
  assert.deepEqual(stages, ['startup-sdk-auth', 'startup-sdk-login-required', 'startup-inventory']);
});

test('startup stages distinguish a failed SDK check from unsafe picker inventory', async () => {
  for (const failsAuth of [true, false]) {
    const stages: WorkspaceStage[] = [];
    const details = new Error('synthetic private error');
    await assert.rejects(observeLinuxStartup({
      async authenticate() {
        if (failsAuth) throw details;
        return 'authenticated';
      },
      hasControl: () => true,
      targets: () => [],
      windows: () => ['0x1'],
      async readTargets() {
        assert.equal(failsAuth, false);
        return [{ type: 'page', targetId: 'unexpected-target', url: 'about:blank' }];
      },
      reportStage: stage => stages.push(stage),
    }, async () => {}), failsAuth ? details : /Unexpected browser startup inventory/);
    assert.deepEqual(stages, failsAuth ? ['startup-sdk-auth'] : ['startup-sdk-auth', 'startup-inventory']);
  }
});

test('a cold start can prove its own endpoint beyond 15 seconds, but never after the deadline', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const input = new PassThrough();
  const desktop = authorityFixture(context);
  writeFileSync(join(desktop.HOME, '.Xauthority'), '', { mode: 0o600 });
  const options = linuxBrowserLaunchOptions(desktop);
  assert.equal(options.timeout, 60_000);
  assert.equal(options.protocolTimeout, 30_000);
  const endpoint = readLoopbackEndpoint(input, options.timeout);
  input.write('DevTools listening on ws://example.invalid:5555/devtools/browser/abc-def\n');
  context.mock.timers.tick(38_000);
  input.write('DevTools listening on ws://127.0.0.1:5555/devtools/browser/abc-def\n');
  assert.equal(await endpoint, 'ws://127.0.0.1:5555/devtools/browser/abc-def');
  input.end();
  const late = new PassThrough();
  const expired = readLoopbackEndpoint(late, options.timeout);
  context.mock.timers.tick(60_000);
  late.end('DevTools listening on ws://127.0.0.1:5555/devtools/browser/abc-def\n');
  assert.equal(await expired, undefined);
});

test('fixed Xfce launch preserves a valid explicit XAUTHORITY and allowlists the environment', (context) => {
  const base = authorityFixture(context);
  const authority = join(base.HOME, 'explicit-authority');
  writeFileSync(authority, '', { mode: 0o600 });
  const desktop = {
    ...base, XAUTHORITY: authority, UNRELATED: 'excluded',
  };
  const options = linuxBrowserLaunchOptions(desktop);
  assert.equal(options.executablePath, '/usr/bin/onebrowser-browser-stable');
  assert.equal(options.headless, false);
  assert.equal(options.defaultViewport, null);
  assert.equal(options.waitForInitialPage, false);
  assert.deepEqual(options.ignoreDefaultArgs, ['--password-store=basic', '--use-mock-keychain', 'about:blank']);
  assert.deepEqual(options.args, [
    '--remote-debugging-port=0', '--user-data-dir=/home/admin/.config/muse-bridge-vnc/1browser',
    '--no-first-run', '--no-startup-window',
  ]);
  assert.equal(options.env?.DISPLAY, ':90');
  assert.equal(options.env?.XAUTHORITY, authority);
  assert.equal(options.env?.UNRELATED, undefined);
});

test('XAUTHORITY falls back to an owned regular HOME/.Xauthority when omitted', (context) => {
  const desktop = authorityFixture(context);
  const authority = join(desktop.HOME, '.Xauthority');
  writeFileSync(authority, '', { mode: 0o600 });
  assert.equal(linuxBrowserLaunchOptions(desktop).env?.XAUTHORITY, authority);
});

test('XAUTHORITY rejects missing, non-regular and symlinked fallback files', (context) => {
  const desktop = authorityFixture(context);
  const authority = join(desktop.HOME, '.Xauthority');
  assert.throws(() => linuxBrowserLaunchOptions(desktop), /Xauthority file is not trusted/);
  const regular = join(desktop.HOME, 'real-authority');
  writeFileSync(regular, '', { mode: 0o600 });
  symlinkSync(regular, authority);
  assert.throws(() => linuxBrowserLaunchOptions(desktop), /Xauthority file is not trusted/);
  const directory = join(desktop.HOME, 'authority-directory');
  mkdirSync(directory);
  assert.throws(() => linuxBrowserLaunchOptions({ ...desktop, XAUTHORITY: directory }), /Xauthority file is not trusted/);
});

test('XAUTHORITY rejects a foreign file without falling back to a valid HOME/.Xauthority', (context) => {
  const desktop = authorityFixture(context);
  writeFileSync(join(desktop.HOME, '.Xauthority'), '', { mode: 0o600 });
  const authority = join(desktop.HOME, 'foreign-authority');
  writeFileSync(authority, '', { mode: 0o600 });
  // Simulate another UID without changing ownership or inspecting any real authority file.
  const lstat = fs.lstatSync;
  const mock = context.mock.method(fs, 'lstatSync', (path: fs.PathLike) => {
    const metadata = lstat(path);
    if (path === authority) metadata.uid += 1;
    return metadata;
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => linuxBrowserLaunchOptions({ ...desktop, XAUTHORITY: authority }), /Xauthority file is not trusted/);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('XAUTHORITY rejects an invalid explicit path or an untrusted HOME', (context) => {
  const desktop = authorityFixture(context);
  writeFileSync(join(desktop.HOME, '.Xauthority'), '', { mode: 0o600 });
  for (const XAUTHORITY of ['', 'relative-authority', join(desktop.HOME, 'missing')]) {
    assert.throws(() => linuxBrowserLaunchOptions({ ...desktop, XAUTHORITY }));
  }
  assert.throws(() => linuxBrowserLaunchOptions({ ...desktop, HOME: 'relative-home' }));
  const linkedHome = join(desktop.HOME, 'linked-home');
  symlinkSync(desktop.HOME, linkedHome);
  assert.throws(() => linuxBrowserLaunchOptions({ ...desktop, HOME: linkedHome }));
});

test('lock evidence does not follow dangling symlinks or treat an unreadable lock as free', () => {
  const missing = Object.assign(new Error('synthetic missing entry'), { code: 'ENOENT' });
  const denied = Object.assign(new Error('synthetic inaccessible entry'), { code: 'EACCES' });
  const free = {
    directoryIsTrusted: () => true,
    inspectLock: () => { throw missing; },
    hasConflictingProcess: () => false,
  };
  assert.equal(inspectLinuxDirectory(free), 'free');
  assert.equal(inspectLinuxDirectory({ ...free, inspectLock: () => ({ isSymbolicLink: () => true }) }), 'locked');
  assert.equal(inspectLinuxDirectory({ ...free, inspectLock: () => { throw denied; } }), 'unknown');
  assert.equal(inspectLinuxDirectory({ ...free, hasConflictingProcess: () => true }), 'foreign');
  assert.equal(inspectLinuxDirectory({ ...free, hasConflictingProcess: () => { throw denied; } }), 'unknown');
  assert.equal(inspectLinuxDirectory({ ...free, directoryIsTrusted: () => false }), 'unknown');
  assert.equal(matchesOwnedLock('xfce-host-401', 'xfce-host', 401), true);
  assert.equal(matchesOwnedLock('xfce-host-1401', 'xfce-host', 401), false);
  assert.equal(matchesOwnedLock('other-host-401', 'xfce-host', 401), false);
});

test('X11 evidence accepts only complete window IDs and positive PID properties', () => {
  assert.deepEqual(parseX11ClientIds('_NET_CLIENT_LIST(WINDOW): window id # 0x1a, 0x2b\n'), ['0x1a', '0x2b']);
  assert.deepEqual(parseX11ClientIds('_NET_CLIENT_LIST(WINDOW): window id # '), []);
  assert.equal(parseX11ClientIds('_NET_CLIENT_LIST(WINDOW): window id # 0x1a, 0x1a'), undefined);
  assert.equal(parseX11ClientIds('_NET_CLIENT_LIST(WINDOW): window id # 0x10;other'), undefined);
  assert.equal(parseX11WindowPid('_NET_WM_PID(CARDINAL) = 401\n'), 401);
  assert.equal(parseX11WindowPid('_NET_WM_PID(CARDINAL) = 0'), undefined);
  assert.equal(parseX11WindowPid('_NET_WM_PID: not found.'), undefined);
});

test('review: an exact data-dir argument is detected regardless of process name', () => {
  const dataDir = '/home/admin/.config/muse-bridge-vnc/1browser';
  const matches = usesLocalBrowserDataDir;
  assert.equal(matches('unrecognized-name\0--user-data-dir=' + dataDir + '\0'), true);
  assert.equal(matches('other\0--user-data-dir\0' + dataDir + '\0'), true);
  assert.equal(matches('other\0--user-data-dir=' + dataDir + '-extra\0'), false);
  assert.equal(matches('other\0--log=--user-data-dir=' + dataDir + '\0'), false);
  assert.equal(matches('--user-data-dir=' + dataDir + '\0'), false);
});

test('process scan ignores chrome-devtools unless its argv claims the Bridge data directory', (context) => {
  const dataDir = '/home/admin/.config/muse-bridge-vnc/1browser';
  const missing = Object.assign(new Error('synthetic missing lock'), { code: 'ENOENT' });
  const denied = Object.assign(new Error('synthetic unreadable proc entry'), { code: 'EACCES' });
  let name = 'chrome-devtools';
  let args = '';
  let unreadablePath: string | undefined;
  const mocks = [
    context.mock.method(fs, 'lstatSync', (path: fs.PathLike) => {
      if (path === `${dataDir}/SingletonLock`) throw missing;
      assert.equal(path, dataDir);
      return { isDirectory: () => true, uid: process.getuid?.() };
    }),
    context.mock.method(fs, 'realpathSync', (path: fs.PathLike) => {
      assert.equal(path, dataDir);
      return dataDir;
    }),
    context.mock.method(fs, 'readdirSync', (path: fs.PathLike) => {
      assert.equal(path, '/proc');
      if (path === unreadablePath) throw denied;
      return [{ name: '401', isDirectory: () => true }];
    }),
    context.mock.method(fs, 'readFileSync', (path: fs.PathLike) => {
      if (path === unreadablePath) throw denied;
      if (path === '/proc/401/cmdline') return `${name}\0${args}`;
      assert.equal(path, '/proc/401/comm');
      return `${name}\n`;
    }),
  ];
  syncBuiltinESMExports();
  try {
    assert.equal(linuxDirectoryStatus(), 'free');
    args = `--user-data-dir=${dataDir}\0`;
    assert.equal(linuxDirectoryStatus(), 'foreign');
    args = '';
    for (const browserName of ['chrome', 'chromium-browse', 'onebrowser-brow']) {
      name = browserName;
      assert.equal(linuxDirectoryStatus(), 'foreign', browserName);
    }
    name = 'chrome-devtools';
    for (const path of ['/proc', '/proc/401/cmdline', '/proc/401/comm']) {
      unreadablePath = path;
      assert.equal(linuxDirectoryStatus(), 'unknown', path);
    }
  } finally {
    for (const mock of mocks) mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('review: a lock appearing during the process scan blocks launch evidence', () => {
  let locked = false;
  const missing = Object.assign(new Error('synthetic missing lock'), { code: 'ENOENT' });
  assert.equal(inspectLinuxDirectory({
    directoryIsTrusted: () => true,
    inspectLock() { if (!locked) throw missing; },
    hasConflictingProcess() { locked = true; return false; },
  }), 'locked');
});

test('review: opt-in close checks raw CDP targets and resamples synchronously before sending', async () => {
  const page = { id: 'owned', kind: 'page', url: 'https://muse.ai/' } satisfies
    { id: string; kind: 'page'; url: string };
  const raw = { targetId: page.id, type: 'page', url: page.url };
  let commands = 0;
  let targetQueries = 0;
  let isCurrent = true;
  let targets = [raw];
  const guard = { targets: [page], authorize: () => isCurrent };
  async function readTargets() { targetQueries += 1; return targets; }
  async function sendClose() { commands += 1; }
  const close = closeVerifiedBrowser;
  await assert.rejects(() => close(false, guard, readTargets, sendClose));
  assert.equal(targetQueries, 0);
  for (const unexpected of [{ ...raw, targetId: 'hidden', type: 'tab' }, { ...raw, url: 'about:blank' }]) {
    targets = [unexpected];
    await assert.rejects(() => close(true, guard, readTargets, sendClose));
  }
  targets = [raw];
  await assert.rejects(() => close(true, guard, async () => {
    isCurrent = false;
    return targets;
  }, sendClose));
  assert.equal(commands, 0);
  isCurrent = true;
  await close(true, guard, readTargets, sendClose);
  assert.equal(commands, 1);
});

test('process close refreshes draft proof after reading raw targets', async () => {
  const page: WindowTarget = { id: 'work', kind: 'page', url: 'https://muse.ai/' };
  let hasDraft = false;
  let isDraftSafe = true;
  let commands = 0;
  const proof = {
    targets: [page],
    async refreshDraft() { isDraftSafe = !hasDraft; },
    authorize: () => isDraftSafe,
  };
  await assert.rejects(() => closeVerifiedBrowser(true, proof, async () => {
    hasDraft = true;
    return [{ targetId: page.id, type: 'page', url: page.url }];
  }, async () => { commands += 1; }));
  assert.equal(commands, 0);
});

test('Linux companions: explicit foreign metadata blocks inventory and process close', async (context) => {
  const page: WindowTarget = { id: 'work', kind: 'page', url: 'https://muse.ai/' };
  const work = { targetId: page.id, type: 'page', url: page.url, browserContextId: 'context-A' };
  const tab = { targetId: 'tab', type: 'tab', url: page.url, browserContextId: 'context-A' };
  const omnibox = { targetId: 'omnibox', type: 'browser_ui', url: 'chrome://omnibox-popup.top-chrome/' };
  const aim = { ...omnibox, targetId: 'aim', url: `${omnibox.url}omnibox_popup_aim.html` };
  const proof = { targets: [page], authorize: () => true };
  const popup = { id: omnibox.targetId, kind: 'unknown', url: omnibox.url } satisfies WindowTarget;
  assert.equal(matchesLinuxTargets([page], [work, tab, omnibox, aim], page.id), true);
  assert.equal(matchesLinuxTargets([page, popup], [work, tab, omnibox, aim], page.id), true);
  assert.equal(matchesLinuxTargets([page, popup], [work, tab, { ...omnibox, browserContextId: 'context-A' }, aim], page.id), true);
  const companion = { id: tab.targetId, kind: 'unknown', url: tab.url } satisfies WindowTarget;
  assert.equal(matchesLinuxTargets([page, companion], [work, tab], page.id), true);
  assert.equal(matchesLinuxTargets([page, companion], [work, { ...tab, type: 'page' }], page.id), false);
  assert.equal(matchesLinuxTargets([page, companion, companion], [work, tab], page.id), false);

  for (const [cause, actual] of [
    ['foreign tab context', [work, { ...tab, browserContextId: 'context-B' }, omnibox, aim]],
    ['foreign omnibox context', [work, tab, { ...omnibox, browserContextId: 'context-B' }, aim]],
    ['foreign omnibox parent', [work, tab, { ...omnibox, parentId: 'foreign' }, aim]],
  ] satisfies Array<[string, Parameters<typeof matchesLinuxTargets>[1]]>) {
    await context.test(`${cause}: matcher rejects`, () => {
      assert.equal(matchesLinuxTargets([page], actual, page.id), false);
      assert.equal(matchesLinuxTargets([page, popup], actual, page.id), false);
    });
    await context.test(`${cause}: no Browser.close`, async () => {
      let commands = 0;
      await assert.rejects(() => closeVerifiedBrowser(true, proof, async () => actual, async () => { commands += 1; }));
      assert.equal(commands, 0);
    });
  }
});

test('process close accepts the final Muse page with its tab and two omnibox targets', async () => {
  const page: WindowTarget = { id: 'owned', kind: 'page', url: 'https://muse.ai/' };
  const rawPage = { targetId: page.id, type: 'page', url: page.url };
  const tab = { targetId: 'tab', type: 'tab', url: page.url };
  const omnibox = { targetId: 'omnibox', type: 'browser_ui', url: 'chrome://omnibox-popup.top-chrome/' };
  const aim = { targetId: 'aim', type: 'browser_ui', url: `${omnibox.url}omnibox_popup_aim.html` };
  const finalTargets = [rawPage, tab, omnibox, aim];
  let commands = 0;
  let isCurrent = true;
  const proof = { targets: [page], authorize: () => isCurrent };
  async function sendClose() { commands += 1; }

  await closeVerifiedBrowser(true, proof, async () => finalTargets, sendClose);
  assert.equal(commands, 1);

  for (const targets of [
    [...finalTargets, { ...rawPage, targetId: 'foreign-page' }],
    [rawPage, { ...tab, url: 'https://example.invalid/' }, omnibox, aim],
    [...finalTargets, { ...tab, targetId: 'extra-tab' }],
    [...finalTargets, { targetId: 'iframe', type: 'iframe', url: page.url, parentId: page.id }],
    [...finalTargets, { targetId: 'picker', type: 'browser_ui', url: 'chrome://profile-picker/' }],
    [...finalTargets, { ...omnibox, targetId: 'extra-omnibox' }],
    [...finalTargets, { targetId: 'worker', type: 'service_worker', url: page.url }],
    [{ ...rawPage, url: 'https://muse.ai/changed' }, tab, omnibox, aim],
  ]) {
    await assert.rejects(() => closeVerifiedBrowser(true, proof, async () => targets, sendClose));
  }
  const invalidProofTargets: WindowTarget[][] = [
    [],
    [page, { ...page, id: 'extra' }],
    [page, { id: 'picker', kind: 'picker', url: 'chrome://profile-picker/' }],
  ];
  for (const targets of invalidProofTargets) {
    await assert.rejects(() => closeVerifiedBrowser(true, { ...proof, targets }, async () => finalTargets, sendClose));
  }
  await assert.rejects(() => closeVerifiedBrowser(true, proof, async () => {
    isCurrent = false;
    return finalTargets;
  }, sendClose));
  assert.equal(commands, 1);
});
