import assert from 'node:assert/strict';
import test from 'node:test';
import { GrammyError, HttpError } from 'grammy';
import { openBridgeStore } from '../../../src/database/bridge-store.ts';
import { mirrorMessage, mirrorReplies } from '../../../src/features/messaging/replies.ts';
import { splitText, type DeliverText } from '../../../src/features/messaging/text-delivery.ts';
import { generalSender, TelegramRateLimited } from '../../../src/telegram/delivery.ts';
import { owner, trustedAccess } from '../../database/fixtures.ts';

function admit(store: ReturnType<typeof openBridgeStore>) {
  const principal = owner('bot-a', { kind: 'main' });
  store.saveRoute(principal, { conversationId: 'main', profileId: 'profile-a', title: 'General' });
  const input = store.admitGeneral(principal, { conversationId: 'main', messageId: 1, updateId: 1, text: 'ask' });
  assert.ok(input.decision === 'accepted');
  return { store, principal, task: input.task, signal: { aborted: false } };
}

test('Telegram distinguishes definite rejection from an unknown effect without exposing private data', async () => {
  const cases = [
    { code: 'api-rejected.400', status: 'failed', respond: () => { throw new GrammyError('private error',
      { ok: false, error_code: 400, description: 'private error' }, 'sendMessage', { text: 'private payload' }); } },
    { code: 'api-rejected.500', status: 'uncertain', respond: () => { throw new GrammyError('private error',
      { ok: false, error_code: 500, description: 'private error' }, 'sendMessage', { text: 'private payload' }); } },
    { code: 'transport-unconfirmed', status: 'uncertain', respond: () => {
      throw new HttpError('private URL', new Error('private payload'));
    } },
    { code: 'transport-unconfirmed', status: 'uncertain', respond: () => {
      throw new HttpError('private URL', Object.assign(new Error('private payload'), { code: 'ETIMEDOUT' }));
    } },
    { code: 'transport-unconfirmed', status: 'uncertain', respond: () => {
      throw new HttpError('private URL', Object.assign(new Error('private payload'), { code: 'ECONNRESET', syscall: 'read' }));
    } },
    { code: 'receipt-invalid', status: 'uncertain', respond: () => ({ message_id: 0, chat: { id: 1, type: 'private' } }) },
  ];
  for (const { code, status, respond } of cases) {
    using store = openBridgeStore(':memory:', trustedAccess());
    const reports: string[] = [];
    const context = { ...admit(store), report: (line: string) => reports.push(line) };
    let calls = 0;
    const send = generalSender({ async getMe() { throw new Error('Unexpected identity query'); },
      async getUpdates() { return []; }, async sendMessage() { calls++; return respond(); } },
    context.principal.botId, context.principal.chatId);
    const reply = { id: 'response', turn: 'turn', role: 'assistant', text: 'private payload' } as const;
    await assert.rejects(mirrorMessage(context, reply, 1, send),
      status === 'failed' ? /^Error: Delivery rejected$/u : /^Error: Delivery unconfirmed$/u);
    await assert.rejects(mirrorMessage(context, reply, 1, send), /Earlier delivery unresolved/u);
    assert.equal(calls, 1);
    const [claim] = store.listTaskActions(context.principal, context.task.taskId);
    assert.deepEqual([claim.status, claim.attempt, claim.evidence], [status, 1, `telegram-${code}`]);
    assert.deepEqual(reports, [`messaging: Telegram delivery ${code}`]);
  }
});

test('the stored claim owns the bounded retry after a proven pre-send failure', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  using store = openBridgeStore(':memory:', trustedAccess());
  const context = admit(store);
  const { principal, task } = context;
  const reply = { id: 'response', turn: 'turn', role: 'assistant', text: 'Stored reply' } as const;
  let calls = 0;
  const send = generalSender({ async getMe() { return assert.fail('Unexpected identity query'); },
    async getUpdates() { return assert.fail('Unexpected poll'); }, async sendMessage() {
      if (++calls === 1) throw new HttpError('private URL', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
      return { message_id: 10, chat: { id: Number(principal.chatId), type: 'private' } };
    } }, principal.botId, principal.chatId);
  await assert.rejects(mirrorMessage(context, reply, 1, send), /retry pending/);
  const [failed] = store.listTaskActions(principal, task.taskId);
  assert.equal(failed.status, 'failed');
  assert.match(failed.evidence ?? '', /^telegram-transport-before-send\.\d+$/);
  await assert.rejects(mirrorMessage(context, reply, 1, send), /retry pending/);
  assert.equal(calls, 1);
  t.mock.timers.tick(250);
  await mirrorMessage(context, reply, 1, send);
  await mirrorMessage(context, reply, 1, send);
  assert.equal(calls, 2);
  const [confirmed] = store.listTaskActions(principal, task.taskId);
  assert.deepEqual([confirmed.status, confirmed.attempt, confirmed.evidence], ['confirmed', 2, '10']);
});

test('plain text parts preserve multilingual lines, avoid splitting emoji, and edit only changed parts', async () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const context = admit(store);
  const telegram = new Map<string, string>();
  const operations: string[] = [];
  let nextId = 0;
  const send: DeliverText = async (_target, text, change) => {
    const id = change?.messageId ?? String(++nextId);
    operations.push(`${change?.kind ?? 'send'}:${id}`);
    if (change?.kind === 'delete') telegram.delete(id);
    else telegram.set(id, text);
    return id;
  };
  const message = { id: 'response', turn: 'turn', role: 'assistant' } as const;
  const head = 'a'.repeat(4095);
  const long = `${head}🙂\n${'界'.repeat(4093)}akhir`;
  assert.equal(splitText(long)[0], head);
  await mirrorMessage(context, { ...message, text: long }, 1, send);
  const correction = long.replace('界界', '世界');
  await mirrorMessage(context, { ...message, text: correction }, 1, send);
  assert.deepEqual(operations, ['send:1', 'send:2', 'send:3', 'edit:2']);
  assert.equal([...telegram.values()].join(''), correction);
  const shorter = 'Réponse\n第二行';
  await mirrorMessage(context, { ...message, text: shorter }, 1, send);
  assert.deepEqual(operations.slice(4), ['edit:1', 'delete:3', 'delete:2']);
  const expanded = `${head}🙂\nlagi`;
  await mirrorMessage(context, { ...message, text: expanded }, 1, send);
  await mirrorMessage(context, { ...message, text: expanded }, 1, send);
  await mirrorMessage(context, { ...message, id: 'later', text: 'Terpisah' }, 2, send);
  assert.deepEqual([...telegram.values()], [...splitText(expanded), 'Terpisah']);
  const final = `${expanded}${'尾'.repeat(4096)}`;
  await assert.rejects(mirrorMessage(context, { ...message, text: final }, 1, send), /preserve Telegram order/);
  assert.deepEqual([...telegram.values()], [...splitText(expanded), 'Terpisah']);
  const saved = store.listDeliveries(context.principal, context.task.taskId);
  assert.deepEqual(saved.find(row => row.version === 2)?.telegramTextPart,
    { kind: 'edit', messageId: '2', text: splitText(correction)[1] });
});

test('only the definitely rejected stored part is retried and its attempt limit survives a new observer', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  using store = openBridgeStore(':memory:', trustedAccess());
  const context = admit(store);
  const message = { id: 'response', turn: 'turn', role: 'assistant', text: `${'a'.repeat(4096)}tail` } as const;
  const calls: string[] = [];
  const send: DeliverText = async (_target, text) => {
    calls.push(text);
    if (text === 'tail') throw new TelegramRateLimited(1);
    return '10';
  };
  await assert.rejects(mirrorMessage(context, message, 1, send), /retry pending/);
  await assert.rejects(mirrorMessage(context, message, 1, send), /retry pending/);
  t.mock.timers.tick(1000);
  await assert.rejects(mirrorMessage(context, message, 1, send), /rejected/);
  await assert.rejects(mirrorMessage(context, message, 1, send), /unresolved/);
  assert.deepEqual(calls, ['a'.repeat(4096), 'tail', 'tail']);
  assert.deepEqual(store.listTaskActions(context.principal, context.task.taskId).map(action => [action.status, action.attempt]),
    [['confirmed', 1], ['failed', 2]]);
});

test('text splitting moves a cut to cover whitespace without splitting Unicode or changing the text', async () => {
  const samples = [
    `${'a'.repeat(4094)}🙂\n\t`,
    `左${' '.repeat(7000)}右`,
    `${' '.repeat(4094)}🙂\n${' '.repeat(100)}界`,
  ];
  for (const text of samples) {
    const parts = splitText(text);
    assert.equal(parts.join(''), text);
    assert.ok(parts.every(part => part.trim() && part.length <= 4096 && part.isWellFormed()));
  }
  assert.deepEqual(splitText(`${' '.repeat(4095)}🙂`), []);
  assert.deepEqual(splitText(`x${' '.repeat(8191)}y`), []);
  using store = openBridgeStore(':memory:', trustedAccess());
  const context = admit(store);
  const message = { id: 'response', turn: 'turn', role: 'assistant' } as const;
  const original = `${'x'.repeat(4096)}tail`;
  let sent = 0;
  await mirrorMessage(context, { ...message, text: original }, 1, async () => String(++sent));
  await assert.rejects(mirrorMessage(context, { ...message, text: `x${' '.repeat(4096)}` }, 1, async () => {
    assert.fail('Impossible correction must not edit, delete or send a part');
  }), /Text part cannot be delivered/);
  assert.equal(store.listDeliveries(context.principal, context.task.taskId).length, 2);
});

for (const outcome of ['unattempted', 'definitely rejected', 'ambiguous'] as const) {
  test(`shortening a reply reconciles only confirmed parts when the old tail was ${outcome}`, async () => {
    using store = openBridgeStore(':memory:', trustedAccess());
    const context = admit(store);
    const { principal, task, signal } = context;
    const message = { id: 'response', turn: 'turn', role: 'assistant', text: `${'a'.repeat(4096)}obsolete` } as const;
    const initial = mirrorMessage(context, message, 1, async (_target, text) => {
      if (text !== 'obsolete') {
        signal.aborted = outcome === 'unattempted';
        return '1';
      }
      if (outcome === 'definitely rejected') throw new TelegramRateLimited(60);
      throw new Error('Confirmation lost');
    });
    if (outcome === 'unattempted') {
      await initial;
      signal.aborted = false;
      store.prepareDelivery(principal, { taskId: task.taskId, deliveryId: 'old-pending', version: 1, part: 1,
        source: { kind: 'message', museMessageId: message.id }, telegramTextPart: { kind: 'send', text: 'obsolete' } });
    } else {
      await assert.rejects(initial, outcome === 'ambiguous' ? /unconfirmed/ : /retry pending/);
    }
    const send: DeliverText = async (_target, text, change) => {
      assert.equal(text, 'corrected');
      assert.deepEqual(change, { kind: 'edit', messageId: '1' });
      return '1';
    };
    const correction = mirrorMessage(context, { ...message, text: 'corrected' }, 1,
      outcome === 'ambiguous' ? async () => { assert.fail('Unknown tail must hold the correction'); } : send);
    if (outcome === 'ambiguous') await assert.rejects(correction, /Earlier delivery unresolved/);
    else await correction;
    const actions = store.listTaskActions(principal, task.taskId);
    if (outcome === 'unattempted') {
      assert.throws(() => store.claimAction(principal, { kind: 'delivery', deliveryId: 'old-pending' }, 'stale'));
    } else if (outcome === 'definitely rejected') {
      const failed = actions.find(action => action.status === 'failed');
      assert.ok(failed?.evidence);
      const evidence = failed.evidence;
      assert.throws(() => store.retryDelivery(principal, failed.actionId, { expectedAttempt: 1, holderId: 'stale', evidence }));
    }
    assert.equal(actions.length, outcome === 'definitely rejected' ? 3 : 2);
  });
}

test('a correction observed during cooldown never sends the obsolete tail once due', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  using store = openBridgeStore(':memory:', trustedAccess());
  const context = admit(store);
  const outgoing = { id: 'out', role: 'user', turn: 'turn', text: 'ask' } as const;
  const reply = { id: 'response', role: 'assistant', turn: 'turn', text: `${'a'.repeat(4096)}obsolete` } as const;
  const correction = { ...reply, text: 'corrected' };
  const calls: string[] = [];
  let waits = 0;
  await mirrorReplies(context, { outgoing, baseline: { messages: [] }, snapshot: { busy: true, messages: [outgoing, reply] },
    chat: {
      async read() { return { busy: true, messages: [outgoing, correction] }; },
      async waitForChange() {
        if (++waits === 1) t.mock.timers.tick(60_000);
        else context.signal.aborted = true;
      },
    } }, async (_target, text, change) => {
    calls.push(text);
    if (text === 'obsolete') throw new TelegramRateLimited(60);
    if (text === 'corrected') assert.equal(change?.messageId, '1');
    return '1';
  });
  assert.deepEqual(calls, ['a'.repeat(4096), 'obsolete', 'corrected']);
  assert.equal(store.listTaskActions(context.principal, context.task.taskId).find(action => action.status === 'failed')?.attempt, 1);
});

test('a correction can keep a confirmed part whose superseded deletion was rejected', async () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const context = admit(store);
  const head = 'a'.repeat(4096);
  const middle = 'b'.repeat(4096);
  const original = { id: 'response', turn: 'turn', role: 'assistant', text: `${head}${middle}tail` } as const;
  let lastId = 0;
  await mirrorMessage(context, original, 1, async () => String(++lastId));
  const deletes: string[] = [];
  await assert.rejects(mirrorMessage(context, { ...original, text: head }, 1, async (_target, _text, change) => {
    assert.equal(change?.kind, 'delete');
    deletes.push(change.messageId);
    if (change.messageId === '2') throw new TelegramRateLimited(60);
    return change.messageId;
  }), /retry pending/);
  assert.deepEqual(deletes, ['3', '2']);
  await mirrorMessage(context, { ...original, text: `${head}${middle}` }, 1, async () => {
    assert.fail('Both desired parts are still confirmed; the old deletion must not be attempted');
  });
});
