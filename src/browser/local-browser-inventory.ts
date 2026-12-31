import type { Occupancy } from './session-control.ts';

export interface WindowTarget {
  id: string;
  url: string;
  kind: 'page' | 'picker' | 'unknown';
}

export interface StartupPicker {
  targetId: string;
  xWindow: string;
}

export interface InventorySource {
  readonly launchPicker?: StartupPicker;
  targets(): readonly WindowTarget[];
  windows(): readonly string[] | undefined;
  windowId(targetId: string): Promise<number | undefined>;
  verifyTargets(targets: readonly WindowTarget[]): Promise<boolean>;
  onTargetChange(listener: () => void): void;
}

export interface WindowInventory {
  // Companions don't consume windows, but their observed identity still invalidates stale snapshots.
  targets: readonly WindowTarget[];
  observedTargets: readonly WindowTarget[];
  windows: readonly string[];
  // Only the exact startup picker can have a target ID without a CDP WindowID.
  windowIds: ReadonlyMap<string, number | undefined>;
  revision: number;
  picker?: WindowTarget;
}

export class LocalBrowserInventory {
  private readonly source: InventorySource;
  private revision = 0;
  private peakWindows = 0;
  private peakPages = 0;
  private startupPickerId?: string;
  private startupObserved = false;
  private pickerWasProven = false;

  constructor(source: InventorySource) {
    this.source = source;
    source.onTargetChange(() => {
      this.revision += 1;
      this.sample();
    });
    const startup = this.sample();
    const [target] = startup.targets;
    if (startup.targets.length === 1 && target.kind === 'picker' && target.id === source.launchPicker?.targetId &&
        startup.windows?.length === 1 && startup.windows[0] === source.launchPicker.xWindow) {
      this.startupPickerId = target.id;
    }
  }

  private sample() {
    const targets = this.source.targets();
    if (!targets.some(({ id, kind, url }) => id === this.startupPickerId && kind === 'picker' &&
        url === 'chrome://profile-picker/')) {
      this.startupPickerId = undefined;
    }
    const windows = this.source.windows();
    this.peakPages = Math.max(this.peakPages, targets.filter(({ kind }) => kind === 'page').length);
    if (windows) {
      this.peakWindows = Math.max(this.peakWindows, windows.length);
    }
    return { targets, windows };
  }

  isStartupPicker(id: string): boolean {
    return this.pickerWasProven && id === this.startupPickerId;
  }

  async read(): Promise<WindowInventory | undefined> {
    const firstRead = !this.startupObserved;
    this.startupObserved = true;
    const revision = this.revision;
    const { targets: observedTargets, windows } = this.sample();
    const targets = observedTargets.filter(({ kind }) => kind !== 'unknown');
    if (!windows || targets.length !== windows.length) return undefined;
    const [picker, extraPicker] = targets.filter(({ kind }) => kind === 'picker');
    const capturedPicker = this.source.launchPicker;
    if (extraPicker || (picker && (!capturedPicker || picker.id !== this.startupPickerId ||
        !windows.includes(capturedPicker.xWindow)))) return undefined;

    const windowIds = new Map<string, number | undefined>();
    const knownWindowIds = new Set<number>();
    const resolved = await Promise.all(targets.map(({ id }) => this.source.windowId(id)));
    for (const [index, windowId] of resolved.entries()) {
      const target = targets[index];
      if (windowIds.has(target.id)) return undefined;
      if (windowId === undefined) {
        // browser_ui can own an X11 window without exposing it through Browser.getWindowForTarget.
        if (target.kind !== 'picker' || targets.length > 2) return undefined;
      } else {
        if (knownWindowIds.has(windowId)) return undefined;
        knownWindowIds.add(windowId);
      }
      windowIds.set(target.id, windowId);
    }
    if (!await this.source.verifyTargets(observedTargets)) return undefined;
    const inventory = { revision, targets, observedTargets, windows, windowIds, picker };
    if (!this.isCurrent(inventory)) return undefined;
    // Only the first uninterrupted observation can establish startup provenance.
    if (picker && firstRead && revision === 0 && targets.length === 1) this.pickerWasProven = true;
    if (picker && !this.isStartupPicker(picker.id)) return undefined;
    return inventory;
  }

  isCurrent(inventory: WindowInventory): boolean {
    if (inventory.revision !== this.revision) return false;
    const windows = this.source.windows();
    return !!windows && windows.length === inventory.windows.length &&
      windows.every(window => inventory.windows.includes(window)) && this.sameTargets(inventory);
  }

  sameTargets(inventory: WindowInventory): boolean {
    const targets = this.source.targets();
    return inventory.revision === this.revision && targets.length === inventory.observedTargets.length && targets.every((target) =>
      inventory.observedTargets.some(({ id, kind, url }) => target.id === id && target.kind === kind && target.url === url));
  }

  occupancy(inventory?: WindowInventory): Occupancy {
    const pickerWindows = inventory?.picker ? 1 : 0;
    return {
      windows: inventory ? inventory.windows.length - pickerWindows : null,
      pages: inventory ? inventory.targets.length - pickerWindows : null,
      startupPickerWindows: inventory ? pickerWindows : null,
      peakWindows: this.peakWindows,
      peakPages: this.peakPages,
      peakStartupPickerWindows: this.pickerWasProven ? 1 : 0,
    };
  }
}
