import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { connect, defaultArgs } from 'puppeteer-core';
import type { Browser, LaunchOptions } from 'puppeteer-core';
import { linuxChildStartTime, linuxDirectoryStatus, ownsSingletonLock } from './linux-browser-evidence.ts';
import type { WorkspaceStage } from './local-browser-platform.ts';

// Cold Xfce starts may take over 30 s to advertise DevTools. Do not open a second process.
export const LINUX_STARTUP_TIMEOUT_MS = 60_000;

export async function launchLinuxBrowserProcess(options: LaunchOptions & { executablePath: string }, onExit: () => void,
  reportStage?: (stage: WorkspaceStage) => void) {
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
    startTime = pid === undefined ? undefined : linuxChildStartTime(pid);
    if (!pid || !startTime) throw new Error('Launched browser child identity is unproven');
    reportStage?.('startup-stderr-endpoint');
    const endpoint = await readLoopbackEndpoint(child.stderr, options.timeout);
    if (!endpoint) throw new Error('Launched browser did not prove its stderr endpoint');
    reportStage?.('startup-singleton-lock');
    if (ownership() !== 'owned') throw new Error('Launched browser did not prove its SingletonLock');
    reportStage?.('startup-puppeteer-connect');
    const connection = connect({ browserWSEndpoint: endpoint, defaultViewport: null, protocolTimeout: options.protocolTimeout });
    browser = await Promise.race([connection, delay(10_000, undefined, { ref: false })]);
    if (!browser) {
      void connection.then((late) => late.disconnect()).catch(() => undefined);
      throw new Error('Browser control handshake timed out');
    }
    return { browser, pid, ownership, exited, exitCode: () => child.exitCode, disconnect };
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
