// Historical M1 live check only. Requires an exclusive authorized session; never run during Phase A.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createLinuxBrowserControl } from '../../../src/browser/linux-browser-control.ts';
import { BrowserSession } from '../../../src/browser/browser-session.ts';
import { observeMuse } from '../../../src/muse/muse-identity.ts';

const xfdesktopPid = execFileSync('pgrep', ['-x', 'xfdesktop'], { encoding: 'utf8' }).trim();
assert.match(xfdesktopPid, /^[1-9][0-9]*$/);
const env = Object.fromEntries(readFileSync(`/proc/${xfdesktopPid}/environ`, 'utf8').split('\0').filter(Boolean).map(s => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]));
assert.equal(env.DISPLAY, ':90');
assert.equal(env.XDG_CONFIG_HOME, '/home/admin/.config/muse-bridge-vnc');
const desktop = Object.fromEntries(['DISPLAY', 'HOME', 'XAUTHORITY', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].filter(k => env[k]).map(k => [k, env[k]]));
const binding = JSON.parse(readFileSync('storage/private/trusted-m1.json', 'utf8'));
assert.match(binding.museAccountId, /^[1-9][0-9]*$/);
const fingerprint = createHash('sha256').update(binding.museAccountId).digest('hex');
assert.equal(fingerprint, readFileSync('storage/private/viewer-reference', 'utf8'));

const control = createLinuxBrowserControl({
  desktop,
  profileIds: [binding.profileId],
  allowProcessClose: true,
  async prepareMuse({ page }, stillCurrent) {
    if (!stillCurrent()) return undefined;
    try {
      await page.waitForSelector('textarea[data-hatch-composer-prehydration-input]', { visible: true, timeout: 20_000 });
    } catch { return undefined; }
    if (!stillCurrent()) return undefined;
    const observed = await observeMuse({ page });
    if (observed.status !== 'editor-ready' || observed.nativeAccountId !== binding.museAccountId || !stillCurrent()) return undefined;
    // This probe does no chat actions; draft safety is re-proven by observeMuse at each readiness call.
    return () => stillCurrent() && !page.isClosed();
  },
});
let started = false;
try {
  await control.start();
  started = true;
  console.log('app start: owned generation');
  const session = new BrowserSession({
    bindings: [binding], processControl: control,
    observeMuse,
    async alertOwner(alert) { console.log('owner alert:', alert.reason); },
  });
  const first = await session.ensureReady(binding.profileId);
  console.log('first readiness:', first.status === 'ready' ? 'ready' : first.reason);
  if (first.status !== 'ready') throw Error('BridgeMuse app did not reach ready');
  const second = await session.ensureReady(binding.profileId);
  console.log('reuse readiness:', second.status === 'ready' ? 'ready' : second.reason);
  if (second.status !== 'ready') throw Error('BridgeMuse app did not reuse ready page');
  assert.equal(first.page.targetId, second.page.targetId);
  console.log('occupancy:', JSON.stringify(session.getOccupancy()));
} catch (error) {
  console.error('app smoke blocked:', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
  process.exitCode = 1;
} finally {
  if (started) {
    try { await control.close(); console.log('app owned generation closed gracefully'); }
    catch { console.log('app close declined; preserving browser state'); process.exitCode = 1; }
  }
}
