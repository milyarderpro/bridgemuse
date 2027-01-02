import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AbortController } from 'abort-controller';
import { runApp } from '../src/app.ts';
import { parseTelegramConfig } from '../src/config/telegram.ts';
import { openBridgeStore } from '../src/database/bridge-store.ts';
import { WorkspaceBlocked, type ChatMessage, type MainChat, type UiStatus } from '../src/muse/main-chat.ts';

const config = parseTelegramConfig(JSON.stringify({ token: '123:synthetic_secret', botId: '123',
  ownerTelegramUserId: '456', museAccountId: 'sample' }), 'sample-profile');
const notReady = '⚠️ Muse not ready. Silakan coba lagi nanti.';
const TEST_START_MS = 1_700_000_000_500;

function textUpdate(updateId: number, text: string) {
  return { update_id: updateId, message: { message_id: updateId + 10, date: Math.ceil(Date.now() / 1_000) + 2,
    from: { id: 456, first_name: 'Owner', is_bot: false },
    chat: { id: 456, type: 'private', first_name: 'Owner' }, text } } as const;
}

test('FT01: delayed identity and controller acquisition cannot make the first backlog fresh', async t => {
  let nowMs = TEST_START_MS;
  t.mock.method(Date, 'now', () => nowMs);
  using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-app-readiness-'));
  const stop = new AbortController();
  const releaseReconnect = Promise.withResolvers<void>();
  const notices: string[] = [];
  const reports: string[] = [];
  const update = (id: number, secondsAfterStart: number) => {
    const original = textUpdate(id, 'Synthetic freshness boundary.');
    return { ...original, message: { ...original.message, date: 1_700_000_000 + secondsAfterStart } };
  };
  let polls = 0;
  assert.equal(await runApp(stop.signal, {
    readConfig: () => config,
    openStore: (_, access) => openBridgeStore(join(directory.path, 'state.sqlite'), access),
    acquireController() {
      nowMs += 2_000;
      return { [Symbol.dispose]() {} };
    },
    workspace: () => ({
      async reconnectAtStartup() { await releaseReconnect.promise; },
      async prepare() { assert.fail('Pending workspace check must own admission'); },
      async disconnect() {},
    }),
    report: line => reports.push(line),
    transport: () => ({
      async getMe() { nowMs += 10_000; return { id: 123, is_bot: true }; },
      async getUpdates() {
        if (++polls === 1) {
          nowMs += 5_000;
          return [update(1, 5), update(2, 11), update(3, 12), update(4, 13), update(5, 14), update(5, 14)];
        }
        if (polls === 2) {
          nowMs += 25_000;
          return [update(6, 18), update(6, 18)];
        }
        stop.abort();
        releaseReconnect.resolve();
        return [];
      },
      async sendMessage(chatId, text) {
        assert.equal(chatId, '456');
        notices.push(text);
        return { message_id: 50 + notices.length, chat: { id: 456, type: 'private' } };
      },
    }),
  }), 0);
  assert.deepEqual(notices, [notReady, notReady]);
  assert.ok(reports.includes('messaging: prompt not sent (startup-workspace-check)'));
});

test('FT01: the verified bot replies once while the startup reconnect is pending and then fails', { timeout: 5_000 }, async t => {
  t.mock.method(Date, 'now', () => TEST_START_MS);
  using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-app-readiness-'));
  const stop = new AbortController();
  const releaseReconnect = Promise.withResolvers<void>();
  const reconnectFailed = Promise.withResolvers<void>();
  const notices: Array<{ chatId: string; text: string }> = [];
  const reports: string[] = [];
  const pending = textUpdate(1, 'Only test the offline response.');
  const foreign = { update_id: 2, message: { ...pending.message, message_id: 12,
    from: { ...pending.message.from, id: 789 }, chat: { ...pending.message.chat, id: 789 } } };
  const group = { update_id: 3, message: { ...pending.message, message_id: 13,
    chat: { id: -100, type: 'group' as const, title: 'Synthetic group' } } };
  let sentBatch = false;
  const result = await runApp(stop.signal, {
    readConfig: () => config,
    openStore: (_, access) => openBridgeStore(join(directory.path, 'state.sqlite'), access),
    report(line) {
      reports.push(line);
      if (line.includes('workspace (')) reconnectFailed.resolve();
    },
    workspace: () => ({
      async reconnectAtStartup() {
        await releaseReconnect.promise;
        throw new Error('synthetic endpoint must not appear in logs');
      },
      async prepare() { throw new WorkspaceBlocked('control-disconnected', 'Synthetic disconnect'); },
      async disconnect() {},
    }),
    transport: () => ({
      async getMe() { return { id: 123, is_bot: true }; },
      async getUpdates() {
        if (!sentBatch) {
          sentBatch = true;
          return [pending, pending, foreign, group];
        }
        releaseReconnect.resolve();
        await reconnectFailed.promise;
        stop.abort();
        return [];
      },
      async sendMessage(chatId, text) {
        notices.push({ chatId, text });
        return { message_id: 50, chat: { id: 456, type: 'private' } };
      },
    }),
  });
  assert.equal(result, 0);
  assert.deepEqual(notices, [{ chatId: '456', text: notReady }]);
  assert.deepEqual(reports.filter(line => line.includes('prompt not sent')), ['messaging: prompt not sent (startup-workspace-check)']);
  assert.ok(reports.some(line => line.includes('workspace (')));
  assert.ok(reports.every(line => !line.includes('synthetic endpoint')));
});

test('FT01: a restart ignores offline updates and does not replay the prior rejection', { timeout: 5_000 }, async t => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-app-readiness-'));
  let nowMs = TEST_START_MS;
  t.mock.method(Date, 'now', () => nowMs);
  const rejected = textUpdate(1, 'Rejected in the first run.');
  const notices: string[] = [];
  let preparations = 0;
  async function run(batch: ReturnType<typeof textUpdate>[]) {
    const stop = new AbortController();
    const notified = Promise.withResolvers<void>();
    let sentBatch = false;
    assert.equal(await runApp(stop.signal, {
      readConfig: () => config,
      openStore: (_, access) => openBridgeStore(join(directory.path, 'state.sqlite'), access),
      report() {},
      workspace: () => ({
        async prepare() {
          preparations++;
          throw new WorkspaceBlocked('control-disconnected', 'Synthetic disconnect');
        },
        async disconnect() {},
      }),
      transport: () => ({
        async getMe() { return { id: 123, is_bot: true }; },
        async getUpdates() {
          if (!sentBatch) {
            sentBatch = true;
            return batch;
          }
          await notified.promise;
          stop.abort();
          return [];
        },
        async sendMessage(chatId, text) {
          notices.push(text);
          notified.resolve();
          return { message_id: 50 + notices.length, chat: { id: Number(chatId), type: 'private' } };
        },
      }),
    }), 0);
  }
  await run([rejected, rejected]);
  nowMs += 60_000;
  const offline = textUpdate(2, 'Sent during downtime.');
  nowMs += 60_000;
  const fresh = textUpdate(3, offline.message.text);
  await run([rejected, offline, fresh, fresh]);
  assert.equal(preparations, 2);
  assert.deepEqual(notices, [notReady, notReady]);
});

test('FT01: only fresh private Owner edits get a correction hint, once per update across restart', { timeout: 5_000 }, async t => {
  t.mock.method(Date, 'now', () => TEST_START_MS);
  using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-app-readiness-'));
  const editTime = Math.ceil(Date.now() / 1_000) + 10;
  const original = textUpdate(5, 'Corrected synthetic text.');
  const edit = { update_id: 6, edited_message: { ...original.message, date: editTime - 100, edit_date: editTime } };
  const editedAgain = { ...edit, update_id: 7 };
  const foreignUser = { ...edit, update_id: 8, edited_message: { ...edit.edited_message,
    chat: { ...original.message.chat, id: 789 }, from: { ...original.message.from, id: 789 } } };
  const group = { update_id: 9, edited_message: { ...edit.edited_message,
    chat: { id: -100, type: 'group', title: 'Synthetic group' } as const } };
  const offlineEdit = { ...edit, update_id: 10, edited_message: { ...edit.edited_message, edit_date: editTime - 99 } };
  const notices: Array<{ chatId: string; text: string }> = [];
  async function run(batch: Array<typeof edit | typeof foreignUser | typeof group>) {
    const stop = new AbortController();
    let sentBatch = false;
    assert.equal(await runApp(stop.signal, {
      readConfig: () => config,
      openStore: (_, access) => openBridgeStore(join(directory.path, 'state.sqlite'), access),
      report() {},
      workspace: () => ({ async prepare() { assert.fail('An edit must not reach Muse'); }, async disconnect() {} }),
      transport: () => ({
        async getMe() { return { id: 123, is_bot: true }; },
        async getUpdates(options) {
          if (!sentBatch) {
            sentBatch = true;
            return options?.allowed_updates?.includes('edited_message') ? batch : [];
          }
          stop.abort();
          return [];
        },
        async sendMessage(chatId, text) {
          notices.push({ chatId, text });
          return { message_id: 50 + notices.length, chat: { id: Number(chatId), type: 'private' } };
        },
      }),
    }), 0);
  }
  await run([edit, edit]);
  await run([edit, editedAgain, foreignUser, group, offlineEdit]);
  assert.deepEqual(notices, [1, 2].map(() => ({ chatId: '456',
    text: 'Suntingan tidak diteruskan ke Muse. Kirim pesan baru untuk mengoreksi.' })));
});

test('FT01: a new message reaches the same Muse chat after reconnection and manual login without restarting the app',
  { timeout: 5_000 }, async t => {
    t.mock.method(Date, 'now', () => TEST_START_MS);
    using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-app-readiness-'));
    const stop = new AbortController();
    const disconnectNotice = Promise.withResolvers<void>();
    const loginNotice = Promise.withResolvers<void>();
    const answerSent = Promise.withResolvers<void>();
    const reconnected = Promise.withResolvers<void>();
    const notices: string[] = [];
    const submitted: ChatMessage[] = [];
    const answer = { id: 'synthetic-answer', turn: 'request-turn', role: 'assistant', text: 'Synthetic confirmation.' } as const;
    const disconnected = textUpdate(1, 'Do not queue this while disconnected.');
    const signedOut = textUpdate(2, 'Do not queue this while signed out.');
    const fresh = textUpdate(3, 'Fresh text after recovery.\n日本語');
    let readiness: 'disconnected' | 'logged-out' | 'logged-in' = 'disconnected';
    let isPaused = false;
    let nextBatch = 0;
    function prepare(): Promise<MainChat>;
    function prepare(preflight: true): Promise<UiStatus>;
    async function prepare(preflight = false): Promise<MainChat | UiStatus> {
      assert.equal(preflight, false);
      if (readiness === 'disconnected') throw new WorkspaceBlocked('control-disconnected', 'Synthetic disconnect');
      if (isPaused) throw new WorkspaceBlocked('manual-login-paused', 'Synthetic pause');
      if (readiness === 'logged-out') {
        isPaused = true;
        throw new WorkspaceBlocked('muse-login-required', 'Synthetic logout');
      }
      return {
        targetId: 'linked-main', baseline: { busy: false, messages: [] },
        async submit(text) { submitted.push({ id: 'fresh-prompt', turn: answer.turn, role: 'user', text }); },
        async read() { return { busy: false, messages: [...submitted, answer] }; },
        async waitForChange() {},
      };
    }
    assert.equal(await runApp(stop.signal, {
      readConfig: () => config,
      openStore: (_, access) => openBridgeStore(join(directory.path, 'state.sqlite'), access),
      report(line) { if (line.includes('workspace (')) reconnected.resolve(); },
      workspace: () => ({
        async reconnectAtStartup() { throw new WorkspaceBlocked('control-disconnected', 'Try a fresh prompt later'); },
        prepare,
        async recheckManualLogin() {
          if (readiness !== 'logged-in') return 'muse-login-required';
          isPaused = false;
          return 'ready';
        },
        async disconnect() {},
      }),
      transport: () => ({
        async getMe() { return { id: 123, is_bot: true }; },
        async getUpdates() {
          nextBatch++;
          if (nextBatch === 1) {
            await reconnected.promise;
            return [disconnected, disconnected];
          }
          if (nextBatch === 2) {
            await disconnectNotice.promise;
            readiness = 'logged-out';
            return [signedOut, signedOut];
          }
          if (nextBatch === 3) {
            await loginNotice.promise;
            readiness = 'logged-in';
            return [disconnected, signedOut, fresh, fresh];
          }
          await answerSent.promise;
          stop.abort();
          return [];
        },
        async sendMessage(chatId, text) {
          assert.equal(chatId, '456');
          notices.push(text);
          if (text === notReady && notices.length === 1) disconnectNotice.resolve();
          if (text === notReady && notices.length === 2) loginNotice.resolve();
          if (text === answer.text) answerSent.resolve();
          return { message_id: 50 + notices.length, chat: { id: 456, type: 'private' } };
        },
      }),
    }), 0);
    assert.deepEqual(submitted.map(row => row.text), [fresh.message.text]);
    assert.deepEqual(notices, [notReady, notReady, answer.text]);
  });
