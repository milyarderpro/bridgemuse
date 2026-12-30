import type { BrowserSession } from '../browser/browser-session.ts';
import type { BlockedProfile, ProfilePage } from '../browser/session-control.ts';
import type { openBridgeStore } from '../database/bridge-store.ts';
import type { ConversationRoute, Navigation, Principal } from '../database/conversation-routes.ts';
import type { Task } from '../database/tasks.ts';

type RecoveryStore = Pick<ReturnType<typeof openBridgeStore>, 'getTask' | 'getRoute' | 'readTaskRecoverySnapshot'>;
type RecoveryBrowser<Page> = Pick<BrowserSession<Page>,
  'hasBinding' | 'ensureReady' | 'recheckReadyPage' | 'captureManualLoginGuard'>;
type BoundNavigation = Exclude<Navigation, { kind: 'side'; binding: 'pending' }>;

export type TaskRecoveryResult<Page = unknown> = BlockedProfile
  | { status: 'blocked'; reason: 'side-route-pending' | 'route-changed' | 'route-binding-mismatch' }
  | {
      status: 'ready';
      route: ConversationRoute & { navigation: BoundNavigation };
      task: Task;
      actions: ReturnType<RecoveryStore['readTaskRecoverySnapshot']>['actions'];
      page: ProfilePage<Page>;
      isSameLoginEpoch: () => boolean;
    };

/** Use only a trusted adapter principal. Store access errors propagate; a ready plan is not an execution lease. */
export async function planTaskRecovery<Page>(
  { store, browser }: { store: RecoveryStore; browser: RecoveryBrowser<Page> },
  { principal, taskId }: { principal: Principal; taskId: string },
): Promise<TaskRecoveryResult<Page>> {
  const savedTask = store.getTask(principal, taskId);
  const savedRoute = store.getRoute(principal, savedTask.conversationId);
  if (savedRoute.navigation.kind === 'side' && savedRoute.navigation.binding === 'pending') {
    return { status: 'blocked', reason: 'side-route-pending' };
  }
  if (!browser.hasBinding(savedRoute.profileId, savedRoute.museAccountId)) {
    return { status: 'blocked', reason: 'route-binding-mismatch' };
  }

  const isSameLoginEpoch = browser.captureManualLoginGuard(savedRoute.profileId);
  const readiness = await browser.ensureReady(savedRoute.profileId);
  if (readiness.status === 'blocked') return readiness;
  if (!isSameLoginEpoch()) return { status: 'blocked', reason: 'manual-login-paused' };
  if (readiness.page.profileId !== savedRoute.profileId) return { status: 'blocked', reason: 'surface-unsafe' };

  // The initial readiness request may have been shared with other callers.
  const rechecked = await browser.recheckReadyPage(readiness.page);
  if (rechecked.status === 'blocked') return rechecked;
  if (!isSameLoginEpoch()) return { status: 'blocked', reason: 'manual-login-paused' };
  if (rechecked.page.profileId !== savedRoute.profileId || rechecked.page.page !== readiness.page.page ||
      rechecked.page.targetId !== readiness.page.targetId) return { status: 'blocked', reason: 'surface-unsafe' };

  const { task, route, actions } = store.readTaskRecoverySnapshot(principal, taskId);
  const navigation = matchNavigation(savedRoute.navigation, route.navigation);
  if (route.conversationId !== savedRoute.conversationId || route.profileId !== savedRoute.profileId ||
      route.museAccountId !== savedRoute.museAccountId || !navigation) {
    return { status: 'blocked', reason: 'route-changed' };
  }

  if (!isSameLoginEpoch()) return { status: 'blocked', reason: 'manual-login-paused' };
  return { status: 'ready', route: { ...route, navigation }, task, actions, page: rechecked.page, isSameLoginEpoch };
}

function matchNavigation(expected: BoundNavigation, current: Navigation): BoundNavigation | undefined {
  if (expected.kind === 'main') return current.kind === 'main' ? current : undefined;
  if (current.kind === 'side' && current.binding === 'permanent' && current.museThreadId === expected.museThreadId) {
    return current;
  }
  return undefined;
}
