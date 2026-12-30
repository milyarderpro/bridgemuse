import { BrowserSession } from '../browser/browser-session.ts';
import { createLinuxBrowserControl } from '../browser/linux-browser-control.ts';
import type { BlockedProfile } from '../browser/session-control.ts';
import { PROVISIONED_PROFILE_LABEL, readBrowserProfileBinding } from '../config/browser-profile-bindings.ts';
import { observeMuse } from '../muse/muse-session.ts';

interface InteractiveWorkspace {
  start(): Promise<void>;
  ensureReady(profileId: string): Promise<{ status: 'ready' } | BlockedProfile>;
  waitForNormalClose(): Promise<void>;
  disconnect(): Promise<void>;
}

function createWorkspace(profileId: string, report: (line: string) => void): InteractiveWorkspace {
  const profileName = PROVISIONED_PROFILE_LABEL;
  const control = createLinuxBrowserControl({
    profileIds: [profileId], profileNames: new Map([[profileId, profileName]]),
    reportStage: (stage) => report(`Profile 01: stage ${stage}.`),
  });
  const session = new BrowserSession({
    // This local command has no account routing; the label is only an internal session binding.
    bindings: [{ profileId, museAccountId: profileName }],
    processControl: control,
    observeMuse,
    async alertOwner() {}, // The blocked reason is reported to the interactive owner below.
  });
  return {
    start: () => control.start(),
    ensureReady: (id) => session.ensureReady(id),
    waitForNormalClose: () => control.waitForNormalClose(),
    disconnect: () => control.disconnect(),
  };
}

export async function runOpenProfile(args: readonly string[], {
  readBinding = readBrowserProfileBinding, workspace = createWorkspace, report = console.log,
} = {}): Promise<number> {
  if (args.length !== 1 || args[0] !== PROVISIONED_PROFILE_LABEL) {
    report('Usage: npm run open-profile -- 01');
    return 1;
  }
  let profileId: string;
  try {
    profileId = readBinding();
  } catch {
    report('Profile 01: private binding missing or invalid.');
    return 1;
  }
  let control: InteractiveWorkspace | undefined;
  try {
    control = workspace(profileId, report);
    await control.start();
    const readiness = await control.ensureReady(profileId);
    if (readiness.status === 'blocked') {
      report(`Profile 01: ${readiness.reason}. Any open window is preserved; check the desktop before retrying.`);
      return 1;
    }
    report('Profile 01 ready on Xfce :90. Close the browser normally to end this command.');
    await control.waitForNormalClose();
    return 0;
  } catch {
    report('Profile 01: startup, control or normal close unconfirmed. Check the desktop before retrying.');
    return 1;
  } finally {
    await control?.disconnect();
  }
}

if (import.meta.main) {
  process.exitCode = await runOpenProfile(process.argv.slice(2)).catch(() => {
    console.error('Profile 01: controller cleanup failed.');
    return 1;
  });
  // A stalled Puppeteer handshake may keep a socket alive after its deadline.
  if (process.exitCode) setTimeout(() => process.exit(1), 2000).unref();
}
