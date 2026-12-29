export interface ProfilePage<Page> {
  profileId: string;
  targetId: string;
  page: Page;
}

export interface ProfileSdk<Page> {
  authenticate(): Promise<'authenticated' | 'login-required'>;
  hasExactProfile(profileId: string): Promise<boolean>;
  openProfilePage(profileId: string): Promise<ProfilePage<Page>>;
}

export interface ProfileControlSdk<Page> extends Omit<ProfileSdk<Page>, 'openProfilePage'> {
  /** Returns undefined when an opened page is held for F01 verification; observe preparation-pending. */
  openProfilePage(profileId: string): Promise<ProfilePage<Page> | undefined>;
}

export type ProfileSurface<Page> =
  | { status: 'missing' }
  | { status: 'unsafe' }
  | {
      status: 'preparation-pending';
      /** Use a read-only F01/editor probe; publish only after the final probe and current draft-safety proof. */
      resumePreparation(verifyMuse: (page: ProfilePage<Page>) => Promise<boolean>): Promise<Occupancy | undefined>;
    }
  | { status: 'present'; page: ProfilePage<Page> };

export interface Occupancy {
  // Current work windows/pages exclude the startup picker. Null means control is unproven.
  windows: number | null;
  pages: number | null;
  startupPickerWindows: number | null;
  // Peaks are actual concurrent counts for the whole process, including startup and overlap.
  peakWindows: number;
  peakPages: number;
  peakStartupPickerWindows: number;
}

export type BrowserObservation<Page> =
  | {
      status: 'owned-connected';
      processId: string;
      sdk: ProfileControlSdk<Page>;
      surface: ProfileSurface<Page>;
      occupancy: Occupancy;
    }
  | { status: 'owned-dead'; processId: string; directory: 'free' | 'locked' | 'unknown' }
  | { status: 'owned-disconnected' | 'foreign' | 'locked' | 'unknown' };

export interface ExpectedProfile<Page> {
  processId: string;
  sdk: ProfileControlSdk<Page>;
  surface: Extract<ProfileSurface<Page>, { status: 'missing' | 'present' }>;
}

interface BrowserLocation {
  readonly display: ':90';
  readonly xdgDataDir: '/home/admin/.config/muse-bridge-vnc/1browser';
}

export interface BrowserProcessControl<Page> {
  /**
   * Prove ownership of the process and its directory before exposing SDK control. Use a generation
   * identity (not a reusable PID), one SDK adapter per control connection, and event-based peaks.
   * `present` requires a proven Bridge-owned window with one page for this exact profile. `missing`
   * requires affirmative absence of both. A confirmed first-open page awaiting Muse preparation
   * can be probed through `preparation-pending`; it is not usable. Report foreign surfaces,
   * residual windows, duplicate tabs or other unproven surfaces as `unsafe`.
   */
  observe(location: BrowserLocation, profileId: string): Promise<BrowserObservation<Page>>;
  /**
   * Synchronously check current ownership, generation, control connection and profile surface.
   * Prove the profile is still missing or still has the same safe page without the picker.
   * Return false if any fact is stale or unknown. Use current control and inventory state.
   */
  isCurrent(location: BrowserLocation, profileId: string, expected: ExpectedProfile<Page>): boolean;
  /** Atomically recheck the owned generation is dead and claim the free directory, or fail. */
  relaunchIfStillDead(location: BrowserLocation, processId: string): Promise<void>;
}

export interface MuseDocumentEvidence {
  startedAtMs: number;
  observedAtMs: number;
  /** A top-level navigation with a full network response, not a history/cache restore. */
  networkNavigation: boolean;
}

export type MuseReadiness = (
  | { status: 'editor-ready' | 'editor-not-ready'; nativeAccountId: unknown }
  | { status: 'login-required' | 'unavailable' }
) & { document?: MuseDocumentEvidence };

export interface OwnerAlert {
  profileId: string;
  reason: 'sdk-login-required' | 'muse-login-required' | 'account-unverified' | 'account-mismatch';
}

export interface BrowserSessionOptions<Page> {
  bindings: ReadonlyArray<{ profileId: string; museAccountId: string }>;
  processControl: BrowserProcessControl<Page>;
  /** Observe only login, the stable native ID and editor readiness; no chats or drafts. */
  observeMuse(page: ProfilePage<Page>, mode?: 'document-only'): Promise<MuseReadiness>;
  /** Delivery may continue after the caller stops waiting for it. */
  alertOwner(alert: OwnerAlert): Promise<void>;
}

export type BlockReason = OwnerAlert['reason'] | 'profile-unbound' | 'profile-unavailable' |
  'control-disconnected' | 'control-unavailable' | 'foreign-process' | 'directory-locked' |
  'ownership-unknown' | 'surface-unsafe' | 'open-uncertain' | 'relaunch-uncertain' | 'editor-not-ready' |
  'manual-login-paused';

export interface BlockedProfile {
  status: 'blocked';
  reason: BlockReason;
  ownerAlertFailed?: true;
}

export type ReadyResult<Page> = { status: 'ready'; page: ProfilePage<Page> } | BlockedProfile;
