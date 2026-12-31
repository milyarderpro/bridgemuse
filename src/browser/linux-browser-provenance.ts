import {
  closeSync, constants, fsyncSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync,
  readlinkSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { linuxChildStartTime, ownsSingletonLock, usesLocalBrowserDataDir } from './linux-browser-evidence.ts';
import { LOCAL_BROWSER_LOCATION, type WorkspaceIdentity } from './local-browser-platform.ts';

const RECORD_NAME = '.bridgemuse-browser-v1.json';
const MAX_RECORD_BYTES = 2048;
const APP_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export interface LaunchIdentity {
  pid: number;
  startTime: string;
  bootId: string;
  executable: string;
}

export interface BrowserProvenance extends LaunchIdentity, WorkspaceIdentity {
  endpoint: string;
  listener: string;
}

export function loopbackEndpointPort(endpoint: string): number | undefined {
  const match = /^ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/devtools\/browser\/[\da-f-]{1,64}$/u.exec(endpoint);
  const port = match && Number(match[1]);
  return port && port <= 65535 ? port : undefined;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

function decodeProvenance(value: unknown): BrowserProvenance | undefined {
  if (typeof value !== 'object' || !value || Array.isArray(value)) return undefined;
  if (!('version' in value) || value.version !== 1 || !('appRoot' in value) || value.appRoot !== APP_ROOT) return undefined;
  if (!('pid' in value) || !isPositiveInteger(value.pid) ||
      !('startTime' in value) || !matches(value.startTime, /^\d{1,24}$/u) ||
      !('bootId' in value) || !matches(value.bootId, /^[\da-f-]{36}$/u) ||
      !('executable' in value) || !matches(value.executable, /^\d+:\d+$/u) ||
      !('endpoint' in value) || typeof value.endpoint !== 'string' || !loopbackEndpointPort(value.endpoint) ||
      !('listener' in value) || !matches(value.listener, /^[1-9]\d*$/u) ||
      !('profileId' in value) || !matches(value.profileId, /^\S{1,256}$/u) ||
      !('targetId' in value) || !matches(value.targetId, /^[\da-f]{32}$/iu) ||
      !('windowId' in value) || !isPositiveInteger(value.windowId) ||
      !('xWindow' in value) || !matches(value.xWindow, /^0x[1-9a-f][0-9a-f]{0,7}$/u)) return undefined;
  return { pid: value.pid, startTime: value.startTime, bootId: value.bootId, executable: value.executable,
    endpoint: value.endpoint, listener: value.listener, profileId: value.profileId, targetId: value.targetId,
    windowId: value.windowId, xWindow: value.xWindow };
}

function checkRecordDirectory(directory: string): void {
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) || realpathSync(directory) !== directory) {
    throw new Error('Browser provenance directory is untrusted');
  }
}

export function readBrowserProvenance(directory: string = LOCAL_BROWSER_LOCATION.xdgDataDir): BrowserProvenance | undefined {
  try {
    checkRecordDirectory(directory);
    const fd = openSync(join(directory, RECORD_NAME), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 ||
          stat.nlink !== 1 || stat.size < 1 || stat.size > MAX_RECORD_BYTES) return undefined;
      return decodeProvenance(JSON.parse(readFileSync(fd, 'utf8')));
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

export function saveBrowserProvenance(provenance: BrowserProvenance, directory: string = LOCAL_BROWSER_LOCATION.xdgDataDir): void {
  const record = { ...provenance, version: 1, appRoot: APP_ROOT };
  const content = JSON.stringify(record);
  if (!decodeProvenance(record) || Buffer.byteLength(content) > MAX_RECORD_BYTES) throw new Error('Invalid browser provenance');
  checkRecordDirectory(directory);
  const temporary = join(directory, `${RECORD_NAME}.${randomUUID()}`);
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, content);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, join(directory, RECORD_NAME));
  } catch (error) {
    unlinkSync(temporary);
    throw error;
  }
}

// 1Browser rewrites /proc/PID/cmdline as one process title. Accept only the
// installed executable and our literal launch suffix; never split arbitrary argv values.
export function launchCommandLine(raw: string, executable: string): string {
  const binary = '/opt/1browser.com/1browser/1browser';
  const suffix = ` --remote-debugging-port=0 --user-data-dir=${LOCAL_BROWSER_LOCATION.xdgDataDir} --no-first-run --no-startup-window\0`;
  if (executable !== binary || !raw.startsWith(`${binary} --`) || !raw.endsWith(suffix) || raw.indexOf('\0') !== raw.length - 1) return raw;
  const head = raw.slice(binary.length, -suffix.length);
  if (!/^( --[a-z0-9-]+(=[^\s\0]*)?)*$/u.test(head) || / --(user-data-dir|remote-debugging-port|type|no-startup-window)(=| |$)/u.test(head)) return raw;
  return raw.replaceAll(' ', '\0');
}

export function readLaunchIdentity(pid: number, startTime: string): LaunchIdentity | undefined {
  try {
    const proc = `/proc/${pid}`;
    if (lstatSync(proc).uid !== process.getuid?.() || linuxChildStartTime(pid) !== startTime || !ownsSingletonLock(pid)) return;
    const cmdline = launchCommandLine(readFileSync(`${proc}/cmdline`, 'utf8'), readlinkSync(`${proc}/exe`));
    const args = cmdline.split('\0');
    if (!usesLocalBrowserDataDir(cmdline) || !args.includes('--remote-debugging-port=0') ||
        !args.includes('--no-startup-window') || args.some(arg => arg.startsWith('--type='))) return;
    const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    const { dev, ino } = statSync(`${proc}/exe`, { bigint: true });
    if (linuxChildStartTime(pid) !== startTime || !ownsSingletonLock(pid)) return;
    return { pid, startTime, bootId, executable: `${dev}:${ino}` };
  } catch {
    return undefined;
  }
}

export function loopbackListenerInode(tcpTable: string, port: number): string | undefined {
  const address = `0100007F:${port.toString(16).padStart(4, '0').toUpperCase()}`;
  const listeners = tcpTable.trim().split('\n').slice(1).map(line => line.trim().split(/\s+/u))
    .filter(fields => fields[1] === address && fields[3] === '0A');
  const inode = listeners[0]?.[9];
  return listeners.length === 1 && /^[1-9]\d*$/u.test(inode ?? '') ? inode : undefined;
}

export function readEndpointListener(pid: number, endpoint: string): string | undefined {
  const port = loopbackEndpointPort(endpoint);
  if (!port) return;
  try {
    const proc = `/proc/${pid}`;
    if (readlinkSync(`${proc}/ns/net`) !== readlinkSync('/proc/self/ns/net')) return;
    const readListener = () => loopbackListenerInode(readFileSync(`${proc}/net/tcp`, 'utf8'), port);
    const inode = readListener();
    if (!inode) return;
    const hasListener = readdirSync(`${proc}/fd`).some(fd => {
      try {
        return readlinkSync(`${proc}/fd/${fd}`) === `socket:[${inode}]`;
      } catch (error) {
        // Unrelated descriptors can close during sampling.
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
        throw error;
      }
    });
    if (hasListener && readListener() === inode) return inode;
  } catch {
    return undefined;
  }
}
