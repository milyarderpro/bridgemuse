import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { inspectMainChat, prepareMainChat, type ChatPage } from '../../src/muse/main-chat.ts';

function composer() {
  const effects = { writes: 0, inputs: 0, clicks: 0 };
  const form = {
    contains: (element: Control) => element.form === form,
    querySelectorAll: () => editors,
  };
  class Control {
    form: object | null = form;
    title = '';
    innerText = '';
    enabled = true;
    visible = true;
    checkVisibility() { return this.visible; }
    getClientRects() { return [1]; }
    matches() { return this.enabled; }
    closest() { return null; }
    getAttribute() { return this.label; }
    click() { effects.clicks++; }
    label: string;
    constructor(label: string) { this.label = label; }
  }
  class Editor extends Control {
    readOnly = false;
    draft = '';
    get value() { return this.draft; }
    set value(text: string) { effects.writes++; this.draft = text; }
    dispatchEvent() { effects.inputs++; }
  }
  const editor = new Editor('');
  const send = new Control('Send');
  const chats = new Control('Chats\nOpen chat and side chats');
  const buttons = [chats, send];
  const links: Control[] = [];
  const editors = [editor];
  const location = { origin: 'https://muse.ai', pathname: '/', search: '', hash: '' };
  const document = {
    querySelector() { return null; },
    querySelectorAll(selector: string) {
      if (selector === 'textarea') return editors;
      if (selector.startsWith('button')) return selector.includes('a,') ? [...buttons, ...links] : buttons;
      if (selector === '[data-message-id]' && !allowHistory) assert.fail('preflight inspected history');
      return [];
    },
  };
  const scope = { location, document };
  Object.assign(scope, { top: scope });
  let allowHistory = true;
  const execute = (kind: string) => {
    allowHistory = kind !== 'preflight';
    return runInNewContext(`(${inspectMainChat.toString()})(operation)`, {
      window: scope, HTMLButtonElement: Control, HTMLTextAreaElement: Editor, Event,
      operation: kind === 'preflight' ? { kind } : { kind, text: 'sample', baseline: { messages: [], busy: false } },
    });
  };
  return { execute, editor, editors, location, buttons, links, send, chats, effects, Control };
}

test('page probe rejects side chats, foreign drafts and disabled or duplicated editors', () => {
  const { execute, editor, editors, location } = composer();
  assert.ok(execute('read'));
  location.pathname = '/thread/other';
  assert.equal(execute('read'), undefined);
  location.pathname = '/';
  editor.value = 'foreign draft';
  assert.equal(execute('insert'), undefined);
  assert.equal(editor.value, 'foreign draft');
  editor.value = '';
  editor.readOnly = true;
  assert.equal(execute('read'), undefined);
  editor.readOnly = false;
  editors.push(editor);
  assert.equal(execute('read'), undefined);
  editors.pop();
});

test('preflight reports the same Send guards as insertion and click, without reading history or changing the page', () => {
  for (const [issue, expected] of [['missing', 'send-missing'], ['hidden', 'send-missing'], ['disabled', 'send-disabled'],
    ['duplicate', 'send-ambiguous'], ['unrelated', 'send-unbound'], ['unowned', 'send-unbound']]) {
    const { execute, editor, effects, send, buttons, Control } = composer();
    if (issue === 'missing') buttons.pop();
    if (issue === 'hidden') send.visible = false;
    if (issue === 'disabled') send.enabled = false;
    if (issue === 'duplicate') buttons.push(new Control('Send'));
    if (issue === 'unrelated') send.form = {};
    if (issue === 'unowned') editor.form = send.form = null;
    assert.equal(execute('preflight'), expected, issue);
    assert.equal(execute('insert'), undefined, issue);
    assert.equal(editor.value, '');
    assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
    editor.draft = 'sample';
    assert.equal(execute('send'), undefined, issue);
    assert.equal(effects.clicks, 0);
  }
  const { execute, effects } = composer();
  assert.equal(execute('preflight'), 'ready');
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
  assert.ok(execute('insert'));
  assert.ok(execute('send'));
  assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: 1 });
});

test('same-document logout with retained composer vetoes insertion and click despite initial login', () => {
  for (const issue of ['no Chats', 'login link', 'aria login', 'login button']) {
    for (const afterInput of [false, true]) {
      const { execute, editor, effects, chats, links, buttons, Control } = composer();
      assert.ok(execute('read'));
      if (afterInput) assert.ok(execute('insert'));
      if (issue === 'no Chats') chats.visible = false;
      if (issue === 'login link') links.push(Object.assign(new Control(''), { innerText: 'Log in' }));
      if (issue === 'aria login') links.push(new Control('Sign in'));
      if (issue === 'login button') buttons.push(new Control('Log in'));
      assert.equal(execute(afterInput ? 'send' : 'insert'), undefined, issue);
      assert.equal(editor.value, afterInput ? 'sample' : '');
      assert.equal(effects.writes, Number(afterInput));
      assert.equal(effects.inputs, Number(afterInput));
      assert.equal(effects.clicks, 0);
    }
  }
});

test('managed preparation rechecks the same target and runs only the read-only preflight operation', async () => {
  const { execute, buttons, send, effects } = composer();
  buttons.pop();
  const calls: string[] = [];
  const page: ChatPage = {
    async evaluate(inspect: unknown, operation?: unknown) {
      assert.equal(inspect, inspectMainChat);
      assert.ok(operation && typeof operation === 'object' && 'kind' in operation);
      if (operation.kind !== 'read') assert.deepEqual(operation, { kind: 'preflight' });
      const kind = String(operation.kind);
      calls.push(kind);
      return execute(kind);
    },
  };
  const ready = { status: 'ready', page: { page, profileId: 'profile', targetId: 'main' } } as const;
  const session = {
    hasBinding: () => true, captureManualLoginGuard: () => () => true,
    async ensureReady() { calls.push('ensure'); return ready; },
    async recheckReadyPage(workspace: typeof ready.page) {
      assert.equal(workspace, ready.page);
      calls.push('recheck');
      return ready;
    },
  };
  const profile = { profileId: 'profile', museAccountId: 'sample' };
  assert.deepEqual(await prepareMainChat(session, profile, true), { status: 'send-missing' });
  assert.deepEqual(calls, ['ensure', 'recheck', 'preflight']);
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
  calls.length = 0;
  buttons.push(send);
  const checked = await prepareMainChat(session, profile, true);
  assert.ok(checked.status === 'ready');
  assert.deepEqual(calls, ['ensure', 'recheck', 'preflight']);
  await checked.prepare();
  assert.deepEqual(calls, ['ensure', 'recheck', 'preflight', 'recheck', 'read']);
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
});

test('submission rejects a changed target before input and stale Flight login after input', async () => {
  for (const change of ['target', 'logout']) {
    const { execute, links, Control, effects, editor } = composer();
    let loginChecks = 0;
    const page: ChatPage = {
      async evaluate(inspect: unknown, operation?: unknown) {
        if (inspect !== inspectMainChat) {
          loginChecks++;
          // Initial Flight props remain authenticated in the very same document.
          return { login: 'logged-in', editorReady: false };
        }
        assert.ok(operation && typeof operation === 'object' && 'kind' in operation);
        const result = execute(String(operation.kind));
        if (operation.kind === 'insert') links.push(new Control('Log in'));
        return result;
      },
    };
    const workspace = { page, profileId: 'profile', targetId: 'original' };
    const ready = { status: 'ready', page: workspace } as const;
    const session = {
      hasBinding: () => true, captureManualLoginGuard: () => () => true,
      async ensureReady() { return ready; }, async recheckReadyPage() { return ready; },
    };
    const chat = await prepareMainChat(session, { profileId: 'profile', museAccountId: 'sample' });
    if (change === 'target') workspace.targetId = 'replaced';
    await assert.rejects(chat.submit('sample', { aborted: false }), /Workspace changed|Send unverified/);
    assert.equal(loginChecks, change === 'logout' ? 1 : 0);
    assert.equal(editor.value, change === 'logout' ? 'sample' : '');
    assert.equal(effects.clicks, 0);
  }
});

test('DOM reader ignores sidebar, menu and activity while requiring unique message and turn identities', () => {
  const row = (id: string, role: string, turn = 'turn') => ({
    dataset: { messageId: id, messageRole: role, messageTurnId: turn }, innerText: id,
    closest: () => null, querySelector: () => null, checkVisibility: () => true, getClientRects: () => [1],
  });
  const rows = [row('menu', 'assistant'), row('activity', 'status'), row('input', 'user'), row('answer', 'assistant')];
  const document = {
    querySelector: () => null,
    querySelectorAll(selector: string) {
      if (selector === 'textarea') return [{ value: '', matches: () => true, closest: () => null,
        checkVisibility: () => true, getClientRects: () => [1] }];
      if (selector === '[data-message-id]') return rows;
      return [];
    },
  };
  Object.assign(rows[0], { closest: (selector: string) => selector.includes('menu') ? {} : null });
  const scope = { document, location: { origin: 'https://muse.ai', pathname: '/', search: '', hash: '' } };
  Object.assign(scope, { top: scope });
  const probe = () => runInNewContext(`(${inspectMainChat.toString()})({kind:'read'})?.messages.map(m => m.id).join(',')`,
    { window: scope });
  assert.equal(probe(), 'input,answer');
  rows.push(row('answer', 'assistant'));
  assert.equal(probe(), undefined);
  rows.pop();
  rows.push(row('unknown', 'assistant', ''));
  assert.equal(probe(), undefined);
});

test('profile mismatch and unknown login block before accessing the editor', async () => {
  let checks = 0;
  const session = {
    hasBinding: (profileId: string) => profileId === 'profile', captureManualLoginGuard: () => () => true,
    async ensureReady(): Promise<{ status: 'blocked'; reason: 'muse-login-unknown' }> {
      checks++;
      return { status: 'blocked', reason: 'muse-login-unknown' };
    },
    async recheckReadyPage(): Promise<never> { throw new Error('Unexpected page'); },
  };
  await assert.rejects(prepareMainChat(session, { profileId: 'other', museAccountId: 'sample' }), /Profile mismatch/);
  assert.equal(checks, 0);
  await assert.rejects(prepareMainChat(session, { profileId: 'profile', museAccountId: 'sample' }), /Muse unavailable/);
  assert.equal(checks, 1);
});
