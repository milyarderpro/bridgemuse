import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { AbortController } from 'abort-controller';
import { GrammyError, HttpError } from 'grammy';
import { runApp } from '../src/app.ts';
import { parseTelegramConfig } from '../src/config/telegram.ts';
import { openBridgeStore } from '../src/database/bridge-store.ts';
import { WorkspaceBlocked, type ChatMessage, type MainChat, type UiStatus } from '../src/muse/main-chat.ts';

const config = parseTelegramConfig(JSON.stringify({ token: '123:synthetic_secret', botId: '123',
  ownerTelegramUserId: '456', museAccountId: 'sample' }), 'sample-profile');
const notReady = '⚠️ Muse not ready. Silakan coba lagi nanti.';
const admissionCue = 'BridgeMuse: Telegram admission ready (startup queue empty).';
const TEST_START_MS = 1_700_000_000_500;

function textUpdate(updateId: number, text: string) {
  return { update_id: updateId, message: { message_id: updateId + 10, date: Math.ceil(Date.now() / 1_000) + 2,
    from: { id: 456, first_name: 'Owner', is_bot: false },
    chat: { id: 456, type: 'private', first_name: 'Owner' }, text } } as const;
}

test('FT01: a successful empty Telegram poll, not clocks or a failed poll, begins prompt admission', { timeout: 5_000 }, async t => {
  let nowMs = TEST_START_MS;
  t.mock.method(Date, 'now', () => nowMs);
  using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-app-readiness-'));
  const path = join(directory.path, 'state.sqlite');
  const stop = new AbortController();
  const releaseReconnect = Promise.withResolvers<void>();
  const notifiedFresh = Promise.withResolvers<void>();
  t.after(() => releaseReconnect.resolve());
  const notices: string[] = [];
  const reports: string[] = [];
  const update = (id: number, secondsAfterStart: number) => {
    const { message, ...event } = textUpdate(id, 'Synthetic freshness boundary.');
    return { ...event, message: { ...message, date: 1_700_000_000 + secondsAfterStart } };
  };
  let polls = 0;
  let preparations = 0;
  assert.equal(await runApp(stop.signal, {
    readConfig: () => config,
    openStore: (_, access) => openBridgeStore(path, access),
    acquireController() {
      nowMs += 2_000;
      return { [Symbol.dispose]() {} };
    },
    workspace: () => ({
      async reconnectAtStartup() { await releaseReconnect.promise; },
      async prepare() { preparations++; throw new WorkspaceBlocked('editor-not-ready', 'Synthetic outage'); },
      async disconnect() {},
    }),
    report: line => reports.push(line),
    transport: () => ({
      async getMe() { nowMs += 10_000; return { id: 123, is_bot: true }; },
      async getUpdates({ offset, timeout } = {}) {
        const poll = ++polls;
        assert.equal(reports.filter(line => line === admissionCue).length, Number(poll >= 5));
        if (poll === 1) {
          assert.equal(offset, 0);
          nowMs += 5_000;
          throw new GrammyError('Synthetic failure', { ok: false, error_code: 503, description: 'Unavailable' }, 'getUpdates', {});
        }
        if (poll === 2) {
          assert.equal(offset, 0);
          assert.equal(timeout, 0);
          return [update(1, 14), update(2, 16), update(2, 16)];
        }
        if (poll === 3) {
          assert.equal(offset, 3);
          using database = new DatabaseSync(path, { readOnly: true });
          assert.deepEqual(database.prepare('SELECT update_id FROM telegram_updates WHERE task_id IS NULL ORDER BY update_id')
            .all().map(row => row.update_id), [1, 2], 'Rejections were committed before acknowledgment');
          assert.equal(database.prepare('SELECT count(*) AS count FROM tasks').get()?.count, 0);
          assert.equal(notices.length, 2);
          return [update(3, 999)];
        }
        if (poll === 4) {
          releaseReconnect.resolve();
          assert.equal(offset, 4);
          assert.equal(timeout, 0);
          return [];
        }
        if (poll === 5) {
          assert.equal(offset, 4);
          assert.equal(timeout, 25);
          return [update(4, 1), update(4, 1)]; // A mis-set server date cannot move the queue boundary.
        }
        await notifiedFresh.promise;
        stop.abort();
        return [];
      },
      async sendMessage(chatId, text) {
        assert.equal(chatId, '456');
        notices.push(text);
        if (notices.length === 4) notifiedFresh.resolve();
        return { message_id: 50 + notices.length, chat: { id: 456, type: 'private' } };
      },
    }),
  }), 0);
  assert.deepEqual(notices, [notReady, notReady, notReady, notReady]);
  assert.equal(preparations, 1);
  assert.equal(reports.filter(line => line === 'messaging: prompt not sent (telegram-startup-catch-up)').length, 3);
});

for (const mode of ['unattempted', 'lost receipt', 'invalid receipt', 'safe retry', 'retry exhausted'] as const) {
  test(`FT01: a committed startup rejection survives restart (${mode})`, { timeout: 5_000 }, async t => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-rejection-notice-'));
    const path = join(directory.path, 'state.sqlite');
    let nowMs = TEST_START_MS;
    t.mock.method(Date, 'now', () => nowMs);
    const rejected = textUpdate(3, 'Synthetic rejected text must never be persisted.');
    const attempts: string[] = [];
    const confirmed: string[] = [];
    const rateLimited = new GrammyError('Synthetic rate limit', { ok: false, error_code: 429,
      description: 'Rate limited', parameters: { retry_after: 31 } }, 'sendMessage', {});
    async function run(first: boolean, canAcknowledge: boolean, empty = false) {
      const stop = new AbortController();
      const offsets: number[] = [];
      const reports: string[] = [];
      const result = await runApp(stop.signal, {
        readConfig: () => config,
        openStore: (_, access) => openBridgeStore(path, access),
        report(line) {
          reports.push(line);
          if (first && mode === 'unattempted' && line.includes('prompt not sent')) stop.abort();
        },
        workspace: () => ({ async prepare() { assert.fail('Rejected prompt reached Muse'); }, async disconnect() {} }),
        transport: () => ({
          async getMe() { return { id: 123, is_bot: true }; },
          async getUpdates({ offset = -1 } = {}) {
            offsets.push(offset);
            if (offsets.length === 1) return [rejected, rejected];
            if (offsets.length === 2 && empty) return [];
            stop.abort();
            return [];
          },
          async sendMessage(chatId, text) {
            assert.equal(chatId, '456');
            assert.equal(text, notReady);
            attempts.push(text);
            if (first && mode === 'lost receipt') {
              throw new HttpError('Synthetic loss after possible send', new Error('Connection closed'));
            }
            if (first && mode === 'invalid receipt') return { message_id: 85, chat: { id: 457, type: 'private' } };
            if ((first && mode === 'safe retry') || (mode === 'retry exhausted' && attempts.length <= 2)) {
              stop.abort(); // Stop after the Bot API responded, before the next attempt or acknowledgment.
              throw rateLimited;
            }
            confirmed.push(text);
            return { message_id: 85, chat: { id: 456, type: 'private' } };
          },
        }),
      });
      assert.equal(result, canAcknowledge || stop.signal.aborted ? 0 : 1);
      assert.deepEqual(offsets, canAcknowledge ? (empty ? [0, 4, 4] : [0, 4]) : [0]);
      assert.equal(reports.includes(admissionCue), empty && canAcknowledge);
      using database = new DatabaseSync(path, { readOnly: true });
      assert.deepEqual(database.prepare('SELECT update_id FROM telegram_updates WHERE task_id IS NULL')
        .all().map(row => row.update_id), [3]);
      assert.equal(database.prepare('SELECT count(*) AS count FROM tasks').get()?.count, 0);
    }
    const uncertain = mode === 'lost receipt' || mode === 'invalid receipt';
    await run(true, uncertain);
    if (mode === 'safe retry' || mode === 'retry exhausted') {
      await run(false, false);
      assert.equal(attempts.length, 1, 'Restart cannot shorten Telegram retry_after');
      nowMs += 31_000;
    }
    const canAcknowledge = mode === 'unattempted' || mode === 'safe retry';
    await run(false, canAcknowledge || uncertain, canAcknowledge || uncertain);
    if (mode === 'retry exhausted') { nowMs += 60_000; await run(false, false); }
    if (canAcknowledge) await run(false, true); // A confirmed receipt must never be sent again.
    assert.equal(attempts.length, mode === 'safe retry' || mode === 'retry exhausted' ? 2 : 1);
    assert.deepEqual(confirmed, canAcknowledge ? [notReady] : []);
  });
}

test('FT01: shutdown while opening SQLite leaves a task rejection recoverable without replaying the prompt',
  { timeout: 5_000 }, async () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-notice-shutdown-'));
    const path = join(directory.path, 'state.sqlite');
    const rejected = textUpdate(3, 'Previously rejected prompt');
    const notices: string[] = [];
    let preparations = 0;
    async function run(mode: 'reject' | 'stop on open' | 'restart') {
      const stop = new AbortController();
      const stopped = Promise.withResolvers<void>();
      let offered = false;
      assert.equal(await runApp(stop.signal, {
        readConfig: () => config,
        openStore(_, access) {
          const store = openBridgeStore(path, access);
          if (mode === 'stop on open') stop.abort();
          return store;
        },
        report(line) {
          if (mode === 'reject' && line.includes('prompt not sent')) {
            stop.abort();
            stopped.resolve();
          }
        },
        workspace: (_, alertOwner) => ({
          async prepare() {
            preparations++;
            throw new WorkspaceBlocked('editor-not-ready', 'Synthetic outage');
          },
          async disconnect() { await alertOwner(); },
        }),
        transport: () => ({
          async getMe() { return { id: 123, is_bot: true }; },
          async getUpdates({ timeout } = {}) {
            if (timeout === 0) return [];
            if (mode === 'reject' && !offered) {
              offered = true;
              return [rejected];
            }
            if (mode === 'reject') await stopped.promise;
            stop.abort();
            return [];
          },
          async sendMessage(chatId, text) {
            assert.equal(chatId, '456');
            notices.push(text);
            return { message_id: 85, chat: { id: 456, type: 'private' } };
          },
        }),
      }), 0);
      using store = openBridgeStore(path, config.access);
      const principal = { kind: 'telegram', botId: '123', senderUserId: '456', chatId: '456', chatType: 'private', location: { kind: 'main' } } as const;
      const route = store.findTelegramRoute(principal);
      assert.ok(route);
      assert.equal(store.listTasks(principal, route.conversationId)[0]?.status, 'cancelled');
      return store.readGeneralRejectionNotice(principal, { conversationId: route.conversationId, updateId: 3 }).state;
    }
    assert.equal(await run('reject'), 'pending');
    const stoppedState = await run('stop on open');
    assert.deepEqual(notices, []);
    assert.equal(stoppedState, 'pending');
    assert.equal(await run('restart'), 'confirmed');
    assert.equal(await run('restart'), 'confirmed');
    assert.deepEqual(notices, [notReady]);
    assert.equal(preparations, 1);
  });

for (const mode of ['lost receipt', 'lost receipt then restart', 'interrupted claim', 'abort after claim'] as const) {
  test(`FT01: an uncertain rejection does not block other updates or a fresh prompt (${mode})`, { timeout: 5_000 }, async () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-notice-isolation-'));
    const path = join(directory.path, 'state.sqlite');
    const rejected = textUpdate(3, 'Synthetic rejected prompt');
    const other = textUpdate(4, 'Another startup prompt');
    const fresh = textUpdate(5, 'Fresh prompt');
    const submitted: ChatMessage[] = [];
    const answer = { id: 'answer', turn: 'new-turn', role: 'assistant', text: 'Synthetic reply' } as const;
    const sent: string[] = [];
    const skipped = mode === 'abort after claim';
    const stoppedBeforeSend = skipped || mode === 'interrupted claim';
    const principal = { kind: 'telegram', botId: '123', senderUserId: '456', chatId: '456', chatType: 'private', location: { kind: 'main' } } as const;
    async function run(restart: boolean) {
      const stop = new AbortController();
      const sendFresh = restart || mode === 'lost receipt';
      const replied = Promise.withResolvers<void>();
      const offsets: number[] = [];
      const reports: string[] = [];
      function prepare(): Promise<MainChat>;
      function prepare(preflight: true): Promise<UiStatus>;
      async function prepare(preflight = false): Promise<MainChat | UiStatus> {
        assert.equal(preflight, false);
        return {
          targetId: 'linked-main', baseline: { busy: false, messages: [] },
          async submit(text) { submitted.push({ id: 'prompt', turn: answer.turn, role: 'user', text }); },
          async read() { return { busy: false, messages: [...submitted, answer] }; },
          async waitForChange() {},
        };
      }
      const result = await runApp(stop.signal, {
        readConfig: () => config,
        openStore(_, access) {
          const store = openBridgeStore(path, access);
          if (restart || !stoppedBeforeSend) return store;
          return { ...store, claimGeneralRejectionNotice(...args) {
            const claimed = store.claimGeneralRejectionNotice(...args);
            if (claimed) {
              stop.abort();
              if (mode === 'interrupted claim') throw new Error('Interrupted before the claim returned');
            }
            return claimed;
          } };
        },
        report: line => reports.push(line),
        workspace: () => ({ prepare, async disconnect() {} }),
        transport: () => ({
          async getMe() { return { id: 123, is_bot: true }; },
          async getUpdates({ offset = -1, timeout } = {}) {
            offsets.push(offset);
            if (offsets.length === 1) return [rejected, rejected, other];
            if (offsets.length === 2) return [];
            assert.equal(timeout, 25);
            if (offsets.length === 3 && sendFresh) return [fresh, fresh];
            if (sendFresh) await replied.promise;
            stop.abort();
            return [];
          },
          async sendMessage(chatId, text) {
            assert.equal(chatId, '456');
            sent.push(text);
            if (sent.length === 1 && !stoppedBeforeSend) throw new HttpError('Lost receipt', new Error('Disconnected'));
            if (text === answer.text) replied.resolve();
            return { message_id: 50 + sent.length, chat: { id: 456, type: 'private' } };
          },
        }),
      });
      assert.equal(result, 0);
      const interrupted = !restart && stoppedBeforeSend;
      assert.deepEqual(offsets, interrupted ? [0] : sendFresh ? [0, 5, 5, 6] : [0, 5, 5]);
      assert.equal(reports.includes(admissionCue), !interrupted);
      assert.equal(reports.includes('messaging: rejection notice unconfirmed'), !interrupted && !skipped);
      using store = openBridgeStore(path, config.access);
      const route = store.findTelegramRoute(principal);
      assert.ok(route);
      const notice = store.readGeneralRejectionNotice(principal, { conversationId: route.conversationId, updateId: 3 });
      assert.equal(notice.state, skipped ? (restart ? 'confirmed' : 'pending') : 'in-flight');
      assert.equal(notice.attempts, skipped && !restart ? 0 : 1);
      assert.equal(notice.retryAtMs, undefined);
      assert.deepEqual(store.listTasks(principal, route.conversationId).map(task => task.instruction), sendFresh ? [fresh.message.text] : []);
    }
    await run(false);
    if (mode !== 'lost receipt') {
      assert.deepEqual(sent, stoppedBeforeSend ? [] : [notReady, notReady]);
      await run(true);
    }
    assert.deepEqual(submitted.map(row => row.text), [fresh.message.text]);
    assert.deepEqual(sent, mode === 'interrupted claim' ? [notReady, answer.text] : [notReady, notReady, answer.text]);
  });
}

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
      async getUpdates({ timeout } = {}) {
        if (timeout === 0) return [];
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

test('FT01: restart before acknowledgment preserves the startup rejection without storing text or replaying it', { timeout: 5_000 }, async t => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-app-readiness-'));
  let nowMs = TEST_START_MS;
  t.mock.method(Date, 'now', () => nowMs);
  const rejected = textUpdate(1, 'Rejected in the first run.');
  const notices: string[] = [];
  let preparations = 0;
  async function run(backlog: ReturnType<typeof textUpdate>[], fresh?: ReturnType<typeof textUpdate>) {
    const stop = new AbortController();
    const notified = Promise.withResolvers<void>();
    let polls = 0;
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
        async getUpdates({ offset, timeout } = {}) {
          if (++polls === 1) return backlog;
          if (polls === 2) {
            assert.equal(offset, 3);
            assert.equal(timeout, 0);
            return [];
          }
          if (polls === 3 && fresh) return [fresh, fresh];
          await notified.promise;
          stop.abort();
          return [];
        },
        async sendMessage(chatId, text) {
          notices.push(text);
          if (!fresh) stop.abort(); // Simulate interruption after the committed decision, before the next offset.
          notified.resolve();
          return { message_id: 50 + notices.length, chat: { id: Number(chatId), type: 'private' } };
        },
      }),
    }), 0);
  }
  await run([rejected, rejected]);
  using store = openBridgeStore(join(directory.path, 'state.sqlite'), config.access);
  const principal = { kind: 'telegram', botId: '123', senderUserId: '456', chatId: '456', chatType: 'private', location: { kind: 'main' } } as const;
  const route = store.findTelegramRoute(principal);
  assert.ok(route);
  assert.deepEqual(store.listTasks(principal, route.conversationId), []);
  nowMs += 60_000;
  const offline = textUpdate(2, 'Sent during downtime.');
  nowMs += 60_000;
  const fresh = textUpdate(3, offline.message.text);
  await run([rejected, offline], fresh);
  assert.equal(preparations, 1);
  assert.deepEqual(notices, [notReady, notReady, notReady]);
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
    let polls = 0;
    assert.equal(await runApp(stop.signal, {
      readConfig: () => config,
      openStore: (_, access) => openBridgeStore(join(directory.path, 'state.sqlite'), access),
      report() {},
      workspace: () => ({ async prepare() { assert.fail('An edit must not reach Muse'); }, async disconnect() {} }),
      transport: () => ({
        async getMe() { return { id: 123, is_bot: true }; },
        async getUpdates(options) {
          if (++polls === 1) return [offlineEdit];
          if (polls === 2) return [];
          if (polls === 3) return options?.allowed_updates?.includes('edited_message') ? batch : [];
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
        async getUpdates({ timeout } = {}) {
          if (timeout === 0) return [];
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
