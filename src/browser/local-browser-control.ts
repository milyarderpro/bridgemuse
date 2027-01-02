import { LOCAL_BROWSER_LOCATION } from './local-browser-platform.ts';
import type { LocalBrowserLocation, LocalBrowserOptions } from './local-browser-platform.ts';
import { OwnedBrowserGeneration } from './owned-browser-generation.ts';
import type { BrowserObservation, BrowserProcessControl, ExpectedProfile, ProfilePage } from './session-control.ts';

export type { LocalBrowserPlatform, ManagedBrowser } from './local-browser-platform.ts';
export type { WindowTarget } from './local-browser-inventory.ts';

function isLocalDesktop(location: LocalBrowserLocation): boolean {
  return location.display === LOCAL_BROWSER_LOCATION.display && location.xdgDataDir === LOCAL_BROWSER_LOCATION.xdgDataDir;
}

/** Opt-in control of one local process; constructing this object does not probe the desktop. */
export class LocalBrowserControl<Page> implements BrowserProcessControl<Page> {
  private readonly options: LocalBrowserOptions<Page>;
  private readonly profiles: ReadonlySet<string>;
  private generation?: OwnedBrowserGeneration<Page>;
  private reconnecting?: Promise<OwnedBrowserGeneration<Page>>;
  private hasHeldReconnect = false;
  private launchUnresolved = false;

  constructor(options: LocalBrowserOptions<Page>) {
    this.options = options;
    this.profiles = new Set(options.profileIds);
    if (this.profiles.size !== options.profileIds.length || !this.profiles.size ||
        options.profileIds.some((id) => !id || id.trim() !== id)) {
      throw new Error('Local browser requires exact unique profile IDs');
    }
  }

  async start(): Promise<void> {
    if (this.generation) throw new Error('Local browser was already started');
    if (await this.reconnectIfOccupied()) return;
    if (this.hasHeldReconnect) throw new Error('Prior occupied workspace cannot be replaced');
    await this.launch();
  }

  /** The service keeps a free directory cold until a workspace is needed. */
  async reconnectIfOccupied(): Promise<boolean> {
    if (!this.options.platform.reconnect) return false;
    if (this.generation || this.launchUnresolved) throw new Error('Local browser startup already attempted');
    const status = this.options.platform.directoryStatus();
    if (status === 'free') return false;
    if (status !== 'locked') {
      this.options.reportStage?.('startup-directory-unverified');
      throw new Error('Local browser directory status is unverified');
    }
    this.hasHeldReconnect = true;
    await this.reattach(this.options.platform.reconnect);
    return true;
  }

  /** Attaching verifies an existing process without launching it, so an unavailable connection can be tried again. */
  private reattach(reconnect: NonNullable<LocalBrowserOptions<Page>['platform']['reconnect']>) {
    return this.reconnecting ??= this.restoreGeneration(reconnect).finally(() => { this.reconnecting = undefined; });
  }

  private async restoreGeneration(reconnect: NonNullable<LocalBrowserOptions<Page>['platform']['reconnect']>) {
    const previous = this.generation;
    const { browser, page, workspace } = await reconnect();
    try {
      if (previous && !previous.matchesWorkspace(workspace)) throw new Error('Reconnect workspace identity changed');
      const generation = new OwnedBrowserGeneration(browser, this.profiles, this.options.prepareMuse, this.options.reportStage);
      await generation.restoreWorkspace(page, workspace);
      await previous?.disconnect();
      this.generation = generation;
      return generation;
    } catch (error) {
      await browser.disconnect?.();
      throw error;
    }
  }

  async observe(location: LocalBrowserLocation, profileId: string): Promise<BrowserObservation<Page>> {
    if (!isLocalDesktop(location) || !this.profiles.has(profileId) || this.launchUnresolved) {
      return { status: 'unknown' };
    }
    let generation = this.generation;
    if (!generation) {
      const status = this.options.platform.directoryStatus();
      return { status: status === 'free' ? 'unknown' : status };
    }
    const status = generation.status;
    if (status === 'dead') {
      const directory = this.options.platform.directoryStatus();
      return { status: 'owned-dead', processId: generation.id, directory: directory === 'foreign' ? 'locked' : directory };
    }
    if (status !== 'owned') return { status: 'unknown' };
    if (!generation.isConnected()) {
      const reconnect = this.options.platform.reconnect;
      if (!reconnect || this.options.platform.directoryStatus() !== 'locked') return { status: 'owned-disconnected' };
      try {
        generation = await this.reattach(reconnect);
      } catch {
        return { status: 'owned-disconnected' };
      }
    }
    const observed = await generation.observe(profileId);
    if (this.generation !== generation || this.launchUnresolved || !generation.isConnected()) {
      return { status: 'unknown' };
    }
    return { status: 'owned-connected', processId: generation.id, sdk: generation.sdk, ...observed };
  }

  isCurrent(location: LocalBrowserLocation, profileId: string, expected: ExpectedProfile<Page>): boolean {
    const generation = this.generation;
    return isLocalDesktop(location) && !this.launchUnresolved && generation?.id === expected.processId &&
      generation.sdk === expected.sdk && generation.isCurrent(profileId, expected.surface);
  }

  async checkBoundTarget(location: LocalBrowserLocation, profileId: string, expected: ExpectedProfile<Page>, writing: boolean) {
    const generation = this.generation;
    if (!isLocalDesktop(location) || this.launchUnresolved || generation?.id !== expected.processId ||
        generation.sdk !== expected.sdk) return;
    const current = await generation.checkBoundTarget(profileId, expected.surface, writing);
    if (current) return async () => await current() && this.generation === generation && !this.launchUnresolved;
  }

  async relaunchIfStillDead(location: LocalBrowserLocation, processId: string): Promise<void> {
    if (!isLocalDesktop(location) || this.generation?.id !== processId || this.generation.status !== 'dead') {
      throw new Error('No confirmed dead owned generation');
    }
    await this.launch();
  }

  /** Explicit graceful close only; an uncertain close never triggers a relaunch. */
  async close(verifyWorkspace?: (page: ProfilePage<Page>) => Promise<boolean>): Promise<void> {
    if (this.launchUnresolved || !this.generation) throw new Error('No confirmed local browser to close');
    await this.generation.close(verifyWorkspace);
  }

  async waitForNormalClose(): Promise<void> {
    if (this.launchUnresolved || !this.generation) throw new Error('No confirmed local browser to observe');
    await this.generation.waitForNormalClose();
  }

  /** Release automation control without closing the window or process. */
  async disconnect(): Promise<void> {
    // A caller releasing control must also release a connection that published while it was stopping.
    await this.reconnecting?.catch(() => undefined);
    await this.generation?.disconnect();
  }

  private async launch(): Promise<void> {
    this.options.reportStage?.('startup-launch');
    if (this.launchUnresolved || this.options.platform.directoryStatus() !== 'free') {
      throw new Error('Local browser data directory is not proven free');
    }
    this.launchUnresolved = true;
    const browser = await this.options.platform.launch();
    if (browser.ownership() !== 'owned' || !browser.isConnected()) {
      await browser.disconnect?.();
      throw new Error('Launched browser ownership or control is unproven');
    }
    this.generation = new OwnedBrowserGeneration(browser, this.profiles, this.options.prepareMuse, this.options.reportStage);
    this.launchUnresolved = false;
  }
}
