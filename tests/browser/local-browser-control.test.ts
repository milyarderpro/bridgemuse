import assert from 'node:assert/strict';
import test from 'node:test';
import { LocalBrowserControl } from '../../src/browser/local-browser-control.ts';
import type { LocalBrowserPlatform, ManagedBrowser, WindowTarget } from '../../src/browser/local-browser-control.ts';
import { BrowserSession } from '../../src/browser/browser-session.ts';
import { matchesLinuxTargets, observeLinuxStartup } from '../../src/browser/linux-browser-control.ts';
import type { StartupPicker } from '../../src/browser/local-browser-inventory.ts';
import type { CloseCapableBrowser } from '../../src/browser/owned-browser-generation.ts';
import type { WorkspaceIdentity, WorkspaceStage } from '../../src/browser/local-browser-platform.ts';
import type { BlockReason, MuseReadiness, OwnerAlert } from '../../src/browser/session-control.ts';

const location = {
  display: ':90', xdgDataDir: '/home/admin/.config/muse-bridge-vnc/1browser',
} satisfies Parameters<LocalBrowserControl<string>['observe']>[0];

function fixture(allowClose = true, audit?: (browser: ManagedBrowser<string>) => Promise<StartupPicker | undefined>) {
  const calls: string[] = [];
  const stages: WorkspaceStage[] = [];
  const state: {
    directory: ReturnType<LocalBrowserPlatform<string>['directoryStatus']>;
    ownership: ReturnType<ManagedBrowser<string>['ownership']>;
    connected: boolean;
    targets: WindowTarget[];
    windows: string[];
    canUseMuse: boolean;
    rawPickerInventoryKnown: boolean;
    launchUncertain?: boolean;
    beforeClose?: () => void;
    beforePickerClose?: () => void;
    onStage?: (stage: WorkspaceStage) => void;
    pageUrl?: string;
    museReady?: boolean;
  } = {
    directory: 'free', ownership: 'owned', connected: true, canUseMuse: true, rawPickerInventoryKnown: true,
    targets: [{ id: 'picker', url: 'chrome://profile-picker/', kind: 'picker' }], windows: ['0x1'],
  };
  const windowIds = new Map([['picker', 1], ['work', 2], ['extra', 3]]);
  let launchPicker: StartupPicker | undefined;
  let opens = 0;
  let targetChanged: () => void = () => {};
  const runtime: CloseCapableBrowser<string> = {
    get launchPicker() { return launchPicker; },
    sdk: {
      async authenticate() { return 'authenticated'; },
      async hasExactProfile() { return true; },
      async openProfilePage(profileId) {
        calls.push(`open:${profileId}`);
        state.pageUrl = undefined;
        opens += 1;
        const targetId = opens === 1 ? 'work' : `work-${opens}`;
        windowIds.set(targetId, opens + 1);
        state.targets.push({ id: targetId, url: 'about:blank', kind: 'page' });
        state.windows.push(`0x${opens + 1}`);
        targetChanged();
        return { profileId, targetId, page: 'page-a' };
      },
    },
    ownership: () => state.ownership,
    isConnected: () => state.connected,
    isLivePage: ({ page }) => page === 'page-a',
    pageUrl: () => state.pageUrl ?? state.targets.find(({ kind }) => kind === 'page')?.url ?? '',
    targets: () => state.targets.map((target) => ({ ...target })),
    windows: () => [...state.windows],
    async windowId(targetId) { return windowIds.get(targetId); },
    async verifyTargets(targets) { return state.rawPickerInventoryKnown && targets.every(({ kind }) => kind !== 'unknown'); },
    onTargetChange(listener) { targetChanged = listener; },
    async closePicker(targetId, proof) {
      state.beforePickerClose?.();
      await proof.refreshDraft?.();
      if (!proof.authorize()) throw new Error('Synthetic picker close proof rejected');
      if (targetId !== launchPicker?.targetId) throw new Error('Synthetic picker ID changed');
      const work = proof.targets.find(({ kind }) => kind === 'page');
      if (!work || windowIds.get(work.id) !== proof.workWindowId) throw new Error('Synthetic work window changed');
      proof.markCloseAttempted();
      calls.push(`picker:${targetId}`);
      state.targets = state.targets.filter(({ id }) => id !== targetId);
      state.windows = state.windows.filter((id) => id !== launchPicker?.xWindow);
      targetChanged();
    },
    async navigate(page, from) {
      calls.push(`navigate:${page}:${from}`);
      state.pageUrl = 'https://muse.ai/';
      state.targets = state.targets.map((target) => target.kind === 'page' ? { ...target, url: 'https://muse.ai/' } : target);
      targetChanged();
    },
    async closeNormally() { assert.fail('close bypassed the final guard'); },
    guardedClose: allowClose ? async (proof) => {
      state.beforeClose?.();
      if (!proof.authorize()) throw new Error('Synthetic close proof rejected');
      calls.push('close');
    } : undefined,
  };
  const makeControl = (reconnect?: LocalBrowserPlatform<string>['reconnect']) => new LocalBrowserControl<string>({
    profileIds: ['profile-a'],
    reportStage(stage) {
      stages.push(stage);
      state.onStage?.(stage);
    },
    platform: {
      directoryStatus: () => state.directory,
      reconnect,
      async launch() {
        calls.push('launch');
        if (state.launchUncertain) throw new Error('synthetic launch acknowledgement lost');
        state.ownership = 'owned';
        const [picker] = state.targets;
        launchPicker = state.rawPickerInventoryKnown && state.targets.length === 1 &&
          picker.kind === 'picker' && state.windows.length === 1 ? { targetId: picker.id, xWindow: state.windows[0] } : undefined;
        if (audit) launchPicker = await audit(runtime);
        return runtime;
      },
    },
    async prepareMuse() {
      calls.push('prepare');
      if (state.museReady === false) return undefined;
      return { isSafe: () => state.canUseMuse };
    },
  });
  return { control: makeControl(), makeControl, state, calls, stages, changeTargets: () => targetChanged(), runtime, windowIds };
}

test('a cold launch records the verified workspace and restart binds the same page without any browser effects', async () => {
  const { runtime, state, makeControl, calls, changeTargets } = fixture(false);
  let saved: WorkspaceIdentity | undefined;
  runtime.rememberWorkspace = (workspace) => { saved = workspace; };
  runtime.disconnect = async () => { calls.push('disconnect'); };
  const sessionFor = (control: LocalBrowserControl<string>) => new BrowserSession({ processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() { return { login: 'logged-in', editorReady: true }; },
    async alertOwner() { assert.fail('unexpected alert'); },
  });
  const reconnect = async () => {
    assert.ok(saved);
    calls.push('reconnect');
    return { browser: runtime, page: { ...saved, page: 'page-a' }, workspace: saved };
  };
  const cold = makeControl(reconnect);
  assert.equal(await cold.reconnectIfOccupied(), false);
  assert.equal(calls.length, 0);
  await cold.start();
  const before = await sessionFor(cold).ensureReady('profile-a');
  assert.equal(before.status, 'ready');
  assert.deepEqual(saved, { profileId: 'profile-a', targetId: 'work', windowId: 2, xWindow: '0x2' });
  await cold.disconnect();

  state.directory = 'locked';
  const restarted = makeControl(reconnect);
  assert.equal(await restarted.reconnectIfOccupied(), true);
  const session = sessionFor(restarted);
  const after = await session.ensureReady('profile-a');
  if (before.status !== 'ready' || after.status !== 'ready') assert.fail('expected cold and restarted workspace');
  assert.equal(after.page.targetId, before.page.targetId);
  assert.equal(after.page.page, before.page.page);
  assert.deepEqual(calls.slice(calls.indexOf('reconnect')), ['reconnect', 'prepare']);

  state.targets = [];
  state.windows = [];
  changeTargets();
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'surface-unsafe' });
  await restarted.disconnect();
  assert.deepEqual(calls.slice(calls.indexOf('reconnect')), ['reconnect', 'prepare', 'disconnect']);
});

test('an unavailable proven browser can reconnect on a fresh readiness check without launching or changing the target', async () => {
  const { runtime, state, makeControl, calls } = fixture(false);
  state.directory = 'locked';
  state.targets = [{ id: 'work', kind: 'page', url: 'https://muse.ai/' }];
  state.windows = ['0x2'];
  const workspace = { profileId: 'profile-a', targetId: 'work', windowId: 2, xWindow: '0x2' };
  let canConnect = false;
  const control = makeControl(async () => {
    calls.push('reconnect');
    if (!canConnect) throw new Error('Synthetic transport failure');
    state.connected = true;
    return { browser: runtime, workspace, page: { ...workspace, page: 'page-a' } };
  });
  await assert.rejects(() => control.reconnectIfOccupied(), /Synthetic transport failure/);
  assert.equal(await control.observe(location, 'profile-a').then(result => result.status), 'locked');
  canConnect = true;
  await control.start();
  assert.equal((await control.observe(location, 'profile-a')).status, 'owned-connected');
  state.connected = false;
  canConnect = false;
  assert.deepEqual(await control.observe(location, 'profile-a'), { status: 'owned-disconnected' });
  canConnect = true;
  const reconnected = await control.observe(location, 'profile-a');
  assert.equal(reconnected.status, 'owned-connected');
  if (reconnected.status !== 'owned-connected' || reconnected.surface.status !== 'present') assert.fail('Workspace unavailable');
  assert.equal(reconnected.surface.page.targetId, workspace.targetId);
  assert.deepEqual(calls, ['reconnect', 'reconnect', 'prepare', 'reconnect', 'reconnect', 'prepare']);
});

for (const unsafe of ['legacy', 'profile', 'target', 'CDP window', 'X11 window', 'extra tab', 'side chat', 'login', 'draft', 'drift'] as const) {
  test(`locked startup holds ${unsafe} without falling back to launch, open or close`, async () => {
    const { runtime, state, makeControl, calls, windowIds, stages } = fixture(false);
    state.directory = 'locked';
    state.targets = [{ id: 'work', kind: 'page', url: 'https://muse.ai/' }];
    state.windows = ['0x2'];
    runtime.disconnect = async () => { calls.push('disconnect'); };
    const workspace = { profileId: 'profile-a', targetId: 'work', windowId: 2, xWindow: '0x2' };
    if (unsafe === 'CDP window') windowIds.set('work', 3);
    if (unsafe === 'X11 window') state.windows = ['0x3'];
    if (unsafe === 'extra tab') state.targets.push({ id: 'extra', kind: 'page', url: 'https://muse.ai/' });
    if (unsafe === 'side chat') state.targets[0].url = 'https://muse.ai/side';
    if (unsafe === 'login') state.museReady = false;
    if (unsafe === 'draft') state.canUseMuse = false;
    if (unsafe === 'drift') state.onStage = (stage) => {
      if (stage === 'startup-reconnect-muse') windowIds.set('work', 8);
    };
    const control = makeControl(async () => {
      calls.push('reconnect');
      if (unsafe === 'legacy') throw new Error('Missing provenance');
      const page = { profileId: unsafe === 'profile' ? 'foreign-profile' : workspace.profileId,
        targetId: unsafe === 'target' ? 'different-target' : workspace.targetId, page: 'page-a' };
      return { browser: runtime, workspace, page };
    });
    await assert.rejects(() => control.start());
    state.directory = 'free';
    await assert.rejects(() => control.start());
    assert.equal((await control.observe(location, 'profile-a')).status, 'unknown');
    assert.equal(stages.at(-1), unsafe === 'legacy' ? undefined :
      unsafe === 'login' || unsafe === 'draft' ? 'startup-reconnect-muse' : 'startup-reconnect-target');
    assert.deepEqual(calls, unsafe === 'legacy' ? ['reconnect'] :
      ['reconnect', ...(['login', 'draft', 'drift'].includes(unsafe) ? ['prepare'] : []), 'disconnect']);
  });
}

test('bound chat checks skip SDK and read-side desktop scans but reject silent drift', async () => {
  const { control, runtime, state, windowIds } = fixture();
  let scans = 0;
  let authentications = 0;
  let rawChecks = 0;
  let logins = 0;
  let driftDuringLogin: (() => void) | undefined;
  runtime.windows = () => { scans++; return [...state.windows]; };
  runtime.sdk.authenticate = async () => { authentications++; return 'authenticated'; };
  runtime.verifyTargets = async () => { rawChecks++; return state.rawPickerInventoryKnown; };
  const session = new BrowserSession({ processControl: control, bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() {
      logins++;
      driftDuringLogin?.();
      return { login: 'logged-in', editorReady: state.canUseMuse };
    },
    async alertOwner() { assert.fail('unexpected alert'); } });
  await control.start();
  const result = await session.ensureReady('profile-a');
  if (result.status !== 'ready') assert.fail(result.reason);
  assert.ok(authentications && scans);
  const cold = { scans, authentications, rawChecks, logins };
  const read = () => session.recheckReadyPage(result.page, 'read');
  const warm = await read();
  if (warm.status !== 'ready') assert.fail(warm.reason);
  assert.ok(await warm.isCurrent?.());
  assert.equal(scans, cold.scans);
  assert.equal((await session.recheckReadyPage(result.page, 'insert')).status, 'ready');
  state.canUseMuse = false;
  assert.equal((await session.recheckDraftPage(result.page, 'send')).status, 'ready');
  assert.equal(scans, cold.scans + 2);
  assert.equal(authentications, cold.authentications);
  assert.equal(logins, cold.logins + 3);
  assert.equal(rawChecks, cold.rawChecks + 7);
  assert.equal((await read()).status, 'blocked');
  assert.equal(await warm.isCurrent?.(), false);
  state.canUseMuse = true;
  assert.equal((await read()).status, 'ready');
  assert.ok(authentications > cold.authentications);
  for (const drift of [() => windowIds.set('work', 9), () => state.rawPickerInventoryKnown = false]) {
    driftDuringLogin = drift;
    const before = authentications;
    assert.equal((await session.recheckReadyPage(result.page, 'insert')).status, 'blocked');
    assert.equal(authentications, before);
    driftDuringLogin = undefined;
    state.rawPickerInventoryKnown = true;
    windowIds.set('work', 2);
    assert.equal((await read()).status, 'ready');
    const proof = await read();
    if (proof.status !== 'ready') assert.fail(proof.reason);
    const beforeDrift = authentications;
    drift(); // No target event between the DOM evaluation and consuming the snapshot.
    assert.equal(await proof.isCurrent?.(), false);
    state.rawPickerInventoryKnown = true;
    windowIds.set('work', 2);
    assert.equal((await read()).status, 'ready');
    assert.ok(authentications > beforeDrift);
  }
  for (const change of [() => windowIds.set('work', 9), () => state.rawPickerInventoryKnown = false,
    () => state.pageUrl = 'https://foreign.invalid/', () => state.ownership = 'unknown' as const]) {
    change();
    assert.equal((await read()).status, 'blocked');
    windowIds.set('work', 2);
    state.rawPickerInventoryKnown = true;
    state.pageUrl = undefined;
    state.ownership = 'owned';
    assert.equal((await read()).status, 'ready');
  }
  state.windows.push('extra');
  assert.equal((await session.recheckReadyPage(result.page, 'insert')).status, 'blocked');
});

async function verifyPreparedWorkspace(control: LocalBrowserControl<string>) {
  const held = await control.observe(location, 'profile-a');
  if (held.status !== 'owned-connected' || held.surface.status !== 'preparation-pending') {
    assert.fail('expected a held workspace');
  }
  assert.ok(await held.surface.resumePreparation(async (page) => {
    assert.deepEqual(page, { profileId: 'profile-a', targetId: 'work', page: 'page-a' });
    return true;
  }));
}

test('starts explicitly, denies conflicts and only relaunches a proven owned dead generation', async () => {
  const { control, state, calls } = fixture();
  assert.deepEqual(calls, []);
  for (const directory of ['locked', 'foreign', 'unknown'] satisfies Array<typeof state.directory>) {
    state.directory = directory;
    await assert.rejects(() => control.start());
  }
  assert.deepEqual(calls, []);
  state.directory = 'free';
  await control.start();
  const first = await control.observe(location, 'profile-a');
  assert.equal(first.status, 'owned-connected');
  if (first.status !== 'owned-connected') return;
  state.connected = false;
  assert.deepEqual(await control.observe(location, 'profile-a'), { status: 'owned-disconnected' });
  await assert.rejects(() => control.relaunchIfStillDead(location, first.processId));
  state.ownership = 'dead';
  state.directory = 'locked';
  await assert.rejects(() => control.relaunchIfStillDead(location, first.processId));
  state.directory = 'free';
  assert.deepEqual(await control.observe(location, 'profile-a'), {
    status: 'owned-dead', processId: first.processId, directory: 'free',
  });
  await assert.rejects(() => control.relaunchIfStillDead(location, 'not-the-generation'));
  state.connected = true;
  const restart = control.relaunchIfStillDead(location, first.processId);
  await assert.rejects(() => control.relaunchIfStillDead(location, first.processId));
  await restart;
  const second = await control.observe(location, 'profile-a');
  assert.equal(second.status, 'owned-connected');
  if (second.status !== 'owned-connected') return;
  assert.notEqual(second.processId, first.processId);
  assert.deepEqual(calls, ['launch', 'launch']);
});

test('does not start another child after an uncertain launch even if the directory appears free', async () => {
  const { control, state, calls } = fixture();
  state.launchUncertain = true;
  await assert.rejects(() => control.start());
  await assert.rejects(() => control.start());
  assert.deepEqual(await control.observe(location, 'profile-a'), { status: 'unknown' });
  assert.deepEqual(calls, ['launch']);
});

test('normal-close observation and disconnect reach the owned generation without requesting a close', async () => {
  const { control, calls, runtime } = fixture();
  const closed = Promise.withResolvers<void>();
  runtime.waitForNormalClose = () => { calls.push('wait'); return closed.promise; };
  runtime.disconnect = async () => { calls.push('disconnect'); };
  await assert.rejects(() => control.waitForNormalClose());
  await control.start();
  const waiting = control.waitForNormalClose();
  assert.deepEqual(calls, ['launch', 'wait']);
  closed.resolve();
  await waiting;
  await control.disconnect();
  assert.deepEqual(calls, ['launch', 'wait', 'disconnect']);
  assert.deepEqual(await control.observe(location, 'profile-a'), { status: 'unknown' });
});

test('losing the SDK open acknowledgement preserves the work target without retrying', async () => {
  const { control, calls, runtime, state } = fixture();
  const open = runtime.sdk.openProfilePage;
  runtime.sdk.openProfilePage = async (profileId) => {
    await open(profileId);
    throw new Error('Lost open reply');
  };
  const session = new BrowserSession({
    processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() { assert.fail('unacknowledged page'); },
    async alertOwner() { assert.fail('unexpected owner alert'); },
  });
  await control.start();
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'open-uncertain' });
  state.connected = false;
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'control-disconnected' });
  state.connected = true;
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'surface-unsafe' });
  assert.deepEqual(calls, ['launch', 'open:profile-a']);
  assert.deepEqual(state.windows, ['0x1', '0x2']);
});

for (const mode of ['ready', 'dirty', 'logged-out', 'stale-window', 'lost-click-reply']) {
  test(`owned startup proxy recovery uses the same workspace and one attempt: ${mode}`, async () => {
    const { control, calls, runtime, state, stages } = fixture();
    const open = runtime.sdk.openProfilePage;
    runtime.sdk.openProfilePage = async profile => {
      const page = await open(profile);
      const target = state.targets.find(({ id }) => id === page.targetId);
      assert.ok(target);
      target.url = 'https://muse.ai/';
      state.pageUrl = 'chrome-error://chromewebdata/';
      return page;
    };
    runtime.retryMuseProxyError = async (page, proof) => {
      assert.equal(page.targetId, 'work');
      assert.equal(proof.url, 'https://muse.ai/');
      assert.equal(proof.workWindowId, 2);
      if (mode === 'stale-window') state.windows[1] = '0x9';
      if (!proof.authorize()) return false;
      proof.markAttempted();
      calls.push('click');
      if (mode === 'lost-click-reply') throw new Error('Synthetic lost reply');
      state.pageUrl = proof.url;
      return true;
    };
    runtime.focusPage = async () => { calls.push('focus'); };
    state.canUseMuse = mode !== 'dirty';
    state.museReady = mode !== 'logged-out';
    const session = new BrowserSession({
      processControl: control, bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
      async observeMuse() {
        calls.push('verify-muse');
        return mode === 'logged-out' ? { login: 'logged-out' } : { login: 'logged-in', editorReady: true };
      },
      async alertOwner() {},
    });
    await control.start();
    const result = await session.ensureReady('profile-a');
    assert.equal(result.status, mode === 'ready' ? 'ready' : 'blocked');
    if (result.status === 'ready') {
      assert.equal(result.page.targetId, 'work');
      assert.ok(stages.includes('muse-target-fresh'));
      assert.ok(calls.includes('verify-muse'));
    } else {
      assert.equal((await session.ensureReady('profile-a')).status, 'blocked');
    }
    assert.equal(calls.filter(call => call.startsWith('open:')).length, 1);
    assert.equal(calls.filter(call => call === 'click').length, mode === 'stale-window' ? 0 : 1);
    assert.equal(calls.some(call => call === 'focus' || call.startsWith('navigate:')), false);
    assert.equal(calls.includes('picker:picker'), mode === 'ready');
  });
}

test('startup audit waits for a delayed browser_ui picker before exposing the generation', async () => {
  const reads: string[][] = [];
  const { control, state, calls, runtime } = fixture(true, (browser) => observeLinuxStartup({
    authenticate: browser.sdk.authenticate,
    hasControl: () => browser.ownership() === 'owned' && browser.isConnected(),
    targets: browser.targets,
    windows: browser.windows,
    async readTargets() {
      reads.push(state.targets.map(({ id }) => id));
      return state.targets.map(({ id, url }) => ({ targetId: id, url, type: 'browser_ui' }));
    },
  }, async () => {
    assert.deepEqual(await control.observe(location, 'profile-a'), { status: 'unknown' });
    await assert.rejects(() => control.start());
    if (reads.length === 1) state.targets = [picker];
    if (reads.length === 2) state.windows = ['0x1'];
  }));
  const [picker] = state.targets;
  state.targets = [];
  state.windows = [];
  runtime.sdk.authenticate = async () => { calls.push('auth'); return 'authenticated'; };
  await control.start();
  assert.deepEqual(reads, [[], ['picker'], ['picker']]);
  assert.deepEqual(calls, ['launch', 'auth']);
  const ready = await control.observe(location, 'profile-a');
  if (ready.status !== 'owned-connected') assert.fail('expected connection');
  assert.equal(ready.surface.status, 'missing');
  assert.equal(ready.occupancy.startupPickerWindows, 1);
  await ready.sdk.openProfilePage('profile-a');
  assert.deepEqual(calls, ['launch', 'auth', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare', 'picker:picker']);
});

test('startup audit timeout does not expose control or allow another launch', async () => {
  const { control, calls } = fixture(true, (browser) => observeLinuxStartup({
    authenticate: browser.sdk.authenticate,
    hasControl: () => true,
    targets: browser.targets,
    windows: () => undefined,
    async readTargets() {
      return [{ targetId: 'picker', url: 'chrome://profile-picker/', type: 'browser_ui' }];
    },
  }, async () => {}));
  await assert.rejects(() => control.start(), /startup inventory did not settle/);
  assert.deepEqual(await control.observe(location, 'profile-a'), { status: 'unknown' });
  await assert.rejects(() => control.start());
  assert.deepEqual(calls, ['launch']);
});

test('picker recovery: opens with the original picker and no native XID mapping, then closes only its target', async () => {
  const { control, calls } = fixture();
  await control.start();
  const first = await control.observe(location, 'profile-a');
  assert.equal(first.status, 'owned-connected');
  if (first.status !== 'owned-connected' || first.surface.status !== 'missing') assert.fail('expected missing page');
  assert.equal(control.isCurrent(location, 'profile-a', { ...first, surface: first.surface }), true);
  await assert.rejects(() => first.sdk.openProfilePage('unbound'));
  assert.equal(await first.sdk.openProfilePage('profile-a'), undefined);
  await verifyPreparedWorkspace(control);
  const steady = await control.observe(location, 'profile-a');
  assert.equal(steady.status, 'owned-connected');
  if (steady.status !== 'owned-connected') return;
  assert.equal(steady.surface.status, 'present');
  await assert.rejects(() => steady.sdk.openProfilePage('profile-a'));
  assert.deepEqual(steady.occupancy, {
    windows: 1, pages: 1, startupPickerWindows: 0, peakWindows: 2, peakPages: 1, peakStartupPickerWindows: 1,
  });
  assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare', 'picker:picker']);
});

test('picker recovery: the launch-captured browser_ui picker can lack a CDP WindowID', async () => {
  const { control, calls, windowIds } = fixture();
  windowIds.delete('picker');
  await control.start();
  const first = await control.observe(location, 'profile-a');
  if (first.status !== 'owned-connected') assert.fail('expected connection');
  assert.equal(first.surface.status, 'missing');
  assert.equal(first.occupancy.startupPickerWindows, 1);
  assert.equal(await first.sdk.openProfilePage('profile-a'), undefined);
  await verifyPreparedWorkspace(control);
  const ready = await control.observe(location, 'profile-a');
  if (ready.status !== 'owned-connected') assert.fail('expected connection');
  assert.equal(ready.surface.status, 'present');
  assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare', 'picker:picker']);
});

test('staged picker close: navigates the exact new-tab page and proves Muse before closing', async () => {
  const { control, calls, stages, runtime, state, windowIds, changeTargets } = fixture();
  windowIds.delete('picker');
  let openedTargetId: string | undefined;
  const open = runtime.sdk.openProfilePage;
  runtime.sdk.openProfilePage = async (profileId) => {
    const work = await open(profileId);
    openedTargetId = work.targetId;
    state.pageUrl = 'chrome://new-tab-page/';
    state.targets[1].url = 'chrome://newtab/';
    state.targets.push({ id: 'ui', url: 'chrome://omnibox-popup.top-chrome/', kind: 'unknown' });
    state.targets.push({ id: 'ui-2', url: 'chrome://omnibox-popup.top-chrome/', kind: 'unknown' });
    changeTargets();
    return work;
  };
  const acceptedInventories = new Set<number>();
  const navigationProofUrls: Array<string | undefined> = [];
  runtime.verifyTargets = async (targets) => {
    const work = targets.find(({ kind }) => kind === 'page');
    if (stages.at(-1) === 'muse-target-check' || stages.at(-1) === 'muse-target-no-inventory') {
      navigationProofUrls.push(work?.url);
      if (navigationProofUrls.length === 1) return false;
    }
    const raw = targets.map(({ id, kind, url }) => ({
      targetId: id, url, type: kind === 'page' ? 'page' : 'browser_ui',
    }));
    if (work) {
      const tab = { targetId: 'tab', type: 'tab', url: work.url };
      const iframe = {
        targetId: 'iframe', type: 'iframe', url: 'chrome-untrusted://new-tab-page/one-google-bar?fixture=1',
        parentId: work.id, parentFrameId: 'work-main-frame',
      };
      raw.push(tab, ...(work.url === 'chrome://newtab/' ? [iframe] : []));
    }
    const accepted = matchesLinuxTargets(targets, raw, openedTargetId);
    if (accepted) acceptedInventories.add(raw.length);
    return accepted;
  };
  const session = new BrowserSession({
    processControl: control, bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() { return { login: 'logged-in', editorReady: true }; },
    async alertOwner() { assert.fail('unexpected owner alert'); },
  });
  await control.start();
  assert.equal((await session.ensureReady('profile-a')).status, 'ready');
  assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:chrome://new-tab-page/', 'prepare', 'picker:picker']);
  assert.deepEqual(state.windows, ['0x2']);
  assert.deepEqual([...acceptedInventories], [1, 6, 5, 4]);
  assert.deepEqual(navigationProofUrls, ['https://muse.ai/', 'https://muse.ai/']);
  assert.deepEqual(stages, ['startup-launch', 'sdk-auth', 'sdk-profile-check', 'sdk-profile-verified',
    'sdk-open', 'sdk-target-check', 'window-attribution', 'initial-page-check',
    'initial-page-target-url-newtab', 'initial-page-page-url-newtab', 'initial-page-settling', 'initial-page-verified',
    'muse-navigation', 'muse-target-check', 'muse-target-no-inventory', 'muse-target-fresh', 'muse-draft-check',
    'picker-close-proof', 'picker-close-attempted',
    'picker-close-confirmation', 'workspace-final-check']);
});

for (const settlesOn of ['newtab', 'muse'] as const) {
  test(`initial page waits out inventory and URL transitions on the same work window: ${settlesOn}`, async () => {
    const { control, runtime, calls, stages, state, changeTargets, windowIds } = fixture();
    function setUrls(targetUrl: string, pageUrl: string) {
      state.targets = state.targets.map(target => target.kind === 'page' ? { ...target, url: targetUrl } : target);
      state.pageUrl = pageUrl;
      changeTargets();
    }
    const open = runtime.sdk.openProfilePage;
    runtime.sdk.openProfilePage = async (profileId) => {
      const page = await open(profileId);
      setUrls('https://example.invalid/restoring', 'https://example.invalid/restoring');
      return page;
    };
    let switchedToMuse = false;
    state.onStage = stage => {
      if (stage === 'initial-page-check') state.rawPickerInventoryKnown = false;
      if (stage === 'initial-page-no-inventory') {
        state.rawPickerInventoryKnown = true;
        windowIds.set('work', 9);
      }
      if (stage === 'initial-page-window-changed') windowIds.set('work', 2);
      if (stage === 'initial-page-url-unallowed') setUrls('chrome://newtab/', 'about:blank');
      if (stage === 'initial-page-url-mismatch') setUrls('chrome://newtab/', 'chrome://new-tab-page/');
      if (stage === 'initial-page-settling' && settlesOn === 'muse' && !switchedToMuse) {
        switchedToMuse = true;
        setUrls('https://muse.ai/', 'https://muse.ai/');
      }
    };
    await control.start();
    const initial = await control.observe(location, 'profile-a');
    if (initial.status !== 'owned-connected') assert.fail('expected connection');
    await initial.sdk.openProfilePage('profile-a');
    await verifyPreparedWorkspace(control);
    const checked = stages.slice(stages.indexOf('initial-page-check'), stages.indexOf('muse-target-check'));
    assert.deepEqual(checked, ['initial-page-check', 'initial-page-no-inventory', 'initial-page-window-changed',
      'initial-page-target-url-foreign', 'initial-page-page-url-foreign', 'initial-page-url-unallowed',
      'initial-page-target-url-newtab', 'initial-page-page-url-blank', 'initial-page-url-mismatch',
      'initial-page-target-url-newtab', 'initial-page-page-url-newtab', 'initial-page-settling',
      ...(settlesOn === 'muse' ? ['initial-page-target-url-muse', 'initial-page-page-url-muse', 'initial-page-settling'] : []),
      'initial-page-verified', ...(settlesOn === 'newtab' ? ['muse-navigation'] : [])]);
    assert.deepEqual(calls, ['launch', 'open:profile-a',
      ...(settlesOn === 'newtab' ? ['navigate:page-a:chrome://new-tab-page/'] : []), 'prepare', 'picker:picker']);
  });
}

function alreadyMuseFixture() {
  const browser = fixture();
  const { runtime, state, changeTargets, windowIds } = browser;
  const open = runtime.sdk.openProfilePage;
  windowIds.delete('picker');
  runtime.sdk.openProfilePage = async (profileId) => {
    const page = await open(profileId);
    state.targets[1].url = 'https://muse.ai/';
    changeTargets();
    return page;
  };
  const session = new BrowserSession({
    processControl: browser.control, bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() { return { login: 'logged-in', editorReady: true }; },
    async alertOwner() { assert.fail('unexpected owner alert'); },
  });
  return { ...browser, session };
}

for (const stale of [false, true]) {
  test(`already-Muse startup ${stale ? 'reacquires stale proof on the same generation' : 'reuses the exact inventory'}`, async () => {
    const { control, session, state, runtime, calls, stages, changeTargets } = alreadyMuseFixture();
    let targetReads = 0;
    const verifyTargets = runtime.verifyTargets;
    runtime.verifyTargets = async (targets) => {
      if (stages.at(-1) === 'muse-target-check' || stages.at(-1) === 'muse-target-inventory-changed') targetReads++;
      return verifyTargets(targets);
    };
    state.onStage = stage => {
      if (stale && stage === 'muse-target-check') changeTargets();
    };
    await control.start();
    assert.equal((await session.ensureReady('profile-a')).status, 'ready');
    assert.deepEqual(stages.slice(stages.indexOf('muse-target-check'), stages.indexOf('muse-draft-check')), [
      'muse-target-check', ...(stale ? ['muse-target-inventory-changed', 'muse-target-fresh'] : ['muse-target-reused']),
    ]);
    assert.equal(targetReads, stale ? 1 : 0);
    assert.deepEqual(calls, ['launch', 'open:profile-a', 'prepare', 'picker:picker']);
  });
}

const wrongMuseProofs: ReadonlyArray<{
  name: string;
  stage: WorkspaceStage;
  change(browser: ReturnType<typeof alreadyMuseFixture>): void;
}> = [
  { name: 'target', stage: 'muse-target-target-changed', change({ state, windowIds }) {
    state.targets[1].id = 'replacement';
    windowIds.set('replacement', 2);
  } },
  { name: 'CDP window', stage: 'muse-target-window-changed', change({ windowIds }) { windowIds.set('work', 9); } },
  { name: 'native window', stage: 'muse-target-window-changed', change({ state }) { state.windows[1] = '0x9'; } },
  { name: 'page URL mismatch', stage: 'muse-target-url-unverified', change({ state }) { state.pageUrl = 'about:blank'; } },
  { name: 'different Muse URL', stage: 'muse-target-url-unverified', change({ state }) {
    state.targets[1].url = 'https://muse.ai/elsewhere';
  } },
  { name: 'control', stage: 'muse-target-control-lost', change({ state }) { state.connected = false; } },
];
for (const { name, stage: expected, change } of wrongMuseProofs) {
  test(`already-Muse stale proof fails closed on wrong ${name}`, async () => {
    const browser = alreadyMuseFixture();
    const { control, state, session, calls, stages, changeTargets } = browser;
    state.onStage = stage => {
      if (stage !== 'muse-target-check') return;
      change(browser);
      changeTargets();
    };
    await control.start();
    assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'open-uncertain' });
    assert.ok(stages.includes(expected));
    assert.ok(!stages.includes('muse-draft-check'));
    assert.deepEqual(calls, ['launch', 'open:profile-a']);
    await assert.rejects(() => control.close());
  });
}

test('already-Muse proof checks the live CDP WindowID even without a target event', async () => {
  const { control, session, state, windowIds, stages, calls } = alreadyMuseFixture();
  state.onStage = stage => {
    if (stage === 'muse-target-check') windowIds.set('work', 9);
  };
  await control.start();
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'open-uncertain' });
  assert.equal(stages.at(-1), 'muse-target-window-changed');
  assert.deepEqual(calls, ['launch', 'open:profile-a']);
});

for (const when of ['picker-authorization', 'picker-confirmation', 'focus', 'final-verification'] as const) {
  test(`already-Muse startup does not publish readiness after same-origin URL drift at ${when}`, async () => {
    const { control, state, runtime, changeTargets, calls } = alreadyMuseFixture();
    function drift() {
      const work = state.targets.find(({ id }) => id === 'work');
      assert.ok(work);
      work.url = 'https://muse.ai/other';
      changeTargets();
    }
    if (when === 'picker-authorization') state.beforePickerClose = drift;
    if (when === 'picker-confirmation') {
      const closePicker = runtime.closePicker;
      runtime.closePicker = async (id, proof) => { await closePicker(id, proof); drift(); };
    }
    if (when === 'focus') runtime.focusPage = async () => { calls.push('focus'); drift(); };
    const session = new BrowserSession({
      processControl: control, bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
      async observeMuse() {
        if (when === 'final-verification') drift();
        return { login: 'logged-in', editorReady: true };
      },
      async alertOwner() { assert.fail('unexpected owner alert'); },
    });
    await control.start();
    assert.equal((await session.ensureReady('profile-a')).status, 'blocked');
    assert.equal((await session.ensureReady('profile-a')).status, 'blocked');
    assert.deepEqual(calls, ['launch', 'open:profile-a', 'prepare',
      ...(when === 'picker-authorization' ? [] : ['picker:picker']), ...(when === 'focus' ? ['focus'] : [])]);
  });
}

test('a completed inventory gap can resume pending preparation after the target deadline, without reopening',
  { timeout: 10_000 }, async () => {
    const { control, session, state, calls, stages, changeTargets } = alreadyMuseFixture();
    state.onStage = stage => {
      if (stage === 'muse-target-check') {
        state.rawPickerInventoryKnown = false;
        changeTargets();
      }
      if (stage === 'muse-target-deadline') state.rawPickerInventoryKnown = true;
    };
    await control.start();
    assert.equal((await session.ensureReady('profile-a')).status, 'ready');
    assert.deepEqual(stages.slice(stages.indexOf('muse-target-check'), stages.indexOf('muse-draft-check')), [
      'muse-target-check', 'muse-target-inventory-changed', 'muse-target-no-inventory',
      'muse-target-deadline', 'muse-target-fresh',
    ]);
    assert.deepEqual(calls, ['launch', 'open:profile-a', 'prepare', 'picker:picker']);
  });

test('staged picker close: leaves the picker when F01 or editor readiness is unverified', async () => {
  const { control, calls, stages, state } = fixture();
  state.museReady = false;
  await control.start();
  const initial = await control.observe(location, 'profile-a');
  if (initial.status !== 'owned-connected') assert.fail('expected connection');
  await assert.rejects(() => initial.sdk.openProfilePage('profile-a'));
  assert.deepEqual(state.windows, ['0x1', '0x2']);
  assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare']);
  assert.equal(stages.at(-1), 'muse-draft-check');
});

for (const { readiness, reason } of [
  { readiness: { login: 'logged-in', editorReady: false }, reason: 'editor-not-ready' },
  { readiness: { login: 'logged-out' }, reason: 'muse-login-required' },
  { readiness: { login: 'unknown' }, reason: 'muse-login-unknown' },
] satisfies Array<{ readiness: MuseReadiness; reason: BlockReason }>) {
  test(`F01 first open: ${reason} holds the startup picker and recovers on the same work target`, async () => {
    const { control, calls, state } = fixture();
    state.museReady = false;
    const alerts: OwnerAlert[] = [];
    let observedReadiness: MuseReadiness = readiness;
    const expectedAlerts = reason === 'muse-login-required' ? [{ profileId: 'profile-a', reason }] : [];
    const session = new BrowserSession({
      processControl: control,
      bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
      async observeMuse(page) {
        assert.deepEqual(page, { profileId: 'profile-a', targetId: 'work', page: 'page-a' });
        calls.push('muse-readiness');
        return observedReadiness;
      },
      async alertOwner(alert) { alerts.push(alert); },
    });
    await control.start();
    assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason });
    assert.deepEqual(alerts, expectedAlerts);
    assert.deepEqual(state.windows, ['0x1', '0x2']);
    assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare', 'muse-readiness']);
    const held = await control.observe(location, 'profile-a');
    if (held.status !== 'owned-connected') assert.fail('expected owned pending workspace');
    assert.equal(held.surface.status, 'preparation-pending');
    assert.equal('page' in held.surface, false);
    await assert.rejects(() => control.close());

    state.museReady = true;
    observedReadiness = { login: 'logged-in', editorReady: true };
    state.beforePickerClose = () => assert.equal(calls.at(-1), 'prepare');
    const resumed = reason === 'muse-login-required'
      ? await session.resumeAfterManualLogin('profile-a')
      : await session.ensureReady('profile-a');
    assert.deepEqual(resumed, {
      status: 'ready', page: { profileId: 'profile-a', targetId: 'work', page: 'page-a' },
    });
    assert.deepEqual(state.windows, ['0x2']);
    assert.deepEqual(alerts, expectedAlerts);
    assert.deepEqual(calls.slice(5), ['muse-readiness', 'prepare', 'picker:picker', 'muse-readiness']);
  });
}

test('F01 first open: manual login resumes pending preparation without navigating again', async () => {
  const { control, calls, state } = fixture();
  state.museReady = false;
  let readiness: MuseReadiness = { login: 'logged-out' };
  const session = new BrowserSession({
    processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() { return readiness; },
    async alertOwner() {},
  });
  await control.start();
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'muse-login-required' });
  await session.pauseForManualLogin('profile-a');
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'manual-login-paused' });

  state.museReady = true;
  readiness = { login: 'logged-in', editorReady: true };
  assert.deepEqual(await session.resumeAfterManualLogin('profile-a', { signal: new AbortController().signal }), {
    status: 'blocked', reason: 'surface-unsafe',
  });
  assert.deepEqual(state.windows, ['0x1', '0x2']);
  assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare']);
  assert.deepEqual(await session.resumeAfterManualLogin('profile-a'), {
    status: 'ready', page: { profileId: 'profile-a', targetId: 'work', page: 'page-a' },
  });
  assert.deepEqual(state.windows, ['0x2']);
  assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare', 'prepare', 'picker:picker']);
});

test('F01 first open: a changed window during the retry probe prevents preparation or picker close', async () => {
  const { control, calls, state } = fixture();
  state.museReady = false;
  const session = new BrowserSession({
    processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() {
      if (!state.museReady) return { login: 'unknown' };
      state.windows = ['0x1', '0x9'];
      return { login: 'logged-in', editorReady: true };
    },
    async alertOwner() {},
  });
  await control.start();
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'muse-login-unknown' });
  state.museReady = true;
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'control-unavailable' });
  assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare']);
});

test('F01 direct open: loss of Muse login proof during picker close keeps the same work page unpublished', async () => {
  const { control, calls, state } = fixture();
  let readiness: MuseReadiness = { login: 'logged-in', editorReady: true };
  state.beforePickerClose = () => { readiness = { login: 'unknown' }; };
  const alerts: OwnerAlert[] = [];
  const session = new BrowserSession({
    processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() { return readiness; },
    async alertOwner(alert) { alerts.push(alert); },
  });
  await control.start();
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'muse-login-unknown' });
  const held = await control.observe(location, 'profile-a');
  if (held.status !== 'owned-connected') assert.fail('expected owned workspace');
  assert.equal(held.surface.status, 'preparation-pending');
  assert.equal('page' in held.surface, false);
  await assert.rejects(() => held.sdk.openProfilePage('profile-a'));
  await assert.rejects(() => control.close());

  readiness = { login: 'logged-in', editorReady: true };
  assert.deepEqual(await session.ensureReady('profile-a'), {
    status: 'ready', page: { profileId: 'profile-a', targetId: 'work', page: 'page-a' },
  });
  assert.deepEqual(alerts, []);
  assert.deepEqual(state.windows, ['0x2']);
  assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare', 'picker:picker', 'prepare']);
});

test('F01 retry: loss of Muse login proof during picker close keeps the same work page unpublished', async () => {
  const { control, calls, state } = fixture();
  state.museReady = false;
  let readiness: MuseReadiness = { login: 'unknown' };
  const alerts: OwnerAlert[] = [];
  const session = new BrowserSession({
    processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() { return readiness; },
    async alertOwner(alert) { alerts.push(alert); },
  });
  const unknownLogin = { status: 'blocked', reason: 'muse-login-unknown' };
  await control.start();
  assert.deepEqual(await session.ensureReady('profile-a'), unknownLogin);
  assert.deepEqual(alerts, []);

  readiness = { login: 'logged-in', editorReady: true };
  state.museReady = true;
  state.beforePickerClose = () => { readiness = { login: 'unknown' }; };
  assert.deepEqual(await session.ensureReady('profile-a'), unknownLogin);
  assert.deepEqual(alerts, []);
  assert.deepEqual(state.windows, ['0x2']);
  const held = await control.observe(location, 'profile-a');
  if (held.status !== 'owned-connected') assert.fail('expected owned workspace');
  assert.equal(held.surface.status, 'preparation-pending');
  assert.equal('page' in held.surface, false);
  await assert.rejects(() => held.sdk.openProfilePage('profile-a'));
  await assert.rejects(() => control.close());

  readiness = { login: 'logged-in', editorReady: true };
  assert.deepEqual(await session.ensureReady('profile-a'), {
    status: 'ready', page: { profileId: 'profile-a', targetId: 'work', page: 'page-a' },
  });
  const ready = await control.observe(location, 'profile-a');
  if (ready.status !== 'owned-connected') assert.fail('expected owned workspace');
  assert.equal(ready.surface.status, 'present');
  assert.deepEqual(alerts, []);
  assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare',
    'prepare', 'picker:picker', 'prepare']);
});

test('focus cannot publish readiness after the CDP work WindowID changes without a target event', async () => {
  const { control, runtime, windowIds, calls } = fixture();
  runtime.focusPage = async () => { windowIds.set('work', 9); };
  const session = new BrowserSession({
    processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() { return { login: 'logged-in', editorReady: true }; },
    async alertOwner() {},
  });
  await control.start();
  assert.equal((await session.ensureReady('profile-a')).status, 'blocked');
  assert.equal((await session.ensureReady('profile-a')).status, 'blocked');
  assert.equal(calls.filter((call) => call === 'open:profile-a').length, 1);
});

test('a draft detected before picker close allows retry on the same page when safe', async () => {
  const { control, calls, state } = fixture();
  state.beforePickerClose = () => {
    state.canUseMuse = false;
    state.beforePickerClose = undefined;
  };
  const session = new BrowserSession({
    processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() { return { login: 'logged-in', editorReady: state.canUseMuse }; },
    async alertOwner() {},
  });
  await control.start();
  assert.equal((await session.ensureReady('profile-a')).status, 'blocked');
  assert.deepEqual(state.windows, ['0x1', '0x2']);
  assert.equal(calls.includes('picker:picker'), false);
  state.canUseMuse = true;
  assert.equal((await session.ensureReady('profile-a')).status, 'ready');
  assert.equal(calls.filter((call) => call === 'open:profile-a').length, 1);
  assert.deepEqual(state.windows, ['0x2']);
});

for (const outcome of ['picker gone', 'picker remains', 'foreign window', 'foreign target',
  'changed work window', 'changed CDP window', 'ownership lost']) {
  test(`F01 retry: reconcile lost picker close acknowledgement with ${outcome}`, async () => {
    const { control, calls, state, runtime, windowIds } = fixture();
    state.museReady = false;
    let readiness: MuseReadiness = { login: 'unknown' };
    let readinessChecks = 0;
    let closeAttempts = 0;
    const closePicker = runtime.closePicker;
    runtime.closePicker = async (targetId, proof) => {
      closeAttempts += 1;
      assert.equal(proof.authorize(), true);
      if (outcome !== 'picker remains') await closePicker(targetId, proof);
      else proof.markCloseAttempted();
      if (outcome === 'foreign window') state.windows.push('0x9');
      if (outcome === 'foreign target') {
        state.targets.push({ id: 'extra', url: 'about:blank', kind: 'page' });
        state.windows.push('0x9');
      }
      if (outcome === 'changed work window') state.windows = ['0x9'];
      if (outcome === 'changed CDP window') windowIds.set('work', 9);
      if (outcome === 'ownership lost') state.ownership = 'unknown';
      throw new Error('Synthetic close acknowledgement lost');
    };
    const session = new BrowserSession({
      processControl: control,
      bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
      async observeMuse() {
        readinessChecks += 1;
        return readiness;
      },
      async alertOwner() {},
    });

    await control.start();
    assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'muse-login-unknown' });
    readiness = { login: 'logged-in', editorReady: true };
    state.museReady = true;
    assert.equal((await session.ensureReady('profile-a')).status, 'blocked');
    const held = await control.observe(location, 'profile-a');
    if (held.status === 'owned-connected') assert.notEqual(held.surface.status, 'present');
    await assert.rejects(() => control.close());

    if (outcome === 'picker gone') {
      // The earlier login and draft proof must not carry over an ambiguous close.
      readiness = { login: 'unknown' };
      assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'muse-login-unknown' });
      readiness = { login: 'logged-in', editorReady: true };
      state.canUseMuse = false;
      assert.equal((await session.ensureReady('profile-a')).status, 'blocked');
      state.canUseMuse = true;
      assert.deepEqual(await session.ensureReady('profile-a'), {
        status: 'ready', page: { profileId: 'profile-a', targetId: 'work', page: 'page-a' },
      });
      assert.deepEqual(state.windows, ['0x2']);
    } else {
      const checksBeforeRecovery = readinessChecks;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        assert.equal((await session.ensureReady('profile-a')).status, 'blocked');
      }
      assert.equal(readinessChecks, checksBeforeRecovery);
    }
    assert.equal(calls.filter((call) => call === 'open:profile-a').length, 1);
    assert.equal(closeAttempts, 1);
  });
}

test('picker recovery: missing work WindowID or a foreign target prevents closing a picker with no WindowID', async () => {
  for (const cause of ['missing-work-window-id', 'foreign-target', 'hidden-foreign-target']) {
    const { control, state, calls, runtime, windowIds, changeTargets } = fixture();
    windowIds.delete('picker');
    await control.start();
    const first = await control.observe(location, 'profile-a');
    if (first.status !== 'owned-connected') assert.fail('expected connection');
    assert.equal(first.surface.status, 'missing');
    const open = runtime.sdk.openProfilePage;
    runtime.sdk.openProfilePage = async (profileId) => {
      const work = await open(profileId);
      if (cause === 'missing-work-window-id') windowIds.delete(work.targetId);
      if (cause === 'foreign-target') {
        state.targets.push({ id: 'extra', kind: 'page', url: 'https://example.invalid/' });
        state.windows.push('0x3');
        changeTargets();
      }
      if (cause === 'hidden-foreign-target') state.rawPickerInventoryKnown = false;
      return work;
    };
    await assert.rejects(() => first.sdk.openProfilePage('profile-a'));
    await assert.rejects(() => first.sdk.openProfilePage('profile-a'));
    assert.deepEqual(calls, ['launch', 'open:profile-a']);
  }
});

test('review: a picker that appears after an empty startup is never closed', async () => {
  const { control, state, calls, changeTargets } = fixture();
  const [picker] = state.targets;
  state.targets = [];
  state.windows = [];
  await control.start();
  const first = await control.observe(location, 'profile-a');
  if (first.status !== 'owned-connected') assert.fail('expected connection');
  assert.equal(first.surface.status, 'missing');
  state.targets = [picker];
  state.windows = ['0x1'];
  changeTargets();
  const later = await control.observe(location, 'profile-a');
  if (later.status !== 'owned-connected') assert.fail('expected connection');
  await assert.rejects(() => later.sdk.openProfilePage('profile-a'));
  assert.deepEqual(calls, ['launch']);
});

test('a failed first inventory cannot establish startup picker provenance on retry', async () => {
  const { control, state, calls } = fixture();
  await control.start();
  state.rawPickerInventoryKnown = false;
  const first = await control.observe(location, 'profile-a');
  state.rawPickerInventoryKnown = true;
  const later = await control.observe(location, 'profile-a');
  for (const observation of [first, later]) {
    if (observation.status !== 'owned-connected') assert.fail('expected connection');
    assert.equal(observation.surface.status, 'unsafe');
    assert.equal(observation.occupancy.peakStartupPickerWindows, 0);
  }
  assert.deepEqual(calls, ['launch']);
});

test('picker recovery: an unexplained X11 window prevents proceeding with the picker', async () => {
  const { control, state, calls } = fixture();
  await control.start();
  state.windows.push('0x9');
  const observed = await control.observe(location, 'profile-a');
  if (observed.status !== 'owned-connected') assert.fail('expected connection');
  await assert.rejects(() => observed.sdk.openProfilePage('profile-a'));
  assert.deepEqual(calls, ['launch']);
});

test('picker recovery: a hidden tab at launch or before SDK open blocks the picker path', async () => {
  for (const phase of ['launch', 'open']) {
    const { control, state, calls } = fixture();
    state.rawPickerInventoryKnown = phase !== 'launch';
    await control.start();
    state.rawPickerInventoryKnown = true;
    const first = await control.observe(location, 'profile-a');
    if (first.status !== 'owned-connected') assert.fail('expected connection');
    assert.equal(first.surface.status, phase === 'launch' ? 'unsafe' : 'missing');
    if (phase === 'open') state.rawPickerInventoryKnown = false;
    await assert.rejects(() => first.sdk.openProfilePage('profile-a'));
    assert.deepEqual(calls, ['launch']);
  }
});

test('picker recovery: ownership loss, a changed picker or a foreign tab at close time holds the open', async () => {
  for (const change of ['lock', 'picker', 'foreign-tab', 'foreign-window', 'work-window-id']) {
    const { control, state, calls, windowIds } = fixture();
    await control.start();
    const first = await control.observe(location, 'profile-a');
    if (first.status !== 'owned-connected') assert.fail('expected connection');
    state.beforePickerClose = () => {
      if (change === 'lock') state.ownership = 'unknown';
      if (change === 'picker') state.targets[0].url = 'about:blank';
      if (change === 'foreign-tab') state.targets.push({ id: 'foreign', kind: 'page', url: 'about:blank' });
      if (change === 'foreign-window') state.windows[0] = '0x9';
      if (change === 'work-window-id') windowIds.set('work', 99);
    };
    await assert.rejects(() => first.sdk.openProfilePage('profile-a'));
    await assert.rejects(() => first.sdk.openProfilePage('profile-a'));
    await assert.rejects(() => control.start());
    assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare']);
  }
});

test('review: process close is opt-in and late window, tab, and URL changes invalidate it', async () => {
  const disabled = fixture(false);
  disabled.state.targets = [];
  disabled.state.windows = [];
  await disabled.control.start();
  await assert.rejects(() => disabled.control.close(), /not enabled/);

  const { control, state, calls } = fixture();
  await control.start();
  const initial = await control.observe(location, 'profile-a');
  if (initial.status !== 'owned-connected') assert.fail('expected connection');
  await initial.sdk.openProfilePage('profile-a');
  await verifyPreparedWorkspace(control);
  const [work] = state.targets;
  // No target events are delivered here. The final synchronous inventory must still see changes.
  for (const change of [
    () => { state.windows.push('0x9'); },
    () => { state.targets.push({ ...work, id: 'unexpected-tab' }); },
    () => { state.targets = [{ ...work, url: 'about:blank' }]; },
  ]) {
    state.beforeClose = change;
    await assert.rejects(() => control.close(), /proof rejected/);
    assert.equal(calls.includes('close'), false);
    state.targets = [work];
    state.windows = ['0x2'];
  }
  state.beforeClose = undefined;
  await control.close();
  assert.equal(calls.filter((call) => call === 'close').length, 1);
});

test('does not open after inventory changes or close a replacement picker', async () => {
  const { control, state, calls, changeTargets, runtime, windowIds } = fixture();
  await control.start();
  const first = await control.observe(location, 'profile-a');
  if (first.status !== 'owned-connected' || first.surface.status !== 'missing') assert.fail('expected missing page');
  const expected = { ...first, surface: first.surface };
  state.targets.push({ id: 'unknown', kind: 'page', url: 'https://example.invalid/' });
  changeTargets();
  assert.equal(control.isCurrent(location, 'profile-a', expected), false);
  await assert.rejects(() => first.sdk.openProfilePage('profile-a'));
  assert.deepEqual(calls, ['launch']);

  state.targets.pop();
  changeTargets();
  await control.observe(location, 'profile-a');
  const open = runtime.sdk.openProfilePage;
  runtime.sdk.openProfilePage = async (profileId) => {
    const opened = await open(profileId);
    state.targets = state.targets.map((target) => target.id === 'picker' ? { ...target, id: 'replacement' } : target);
    windowIds.set('replacement', 1);
    changeTargets();
    return opened;
  };
  await assert.rejects(() => first.sdk.openProfilePage('profile-a'));
  assert.deepEqual(calls, ['launch', 'open:profile-a']);
});

test('holds unexpected initial origin and refuses normal close with unknown draft or window', async () => {
  const unsafe = fixture();
  await unsafe.control.start();
  const first = await unsafe.control.observe(location, 'profile-a');
  if (first.status !== 'owned-connected') assert.fail('expected connection');
  const open = unsafe.runtime.sdk.openProfilePage;
  unsafe.runtime.sdk.openProfilePage = async (profileId) => {
    const opened = await open(profileId);
    unsafe.state.targets[1].url = 'https://example.invalid/';
    unsafe.changeTargets();
    return opened;
  };
  await assert.rejects(() => first.sdk.openProfilePage('profile-a'));
  await assert.rejects(() => unsafe.control.close());
  assert.deepEqual(unsafe.calls, ['launch', 'open:profile-a']);
  assert.deepEqual(unsafe.stages.slice(-3), [
    'initial-page-target-url-foreign', 'initial-page-page-url-foreign', 'initial-page-url-unallowed',
  ]);

  const { control, state, calls } = fixture();
  await control.start();
  const ready = await control.observe(location, 'profile-a');
  if (ready.status !== 'owned-connected') assert.fail('expected connection');
  await ready.sdk.openProfilePage('profile-a');
  await verifyPreparedWorkspace(control);
  state.canUseMuse = false;
  await assert.rejects(() => control.close());
  state.canUseMuse = true;
  state.windows.push('0x3');
  await assert.rejects(() => control.close());
  state.windows.pop();
  await control.close();
  assert.equal(calls.filter((call) => call === 'close').length, 1);
});

test('holds a previously owned target if its proven CDP or X11 window changes', async () => {
  const { control, state, windowIds } = fixture();
  await control.start();
  const initial = await control.observe(location, 'profile-a');
  if (initial.status !== 'owned-connected') assert.fail('expected connection');
  await initial.sdk.openProfilePage('profile-a');
  await verifyPreparedWorkspace(control);
  for (const [xWindow, cdpWindow] of [['0x3', 2], ['0x2', 3]] satisfies Array<[string, number]>) {
    state.windows = [xWindow];
    windowIds.set('work', cdpWindow);
    const changed = await control.observe(location, 'profile-a');
    if (changed.status !== 'owned-connected') assert.fail('expected connection');
    assert.equal(changed.surface.status, 'unsafe');
    await assert.rejects(() => control.close());
  }
});

test('reuse rejects a CDP window change during post-SDK target verification without a target event', async () => {
  const { control, runtime, windowIds } = fixture();
  let readinessChecks = 0;
  const session = new BrowserSession({
    processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() {
      readinessChecks += 1;
      return { login: 'logged-in', editorReady: true };
    },
    async alertOwner() { assert.fail('unexpected alert'); },
  });
  await control.start();
  assert.equal((await session.ensureReady('profile-a')).status, 'ready');
  const initialChecks = readinessChecks;
  const verifyTargets = runtime.verifyTargets;
  let observations = 0;
  runtime.verifyTargets = async (targets) => {
    observations += 1;
    if (observations === 2) windowIds.set('work', 99);
    return verifyTargets(targets);
  };
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'surface-unsafe' });
  assert.equal(readinessChecks, initialChecks);
});

test('concurrent readiness and later reuse share one work window and preserve an unsafe draft', async () => {
  const { control, calls, state } = fixture();
  const session = new BrowserSession({
    processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() { return { login: 'logged-in', editorReady: true }; },
    async alertOwner() { assert.fail('unexpected alert'); },
  });
  await control.start();
  const requests = Array.from({ length: 8 }, () => session.ensureReady('profile-a'));
  const results = await Promise.all(requests);
  assert.equal(results[0].status, 'ready');
  for (const result of results) assert.equal(result, results[0]);
  assert.deepEqual(await session.ensureReady('profile-a'), results[0]);
  state.canUseMuse = false;
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'surface-unsafe' });
  await session.pauseForManualLogin('profile-a');
  assert.deepEqual(await session.resumeAfterManualLogin('profile-a'), { status: 'blocked', reason: 'surface-unsafe' });
  assert.deepEqual(state.windows, ['0x2']);
  assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare', 'picker:picker']);
  assert.deepEqual(session.getOccupancy(), {
    pages: 1, windows: 1, startupPickerWindows: 0, peakPages: 1, peakWindows: 2, peakStartupPickerWindows: 1,
  });
});

test('alerts on explicit Muse logout on the same owned page even when draft safety is lost', async () => {
  const { control, calls, state, changeTargets } = fixture();
  const alerts: OwnerAlert[] = [];
  let logoutProbes = 0;
  const session = new BrowserSession({
    processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse(page, mode) {
      assert.deepEqual(page, { profileId: 'profile-a', targetId: 'work', page: 'page-a' });
      if (state.canUseMuse) return { login: 'logged-in', editorReady: true };
      assert.equal(mode, 'logout-only');
      logoutProbes += 1;
      return { login: 'logged-out' };
    },
    async alertOwner(alert) { alerts.push(alert); },
  });
  await control.start();
  assert.equal((await session.ensureReady('profile-a')).status, 'ready');
  const workTargets = state.targets;
  state.canUseMuse = false;
  state.targets = [...workTargets, { id: 'extra', url: 'https://muse.ai/', kind: 'page' }];
  state.windows = ['0x2', '0x3'];
  changeTargets();
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'surface-unsafe' });
  assert.equal(logoutProbes, 0);
  assert.deepEqual(alerts, []);

  state.targets = workTargets;
  state.windows = ['0x2'];
  changeTargets();
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'muse-login-required' });
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'manual-login-paused' });
  assert.deepEqual(alerts, [{ profileId: 'profile-a', reason: 'muse-login-required' }]);
  assert.equal(logoutProbes, 1);
  assert.deepEqual(calls, ['launch', 'open:profile-a', 'navigate:page-a:about:blank', 'prepare', 'picker:picker']);
});

test('frozen session rechecks Muse readiness on reuse and waits for the residual window to disappear before recovering', async () => {
  const { control, state, calls, changeTargets } = fixture();
  const session = new BrowserSession({
    processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() { calls.push('muse-readiness'); return { login: 'logged-in', editorReady: true }; },
    async alertOwner() { assert.fail('unexpected owner alert'); },
  });
  await control.start();
  assert.equal((await session.ensureReady('profile-a')).status, 'ready');
  assert.equal((await session.ensureReady('profile-a')).status, 'ready');
  assert.equal(calls.filter((call) => call === 'muse-readiness').length, 2);

  state.targets = [];
  changeTargets();
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'surface-unsafe' });
  assert.equal(calls.filter((call) => call === 'open:profile-a').length, 1);
  state.windows = [];
  assert.equal((await session.ensureReady('profile-a')).status, 'ready');
  assert.equal(calls.filter((call) => call === 'open:profile-a').length, 2);
});

test('reconciles a confirmed open when its existing Muse draft proof later becomes safe', async () => {
  const { control, state, calls } = fixture();
  const session = new BrowserSession({
    processControl: control,
    bindings: [{ profileId: 'profile-a', museAccountId: '101' }],
    async observeMuse() { return { login: 'logged-in', editorReady: true }; },
    async alertOwner() { assert.fail('unexpected owner alert'); },
  });
  state.canUseMuse = false;
  state.targets = [];
  state.windows = [];
  await control.start();
  assert.equal((await session.ensureReady('profile-a')).status, 'blocked');
  state.canUseMuse = true;
  assert.equal((await session.ensureReady('profile-a')).status, 'ready');
  assert.equal(calls.filter((call) => call === 'open:profile-a').length, 1);
});

test('refuses to close the picker when work and picker share a CDP window or use a stale page', async () => {
  for (const cause of ['shared-window', 'stale-page']) {
    const { control, calls, runtime, windowIds } = fixture();
    await control.start();
    const initial = await control.observe(location, 'profile-a');
    if (initial.status !== 'owned-connected') assert.fail('expected connection');
    const open = runtime.sdk.openProfilePage;
    runtime.sdk.openProfilePage = async (profileId) => {
      const result = await open(profileId);
      if (cause === 'shared-window') windowIds.set('work', 1);
      if (cause === 'stale-page') return { ...result, page: 'closed-page' };
      return result;
    };
    await assert.rejects(() => initial.sdk.openProfilePage('profile-a'));
    await assert.rejects(() => initial.sdk.openProfilePage('profile-a'));
    assert.deepEqual(calls, ['launch', 'open:profile-a']);
  }
});
