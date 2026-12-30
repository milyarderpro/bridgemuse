import type { InventorySource, WindowTarget } from './local-browser-inventory.ts';
import type { BrowserProcessControl, ProfilePage, ProfileSdk } from './session-control.ts';

export const LOCAL_BROWSER_LOCATION = Object.freeze({
  display: ':90',
  xdgDataDir: '/home/admin/.config/muse-bridge-vnc/1browser',
});

export type LocalBrowserLocation = Parameters<BrowserProcessControl<unknown>['observe']>[0];

const INITIAL_PAGES = new Set([
  'about:blank', 'chrome://newtab/', 'chrome://new-tab-page/', 'chrome://one-browser-auth/',
]);
const NEW_TAB_URLS = new Set(['chrome://newtab/', 'chrome://new-tab-page/']);

export function isInitialProfileUrl(url: string): boolean {
  return INITIAL_PAGES.has(url);
}

export function isSameProfilePageUrl(left: string, right: string): boolean {
  return left === right || (NEW_TAB_URLS.has(left) && NEW_TAB_URLS.has(right));
}

export function isMusePage(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed?.origin === 'https://muse.ai' && parsed.protocol === 'https:' && !parsed.username && !parsed.password;
}

export interface ManagedBrowser<Page> extends InventorySource {
  sdk: ProfileSdk<Page>;
  ownership(): 'owned' | 'dead' | 'unknown';
  isConnected(): boolean;
  isLivePage(page: ProfilePage<Page>): boolean;
  pageUrl(page: Page): string;
  closePicker(targetId: string, proof: {
    targets: readonly WindowTarget[];
    workWindowId: number;
    refreshDraft?(): Promise<void>;
    authorize(): boolean;
    markCloseAttempted(): void;
  }): Promise<void>;
  navigate(page: Page, from: string): Promise<void>;
  focusPage?(page: Page): Promise<void>;
  waitForNormalClose?(): Promise<void>;
  disconnect?(): Promise<void>;
  closeNormally(): Promise<void>;
}

export interface LocalBrowserPlatform<Page> {
  directoryStatus(): 'free' | 'locked' | 'foreign' | 'unknown';
  launch(): Promise<ManagedBrowser<Page>>;
}

export interface DraftSafety {
  isSafe(): boolean;
  /** Remote pages may refresh their read-only proof before an observation or close. */
  refresh?(): Promise<void>;
}

export interface LocalBrowserOptions<Page> {
  profileIds: readonly string[];
  platform: LocalBrowserPlatform<Page>;
  reportStage?(stage: WorkspaceStage): void;
  /**
   * Verify the exact profile's Muse login (F01) and editor readiness before
   * returning a draft-safety proof. Return undefined if login or readiness
   * is unproven. Check stillCurrent before using the page, including after awaits. Never read draft
   * text or chat history here. The session controller repeats its own checks before use.
   */
  prepareMuse(page: ProfilePage<Page>, stillCurrent: () => boolean): Promise<DraftSafety | undefined>;
}

export type WorkspaceStage = 'sdk-open' | 'sdk-target-check' | 'window-attribution' | 'initial-page-check' |
  'muse-navigation' | 'muse-target-check' | 'muse-draft-check' | 'picker-close-proof' |
  'picker-close-attempted' | 'picker-close-confirmation' | 'workspace-final-check';
