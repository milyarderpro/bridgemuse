import assert from 'node:assert/strict';
import test from 'node:test';
import { AbortController } from 'abort-controller';
import { runApp } from '../src/app.ts';
import { parseTelegramConfig } from '../src/config/telegram.ts';
import { openBridgeStore } from '../src/database/bridge-store.ts';
import { WorkspaceBlocked, type ChatMessage, type MainChat, type UiStatus } from '../src/muse/main-chat.ts';
import { readGeneralText } from '../src/telegram/general.ts';

const synthetic = { token: '123:synthetic_secret', botId: '123', ownerTelegramUserId: '456', museAccountId: 'sample' };

function incoming(id: number) {
  return { update_id: id, message: { message_id: id + 10, date: 100,
    from: { id: 456, first_name: 'Owner', is_bot: false },
    chat: { id: 456, type: 'private', first_name: 'Owner' }, text: 'synthetic\nrequest' } } as const;
}

test('entry keeps polling while one claimed turn mirrors progress and result to General in order',
  { timeout: 5000 }, async () => {
    const stop = new AbortController();
    const config = parseTelegramConfig(JSON.stringify(synthetic), 'sample-profile');
    using store = openBridgeStore(':memory:', config.access);
    const input = readGeneralText('123', incoming(1));
    assert.ok(input);
    const { principal } = input;
    const calls: string[] = [];
    const offsets: number[] = [];
    const submitted = Promise.withResolvers<void>();
    const secondPoll = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    const history = [{ id: 'old', turn: 'prior', role: 'assistant' }] satisfies MainChat['baseline']['messages'];
    const outgoing: ChatMessage = { id: 'out', turn: 'new', role: 'user', text: input.text };
    const progress: ChatMessage = { id: 'a', turn: 'new', role: 'assistant', text: 'progress' };
    const answer: ChatMessage = { id: 'b', turn: 'new', role: 'assistant', text: 'answer\nline' };
    const late = { id: 'late', turn: 'prior', role: 'assistant' } as const;
    let reads = 0;
    const chat: MainChat = {
      baseline: { busy: false, messages: history },
      async submit(instruction) {
        calls.push('submit');
        assert.equal(instruction, input.text);
        submitted.resolve();
        await secondPoll.promise;
      },
      async read(prefix, confirmed) {
        assert.deepEqual(prefix, history);
        assert.deepEqual(confirmed, reads === 0 ? undefined : { id: 'out', turn: 'new', role: 'user' });
        reads++;
        const messages = [...history, outgoing, late, progress];
        if (reads >= 3) messages.push(answer);
        return { messages, busy: true };
      },
      async waitForChange() {
        if (reads === 3) {
          stop.abort();
          done.resolve();
        }
      },
    };
    const result = await runApp(stop.signal, {
      readConfig: () => config,
      openStore: () => store,
      workspace(binding) {
        assert.equal(binding.profileId, 'sample-profile');
        function prepare(): Promise<MainChat>;
        function prepare(preflight: true): Promise<UiStatus>;
        async function prepare(preflight = false): Promise<MainChat | UiStatus> {
          if (preflight) throw new Error('Unexpected preflight');
          return chat;
        }
        return { prepare, async disconnect() { calls.push('disconnect'); } };
      },
      transport: () => ({
        async getMe() { return { id: 123, is_bot: true }; },
        async getUpdates(options) {
          offsets.push(options?.offset ?? 0);
          if (offsets.length === 1) return [incoming(1), incoming(1)];
          if (offsets.length === 2) {
            await submitted.promise;
            secondPoll.resolve();
            return [incoming(2)];
          }
          await done.promise;
          return [];
        },
        async sendMessage(chatId, text) {
          assert.equal(chatId, '456');
          if (text === 'progress' || text === 'answer\nline') {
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
    assert.deepEqual(offsets, [0, 2, 3]);
    assert.deepEqual(calls, ['submit', 'Muse masih sibuk. Pesan ini belum dikirim. Silakan kirim lagi nanti.',
      'progress', 'answer\nline', 'disconnect']);
  });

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

test('invalid configuration, mismatched bot and transport failures never expose secrets or poll', async () => {
  for (const scenario of ['config', 'identity', 'transport']) {
    const reports: string[] = [];
    const calls: string[] = [];
    const result = await runApp(new AbortController().signal, {
      readConfig: () => parseTelegramConfig(JSON.stringify({ ...synthetic,
        ownerTelegramUserId: scenario === 'config' ? '123' : '456' }), 'sample-profile'),
      transport(token) {
        return {
          async sendMessage(): Promise<never> { throw new Error('Unexpected delivery'); },
          async getMe() {
            calls.push('getMe');
            if (scenario === 'transport') throw new Error(token);
            return { id: 789, is_bot: true };
          },
          async getUpdates() { throw new Error('Unexpected poll'); },
        };
      },
      report: (line: string) => reports.push(line),
    });
    assert.equal(result, 1);
    assert.deepEqual(calls, scenario === 'config' ? [] : ['getMe']);
    assert.deepEqual(reports, ['BridgeMuse: configuration or service unavailable.']);
  }
});
