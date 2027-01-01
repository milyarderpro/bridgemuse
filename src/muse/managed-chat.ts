import type { AccountBinding } from '../config/account-bindings.ts';
import { PROVISIONED_PROFILE_LABEL } from '../config/browser-profile-bindings.ts';
import { BrowserSession } from '../browser/browser-session.ts';
import type { BlockReason, BrowserProcessControl, BrowserSessionOptions, ProfilePage } from '../browser/session-control.ts';
import { createLinuxBrowserControl } from '../browser/linux-browser-control.ts';
import type { WorkspaceStage } from '../browser/local-browser-platform.ts';
import type { Principal } from '../database/conversation-routes.ts';
import type { openBridgeStore } from '../database/bridge-store.ts';
import { planTaskRecovery } from '../recovery/task-recovery.ts';
import { observeMuse } from './muse-session.ts';
import { bindMainChat, prepareMainChat, WorkspaceBlocked, type ChatPage, type ChatSnapshot, type HeldQuotedPrompt, type MainChat, type MessageIdentity, type SendProblem, type UiStatus } from './main-chat.ts';

type RecoveryStore = Parameters<typeof planTaskRecovery>[0]['store'] & Pick<ReturnType<typeof openBridgeStore>, 'isGeneralSlotReleased'>;
export type ChatObserver = Pick<MainChat, 'read' | 'readReady' | 'proveHeldTranscript' | 'readConversation' | 'waitForChange' | 'targetId'> & {
  /** Supply an identity only after matching the confirmed checkpoint to the durable requester row. */
  resume?(text: string, confirmedOutgoing?: MessageIdentity): Promise<ChatObserver & Pick<MainChat, 'baseline'>>;
  readHeldQuotedPrompt?(proof: HeldQuotedPrompt): Promise<ChatSnapshot | undefined>;
};

export interface ManagedChat {
  prepare(): Promise<MainChat>;
  recover?(store: RecoveryStore, principal: Principal, taskId: string, openIfCold?: true): Promise<ChatObserver>;
  hasWorkspace?(): boolean;
  recheckManualLogin?(signal: AbortSignal): Promise<'ready' | BlockReason>;
  disconnect(): Promise<void>;
}

interface PreflightWorkspace extends ManagedChat {
  prepare(): Promise<MainChat>;
  prepare(preflight: true): Promise<UiStatus>;
  closePreflight?(): Promise<void>;
  reconnectAtStartup?(): Promise<void>;
}

export function createManagedChat(binding: Readonly<AccountBinding>, alertOwner: () => Promise<void>,
  reportStage?: (stage: WorkspaceStage) => void, reportSendProblem?: (reason: SendProblem) => void,
  checkOnly = false): PreflightWorkspace {
  const { profileId } = binding;
  const control = createLinuxBrowserControl({
    profileIds: [profileId], profileNames: new Map([[profileId, PROVISIONED_PROFILE_LABEL]]), reportStage,
    allowProcessClose: checkOnly, allowRestart: !checkOnly,
  });
  return bindManagedChat(binding, control, observeMuse, alertOwner, reportSendProblem, checkOnly, reportStage);
}

export function bindManagedChat(binding: Readonly<AccountBinding>, control: BrowserProcessControl<ChatPage> & {
  start(): Promise<void>;
  reconnectIfOccupied?(): Promise<boolean>;
  disconnect(): Promise<void>;
  close?(verifyWorkspace: (page: ProfilePage<ChatPage>) => Promise<boolean>): Promise<void>;
  waitForNormalClose?(): Promise<void>;
}, observeMuse: BrowserSessionOptions<ChatPage>['observeMuse'], alertOwner: () => Promise<void>,
  reportSendProblem?: (reason: SendProblem) => void, checkOnly = false,
  reportStage?: (stage: WorkspaceStage) => void): PreflightWorkspace {
  const { profileId } = binding;
  const session = new BrowserSession<ChatPage>({ bindings: [binding], processControl: control, observeMuse, alertOwner,
    allowRelaunch: !checkOnly });
  let startup: Promise<void> | undefined;
  let prepareCheckedPage: (() => Promise<MainChat>) | undefined;
  let verifyClose: ((page: ProfilePage<ChatPage>) => Promise<boolean>) | undefined;
  function prepare(): Promise<MainChat>;
  function prepare(preflight: true): Promise<UiStatus>;
  async function prepare(preflight = false): Promise<MainChat | UiStatus> {
    startup ??= control.start();
    await startup;
    if (!preflight) return prepareCheckedPage ? prepareCheckedPage() : prepareMainChat(session, binding, false, reportSendProblem);
    return checkWorkspace();
  }
  async function checkWorkspace(allowBusyObservation?: true): Promise<UiStatus> {
    verifyClose = undefined;
    const checked = await prepareMainChat(session, binding, true, reportSendProblem, reportStage, allowBusyObservation);
    if (checked.status === 'ready') {
      prepareCheckedPage = checked.prepare;
      if (checkOnly) verifyClose = checked.verifyClose;
    }
    return checked.status;
  }
  async function recover(store: RecoveryStore, principal: Principal, taskId: string, openIfCold?: true): Promise<ChatObserver> {
    // Cold observation is safe after a confirmed round trip. It never resubmits the prompt.
    const cold = !startup;
    if (cold && !openIfCold && !store.isGeneralSlotReleased(principal, taskId)) {
      const { actions } = store.readTaskRecoverySnapshot(principal, taskId);
      if (!actions.some(a => a.kind === 'delivery') || !actions.some(a => a.kind === 'prompt') ||
          actions.some(a => a.status !== 'confirmed')) throw new Error('Recovery workspace not initialized');
    }
    if (startup) await startup;
    const browser = {
      hasBinding: session.hasBinding.bind(session),
      async ensureReady(id: string) {
        if (!cold) return session.ensureExistingReady(id);
        startup ??= control.start();
        await startup;
        return session.ensureReady(id);
      },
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
    return bindMainChat(session, plan.page, plan.isSameLoginEpoch);
  }
  async function recheckManualLogin(signal: AbortSignal): Promise<'ready' | BlockReason> {
    if (!startup || signal.aborted) return 'manual-login-paused';
    await startup;
    const resumed = await session.resumeAfterManualLogin(profileId, { signal });
    if (resumed.status === 'blocked') return resumed.reason;
    if (signal.aborted) return 'manual-login-paused';
    // Replace the preflight closure: it carries the login epoch that just ended.
    prepareCheckedPage = bindMainChat(session, resumed.page, session.captureManualLoginGuard(profileId), reportSendProblem).prepare;
    return 'ready';
  }
  return { prepare, recover, recheckManualLogin, hasWorkspace: () => startup !== undefined, disconnect: () => control.disconnect(),
    reconnectAtStartup: control.reconnectIfOccupied && !checkOnly ? async () => {
      if (startup) throw new Error('Workspace already initialized');
      if (!await control.reconnectIfOccupied?.()) return;
      startup = Promise.resolve();
      reportStage?.('startup-reconnect-main');
      if (await checkWorkspace(true) !== 'ready') {
        reportStage?.('startup-reconnect-main');
        throw new Error('Restart main chat is unverified');
      }
      // Recheck the held target and draft after the DOM probe, before recovery or polling can run.
      const ready = await session.ensureExistingReady(profileId);
      if (ready.status !== 'ready') {
        reportStage?.(`preflight-browser-${ready.reason}`);
        throw new WorkspaceBlocked(ready.reason, 'Restart workspace changed');
      }
      reportStage?.('startup-reconnect-verified');
    } : undefined,
    closePreflight: checkOnly ? async () => {
      if (!verifyClose || !control.close || !control.waitForNormalClose) throw new Error('Guarded close unavailable');
      await control.close(verifyClose);
      await control.waitForNormalClose();
    } : undefined,
  };
}
