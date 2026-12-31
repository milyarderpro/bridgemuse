import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { connect, defaultArgs } from 'puppeteer-core';
import type { Browser, LaunchOptions } from 'puppeteer-core';
import { linuxChildStartTime, linuxDirectoryStatus, ownsSingletonLock } from './linux-browser-evidence.ts';
import { readEndpointListener, readLaunchIdentity, type BrowserProvenance } from './linux-browser-provenance.ts';
import type { WorkspaceIdentity, WorkspaceStage } from './local-browser-platform.ts';

// Cold Xfce starts may take over 30 s to advertise DevTools. Do not open a second process.
export const LINUX_STARTUP_TIMEOUT_MS = 60_000;

export interface LinuxBrowserConnection {
  browser: Browser;
  pid: number;
  ownership(): 'owned' | 'dead' | 'unknown';
  disconnect(): Promise<void>;
}

async function connectBrowser(endpoint: string, protocolTimeout?: number): Promise<Browser> {
  const connection = connect({ browserWSEndpoint: endpoint, defaultViewport: null, protocolTimeout });
  const browser = await Promise.race([connection, delay(10_000, undefined, { ref: false })]);
  if (!browser) {
    void connection.then((late) => late.disconnect()).catch(() => undefined);
    throw new Error('Browser control handshake timed out');
  }
  return browser;
}

export function verifyLinuxReconnect(provenance: BrowserProvenance, reportStage?: (stage: WorkspaceStage) => void,
  evidence = { readLaunchIdentity, readEndpointListener }): void {
  const { pid, startTime, bootId, executable, endpoint, listener } = provenance;
  reportStage?.('startup-reconnect-process');
  const identity = evidence.readLaunchIdentity(pid, startTime);
  if (identity?.pid !== pid || identity.startTime !== startTime || identity.bootId !== bootId || identity.executable !== executable) {
    throw new Error('Restart browser identity is unproven');
  }
  reportStage?.('startup-reconnect-endpoint');
  if (evidence.readEndpointListener(pid, endpoint) !== listener) throw new Error('Restart browser endpoint ownership is unproven');
}

export async function reconnectLinuxBrowserProcess(provenance: BrowserProvenance,
  reportStage?: (stage: WorkspaceStage) => void): Promise<LinuxBrowserConnection> {
  verifyLinuxReconnect(provenance, reportStage);
  reportStage?.('startup-reconnect-connect');
  const browser = await connectBrowser(provenance.endpoint, 30_000);
  const { pid, startTime } = provenance;
  try {
    verifyLinuxReconnect(provenance, reportStage);
    return { browser, pid,
      ownership: () => linuxChildStartTime(pid) === startTime && ownsSingletonLock(pid) ? 'owned' : 'unknown',
      disconnect: () => browser.disconnect(),
    };
  } catch (error) {
    await browser.disconnect();
    throw error;
  }
}

export async function launchLinuxBrowserProcess(options: LaunchOptions & { executablePath: string }, onExit: () => void,
  reportStage?: (stage: WorkspaceStage) => void, captureProvenance = false) {
  const ignored = options.ignoreDefaultArgs;
  if (!Array.isArray(ignored)) throw new Error('Expected the fixed Linux launch arguments');
  const args = (await defaultArgs(options)).filter((arg) => !ignored.includes(arg));
  if (linuxDirectoryStatus() !== 'free') throw new Error('Local browser data directory is not proven free');

  // Puppeteer launch owns a force-kill exit hook. The desktop browser must survive lost control.
  const child = spawn(options.executablePath, args, {
    env: options.env, detached: true, stdio: ['ignore', 'ignore', 'pipe'],
  });
  const exited = once(child, 'exit').then(() => { onExit(); return true; }, () => false);
  const pid = child.pid;
  let startTime: string | undefined;
  let browser: Browser | undefined;

  function ownership() {
    if (child.exitCode !== null || child.signalCode !== null) return 'dead';
    return pid && startTime && linuxChildStartTime(pid) === startTime && ownsSingletonLock(pid) ? 'owned' : 'unknown';
  }

  async function disconnect() {
    child.unref();
    if ('unref' in child.stderr && typeof child.stderr.unref === 'function') child.stderr.unref();
    await browser?.disconnect();
  }

  try {
    reportStage?.('startup-child-identity');
    const initialStartTime = pid === undefined ? undefined : linuxChildStartTime(pid);
    if (!pid || !initialStartTime) throw new Error('Launched browser child identity is unproven');
    startTime = initialStartTime;
    reportStage?.('startup-stderr-endpoint');
    const endpoint = await readLoopbackEndpoint(child.stderr, options.timeout);
    if (!endpoint) throw new Error('Launched browser did not prove its stderr endpoint');
    reportStage?.('startup-singleton-lock');
    if (ownership() !== 'owned') throw new Error('Launched browser did not prove its SingletonLock');
    let launchProof: Omit<BrowserProvenance, keyof WorkspaceIdentity> | undefined;
    if (captureProvenance) {
      reportStage?.('startup-provenance-capture');
      const identity = readLaunchIdentity(pid, initialStartTime);
      const listener = readEndpointListener(pid, endpoint);
      if (!identity || !listener || ownership() !== 'owned') throw new Error('Launched browser provenance is unproven');
      launchProof = { ...identity, listener, endpoint };
    }
    reportStage?.('startup-puppeteer-connect');
    browser = await connectBrowser(endpoint, options.protocolTimeout);
    if (launchProof && (ownership() !== 'owned' || readEndpointListener(pid, endpoint) !== launchProof.listener)) {
      throw new Error('Launched browser endpoint changed during connection');
    }
    const provenance = (workspace: WorkspaceIdentity): BrowserProvenance => {
      if (!launchProof) throw new Error('Launch provenance was not captured');
      const identity = readLaunchIdentity(pid, initialStartTime);
      if (identity?.executable !== launchProof.executable || readEndpointListener(pid, endpoint) !== launchProof.listener ||
          ownership() !== 'owned') throw new Error('Launched browser provenance changed');
      return { ...workspace, ...launchProof };
    };
    return { browser, pid, ownership, exited, exitCode: () => child.exitCode, disconnect, provenance };
  } catch (error) {
    await disconnect();
    throw error;
  }
}

export async function readLoopbackEndpoint(stderr: NodeJS.ReadableStream, timeoutMs = LINUX_STARTUP_TIMEOUT_MS): Promise<string | undefined> {
  const lines = createInterface({ input: stderr });
  const deadline = setTimeout(() => lines.close(), timeoutMs);
  try {
    for await (const line of lines) {
      const endpoint = /^DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\da-f-]+)$/u.exec(line)?.[1];
      if (endpoint) return endpoint;
    }
  } finally {
    clearTimeout(deadline);
    lines.close();
    stderr.resume();
  }
}
