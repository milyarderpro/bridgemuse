import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { BrowserSession } from '../../src/browser/browser-session.ts';
import type { BrowserSessionOptions, ProfileSdk } from '../../src/browser/session-control.ts';
import { compileAccountAccess, type AccountAccess } from '../../src/config/account-access.ts';
import { openBridgeStore } from '../../src/database/bridge-store.ts';
import type { Principal, TelegramPrincipal } from '../../src/database/conversation-routes.ts';
import { observeMuse, type MuseEvaluationRealm, type MuseWindow } from '../../src/muse/muse-identity.ts';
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
  const directory = mkdtempSync(join(import.meta.dirname, '../../storage/recovery-test-'));
  context.after(() => rmSync(directory, { recursive: true }));
  return join(directory, 'bridge.db');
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

function museDocument(viewerId: string, timing?: {
  startedAtMs: number; observedAtMs: number; type?: 'navigate' | 'back_forward'; transferSize?: number;
}): MuseWindow {
  const rows = [
    '0:{"t":{"t":{"c":"$Q1"}}}',
    '1:[["route",{"d":{"r":["$","div",null,{"children":[null,"$L2"]}]}}]]',
    '2:[null,null,"$L3"]',
    `3:["$","$L4",null,${JSON.stringify({ isAuthenticated: true, viewerId })}]`,
    '4:I[42,[],"$5"]',
    '5:"AuthContextProvider"',
  ].join('\n') + '\n';
  return {
    get top() { return this; },
    location: { origin: 'https://muse.ai' },
    ...(timing && { performance: {
      timeOrigin: timing.startedAtMs,
      now: () => timing.observedAtMs - timing.startedAtMs,
      getEntriesByType: () => [{
        type: timing.type ?? 'navigate', activationStart: 0, workerStart: 0,
        responseStatus: 200, transferSize: timing.transferSize ?? 1300, encodedBodySize: 1000,
      }],
    } }),
    document: {
      scripts: [{ textContent: `self.__next_f.push(${JSON.stringify([1, rows])});`, hasAttribute: () => false }],
      querySelectorAll: () => [{
        value: '', readOnly: false, matches: selector => selector === ':enabled', closest: () => null,
        checkVisibility: () => true, getBoundingClientRect: () => ({ width: 100, height: 20 }),
      }],
    },
  };
}

type EvaluationPage = Parameters<typeof observeMuse>[0]['page'];

function browserFixture({ sessionAccountId = museAccountId, readDocument = () => museDocument(sessionAccountId) }: {
  sessionAccountId?: string;
  readDocument?: () => MuseWindow | Promise<MuseWindow>;
} = {}) {
  const requestedProfiles: string[] = [];
  const alerts: unknown[] = [];
  const realm: MuseEvaluationRealm = {
    async evaluate(inspect, mode) { return inspect(mode, await readDocument()); },
  };
  const page: EvaluationPage = { mainFrame: () => ({ isolatedRealm: () => realm }) };
  const sdk: ProfileSdk<EvaluationPage> = {
    authenticate: async () => 'authenticated',
    hasExactProfile: async requestedProfileId => requestedProfileId === profileId,
    openProfilePage: async () => assert.fail('Existing profile page should be reused'),
  };
  const processControl: BrowserSessionOptions<EvaluationPage>['processControl'] = {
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
      return museDocument(museAccountId, { startedAtMs: 100, observedAtMs: 200 });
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
  await browser.pauseForManualLogin(profileId);
  releaseRead.resolve();
  assert.deepEqual(await recovery, { status: 'blocked', reason: 'manual-login-paused' });
  assert.equal(snapshotReads, 0);
});

test('manual login blocks recovery on the old Flight document even with its editor ready', async context => {
  using store = openBridgeStore(databasePath(context), access);
  persistTask(store);
  store.bindThread(topicOwner, conversationId, 'original-thread');
  const { browser, alerts } = browserFixture({
    readDocument: () => museDocument(museAccountId, { startedAtMs: 100, observedAtMs: 200 }),
  });
  const recover = () => planTaskRecovery({ store, browser }, { principal: topicOwner, taskId });
  assert.equal((await recover()).status, 'ready');
  await browser.pauseForManualLogin(profileId);
  assert.equal((await recover()).status, 'blocked');
  assert.deepEqual(await browser.resumeAfterManualLogin(profileId), { status: 'blocked', reason: 'account-unverified' });
  assert.deepEqual(await recover(), { status: 'blocked', reason: 'account-unverified' });
  assert.ok(alerts.length > 0);
  assert.ok(alerts.every(alert => JSON.stringify(alert) === JSON.stringify({ profileId, reason: 'account-unverified' })));
});

test('manual login permits recovery only with a fresh document for the fixed account', async context => {
  using store = openBridgeStore(databasePath(context), access);
  persistTask(store);
  store.bindThread(topicOwner, conversationId, 'original-thread');
  let document = museDocument(museAccountId, { startedAtMs: 100, observedAtMs: 200 });
  const { browser } = browserFixture({ readDocument: () => document });
  await browser.pauseForManualLogin(profileId);
  // The owner finished login in this document before resuming automation.
  document = museDocument(museAccountId, { startedAtMs: 210, observedAtMs: 240 });
  assert.equal((await browser.resumeAfterManualLogin(profileId)).status, 'ready');
  document = museDocument('999', { startedAtMs: 250, observedAtMs: 300 });
  assert.deepEqual(await browser.ensureReady(profileId), { status: 'blocked', reason: 'account-mismatch' });
  document = museDocument(museAccountId);
  assert.deepEqual(await browser.ensureReady(profileId), { status: 'blocked', reason: 'account-unverified' });
  document = museDocument(museAccountId, { startedAtMs: 310, observedAtMs: 340, type: 'back_forward' });
  assert.deepEqual(await browser.ensureReady(profileId), { status: 'blocked', reason: 'account-unverified' });
  document = museDocument(museAccountId, { startedAtMs: 350, observedAtMs: 370, transferSize: 0 });
  assert.deepEqual(await browser.ensureReady(profileId), { status: 'blocked', reason: 'account-unverified' });
  document = museDocument('', { startedAtMs: 375, observedAtMs: 390 });
  assert.deepEqual(await browser.ensureReady(profileId), { status: 'blocked', reason: 'account-unverified' });
  document = museDocument(museAccountId, { startedAtMs: 400, observedAtMs: 450 });
  assert.equal((await planTaskRecovery({ store, browser }, { principal: topicOwner, taskId })).status, 'ready');
  document = museDocument(museAccountId, { startedAtMs: 100, observedAtMs: 460 });
  assert.deepEqual(await browser.ensureReady(profileId), { status: 'blocked', reason: 'account-unverified' });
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
      return museDocument(museAccountId);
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

test('recovers main only when the ready profile also proves the persisted Muse account', async context => {
  using store = openBridgeStore(databasePath(context), access);
  const principal: TelegramPrincipal = { ...topicOwner, location: { kind: 'main' } };
  persistTask(store, principal);
  const { browser } = browserFixture({ sessionAccountId: '802' });

  assert.equal((await browser.ensureReady(profileId)).status, 'ready');
  assert.deepEqual(await planTaskRecovery({ store, browser }, { principal, taskId }), {
    status: 'blocked', reason: 'account-mismatch',
  });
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
      return museDocument(museAccountId);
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
      return museDocument(museAccountId);
    },
  });

  assert.deepEqual(await planTaskRecovery({ store, browser }, { principal: topicOwner, taskId }), {
    status: 'blocked', reason: 'route-changed',
  });
});

test('a changed account on the same target supersedes a shared readiness check during recovery', async context => {
  using store = openBridgeStore(databasePath(context), access);
  persistTask(store);
  store.bindThread(topicOwner, conversationId, 'original-thread');
  let observations = 0;
  const { browser } = browserFixture({
    readDocument() {
      observations += 1;
      return museDocument(observations === 1 ? museAccountId : '802');
    },
  });
  const concurrent = browser.ensureReady(profileId);
  const recovery = planTaskRecovery({ store, browser }, { principal: topicOwner, taskId });
  assert.equal((await concurrent).status, 'ready');
  assert.deepEqual(await recovery, { status: 'blocked', reason: 'account-mismatch' });
  assert.equal(observations, 2);
});

test('fails closed when identity becomes unavailable after session readiness', async context => {
  using store = openBridgeStore(databasePath(context), access);
  persistTask(store);
  store.bindThread(topicOwner, conversationId, 'original-thread');
  let hasObserved = false;
  const { browser } = browserFixture({
    readDocument() {
      if (hasObserved) throw new Error('Evaluation interrupted');
      hasObserved = true;
      return museDocument(museAccountId);
    },
  });

  assert.deepEqual(await planTaskRecovery({ store, browser }, { principal: topicOwner, taskId }), {
    status: 'blocked', reason: 'account-unverified',
  });
});
