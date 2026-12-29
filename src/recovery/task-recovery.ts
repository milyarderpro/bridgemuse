import type { BrowserSession } from '../browser/browser-session.ts';
import type { BlockedProfile } from '../browser/session-control.ts';
import type { openBridgeStore } from '../database/bridge-store.ts';
import type { ConversationRoute, Navigation, Principal } from '../database/conversation-routes.ts';
import type { Task } from '../database/tasks.ts';
import { observeMuse } from '../muse/muse-identity.ts';

type RecoveryStore = Pick<ReturnType<typeof openBridgeStore>, 'getTask' | 'getRoute' | 'readTaskRecoverySnapshot'>;
type RecoveryPage = Parameters<typeof observeMuse>[0]['page'];
type RecoveryBrowser = Pick<BrowserSession<RecoveryPage>, 'ensureReady' | 'captureManualLoginGuard'>;
type BoundNavigation = Exclude<Navigation, { kind: 'side'; binding: 'pending' }>;

export type TaskRecoveryResult = BlockedProfile
  | { status: 'blocked'; reason: 'side-route-pending' | 'route-changed' }
  | {
      status: 'ready';
      route: ConversationRoute & { navigation: BoundNavigation };
      task: Task;
      actions: ReturnType<RecoveryStore['readTaskRecoverySnapshot']>['actions'];
    };

/** Use only a trusted adapter principal. Store access errors propagate; a ready plan is not an execution lease. */
export async function planTaskRecovery(
  { store, browser }: { store: RecoveryStore; browser: RecoveryBrowser },
  { principal, taskId }: { principal: Principal; taskId: string },
): Promise<TaskRecoveryResult> {
  const savedTask = store.getTask(principal, taskId);
  const savedRoute = store.getRoute(principal, savedTask.conversationId);
  if (savedRoute.navigation.kind === 'side' && savedRoute.navigation.binding === 'pending') {
    return { status: 'blocked', reason: 'side-route-pending' };
  }

  const isSameLoginEpoch = browser.captureManualLoginGuard(savedRoute.profileId);
  const readiness = await browser.ensureReady(savedRoute.profileId);
  if (readiness.status === 'blocked') return readiness;
  if (!isSameLoginEpoch()) return { status: 'blocked', reason: 'manual-login-paused' };
  if (readiness.page.profileId !== savedRoute.profileId) return { status: 'blocked', reason: 'surface-unsafe' };

  // BrowserSession verifies its own binding and returns a page, so check the account against the durable route.
  const muse = await observeMuse(readiness.page);
  if (!isSameLoginEpoch()) return { status: 'blocked', reason: 'manual-login-paused' };
  if (muse.status === 'login-required') return { status: 'blocked', reason: 'muse-login-required' };
  if (!('nativeAccountId' in muse)) return { status: 'blocked', reason: 'account-unverified' };
  if (muse.nativeAccountId !== savedRoute.museAccountId) return { status: 'blocked', reason: 'account-mismatch' };
  if (muse.status !== 'editor-ready') return { status: 'blocked', reason: 'editor-not-ready' };

  const { task, route, actions } = store.readTaskRecoverySnapshot(principal, taskId);
  const navigation = matchNavigation(savedRoute.navigation, route.navigation);
  if (route.conversationId !== savedRoute.conversationId || route.profileId !== savedRoute.profileId ||
      route.museAccountId !== savedRoute.museAccountId || !navigation) {
    return { status: 'blocked', reason: 'route-changed' };
  }

  if (!isSameLoginEpoch()) return { status: 'blocked', reason: 'manual-login-paused' };
  return { status: 'ready', route: { ...route, navigation }, task, actions };
}

function matchNavigation(expected: BoundNavigation, current: Navigation): BoundNavigation | undefined {
  if (expected.kind === 'main') return current.kind === 'main' ? current : undefined;
  if (current.kind === 'side' && current.binding === 'permanent' && current.museThreadId === expected.museThreadId) {
    return current;
  }
  return undefined;
}
