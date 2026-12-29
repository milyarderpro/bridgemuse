import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { connect, defaultArgs } from 'puppeteer-core';
import type { Browser, LaunchOptions } from 'puppeteer-core';
import { linuxChildStartTime, linuxDirectoryStatus, ownsSingletonLock } from './linux-browser-evidence.ts';

export async function launchLinuxBrowserProcess(options: LaunchOptions & { executablePath: string }, onExit: () => void) {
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
  const startTime = pid && linuxChildStartTime(pid);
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
    if (!pid || !startTime) throw new Error('Launched browser child identity is unproven');
    const endpoint = await readLoopbackEndpoint(child.stderr);
    if (!endpoint || ownership() !== 'owned') throw new Error('Launched browser did not prove its SingletonLock');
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

async function readLoopbackEndpoint(stderr: NodeJS.ReadableStream): Promise<string | undefined> {
  const lines = createInterface({ input: stderr });
  const deadline = setTimeout(() => lines.close(), 15_000);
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
