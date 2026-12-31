import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { CDPSession, type Browser, type LaunchOptions, type Page, type Target } from 'puppeteer-core';
import { PROVISIONED_PROFILE_LABEL } from '../config/browser-profile-bindings.ts';
import { prepareMuseWorkspace } from '../muse/muse-session.ts';
import { clickVerifiedProxyRetry } from './chromium-proxy-retry.ts';
import { LocalBrowserControl } from './local-browser-control.ts';
import type { StartupPicker, WindowTarget } from './local-browser-inventory.ts';
import {
  linuxDirectoryStatus, linuxWindowsForPid, resolveXauthority,
} from './linux-browser-evidence.ts';
import { launchLinuxBrowserProcess, LINUX_STARTUP_TIMEOUT_MS, reconnectLinuxBrowserProcess,
  type LinuxBrowserConnection } from './linux-browser-process.ts';
import { readBrowserProvenance, saveBrowserProvenance } from './linux-browser-provenance.ts';
import { CHROMIUM_ERROR_URL, isExactMuseMainUrl, isMusePage, isSameProfilePageUrl, LOCAL_BROWSER_LOCATION, MUSE_HOME } from './local-browser-platform.ts';
import type { LocalBrowserOptions, WorkspaceIdentity, WorkspaceStage } from './local-browser-platform.ts';
import { createOneBrowserSdkAdapter } from './one-browser-sdk.ts';
import type { CloseCapableBrowser, ProcessCloseProof } from './owned-browser-generation.ts';
import type { ProfilePage, ProfileSdk } from './session-control.ts';

export interface TrustedXfceEnvironment {
  DISPLAY: ':90';
  HOME: string;
  XAUTHORITY?: string;
  XDG_CONFIG_HOME?: string;
  XDG_DATA_HOME?: string;
  XDG_RUNTIME_DIR?: string;
  DBUS_SESSION_BUS_ADDRESS?: string;
}

const STARTUP_SETTLE_MS = 1_900;
const STARTUP_POLL_MS = 200;
const STARTUP_EMPTY_SAMPLES = 11; // Two seconds between the first and last empty samples.
const STARTUP_MAX_SAMPLES = 21;
const STARTUP_INVENTORY_TIMEOUT_MS = 6_000;
const IGNORED_DEFAULT_ARGS = ['--password-store=basic', '--use-mock-keychain', 'about:blank'];
let linuxLaunchClaimed = false;

type ResolvedDesktop = TrustedXfceEnvironment & { XAUTHORITY: string };

export function linuxBrowserLaunchOptions(desktop: TrustedXfceEnvironment): LaunchOptions & {
  executablePath: string;
  env: ResolvedDesktop;
} {
  // Pass only the trusted desktop environment fields. In particular, never inherit application secrets.
  const { DISPLAY, HOME, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } = desktop;
  if (DISPLAY !== LOCAL_BROWSER_LOCATION.display) {
    throw new Error('Trusted Xfce desktop environment is required');
  }
  const XAUTHORITY = resolveXauthority(HOME, desktop.XAUTHORITY);
  return {
    executablePath: '/usr/bin/onebrowser-browser-stable', headless: false, defaultViewport: null,
    waitForInitialPage: false, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
    // The pinned SDK allows 30 s to resolve the one profile window. Do not abandon CDP after 5 s.
    timeout: LINUX_STARTUP_TIMEOUT_MS, protocolTimeout: 30_000,
    env: { DISPLAY, HOME, XAUTHORITY, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS },
    ignoreDefaultArgs: [...IGNORED_DEFAULT_ARGS],
    args: ['--remote-debugging-port=0', `--user-data-dir=${LOCAL_BROWSER_LOCATION.xdgDataDir}`,
      '--no-first-run', '--no-startup-window'],
  };
}

function discoverDesktop(): TrustedXfceEnvironment {
  const pid = execFileSync('/usr/bin/pgrep', ['-x', 'xfdesktop'], { encoding: 'utf8', timeout: 2000 }).trim();
  if (!/^[1-9]\d*$/u.test(pid) || lstatSync(`/proc/${pid}`).uid !== process.getuid?.()) {
    throw new Error('Trusted Xfce desktop process is unavailable');
  }
  const env = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')
    .filter((line) => line.includes('=')).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  if (env.DISPLAY !== LOCAL_BROWSER_LOCATION.display || env.HOME !== '/home/admin' ||
      `${env.XDG_CONFIG_HOME}/1browser` !== LOCAL_BROWSER_LOCATION.xdgDataDir) {
    throw new Error('Trusted Xfce desktop environment is unavailable');
  }
  return { ...env, DISPLAY: LOCAL_BROWSER_LOCATION.display, HOME: env.HOME };
}

function targetId(target: Target): string | undefined {
  // Puppeteer 25.3.0 does not expose the CDP target ID in its public Target type.
  return '_targetId' in target && typeof target._targetId === 'string' ? target._targetId : undefined;
}

function targetsWithWindows(browser: Browser): WindowTarget[] {
  return browser.targets().flatMap((target): WindowTarget[] => {
    const type = target.type();
    if (NON_WINDOW_TARGET_TYPES.has(type)) return [];
    const url = target.url();
    const id = targetId(target);
    if (!id) return [{ id: '', url, kind: 'unknown' }];
    // Puppeteer maps the raw browser_ui type to other; the raw inventory verifies provenance.
    if (url === 'chrome://profile-picker/') return [{ id, url, kind: type === 'other' ? 'picker' : 'unknown' }];
    return [{ id, url, kind: type === 'page' ? 'page' : 'unknown' }];
  });
}

interface CloseTarget {
  targetId: string;
  type: string;
  url: string;
  subtype?: string;
  browserContextId?: string;
  parentId?: string;
  parentFrameId?: string;
}

const NON_WINDOW_TARGET_TYPES = new Set(['browser', 'service_worker', 'shared_worker', 'background_page']);

function isRawPicker(target: CloseTarget): boolean {
  return !!target.targetId && target.url === 'chrome://profile-picker/' && target.subtype === undefined &&
    (target.type === 'browser_ui' || target.type === 'other');
}

const NEW_TAB_FRAME_URL = 'chrome-untrusted://new-tab-page/';
const MAX_NEW_TAB_QUERY_LENGTH = 2_048;
const OMNIBOX_POPUP_URLS = new Set([
  'chrome://omnibox-popup.top-chrome/',
  'chrome://omnibox-popup.top-chrome/omnibox_popup_aim.html',
]);

function isNewTabFrame(target: CloseTarget, work: CloseTarget): boolean {
  if (target.parentId !== work.targetId || !target.parentFrameId ||
      !isSameProfilePageUrl(work.url, 'chrome://newtab/')) return false;
  const oneGoogleBar = `${NEW_TAB_FRAME_URL}one-google-bar`;
  if (target.url === NEW_TAB_FRAME_URL || target.url === oneGoogleBar) return true;
  const prefix = target.url.startsWith(`${NEW_TAB_FRAME_URL}?`) ? `${NEW_TAB_FRAME_URL}?` :
    target.url.startsWith(`${oneGoogleBar}?`) ? `${oneGoogleBar}?` : undefined;
  if (!prefix) return false;
  const query = target.url.slice(prefix.length);
  return query.length > 0 && query.length <= MAX_NEW_TAB_QUERY_LENGTH && !/[^!-~]|#/u.test(query);
}

export function matchesLinuxTargets(
  expected: readonly WindowTarget[], actual: readonly CloseTarget[], workTargetId?: string,
): boolean {
  const raw = actual.filter(({ type }) => !NON_WINDOW_TARGET_TYPES.has(type));
  const rawById = new Map(raw.map((target) => [target.targetId, target]));
  if (new Set(expected.map(({ id }) => id)).size !== expected.length || rawById.size !== raw.length ||
      raw.some(({ targetId, subtype }) => !targetId || subtype !== undefined)) return false;

  let work: CloseTarget | undefined;
  let hasPicker = false;
  for (const known of expected) {
    const target = rawById.get(known.id);
    if (!target || !isSameProfilePageUrl(known.url, target.url)) return false;
    // Leave companions in the map for the exact type and parent checks below.
    if (known.kind === 'unknown') continue;
    if (known.kind === 'picker') {
      if (hasPicker || !isRawPicker(target)) return false;
      hasPicker = true;
    } else {
      if (work || target.type !== 'page' || target.targetId !== workTargetId) return false;
      work = target;
    }
    rawById.delete(known.id);
  }

  // The native tab and omnibox popups can lack CDP parents. Admit them only around
  // the sole SDK-returned page; the caller separately proves ownership and X11 counts.
  let tabs = 0;
  let omniboxPopups = 0;
  let newTabFrames = 0;
  return [...rawById.values()].every((target) => {
    if (!work) return false;
    if ((target.type === 'tab' || target.type === 'browser_ui') && work.browserContextId !== undefined &&
        target.browserContextId !== undefined && work.browserContextId !== target.browserContextId) return false;
    switch (target.type) {
      case 'tab':
        tabs += 1;
        return tabs === 1 && isSameProfilePageUrl(work.url, target.url) &&
          (target.parentId === undefined || target.parentId === work.targetId) &&
          (work.parentId === undefined || work.parentId === target.targetId);
      case 'browser_ui':
        omniboxPopups += 1;
        return omniboxPopups <= 2 && OMNIBOX_POPUP_URLS.has(target.url) &&
          (target.parentId === undefined || target.parentId === work.targetId);
      case 'iframe':
        newTabFrames += 1;
        return newTabFrames === 1 && isNewTabFrame(target, work);
      default:
        return false;
    }
  });
}

export async function observeLinuxStartup(source: {
  authenticate: ProfileSdk<unknown>['authenticate'];
  hasControl(): boolean;
  targets(): readonly WindowTarget[];
  windows(): readonly string[] | undefined;
  readTargets(timeoutMs: number): Promise<readonly CloseTarget[]>;
  reportStage?(stage: WorkspaceStage): void;
}, wait: (delayMs: number) => Promise<void> = (delayMs) => delay(delayMs)): Promise<StartupPicker | undefined> {
  // Match the proven launcher: allow startup to settle, then check auth in non-interactive mode.
  source.reportStage?.('startup-sdk-auth');
  await wait(STARTUP_SETTLE_MS);
  if (!source.hasControl()) throw new Error('Browser control changed during startup');
  // The session controller still checks auth and reports login-required before opening a profile.
  if (await source.authenticate() === 'login-required') source.reportStage?.('startup-sdk-login-required');

  source.reportStage?.('startup-inventory');
  const deadline = performance.now() + STARTUP_INVENTORY_TIMEOUT_MS;
  let emptySamples = 0;
  let sawWindow = false;
  let observedPickerId: string | undefined;
  for (let attempt = 0; attempt < STARTUP_MAX_SAMPLES; attempt += 1) {
    if (attempt > 0) await wait(STARTUP_POLL_MS);
    if (!source.hasControl()) throw new Error('Browser control changed during startup');
    const remainingMs = Math.floor(deadline - performance.now());
    if (remainingMs < 1) break;
    const raw = (await source.readTargets(remainingMs)).filter(({ type }) => !NON_WINDOW_TARGET_TYPES.has(type));
    if (performance.now() >= deadline) break;
    const windows = source.windows();
    const targets = source.targets();
    if (performance.now() >= deadline) break;
    if (!source.hasControl()) throw new Error('Browser control changed during startup');
    const [picker] = raw;
    if (raw.length > 1 || (picker && !isRawPicker(picker)) || (windows && windows.length > 1) ||
        targets.length > 1 || targets.some(({ kind }) => kind !== 'picker')) {
      throw new Error('Unexpected browser startup inventory');
    }
    if (observedPickerId && observedPickerId !== picker?.targetId) throw new Error('Startup picker changed');
    if (picker) {
      observedPickerId = picker.targetId;
      if (windows?.length === 1 && matchesLinuxTargets(targets, raw)) {
        return { targetId: picker.targetId, xWindow: windows[0] };
      }
    }
    sawWindow ||= !!picker || targets.length > 0 || windows?.length === 1;
    const isEmpty = !sawWindow && windows?.length === 0;
    emptySamples = isEmpty ? emptySamples + 1 : 0;
    if (emptySamples === STARTUP_EMPTY_SAMPLES) return undefined;
  }
  throw new Error('Browser startup inventory did not settle');
}

export async function closeVerifiedStartupPicker(
  picker: StartupPicker,
  proof: ProcessCloseProof,
  readTargets: () => Promise<readonly CloseTarget[]>,
  sendWindowDelete: (xWindow: string) => void,
  workTargetId: string,
): Promise<void> {
  const pickerTarget = proof.targets.find((target) => target.id === picker.targetId && target.kind === 'picker' &&
    target.url === 'chrome://profile-picker/');
  const pages = proof.targets.filter(({ kind }) => kind === 'page');
  if (!pickerTarget || !/^0x[1-9a-f][0-9a-f]{0,7}$/u.test(picker.xWindow) || pages.length !== 1 ||
      !isMusePage(pages[0].url)) {
    throw new Error('Startup picker close cannot be proven safe');
  }
  if (!matchesLinuxTargets(proof.targets, await readTargets(), workTargetId)) {
    throw new Error('Startup picker close cannot be proven safe');
  }
  await proof.refreshDraft?.();
  if (!proof.authorize()) {
    throw new Error('Startup picker close cannot be proven safe');
  }
  sendWindowDelete(picker.xWindow);
}

// Recheck the PID on the same X11 connection as the send. The server grab keeps another client
// from replacing the XID between that property read and the targeted WM_DELETE_WINDOW message.
const SEND_X11_WINDOW_DELETE = `
import ctypes as c
import sys

class ClientMessage(c.Structure):
    _fields_ = [('type', c.c_int), ('serial', c.c_ulong), ('sent', c.c_int),
                ('display', c.c_void_p), ('window', c.c_ulong), ('message_type', c.c_ulong),
                ('format', c.c_int), ('data', c.c_long * 5)]

class Event(c.Union):
    _fields_ = [('client', ClientMessage), ('padding', c.c_long * 24)]

x11 = c.CDLL('libX11.so.6')
x11.XOpenDisplay.restype = c.c_void_p
display = c.c_void_p(x11.XOpenDisplay(None))
if not display.value:
    sys.exit(1)
window = c.c_ulong(int(sys.argv[1], 16))
expected_pid = int(sys.argv[2])
x11.XInternAtom.restype = c.c_ulong
x11.XGrabServer(display)
try:
    def atom(name):
        value = x11.XInternAtom(display, name, 1)
        if not value:
            sys.exit(1)
        return c.c_ulong(value)

    actual_type, item_count, remaining = c.c_ulong(), c.c_ulong(), c.c_ulong()
    actual_format = c.c_int()
    data = c.c_void_p()
    cardinal = c.c_ulong(6)
    status = x11.XGetWindowProperty(display, window, atom(b'_NET_WM_PID'), c.c_long(0),
        c.c_long(1), 0, cardinal, c.byref(actual_type), c.byref(actual_format),
        c.byref(item_count), c.byref(remaining), c.byref(data))
    try:
        if (status != 0 or actual_type.value != cardinal.value or actual_format.value != 32
                or item_count.value != 1 or remaining.value != 0 or not data.value
                or c.cast(data, c.POINTER(c.c_ulong))[0] != expected_pid):
            sys.exit(1)
    finally:
        if data.value:
            x11.XFree(data)

    event = Event()
    event.client = ClientMessage(33, 0, 0, display, window.value, atom(b'WM_PROTOCOLS').value, 32)
    event.client.data[0] = atom(b'WM_DELETE_WINDOW').value
    if not x11.XSendEvent(display, window, 0, c.c_long(0), c.byref(event)):
        sys.exit(1)
finally:
    x11.XUngrabServer(display)
    x11.XSync(display, 0)
    x11.XCloseDisplay(display)
`;

export async function closeVerifiedBrowser(
  allowed: boolean,
  proof: ProcessCloseProof,
  readTargets: () => Promise<readonly CloseTarget[]>,
  sendClose: () => Promise<void>,
): Promise<void> {
  if (!allowed) throw new Error('Process-wide close is not enabled');
  const [page] = proof.targets;
  if (proof.targets.length !== 1 || page?.kind !== 'page' || !isMusePage(page.url)) {
    throw new Error('Browser close cannot be proven safe');
  }
  const actual = (await readTargets()).filter(({ type }) => type !== 'browser');
  // The workspace matcher can ignore non-window targets, which do not qualify for process close.
  const hasOnlyFinalTargetTypes = actual.every(({ type }) => type === 'page' || type === 'tab' || type === 'browser_ui');
  if (!hasOnlyFinalTargetTypes || !matchesLinuxTargets(proof.targets, actual, page.id)) {
    throw new Error('Browser close cannot be proven safe');
  }
  // Refresh remote draft evidence after the asynchronous inventory, not before it.
  await proof.refreshDraft?.();
  if (!proof.authorize()) {
    throw new Error('Browser close cannot be proven safe');
  }
  await sendClose();
}

async function controlledBrowser(
  connection: LinuxBrowserConnection, cdp: CDPSession, desktop: ResolvedDesktop, options: {
    child?: Awaited<ReturnType<typeof launchLinuxBrowserProcess>>;
    allowProcessClose?: boolean;
    saveProvenance?: boolean;
    workspace?: WorkspaceIdentity;
    profileNames?: ReadonlyMap<string, string>;
    reportStage?: (stage: WorkspaceStage) => void;
  },
): Promise<{ browser: CloseCapableBrowser<Page>; restoredPage?: ProfilePage<Page> }> {
  const { browser, pid, ownership } = connection;
  const { child, workspace, reportStage, profileNames } = options;

  function hasControl(): boolean {
    return ownership() === 'owned' && browser.connected && !cdp.detached;
  }

  async function readRawTargets(timeoutMs?: number): Promise<readonly CloseTarget[]> {
    if (!hasControl()) throw new Error('Browser control changed');
    // Include targets Puppeteer hides, so an extra tab cannot be mistaken for the startup picker.
    const options = timeoutMs === undefined ? undefined : { timeout: timeoutMs };
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{}] }, options);
    return targetInfos;
  }

  const windows = () => ownership() === 'owned' ? linuxWindowsForPid(pid, desktop.DISPLAY, desktop.XAUTHORITY) : undefined;
  let openedTargetId: string | undefined;

  async function windowId(targetId: string, timeout?: number): Promise<number | undefined> {
    try {
      const result = await cdp.send('Browser.getWindowForTarget', { targetId }, timeout === undefined ? undefined : { timeout });
      return Number.isSafeInteger(result.windowId) ? result.windowId : undefined;
    } catch {
      return undefined;
    }
  }

  async function verifyTargets(targets: readonly WindowTarget[]): Promise<boolean> {
    try {
      const raw = await readRawTargets();
      return hasControl() && matchesLinuxTargets(targets, raw, openedTargetId);
    } catch {
      return false;
    }
  }

  reportStage?.(workspace ? 'startup-reconnect-sdk-auth' : 'startup-sdk-client');
  const sdk = createOneBrowserSdkAdapter({ browser, cdp }, profileNames);
  let launchPicker: StartupPicker | undefined;
  let restoredPage: ProfilePage<Page> | undefined;
  if (workspace) {
    if (!hasControl() || await sdk.authenticate() !== 'authenticated') throw new Error('Restart SDK auth is unverified');
    reportStage?.('startup-reconnect-profile');
    if (!hasControl() || !await sdk.hasExactProfile(workspace.profileId)) throw new Error('Restart SDK profile is unverified');
    reportStage?.('startup-reconnect-target');
    openedTargetId = workspace.targetId;
    const observed = targetsWithWindows(browser);
    const pages = observed.filter(({ kind }) => kind !== 'unknown');
    const [pageTarget] = pages;
    const ownedWindows = windows();
    if (pages.length !== 1 || pageTarget.kind !== 'page' || pageTarget.id !== openedTargetId ||
        !isExactMuseMainUrl(pageTarget.url) || ownedWindows?.length !== 1 || ownedWindows[0] !== workspace.xWindow ||
        await windowId(openedTargetId) !== workspace.windowId || !await verifyTargets(observed)) {
      throw new Error('Restart target and window identity are unverified');
    }
    const target = browser.targets().find(target => target.type() === 'page' && targetId(target) === openedTargetId);
    const page = hasControl() && target && await target.page();
    if (!page || !hasControl()) throw new Error('Restart target page is unavailable');
    restoredPage = { profileId: workspace.profileId, targetId: workspace.targetId, page };
  } else {
    // Capture the picker before exposing this generation. The first observation must prove it again.
    launchPicker = await observeLinuxStartup({
      authenticate: sdk.authenticate, hasControl, targets: () => targetsWithWindows(browser), windows,
      readTargets: readRawTargets, reportStage,
    });
    reportStage?.('startup-inventory-verified');
  }
  browser.on('targetdestroyed', (target) => {
    if (openedTargetId === targetId(target)) openedTargetId = undefined;
  });
  const managed: CloseCapableBrowser<Page> = {
    launchPicker,
    rememberWorkspace: child && options.saveProvenance ? (identity) => {
      if (!hasControl() || identity.targetId !== openedTargetId) throw new Error('Cannot persist unverified workspace');
      try {
        saveBrowserProvenance(child.provenance(identity));
      } catch {
        throw new Error('Managed browser provenance could not be saved');
      }
    } : undefined,
    sdk: {
      ...sdk,
      async openProfilePage(profileId) {
        if (!child || !hasControl()) throw new Error('Browser child control changed');
        const page = await sdk.openProfilePage(profileId);
        openedTargetId = page.targetId;
        return page;
      },
    },
    ownership,
    isConnected: () => browser.connected && !cdp.detached,
    isLivePage: ({ page, targetId: id }) => !page.isClosed() &&
      page.browser() === browser && targetId(page.target()) === id,
    pageUrl: (page) => page.url(),
    targets: () => targetsWithWindows(browser),
    windows,
    // The opaque CDP WindowID distinguishes browser windows; it is not an X11 XID.
    windowId,
    verifyTargets,
    onTargetChange(listener) {
      browser.on('targetcreated', listener);
      browser.on('targetdestroyed', listener);
      browser.on('targetchanged', listener);
      browser.on('disconnected', listener);
    },
    async retryMuseProxyError({ profileId, page, targetId: id }, proof) {
      const authorize = () => hasControl() && id === openedTargetId && !page.isClosed() &&
        page.browser() === browser && targetId(page.target()) === id && page.url() === CHROMIUM_ERROR_URL &&
        proof.authorize();
      if (profileNames?.get(profileId) !== PROVISIONED_PROFILE_LABEL || !authorize() ||
          !proof.targets.some(target => target.id === id && target.kind === 'page' && target.url === proof.url)) return false;
      // Reuse the pinned Puppeteer's existing main-frame session; do not attach a second one.
      const frame = page.mainFrame();
      if (!('client' in frame) || !(frame.client instanceof CDPSession) || frame.client.detached) return false;
      const session = frame.client;
      return clickVerifiedProxyRetry(session, proof.url, {
        authorize: () => !session.detached && page.mainFrame() === frame && frame.client === session && authorize(),
        markAttempted: proof.markAttempted,
        async recheckInventory() {
          if (!authorize()) return false;
          const [liveWindowId, targetInfos] = await Promise.all([windowId(id, 1_500), readRawTargets(1_500)]);
          const raw = targetInfos.filter(({ type }) => type !== 'browser');
          return liveWindowId === proof.workWindowId &&
            raw.every(({ type }) => type === 'page' || type === 'tab' || type === 'browser_ui' || type === 'other') &&
            matchesLinuxTargets(proof.targets, raw, id);
        },
      });
    },
    async closePicker(targetId, proof) {
      if (targetId !== launchPicker?.targetId) throw new Error('Startup picker identity is unproven');
      const work = proof.targets.find(({ kind }) => kind === 'page');
      if (!hasControl() || !work || work.id !== openedTargetId || await windowId(work.id) !== proof.workWindowId) {
        throw new Error('Work window changed before picker close');
      }
      const authorize = () => proof.authorize() && hasControl() && work.id === openedTargetId;
      await closeVerifiedStartupPicker(launchPicker, { ...proof, authorize }, readRawTargets, (xWindow) => {
        proof.markCloseAttempted();
        try {
          execFileSync('/usr/bin/python3', ['-I', '-S', '-c', SEND_X11_WINDOW_DELETE, xWindow, String(pid)], {
            env: { DISPLAY: desktop.DISPLAY, XAUTHORITY: desktop.XAUTHORITY }, stdio: 'ignore', timeout: 1_500,
          });
        } catch {
          throw new Error('Startup picker close is unconfirmed');
        }
      }, work.id);
    },
    async navigate(page, from) {
      if (ownership() !== 'owned' || !browser.connected || cdp.detached || page.isClosed() || page.url() !== from) {
        throw new Error('Initial profile page changed before navigation');
      }
      try {
        await page.goto(MUSE_HOME, { waitUntil: 'domcontentloaded', timeout: 10_000 });
      } catch {
        throw new Error('Muse navigation is unconfirmed');
      }
    },
    async focusPage(page) {
      if (!hasControl() || page.isClosed() || !isMusePage(page.url())) throw new Error('Muse workspace changed');
      await page.bringToFront();
    },
    waitForNormalClose: child ? async () => {
      const disconnected = Promise.withResolvers<void>();
      const onDisconnect = () => disconnected.resolve();
      const connection = cdp.connection();
      const onSessionDetached = (session: CDPSession) => {
        if (session === cdp) onDisconnect();
      };
      browser.once('disconnected', onDisconnect);
      connection?.on('sessiondetached', onSessionDetached);
      try {
        if (hasControl()) await Promise.race([child.exited, disconnected.promise]);
        if (!await Promise.race([child.exited, delay(5000, false, { ref: false })]) || child.exitCode() !== 0) {
          throw new Error('Normal browser exit is unconfirmed');
        }
      } finally {
        browser.off('disconnected', onDisconnect);
        connection?.off('sessiondetached', onSessionDetached);
      }
    } : undefined,
    disconnect: connection.disconnect,
    async closeNormally() {
      throw new Error('Process-wide close requires fresh inventory proof');
    },
    guardedClose: child && options.allowProcessClose ? async (proof) => {
      const canAuthorize = () => proof.authorize() && hasControl();
      await closeVerifiedBrowser(true, { ...proof, authorize: canAuthorize }, readRawTargets, async () => {
        // A direct graceful command avoids Puppeteer's browser.close() force-kill fallback.
        try {
          await cdp.send('Browser.close');
        } catch {
          // Chromium can disconnect before replying. The actual child exit is the confirmation.
        }
      });
      if (!await Promise.race([child.exited, delay(5000, false, { ref: false })])) {
        throw new Error('Graceful browser close is unconfirmed');
      }
    } : undefined,
  };
  return { browser: managed, restoredPage };
}

export function createLinuxBrowserControl(options: Pick<LocalBrowserOptions<Page>, 'profileIds' | 'reportStage'> & {
  desktop?: TrustedXfceEnvironment;
  prepareMuse?: LocalBrowserOptions<Page>['prepareMuse'];
  profileNames?: ReadonlyMap<string, string>;
  allowProcessClose?: boolean;
  allowRestart?: boolean;
}): LocalBrowserControl<Page> {
  const desktop = options.desktop && { ...options.desktop };
  const profileNames = options.profileNames && new Map(options.profileNames);
  const allowProcessClose = options.allowProcessClose === true;
  const allowRestart = options.allowRestart === true && !allowProcessClose && options.profileIds.length === 1 &&
    profileNames?.get(options.profileIds[0]) === PROVISIONED_PROFILE_LABEL;
  return new LocalBrowserControl({
    profileIds: options.profileIds,
    reportStage: options.reportStage,
    prepareMuse: options.prepareMuse ?? prepareMuseWorkspace,
    platform: {
      directoryStatus: linuxDirectoryStatus,
      reconnect: allowRestart ? async () => {
        options.reportStage?.('startup-reconnect-provenance');
        const provenance = readBrowserProvenance();
        if (linuxLaunchClaimed || process.platform !== 'linux' || !provenance || provenance.profileId !== options.profileIds[0]) {
          throw new Error('No matching managed browser launch provenance');
        }
        linuxLaunchClaimed = true;
        let connection: LinuxBrowserConnection | undefined;
        try {
          connection = await reconnectLinuxBrowserProcess(provenance, options.reportStage);
          options.reportStage?.('startup-reconnect-desktop');
          const resolved = desktop ?? discoverDesktop();
          const xfce = { ...resolved, XAUTHORITY: resolveXauthority(resolved.HOME, resolved.XAUTHORITY) };
          if (xfce.DISPLAY !== LOCAL_BROWSER_LOCATION.display) throw new Error('Restart desktop is unverified');
          options.reportStage?.('startup-reconnect-cdp');
          const cdp = await connection.browser.target().createCDPSession();
          const { browser, restoredPage } = await controlledBrowser(connection, cdp, xfce,
            { workspace: provenance, profileNames, reportStage: options.reportStage });
          if (!restoredPage) throw new Error('Restart target page is unavailable');
          return { browser, page: restoredPage, workspace: provenance };
        } catch {
          await connection?.disconnect();
          throw new Error('Managed browser reconnect failed');
        }
      } : undefined,
      async launch() {
        // A pending/uncertain launch keeps the in-process claim. Chromium is the cross-process arbiter.
        if (linuxLaunchClaimed || process.platform !== 'linux' ||
            process.env.PUPPETEER_DANGEROUS_NO_SANDBOX === 'true') {
          throw new Error('Local Linux launch ownership is not available');
        }
        if (!statSync('/usr/bin/onebrowser-browser-stable').isFile()) throw new Error('Fixed 1Browser executable unavailable');
        const launchOptions = linuxBrowserLaunchOptions(desktop ?? discoverDesktop());
        if (linuxDirectoryStatus() !== 'free') throw new Error('Local Linux launch ownership is not available');
        linuxLaunchClaimed = true;
        let child: Awaited<ReturnType<typeof launchLinuxBrowserProcess>> | undefined;
        try {
          child = await launchLinuxBrowserProcess(launchOptions, () => { linuxLaunchClaimed = false; }, options.reportStage, allowRestart);
          options.reportStage?.('startup-cdp-session');
          const cdp = await child.browser.target().createCDPSession();
          const { browser } = await controlledBrowser(child, cdp, launchOptions.env,
            { child, allowProcessClose, saveProvenance: allowRestart, profileNames, reportStage: options.reportStage });
          return browser;
        } catch (error) {
          await child?.disconnect();
          throw error;
        }
      },
    },
  });
}
