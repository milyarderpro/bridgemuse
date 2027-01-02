import type {
  BlockedProfile,
  BlockReason,
  BrowserObservation,
  BrowserSessionOptions,
  ExpectedProfile,
  MuseObservationMode,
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
type ReadyWorkspace<Page> = ExpectedProfile<Page> & { surface: Extract<ProfileSurface<Page>, { status: 'present' }> };
type CapturePreflight<Page> = (recheck: () => Promise<ReadyResult<Page>>, isCurrent: () => boolean) => void;
interface LoginWorkspace<Page> {
  processId: string;
  page: ProfilePage<Page>;
  preparationPending?: true;
}
type ProfileCheck<Page> = ReadyResult<Page> | { status: 'notify-owner'; alert: OwnerAlert; workspace?: LoginWorkspace<Page> };
type LoginEpoch<Page> = { mode: 'active' } | { mode: 'paused'; logout?: { workspace?: LoginWorkspace<Page> } };
interface ExistingWorkspace<Page> {
  chatCheck?: 'read' | 'insert' | 'send';
  page?: ProfilePage<Page>;
  allowDraftSurface?: true;
  resume?: { workspace?: LoginWorkspace<Page>; signal?: AbortSignal; canFinishPreparation: boolean };
  preflight?: ReadyWorkspace<Page>;
}
const UNAVAILABLE_CONTROL_REASONS = {
  'owned-disconnected': 'control-disconnected',
  foreign: 'foreign-process',
  locked: 'directory-locked',
  unknown: 'ownership-unknown',
} satisfies Record<string, BlockReason>;

/** One controller per Bridge-owned browser. */
export class BrowserSession<Page> {
  private readonly options: BrowserSessionOptions<Page>;
  private readonly accountIds = new Map<string, string>();
  private readonly loginEpochs = new Map<string, LoginEpoch<Page>>();
  private readonly pending = new Map<string, Promise<ReadyResult<Page>>>();
  private readonly bound = new Map<string, ReadyWorkspace<Page>>();
  private readonly uncertainOpens = new Map<string, Set<string>>();
  private readonly attemptedRelaunches = new Set<string>();
  private queue = Promise.resolve();
  private occupancy: Occupancy | undefined;

  constructor(options: BrowserSessionOptions<Page>) {
    this.options = options;
    for (const { profileId, museAccountId } of options.bindings) {
      if (this.accountIds.has(profileId)) throw new Error('Browser session requires unique profile bindings');
      this.accountIds.set(profileId, museAccountId);
      this.loginEpochs.set(profileId, { mode: 'active' });
    }
  }

  /** Await before using the profile manually. This drains the current readiness check. */
  pauseForManualLogin(profileId: string): Promise<void> {
    const epoch = this.loginEpochs.get(profileId);
    if (!epoch) throw new Error('Profile is not bound');
    // Replace the epoch synchronously so queued and in-flight checks cannot publish their old proof.
    this.loginEpochs.set(profileId, { mode: 'paused', logout: epoch.mode === 'paused' ? epoch.logout : undefined });
    this.bound.delete(profileId);
    this.pending.delete(profileId);
    return this.queue;
  }

  /** Only an explicit resume or a fresh prompt may finish the original pending preparation. */
  async resumeAfterManualLogin(profileId: string, options?: { signal: AbortSignal; finishPreparation?: true }): Promise<ReadyResult<Page>> {
    const epoch = this.loginEpochs.get(profileId);
    if (!epoch) return { status: 'blocked', reason: 'profile-unbound' };
    if (epoch.mode !== 'paused' || options?.signal.aborted || (epoch.logout && !epoch.logout.workspace)) {
      return { status: 'blocked', reason: 'manual-login-paused' };
    }
    const workspace = epoch.logout?.workspace;
    const canFinishPreparation = !options || options.finishPreparation === true;
    if (options && (!workspace || (workspace.preparationPending && !canFinishPreparation))) return { status: 'blocked', reason: 'surface-unsafe' };
    return this.requestReadiness(profileId, { page: workspace?.page, resume: { workspace, signal: options?.signal, canFinishPreparation } });
  }

  /** Invalidate work that crosses a manual login pause, even if the profile has since resumed. */
  captureManualLoginGuard(profileId: string): () => boolean {
    const epoch = this.loginEpochs.get(profileId);
    const wasActive = epoch?.mode === 'active';
    return () => wasActive && this.loginEpochs.get(profileId) === epoch;
  }

  hasBinding(profileId: string, museAccountId: string): boolean {
    return this.accountIds.get(profileId) === museAccountId;
  }

  /** Callers must recheck readiness before browser effects. A ready result is not a lease. */
  ensureReady(profileId: string, capturePreflight?: CapturePreflight<Page>): Promise<ReadyResult<Page>> {
    return this.requestReadiness(profileId, undefined, capturePreflight);
  }

  ensureExistingReady(profileId: string, capturePreflight?: CapturePreflight<Page>): Promise<ReadyResult<Page>> {
    return this.requestReadiness(profileId, {}, capturePreflight);
  }

  /** Normal service startup can also bind on the first prompt instead of running preflight. */
  ensureChatReady(profileId: string): Promise<ReadyResult<Page>> {
    const workspace = this.bound.get(profileId);
    return workspace ? this.recheckReadyPage(workspace.surface.page, 'read') : this.ensureReady(profileId);
  }

  /** Recovery must recheck the same page without reopening or switching workspaces. */
  recheckReadyPage(page: ProfilePage<Page>, chatCheck?: 'read' | 'insert'): Promise<ReadyResult<Page>> {
    return this.requestReadiness(page.profileId, { page, chatCheck });
  }

  /** Recheck ownership and login after insertion. The caller must still prove its exact draft in the DOM. */
  recheckDraftPage(page: ProfilePage<Page>, chatCheck?: 'send'): Promise<ReadyResult<Page>> {
    return this.requestReadiness(page.profileId, { page, allowDraftSurface: true, chatCheck });
  }

  private requestReadiness(profileId: string, existingOnly?: ExistingWorkspace<Page>,
    capturePreflight?: CapturePreflight<Page>): Promise<ReadyResult<Page>> {
    const epoch = this.loginEpochs.get(profileId);
    if (!epoch) return Promise.resolve({ status: 'blocked', reason: 'profile-unbound' });
    const resume = existingOnly?.resume;
    const isCurrentEpoch = () => this.loginEpochs.get(profileId) === epoch && !resume?.signal?.aborted;
    if (epoch.mode === 'paused' && !resume) return Promise.resolve({ status: 'blocked', reason: 'manual-login-paused' });
    const existing = this.pending.get(profileId);
    if (!existingOnly && !capturePreflight && existing) return existing;

    // Serialize across profiles too: ownership, startup picker and relaunch are process-wide.
    const check = this.queue
      .then(() => {
        if (!isCurrentEpoch()) return { status: 'blocked', reason: 'manual-login-paused' } satisfies BlockedProfile;
        if (existingOnly?.preflight) return this.revalidatePreflight(existingOnly.preflight, epoch);
        const bound = this.bound.get(profileId);
        if (existingOnly?.chatCheck && bound && bound.surface.page === existingOnly.page) {
          return this.checkBoundPage(bound, epoch, existingOnly.chatCheck);
        }
        this.bound.delete(profileId);
        return this.prepareProfile(profileId, epoch, existingOnly, capturePreflight);
      })
      .catch((): BlockedProfile => {
        this.invalidateCurrentCounts();
        return { status: 'blocked', reason: 'control-unavailable' };
      });
    const request = check.then((result): ReadyResult<Page> | Promise<BlockedProfile> => {
      if (result.status !== 'ready' || !isCurrentEpoch()) this.bound.delete(profileId);
      if (!isCurrentEpoch()) return { status: 'blocked', reason: 'manual-login-paused' };
      if (result.status === 'notify-owner') {
        if (resume) return { status: 'blocked', reason: result.alert.reason };
        if (result.alert.reason === 'muse-login-required') {
          this.loginEpochs.set(profileId, { mode: 'paused', logout: { workspace: result.workspace } });
          this.pending.delete(profileId);
        }
        return this.notifyOwner(result.alert);
      }
      return result;
    }).then(result => {
      if (this.pending.get(profileId) === request) this.pending.delete(profileId);
      if (result.status === 'ready') {
        if (!isCurrentEpoch()) return { status: 'blocked', reason: 'manual-login-paused' } satisfies BlockedProfile;
        // Publish only after the final cancellation and epoch check.
        if (resume) this.loginEpochs.set(profileId, { mode: 'active' });
      }
      return result;
    });
    // Apply the login decision before the next check, without holding the queue for notification.
    this.queue = check.then(() => undefined);
    if (!existingOnly) this.pending.set(profileId, request);
    return request;
  }

  /** Last proven counts. A disconnect clears current counts but retains observed peaks. */
  getOccupancy(): Occupancy | undefined {
    return this.occupancy && { ...this.occupancy };
  }

  private async prepareProfile(
    profileId: string, epoch: LoginEpoch<Page>, existingOnly?: ExistingWorkspace<Page>, capturePreflight?: CapturePreflight<Page>,
  ): Promise<ProfileCheck<Page>> {
    let browser = await this.observeBrowser(profileId);
    if (this.loginEpochs.get(profileId) !== epoch) return { status: 'blocked', reason: 'manual-login-paused' };
    if (browser.status === 'owned-dead') {
      if (existingOnly || this.options.allowRelaunch === false) return { status: 'blocked', reason: 'control-unavailable' };
      const recovery = await this.recoverBrowser(browser, profileId);
      if (recovery.status === 'blocked') return recovery;
      browser = recovery;
    }

    if (browser.status !== 'owned-connected') {
      return { status: 'blocked', reason: UNAVAILABLE_CONTROL_REASONS[browser.status] };
    }
    const loginWorkspace = existingOnly?.resume?.workspace;
    if (loginWorkspace && browser.processId !== loginWorkspace.processId) {
      return { status: 'blocked', reason: 'surface-unsafe' };
    }

    if (await browser.sdk.authenticate() !== 'authenticated') {
      if (existingOnly?.allowDraftSurface) return { status: 'blocked', reason: 'sdk-login-required' };
      return { status: 'notify-owner', alert: { profileId, reason: 'sdk-login-required' } };
    }
    if (!await browser.sdk.hasExactProfile(profileId)) {
      return { status: 'blocked', reason: 'profile-unavailable' };
    }

    const current = await this.observeBrowser(profileId);
    if (!this.isSameControl(browser, current)) {
      return { status: 'blocked', reason: 'control-unavailable' };
    }
    if (this.loginEpochs.get(profileId) !== epoch || existingOnly?.resume?.signal?.aborted) return { status: 'blocked', reason: 'manual-login-paused' };
    if (existingOnly && current.surface.status === 'preparation-pending') {
      if (!loginWorkspace?.preparationPending || !existingOnly.resume?.canFinishPreparation) {
        return { status: 'blocked', reason: 'surface-unsafe' };
      }
      return this.resumePreparation(current.surface, profileId, current, epoch, loginWorkspace.page, undefined, existingOnly.resume.signal);
    }
    if (existingOnly && current.surface.status === 'missing') return { status: 'blocked', reason: 'surface-unsafe' };
    const expectedPage = existingOnly?.page;
    const canCheckDraft = existingOnly?.allowDraftSurface === true;
    if (expectedPage && ((current.surface.status !== 'present' && current.surface.status !== 'draft-unsafe') ||
        !this.hasSamePage(expectedPage, current.surface.page))) {
      return { status: 'blocked', reason: 'surface-unsafe' };
    }
    const workspace = current.surface.status === 'missing'
      ? await this.openMissingPage(current, profileId)
      : current;
    if (this.loginEpochs.get(profileId) !== epoch) return { status: 'blocked', reason: 'manual-login-paused' };
    if (workspace.status === 'blocked') return workspace;
    const { surface, processId, sdk } = workspace;
    if (surface.status === 'preparation-pending') {
      return this.resumePreparation(surface, profileId, workspace, epoch, undefined, capturePreflight);
    }
    const canProbeLogout = surface.status === 'draft-unsafe' && !canCheckDraft;
    if ((surface.status !== 'present' && surface.status !== 'draft-unsafe') ||
        surface.page.profileId !== profileId || !surface.page.targetId ||
        workspace.occupancy.startupPickerWindows !== 0) {
      return { status: 'blocked', reason: 'surface-unsafe' };
    }
    const expected = { processId, sdk, surface: capturePreflight ? surface : { status: surface.status, page: surface.page } };
    if (!this.isCurrent(profileId, expected)) return { status: 'blocked', reason: 'control-unavailable' };

    // CDP WindowID can change without a target event while the previous inventory is being verified.
    const verified = await this.observeBrowser(profileId);
    if (!this.isSameControl(workspace, verified)) return { status: 'blocked', reason: 'control-unavailable' };
    if (verified.surface.status !== surface.status || !this.hasSamePage(surface.page, verified.surface.page) ||
        verified.occupancy.startupPickerWindows !== 0) {
      return { status: 'blocked', reason: 'surface-unsafe' };
    }
    if (!this.isCurrent(profileId, expected)) return { status: 'blocked', reason: 'control-unavailable' };

    const page = surface.page;
    if (canCheckDraft) {
      const login = (await this.options.observeMuse(page)).login;
      if (this.loginEpochs.get(profileId) !== epoch) return { status: 'blocked', reason: 'manual-login-paused' };
      if (!this.isCurrent(profileId, expected)) return { status: 'blocked', reason: 'control-unavailable' };
      if (login === 'logged-out') return { status: 'notify-owner', alert: { profileId, reason: 'muse-login-required' },
        workspace: { processId, page } };
      if (login !== 'logged-in') return { status: 'blocked', reason: 'muse-login-unknown' };
      if (existingOnly?.chatCheck && this.options.processControl.checkBoundTarget) {
        // A lost warm binding cannot authorize a click with a draft-only surface.
        return { status: 'blocked', reason: 'surface-unsafe' };
      }
      return { status: 'ready', page };
    }
    const readiness = await this.checkMuseReadiness(page, epoch, canProbeLogout && !existingOnly?.resume ? 'logout-only' : undefined);
    if (!this.isCurrent(profileId, expected)) return { status: 'blocked', reason: 'control-unavailable' };
    if (!canProbeLogout) this.uncertainOpens.get(processId)?.delete(profileId);
    if (canProbeLogout && readiness.status === 'ready') return { status: 'blocked', reason: 'surface-unsafe' };
    if (readiness.status === 'ready' && surface.status === 'present') {
      const binding = { processId, sdk, surface };
      if (this.options.processControl.checkBoundTarget) this.bound.set(profileId, binding);
      if (capturePreflight) this.captureReadyProof(capturePreflight, binding, epoch);
      if (existingOnly?.chatCheck && this.options.processControl.checkBoundTarget) {
        const guard = await this.options.processControl.checkBoundTarget(BRIDGE_BROWSER_LOCATION, profileId, binding,
          existingOnly.chatCheck !== 'read');
        return this.verifyBinding(binding, epoch, guard);
      }
    }
    return readiness.status === 'notify-owner' ? { ...readiness, workspace: { processId, page } } : readiness;
  }

  private async resumePreparation(
    pending: PendingPreparation<Page>, profileId: string, browser: ConnectedBrowser<Page>, epoch: LoginEpoch<Page>,
    expectedPage?: ProfilePage<Page>, capturePreflight?: CapturePreflight<Page>, signal?: AbortSignal,
  ): Promise<ProfileCheck<Page>> {
    const probe: { result?: ProfileCheck<Page>; url?: string } = {};
    const { processId, sdk } = browser;
    this.invalidateCurrentCounts();
    const occupancy = await pending.resumePreparation(async (page, url) => {
      if (signal?.aborted || page.profileId !== profileId || !page.targetId ||
          (expectedPage && !this.hasSamePage(expectedPage, page)) ||
          (probe.result && (probe.result.status !== 'ready' || !this.hasSamePage(probe.result.page, page)))) {
        probe.result = { status: 'blocked', reason: 'surface-unsafe' };
        return false;
      }
      const readiness = await this.checkMuseReadiness(page, epoch);
      probe.url = url;
      probe.result = readiness.status === 'notify-owner' ? {
        ...readiness, workspace: { processId, page, preparationPending: true },
      } : readiness;
      return !signal?.aborted && readiness.status === 'ready';
    });
    const result = probe.result;
    if (result && result.status !== 'ready') return result;
    if (!result || !occupancy || occupancy.startupPickerWindows !== 0) {
      return { status: 'blocked', reason: 'surface-unsafe' };
    }
    const surface = { status: 'present', page: result.page, url: probe.url } satisfies ReadyWorkspace<Page>['surface'];
    if (!this.isCurrent(profileId, { processId, sdk, surface })) {
      return { status: 'blocked', reason: 'control-unavailable' };
    }
    this.recordOccupancy(occupancy);
    this.uncertainOpens.get(processId)?.delete(profileId);
    if (this.options.processControl.checkBoundTarget) this.bound.set(profileId, { processId, sdk, surface });
    if (capturePreflight) this.captureReadyProof(capturePreflight, { processId, sdk, surface }, epoch);
    return result;
  }

  private async checkBoundPage(expected: ReadyWorkspace<Page>, epoch: LoginEpoch<Page>,
    check: 'read' | 'insert' | 'send'): Promise<ProfileCheck<Page>> {
    const { page } = expected.surface;
    const { profileId } = page;
    const guard = await this.options.processControl.checkBoundTarget?.(BRIDGE_BROWSER_LOCATION, profileId, expected, check !== 'read');
    if (!guard || !await guard()) return { status: 'blocked', reason: 'control-unavailable' };
    // The send operation proves the inserted draft and composer identities in the click evaluation.
    const readiness = await this.checkMuseReadiness(page, epoch, undefined, check === 'send');
    const verified = await this.verifyBinding(expected, epoch, guard);
    if (verified.status !== 'ready') return verified;
    if (readiness.status === 'notify-owner') return { ...readiness, workspace: { processId: expected.processId, page } };
    if (readiness.status === 'blocked') return readiness;
    return verified;
  }

  private async verifyBinding(expected: ReadyWorkspace<Page>, epoch: LoginEpoch<Page>,
    guard: (() => Promise<boolean>) | undefined): Promise<ReadyResult<Page>> {
    const { page } = expected.surface;
    const { profileId } = page;
    if (!guard) return { status: 'blocked', reason: 'control-unavailable' };
    const isCurrent = async () => {
      let valid = false;
      try {
        valid = await guard() && this.loginEpochs.get(profileId) === epoch && this.bound.get(profileId) === expected;
        return valid;
      } finally {
        // A post-DOM check runs outside the readiness queue. Discard only the binding it checked.
        if (!valid && this.bound.get(profileId) === expected) this.bound.delete(profileId);
      }
    };
    if (!await isCurrent()) return { status: 'blocked', reason: 'control-unavailable' };
    return { status: 'ready', page, isCurrent };
  }

  private captureReadyProof(capture: CapturePreflight<Page>, expected: ReadyWorkspace<Page>, epoch: LoginEpoch<Page>): void {
    const { profileId } = expected.surface.page;
    const sameEpoch = () => this.loginEpochs.get(profileId) === epoch;
    capture(() => sameEpoch() ? this.requestReadiness(profileId, { preflight: expected }) :
      Promise.resolve({ status: 'blocked', reason: 'manual-login-paused' }),
    () => sameEpoch() && this.isCurrent(profileId, expected));
  }

  private async revalidatePreflight(expected: ReadyWorkspace<Page>, epoch: LoginEpoch<Page>): Promise<ProfileCheck<Page>> {
    const { page, url } = expected.surface;
    const { profileId } = page;
    let canRetry = true;
    const observeExact = async (): Promise<'ready' | BlockReason> => {
      for (;;) {
        const observed = await this.observeBrowser(profileId);
        if (this.loginEpochs.get(profileId) !== epoch) return 'manual-login-paused';
        if (observed.status !== 'owned-connected') {
          return observed.status === 'owned-dead' ? 'control-unavailable' : UNAVAILABLE_CONTROL_REASONS[observed.status];
        }
        if (!this.isSameControl(expected, observed)) return 'control-unavailable';
        const surface = observed.surface;
        if (surface.status === 'present') {
          if (!this.hasSamePage(page, surface.page) || url !== surface.url || observed.occupancy.startupPickerWindows !== 0) {
            return 'surface-unsafe';
          }
          if (this.isCurrent(profileId, expected)) return 'ready';
        } else if (surface.status !== 'unsafe' || !surface.inventoryGap ||
            !this.hasSamePage(page, surface.inventoryGap.page) || url !== surface.inventoryGap.url) {
          return 'surface-unsafe';
        }
        if (!canRetry) return 'control-unavailable';
        canRetry = false;
      }
    };

    const initial = await observeExact();
    if (initial !== 'ready') return { status: 'blocked', reason: initial };
    if (await expected.sdk.authenticate() !== 'authenticated') {
      return { status: 'notify-owner', alert: { profileId, reason: 'sdk-login-required' } };
    }
    if (!await expected.sdk.hasExactProfile(profileId)) return { status: 'blocked', reason: 'profile-unavailable' };

    const current = await observeExact();
    if (current !== 'ready') return { status: 'blocked', reason: current };
    const readiness = await this.checkMuseReadiness(page, epoch);
    if (this.isCurrent(profileId, expected)) return readiness;
    if (readiness.status !== 'ready' || !canRetry) return { status: 'blocked', reason: 'control-unavailable' };
    canRetry = false;
    const refreshed = await observeExact();
    if (refreshed !== 'ready') return { status: 'blocked', reason: refreshed };
    const rechecked = await this.checkMuseReadiness(page, epoch);
    return this.isCurrent(profileId, expected) ? rechecked : { status: 'blocked', reason: 'control-unavailable' };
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

  private isSameControl(previous: Pick<ConnectedBrowser<Page>, 'processId' | 'sdk'>, observed: BrowserObservation<Page>):
    observed is ConnectedBrowser<Page> {
    return observed.status === 'owned-connected' && observed.processId === previous.processId &&
      observed.sdk === previous.sdk;
  }

  private hasSamePage(previous: ProfilePage<Page>, page: ProfilePage<Page>): boolean {
    return previous.targetId === page.targetId && previous.profileId === page.profileId && previous.page === page.page;
  }

  private async checkMuseReadiness(
    page: ProfilePage<Page>, epoch: LoginEpoch<Page>, mode?: MuseObservationMode, insertedDraft = false,
  ): Promise<ProfileCheck<Page>> {
    const { profileId } = page;
    if (this.loginEpochs.get(profileId) !== epoch) return { status: 'blocked', reason: 'manual-login-paused' };
    let readiness: MuseReadiness;
    try {
      readiness = await this.options.observeMuse(page, mode);
    } catch {
      readiness = { login: 'unknown' };
    }
    if (this.loginEpochs.get(profileId) !== epoch) return { status: 'blocked', reason: 'manual-login-paused' };
    if (readiness.login === 'logged-out') {
      return { status: 'notify-owner', alert: { profileId, reason: 'muse-login-required' } };
    }
    if (mode === 'logout-only') return { status: 'blocked', reason: 'surface-unsafe' };
    if (readiness.login !== 'logged-in') return { status: 'blocked', reason: 'muse-login-unknown' };
    if (!insertedDraft && !readiness.editorReady) return { status: 'blocked', reason: 'editor-not-ready' };
    return { status: 'ready', page };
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
