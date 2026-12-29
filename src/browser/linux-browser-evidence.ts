import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { hostname } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { LOCAL_BROWSER_LOCATION } from './local-browser-platform.ts';

const DATA_DIR = LOCAL_BROWSER_LOCATION.xdgDataDir;
const SINGLETON_LOCK = `${DATA_DIR}/SingletonLock`;
// Linux comm truncates executable names to 15 bytes; list known values explicitly.
const CHROMIUM_PROCESS_NAMES = new Set([
  'chrome', 'chromium', 'chromium-browse', 'google-chrome', 'google-chrome-s',
  'onebrowser', 'onebrowser-brow', '1browser',
]);

/** Validate metadata only. An invalid explicit authority must never select a different file. */
export function resolveXauthority(home: string, explicit?: string): string {
  try {
    const uid = process.getuid?.();
    if (uid === undefined || !isAbsolute(home) || realpathSync(home) !== resolve(home)) {
      throw new Error('Invalid desktop home');
    }
    const directory = lstatSync(home);
    if (!directory.isDirectory() || directory.uid !== uid) throw new Error('Untrusted desktop home');

    const path = explicit === undefined ? join(home, '.Xauthority') : explicit;
    if (!isAbsolute(path)) throw new Error('Invalid authority path');
    const file = lstatSync(path);
    if (file.isFile() && file.uid === uid && realpathSync(path) === resolve(path)) return path;
  } catch {
    // Filesystem errors include paths; expose only the failed trust decision.
  }
  throw new Error('Xauthority file is not trusted');
}

function isAbsent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ESRCH');
}

export function usesLocalBrowserDataDir(cmdline: string): boolean {
  const [, ...args] = cmdline.split('\0');
  return args.some((arg, index) => arg === `--user-data-dir=${DATA_DIR}` ||
    (arg === '--user-data-dir' && args[index + 1] === DATA_DIR));
}

function hasConflictingBrowser(): boolean {
  for (const entry of readdirSync('/proc', { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d+$/u.test(entry.name)) continue;
    try {
      // Process names can be truncated or changed. Inspect argv only for the exact directory
      // argument, and never retain or emit the command line.
      if (usesLocalBrowserDataDir(readFileSync(`/proc/${entry.name}/cmdline`, 'utf8'))) return true;
      const name = readFileSync(`/proc/${entry.name}/comm`, 'utf8').trim();
      if (CHROMIUM_PROCESS_NAMES.has(name)) return true;
    } catch (error) {
      if (!isAbsent(error)) throw error;
    }
  }
  return false;
}

export function inspectLinuxDirectory(evidence: {
  directoryIsTrusted(): boolean;
  inspectLock(): unknown;
  hasConflictingProcess(): boolean;
}): 'free' | 'locked' | 'foreign' | 'unknown' {
  function lockExists(): boolean {
    try {
      evidence.inspectLock();
      return true;
    } catch (error) {
      if (!isAbsent(error)) throw error;
      return false;
    }
  }
  try {
    if (!evidence.directoryIsTrusted()) return 'unknown';
    if (lockExists()) return 'locked';
    if (evidence.hasConflictingProcess()) return 'foreign';
    return lockExists() ? 'locked' : 'free';
  } catch {
    return 'unknown';
  }
}

export function linuxDirectoryStatus() {
  return inspectLinuxDirectory({
    directoryIsTrusted: () => {
      const directory = lstatSync(DATA_DIR);
      return directory.isDirectory() && directory.uid === process.getuid?.() && realpathSync(DATA_DIR) === DATA_DIR;
    },
    // lstat sees a dangling Chromium lock symlink as a lock, not as a free directory.
    inspectLock: () => lstatSync(SINGLETON_LOCK),
    hasConflictingProcess: hasConflictingBrowser,
  });
}

export function matchesOwnedLock(link: string, host: string, pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 0 && link === `${host}-${pid}`;
}

export function linuxChildStartTime(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The parenthesized process name can contain spaces and parentheses. The remaining fields start at 3.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const [state] = fields;
    const startTime = fields[19]; // Linux proc stat field 22, measured in clock ticks.
    if (state === 'Z' || state === 'X' || !startTime || !/^\d+$/u.test(startTime)) return undefined;
    return startTime;
  } catch {
    return undefined;
  }
}

export function ownsSingletonLock(pid: number): boolean {
  try {
    const uid = process.getuid?.();
    return realpathSync(DATA_DIR) === DATA_DIR && lstatSync(DATA_DIR).uid === uid &&
      lstatSync(SINGLETON_LOCK).uid === uid && matchesOwnedLock(readlinkSync(SINGLETON_LOCK), hostname(), pid);
  } catch {
    return false;
  }
}

export function parseX11ClientIds(output: string): string[] | undefined {
  const list = /^_NET_CLIENT_LIST\(WINDOW\): window id #(.*)$/u.exec(output.trim());
  if (!list) return undefined;
  const value = list[1].trim();
  if (!value) return [];
  const ids = value.split(/,\s*/u);
  if (ids.length > 64 || ids.some((id) => !/^0x[0-9a-f]+$/u.test(id)) || new Set(ids).size !== ids.length) {
    return undefined;
  }
  return ids;
}

export function parseX11WindowPid(output: string): number | undefined {
  const match = /^_NET_WM_PID\(CARDINAL\) = ([1-9][0-9]*)$/u.exec(output.trim());
  if (!match) return undefined;
  const pid = Number(match[1]);
  return Number.isSafeInteger(pid) ? pid : undefined;
}

/** Ask Xfce for IDs and the PID property only; neither window titles nor command lines are read. */
export function linuxWindowsForPid(pid: number, display: ':90', xauthority: string): string[] | undefined {
  const deadline = performance.now() + 750;
  function xprop(args: string[]): string {
    const timeout = Math.floor(deadline - performance.now());
    if (timeout < 1) throw new Error('X11 inventory deadline reached');
    return execFileSync('/usr/bin/xprop', args, {
      env: { DISPLAY: display, XAUTHORITY: xauthority, LC_ALL: 'C' },
      encoding: 'utf8', timeout, maxBuffer: 8_192, stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  try {
    const root = ['-root', '_NET_CLIENT_LIST'];
    const initial = xprop(root);
    const clients = parseX11ClientIds(initial);
    if (!clients) return undefined;
    const owned: string[] = [];
    for (const window of clients) {
      const windowPid = parseX11WindowPid(xprop(['-id', window, '_NET_WM_PID']));
      if (windowPid === undefined) return undefined;
      if (windowPid === pid) owned.push(window);
    }
    return xprop(root) === initial ? owned : undefined;
  } catch {
    return undefined;
  }
}
