import type { Page } from 'puppeteer-core';
import type { AccountBinding } from '../config/account-bindings.ts';
import { PROVISIONED_PROFILE_LABEL } from '../config/browser-profile-bindings.ts';
import { BrowserSession } from '../browser/browser-session.ts';
import { createLinuxBrowserControl } from '../browser/linux-browser-control.ts';
import type { WorkspaceStage } from '../browser/local-browser-platform.ts';
import type { Principal } from '../database/conversation-routes.ts';
import { planTaskRecovery } from '../recovery/task-recovery.ts';
import { observeMuse } from './muse-session.ts';
import { bindMainChat, prepareMainChat, WorkspaceBlocked, type MainChat, type SendProblem, type UiStatus } from './main-chat.ts';

type RecoveryStore = Parameters<typeof planTaskRecovery>[0]['store'];
export type ChatObserver = Pick<MainChat, 'read' | 'waitForChange'>;

export interface ManagedChat {
  prepare(): Promise<MainChat>;
  recover?(store: RecoveryStore, principal: Principal, taskId: string): Promise<ChatObserver>;
  disconnect(): Promise<void>;
}

interface PreflightWorkspace extends ManagedChat {
  prepare(): Promise<MainChat>;
  prepare(preflight: true): Promise<UiStatus>;
}

export function createManagedChat(binding: Readonly<AccountBinding>, alertOwner: () => Promise<void>,
  reportStage?: (stage: WorkspaceStage) => void, reportSendProblem?: (reason: SendProblem) => void): PreflightWorkspace {
  const { profileId } = binding;
  const control = createLinuxBrowserControl({
    profileIds: [profileId], profileNames: new Map([[profileId, PROVISIONED_PROFILE_LABEL]]), reportStage,
  });
  const session = new BrowserSession<Page>({ bindings: [binding], processControl: control, observeMuse, alertOwner });
  let startup: Promise<void> | undefined;
  let prepareCheckedPage: (() => Promise<MainChat>) | undefined;
  function prepare(): Promise<MainChat>;
  function prepare(preflight: true): Promise<UiStatus>;
  async function prepare(preflight = false): Promise<MainChat | UiStatus> {
    startup ??= control.start();
    await startup;
    if (!preflight) return prepareCheckedPage ? prepareCheckedPage() : prepareMainChat(session, binding, false, reportSendProblem);
    const checked = await prepareMainChat(session, binding, true, reportSendProblem);
    if (checked.status === 'ready') prepareCheckedPage = checked.prepare;
    return checked.status;
  }
  async function recover(store: RecoveryStore, principal: Principal, taskId: string): Promise<ChatObserver> {
    // A disconnected or restarted app has no proof that it owns a running browser.
    if (!startup) throw new Error('Recovery workspace not initialized');
    await startup;
    const browser = {
      hasBinding: session.hasBinding.bind(session),
      ensureReady: session.ensureExistingReady.bind(session),
      recheckReadyPage: session.recheckReadyPage.bind(session),
      captureManualLoginGuard: session.captureManualLoginGuard.bind(session),
    };
    const plan = await planTaskRecovery({ store, browser }, { principal, taskId });
    if (plan.status === 'blocked') {
      if (plan.reason === 'side-route-pending' || plan.reason === 'route-changed' || plan.reason === 'route-binding-mismatch') {
        throw new Error('Recovery route unverified');
      }
      throw new WorkspaceBlocked(plan.reason, 'Recovery workspace unavailable');
    }
    if (plan.route.navigation.kind !== 'main' || plan.route.profileId !== profileId) throw new Error('Recovery route mismatch');
    const { read, waitForChange } = bindMainChat(session, plan.page, plan.isSameLoginEpoch);
    return { read, waitForChange };
  }
  return { prepare, recover, disconnect: () => control.disconnect() };
}
