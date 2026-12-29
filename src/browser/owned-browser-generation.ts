import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { LocalBrowserInventory } from './local-browser-inventory.ts';
import type { WindowInventory, WindowTarget } from './local-browser-inventory.ts';
import type { LocalBrowserOptions, ManagedBrowser } from './local-browser-platform.ts';
import { isInitialProfileUrl, isMusePage, isSameProfilePageUrl } from './local-browser-platform.ts';
import type { ExpectedProfile, Occupancy, ProfileControlSdk, ProfilePage, ProfileSurface } from './session-control.ts';

const WORKSPACE_SETTLE_TIMEOUT_MS = 6_000;
const WORKSPACE_POLL_MS = 100;

export interface ProcessCloseProof {
  targets: readonly WindowTarget[];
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
  draftIsSafe?: () => boolean;
  pendingPreparation?: 'prepare' | 'verify';
  pickerCloseUnconfirmed?: boolean;
}

export class OwnedBrowserGeneration<Page> {
  readonly id = randomUUID();
  readonly sdk: ProfileControlSdk<Page>;
  private readonly browser: CloseCapableBrowser<Page>;
  private readonly inventory: LocalBrowserInventory;
  private readonly profiles: ReadonlySet<string>;
  private readonly prepareMuse: LocalBrowserOptions<Page>['prepareMuse'];
  private readonly pages = new Map<string, WorkPage<Page>>();
  private readonly uncertainOpens = new Set<string>();
  private snapshot?: WindowInventory;
  private pickerId?: string;
  private startupObserved = false;
  private busy = false;
  private stopping = false;

  constructor(browser: ManagedBrowser<Page>, profiles: ReadonlySet<string>, prepare: LocalBrowserOptions<Page>['prepareMuse']) {
    this.browser = browser;
    this.inventory = new LocalBrowserInventory(browser);
    this.profiles = profiles;
    this.prepareMuse = prepare;
    this.sdk = {
      authenticate: () => {
        this.assertConnected();
        return browser.sdk.authenticate();
      },
      hasExactProfile: async (profileId) => {
        this.assertConnected();
        return profiles.has(profileId) && await browser.sdk.hasExactProfile(profileId);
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

  private assertConnected(): void {
    if (!this.isConnected()) throw new Error('Owned browser control is unavailable');
  }

  async observe(profileId: string) {
    const snapshot = await this.refresh();
    // During an open, inventory may contain an unacknowledged target. Do not expose it as owned.
    const surface = !this.busy && snapshot ? this.surface(profileId, snapshot) : { status: 'unsafe' } satisfies ProfileSurface<Page>;
    return { surface, occupancy: this.inventory.occupancy(snapshot) };
  }

  isCurrent(profileId: string, expected: ExpectedProfile<Page>['surface']): boolean {
    const snapshot = this.snapshot;
    if (this.busy || !snapshot || !this.isCurrentInventory(snapshot)) return false;
    const current = this.surface(profileId, snapshot);
    return expected.status === 'missing' ? current.status === 'missing' :
      current.status === 'present' && current.page === expected.page && this.pickerCount(snapshot) === 0;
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
    if (!isMusePage(target.url) || !this.browser.isLivePage(record.page) || !record.draftIsSafe?.()) {
      return { status: 'unsafe' };
    }
    return { status: 'present', page: record.page };
  }

  private pickerCount(snapshot: WindowInventory): number {
    return snapshot.targets.filter(({ kind }) => kind === 'picker').length;
  }

  private isCurrentInventory(snapshot: WindowInventory): boolean {
    return this.isConnected() && this.inventory.isCurrent(snapshot);
  }

  private async refresh(): Promise<WindowInventory | undefined> {
    if (!this.isConnected()) return undefined;
    const isFirstObservation = !this.startupObserved;
    this.startupObserved = true;
    const snapshot = await this.inventory.read();
    if (!snapshot || !this.isConnected()) {
      this.snapshot = undefined;
      return undefined;
    }
    if (!this.hasKnownTargets(snapshot, isFirstObservation)) {
      this.snapshot = undefined;
      return undefined;
    }
    this.snapshot = snapshot;
    return snapshot;
  }

  private hasKnownTargets(snapshot: WindowInventory, isFirstObservation: boolean): boolean {
    const pickers = snapshot.targets.filter(({ kind }) => kind === 'picker');
    if (pickers.length > 1) return false;
    const [picker] = pickers;
    if (picker) {
      if (isFirstObservation && this.inventory.confirmStartingPicker(snapshot, picker.id)) this.pickerId = picker.id;
      if (picker.id !== this.pickerId || !this.inventory.isStartupPicker(picker.id)) return false;
    }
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
      const page = await this.browser.sdk.openProfilePage(profileId);
      if (page.profileId !== profileId || !page.targetId || !this.browser.isLivePage(page) ||
          [...this.pages.values()].some((record) => record.page.targetId === page.targetId)) {
        throw new Error('SDK did not prove the requested profile target');
      }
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
    const initial = await this.waitForWindowInventory(() => this.refresh(), (snapshot) =>
      !!this.getPageTarget(snapshot, page.targetId));
    const origin = this.browser.pageUrl(page.page);
    const targetUrl = this.getPageTarget(initial, page.targetId)?.url;
    if (!initial || !this.isCurrentInventory(initial) || !this.browser.isLivePage(page) || !targetUrl ||
        !isSameProfilePageUrl(origin, targetUrl) ||
        (!isInitialProfileUrl(origin) && !isMusePage(origin))) {
      throw new Error('Unknown initial profile workspace');
    }
    if (isInitialProfileUrl(origin)) await this.browser.navigate(page.page, origin);
    const verified = await this.waitForWindowInventory(() => this.refresh(), (snapshot) =>
      this.hasMusePage(snapshot, page));
    if (!verified) throw new Error('Muse workspace is unverified');
    await this.completePreparation(record, verified);
  }

  private async resumePreparation(
    record: WorkPage<Page>, verifyMuse: (page: ProfilePage<Page>) => Promise<boolean>,
  ): Promise<Occupancy | undefined> {
    const { page } = record;
    if (this.busy || this.pages.get(page.profileId) !== record) return undefined;
    this.busy = true;
    try {
      const verified = await this.refresh();
      if (!verified || !this.canResumePreparation(record, verified)) throw new Error('Muse workspace is unverified');
      if (record.pendingPreparation === 'verify') return await this.verifyPreparedPage(record, verifyMuse);
      const museVerified = await verifyMuse(page);
      if (!this.isCurrentMusePage(verified, page)) throw new Error('Muse workspace is no longer verified');
      if (!museVerified) return undefined;
      await this.completePreparation(record, verified);
      if (record.pendingPreparation === 'prepare') return undefined;
      return await this.verifyPreparedPage(record, verifyMuse);
    } finally {
      this.busy = false;
    }
  }

  private canResumePreparation(record: WorkPage<Page>, snapshot: WindowInventory): boolean {
    const canRetry = record.pickerCloseUnconfirmed ? this.hasOnlyWorkWindow(snapshot, record) : !!record.pendingPreparation;
    return canRetry && this.isCurrentMusePage(snapshot, record.page);
  }

  private async verifyPreparedPage(
    record: WorkPage<Page>, verifyMuse: (page: ProfilePage<Page>) => Promise<boolean>,
  ): Promise<Occupancy | undefined> {
    // A confirmed picker close can be followed by an account change on the same page.
    record.pendingPreparation = 'prepare';
    const { page } = record;
    const snapshot = await this.refresh();
    if (!snapshot || this.pickerCount(snapshot) !== 0 || !this.isCurrentMusePage(snapshot, page) ||
        (record.pickerCloseUnconfirmed && !this.hasOnlyWorkWindow(snapshot, record))) {
      throw new Error('Prepared Muse workspace is unverified');
    }
    const museVerified = await verifyMuse(page);
    if (!museVerified || !record.draftIsSafe?.() || !this.isCurrentMusePage(snapshot, page)) {
      record.draftIsSafe = undefined;
      return undefined;
    }
    record.pendingPreparation = undefined;
    record.pickerCloseUnconfirmed = false;
    this.uncertainOpens.delete(page.profileId);
    return this.inventory.occupancy(snapshot);
  }

  private isCurrentMusePage(snapshot: WindowInventory, page: ProfilePage<Page>): boolean {
    return this.isCurrentInventory(snapshot) && this.browser.isLivePage(page) && this.hasMusePage(snapshot, page);
  }

  private async completePreparation(record: WorkPage<Page>, initial: WindowInventory): Promise<void> {
    const { page } = record;
    let verified = initial;
    const stillCurrent = () => this.isCurrentMusePage(verified, page);
    if (!stillCurrent()) throw new Error('Muse workspace is unverified');
    record.draftIsSafe = await this.prepareMuse(page, stillCurrent);
    if (!stillCurrent()) throw new Error('Muse workspace is no longer verified');
    const picker = this.browser.launchPicker;
    const hasPicker = picker && verified.targets.some(({ id, kind }) => id === picker.targetId && kind === 'picker');
    record.pendingPreparation = !record.draftIsSafe || (!!hasPicker && !record.draftIsSafe()) ? 'prepare' : undefined;
    if (record.pendingPreparation) return;
    if (hasPicker) {
      verified = await this.closeStartupPicker(verified, record);
      if (!stillCurrent()) throw new Error('Muse workspace changed after picker close');
    }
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
    const picker = this.browser.launchPicker;
    if (!picker || picker.xWindow === work.xWindow) throw new Error('Startup picker window is unproven');
    const authorize = () => picker.targetId === this.pickerId && this.inventory.isStartupPicker(picker.targetId) &&
      inventory.targets.length === 2 && inventory.windows.includes(picker.xWindow) &&
      inventory.windows.includes(work.xWindow) && inventory.windowIds.get(work.page.targetId) === work.windowId &&
      this.hasMusePage(inventory, work.page) && this.browser.isLivePage(work.page) &&
      work.draftIsSafe?.() === true && this.isCurrentInventory(inventory);
    if (work.pickerCloseUnconfirmed || !authorize()) throw new Error('Startup picker changed');
    // A lost reply permits observation of the result, never another close attempt.
    work.pickerCloseUnconfirmed = true;
    await this.browser.closePicker(picker.targetId, {
      targets: inventory.observedTargets, workWindowId: work.windowId, authorize,
    });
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
    if (this.pickerCount(snapshot) !== 0) return false;
    for (const { page } of this.pages.values()) {
      if (this.getPageTarget(snapshot, page.targetId) && this.surface(page.profileId, snapshot).status !== 'present') {
        return false;
      }
    }
    return this.isCurrentInventory(snapshot);
  }
}
