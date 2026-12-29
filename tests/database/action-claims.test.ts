import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { openBridgeStore } from '../../src/database/bridge-store.ts';
import { agent, databaseFile, owner, prompt, trustedAccess } from './fixtures.ts';

test('parallel workers on separate connections grant exactly one execution claim', async (context) => {
  const path = databaseFile(context);
  using store = openBridgeStore(path, trustedAccess());
  store.saveRoute(owner(), { conversationId: 'side', profileId: 'profile-a', title: '' });
  store.enqueueTask(owner(), prompt('one'));
  const shared = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const workerSource = `
    const { workerData, parentPort } = require('node:worker_threads');
    async function run() {
      const { openBridgeStore } = await import(workerData.storeUrl);
      const { owner, trustedAccess } = await import(workerData.fixtureUrl);
      const database = openBridgeStore(workerData.path, trustedAccess());
      try {
        const barrier = new Int32Array(workerData.shared);
        if (Atomics.add(barrier, 0, 1) === 0 && Atomics.wait(barrier, 0, 1, 5000) === 'timed-out') {
          throw new Error('Worker start barrier timed out');
        }
        Atomics.notify(barrier, 0);
        const result = database.claimAction(owner(), { kind: 'create', taskId: 'one' }, workerData.holder);
        parentPort.postMessage({ won: result.won, actionId: result.action.actionId });
      } finally {
        database.close();
      }
    }
    run().catch((error) => { throw error; });
  `;
  const claims = await Promise.all(['a', 'b'].map((holder) => new Promise<unknown>((resolve, reject) => {
    const worker = new Worker(workerSource, { eval: true, workerData: {
      path, shared, holder, storeUrl: new URL('../../src/database/bridge-store.ts', import.meta.url).href,
      fixtureUrl: new URL('./fixtures.ts', import.meta.url).href,
    } });
    let result: unknown;
    worker.on('message', (message: unknown) => { result = message; });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code === 0 && result !== undefined) resolve(result);
      else reject(new Error(`Claim worker exited with code ${code}`));
    });
  })));
  const [first, second] = claims;
  assert.ok(first && typeof first === 'object' && 'won' in first && 'actionId' in first);
  assert.deepEqual(second, { won: !first.won, actionId: first.actionId });
});

test('two connections compete for one creation and one prompt; restart cannot replay either', (context) => {
  const path = databaseFile(context);
  using first = openBridgeStore(path, trustedAccess());
  using second = openBridgeStore(path, trustedAccess());
  const requester = owner();
  const route = { conversationId: 'side', profileId: 'profile-a', title: 'Same' };
  first.saveRoute(requester, route);
  const create = { kind: 'create', taskId: 'one' } satisfies Parameters<typeof first.claimAction>[1];
  const send = { kind: 'prompt', taskId: 'one' } satisfies Parameters<typeof first.claimAction>[1];
  assert.throws(() => first.claimAction(requester, create, 'a'), /denied/);
  first.enqueueTask(requester, prompt('one'));
  second.enqueueTask(requester, prompt('two'));
  assert.throws(() => first.claimAction(requester, send, 'a'), /conflict/);
  assert.throws(() => second.claimAction(requester, { kind: 'create', taskId: 'two' }, 'b'), /conflict/);
  const creation = first.claimAction(requester, create, 'a');
  assert.ok(creation.won);
  assert.equal(second.claimAction(requester, create, 'b').won, false);
  second.recordOutcome(requester, creation.action.actionId, creation.claimToken, 'confirmed');
  const sending = second.claimAction(requester, send, 'b');
  assert.ok(sending.won);
  assert.equal(first.claimAction(requester, send, 'a').won, false);
  assert.throws(() => first.recordOutcome(requester, sending.action.actionId, 'a', 'confirmed'), /conflict/);
  first.close();
  second.close();

  using resumed = openBridgeStore(path, trustedAccess());
  assert.equal(resumed.claimAction(requester, create, 'c').won, false);
  assert.equal(resumed.claimAction(requester, send, 'c').won, false);
  assert.throws(() => resumed.claimAction(requester, { kind: 'prompt', taskId: 'two' }, 'c'), /conflict/);
  resumed.reconcileAction(requester, sending.action.actionId, sending.action.attempt, 'uncertain', 'confirmation-unavailable');
  assert.equal(resumed.claimAction(requester, send, 'c').won, false);
  assert.throws(() => resumed.reconcileAction(agent('agent-x'), sending.action.actionId, 1, 'confirmed', 'observed'), /denied/);
  resumed.reconcileAction(requester, sending.action.actionId, 1, 'confirmed', 'observed');
  assert.equal(resumed.getTask(requester, 'one').status, 'running');
  assert.throws(() => resumed.claimAction(requester, { kind: 'prompt', taskId: 'two' }, 'c'), /conflict/);
  resumed.bindThread(requester, 'side', 'thread-a');
  assert.throws(() => resumed.finishTask(requester, 'one', 'completed'), /conflict/);
  resumed.saveMessage(requester, { taskId: 'one', museMessageId: 'result', role: 'muse', position: 0, version: 1, content: 'Done' });
  resumed.finishTask(requester, 'one', 'completed');
  assert.equal(resumed.claimAction(requester, { kind: 'prompt', taskId: 'two' }, 'c').won, true);
});

test('thread binding resists collisions, rebinding, main fallback and claim after linking', (context) => {
  const path = databaseFile(context);
  using store = openBridgeStore(path, trustedAccess());
  const requester = owner();
  const other = agent('agent-x');
  const main = owner('bot-a', { kind: 'main' });
  store.saveRoute(requester, { conversationId: 'side', profileId: 'profile-a', title: 'Same' });
  store.saveRoute(other, { conversationId: 'agent', profileId: 'profile-a', title: 'Same' });
  store.saveRoute(main, { conversationId: 'main', profileId: 'profile-a', title: 'Same' });
  store.bindThread(other, 'agent', 'thread-a');
  assert.throws(() => store.bindThread(requester, 'side', 'thread-a'), /conflict/);
  assert.throws(() => store.bindThread(requester, 'side', '  '), /Invalid/);
  assert.throws(() => store.bindThread(main, 'main', 'thread-b'), /conflict/);
  assert.throws(() => store.bindThread(other, 'agent', 'thread-b'), /conflict/);
  store.bindThread(requester, 'side', 'thread-b');
  assert.deepEqual(store.bindThread(requester, 'side', 'thread-b').navigation,
    { kind: 'side', binding: 'permanent', museThreadId: 'thread-b' });
  store.enqueueTask(requester, prompt('one'));
  assert.throws(() => store.claimAction(requester, { kind: 'create', taskId: 'one' }, 'worker'), /conflict/);
  assert.equal(store.claimAction(requester, { kind: 'prompt', taskId: 'one' }, 'worker').won, true);
  store.close();

  using restored = openBridgeStore(path, trustedAccess());
  assert.deepEqual(restored.findTelegramRoute(requester), {
    conversationId: 'side', profileId: 'profile-a', museAccountId: 'account-a', title: 'Same',
    navigation: { kind: 'side', binding: 'permanent', museThreadId: 'thread-b' },
  });
});

test('holds a prompt when the earlier creation is ambiguous even if the route was bound', (context) => {
  using store = openBridgeStore(databaseFile(context), trustedAccess());
  const principal = owner();
  store.saveRoute(principal, { conversationId: 'side', profileId: 'profile-a', title: '' });
  store.enqueueTask(principal, prompt('one'));
  const creation = store.claimAction(principal, { kind: 'create', taskId: 'one' }, 'worker');
  assert.ok(creation.won);
  store.recordOutcome(principal, creation.action.actionId, creation.claimToken, 'uncertain');
  store.bindThread(principal, 'side', 'native');
  assert.throws(() => store.claimAction(principal, { kind: 'prompt', taskId: 'one' }, 'worker'), /conflict/);
  store.reconcileAction(principal, creation.action.actionId, 1, 'confirmed', 'verified-thread');
  assert.equal(store.claimAction(principal, { kind: 'prompt', taskId: 'one' }, 'worker').won, true);
});
