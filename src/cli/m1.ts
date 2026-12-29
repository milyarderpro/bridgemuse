import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstatSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { connect, defaultArgs } from 'puppeteer-core';
import type { Browser, CDPSession } from 'puppeteer-core';
import { resolveConfiguration } from '@1browser/sdk';
import { closeVerifiedStartupPicker, linuxBrowserLaunchOptions, matchesLinuxTargets, observeLinuxStartup } from '../browser/linux-browser-control.ts';
import { linuxChildStartTime, linuxDirectoryStatus, linuxWindowsForPid, ownsSingletonLock } from '../browser/linux-browser-evidence.ts';
import { LocalBrowserInventory } from '../browser/local-browser-inventory.ts';
import type { WindowTarget } from '../browser/local-browser-inventory.ts';
import { isInitialProfileUrl, isMusePage, isSameProfilePageUrl, LOCAL_BROWSER_LOCATION } from '../browser/local-browser-platform.ts';
import { createOneBrowserSdkAdapter } from '../browser/one-browser-sdk.ts';
import { observeMuse } from '../muse/muse-session.ts';

function trustedProfileId(): string {
  const file = new URL('../../storage/private/trusted-m1.json', import.meta.url);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077) throw new Error();
  const binding: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!binding || typeof binding !== 'object' || !('profileId' in binding) ||
      typeof binding.profileId !== 'string' || !binding.profileId || binding.profileId.trim() !== binding.profileId) {
    throw new Error();
  }
  return binding.profileId;
}

function desktopOptions() {
  const pid = execFileSync('/usr/bin/pgrep', ['-x', 'xfdesktop'], { encoding: 'utf8', timeout: 2000 }).trim();
  if (!/^[1-9]\d*$/u.test(pid) || lstatSync(`/proc/${pid}`).uid !== process.getuid?.()) throw new Error();
  const env = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')
    .filter(line => line.includes('=')).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  if (env.DISPLAY !== ':90' || env.HOME !== '/home/admin' || `${env.XDG_CONFIG_HOME}/1browser` !== LOCAL_BROWSER_LOCATION.xdgDataDir ||
      process.env.PUPPETEER_DANGEROUS_NO_SANDBOX === 'true') throw new Error();
  return linuxBrowserLaunchOptions({ ...env, DISPLAY: ':90', HOME: env.HOME });
}

// Send WM_DELETE_WINDOW only to the proven startup picker. Recheck the PID under the X server grab.
const DELETE_PICKER = `
import ctypes as c, sys
x = c.CDLL('libX11.so.6')
x.XOpenDisplay.restype = c.c_void_p
d = c.c_void_p(x.XOpenDisplay(None))
assert d.value
w = c.c_ulong(int(sys.argv[1], 16))
atom = lambda name: x.XInternAtom(d, name, 1)
x.XGrabServer(d)
try:
    kind, fmt, count, rest, data = c.c_ulong(), c.c_int(), c.c_ulong(), c.c_ulong(), c.c_void_p()
    assert not x.XGetWindowProperty(d, w, atom(b'_NET_WM_PID'), 0, 1, 0, 6,
        c.byref(kind), c.byref(fmt), c.byref(count), c.byref(rest), c.byref(data))
    assert kind.value == 6 and fmt.value == 32 and count.value == 1 and not rest.value
    assert c.cast(data, c.POINTER(c.c_ulong))[0] == int(sys.argv[2])
    event = (c.c_long * 24)()
    event[:9] = [33, 0, 0, d.value, w.value, atom(b'WM_PROTOCOLS'), 32, atom(b'WM_DELETE_WINDOW'), 0]
    assert x.XSendEvent(d, w, 0, 0, c.byref(event))
finally:
    x.XUngrabServer(d)
    x.XCloseDisplay(d)
`;

export async function openWorkspace(browser: Browser, cdp: CDPSession, profileId: string, desktop: {
  owns(): boolean;
  windows(): string[] | undefined;
  deletePicker(window: string): void;
}, opening: () => void, wait: (ms: number) => Promise<void> = delay) {
  const sdk = createOneBrowserSdkAdapter({ browser, cdp });
  const hasControl = () => desktop.owns() && browser.connected && !cdp.detached;
  const windows = () => hasControl() ? desktop.windows() : undefined;
  const readTargets = async (timeoutMs = 5000) => (await cdp.send('Target.getTargets', { filter: [{}] }, { timeout: timeoutMs })).targetInfos;
  const targets = (): WindowTarget[] => browser.targets().flatMap((target): WindowTarget[] => {
    const type = target.type();
    if (['browser', 'service_worker', 'shared_worker', 'background_page'].includes(type)) return [];
    const id = '_targetId' in target && typeof target._targetId === 'string' ? target._targetId : '';
    const url = target.url();
    const kind = type === 'page' ? 'page' : type === 'other' && url === 'chrome://profile-picker/' ? 'picker' : 'unknown';
    return [{ id, kind, url }];
  });
  let workId: string | undefined;
  const launchPicker = await observeLinuxStartup({ hasControl, windows, targets, readTargets, async authenticate() {
    const status = await sdk.authenticate().catch(() => { throw new Error('sdk-auth-unavailable'); });
    if (status !== 'authenticated') throw new Error('sdk-login-required');
    return status;
  } }, wait);
  const inventory = new LocalBrowserInventory({
    launchPicker, targets, windows,
    onTargetChange(listener) {
      browser.on('targetcreated', listener).on('targetchanged', listener).on('targetdestroyed', listener);
    },
    async windowId(targetId) {
      try { return (await cdp.send('Browser.getWindowForTarget', { targetId })).windowId; }
      catch { return undefined; }
    },
    async verifyTargets(expected) { return matchesLinuxTargets(expected, await readTargets(), workId) && hasControl(); },
  });
  if (!await sdk.hasExactProfile(profileId)) throw new Error('profile-unavailable');
  const before = await inventory.read();
  if (!before || before.targets.some(target => target.kind === 'page') || !inventory.isCurrent(before)) throw new Error();
  opening();
  const opened = await sdk.openProfilePage(profileId);
  const { page, targetId } = opened;
  workId = targetId;
  if (opened.profileId !== profileId || !targetId || page.browser() !== browser) throw new Error('sdk-target-unconfirmed');
  await wait(3900);
  const initial = await inventory.read();
  const url = page.url();
  const hasOneNewWindow = initial?.windows.filter(id => !before.windows.includes(id)).length === 1;
  const hasWorkTarget = initial?.targets.some(target => target.id === targetId && target.kind === 'page' && isSameProfilePageUrl(target.url, url));
  const isCurrentInventory = initial ? inventory.isCurrent(initial) : false;
  if (!initial || !hasOneNewWindow || !hasWorkTarget || !isCurrentInventory || page.isClosed()) throw new Error();
  if (isInitialProfileUrl(url)) {
    await page.goto('https://muse.ai/?aymh_complete=1', { waitUntil: 'domcontentloaded', timeout: 10000 });
  } else if (!isMusePage(url)) throw new Error();
  if (!isMusePage(page.url()) || !hasControl()) throw new Error();
  await page.waitForSelector('textarea[data-hatch-composer-prehydration-input]', { visible: true, timeout: 20000 });
  const current = await inventory.read();
  const workWindowId = current?.windowIds.get(targetId);
  if (!current || workWindowId === undefined || workWindowId !== initial.windowIds.get(targetId) || !isMusePage(page.url())) throw new Error();
  const muse = await observeMuse(opened);
  if (muse.login !== 'logged-in' || !muse.editorReady) throw new Error('muse-unverified');
  if (!inventory.isCurrent(current)) throw new Error();
  if (current.picker && launchPicker) {
    await closeVerifiedStartupPicker(launchPicker, {
      targets: current.observedTargets,
      authorize: () => inventory.isStartupPicker(launchPicker.targetId) && inventory.isCurrent(current) && !page.isClosed(),
    }, readTargets, desktop.deletePicker, targetId);
  }
  await page.bringToFront();
  await wait(1900);
  const final = await inventory.read();
  if (!final || final.targets.length !== 1 || final.windowIds.get(targetId) !== workWindowId || !isMusePage(page.url())) throw new Error();
  const ready = await observeMuse(opened);
  if (ready.login !== 'logged-in' || !ready.editorReady || !inventory.isCurrent(final)) throw new Error('muse-unverified');
}

async function launchM1() {
  const profileId = trustedProfileId();
  const options = desktopOptions();
  const userDataDir = LOCAL_BROWSER_LOCATION.xdgDataDir;
  const status = linuxDirectoryStatus();
  if (status !== 'free') throw new Error(`directory-${status}`);
  const config = await resolveConfiguration({
    applicationId: 'bridgemuse', env: {}, options: { executablePath: options.executablePath, userDataDir, auth: { mode: 'error' } },
  });
  if (config.userDataDir !== userDataDir || config.executablePath !== options.executablePath) throw new Error();

  // Puppeteer launch() installs a force-kill exit hook. Own the child explicitly and attach only
  // to its loopback endpoint, so disconnecting an uncertain workspace never kills the browser.
  const ignored = options.ignoreDefaultArgs;
  if (!Array.isArray(ignored)) throw new Error();
  const args = (await defaultArgs(options)).filter(arg => !ignored.includes(arg));
  if (linuxDirectoryStatus() !== 'free') throw new Error('directory-busy');
  const child = spawn(config.executablePath, args, {
    env: options.env, detached: true, stdio: ['ignore', 'ignore', 'pipe'],
  });
  const pid = child.pid;
  const startTime = pid && linuxChildStartTime(pid);
  const owns = () => !!pid && !!startTime && linuxChildStartTime(pid) === startTime && ownsSingletonLock(pid);
  const exited = once(child, 'exit').then(() => true, () => false);
  let browser: Browser | undefined;
  let cdp: CDPSession | undefined;
  return {
    async prepare(opening: () => void) {
      if (!pid || !startTime) throw new Error();
      const lines = createInterface({ input: child.stderr });
      const timeout = AbortSignal.timeout(15000);
      timeout.addEventListener('abort', () => lines.close(), { once: true });
      let endpoint: string | undefined;
      for await (const line of lines) {
        endpoint = /^DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\da-f-]+)$/u.exec(line)?.[1];
        if (endpoint) break;
      }
      child.stderr.resume();
      if (!endpoint || !owns()) throw new Error();
      // protocolTimeout covers CDP requests, not the initial WebSocket handshake.
      const connection = connect({ browserWSEndpoint: endpoint, defaultViewport: null, protocolTimeout: 5000 });
      browser = await Promise.race([connection, delay(10000, undefined, { ref: false })]);
      if (!browser) {
        connection.then(late => late.disconnect()).catch(() => undefined);
        throw new Error('cdp-timeout');
      }
      cdp = await browser.target().createCDPSession();
      const { DISPLAY, XAUTHORITY } = options.env;
      await openWorkspace(browser, cdp, profileId, {
        owns,
        windows: () => linuxWindowsForPid(pid, DISPLAY, XAUTHORITY),
        deletePicker(window) {
          execFileSync('/usr/bin/python3', ['-I', '-S', '-c', DELETE_PICKER, window, String(pid)], {
            env: { DISPLAY, XAUTHORITY }, stdio: 'ignore', timeout: 1500,
          });
        },
      }, opening);
    },
    async closeStartup() {
      if (child.exitCode !== null || child.signalCode !== null) return true;
      if (!owns()) return false;
      if (cdp && browser?.connected && !cdp.detached) {
        const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{}] });
        if (targetInfos.some(target => target.type !== 'browser' &&
            (target.url !== 'chrome://profile-picker/' || !['other', 'browser_ui'].includes(target.type)))) return false;
        if (!owns()) return false;
        // Chromium may disconnect before acknowledging Browser.close. Only exit proves completion.
        await cdp.send('Browser.close').catch(() => undefined);
      } else return false;
      return Promise.race([exited, delay(5000, false, { ref: false })]);
    },
    async wait() {
      if (!browser?.connected) throw new Error();
      const disconnected = new Promise<void>(resolve => browser?.once('disconnected', resolve));
      await Promise.race([exited, disconnected]);
      if (!await Promise.race([exited, delay(5000, false, { ref: false })])) throw new Error();
    },
    async disconnect() {
      child.unref();
      if ('unref' in child.stderr && typeof child.stderr.unref === 'function') child.stderr.unref();
      await browser?.disconnect();
    },
  };
}

export async function runM1(launch = launchM1, report = console.log): Promise<number> {
  let controller: Awaited<ReturnType<typeof launchM1>> | undefined;
  let opening = false;
  try {
    controller = await launch();
    await controller.prepare(() => { opening = true; });
    report('M1 ready on Xfce :90. Close the browser normally to end this command.');
    await controller.wait();
    return 0;
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    const status = ['sdk-login-required', 'sdk-auth-unavailable', 'cdp-timeout', 'profile-unavailable', 'directory-busy', 'directory-locked', 'directory-foreign',
      'directory-unknown', 'muse-unverified'].includes(reason) ? reason : 'startup or workspace unconfirmed';
    report(`M1: ${status}`);
    if (controller && !opening && !await controller.closeStartup().catch(() => false)) {
      report('M1: graceful shutdown unconfirmed; check the desktop before retrying.');
    }
    if (opening) report('M1: preserving any open window; check the desktop before retrying.');
    return 1;
  } finally {
    await controller?.disconnect();
  }
}

if (import.meta.main) {
  process.exitCode = await runM1().catch(() => {
    console.error('M1: controller failure');
    return 1;
  });
  // A stalled handshake can retain a socket even after the child exits. Bound only the CLI's
  // own lifetime after cleanup, without signalling a browser or removing a Singleton link.
  if (process.exitCode) setTimeout(() => process.exit(1), 2000).unref();
}
