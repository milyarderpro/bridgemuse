import type {
  BlockedProfile,
  BlockReason,
  BrowserObservation,
  BrowserSessionOptions,
  ExpectedProfile,
  MuseReadiness,
  Occupancy,
  OwnerAlert,
  ProfilePage,
  ProfileSurface,
  ReadyResult,
} from './session-control.ts';

const BRIDGE_BROWSER_LOCATION = Object.freeze({
  display: ':90',
  xdgDataDir: '/home/admin/.config/muse-bridge-vnc/1browser',
});
const OWNER_ALERT_TIMEOUT_MS = 5_000;

type ConnectedBrowser<Page> = Extract<BrowserObservation<Page>, { status: 'owned-connected' }>;
type PendingPreparation<Page> = Extract<ProfileSurface<Page>, { status: 'preparation-pending' }>;
type ProfileCheck<Page> = ReadyResult<Page> | { status: 'notify-owner'; alert: OwnerAlert };
type IdentityWorkspace<Page> = Pick<ExpectedProfile<Page>, 'processId' | 'sdk'> & {
  status: 'present' | 'preparation-pending';
  page: ProfilePage<Page>;
};
interface ProfileIdentity<Page> {
  manualLogin: boolean;
  wasReady?: boolean;
  continuityLost?: boolean;
  // A null cutoff means the manual pause could not establish one; undefined is for automatic renewal.
  renewal?: { afterMs?: number | null; workspace?: IdentityWorkspace<Page>; verifiedStartMs?: number };
  minimumDocumentStartMs?: number;
}
const UNAVAILABLE_CONTROL_REASONS = {
  'owned-disconnected': 'control-disconnected',
  foreign: 'foreign-process',
  locked: 'directory-locked',
  unknown: 'ownership-unknown',
} satisfies Record<string, BlockReason>;

function positiveAccountId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  if (typeof value === 'string' && /^[1-9]/u.test(value) && !/[^0-9]/u.test(value)) {
    return value;
  }
  return undefined;
}

/** One controller per Bridge-owned browser. */
export class BrowserSession<Page> {
  private readonly options: BrowserSessionOptions<Page>;
  private readonly accountIds = new Map<string, string>();
  private readonly identities = new Map<string, ProfileIdentity<Page>>();
  private readonly pending = new Map<string, Promise<ReadyResult<Page>>>();
  private readonly uncertainOpens = new Map<string, Set<string>>();
  private readonly attemptedRelaunches = new Set<string>();
  private queue = Promise.resolve();
  private occupancy: Occupancy | undefined;

  constructor(options: BrowserSessionOptions<Page>) {
    this.options = options;
    for (const { profileId, museAccountId } of options.bindings) {
      const accountId = positiveAccountId(museAccountId);
      if (!accountId || this.accountIds.has(profileId)) {
        throw new Error('Browser session requires unique profile bindings with positive Muse account IDs');
      }
      this.accountIds.set(profileId, accountId);
      this.identities.set(profileId, { manualLogin: false });
    }
  }

  /** Await before using the profile manually. This drains the current readiness check. */
  pauseForManualLogin(profileId: string): Promise<void> {
    if (!this.accountIds.has(profileId)) throw new Error('Profile is not bound');
    const previousRenewal = this.identities.get(profileId)?.renewal;
    const renewal: NonNullable<ProfileIdentity<Page>['renewal']> = { afterMs: null };
    // Replace the epoch synchronously so queued and in-flight checks cannot publish their old proof.
    const identity = { manualLogin: true, renewal };
    this.identities.set(profileId, identity);
    this.pending.delete(profileId);
    const paused = this.queue.then(async () => {
      if (this.identities.get(profileId) !== identity) return;
      const browser = await this.observeBrowser(profileId);
      if (browser.status !== 'owned-connected') return;
      const { processId, sdk, surface } = browser;
      if (surface.status === 'preparation-pending') {
        const workspace = previousRenewal?.workspace;
        if (workspace?.status === 'preparation-pending' && workspace.processId === processId && workspace.sdk === sdk) {
          renewal.workspace = workspace;
          renewal.afterMs = previousRenewal?.afterMs ?? null;
        }
        return;
      }
      if (surface.status !== 'present') return;
      const expected = { processId, sdk, surface };
      if (!this.isCurrent(profileId, expected)) return;
      const { document } = await this.observeMuse(surface.page, 'document-only');
      if (!this.isCurrent(profileId, expected)) return;
      renewal.workspace = { processId, sdk, status: 'present', page: surface.page };
      renewal.afterMs = document?.observedAtMs ?? null;
    }).catch(() => { this.invalidateCurrentCounts(); });
    this.queue = paused;
    return paused;
  }

  /** The owner has finished manual login. Only readiness verification can release the hold. */
  async resumeAfterManualLogin(profileId: string): Promise<ReadyResult<Page>> {
    const identity = this.identities.get(profileId);
    await this.queue;
    if (this.identities.get(profileId) === identity && identity) identity.manualLogin = false;
    return this.ensureReady(profileId);
  }

  /** Invalidate work that crosses a manual login pause, even if the profile has since resumed. */
  captureManualLoginGuard(profileId: string): () => boolean {
    const identity = this.identities.get(profileId);
    const wasActive = identity?.manualLogin === false;
    return () => wasActive && this.identities.get(profileId) === identity;
  }

  /** Callers must recheck readiness before browser effects. A ready result is not a lease. */
  ensureReady(profileId: string): Promise<ReadyResult<Page>> {
    const accountId = this.accountIds.get(profileId);
    const identity = this.identities.get(profileId);
    if (!accountId || !identity) return Promise.resolve({ status: 'blocked', reason: 'profile-unbound' });
    if (identity.manualLogin) return Promise.resolve({ status: 'blocked', reason: 'manual-login-paused' });
    const existing = this.pending.get(profileId);
    if (existing) return existing;

    // Serialize across profiles too: ownership, startup picker and relaunch are process-wide.
    const check = this.queue
      .then(() => this.identities.get(profileId) === identity
        ? this.prepareProfile(profileId, accountId, identity)
        : { status: 'blocked', reason: 'manual-login-paused' } satisfies BlockedProfile)
      .catch((): BlockedProfile => {
        this.invalidateCurrentCounts();
        return { status: 'blocked', reason: 'control-unavailable' };
      });
    // Owner notification must not hold the process queue for other profiles.
    this.queue = check.then(() => undefined);
    const request = check
      .then((result): ReadyResult<Page> | Promise<BlockedProfile> => {
        if (this.identities.get(profileId) !== identity) return { status: 'blocked', reason: 'manual-login-paused' };
        if (result.status !== 'ready') {
          if (result.status === 'notify-owner' || result.reason !== 'editor-not-ready') identity.continuityLost = true;
        }
        if (result.status === 'notify-owner') return this.notifyOwner(result.alert);
        if (result.status === 'ready') {
          identity.wasReady = true;
          identity.continuityLost = false;
          if (identity.renewal) {
            identity.minimumDocumentStartMs = identity.renewal.verifiedStartMs;
            identity.renewal = undefined;
          }
        }
        return result;
      })
      .finally(() => { if (this.pending.get(profileId) === request) this.pending.delete(profileId); });
    this.pending.set(profileId, request);
    return request;
  }

  /** Last proven counts. A disconnect clears current counts but retains observed peaks. */
  getOccupancy(): Occupancy | undefined {
    return this.occupancy && { ...this.occupancy };
  }

  private async prepareProfile(
    profileId: string, accountId: string, identity: ProfileIdentity<Page>,
  ): Promise<ProfileCheck<Page>> {
    let browser = await this.observeBrowser(profileId);
    const renewalBlocked = (): ProfileCheck<Page> => ({
      status: 'notify-owner', alert: { profileId, reason: 'account-unverified' },
    });
    if (identity.renewal && browser.status !== 'owned-connected') return renewalBlocked();
    if (browser.status === 'owned-dead') {
      const recovery = await this.recoverBrowser(browser, profileId);
      if (recovery.status === 'blocked') return recovery;
      browser = recovery;
    }

    if (browser.status !== 'owned-connected') {
      return { status: 'blocked', reason: UNAVAILABLE_CONTROL_REASONS[browser.status] };
    }

    if (await browser.sdk.authenticate() !== 'authenticated') {
      return { status: 'notify-owner', alert: { profileId, reason: 'sdk-login-required' } };
    }
    if (!await browser.sdk.hasExactProfile(profileId)) {
      return { status: 'blocked', reason: 'profile-unavailable' };
    }

    const current = await this.observeBrowser(profileId);
    if (!this.isSameControl(browser, current)) {
      return { status: 'blocked', reason: 'control-unavailable' };
    }
    if (this.identities.get(profileId) !== identity) return { status: 'blocked', reason: 'manual-login-paused' };
    if (identity.renewal && (current.surface.status === 'missing' || current.surface.status === 'unsafe')) {
      return renewalBlocked();
    }
    if (identity.wasReady && identity.continuityLost && current.surface.status === 'present') identity.renewal ??= {};
    const workspace = current.surface.status === 'missing'
      ? await this.openMissingPage(current, profileId)
      : current;
    if (workspace.status === 'blocked') return workspace;
    const { surface, processId, sdk } = workspace;
    const anchored = identity.renewal?.workspace;
    if (anchored && (anchored.processId !== processId || anchored.sdk !== sdk || anchored.status !== surface.status ||
        (surface.status === 'present' && !this.hasSamePage(anchored.page, surface.page)))) return renewalBlocked();
    if (surface.status === 'preparation-pending') {
      return this.resumePreparation(surface, profileId, accountId, workspace, identity);
    }
    if (surface.status !== 'present' || surface.page.profileId !== profileId || !surface.page.targetId ||
        workspace.occupancy.startupPickerWindows !== 0) {
      return { status: 'blocked', reason: 'surface-unsafe' };
    }
    const expected = { processId, sdk, surface };
    if (!this.isCurrent(profileId, expected)) return { status: 'blocked', reason: 'control-unavailable' };

    // CDP WindowID can change without a target event while the previous inventory is being verified.
    const verified = await this.observeBrowser(profileId);
    if (!this.isSameControl(workspace, verified)) return { status: 'blocked', reason: 'control-unavailable' };
    if (verified.surface.status !== 'present' || !this.hasSamePage(surface.page, verified.surface.page) ||
        verified.occupancy.startupPickerWindows !== 0) {
      return { status: 'blocked', reason: 'surface-unsafe' };
    }
    if (!this.isCurrent(profileId, expected)) return { status: 'blocked', reason: 'control-unavailable' };

    // Identity must be the last asynchronous check: the account can change on the same target.
    const page = surface.page;
    const readiness = await this.observeMuse(page);
    const currentAfterVerification = this.isCurrent(profileId, expected);
    const resultAfterVerification = this.checkMuseReadiness(page, accountId, readiness, identity);
    if (currentAfterVerification) {
      this.uncertainOpens.get(processId)?.delete(profileId);
    } else if (resultAfterVerification.status === 'ready') {
      return { status: 'blocked', reason: 'control-unavailable' };
    }
    return resultAfterVerification;
  }

  private async resumePreparation(
    pending: PendingPreparation<Page>, profileId: string, accountId: string, browser: ConnectedBrowser<Page>,
    identity: ProfileIdentity<Page>,
  ): Promise<ProfileCheck<Page>> {
    const probe: { result?: ProfileCheck<Page> } = {};
    const { processId, sdk } = browser;
    this.invalidateCurrentCounts();
    const occupancy = await pending.resumePreparation(async (page) => {
      if (page.profileId !== profileId || !page.targetId ||
          (probe.result && (probe.result.status !== 'ready' || !this.hasSamePage(probe.result.page, page)))) {
        probe.result = { status: 'blocked', reason: 'surface-unsafe' };
        return false;
      }
      const anchored = identity.renewal?.workspace;
      if (anchored && !this.hasSamePage(anchored.page, page)) {
        probe.result = { status: 'notify-owner', alert: { profileId, reason: 'account-unverified' } };
        return false;
      }
      const observed = await this.observeMuse(page);
      probe.result = this.checkMuseReadiness(page, accountId, observed, identity);
      if (probe.result.status === 'notify-owner' && probe.result.alert.reason === 'muse-login-required' &&
          observed.document && identity.renewal) {
        identity.renewal.workspace ??= { processId, sdk, status: 'preparation-pending', page };
      }
      return probe.result.status === 'ready';
    });
    const result = probe.result;
    if (result && result.status !== 'ready') return result;
    if (!result || !occupancy || occupancy.startupPickerWindows !== 0) {
      return { status: 'blocked', reason: 'surface-unsafe' };
    }
    if (!this.isCurrent(profileId, { processId, sdk, surface: { status: 'present', page: result.page } })) {
      return { status: 'blocked', reason: 'control-unavailable' };
    }
    this.recordOccupancy(occupancy);
    this.uncertainOpens.get(processId)?.delete(profileId);
    return result;
  }

  private async observeMuse(page: ProfilePage<Page>, mode?: 'document-only'): Promise<MuseReadiness> {
    try {
      return await this.options.observeMuse(page, mode);
    } catch {
      return { status: 'unavailable' };
    }
  }

  private async observeBrowser(profileId: string): Promise<BrowserObservation<Page>> {
    // If the observation fails, previous current counts are no longer evidence.
    this.invalidateCurrentCounts();
    const browser = await this.options.processControl.observe(BRIDGE_BROWSER_LOCATION, profileId);
    if (browser.status === 'owned-connected') this.recordOccupancy(browser.occupancy);
    return browser;
  }

  private recordOccupancy(counts: Occupancy): void {
    this.occupancy = {
      ...counts,
      peakWindows: Math.max(this.occupancy?.peakWindows ?? 0, counts.peakWindows),
      peakPages: Math.max(this.occupancy?.peakPages ?? 0, counts.peakPages),
      peakStartupPickerWindows: Math.max(
        this.occupancy?.peakStartupPickerWindows ?? 0, counts.peakStartupPickerWindows,
      ),
    };
  }

  private invalidateCurrentCounts(): void {
    if (this.occupancy) {
      this.occupancy = { ...this.occupancy, windows: null, pages: null, startupPickerWindows: null };
    }
  }

  private isCurrent(profileId: string, expected: ExpectedProfile<Page>): boolean {
    const isCurrent = this.options.processControl.isCurrent(BRIDGE_BROWSER_LOCATION, profileId, expected);
    if (!isCurrent) this.invalidateCurrentCounts();
    return isCurrent;
  }

  private async recoverBrowser(
    browser: Extract<BrowserObservation<Page>, { status: 'owned-dead' }>, profileId: string,
  ): Promise<ConnectedBrowser<Page> | BlockedProfile> {
    if (browser.directory === 'locked') return { status: 'blocked', reason: 'directory-locked' };
    if (browser.directory !== 'free') return { status: 'blocked', reason: 'ownership-unknown' };
    if (this.attemptedRelaunches.has(browser.processId)) {
      return { status: 'blocked', reason: 'relaunch-uncertain' };
    }
    this.attemptedRelaunches.add(browser.processId);
    try {
      await this.options.processControl.relaunchIfStillDead(BRIDGE_BROWSER_LOCATION, browser.processId);
      const recovered = await this.observeBrowser(profileId);
      if (recovered.status === 'owned-connected' && recovered.processId !== browser.processId) {
        this.uncertainOpens.delete(browser.processId);
        return recovered;
      }
    } catch {
      return { status: 'blocked', reason: 'relaunch-uncertain' };
    }
    return { status: 'blocked', reason: 'relaunch-uncertain' };
  }

  private async openMissingPage(
    browser: ConnectedBrowser<Page>, profileId: string,
  ): Promise<ConnectedBrowser<Page> | BlockedProfile> {
    const uncertain = this.uncertainOpens.get(browser.processId) ?? new Set<string>();
    if (uncertain.has(profileId)) return { status: 'blocked', reason: 'open-uncertain' };
    const { processId, sdk } = browser;
    if (!this.isCurrent(profileId, { processId, sdk, surface: { status: 'missing' } })) {
      return { status: 'blocked', reason: 'control-unavailable' };
    }

    // Set the guard before the effect: an SDK error can arrive after the window was created.
    uncertain.add(profileId);
    this.uncertainOpens.set(browser.processId, uncertain);
    this.invalidateCurrentCounts();
    let opened: ProfilePage<Page> | undefined;
    try {
      opened = await browser.sdk.openProfilePage(profileId);
    } catch {
      // Only a same-generation, explicitly confirmed preparation state can recover here.
    }
    try {
      const observed = await this.observeBrowser(profileId);
      if (this.isSameControl(browser, observed)) {
        if (observed.surface.status === 'preparation-pending') return observed;
        if (opened?.profileId === profileId && opened.targetId && observed.surface.status === 'present' &&
            this.hasSamePage(observed.surface.page, opened)) return observed;
      }
    } catch {
      // A failed observation is not evidence that the SDK open did not happen.
    }
    if (!opened) this.invalidateCurrentCounts();
    return { status: 'blocked', reason: 'open-uncertain' };
  }

  private isSameControl(previous: ConnectedBrowser<Page>, observed: BrowserObservation<Page>):
    observed is ConnectedBrowser<Page> {
    return observed.status === 'owned-connected' && observed.processId === previous.processId &&
      observed.sdk === previous.sdk;
  }

  private hasSamePage(previous: ProfilePage<Page>, page: ProfilePage<Page>): boolean {
    return previous.targetId === page.targetId && previous.profileId === page.profileId && previous.page === page.page;
  }

  private checkMuseReadiness(
    page: ProfilePage<Page>, accountId: string, readiness: MuseReadiness, identity: ProfileIdentity<Page>,
  ): ProfileCheck<Page> {
    const { profileId } = page;
    if (this.identities.get(profileId) !== identity) return { status: 'blocked', reason: 'manual-login-paused' };
    if (readiness.status === 'login-required') {
      this.invalidateMuseIdentity(identity, readiness);
      return { status: 'notify-owner', alert: { profileId, reason: 'muse-login-required' } };
    }
    const actualId = 'nativeAccountId' in readiness ? positiveAccountId(readiness.nativeAccountId) : undefined;
    if (!actualId) {
      if (identity.wasReady && !identity.renewal) this.invalidateMuseIdentity(identity, readiness);
      return { status: 'notify-owner', alert: { profileId, reason: 'account-unverified' } };
    }
    if (actualId !== accountId) {
      if (identity.wasReady || identity.renewal) this.invalidateMuseIdentity(identity, readiness);
      return { status: 'notify-owner', alert: { profileId, reason: 'account-mismatch' } };
    }
    const document = readiness.document;
    const renewal = identity.renewal;
    if (renewal) {
      const afterMs = renewal.afterMs;
      // Automatic continuity loss can sample on reconnection. Manual login must use its pause evidence.
      if (afterMs === undefined) renewal.afterMs = document?.observedAtMs;
      if (afterMs === undefined || afterMs === null || !document?.networkNavigation || document.startedAtMs <= afterMs) {
        return { status: 'notify-owner', alert: { profileId, reason: 'account-unverified' } };
      }
    }
    const minimum = identity.minimumDocumentStartMs;
    if (minimum !== undefined && (!document || document.startedAtMs < minimum)) {
      return { status: 'notify-owner', alert: { profileId, reason: 'account-unverified' } };
    }
    if (readiness.status !== 'editor-ready') return { status: 'blocked', reason: 'editor-not-ready' };
    if (renewal) renewal.verifiedStartMs = document?.startedAtMs;
    return { status: 'ready', page };
  }

  private invalidateMuseIdentity(identity: ProfileIdentity<Page>, readiness: MuseReadiness): void {
    const renewal = identity.renewal ??= {};
    const observedAtMs = readiness.document?.observedAtMs;
    if (observedAtMs !== undefined && renewal.afterMs !== null) {
      renewal.afterMs = Math.max(renewal.afterMs ?? 0, observedAtMs);
    }
  }

  private async notifyOwner(alert: OwnerAlert): Promise<BlockedProfile> {
    const { reason } = alert;
    const deadline = Promise.withResolvers<false>();
    const timer = setTimeout(() => deadline.resolve(false), OWNER_ALERT_TIMEOUT_MS);
    try {
      const delivery = this.options.alertOwner(alert).then(() => true);
      const delivered = await Promise.race([delivery, deadline.promise]);
      if (delivered) return { status: 'blocked', reason };
      return { status: 'blocked', reason, ownerAlertFailed: true };
    } catch {
      return { status: 'blocked', reason, ownerAlertFailed: true };
    } finally {
      clearTimeout(timer);
    }
  }
}
