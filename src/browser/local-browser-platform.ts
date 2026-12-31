import type { InventorySource, WindowTarget } from './local-browser-inventory.ts';
import type { BrowserProcessControl, ProfilePage, ProfileSdk } from './session-control.ts';
import type { BlockReason } from './session-control.ts';

export const LOCAL_BROWSER_LOCATION = Object.freeze({
  display: ':90',
  xdgDataDir: '/home/admin/.config/muse-bridge-vnc/1browser',
});

export type LocalBrowserLocation = Parameters<BrowserProcessControl<unknown>['observe']>[0];

const NEW_TAB_URLS = new Set(['chrome://newtab/', 'chrome://new-tab-page/']);
export const MUSE_HOME = 'https://muse.ai/?aymh_complete=1';
export const CHROMIUM_ERROR_URL = 'chrome-error://chromewebdata/';

export function isExactMuseMainUrl(url: string): boolean {
  return url === 'https://muse.ai/' || url === MUSE_HOME;
}

type InitialUrlKind = 'empty' | 'blank' | 'newtab' | 'auth' | 'muse' | 'foreign';

export function classifyInitialProfileUrl(url: string): InitialUrlKind {
  if (!url) return 'empty';
  if (url === 'about:blank') return 'blank';
  if (NEW_TAB_URLS.has(url)) return 'newtab';
  if (url === 'chrome://one-browser-auth/') return 'auth';
  return isMusePage(url) ? 'muse' : 'foreign';
}

export function isSameProfilePageUrl(left: string, right: string): boolean {
  return left === right || (NEW_TAB_URLS.has(left) && NEW_TAB_URLS.has(right));
}

export function isMusePage(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed?.origin === 'https://muse.ai' && parsed.protocol === 'https:' && !parsed.username && !parsed.password;
}

export interface ManagedBrowser<Page> extends InventorySource {
  rememberWorkspace?(workspace: WorkspaceIdentity): void;
  sdk: ProfileSdk<Page>;
  ownership(): 'owned' | 'dead' | 'unknown';
  isConnected(): boolean;
  isLivePage(page: ProfilePage<Page>): boolean;
  pageUrl(page: Page): string;
  retryMuseProxyError?(page: ProfilePage<Page>, proof: ProxyErrorRetryProof): Promise<boolean>;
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

export interface ProxyErrorRetryProof {
  url: string;
  targets: readonly WindowTarget[];
  workWindowId: number;
  authorize(): boolean;
  markAttempted(): void;
}

export interface LocalBrowserPlatform<Page> {
  directoryStatus(): 'free' | 'locked' | 'foreign' | 'unknown';
  launch(): Promise<ManagedBrowser<Page>>;
  reconnect?(): Promise<{ browser: ManagedBrowser<Page>; page: ProfilePage<Page>; workspace: WorkspaceIdentity }>;
}

export interface WorkspaceIdentity {
  profileId: string;
  targetId: string;
  windowId: number;
  xWindow: string;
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

export type MuseTargetProblem = 'control-lost' | 'no-inventory' | 'inventory-changed' |
  'target-changed' | 'window-changed' | 'url-unverified';

export type WorkspaceStage = 'startup-launch' | 'startup-child-identity' | 'startup-stderr-endpoint' |
  'startup-directory-unverified' | 'startup-provenance-capture' | 'startup-provenance-save' |
  'startup-reconnect-provenance' | 'startup-reconnect-process' | 'startup-reconnect-endpoint' |
  'startup-reconnect-connect' | 'startup-reconnect-desktop' | 'startup-reconnect-cdp' | 'startup-reconnect-sdk-auth' |
  'startup-reconnect-profile' | 'startup-reconnect-target' | 'startup-reconnect-muse' |
  'startup-reconnect-main' | 'startup-reconnect-verified' |
  'startup-singleton-lock' | 'startup-puppeteer-connect' | 'startup-cdp-session' | 'startup-sdk-client' |
  'startup-sdk-auth' | 'startup-sdk-login-required' | 'startup-inventory' | 'startup-inventory-verified' |
  'sdk-auth' | 'sdk-profile-check' | 'sdk-profile-verified' |
  'sdk-open' | 'sdk-target-check' | 'window-attribution' | 'initial-page-check' |
  'initial-page-control-lost' | 'initial-page-no-inventory' | 'initial-page-window-changed' |
  'initial-page-target-lost' | 'initial-page-inventory-changed' | 'initial-page-url-mismatch' |
  'initial-page-url-unallowed' | 'initial-page-settling' | 'initial-page-verified' |
  'muse-proxy-retry-check' | 'muse-proxy-retry-held' | 'muse-proxy-retry-attempted' |
  `initial-page-target-url-${InitialUrlKind}` | `initial-page-page-url-${InitialUrlKind}` |
  'muse-navigation' | 'muse-target-check' | 'muse-draft-check' | 'picker-close-proof' |
  `muse-target-${MuseTargetProblem}` | 'muse-target-deadline' | 'muse-target-reused' | 'muse-target-fresh' |
  'preflight-browser-readiness' | 'preflight-browser-ready' | 'preflight-dom-target-check' | 'preflight-dom-target-verified' |
  'preflight-dom-probe-unavailable' |
  `preflight-browser-${BlockReason}` | `preflight-dom-target-${BlockReason}` |
  'picker-close-attempted' | 'picker-close-confirmation' | 'workspace-final-check';
