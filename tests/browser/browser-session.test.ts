import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { BrowserSession } from '../../src/browser/browser-session.ts';
import type {
  BrowserObservation,
  ExpectedProfile,
  OwnerAlert,
  ProfileSurface,
  MuseReadiness,
} from '../../src/browser/session-control.ts';

const page = { profileId: 'profile-a', targetId: 'target-a', page: 'page-a' };
const otherPage = { profileId: 'profile-b', targetId: 'target-b', page: 'page-b' };
function fixture() {
  const surfaces = new Map<string, ProfileSurface<string>>();
  const readiness = new Map<string, MuseReadiness>();
  const calls: string[] = [];
  const alerts: OwnerAlert[] = [];
  const occupancy = {
    windows: 0, pages: 0, startupPickerWindows: 1, peakStartupPickerWindows: 1,
    peakWindows: 1, peakPages: 0,
  };
  const sdk = {
    async authenticate() {
      calls.push('auth');
      return state.sdkAuth;
    },
    async hasExactProfile(profileId: string) {
      calls.push(`lookup:${profileId}`);
      return state.hasProfile;
    },
    async openProfilePage(profileId: string) {
      calls.push(`open:${profileId}`);
      await state.waitForOpen;
      if (state.failOpen) throw new Error('synthetic private detail');
      const opened = profileId === page.profileId ? page : otherPage;
      surfaces.set(profileId, { status: 'present', page: opened });
      Object.assign(occupancy, {
        windows: surfaces.size, pages: surfaces.size, startupPickerWindows: 0,
        peakWindows: Math.max(occupancy.peakWindows, surfaces.size + 1),
        peakPages: Math.max(occupancy.peakPages, surfaces.size),
      });
      return opened;
    },
  };
  type ProcessState = { status: 'owned-connected'; processId: string }
    | Exclude<BrowserObservation<string>, { status: 'owned-connected' }>;
  const state: {
    process: ProcessState;
    sdkAuth: 'authenticated' | 'login-required';
    waitForOpen: Promise<void>;
    failOpen: boolean;
    failRelaunch: boolean;
    hasProfile: boolean;
    afterBrowserSnapshot?: (profileId: string, surface: ProfileSurface<string>) => void;
    afterMuseSnapshot?: () => Promise<void>;
    sendAlert?: () => Promise<void>;
  } = {
    process: { status: 'owned-connected', processId: 'generation-1' },
    sdkAuth: 'authenticated',
    waitForOpen: Promise.resolve(),
    failOpen: false,
    failRelaunch: false,
    hasProfile: true,
  };
  const session = new BrowserSession<string>({
    bindings: [
      { profileId: 'profile-a', museAccountId: '101' },
      { profileId: 'profile-b', museAccountId: '202' },
    ],
    processControl: {
      async observe(location, profileId) {
        assert.deepEqual(location, {
          display: ':90', xdgDataDir: '/home/admin/.config/muse-bridge-vnc/1browser',
        });
        if (state.process.status !== 'owned-connected') return state.process;
        const surface: ProfileSurface<string> = surfaces.get(profileId) ?? { status: 'missing' };
        const snapshot = { ...state.process, sdk, surface, occupancy: { ...occupancy } };
        state.afterBrowserSnapshot?.(profileId, surface);
        return snapshot;
      },
      isCurrent(_location, profileId, expected: ExpectedProfile<string>) {
        if (state.process.status !== 'owned-connected' ||
            state.process.processId !== expected.processId || expected.sdk !== sdk) return false;
        const surface = surfaces.get(profileId) ?? { status: 'missing' };
        if (expected.surface.status === 'missing') return surface.status === 'missing';
        return surface.status === 'present' && surface.page === expected.surface.page &&
          occupancy.startupPickerWindows === 0;
      },
      async relaunchIfStillDead(location, processId) {
        assert.equal(location.display, ':90');
        calls.push(`relaunch:${processId}`);
        if (state.failRelaunch) throw new Error('synthetic private launch detail');
        state.process = { status: 'owned-connected', processId: 'generation-2' };
        surfaces.clear();
        Object.assign(occupancy, { windows: 0, pages: 0, startupPickerWindows: 1 });
      },
    },
    async observeMuse(opened) {
      calls.push(`verify:${opened.profileId}`);
      const observed = readiness.get(opened.profileId) ?? {
        login: 'logged-in', editorReady: true,
      } satisfies MuseReadiness;
      await state.afterMuseSnapshot?.();
      return observed;
    },
    async alertOwner(alert) {
      alerts.push(alert);
      await state.sendAlert?.();
    },
  });
  return { session, state, surfaces, readiness, calls, alerts, occupancy };
}

test('pending Muse check cannot cross profiles or switch page handles on the same target', async () => {
  for (const replacement of [otherPage, { ...page, page: 'replacement' }]) {
    const { session, surfaces, occupancy, calls } = fixture();
    surfaces.set(page.profileId, {
      status: 'preparation-pending',
      async resumePreparation(verify) {
        assert.ok(await verify(page));
        if (!await verify(replacement)) return undefined;
        return { ...occupancy, startupPickerWindows: 0 };
      },
    });
    assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'surface-unsafe' });
    assert.deepEqual(calls, ['auth', 'lookup:profile-a', 'verify:profile-a']);
  }
});

test('a pending Muse check expires if control changes before the page is published', async () => {
  const { session, state, surfaces, occupancy } = fixture();
  surfaces.set(page.profileId, {
    status: 'preparation-pending',
    async resumePreparation(verify) {
      assert.ok(await verify(page));
      surfaces.set(page.profileId, { status: 'present', page });
      state.process = { status: 'owned-connected', processId: 'generation-2' };
      return { ...occupancy, startupPickerWindows: 0 };
    },
  });
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'control-unavailable' });
});

test('review: verifies Muse login after the final browser snapshot even on the same target', async () => {
  const { session, state, readiness, alerts } = fixture();
  assert.equal((await session.ensureReady('profile-a')).status, 'ready');
  let snapshots = 0;
  state.afterBrowserSnapshot = () => {
    snapshots += 1;
    if (snapshots === 3) {
      readiness.set('profile-a', { login: 'logged-out' });
    }
  };
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'muse-login-required' });
  assert.equal(snapshots, 3, 'reuse refreshes the resolved workspace before Muse login');
  assert.deepEqual(alerts, [{ profileId: 'profile-a', reason: 'muse-login-required' }]);
});

test('review: rejects generation change or disconnect while the Muse observer is pending', async () => {
  for (const change of ['generation-change', 'disconnect']) {
    const { session, state, calls } = fixture();
    state.afterBrowserSnapshot = (_profileId, surface) => { calls.push(`snapshot:${surface.status}`); };
    state.afterMuseSnapshot = async () => {
      state.process = change === 'disconnect' ? { status: 'owned-disconnected' }
        : { status: 'owned-connected', processId: 'generation-2' };
    };
    assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'control-unavailable' });
    assert.deepEqual(calls.slice(-4), ['open:profile-a', 'snapshot:present', 'snapshot:present', 'verify:profile-a']);
  }
});

test('review: a stale missing snapshot cannot open after a disconnect or another page appears', async () => {
  for (const change of ['disconnect', 'page-appears']) {
    const { session, state, surfaces, calls, occupancy } = fixture();
    let snapshots = 0;
    state.afterBrowserSnapshot = () => {
      snapshots += 1;
      if (snapshots !== 2) return;
      if (change === 'disconnect') {
        state.process = { status: 'owned-disconnected' };
      } else {
        surfaces.set('profile-a', { status: 'present', page });
        Object.assign(occupancy, { windows: 1, pages: 1, startupPickerWindows: 0 });
      }
    };
    assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'control-unavailable' });
    assert.deepEqual(calls, ['auth', 'lookup:profile-a']);
    assert.deepEqual(session.getOccupancy()?.pages, null);
    state.process = { status: 'owned-connected', processId: 'generation-1' };
    assert.deepEqual(await session.ensureReady('profile-a'), { status: 'ready', page });
    assert.equal(calls.filter((call) => call === 'open:profile-a').length, change === 'disconnect' ? 1 : 0);
  }
});

test('review: a hung owner alert allows another profile through and times out for its own profile', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { session, state, readiness, alerts } = fixture();
  const delivery = Promise.withResolvers<void>();
  state.sendAlert = () => delivery.promise;
  readiness.set('profile-a', { login: 'logged-out' });

  let blockedResult: unknown;
  const blocked = session.ensureReady('profile-a').then((result) => { blockedResult = result; });
  let healthyResult: unknown;
  const healthy = session.ensureReady('profile-b').then((result) => { healthyResult = result; });
  await nextTurn();
  assert.deepEqual(alerts, [{ profileId: 'profile-a', reason: 'muse-login-required' }]);
  assert.deepEqual(healthyResult, { status: 'ready', page: otherPage });
  assert.equal(blockedResult, undefined);

  context.mock.timers.tick(60_000);
  await nextTurn();
  assert.deepEqual(blockedResult, { status: 'blocked', reason: 'muse-login-required', ownerAlertFailed: true });
  delivery.reject(new Error('synthetic late delivery failure'));
  await Promise.all([blocked, healthy]);
  readiness.set('profile-a', { login: 'logged-in', editorReady: true });
  assert.deepEqual(await session.resumeAfterManualLogin('profile-a'), { status: 'ready', page });
});

test('coalesces same-profile requests and records picker and peaks separately from steady counts', async () => {
  const { session, state, calls } = fixture();
  const gate = Promise.withResolvers<void>();
  state.waitForOpen = gate.promise;
  const first = session.ensureReady('profile-a');
  const second = session.ensureReady('profile-a');
  assert.equal(first, second);
  gate.resolve();
  assert.deepEqual(await first, { status: 'ready', page });
  assert.deepEqual(await second, { status: 'ready', page });
  assert.deepEqual(calls, ['auth', 'lookup:profile-a', 'open:profile-a', 'verify:profile-a']);
  assert.deepEqual(session.getOccupancy(), {
    windows: 1, pages: 1, startupPickerWindows: 0, peakStartupPickerWindows: 1,
    peakWindows: 2, peakPages: 1,
  });
});

test('reuse holds unknown login and an unready editor, then checks the same page again', async () => {
  const { session, readiness, calls, alerts } = fixture();
  assert.equal((await session.ensureReady(page.profileId)).status, 'ready');
  readiness.set(page.profileId, { login: 'unknown' });
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'muse-login-unknown' });
  readiness.set(page.profileId, { login: 'logged-in', editorReady: false });
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'editor-not-ready' });
  readiness.delete(page.profileId);
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'ready', page });
  assert.equal(calls.filter(call => call === 'open:profile-a').length, 1);
  assert.deepEqual(alerts, []);
});

test('manual pause discards an in-flight Muse check and leaves the other profile available', async () => {
  const { session, state, calls, alerts, surfaces } = fixture();
  const probing = Promise.withResolvers<void>();
  const finishProbe = Promise.withResolvers<void>();
  state.afterMuseSnapshot = async () => {
    probing.resolve();
    await finishProbe.promise;
  };
  const ready = session.ensureReady(page.profileId);
  await probing.promise;
  const paused = session.pauseForManualLogin(page.profileId);
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'manual-login-paused' });
  finishProbe.resolve();
  await paused;
  assert.deepEqual(await ready, { status: 'blocked', reason: 'manual-login-paused' });
  assert.deepEqual(await session.ensureReady(otherPage.profileId), { status: 'ready', page: otherPage });

  surfaces.delete(page.profileId);
  assert.deepEqual(await session.resumeAfterManualLogin(page.profileId), { status: 'blocked', reason: 'surface-unsafe' });
  state.process = { status: 'owned-dead', processId: 'generation-1', directory: 'free' };
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'manual-login-paused' });
  assert.equal(calls.filter(call => call === 'open:profile-a').length, 1);
  assert.ok(!calls.some(call => call.startsWith('relaunch:')));
  assert.deepEqual(alerts, []);
});

test('manual login recheck stays pinned to the logout workspace and cannot publish a cancelled proof', async () => {
  const { session, state, readiness, surfaces, alerts } = fixture();
  assert.equal((await session.ensureReady(page.profileId)).status, 'ready');
  const wasActive = session.captureManualLoginGuard(page.profileId);
  readiness.set(page.profileId, { login: 'logged-out' });
  assert.deepEqual(await session.recheckReadyPage(page), { status: 'blocked', reason: 'muse-login-required' });
  assert.deepEqual(await session.resumeAfterManualLogin(page.profileId), { status: 'blocked', reason: 'muse-login-required' });
  assert.equal(wasActive(), false);
  assert.equal(alerts.length, 1);

  readiness.set(page.profileId, { login: 'logged-in', editorReady: true });
  state.process = { status: 'foreign' };
  assert.deepEqual(await session.resumeAfterManualLogin(page.profileId), { status: 'blocked', reason: 'foreign-process' });
  state.process = { status: 'owned-connected', processId: 'different-generation' };
  assert.deepEqual(await session.resumeAfterManualLogin(page.profileId), { status: 'blocked', reason: 'surface-unsafe' });
  state.process = { status: 'owned-connected', processId: 'generation-1' };
  surfaces.set(page.profileId, { status: 'present', page: { ...page, targetId: 'another-tab' } });
  assert.deepEqual(await session.resumeAfterManualLogin(page.profileId), { status: 'blocked', reason: 'surface-unsafe' });
  surfaces.set(page.profileId, { status: 'present', page });

  const probing = Promise.withResolvers<void>();
  const finishProbe = Promise.withResolvers<void>();
  state.afterMuseSnapshot = async () => {
    probing.resolve();
    await finishProbe.promise;
  };
  const stop = new AbortController();
  const resuming = session.resumeAfterManualLogin(page.profileId, { signal: stop.signal });
  await probing.promise;
  stop.abort();
  finishProbe.resolve();
  assert.deepEqual(await resuming, { status: 'blocked', reason: 'manual-login-paused' });
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'manual-login-paused' });
});

test('a reconnected workspace must prove current Muse readiness before it is reused', async () => {
  const { session, state, readiness, calls } = fixture();
  assert.equal((await session.ensureReady(page.profileId)).status, 'ready');
  state.process = { status: 'owned-disconnected' };
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'control-disconnected' });
  state.process = { status: 'owned-connected', processId: 'generation-1' };
  readiness.set(page.profileId, { login: 'unknown' });
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'muse-login-unknown' });
  readiness.delete(page.profileId);
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'ready', page });
  assert.equal(calls.filter(call => call === 'open:profile-a').length, 1);
});

test('recovers a confirmed missing tab but leaves a control disconnect alone', async () => {
  const { session, state, surfaces, calls } = fixture();
  await session.ensureReady('profile-a');
  surfaces.clear();
  state.process = { status: 'owned-disconnected' };
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'control-disconnected' });
  assert.deepEqual(calls, ['auth', 'lookup:profile-a', 'open:profile-a', 'verify:profile-a']);
  state.process = { status: 'owned-connected', processId: 'generation-1' };
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'ready', page });
  assert.equal(calls.filter((call) => call === 'open:profile-a').length, 2);
});

test('rechecking a ready page for recovery cannot open a missing page or use a replacement', async () => {
  const { session, surfaces, calls } = fixture();
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'ready', page });
  surfaces.delete(page.profileId);
  assert.deepEqual(await session.recheckReadyPage(page), { status: 'blocked', reason: 'surface-unsafe' });
  surfaces.set(page.profileId, { status: 'present', page: { ...page, page: 'replacement' } });
  assert.deepEqual(await session.recheckReadyPage(page), { status: 'blocked', reason: 'surface-unsafe' });
  assert.equal(calls.filter(call => call === 'open:profile-a').length, 1);
  assert.equal(calls.filter(call => call === 'verify:profile-a').length, 1);
});

test('holds foreign, unknown and locked process states without invoking the SDK', async () => {
  const { session, state, calls } = fixture();
  for (const status of ['foreign', 'unknown', 'locked'] satisfies Array<'foreign' | 'unknown' | 'locked'>) {
    state.process = { status };
    assert.equal((await session.ensureReady('profile-a')).status, 'blocked');
  }
  state.process = { status: 'owned-dead', processId: 'generation-1', directory: 'locked' };
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'directory-locked' });
  assert.deepEqual(calls, []);
});

test('SDK expiry stops profile lookup; Muse expiry blocks only its own profile', async () => {
  const { session, state, readiness, calls, alerts } = fixture();
  state.sdkAuth = 'login-required';
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'sdk-login-required' });
  assert.deepEqual(calls, ['auth']);
  state.sdkAuth = 'authenticated';
  readiness.set('profile-a', { login: 'logged-out' });
  const requests = await Promise.all([session.ensureReady('profile-a'), session.ensureReady('profile-b')]);
  assert.deepEqual(requests, [
    { status: 'blocked', reason: 'muse-login-required' }, { status: 'ready', page: otherPage },
  ]);
  readiness.delete(page.profileId);
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'manual-login-paused' });
  assert.deepEqual(await session.resumeAfterManualLogin(page.profileId), { status: 'ready', page });
  assert.equal(calls.filter(call => call === 'open:profile-a').length, 1);
  assert.ok(calls.indexOf('verify:profile-a') < calls.indexOf('lookup:profile-b'));
  assert.deepEqual(alerts, [
    { profileId: 'profile-a', reason: 'sdk-login-required' },
    { profileId: 'profile-a', reason: 'muse-login-required' },
  ]);
});

test('relaunches one confirmed dead owned generation with a free directory and re-verifies', async () => {
  const { session, state, readiness, calls, occupancy } = fixture();
  await session.ensureReady('profile-a');
  occupancy.peakPages = 3;
  state.process = { status: 'owned-dead', processId: 'generation-1', directory: 'free' };
  readiness.set('profile-a', { login: 'unknown' });
  assert.deepEqual(await Promise.all([session.ensureReady('profile-a'), session.ensureReady('profile-a')]), [
    { status: 'blocked', reason: 'muse-login-unknown' }, { status: 'blocked', reason: 'muse-login-unknown' },
  ]);
  assert.deepEqual(calls.slice(4), ['relaunch:generation-1', 'auth', 'lookup:profile-a', 'open:profile-a', 'verify:profile-a']);
  assert.equal(session.getOccupancy()?.peakPages, 3);
});

test('reconciles an uncertain open without issuing another open', async () => {
  const { session, state, surfaces, calls, occupancy } = fixture();
  state.failOpen = true;
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'open-uncertain' });
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'open-uncertain' });
  surfaces.set('profile-a', { status: 'present', page });
  Object.assign(occupancy, { windows: 1, pages: 1, startupPickerWindows: 0 });
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'ready', page });
  assert.equal(calls.filter((call) => call === 'open:profile-a').length, 1);
});

test('a stale present observation cannot clear a lost open across disconnect and failed relaunch', async () => {
  const { session, state, surfaces, calls, occupancy } = fixture();
  state.failOpen = true;
  const uncertain = { status: 'blocked', reason: 'open-uncertain' };
  assert.deepEqual(await session.ensureReady(page.profileId), uncertain);
  state.process = { status: 'owned-disconnected' };
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'control-disconnected' });
  state.process = { status: 'owned-dead', processId: 'generation-1', directory: 'unknown' };
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'ownership-unknown' });
  state.process.directory = 'free';
  state.failRelaunch = true;
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'relaunch-uncertain' });
  state.process = { status: 'owned-connected', processId: 'generation-1' };
  assert.deepEqual(await session.ensureReady(page.profileId), uncertain);
  surfaces.set(page.profileId, { status: 'present', page });
  Object.assign(occupancy, { windows: 1, pages: 1, startupPickerWindows: 0 });
  let observations = 0;
  state.afterBrowserSnapshot = () => {
    observations += 1;
    if (observations === 2) surfaces.clear();
  };
  assert.deepEqual(await session.ensureReady(page.profileId), { status: 'blocked', reason: 'control-unavailable' });
  assert.deepEqual(await session.ensureReady(page.profileId), uncertain);
  assert.equal(calls.filter((call) => call === 'open:profile-a').length, 1);
  assert.equal(calls.filter((call) => call.startsWith('relaunch:')).length, 1);
});

test('does not report stale current counts after an unconfirmed open', async () => {
  const { session, state } = fixture();
  state.failOpen = true;
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'open-uncertain' });
  assert.deepEqual(session.getOccupancy(), {
    windows: null, pages: null, startupPickerWindows: null,
    peakWindows: 1, peakPages: 0, peakStartupPickerWindows: 1,
  });
});

test('blocks a picker left open without asking the Muse observer to use the page', async () => {
  const { session, surfaces, calls, occupancy } = fixture();
  surfaces.set('profile-a', { status: 'present', page });
  Object.assign(occupancy, { windows: 1, pages: 1 });
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'surface-unsafe' });
  assert.deepEqual(calls, ['auth', 'lookup:profile-a']);
});

test('holds an uncertain relaunch rather than repeating it against the same dead generation', async () => {
  const { session, state, calls } = fixture();
  state.process = { status: 'owned-dead', processId: 'generation-1', directory: 'free' };
  state.failRelaunch = true;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'relaunch-uncertain' });
  }
  assert.deepEqual(calls, ['relaunch:generation-1']);
});

test('holds unbound requests, missing profiles and unsafe profile surfaces', async () => {
  const { session, state, surfaces, calls } = fixture();
  assert.deepEqual(await session.ensureReady('other'), { status: 'blocked', reason: 'profile-unbound' });
  assert.deepEqual(calls, []);
  state.hasProfile = false;
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'profile-unavailable' });
  state.hasProfile = true;
  surfaces.set('profile-a', { status: 'unsafe' });
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'surface-unsafe' });
  surfaces.set('profile-a', { status: 'present', page: otherPage });
  assert.deepEqual(await session.ensureReady('profile-a'), { status: 'blocked', reason: 'surface-unsafe' });
  assert.deepEqual(calls, ['auth', 'lookup:profile-a', 'auth', 'lookup:profile-a', 'auth', 'lookup:profile-a']);
});
