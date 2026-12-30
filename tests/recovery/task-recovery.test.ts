import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { BrowserSession } from '../../src/browser/browser-session.ts';
import type { BrowserSessionOptions, ProfileSdk } from '../../src/browser/session-control.ts';
import { compileAccountAccess, type AccountAccess } from '../../src/config/account-access.ts';
import { openBridgeStore } from '../../src/database/bridge-store.ts';
import type { Principal, TelegramPrincipal } from '../../src/database/conversation-routes.ts';
import { observeMuse, type MuseEvaluationPage, type MuseWindow } from '../../src/muse/muse-session.ts';
import { planTaskRecovery } from '../../src/recovery/task-recovery.ts';

const profileId = 'fixture-profile';
const museAccountId = '801';
const conversationId = 'fixture-conversation';
const taskId = 'fixture-task';
const topicOwner: TelegramPrincipal = {
  kind: 'telegram', botId: '701', chatId: '601', senderUserId: '601', chatType: 'private',
  location: { kind: 'topic', telegramTopicId: '501' },
};
const access = compileAccountAccess({
  ownerTelegramUserId: topicOwner.senderUserId,
  bindings: [{ botId: topicOwner.botId, profileId, museAccountId }],
  agents: ['fixture-agent', 'other-agent'].map(agentId => ({ agentId, profileIds: [profileId] })),
});

function databasePath(context: TestContext): string {
  const directory = mkdtempDisposableSync(join(tmpdir(), 'bridgemuse-recovery-'));
  context.after(() => directory.remove());
  return join(directory.path, 'bridge.db');
}

type Store = ReturnType<typeof openBridgeStore>;

function persistTask(store: Store, principal: Principal = topicOwner) {
  store.saveRoute(principal, { conversationId, profileId, title: 'Fixture' });
  store.enqueueTask(principal, {
    taskId, conversationId, requestId: 'fixture-request', instruction: 'Synthetic instruction',
    inputCount: 0, mode: 'auto',
    ...(principal.kind === 'agent' ? {
      agentOrigin: { sessionId: 'original-session', notificationTarget: 'original-target' },
    } : {}),
  });
}

function museDocument(isAuthenticated: boolean | null = true, editorReady = true): MuseWindow {
  const props = isAuthenticated === null ? {} : { isAuthenticated };
  const rows = [
    '0:{"t":{"t":{"c":"$Q1"}}}',
    '1:[["route",{"d":{"r":["$","div",null,{"children":[null,"$L2"]}]}}]]',
    '2:[null,null,"$L3"]',
    `3:["$","$L4",null,${JSON.stringify(props)}]`,
    '4:I[42,[],"$5"]',
    '5:"AuthContextProvider"',
  ].join('\n') + '\n';
  return {
    get top() { return this; },
    location: { origin: 'https://muse.ai' },
    document: {
      scripts: [{ textContent: `self.__next_f.push(${JSON.stringify([1, rows])});`, hasAttribute: () => false }],
      querySelectorAll: () => editorReady ? [{
        value: '', readOnly: false, matches: selector => selector === ':enabled', closest: () => null,
        checkVisibility: () => true, getBoundingClientRect: () => ({ width: 100, height: 20 }),
      }] : [],
    },
  };
}

function browserFixture({ sessionAccountId = museAccountId, readDocument = () => museDocument() }: {
  sessionAccountId?: string;
  readDocument?: () => MuseWindow | Promise<MuseWindow>;
} = {}) {
  const requestedProfiles: string[] = [];
  const alerts: unknown[] = [];
  const page: MuseEvaluationPage = {
    async evaluate(inspect, mode) { return inspect(mode, await readDocument()); },
  };
  const sdk: ProfileSdk<MuseEvaluationPage> = {
    authenticate: async () => 'authenticated',
    hasExactProfile: async requestedProfileId => requestedProfileId === profileId,
    openProfilePage: async () => assert.fail('Existing profile page should be reused'),
  };
  const processControl: BrowserSessionOptions<MuseEvaluationPage>['processControl'] = {
    async observe(_location, requestedProfileId) {
      requestedProfiles.push(requestedProfileId);
      return {
        status: 'owned-connected', processId: 'fixture-process', sdk,
        surface: { status: 'present', page: { page, profileId, targetId: 'fixture-page' } },
        occupancy: { windows: 1, pages: 1, startupPickerWindows: 0, peakWindows: 1, peakPages: 1, peakStartupPickerWindows: 0 },
      };
    },
    isCurrent: () => true,
    relaunchIfStillDead: async () => assert.fail('Healthy fixture should not be relaunched'),
  };
  const browser = new BrowserSession({
    bindings: [{ profileId, museAccountId: sessionAccountId }], processControl, observeMuse,
    alertOwner: async alert => { alerts.push(alert); },
  });
  return { browser, requestedProfiles, alerts };
}

test('manual pause during recovery’s second Muse read blocks recovery before the snapshot', async context => {
  using store = openBridgeStore(databasePath(context), access);
  persistTask(store);
  store.bindThread(topicOwner, conversationId, 'original-thread');
  const secondRead = Promise.withResolvers<void>();
  const releaseRead = Promise.withResolvers<void>();
  let observations = 0;
  let snapshotReads = 0;
  const { browser } = browserFixture({
    async readDocument() {
      if (++observations === 2) {
        secondRead.resolve();
        await releaseRead.promise;
      }
      return museDocument();
    },
  });
  const recovery = planTaskRecovery({ browser, store: {
    ...store,
    readTaskRecoverySnapshot(principal, requestedTaskId) {
      snapshotReads += 1;
      return store.readTaskRecoverySnapshot(principal, requestedTaskId);
    },
  } }, { principal: topicOwner, taskId });

  await secondRead.promise;
  const paused = browser.pauseForManualLogin(profileId);
  const resumed = browser.resumeAfterManualLogin(profileId);
  releaseRead.resolve();
  await paused;
  assert.equal((await resumed).status, 'ready');
  assert.deepEqual(await recovery, { status: 'blocked', reason: 'manual-login-paused' });
  assert.equal(snapshotReads, 0);
});

test('recovery after manual login requires current Muse login and editor on the existing page', async context => {
  using store = openBridgeStore(databasePath(context), access);
  persistTask(store);
  store.bindThread(topicOwner, conversationId, 'original-thread');
  let document = museDocument(false);
  const { browser, alerts } = browserFixture({ readDocument: () => document });
  const recover = () => planTaskRecovery({ store, browser }, { principal: topicOwner, taskId });
  assert.deepEqual(await recover(), { status: 'blocked', reason: 'muse-login-required' });
  assert.deepEqual(alerts, [{ profileId, reason: 'muse-login-required' }]);
  document = museDocument(null);
  assert.deepEqual(await recover(), { status: 'blocked', reason: 'manual-login-paused' });
  assert.deepEqual(await browser.resumeAfterManualLogin(profileId), { status: 'blocked', reason: 'muse-login-unknown' });
  document = museDocument(true, false);
  assert.deepEqual(await browser.resumeAfterManualLogin(profileId), { status: 'blocked', reason: 'editor-not-ready' });
  document = museDocument();
  assert.equal((await browser.resumeAfterManualLogin(profileId)).status, 'ready');
  const recovery = await recover();
  assert.equal(recovery.status, 'ready');
  assert.equal(recovery.route.profileId, profileId);
  assert.equal(recovery.route.museAccountId, museAccountId);
  assert.deepEqual(recovery.route.navigation, { kind: 'side', binding: 'permanent', museThreadId: 'original-thread' });
});

test('recovers a permanent topic after reopen with the original destination, checkpoint and unresolved prompt', async context => {
  const path = databasePath(context);
  using setup = openBridgeStore(path, access);
  const threadId = 'original-thread';
  persistTask(setup);
  setup.bindThread(topicOwner, conversationId, threadId);
  const claim = setup.claimAction(topicOwner, { kind: 'prompt', taskId }, 'previous-worker');
  assert.ok(claim.won);
  setup.recordOutcome(topicOwner, claim.action.actionId, claim.claimToken, 'uncertain');
  const saved = setup.recordTaskCheckpoint(topicOwner, taskId, {
    checkpoint: 'before-confirmation', problemCode: 'confirmation-lost', expectedRevision: 0,
  });
  const actions = setup.listTaskActions(topicOwner, taskId);
  setup.close();
  using store = openBridgeStore(path, access);
  const { browser, requestedProfiles } = browserFixture();

  const recovery = await planTaskRecovery({ store, browser }, { principal: topicOwner, taskId });

  assert.equal(recovery.status, 'ready');
  assert.deepEqual(recovery.route.navigation, { kind: 'side', binding: 'permanent', museThreadId: threadId });
  assert.deepEqual(recovery.task, saved);
  assert.deepEqual(recovery.actions, actions);
  assert.equal(recovery.actions[0]?.status, 'uncertain');
  assert.deepEqual(recovery.task.destination, {
    kind: 'telegram', botId: topicOwner.botId, chatId: topicOwner.chatId, location: topicOwner.location,
  });
  assert.deepEqual(new Set(requestedProfiles), new Set([profileId]));
  assert.deepEqual(store.listTaskActions(topicOwner, taskId), actions);
  assert.deepEqual(store.getTask(topicOwner, taskId), saved);
});

test('returns one recovery snapshot when another worker claims a prompt and advances the checkpoint mid-read', async context => {
  const path = databasePath(context);
  // WAL lets the writer commit while the recovery reader still holds its snapshot.
  {
    using setup = new DatabaseSync(path);
    setup.exec('PRAGMA journal_mode = WAL');
  }
  using writer = openBridgeStore(path, access);
  persistTask(writer);
  const originalRoute = writer.bindThread(topicOwner, conversationId, 'original-thread');
  const original = writer.getTask(topicOwner, taskId);
  let writeOnAuthorization = false;
  using store = openBridgeStore(path, {
    ...access,
    resolveTelegramBinding(...args) {
      // getTask has selected its row by the time it authorizes the route.
      if (writeOnAuthorization) {
        writeOnAuthorization = false;
        const claim = writer.claimAction(topicOwner, { kind: 'prompt', taskId }, 'other-worker');
        assert.ok(claim.won);
        writer.recordTaskCheckpoint(topicOwner, taskId, {
          checkpoint: 'before-confirmation', problemCode: null, expectedRevision: original.checkpointRevision,
        });
      }
      return access.resolveTelegramBinding(...args);
    },
  });
  const { browser } = browserFixture({
    readDocument() {
      writeOnAuthorization = true;
      return museDocument();
    },
  });

  const recovery = await planTaskRecovery({ store, browser }, { principal: topicOwner, taskId });

  assert.equal(recovery.status, 'ready');
  assert.equal(writeOnAuthorization, false);
  assert.equal(store.getTask(topicOwner, taskId).checkpointRevision, original.checkpointRevision + 1);
  assert.equal(store.listTaskActions(topicOwner, taskId).length, 1);
  assert.deepEqual(recovery.task, original);
  assert.deepEqual(recovery.route, originalRoute);
  assert.deepEqual(recovery.actions, []);
});

test('rejects the wrong Telegram topic before observing the browser', async context => {
  using store = openBridgeStore(databasePath(context), access);
  persistTask(store);
  store.bindThread(topicOwner, conversationId, 'original-thread');
  const { browser, requestedProfiles } = browserFixture();
  const principal: TelegramPrincipal = { ...topicOwner, location: { kind: 'topic', telegramTopicId: '502' } };

  await assert.rejects(planTaskRecovery({ store, browser }, { principal, taskId }), /access denied/);
  assert.deepEqual(requestedProfiles, []);
});

test('rejects another agent with the same profile grant and preserves the original agent destination', async context => {
  using store = openBridgeStore(databasePath(context), access);
  const principal: Principal = { kind: 'agent', agentId: 'fixture-agent' };
  persistTask(store, principal);
  store.bindThread(principal, conversationId, 'agent-thread');
  const { browser, requestedProfiles } = browserFixture();

  await assert.rejects(planTaskRecovery({ store, browser }, {
    principal: { kind: 'agent', agentId: 'other-agent' }, taskId,
  }), /access denied/);
  assert.deepEqual(requestedProfiles, []);
  const recovery = await planTaskRecovery({ store, browser }, { principal, taskId });
  assert.equal(recovery.status, 'ready');
  assert.deepEqual(recovery.task.destination, {
    kind: 'agent', agentId: 'fixture-agent', sessionId: 'original-session', notificationTarget: 'original-target',
  });
});

test('holds a pending side route before browser readiness with no main fallback', async context => {
  using store = openBridgeStore(databasePath(context), access);
  persistTask(store);
  const claim = store.claimAction(topicOwner, { kind: 'create', taskId }, 'previous-worker');
  assert.ok(claim.won);
  const { browser, requestedProfiles } = browserFixture();

  assert.deepEqual(await planTaskRecovery({ store, browser }, { principal: topicOwner, taskId }), {
    status: 'blocked', reason: 'side-route-pending',
  });
  assert.deepEqual(requestedProfiles, []);
  assert.deepEqual(store.getAction(topicOwner, claim.action.actionId), claim.action);
});

test('recovers main only with the matching internal route binding', async context => {
  using store = openBridgeStore(databasePath(context), access);
  const principal: TelegramPrincipal = { ...topicOwner, location: { kind: 'main' } };
  persistTask(store, principal);
  const { browser, requestedProfiles } = browserFixture({ sessionAccountId: '802' });
  assert.deepEqual(await planTaskRecovery({ store, browser }, { principal, taskId }), {
    status: 'blocked', reason: 'route-binding-mismatch',
  });
  assert.deepEqual(requestedProfiles, []);
  const recovery = await planTaskRecovery({ store, browser: browserFixture().browser }, { principal, taskId });
  assert.equal(recovery.status, 'ready');
  assert.deepEqual(recovery.route.navigation, { kind: 'main' });
});

test('rechecks route authorization if the account binding is revoked during readiness', async context => {
  let isAuthorized = true;
  const policy: AccountAccess = {
    ...access,
    resolveTelegramBinding: (...args) => isAuthorized ? access.resolveTelegramBinding(...args) : undefined,
  };
  using store = openBridgeStore(databasePath(context), policy);
  persistTask(store);
  store.bindThread(topicOwner, conversationId, 'original-thread');
  const { browser } = browserFixture({
    readDocument() {
      isAuthorized = false;
      return museDocument();
    },
  });

  await assert.rejects(planTaskRecovery({ store, browser }, { principal: topicOwner, taskId }), /access denied/);
  assert.equal(isAuthorized, false);
  isAuthorized = true;
  assert.equal(store.readTaskRecoverySnapshot(topicOwner, taskId).task.taskId, taskId);
});

test('holds a changed permanent thread even when both route reads are authorized', async context => {
  const path = databasePath(context);
  using store = openBridgeStore(path, access);
  persistTask(store);
  store.bindThread(topicOwner, conversationId, 'original-thread');
  using writer = new DatabaseSync(path);
  let changed = false;
  const { browser } = browserFixture({
    readDocument() {
      // Permanent bindings are immutable through the store API. Simulate a database-side replacement.
      if (!changed) {
        writer.prepare('UPDATE conversations SET thread_id = ? WHERE conversation_id = ?')
          .run('replacement-thread', conversationId);
        changed = true;
      }
      return museDocument();
    },
  });

  assert.deepEqual(await planTaskRecovery({ store, browser }, { principal: topicOwner, taskId }), {
    status: 'blocked', reason: 'route-changed',
  });
});

test('logout on the same target supersedes a shared readiness check during recovery', async context => {
  using store = openBridgeStore(databasePath(context), access);
  persistTask(store);
  store.bindThread(topicOwner, conversationId, 'original-thread');
  let observations = 0;
  const { browser } = browserFixture({
    readDocument() {
      observations += 1;
      return museDocument(observations === 1);
    },
  });
  const concurrent = browser.ensureReady(profileId);
  const recovery = planTaskRecovery({ store, browser }, { principal: topicOwner, taskId });
  assert.equal((await concurrent).status, 'ready');
  assert.deepEqual(await recovery, { status: 'blocked', reason: 'muse-login-required' });
  assert.deepEqual(await browser.ensureReady(profileId), { status: 'blocked', reason: 'manual-login-paused' });
  assert.equal(observations, 2);
});

test('fails closed when login becomes unknown after session readiness', async context => {
  using store = openBridgeStore(databasePath(context), access);
  persistTask(store);
  store.bindThread(topicOwner, conversationId, 'original-thread');
  let hasObserved = false;
  const { browser } = browserFixture({
    readDocument() {
      if (hasObserved) throw new Error('Evaluation interrupted');
      hasObserved = true;
      return museDocument();
    },
  });

  assert.deepEqual(await planTaskRecovery({ store, browser }, { principal: topicOwner, taskId }), {
    status: 'blocked', reason: 'muse-login-unknown',
  });
});
