import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import https, { Agent } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { AbortController } from 'abort-controller';
import { GrammyError, HttpError } from 'grammy';
import { runApp } from '../src/app.ts';
import { BrowserSession } from '../src/browser/browser-session.ts';
import { lockLinuxController } from '../src/browser/linux-controller-lock.ts';
import { LocalBrowserControl, type ManagedBrowser } from '../src/browser/local-browser-control.ts';
import { parseTelegramConfig } from '../src/config/telegram.ts';
import { openBridgeStore } from '../src/database/bridge-store.ts';
import { inspectMainChat, WorkspaceBlocked, type ChatMessage, type ChatPage, type MainChat, type UiStatus } from '../src/muse/main-chat.ts';
import { bindManagedChat, type ManagedChat } from '../src/muse/managed-chat.ts';
import { planTaskRecovery } from '../src/recovery/task-recovery.ts';
import { readGeneralText } from '../src/telegram/general.ts';

const synthetic = { token: '123:synthetic_secret', botId: '123', ownerTelegramUserId: '456', museAccountId: 'sample' };

function incoming(id: number, text = 'Tolong buatkan ringkasan singkat.') {
  return { update_id: id, message: { message_id: id + 10, date: 100,
    from: { id: 456, first_name: 'Owner', is_bot: false },
    chat: { id: 456, type: 'private', first_name: 'Owner' }, text } } as const;
}

const unresolvedReferences = {
  unknown: { reply_to_message: incoming(900, 'Unmapped message body').message },
  foreign: {
    external_reply: { origin: { type: 'channel', date: 100, message_id: 910,
      chat: { id: -100123, type: 'channel', title: 'Other route' } } },
    quote: { text: 'Foreign route text', position: 0 },
  },
} as const;

for (const [reference, metadata] of Object.entries(unresolvedReferences)) test(
  `entry keeps polling and mirrors a General follow-up without fabricating a reply target (${reference})`,
  { timeout: 5000 }, async () => {
    const stop = new AbortController();
    const config = parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile');
    using store = openBridgeStore(':memory:', config.access);
    const instruction = '  Jelaskan item kedua.\n\n日本語でも説明してください。\nKeep the example.  ';
    const followUp = incoming(1, instruction);
    const update = { ...followUp, message: { ...followUp.message, ...metadata } };
    const input = readGeneralText('123', update);
    assert.ok(input);
    const { principal } = input;
    const originalRoute = store.saveRoute(principal, { conversationId: 'existing-main', profileId: 'sample-profile', title: 'General' });
    assert.deepEqual(originalRoute.navigation, { kind: 'main' });
    const calls: string[] = [];
    const offsets: number[] = [];
    const submitted = Promise.withResolvers<void>();
    const secondPoll = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    let workspaces = 0;
    let preparations = 0;
    const history = [
      { id: 'list-request', turn: 'prior', role: 'user' },
      { id: 'list-result', turn: 'prior', role: 'assistant' },
    ] satisfies MainChat['baseline']['messages'];
    const outgoing: ChatMessage = { id: 'out', turn: 'new', role: 'user', text: instruction };
    const progress: ChatMessage = { id: 'a', turn: 'new', role: 'assistant', text: 'progress' };
    const answer: ChatMessage = { id: 'b', turn: 'new', role: 'assistant', text: 'Item kedua: mint.\nミントです。' };
    const late = { id: 'late', turn: 'prior', role: 'assistant' } as const;
    let reads = 0;
    let deliveryReceipts: unknown;
    const chat: MainChat = {
      baseline: { busy: false, messages: history },
      async submit(instruction) {
        calls.push('submit');
        assert.equal(instruction, outgoing.text);
        submitted.resolve();
        await secondPoll.promise;
      },
      async read(prefix, confirmed) {
        assert.deepEqual(prefix, history);
        assert.deepEqual(confirmed, reads === 0 ? undefined : { id: 'out', turn: 'new', role: 'user' });
        reads++;
        const messages = [...history, outgoing, late];
        if (reads >= 2) messages.push(progress);
        if (reads >= 3) messages.push(answer);
        return { messages, busy: true };
      },
      async waitForChange() {
        if (reads === 3) {
          const route = store.findTelegramRoute(principal);
          assert.deepEqual(route, originalRoute);
          const tasks = store.listTasks(principal, originalRoute.conversationId);
          assert.equal(tasks.length, 1);
          const [task] = tasks;
          assert.equal(task.instruction, instruction);
          assert.deepEqual(JSON.parse(task.checkpoint ?? 'null'), { history, outgoingId: outgoing.id, turn: outgoing.turn });
          assert.deepEqual(store.listMessages(principal, task.taskId).map(message => message.content),
            [instruction, progress.text, answer.text]);
          deliveryReceipts = store.listTaskActions(principal, task.taskId).filter(action => action.kind === 'delivery')
            .map(({ status, evidence }) => ({ status, evidence }));
          stop.abort();
          done.resolve();
        }
      },
    };
    const timings: string[] = [];
    const result = await runApp(stop.signal, {
      timing: reference === 'unknown', report: line => timings.push(line),
      readConfig: () => config,
      openStore: () => store,
      workspace(binding) {
        assert.equal(binding.profileId, 'sample-profile');
        workspaces++;
        function prepare(): Promise<MainChat>;
        function prepare(preflight: true): Promise<UiStatus>;
        async function prepare(preflight = false): Promise<MainChat | UiStatus> {
          if (preflight) throw new Error('Unexpected preflight');
          preparations++;
          return chat;
        }
        return { prepare, async disconnect() { calls.push('disconnect'); } };
      },
      transport: () => ({
        async getMe() { return { id: 123, is_bot: true }; },
        async getUpdates(options) {
          offsets.push(options?.offset ?? 0);
          if (offsets.length === 1) return [update, update];
          if (offsets.length === 2) {
            await submitted.promise;
            secondPoll.resolve();
            return [incoming(2, instruction)]; // A distinct ID with identical text is busy, not a replay.
          }
          await done.promise;
          return [];
        },
        async sendChatAction() {
          calls.push('unexpected chat action');
          return true;
        },
        async sendMessage(chatId, text, options) {
          assert.equal(chatId, '456');
          if (text === progress.text || text === answer.text) {
            assert.deepEqual(options, { link_preview_options: { is_disabled: true } });
            const route = store.findTelegramRoute(principal);
            assert.ok(route);
            const [task] = store.listTasks(principal, route.conversationId);
            const deliveries = store.listDeliveries(principal, task.taskId);
            assert.equal(deliveries.at(-1)?.status, 'claimed');
            assert.equal(store.listMessages(principal, task.taskId).at(-1)?.content, text);
          }
          calls.push(text);
          return { message_id: calls.length, chat: { id: 456, type: 'private' } };
        },
      }),
    });
    assert.equal(result, 0);
    assert.equal(workspaces, 1);
    assert.deepEqual(timings.map(line => {
      const match = /^BridgeMuse timing: ([a-z]+) \d+\.\d ms$/u.exec(line);
      assert.ok(match);
      return match[1];
    }), reference === 'unknown' ? ['prepared', 'submitted', 'confirmed', 'observed', 'dispatch', 'ack',
      'observed', 'dispatch', 'ack'] : []);
    assert.equal(preparations, 1);
    assert.deepEqual(offsets, [0, 2, 3]);
    assert.deepEqual(calls, ['submit', 'Muse masih sibuk. Pesan ini belum dikirim. Silakan kirim lagi nanti.',
      progress.text, answer.text, 'disconnect']);
    assert.deepEqual(deliveryReceipts, [{ status: 'confirmed', evidence: '3' }, { status: 'confirmed', evidence: '4' }]);
  });

for (const delayed of [false, true]) {
  test(`entry confirms ordinary Indonesian text and holds an unlinked reply (${delayed ? 'delayed' : 'already present'})`,
    { timeout: 5000 }, async () => {
      const stop = new AbortController();
      const config = parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile');
      using store = openBridgeStore(':memory:', config.access);
      const update = incoming(1, 'Apa yang perlu disiapkan sebelum menanam cabai?');
      const input = readGeneralText('123', update);
      assert.ok(input);
      const { principal } = input;
      const history = [{ id: 'old', turn: 'old-turn', role: 'assistant' }] satisfies MainChat['baseline']['messages'];
      const identity = { id: 'out', turn: 'out', role: 'user' } as const;
      const outgoing = { ...identity, text: input.text };
      const late = { id: 'late', turn: 'old-turn', role: 'assistant' } as const;
      const unlinked = { id: 'unlinked', turn: 'unlinked', role: 'assistant' } as const;
      const notices: string[] = [];
      let submissions = 0;
      let reads = 0;
      let waits = 0;
      function readTask() {
        const route = store.findTelegramRoute(principal);
        assert.ok(route);
        const [task] = store.listTasks(principal, route.conversationId);
        return task;
      }
      const chat: MainChat = {
        baseline: { messages: history, busy: false },
        async submit(text) {
          assert.equal(text, input.text);
          assert.equal(store.listTaskActions(principal, readTask().taskId)[0]?.status, 'claimed');
          submissions++;
        },
        async read(prefix, confirmed) {
          assert.deepEqual(prefix, history);
          assert.deepEqual(confirmed, reads ? identity : undefined);
          const pending = reads++ === 0 && delayed;
          const messages = [...history, outgoing, late];
          return { messages: pending ? messages : [...messages, unlinked], busy: pending };
        },
        async waitForChange() { waits++; },
      };
      const held = Promise.withResolvers<void>();
      let polled = false;
      assert.equal(await runApp(stop.signal, {
        readConfig: () => config,
        openStore: () => store,
        workspace() {
          function prepare(): Promise<MainChat>;
          function prepare(preflight: true): Promise<UiStatus>;
          async function prepare(preflight = false): Promise<MainChat | UiStatus> {
            assert.equal(preflight, false);
            return chat;
          }
          return { prepare, async disconnect() {} };
        },
        transport: () => ({
          async getMe() { return { id: 123, is_bot: true }; },
          async getUpdates() {
            if (!polled) {
              polled = true;
              return [update, update];
            }
            await held.promise;
            return [];
          },
          async sendMessage(chatId, text) {
            notices.push(text);
            const task = readTask();
            assert.equal(chatId, '456');
            assert.equal(task.problemCode, 'reply-provenance-held');
            assert.deepEqual(JSON.parse(task.checkpoint ?? 'null'), { history, outgoingId: identity.id, turn: identity.turn });
            assert.deepEqual(store.listTaskActions(principal, task.taskId).map(({ kind, status, evidence }) =>
              ({ kind, status, evidence })), [{ kind: 'prompt', status: 'confirmed', evidence: identity.id }]);
            assert.deepEqual(store.listMessages(principal, task.taskId).map(row => row.content), [input.text]);
            assert.deepEqual(store.listDeliveries(principal, task.taskId), []);
            stop.abort();
            held.resolve();
            return { message_id: 1, chat: { id: 456, type: 'private' } };
          },
        }),
      }), 0);
      assert.equal(submissions, 1);
      assert.equal(waits, delayed ? 1 : 0);
      assert.equal(reads, delayed ? 2 : 1);
      assert.deepEqual(notices, ['BridgeMuse: status belum pasti. Perlu pemeriksaan.']);
    });
}

for (const mode of ['safe', 'changed-reply', 'extra-reply', 'changed-at-handoff', 'unlinked-edit', 'manual-login',
  'fresh-notice', 'cold-rebind', 'cold-diagnostic-tail', 'preflight-rebind', 'restart-new-target'] as const) {
  test(`app restarts with a confirmed prompt and uncertain Telegram receipt: ${mode}`, { timeout: 5000 }, async () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-held-receipt-'));
    const databasePath = join(directory.path, 'bridge.sqlite');
    const config = parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile');
    const first = incoming(30, 'Original instruction');
    const next = incoming(31, 'New instruction');
    const discarded = incoming(32, 'Discarded while logged out');
    const input = readGeneralText(synthetic.botId, first);
    assert.ok(input);
    const { principal } = input;
    const targetId = 'original-target';
    const oldPrompt: ChatMessage = { id: 'first-prompt', turn: 'first-turn', role: 'user', text: first.message.text };
    const progress: ChatMessage = { id: 'first-progress', turn: 'separate-label', role: 'assistant', text: 'Old progress' };
    const oldReply: ChatMessage = { id: 'first-reply', turn: oldPrompt.turn, role: 'assistant', text: 'Old reply' };
    const newPrompt: ChatMessage = { id: 'new-prompt', turn: 'new-turn', role: 'user', text: next.message.text };
    const newReply: ChatMessage = { id: 'new-reply', turn: newPrompt.turn, role: 'assistant', text: 'New reply' };
    const taskId = `telegram:${synthetic.botId}:${first.update_id}`;
    const requests: string[] = [];
    const sends: string[] = [];
    const openStore = (_path: string, access: typeof config.access) => openBridgeStore(databasePath, access);
    const identity = async () => ({ id: Number(synthetic.botId), is_bot: true });
    const receipt = { message_id: 80, chat: { id: 456, type: 'private' } };
    const readOriginal = async () => ({ documentEpoch: 1, busy: false, messages: [oldPrompt, progress, oldReply] });

    {
      const stop = new AbortController();
      const noticed = Promise.withResolvers<void>();
      const handoffRead = Promise.withResolvers<void>();
      let readyReads = 0;
      let polled = false;
      const result = await runApp(stop.signal, { readConfig: () => config, openStore, report() {},
        workspace() {
          let submitted = false;
          function prepare(): Promise<MainChat>;
          function prepare(preflight: true): Promise<UiStatus>;
          async function prepare(check = false): Promise<MainChat | UiStatus> {
            assert.equal(check, false);
            const baseline = submitted ? await readOriginal() : { documentEpoch: 1, busy: false, messages: [] };
            return { targetId, baseline, read: readOriginal,
              async submit(text) { submitted = true; requests.push(text); }, async waitForChange() { assert.fail('Unexpected wait'); } };
          }
          return { prepare, async disconnect() {}, recover: mode === 'fresh-notice' ? async () => {
            const observer = { targetId, read: readOriginal, async waitForChange() { assert.fail('Unexpected wait'); } };
            return { ...observer, async resume(text) {
              assert.equal(text, oldPrompt.text);
              return { ...observer, baseline: await readOriginal(), async readReady() {
                if (++readyReads === 2) setImmediate(() => handoffRead.resolve());
                return readOriginal();
              } };
            } };
          } : undefined };
        },
        transport: () => ({ getMe: identity, async getUpdates() {
          if (!polled) { polled = true; return [first]; }
          await noticed.promise;
          if (mode === 'fresh-notice') await handoffRead.promise;
          stop.abort();
          return [];
        }, async sendMessage(_chatId, text) {
          sends.push(text);
          if (text === progress.text) return { ...receipt, message_id: 70 };
          if (text === oldReply.text) throw new HttpError('Lost receipt', Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
          noticed.resolve();
          return receipt;
        } }),
      });
      assert.equal(result, 0);
    }

    let originalActions: unknown;
    {
      using store = openStore('', config.access);
      const saved = store.readTaskRecoverySnapshot(principal, taskId);
      assert.equal(saved.task.problemCode, mode === 'fresh-notice' ? 'telegram-delivery-held' : 'observation-held');
      assert.deepEqual(saved.actions.map(action => [action.kind, action.status, action.attempt, action.evidence]), [
        ['prompt', 'confirmed', 1, oldPrompt.id], ['delivery', 'confirmed', 1, '70'],
        ['delivery', 'uncertain', 1, 'telegram-transport-unconfirmed'],
      ]);
      assert.deepEqual(sends, [progress.text, oldReply.text,
        'BridgeMuse: pengiriman balasan ke Telegram belum terkonfirmasi. Perlu pemeriksaan.']);
      if (mode === 'fresh-notice') {
        assert.equal(store.isHeldDeliverySlotReleased(principal, taskId), true);
        assert.deepEqual(requests, [oldPrompt.text]);
        return;
      }
      originalActions = saved.actions;
    }

    const stop = new AbortController();
    const processed = Promise.withResolvers<void>();
    const newReplySent = Promise.withResolvers<void>();
    const resumedLogin = Promise.withResolvers<void>();
    const restartedSends: string[] = [];
    const cold = mode === 'cold-rebind' || mode === 'cold-diagnostic-tail';
    const newTarget = cold || mode === 'preflight-rebind' || mode === 'restart-new-target';
    const restartedTarget = newTarget ? 'new-target' : targetId;
    let workspaceOpen = false;
    const diagnostic = { id: 'diagnostic', role: 'user', turn: 'diagnostic', text: 'Untracked input' } as const;
    const visible = mode === 'cold-diagnostic-tail' ? [oldPrompt, progress, oldReply, diagnostic] :
      mode === 'changed-reply' ? [oldPrompt, progress, { ...oldReply, text: 'Unexpected correction' }] :
      mode === 'extra-reply' ? [oldPrompt, progress, oldReply, { ...oldReply, id: 'undelivered-tail' }] : [oldPrompt, progress, oldReply];
    const readReady = async () => ({ documentEpoch: 2, busy: false, messages: visible });
    let readyReads = 0;
    let polls = 0;
    async function readAtHandoff() {
      const snapshot = await readReady();
      if (!polls || (mode !== 'changed-at-handoff' && mode !== 'unlinked-edit')) return snapshot;
      const edited = mode === 'unlinked-edit' ? progress : oldReply;
      return { ...snapshot, messages: snapshot.messages.map(row => row.id === edited.id ? { ...row, text: 'Late correction' } : row) };
    }
    let isPaused = mode === 'manual-login';
    let loginChecks = 0;
    const result = await runApp(stop.signal, { readConfig: () => config, openStore, report() {}, preflight: mode === 'preflight-rebind',
      workspace(_binding, alertOwner) {
        let alerted = false;
        function prepare(): Promise<MainChat>;
        function prepare(preflight: true): Promise<UiStatus>;
        async function prepare(check = false): Promise<MainChat | UiStatus> {
          if (check) {
            assert.equal(mode, 'preflight-rebind');
            workspaceOpen = true;
            return 'ready';
          }
          if (isPaused) {
            if (alerted) throw new WorkspaceBlocked('manual-login-paused', 'Synthetic paused session');
            alerted = true;
            await alertOwner();
            throw new WorkspaceBlocked('muse-login-required', 'Synthetic logout');
          }
          let submitted = false;
          return { targetId: restartedTarget, baseline: await readReady(), async submit(text) { submitted = true; requests.push(text); },
            async read() {
              const snapshot = await readAtHandoff();
              const messages = snapshot.messages.map(row => submitted || row.id === progress.id ?
                { id: row.id, turn: row.turn, role: row.role } : row);
              return { ...snapshot, messages: submitted ? [...messages, newPrompt, newReply] : messages };
            },
            async waitForChange() { processed.resolve(); await new Promise<void>(resolve => stop.signal.addEventListener('abort', () => resolve())); } };
        }
        return { prepare, hasWorkspace: () => !cold || workspaceOpen, async disconnect() {}, async recheckManualLogin() {
          assert.equal(isPaused, true);
          loginChecks++;
          isPaused = false;
          return 'ready';
        }, async recover(_store, recoveredPrincipal, recoveredTaskId, openIfCold) {
          assert.deepEqual(recoveredPrincipal, principal);
          assert.equal(recoveredTaskId, taskId);
          if (isPaused) {
            if (alerted) throw new WorkspaceBlocked('manual-login-paused', 'Synthetic paused session');
            alerted = true;
            await alertOwner();
            throw new WorkspaceBlocked('muse-login-required', 'Synthetic logout');
          }
          if (cold && !workspaceOpen) {
            assert.equal(openIfCold, true);
            workspaceOpen = true;
          }
          const observer = { targetId: restartedTarget, read: readReady,
            async waitForChange() { assert.fail('Old observer must stay stopped'); } };
          return { ...observer, async resume(text) {
            assert.equal(text, oldPrompt.text);
            return { ...observer, baseline: await readReady(), async readReady() {
              readyReads++;
              return readAtHandoff();
            } };
          } };
        } };
      },
      transport: () => ({ getMe: identity, async getUpdates() {
        if (++polls === 1) {
          if (cold) {
            assert.equal(workspaceOpen, false);
            return [incoming(33, 'Trigger verification')];
          }
          if (mode === 'restart-new-target') {
            assert.equal(readyReads, 0);
            stop.abort();
            return [];
          }
          if (mode === 'manual-login') return [first, discarded];
          if (mode === 'safe') {
            using store = openStore('', config.access);
            const { task, route } = store.readTaskRecoverySnapshot(principal, taskId);
            assert.equal(store.isHeldDeliverySlotReleased(principal, taskId), true);
            const ordinary = store.enqueueTask(principal, { taskId: 'ordinary', requestId: 'ordinary',
              conversationId: route.conversationId, instruction: 'Other work', inputCount: 0, mode: 'manual' });
            assert.throws(() => store.claimAction(principal, { kind: 'prompt', taskId: ordinary.taskId }, 'other-worker'));
            store.finishTask(principal, ordinary.taskId, 'cancelled');
            assert.throws(() => store.prepareDelivery(principal, { taskId: task.taskId, deliveryId: 'old-extra',
              source: { kind: 'message', museMessageId: oldReply.id }, version: 1, part: 1,
              telegramTextPart: { kind: 'send', text: 'Out of order' } }));
          }
          return [first, next, next];
        }
        if (cold && polls === 2) {
          await processed.promise;
          if (mode === 'cold-diagnostic-tail') {
            assert.ok(readyReads > 0);
            stop.abort();
            return [];
          }
          // The trigger was durably discarded; wait for the original handoff, then send fresh input.
          for (let attempt = 0; attempt < 100; attempt++) {
            using store = openStore('', config.access);
            if (store.isHeldDeliverySlotReleased(principal, taskId)) return [next];
            await new Promise<void>(resolve => setTimeout(resolve, 10));
          }
          return assert.fail('Expected a cold transcript handoff');
        }
        if (mode === 'cold-rebind') await newReplySent.promise;
        if (mode === 'manual-login' && polls === 2) {
          await resumedLogin.promise;
          return [discarded, next, next];
        }
        await processed.promise;
        stop.abort();
        return [];
      }, async sendMessage(chatId, text) {
        assert.equal(chatId, principal.chatId);
        restartedSends.push(text);
        if (text === newReply.text) newReplySent.resolve();
        if (text.startsWith('BridgeMuse: sesi Muse siap.')) resumedLogin.resolve();
        if (text.startsWith('Pesan baru ini tidak dikirim') || text.startsWith('BridgeMuse: pesan belum dikirim.')) processed.resolve();
        return receipt;
      } }),
    });

    assert.equal(result, 0);
    assert.equal(readyReads > 0, mode !== 'restart-new-target');
    assert.equal(sends.filter(text => text === oldReply.text).length, 1);
    using store = openStore('', config.access);
    const saved = store.readTaskRecoverySnapshot(principal, taskId);
    assert.deepEqual(saved.actions, originalActions);
    assert.equal(saved.task.status, 'running');
    assert.equal(store.isGeneralSlotReleased(principal, taskId), false);
    if (mode === 'safe' || mode === 'manual-login' || mode === 'preflight-rebind' || mode === 'cold-rebind') {
      assert.deepEqual(requests, [oldPrompt.text, newPrompt.text]);
      assert.deepEqual(restartedSends, mode === 'manual-login' ? ['BridgeMuse: silakan login manual di profil 01.',
        'BridgeMuse: sesi Muse siap. Pesan ini belum dikirim; silakan kirim ulang.', newReply.text] :
        mode === 'cold-rebind' ? ['Pesan baru ini tidak dikirim ke Muse dan tidak masuk antrean. Pesan sebelumnya masih perlu diperiksa. Jangan kirim ulang dulu.',
          newReply.text] : [newReply.text]);
      assert.equal(loginChecks, mode === 'manual-login' ? 1 : 0);
      assert.ok(!store.listTasks(principal, saved.route.conversationId).some(task => task.instruction === discarded.message.text));
      assert.equal(store.isHeldDeliverySlotReleased(principal, taskId), true);
      if (newTarget) assert.equal(JSON.parse(saved.task.checkpoint ?? '').observation.targetId, restartedTarget);
      assert.deepEqual(store.listTaskActions(principal, `telegram:${synthetic.botId}:${next.update_id}`)
        .map(action => [action.kind, action.status, action.attempt, action.evidence]), [
        ['prompt', 'confirmed', 1, newPrompt.id], ['delivery', 'confirmed', 1, '80'],
      ]);
    } else if (mode === 'restart-new-target') {
      assert.deepEqual(requests, [oldPrompt.text]);
      assert.deepEqual(restartedSends, []);
      assert.equal(saved.task.problemCode, 'observation-held');
      assert.equal(JSON.parse(saved.task.checkpoint ?? '').observation.targetId, targetId);
    } else if (mode === 'changed-at-handoff' || mode === 'unlinked-edit') {
      assert.deepEqual(requests, [oldPrompt.text]);
      assert.deepEqual(restartedSends, ['BridgeMuse: pesan belum dikirim. Periksa sesi dan editor Muse.']);
      assert.equal(store.isHeldDeliverySlotReleased(principal, taskId), true);
      assert.deepEqual(store.listTaskActions(principal, `telegram:${synthetic.botId}:${next.update_id}`), []);
    } else {
      assert.deepEqual(requests, [oldPrompt.text]);
      assert.equal(saved.task.problemCode, 'observation-held');
      assert.deepEqual(restartedSends,
        ['Pesan baru ini tidak dikirim ke Muse dan tidak masuk antrean. Pesan sebelumnya masih perlu diperiksa. Jangan kirim ulang dulu.']);
    }
  });
}

for (const mode of ['restart', 'reconnect', 'binding-mismatch', 'question', 'deferred-delivery',
  'uncertain-prompt', 'uncertain-delivery', 'notice-pending', 'notice-claimed', 'legacy-hold'] as const) {
  test(`app startup recovers the original General task: ${mode}`, { timeout: 5000 }, async () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-app-recovery-'));
    const databasePath = join(directory.path, 'bridge.sqlite');
    const config = parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile');
    const update = incoming(10);
    const input = readGeneralText(synthetic.botId, update);
    assert.ok(input);
    const { principal } = input;
    const { profileId, museAccountId } = config.binding;
    const history = [{ id: 'historical', turn: 'old-turn', role: 'assistant' }] satisfies MainChat['baseline']['messages'];
    const outgoing = { id: 'out', turn: 'active-turn', role: 'user' } as const;
    const progress: ChatMessage = { id: 'progress', turn: outgoing.turn, role: 'assistant', text: 'Already delivered progress' };
    const answer: ChatMessage = { id: 'answer', turn: outgoing.turn, role: 'assistant', text: 'Result awaiting delivery' };
    const conversationId = 'original-main';
    const unknownPrompt = mode === 'uncertain-prompt' || mode === 'notice-pending' || mode === 'notice-claimed' || mode === 'legacy-hold';
    const checkpoint = JSON.stringify(unknownPrompt ? { history } :
      { history, outgoingId: outgoing.id, turn: outgoing.turn });
    let taskId: string;
    {
      using store = openBridgeStore(databasePath, config.access);
      store.saveRoute(principal, { conversationId, profileId, title: 'General' });
      const admitted = store.admitGeneral(principal, { ...input, conversationId });
      assert.ok(admitted.decision === 'accepted');
      taskId = admitted.task.taskId;
      store.recordTaskCheckpoint(principal, taskId, { expectedRevision: 0, checkpoint, problemCode: null });
      const prompt = store.claimAction(principal, { kind: 'prompt', taskId }, 'original-prompt-worker');
      assert.ok(prompt.won);
      if (unknownPrompt) {
        store.recordOutcome(principal, prompt.action.actionId, prompt.claimToken, 'uncertain');
        if (mode === 'legacy-hold') store.recordTaskCheckpoint(principal, taskId,
          { expectedRevision: 1, checkpoint, problemCode: 'observation-held' });
        if (mode === 'notice-pending' || mode === 'notice-claimed') {
          store.holdGeneralObservation(principal, taskId, 'observation-held');
          if (mode === 'notice-claimed') assert.equal(store.claimGeneralHoldNotice(principal, taskId), 'observation');
        }
      } else {
        store.saveMessage(principal, { taskId, museMessageId: outgoing.id, position: 0, version: 1,
          role: 'requester', content: input.text });
        store.recordOutcome(principal, prompt.action.actionId, prompt.claimToken, 'confirmed', outgoing.id);
        for (const [index, message] of [progress, answer].entries()) {
          store.saveMessage(principal, { taskId, museMessageId: message.id, position: index + 1, version: 1,
            role: 'muse', content: message.text });
          if (message === answer && mode === 'question') {
            store.activateQuestion(principal, { taskId, museMessageId: answer.id, version: 1, options: ['choice'] });
            continue;
          }
          const delivery = store.prepareDelivery(principal, { taskId, deliveryId: `delivery-${message.id}`,
            source: { kind: 'message', museMessageId: message.id }, part: 0, version: 1,
            telegramTextPart: { kind: 'send', text: message.text } });
          if (message === answer && mode !== 'deferred-delivery' && mode !== 'uncertain-delivery') continue;
          const claim = store.claimAction(principal, { kind: 'delivery', deliveryId: delivery.deliveryId }, 'original-delivery-worker');
          assert.ok(claim.won);
          if (message === progress) store.recordOutcome(principal, claim.action.actionId, claim.claimToken, 'confirmed', '70');
          else if (mode === 'deferred-delivery') {
            store.recordOutcome(principal, claim.action.actionId, claim.claimToken, 'failed', 'telegram-rate-limited.1');
          } else store.recordOutcome(principal, claim.action.actionId, claim.claimToken, 'uncertain');
        }
      }
    }

    const readsWorkspace = mode === 'restart' || mode === 'reconnect';
    const preflight = readsWorkspace || mode === 'binding-mismatch';
    const restoresDelivery = readsWorkspace || mode === 'deferred-delivery';
    const stop = new AbortController();
    const sent = Promise.withResolvers<void>();
    const messages: { chatId: string; text: string }[] = [];
    const offsets: number[] = [];
    const calls: string[] = [];
    const page = { profileId, targetId: 'original-target', page: {} };
    let recoveryAttempts = 0;
    const recover: NonNullable<ManagedChat['recover']> = async (store, recoveryPrincipal, recoveryTaskId) => {
      recoveryAttempts++;
      calls.push('plan');
      assert.deepEqual(recoveryPrincipal, principal);
      assert.equal(recoveryTaskId, taskId);
      const plan = await planTaskRecovery({ store, browser: {
        hasBinding: (profile, account) => mode !== 'binding-mismatch' && profile === profileId && account === museAccountId,
        captureManualLoginGuard: () => () => true,
        async ensureReady() {
          if (mode === 'reconnect' && recoveryAttempts === 1) return { status: 'blocked', reason: 'control-disconnected' };
          return { status: 'ready', page };
        },
        async recheckReadyPage() { return { status: 'ready', page }; },
      } }, { principal: recoveryPrincipal, taskId: recoveryTaskId });
      if (plan.status === 'blocked') {
        if (plan.reason === 'control-disconnected') throw new WorkspaceBlocked(plan.reason, 'Synthetic disconnect');
        assert.equal(plan.reason, 'route-binding-mismatch');
        throw new Error('Recovery route unverified');
      }
      assert.equal(plan.route.conversationId, conversationId);
      assert.equal(plan.route.navigation.kind, 'main');
      assert.equal(plan.task.checkpoint, checkpoint);
      return {
        async read(prefix, confirmed) {
          calls.push('read');
          assert.deepEqual(prefix, history);
          assert.deepEqual(confirmed, outgoing);
          return { busy: true, messages: [...history, { ...outgoing, text: input.text },
            { id: 'late-historical', turn: history[0].turn, role: 'assistant' }, progress, answer] };
        },
        async waitForChange() { await sent.promise; },
      };
    };
    const result = await runApp(stop.signal, {
      preflight, readConfig: () => config, openStore: (_, access) => openBridgeStore(databasePath, access), report() {},
      workspace() {
        function prepare(): Promise<MainChat>;
        function prepare(preflight: true): Promise<UiStatus>;
        async function prepare(check = false): Promise<MainChat | UiStatus> {
          calls.push(check ? 'preflight' : 'prepare-prompt');
          assert.ok(check, 'Startup replayed a prompt');
          return 'ready';
        }
        return { prepare, recover, async disconnect() { calls.push('disconnect'); } };
      },
      transport: () => ({
        async getMe() { return { id: Number(synthetic.botId), is_bot: true }; },
        async getUpdates(options) {
          offsets.push(options?.offset ?? 0);
          if (offsets.length === 1) return [update, update];
          if (mode !== 'notice-claimed' && mode !== 'legacy-hold') await sent.promise;
          stop.abort();
          return [];
        },
        async sendMessage(chatId, text) {
          messages.push({ chatId, text });
          sent.resolve();
          return { message_id: 77, chat: { id: Number(chatId), type: 'private' } };
        },
      }),
    });

    assert.equal(result, 0);
    assert.deepEqual(offsets, [0, update.update_id + 1]);
    const expectedCalls = preflight ? ['preflight', 'plan'] : [];
    if (mode === 'reconnect') expectedCalls.push('plan');
    if (readsWorkspace) expectedCalls.push('read');
    assert.deepEqual(calls, [...expectedCalls, 'disconnect']);
    assert.deepEqual(messages, mode === 'notice-claimed' || mode === 'legacy-hold' ? [] : [{ chatId: principal.chatId,
      text: restoresDelivery ? answer.text : mode === 'uncertain-delivery' ?
        'BridgeMuse: pengiriman balasan ke Telegram belum terkonfirmasi. Perlu pemeriksaan.' :
        'BridgeMuse: status belum pasti. Perlu pemeriksaan.' }]);
    using store = openBridgeStore(databasePath, config.access);
    const saved = store.readTaskRecoverySnapshot(principal, taskId);
    assert.equal(saved.route.conversationId, conversationId);
    assert.equal(saved.task.checkpoint, checkpoint);
    assert.equal(saved.task.problemCode, readsWorkspace ? null : 'observation-held');
    const actions = saved.actions.map(({ kind, status, attempt, evidence, destination }) => {
      assert.deepEqual(destination, { kind: 'telegram', botId: principal.botId, chatId: principal.chatId, location: { kind: 'main' } });
      return [kind, status, attempt, evidence];
    });
    assert.deepEqual(actions, unknownPrompt ? [['prompt', 'uncertain', 1, null]] : [
      ['prompt', 'confirmed', 1, outgoing.id], ['delivery', 'confirmed', 1, '70'],
      ...(restoresDelivery ? [['delivery', 'confirmed', mode === 'deferred-delivery' ? 2 : 1, '77']] :
        mode === 'uncertain-delivery' ? [['delivery', 'uncertain', 1, null]] : []),
    ]);
    if (mode === 'question') {
      assert.equal(saved.task.status, 'waiting-input');
      assert.deepEqual(store.getActiveQuestion(principal, taskId)?.options, ['choice']);
    }
  });
}

for (const interruption of ['logout', 'unknown-login', 'control-loss'] as const) {
  test(`app holds a confirmed prompt after ${interruption} without replay or private diagnostics`,
    { timeout: 5000 }, async () => {
      const privateSentinel = 'synthetic-private-session-and-prompt';
      const config = parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile');
      using store = openBridgeStore(':memory:', config.access);
      const stop = new AbortController();
      const held = Promise.withResolvers<void>();
      const update = incoming(1, privateSentinel);
      const input = readGeneralText(synthetic.botId, update);
      assert.ok(input);
      const { principal } = input;
      const { profileId } = config.binding;
      const page = { page: {}, targetId: 'existing-target', profileId };
      const request: ChatMessage = { id: 'out', turn: 'turn', role: 'user', text: input.text };
      const sdk = {
        async authenticate() { return 'authenticated' as const; },
        async hasExactProfile(id: string) { return id === profileId; },
        async openProfilePage() { return assert.fail('Unexpected new tab'); },
      };
      const notices: string[] = [];
      const reports: string[] = [];
      const confirmedActions: unknown[] = [];
      const heldNotice = 'BridgeMuse: status belum pasti. Perlu pemeriksaan.';
      let interrupted = false;
      let submitted = 0;
      let recoveries = 0;
      let firstPoll = true;
      assert.equal(await runApp(stop.signal, {
        readConfig: () => config, openStore: () => store, report: line => reports.push(line),
        workspace(binding, alertOwner) {
          const session = new BrowserSession({ bindings: [binding], alertOwner, processControl: {
            async observe() {
              if (interrupted && interruption === 'control-loss') return { status: 'owned-disconnected' };
              return { status: 'owned-connected', processId: 'existing-process', sdk, surface: { status: 'present', page },
                occupancy: { windows: 1, pages: 1, startupPickerWindows: 0, peakWindows: 1, peakPages: 1, peakStartupPickerWindows: 0 } };
            },
            isCurrent: () => true,
            async relaunchIfStillDead() { return assert.fail('Unexpected new browser process'); },
          }, async observeMuse() {
            if (!interrupted) return { login: 'logged-in', editorReady: true };
            if (interruption === 'logout') return { login: 'logged-out' };
            throw new Error(privateSentinel);
          } });
          async function checkPage() {
            const checked = await session.recheckReadyPage(page);
            if (checked.status === 'blocked') throw new WorkspaceBlocked(checked.reason, privateSentinel);
            assert.equal(checked.page, page);
          }
          function prepare(): Promise<MainChat>;
          function prepare(preflight: true): Promise<UiStatus>;
          async function prepare(preflight = false): Promise<MainChat | UiStatus> {
            assert.equal(preflight, false);
            await checkPage();
            return {
              baseline: { messages: [], busy: false },
              async submit(text) { assert.equal(text, request.text); submitted++; },
              async read() { await checkPage(); return { messages: [request], busy: true }; },
              async waitForChange() { interrupted = true; },
            };
          }
          return {
            prepare,
            async recover() {
              recoveries++;
              await checkPage();
              return assert.fail('Unexpected recovery while the interruption persists');
            },
            async disconnect() {},
          };
        },
        transport: () => ({
          async getMe() { return { id: Number(synthetic.botId), is_bot: true }; },
          async getUpdates() {
            if (firstPoll) { firstPoll = false; return [update, update]; }
            await held.promise;
            stop.abort();
            return [];
          },
          async sendMessage(chatId, text) {
            assert.equal(chatId, principal.chatId);
            notices.push(text);
            if (text === heldNotice) {
              const route = store.findTelegramRoute(principal);
              assert.ok(route);
              const [task] = store.listActiveGeneralTasks(principal, route.conversationId);
              assert.equal(task.problemCode, 'observation-held');
              assert.deepEqual(store.listDeliveries(principal, task.taskId), []);
              confirmedActions.push(...store.listTaskActions(principal, task.taskId).map(({ kind, status, attempt }) =>
                [kind, status, attempt]));
              held.resolve();
            }
            return { message_id: notices.length, chat: { id: Number(chatId), type: 'private' } };
          },
        }),
      }), 0);
      assert.equal(submitted, 1);
      assert.deepEqual(confirmedActions, [['prompt', 'confirmed', 1]]);
      assert.deepEqual(notices, interruption === 'logout' ? ['BridgeMuse: silakan login manual di profil 01.', heldNotice] : [heldNotice]);
      assert.equal(recoveries, interruption === 'control-loss' ? 2 : 0);
      assert.deepEqual(reports, interruption === 'unknown-login' ? [] : ['messaging: recovery held']);
      assert.ok([...reports, ...notices].every(line => !line.includes(privateSentinel)));
    });
}

test('ambiguous private configuration is rejected without including a secret in the exception', () => {
  const json = JSON.stringify(synthetic);
  for (const bad of [json.slice(0, -1), `{"botId":"789",${json.slice(1)}`,
    `{"ownerTelegramUserId":"789",${json.slice(1)}`, JSON.stringify({ ...synthetic, botId: '789' })]) {
    assert.throws(() => parseTelegramConfig(bad, 'sample-profile'), error =>
      error instanceof Error && !error.message.includes(synthetic.token));
  }
});

test('opt-in preflight prepares once after identity, suppresses notices and polls only on ready', async () => {
  for (const status of ['ready', 'send-missing', 'open-uncertain', 'unexpected'] as const) {
    const stop = new AbortController();
    const calls: string[] = [];
    const reports: string[] = [];
    const result = await runApp(stop.signal, {
      preflight: true,
      readConfig: () => parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile'),
      transport: () => ({
        async getMe() { calls.push('getMe'); return { id: 123, is_bot: true }; },
        async getUpdates() { calls.push('poll'); stop.abort(); return []; },
        async sendMessage(): Promise<never> { calls.push('notice'); throw new Error('Unexpected notice'); },
      }),
      openStore: (_, access) => { calls.push('store'); return openBridgeStore(':memory:', access); },
      workspace(binding, alertOwner, reportStage) {
        calls.push(`workspace:${binding.profileId}`);
        function prepare(): Promise<MainChat>;
        function prepare(preflight: true): Promise<UiStatus>;
        async function prepare(preflight = false): Promise<MainChat | UiStatus> {
          assert.equal(preflight, true);
          calls.push('prepare');
          reportStage?.(status === 'unexpected' ? 'startup-cdp-session' : 'sdk-open');
          await alertOwner();
          if (status === 'open-uncertain') throw new WorkspaceBlocked(status, synthetic.token);
          if (status === 'unexpected') throw new Error(synthetic.token);
          return status;
        }
        return { prepare, async disconnect() { calls.push('disconnect'); } };
      },
      report: line => reports.push(line),
    });
    assert.equal(result, status === 'ready' ? 0 : 1);
    assert.deepEqual(calls, ['getMe', 'workspace:sample-profile', 'prepare',
      ...(status === 'ready' ? ['store', 'poll'] : []), 'disconnect']);
    assert.equal(reports[1], status === 'unexpected' ? 'BridgeMuse preflight: stage startup-cdp-session.' :
      'BridgeMuse preflight: stage sdk-open.');
    assert.equal(reports[2], status === 'open-uncertain' ? 'BridgeMuse preflight: blocked (open-uncertain).' :
      status === 'unexpected' ? 'BridgeMuse preflight: workspace unavailable.' : `BridgeMuse preflight: UI ${status}.`);
    assert.ok(reports.every(line => !line.includes(synthetic.token)));
  }
});

test('a second app including preflight cannot enter workspace control while the first disconnects', { timeout: 5_000 }, async () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-app-controller-'));
  const acquireController = () => lockLinuxController(join(directory.path, 'controller.lock'));
  const config = parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile');
  const disconnecting = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const stop = new AbortController();
  const reports: string[] = [];
  const common = { acquireController, readConfig: () => config, report: (line: string) => reports.push(line),
    transport: () => ({
      async getMe() { return { id: 123, is_bot: true }; },
      async getUpdates() { stop.abort(); return []; },
      async sendMessage() { return assert.fail('Unexpected message'); },
    }),
  };
  const first = runApp(stop.signal, { ...common, openStore: (_, access) => openBridgeStore(':memory:', access),
    workspace: () => ({ prepare: async () => assert.fail('Unexpected prepare'), async disconnect() {
      disconnecting.resolve();
      await finish.promise;
    } }),
  });
  try {
    await disconnecting.promise;
    for (const preflight of [false, true, 'check'] as const) {
      assert.equal(await runApp(new AbortController().signal, { ...common, preflight,
        workspace: () => assert.fail('Concurrent workspace creation'),
        openStore: () => assert.fail('Concurrent recovery'),
      }), 1);
    }
    assert.deepEqual(reports, ['BridgeMuse: controller (already-running).',
      'BridgeMuse preflight: controller (already-running).', 'BridgeMuse preflight: controller (already-running).']);
  } finally {
    finish.resolve();
    assert.equal(await first, 0);
  }
  using lock = acquireController();
});

for (const mode of ['free', 'ready', 'busy', 'legacy', 'not-main', 'window-drift', 'dead-after-attach'] as const) {
  test(`standard startup checks an occupied workspace before recovery and polling (${mode})`, { timeout: 5_000 }, async () => {
    const stop = new AbortController();
    const calls: string[] = [];
    const reports: string[] = [];
    const delivered = Promise.withResolvers<void>();
    const config = parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile');
    const workspace = { profileId: config.binding.profileId, targetId: 'work', windowId: 2, xWindow: '0x2' };
    const input = readGeneralText(synthetic.botId, incoming(510));
    assert.ok(input);
    const outgoing = { id: 'outgoing', role: 'user', turn: 'existing' } as const;
    const reply = { id: 'reply', role: 'assistant', turn: outgoing.turn, text: 'Observed during generation' } as const;
    let windowId = workspace.windowId;
    let isDead = false;
    const page: ChatPage = {
      async evaluate(probe: unknown, operation?: unknown) {
        if (mode === 'busy' && probe !== inspectMainChat) {
          await delivered.promise;
          return runInNewContext('undefined');
        }
        assert.equal(probe, inspectMainChat);
        if (mode === 'busy' && typeof operation === 'object' && operation && 'kind' in operation && operation.kind === 'read') {
          assert.deepEqual('outgoing' in operation && operation.outgoing, outgoing);
          return runInNewContext('snapshot', { snapshot: { busy: true, messages: [{ ...outgoing, text: input.text }, reply] } });
        }
        assert.deepEqual(operation, { kind: 'preflight', allowBusyObservation: true });
        calls.push('main probe');
        if (mode === 'window-drift') windowId++;
        // As with Puppeteer, the browser-side evaluator supplies the remote result.
        return runInNewContext('status', { status: mode === 'not-main' ? 'not-main' : 'ready' });
      },
      async evaluateHandle() { assert.fail('Startup must not insert a prompt'); },
    };
    const runtime: ManagedBrowser<ChatPage> = {
      sdk: {
        async authenticate() { return 'authenticated'; },
        async hasExactProfile(id) { return id === workspace.profileId; },
        async openProfilePage() { assert.fail('Restart must not open a target'); },
      },
      ownership: () => isDead ? 'dead' : 'owned', isConnected: () => !isDead,
      targets: () => [{ kind: 'page', id: workspace.targetId, url: 'https://muse.ai/' }],
      windows: () => [workspace.xWindow],
      async windowId() { return windowId; },
      async verifyTargets() { return true; },
      onTargetChange() {},
      isLivePage: (opened) => opened.page === page,
      pageUrl: () => 'https://muse.ai/',
      async closePicker() { assert.fail('Restart must not close a picker'); },
      async closeNormally() { assert.fail('Restart must not close the browser'); },
      async navigate() { assert.fail('Restart must not navigate'); },
      async disconnect() { calls.push('disconnect'); },
    };
    const result = await runApp(stop.signal, {
      readConfig: () => config,
      workspace(binding, alertOwner, reportStage, reportSendProblem) {
        const control = new LocalBrowserControl<ChatPage>({ profileIds: [workspace.profileId], reportStage,
          platform: {
            directoryStatus: () => mode === 'free' || isDead ? 'free' : 'locked',
            async launch() { calls.push('launch'); assert.fail('Standard startup must not launch here'); },
            async reconnect() {
              calls.push('reconnect');
              reportStage?.('startup-reconnect-provenance');
              if (mode === 'legacy') throw new Error(synthetic.token);
              return { browser: runtime, workspace, page: { ...workspace, page } };
            },
          },
          async prepareMuse() { return { isSafe: () => true }; },
        });
        return bindManagedChat(binding, control, async () => ({ login: 'logged-in', editorReady: true }),
          alertOwner, reportSendProblem, false, stage => {
            if (mode === 'dead-after-attach' && stage === 'startup-reconnect-main') isDead = true;
            reportStage?.(stage);
          });
      },
      openStore: (_, access) => {
        calls.push('store');
        const store = openBridgeStore(':memory:', access);
        if (mode === 'busy') {
          const { principal } = input;
          const conversationId = 'busy-general';
          store.saveRoute(principal, { conversationId, profileId: workspace.profileId, title: 'General' });
          const admitted = store.admitGeneral(principal, { ...input, conversationId });
          assert.equal(admitted.decision, 'accepted');
          const taskId = admitted.task.taskId;
          const claim = store.claimAction(principal, { kind: 'prompt', taskId }, 'original-worker');
          assert.ok(claim.won);
          store.confirmPrompt(principal, { ...claim.action, claimToken: claim.claimToken, outgoingId: outgoing.id }, {
            expectedRevision: 0, problemCode: null, checkpoint: JSON.stringify({ history: [], outgoingId: outgoing.id,
              turn: outgoing.turn, observation: { targetId: workspace.targetId, following: [] } }),
          });
        }
        return store;
      },
      transport: () => ({
        async getMe() { calls.push('identity'); return { id: 123, is_bot: true }; },
        async getUpdates() {
          calls.push('poll');
          if (mode === 'busy') await delivered.promise;
          stop.abort();
          return [];
        },
        async sendMessage(chatId, text) {
          assert.equal(mode, 'busy');
          assert.equal(text, reply.text);
          delivered.resolve();
          return { message_id: 81, chat: { id: Number(chatId), type: 'private' } };
        },
      }),
      report: line => reports.push(line),
    });
    const flow = {
      free: ['store', 'poll'], ready: ['reconnect', 'main probe', 'store', 'poll', 'disconnect'],
      busy: ['reconnect', 'main probe', 'store', 'poll', 'disconnect'],
      legacy: ['reconnect'], 'not-main': ['reconnect', 'main probe', 'disconnect'],
      'window-drift': ['reconnect', 'main probe', 'disconnect'],
      'dead-after-attach': ['reconnect', 'disconnect'],
    };
    assert.equal(result, mode === 'ready' || mode === 'free' || mode === 'busy' ? 0 : 1);
    assert.deepEqual(calls, ['identity', ...flow[mode]]);
    if (mode === 'ready' || mode === 'busy') assert.deepEqual(reports, ['BridgeMuse: stage startup-reconnect-verified.']);
    if (mode === 'legacy') assert.deepEqual(reports, ['BridgeMuse: workspace (startup-reconnect-provenance).']);
    if (mode === 'not-main') assert.deepEqual(reports, ['BridgeMuse: workspace (startup-reconnect-main).']);
    if (mode === 'dead-after-attach') assert.deepEqual(reports, ['BridgeMuse: workspace (preflight-browser-control-unavailable).']);
    assert.ok(reports.every(line => !line.includes(synthetic.token)));
  });
}

test('the default grammY client uses and disposes its own IPv4 keep-alive agent', async t => {
  const config = parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile');
  const stop = new AbortController();
  let usedAgent: Agent | undefined;
  const destroy = t.mock.method(Agent.prototype, 'destroy');
  const request = t.mock.method(https, 'request', (options: unknown) => {
    if (typeof options === 'object' && options && 'agent' in options && options.agent instanceof Agent) {
      usedAgent = options.agent;
    }
    throw new Error('Synthetic request stopped before opening a socket');
  });
  const result = await runApp(stop.signal, { readConfig: () => config, report() {},
    workspace: () => assert.fail('Unexpected workspace'), openStore: () => assert.fail('Unexpected store') });
  assert.equal(result, 1);
  assert.equal(request.mock.callCount(), 1);
  assert.ok(usedAgent && 'options' in usedAgent && typeof usedAgent.options === 'object' && usedAgent.options);
  assert.notEqual(usedAgent, https.globalAgent);
  assert.ok('family' in usedAgent.options && 'keepAlive' in usedAgent.options);
  assert.equal(usedAgent.options.family, 4);
  assert.equal(usedAgent.options.keepAlive, true);
  assert.ok(destroy.mock.calls.some(call => call.this === usedAgent));
});

test('one grammY poller verifies identity and stops on shutdown', async () => {
  const stop = new AbortController();
  const calls: string[] = [];
  const api = {
    async sendMessage(): Promise<never> { throw new Error('Unexpected delivery'); },
    async getMe() { calls.push('getMe'); return { id: 123, is_bot: true }; },
    async getUpdates() { calls.push('getUpdates'); stop.abort(); return []; },
  };
  const result = await runApp(stop.signal, {
    readConfig: () => parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile'), transport: () => api,
    openStore: (_, access) => openBridgeStore(':memory:', access),
    workspace: () => ({ async prepare() { throw new Error('Unexpected browser'); }, async disconnect() {} }),
  });
  assert.equal(result, 0);
  assert.deepEqual(calls, ['getMe', 'getUpdates']);
});

for (const stage of ['polling', 'receive'] as const) test(`runtime diagnostics identify ${stage} without private data`, async () => {
  const config = parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile');
  using store = openBridgeStore(':memory:', config.access);
  const reports: string[] = [];
  const result = await runApp(new AbortController().signal, {
    readConfig: () => config, openStore: () => store, report: line => reports.push(line),
    workspace: () => ({ async prepare() { return assert.fail('Unexpected browser'); }, async disconnect() {} }),
    transport: token => ({
      async getMe() { return { id: 123, is_bot: true }; },
      async sendMessage() { return assert.fail('Unexpected delivery'); },
      async getUpdates() {
        if (stage === 'polling') throw new GrammyError(token, { ok: false, error_code: 409, description: token }, 'getUpdates', { token });
        store.close();
        return [incoming(1, token)];
      },
    }),
  });
  assert.equal(result, 1);
  assert.deepEqual(reports, [stage === 'polling' ? 'BridgeMuse: polling (conflict).' : 'BridgeMuse: receive (unavailable).']);
});

test('startup reports fixed diagnostics without exposing errors, payloads or identity', async () => {
  for (const [scenario, label] of [
    ['config', 'config (unavailable)'], ['transport', 'transport (unavailable)'],
    ['identity', 'identity (mismatch)'], ['unknown', 'getMe (unexpected)'],
    ['api', 'getMe (api-rejected)'], ['http', 'getMe (transport-unclassified)'],
    ['workspace', 'workspace (unavailable)'],
  ]) {
    const reports: string[] = [];
    const calls: string[] = [];
    const result = await runApp(new AbortController().signal, {
      readConfig: () => parseTelegramConfig(JSON.stringify({ ...synthetic,
        ownerTelegramUserId: scenario === 'config' ? '123' : '456' }), 'sample-profile'),
      transport(token) {
        if (scenario === 'transport') throw new Error(token);
        return {
          async sendMessage(): Promise<never> { throw new Error('Unexpected delivery'); },
          async getMe() {
            calls.push('getMe');
            if (scenario === 'unknown') throw Object.assign(new Error(token), { code: 'ECONNRESET' });
            if (scenario === 'api') throw new GrammyError(token, { ok: false, error_code: 500, description: token },
              'getMe', { token });
            if (scenario === 'http') throw new HttpError(token, Object.assign(new Error(token), { code: 'ENOTFOUND' }));
            return { id: scenario === 'identity' ? 789 : 123, is_bot: true };
          },
          async getUpdates() { throw new Error('Unexpected poll'); },
        };
      },
      workspace() { calls.push('workspace'); throw new Error(synthetic.token); },
      report: (line: string) => reports.push(line),
    });
    assert.equal(result, 1);
    assert.deepEqual(calls, ['config', 'transport'].includes(scenario) ? [] :
      scenario === 'workspace' ? ['getMe', 'workspace'] : ['getMe']);
    assert.deepEqual(reports, [`BridgeMuse: ${label}.`]);
  }
});

for (const scenario of ['recover', 'exhausted', 'aborted-before-start', 'aborted-during-delay']) {
  test(`startup getMe retry: ${scenario}`, async () => {
    const stop = new AbortController();
    const calls: string[] = [];
    const reports: string[] = [];
    let attempts = 0;
    if (scenario === 'aborted-before-start') stop.abort();
    const result = await runApp(stop.signal, {
      preflight: 'check',
      report: line => reports.push(line),
      readConfig() {
        calls.push('config');
        return parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile');
      },
      transport: () => ({
        async getMe(signal) {
          calls.push('getMe');
          assert.equal(signal, stop.signal);
          attempts++;
          if (scenario === 'aborted-during-delay') setImmediate(() => stop.abort());
          if (attempts === 1 || scenario === 'exhausted') {
            const network = Object.assign(new Error(synthetic.token), { code: attempts === 1 ? 'ECONNRESET' : 'EAI_AGAIN' });
            throw new HttpError(synthetic.token, attempts === 1 ? network : new TypeError('fetch failed', { cause: network }));
          }
          return { id: 123, is_bot: true };
        },
        async getUpdates() { return assert.fail('Unexpected poll'); },
        async sendMessage() { return assert.fail('Unexpected send'); },
      }),
      workspace() {
        calls.push('workspace');
        function prepare(): Promise<MainChat>;
        function prepare(preflight: true): Promise<UiStatus>;
        async function prepare(preflight = false): Promise<MainChat | UiStatus> {
          assert.ok(preflight);
          return 'ready';
        }
        return { prepare, async disconnect() {}, async closePreflight() {} };
      },
    });
    assert.equal(result, scenario === 'recover' ? 0 : 1);
    assert.deepEqual(calls, scenario === 'aborted-before-start' ? [] : scenario === 'aborted-during-delay' ? ['config', 'getMe'] :
      ['config', 'getMe', 'getMe', ...(scenario === 'recover' ? ['workspace'] : [])]);
    assert.equal(reports[0], scenario === 'recover' ? 'BridgeMuse preflight: bot verified; preparing workspace.' :
      scenario === 'exhausted' ? 'BridgeMuse preflight: getMe (transport-transient).' : 'BridgeMuse preflight: cancelled.');
  });
}
