import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { LocalBrowserInventory } from './local-browser-inventory.ts';
import type { WindowInventory, WindowTarget } from './local-browser-inventory.ts';
import type { DraftSafety, LocalBrowserOptions, ManagedBrowser, WorkspaceStage } from './local-browser-platform.ts';
import { classifyInitialProfileUrl, isMusePage, isSameProfilePageUrl } from './local-browser-platform.ts';
import type { ExpectedProfile, Occupancy, ProfileControlSdk, ProfilePage, ProfileSurface } from './session-control.ts';

const WORKSPACE_SETTLE_TIMEOUT_MS = 6_000;
const WORKSPACE_POLL_MS = 100;

export interface ProcessCloseProof {
  targets: readonly WindowTarget[];
  refreshDraft?(): Promise<void>;
  /** Called synchronously at the transport boundary, immediately before sending Browser.close. */
  authorize(): boolean;
}

export type CloseCapableBrowser<Page> = ManagedBrowser<Page> & {
  guardedClose?(proof: ProcessCloseProof): Promise<void>;
};

interface WorkPage<Page> {
  page: ProfilePage<Page>;
  windowId: number;
  xWindow: string;
  draftSafety?: DraftSafety;
  pendingPreparation?: 'prepare' | 'verify';
  pickerCloseUnconfirmed?: boolean;
}

type InitialPageEvidence = { stages: WorkspaceStage[]; origin?: never } |
  { stages: WorkspaceStage[]; origin: string; needsNavigation: boolean };

export class OwnedBrowserGeneration<Page> {
  readonly id = randomUUID();
  readonly sdk: ProfileControlSdk<Page>;
  private readonly browser: CloseCapableBrowser<Page>;
  private readonly inventory: LocalBrowserInventory;
  private readonly profiles: ReadonlySet<string>;
  private readonly prepareMuse: LocalBrowserOptions<Page>['prepareMuse'];
  private readonly reportStage?: (stage: WorkspaceStage) => void;
  private readonly pages = new Map<string, WorkPage<Page>>();
  private readonly uncertainOpens = new Set<string>();
  private snapshot?: WindowInventory;
  private busy = false;
  private stopping = false;

  constructor(browser: ManagedBrowser<Page>, profiles: ReadonlySet<string>, prepare: LocalBrowserOptions<Page>['prepareMuse'],
    reportStage?: (stage: WorkspaceStage) => void) {
    this.browser = browser;
    this.inventory = new LocalBrowserInventory(browser);
    this.profiles = profiles;
    this.prepareMuse = prepare;
    this.reportStage = reportStage;
    this.sdk = {
      authenticate: () => {
        this.reportStage?.('sdk-auth');
        this.assertConnected();
        return browser.sdk.authenticate();
      },
      hasExactProfile: async (profileId) => {
        this.reportStage?.('sdk-profile-check');
        this.assertConnected();
        const matches = profiles.has(profileId) && await browser.sdk.hasExactProfile(profileId);
        if (matches) this.reportStage?.('sdk-profile-verified');
        return matches;
      },
      openProfilePage: (profileId) => this.openProfilePage(profileId),
    };
  }

  get status() {
    return this.stopping ? 'unknown' : this.browser.ownership();
  }

  isConnected(): boolean {
    return this.status === 'owned' && this.browser.isConnected();
  }

  async waitForNormalClose(): Promise<void> {
    if (!this.browser.waitForNormalClose) throw new Error('Normal close observation is unavailable');
    await this.browser.waitForNormalClose();
  }

  async disconnect(): Promise<void> {
    this.stopping = true;
    await this.browser.disconnect?.();
  }

  private assertConnected(): void {
    if (!this.isConnected()) throw new Error('Owned browser control is unavailable');
  }

  async observe(profileId: string) {
    let snapshot = await this.refresh();
    if (!this.busy && snapshot) {
      const record = this.pages.get(profileId);
      if (record && this.isCurrentMusePage(snapshot, record.page)) await record.draftSafety?.refresh?.();
      if (!this.isCurrentInventory(snapshot)) {
        this.snapshot = undefined;
        snapshot = undefined;
      }
    }
    // During an open, inventory may contain an unacknowledged target. Do not expose it as owned.
    const surface = !this.busy && snapshot ? this.surface(profileId, snapshot) : { status: 'unsafe' } satisfies ProfileSurface<Page>;
    return { surface, occupancy: this.inventory.occupancy(snapshot) };
  }

  isCurrent(profileId: string, expected: ExpectedProfile<Page>['surface']): boolean {
    const snapshot = this.snapshot;
    if (this.busy || !snapshot || !this.isCurrentInventory(snapshot)) return false;
    const current = this.surface(profileId, snapshot);
    return expected.status === 'missing' ? current.status === 'missing' :
      current.status === expected.status && current.page === expected.page && !snapshot.picker;
  }

  private surface(profileId: string, snapshot: WindowInventory): ProfileSurface<Page> {
    if (!this.profiles.has(profileId)) return { status: 'unsafe' };
    const record = this.pages.get(profileId);
    if (record && this.canResumePreparation(record, snapshot)) {
      return { status: 'preparation-pending', resumePreparation: (verifyMuse) => this.resumePreparation(record, verifyMuse) };
    }
    if (this.uncertainOpens.has(profileId)) return { status: 'unsafe' };
    const target = record && snapshot.targets.find(({ id }) => id === record.page.targetId);
    if (!record || !target) {
      const hasPendingPage = [...this.pages.values()].some((work) =>
        (work.pendingPreparation || work.pickerCloseUnconfirmed) && this.getPageTarget(snapshot, work.page.targetId));
      return { status: hasPendingPage ? 'unsafe' : 'missing' };
    }
    if (!isMusePage(target.url) || !this.browser.isLivePage(record.page)) {
      return { status: 'unsafe' };
    }
    if (!record.draftSafety?.isSafe()) {
      if (record.draftSafety && !record.pendingPreparation && !record.pickerCloseUnconfirmed &&
          !snapshot.picker && this.isCurrentMusePage(snapshot, record.page)) {
        return { status: 'draft-unsafe', page: record.page };
      }
      return { status: 'unsafe' };
    }
    return { status: 'present', page: record.page };
  }

  private isCurrentInventory(snapshot: WindowInventory): boolean {
    return this.isConnected() && this.inventory.isCurrent(snapshot);
  }

  private async refresh(): Promise<WindowInventory | undefined> {
    if (!this.isConnected()) return undefined;
    const snapshot = await this.inventory.read();
    if (!snapshot || !this.isConnected() || !this.hasKnownTargets(snapshot)) {
      this.snapshot = undefined;
      return undefined;
    }
    this.snapshot = snapshot;
    return snapshot;
  }

  private hasKnownTargets(snapshot: WindowInventory): boolean {
    return snapshot.targets.every(({ kind, id }) => {
      if (kind === 'picker') return true;
      const record = [...this.pages.values()].find(({ page }) => page.targetId === id);
      return kind === 'page' && record && record.windowId === snapshot.windowIds.get(id) &&
        snapshot.windows.includes(record.xWindow);
    });
  }

  private async openProfilePage(profileId: string): Promise<undefined> {
    const before = this.snapshot;
    if (!before || !this.isCurrent(profileId, { status: 'missing' })) throw new Error('No safe missing profile workspace');
    this.busy = true;
    try {
      if (!await this.browser.verifyTargets(before.observedTargets) || !this.isCurrentInventory(before)) {
        throw new Error('Browser inventory changed before profile open');
      }
      this.uncertainOpens.add(profileId);
      this.reportStage?.('sdk-open');
      const page = await this.browser.sdk.openProfilePage(profileId);
      this.reportStage?.('sdk-target-check');
      if (page.profileId !== profileId || !page.targetId || !this.browser.isLivePage(page) ||
          [...this.pages.values()].some((record) => record.page.targetId === page.targetId)) {
        throw new Error('SDK did not prove the requested profile target');
      }
      this.reportStage?.('window-attribution');
      const after = await this.waitForWindowInventory(() => this.inventory.read(), (snapshot) =>
        !!this.getPageTarget(snapshot, page.targetId));
      const windowId = after?.windowIds.get(page.targetId);
      const addedWindows = after?.windows.filter((id) => !before.windows.includes(id));
      if (!after || windowId === undefined || addedWindows?.length !== 1 || before.windowIds.has(page.targetId) ||
          !this.isCurrentInventory(after)) throw new Error('New profile window cannot be identified');
      const record: WorkPage<Page> = { page, windowId, xWindow: addedWindows[0] };
      this.pages.set(profileId, record);
      await this.preparePage(record);
      if (record.pendingPreparation === 'prepare') throw new Error('Muse preparation is pending');
      record.pendingPreparation = 'verify';
      return undefined;
    } finally {
      this.busy = false;
    }
  }

  private async waitForWindowInventory(
    read: () => Promise<WindowInventory | undefined>,
    matches: (snapshot: WindowInventory) => boolean,
  ): Promise<WindowInventory | undefined> {
    // Xfce can publish its client list after CDP acknowledges the new target. Only retry observation.
    const deadline = performance.now() + WORKSPACE_SETTLE_TIMEOUT_MS;
    while (this.isConnected() && performance.now() < deadline) {
      const snapshot = await read();
      if (snapshot && matches(snapshot) && this.isCurrentInventory(snapshot) && performance.now() < deadline) return snapshot;
      await delay(Math.max(0, Math.min(WORKSPACE_POLL_MS, deadline - performance.now())));
    }
    return undefined;
  }

  private async preparePage(record: WorkPage<Page>): Promise<void> {
    const { page } = record;
    await this.prepareInitialPage(record);
    this.reportStage?.('muse-target-check');
    const verified = await this.waitForWindowInventory(() => this.refresh(), (snapshot) =>
      this.hasMusePage(snapshot, page));
    if (!verified) throw new Error('Muse workspace is unverified');
    await this.completePreparation(record, verified);
  }

  private inspectInitialPage(record: WorkPage<Page>, snapshot: WindowInventory | undefined): InitialPageEvidence {
    const { page } = record;
    if (!this.isConnected()) return { stages: ['initial-page-control-lost'] };
    if (!this.browser.isLivePage(page)) return { stages: ['initial-page-target-lost'] };
    if (!snapshot) return { stages: ['initial-page-no-inventory'] };
    const target = this.getPageTarget(snapshot, page.targetId);
    if (!target) return { stages: ['initial-page-target-lost'] };
    if (snapshot.windowIds.get(page.targetId) !== record.windowId || !snapshot.windows.includes(record.xWindow)) {
      return { stages: ['initial-page-window-changed'] };
    }
    const origin = this.browser.pageUrl(page.page);
    if (!this.hasKnownTargets(snapshot) || !this.isCurrentInventory(snapshot)) {
      return { stages: ['initial-page-inventory-changed'] };
    }
    const pageKind = classifyInitialProfileUrl(origin);
    const urls: WorkspaceStage[] = [`initial-page-target-url-${classifyInitialProfileUrl(target.url)}`,
      `initial-page-page-url-${pageKind}`];
    if (!isSameProfilePageUrl(origin, target.url)) return { stages: [...urls, 'initial-page-url-mismatch'] };
    if (pageKind === 'empty' || pageKind === 'foreign') return { stages: [...urls, 'initial-page-url-unallowed'] };
    return { stages: [...urls, 'initial-page-settling'], origin, needsNavigation: pageKind !== 'muse' };
  }

  private async prepareInitialPage(record: WorkPage<Page>): Promise<void> {
    this.reportStage?.('initial-page-check');
    const deadline = performance.now() + WORKSPACE_SETTLE_TIMEOUT_MS;
    let previous: { snapshot: WindowInventory; origin: string } | undefined;
    let lastStages = '';
    while (this.isConnected() && performance.now() < deadline) {
      const snapshot = await this.inventory.read();
      const evidence = this.inspectInitialPage(record, snapshot);
      const stages = evidence.stages.join(',');
      if (stages !== lastStages) {
        for (const stage of evidence.stages) this.reportStage?.(stage);
        lastStages = stages;
      }

      if (evidence.origin !== undefined && snapshot) {
        // A valid pair must survive a sampling interval. Use it here, without another awaited proof handoff.
        if (previous?.origin === evidence.origin && this.isCurrentInventory(previous.snapshot) &&
            this.browser.isLivePage(record.page) && this.browser.pageUrl(record.page.page) === evidence.origin &&
            performance.now() < deadline) {
          this.reportStage?.('initial-page-verified');
          if (evidence.needsNavigation) {
            this.reportStage?.('muse-navigation');
            await this.browser.navigate(record.page.page, evidence.origin);
          }
          return;
        }
        previous = { snapshot, origin: evidence.origin };
      } else {
        previous = undefined;
      }
      if (!this.isConnected()) break;
      await delay(Math.max(0, Math.min(WORKSPACE_POLL_MS, deadline - performance.now())));
    }
    if (!this.isConnected() && lastStages !== 'initial-page-control-lost') this.reportStage?.('initial-page-control-lost');
    throw new Error('Initial profile workspace did not settle');
  }

  private async resumePreparation(
    record: WorkPage<Page>, verifyMuse: (page: ProfilePage<Page>) => Promise<boolean>,
  ): Promise<Occupancy | undefined> {
    const { page } = record;
    if (this.busy || this.pages.get(page.profileId) !== record) return undefined;
    this.busy = true;
    try {
      let verified = await this.refresh();
      if (!verified || !this.canResumePreparation(record, verified)) throw new Error('Muse workspace is unverified');
      if (record.pendingPreparation !== 'verify') {
        const museVerified = await verifyMuse(page);
        if (!this.isCurrentMusePage(verified, page)) throw new Error('Muse workspace is no longer verified');
        if (!museVerified) return undefined;
        await this.completePreparation(record, verified);
        if (record.pendingPreparation === 'prepare') return undefined;
        record.pendingPreparation = 'prepare';
        // Preparation or closing the picker can change readiness on the same page.
        verified = await this.refresh();
        if (!verified || !this.isCurrentMusePage(verified, page) ||
            (record.pickerCloseUnconfirmed && !this.hasOnlyWorkWindow(verified, record))) {
          throw new Error('Prepared Muse workspace is unverified');
        }
      }
      record.pendingPreparation = 'prepare';
      this.reportStage?.('workspace-final-check');
      if (verified.picker) throw new Error('Startup picker remains');
      if (this.browser.focusPage && record.draftSafety?.isSafe()) {
        if (!this.hasOnlyWorkWindow(verified, record) || !this.isCurrentMusePage(verified, page)) return undefined;
        await this.browser.focusPage(page.page);
        verified = await this.refresh();
        if (!verified || !this.hasOnlyWorkWindow(verified, record) || !this.isCurrentMusePage(verified, page)) {
          return undefined;
        }
      }
      if (!await verifyMuse(page) || !record.draftSafety?.isSafe() || !this.isCurrentMusePage(verified, page)) {
        record.draftSafety = undefined;
        return undefined;
      }
      record.pendingPreparation = undefined;
      record.pickerCloseUnconfirmed = false;
      this.uncertainOpens.delete(page.profileId);
      return this.inventory.occupancy(verified);
    } finally {
      this.busy = false;
    }
  }

  private canResumePreparation(record: WorkPage<Page>, snapshot: WindowInventory): boolean {
    const canRetry = record.pickerCloseUnconfirmed ? this.hasOnlyWorkWindow(snapshot, record) : !!record.pendingPreparation;
    return canRetry && this.isCurrentMusePage(snapshot, record.page);
  }

  private isCurrentMusePage(snapshot: WindowInventory, page: ProfilePage<Page>): boolean {
    return this.isCurrentInventory(snapshot) && this.browser.isLivePage(page) && this.hasMusePage(snapshot, page);
  }

  private async completePreparation(record: WorkPage<Page>, initial: WindowInventory): Promise<void> {
    const { page } = record;
    let verified = initial;
    const stillCurrent = () => this.isCurrentMusePage(verified, page);
    if (!stillCurrent()) throw new Error('Muse workspace is unverified');
    this.reportStage?.('muse-draft-check');
    record.draftSafety = await this.prepareMuse(page, stillCurrent);
    if (!stillCurrent()) throw new Error('Muse workspace is no longer verified');
    if (!record.draftSafety || (verified.picker && !record.draftSafety.isSafe())) {
      record.pendingPreparation = 'prepare';
      return;
    }
    if (verified.picker) {
      record.pendingPreparation = 'prepare';
      verified = await this.closeStartupPicker(verified, record);
      if (!stillCurrent()) throw new Error('Muse workspace changed after picker close');
    }
    record.pendingPreparation = undefined;
  }

  private hasMusePage(inventory: WindowInventory, page: ProfilePage<Page>): boolean {
    const target = this.getPageTarget(inventory, page.targetId);
    return !!target && isMusePage(target.url) && target.url === this.browser.pageUrl(page.page);
  }

  private getPageTarget(inventory: WindowInventory | undefined, targetId: string) {
    return inventory?.targets.find(({ kind, id }) => kind === 'page' && id === targetId);
  }

  private hasOnlyWorkWindow(inventory: WindowInventory, work: WorkPage<Page>): boolean {
    return inventory.targets.length === 1 && inventory.windows.length === 1 && inventory.windows[0] === work.xWindow &&
      inventory.windowIds.get(work.page.targetId) === work.windowId && this.hasMusePage(inventory, work.page);
  }

  private async closeStartupPicker(inventory: WindowInventory, work: WorkPage<Page>): Promise<WindowInventory> {
    this.reportStage?.('picker-close-proof');
    const picker = this.browser.launchPicker;
    if (!picker || picker.xWindow === work.xWindow) throw new Error('Startup picker window is unproven');
    const authorize = () => picker.targetId === inventory.picker?.id && this.inventory.isStartupPicker(picker.targetId) &&
      inventory.targets.length === 2 && inventory.windows.includes(picker.xWindow) &&
      inventory.windows.includes(work.xWindow) && inventory.windowIds.get(work.page.targetId) === work.windowId &&
      this.hasMusePage(inventory, work.page) && this.browser.isLivePage(work.page) &&
      work.draftSafety?.isSafe() === true && this.isCurrentInventory(inventory);
    if (work.pickerCloseUnconfirmed || !authorize()) throw new Error('Startup picker changed');
    await this.browser.closePicker(picker.targetId, {
      targets: inventory.observedTargets, workWindowId: work.windowId, authorize,
      // Once sending starts, a lost reply permits observation, never a second close.
      markCloseAttempted: () => {
        work.pickerCloseUnconfirmed = true;
        this.reportStage?.('picker-close-attempted');
      },
      async refreshDraft() {
        if (!authorize()) throw new Error('Startup picker changed before draft check');
        await work.draftSafety?.refresh?.();
      },
    });
    this.reportStage?.('picker-close-confirmation');
    const current = await this.waitForWindowInventory(() => this.refresh(), (snapshot) =>
      this.hasOnlyWorkWindow(snapshot, work));
    if (!current) throw new Error('Startup picker close is unconfirmed');
    work.pickerCloseUnconfirmed = false;
    return current;
  }

  async close(): Promise<void> {
    if (!this.browser.guardedClose) throw new Error('Process-wide close is not enabled');
    if (this.busy || this.uncertainOpens.size) throw new Error('Browser has unresolved operations');
    this.busy = true;
    try {
      const snapshot = await this.refresh();
      if (!snapshot || !this.canClose(snapshot)) throw new Error('Browser close cannot be proven safe');
      await this.browser.guardedClose({
        targets: snapshot.targets,
        refreshDraft: async () => {
          for (const { page, draftSafety } of this.pages.values()) {
            if (!this.getPageTarget(snapshot, page.targetId)) continue;
            if (!this.isCurrentMusePage(snapshot, page)) throw new Error('Muse workspace changed before draft check');
            await draftSafety?.refresh?.();
          }
        },
        authorize: () => {
          if (!this.canClose(snapshot)) return false;
          this.stopping = true;
          return true;
        },
      });
    } finally {
      this.busy = false;
    }
  }

  private canClose(snapshot: WindowInventory): boolean {
    if (snapshot.picker) return false;
    for (const { page } of this.pages.values()) {
      if (this.getPageTarget(snapshot, page.targetId) && this.surface(page.profileId, snapshot).status !== 'present') {
        return false;
      }
    }
    return this.isCurrentInventory(snapshot);
  }
}
