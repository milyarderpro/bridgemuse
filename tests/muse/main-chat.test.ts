import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { BrowserSession } from '../../src/browser/browser-session.ts';
import { inspectMainChat, prepareMainChat, type ChatPage } from '../../src/muse/main-chat.ts';

function composer(marked = false) {
  const effects = { writes: 0, inputs: 0, clicks: 0 };
  const form = {
    contains: (element: Control) => element.form === form,
    querySelectorAll: () => editors,
    closest: () => null,
  };
  const makeRoot = () => ({
    contains: (element: Control) => element.root === root,
    querySelectorAll: () => editors,
    closest: () => null,
    checkVisibility: () => true,
    getClientRects: () => [1],
  });
  type Root = ReturnType<typeof makeRoot>;
  let root: Root | null = marked ? makeRoot() : null;
  class Control {
    form: object | null = marked ? null : form;
    root = root;
    title = '';
    innerText = '';
    enabled = true;
    visible = true;
    checkVisibility() { return this.visible; }
    getClientRects() { return [1]; }
    matches(selector: string) { return !selector.includes('[type=') && this.enabled; }
    closest(selector: string) { return selector.includes('data-hatch-composer-') ? this.root : null; }
    getAttribute(name: string) { return name === 'aria-label' ? this.label : null; }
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
  const buttons = marked ? [chats, new Control('Attach file'), new Control('Dictate a message')] : [chats, send];
  const links: Control[] = [];
  const editors = [editor];
  const location = { origin: 'https://muse.ai', pathname: '/', search: '', hash: '' };
  const document = {
    querySelector() { return null; },
    querySelectorAll(selector: string) {
      if (selector === 'textarea') return editors;
      if (selector.startsWith('div[data-hatch-composer-chrome]')) return root ? [root] : [];
      if (selector.startsWith('button')) return selector.includes('a,') ? [...buttons, ...links] : buttons;
      if (selector === '[data-message-id]' && !allowHistory) assert.fail('preflight inspected history');
      return [];
    },
  };
  const scope = { location, document };
  Object.assign(scope, { top: scope });
  let allowHistory = true;
  let draft: unknown;
  const inspect = (operation: { kind: string }, receipt?: unknown) => {
    allowHistory = operation.kind !== 'preflight';
    return runInNewContext(`(${inspectMainChat.toString()})(operation, receipt)`, {
      window: scope, HTMLButtonElement: Control, HTMLTextAreaElement: Editor, Event,
      operation, receipt,
    });
  };
  const execute = (kind: string) => {
    const result = inspect({ kind, ...kind === 'preflight' ? {} : { text: 'sample', baseline: { messages: [], busy: false } } }, draft);
    if (kind === 'insert') draft = result;
    return result;
  };
  function replaceRoot() {
    root = makeRoot();
    editor.root = send.root = root;
  }
  return { execute, inspect, editor, editors, location, buttons, links, send, chats, effects, Control, Editor, replaceRoot };
}

test('page probe rejects side chats, foreign drafts and disabled or duplicated editors', () => {
  const { execute, editor, editors, location } = composer();
  assert.ok(execute('read'));
  location.pathname = '/thread/other';
  assert.equal(execute('read'), undefined);
  location.pathname = '/';
  editor.value = 'foreign draft';
  assert.equal(execute('insert'), 'editor-unsafe');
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
    ['duplicate', 'send-ambiguous'], ['unrelated', 'send-unbound'], ['unowned', 'composer-unverified']]) {
    const { execute, editor, effects, send, buttons, Control } = composer();
    if (issue === 'missing') buttons.pop();
    if (issue === 'hidden') send.visible = false;
    if (issue === 'disabled') send.enabled = false;
    if (issue === 'duplicate') buttons.push(new Control('Send'));
    if (issue === 'unrelated') send.form = {};
    if (issue === 'unowned') editor.form = send.form = null;
    assert.equal(execute('preflight'), expected, issue);
    assert.equal(execute('insert'), expected, issue);
    assert.equal(editor.value, '');
    assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
    editor.draft = 'sample';
    assert.notEqual(execute('send'), 'ready', issue);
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
      assert.equal(execute(afterInput ? 'send' : 'insert'), issue === 'no Chats' ? 'chats-unverified' : 'login-conflict', issue);
      assert.equal(editor.value, afterInput ? 'sample' : '');
      assert.equal(effects.writes, Number(afterInput));
      assert.equal(effects.inputs, Number(afterInput));
      assert.equal(effects.clicks, 0);
    }
  }
});

test('managed preparation rechecks the same target and runs only the read-only preflight operation', async () => {
  const { execute, buttons, effects, Control } = composer(true);
  const foreignSend = new Control('Send');
  foreignSend.root = null;
  buttons.push(foreignSend);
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
    async evaluateHandle(): Promise<never> { throw new Error('Unexpected insertion'); },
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
    async recheckDraftPage(): Promise<never> { throw new Error('Unexpected draft check'); },
  };
  const profile = { profileId: 'profile', museAccountId: 'sample' };
  assert.deepEqual(await prepareMainChat(session, profile, true), { status: 'send-unbound' });
  assert.deepEqual(calls, ['ensure', 'recheck', 'preflight']);
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
  calls.length = 0;
  buttons.pop();
  const checked = await prepareMainChat(session, profile, true);
  assert.ok(checked.status === 'ready');
  assert.deepEqual(calls, ['ensure', 'recheck', 'preflight']);
  await checked.prepare();
  assert.deepEqual(calls, ['ensure', 'recheck', 'preflight', 'recheck', 'read']);
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
});

for (const [change, reason] of [
  ['hydrated Send', ''], ['foreign Send', 'send-unbound'], ['new root', 'composer-changed'], ['new editor', 'composer-changed'],
  ['unknown editor', 'editor-unsafe'], ['no Send', 'send-missing'], ['disabled Send', 'send-disabled'],
  ['duplicate Send', 'send-ambiguous'], ['draft changed', 'draft-mismatch'], ['wrong route', 'not-main'],
  ['live logout', 'login-conflict'], ['logged out', 'muse-login-required'], ['unknown login', 'muse-login-unknown'],
  ['target after insertion', 'surface-unsafe'], ['target before insertion', 'Workspace changed'],
]) {
  test(`marked composer submission: ${change}`, async () => {
    const { inspect, links, Control, Editor, effects, editor, editors, buttons, send, replaceRoot, location } = composer(true);
    const text = '  sample 🌉\nline two  ';
    let receipt: ReturnType<typeof inspectMainChat>;
    let disposals = 0;
    const reports: string[] = [];
    const handle: Awaited<ReturnType<ChatPage['evaluateHandle']>> = {
      async evaluate(inspectReceipt) { return inspectReceipt(receipt); },
      async dispose() { disposals++; },
    };
    const page: ChatPage = {
      async evaluate(probe: unknown, operation?: unknown, draft?: unknown) {
        assert.equal(probe, inspectMainChat);
        assert.ok(operation && typeof operation === 'object' && 'kind' in operation && typeof operation.kind === 'string');
        if (operation.kind === 'send') assert.equal(draft, handle);
        return inspect({ ...operation, kind: operation.kind }, draft ? receipt : undefined);
      },
      async evaluateHandle(probe, operation) {
        assert.equal(probe, inspectMainChat);
        assert.equal(operation.kind, 'insert');
        receipt = inspect(operation);
        return handle;
      },
    };
    const workspace = { page, profileId: 'profile', targetId: 'original' };
    const profile = { profileId: 'profile', museAccountId: 'sample' };
    const sdk = {
      async authenticate() { return 'authenticated' as const; },
      async hasExactProfile(profileId: string) { return profileId === profile.profileId; },
      async openProfilePage(): Promise<never> { return assert.fail('unexpected open'); },
    };
    const session = new BrowserSession<ChatPage>({
      bindings: [profile],
      processControl: {
        async observe() {
          const status = editor.value ? 'draft-unsafe' : 'present';
          const observed = editor.value && change === 'target after insertion' ? { ...workspace, targetId: 'replaced' } : workspace;
          return { status: 'owned-connected', processId: 'owned', sdk, surface: { status, page: observed },
            occupancy: { windows: 1, pages: 1, startupPickerWindows: 0, peakWindows: 1, peakPages: 1, peakStartupPickerWindows: 0 } };
        },
        isCurrent(_location, _profileId, expected) {
          return expected.processId === 'owned' && expected.sdk === sdk && expected.surface.status !== 'missing' &&
            expected.surface.page === workspace && (expected.surface.status === 'draft-unsafe') === !!editor.value;
        },
        async relaunchIfStillDead() { assert.fail('unexpected relaunch'); },
      },
      async observeMuse(expected) {
        assert.equal(expected, workspace);
        if (!editor.value) return { login: 'logged-in', editorReady: true };
        assert.equal(editor.value, text);
        if (change !== 'no Send') buttons.push(send);
        if (change === 'foreign Send') send.root = null;
        if (change === 'new root') replaceRoot();
        if (change === 'new editor') editors[0] = Object.assign(new Editor(''), { draft: text });
        if (change === 'unknown editor') editors.push(new Editor(''));
        if (change === 'disabled Send') send.enabled = false;
        if (change === 'duplicate Send') buttons.push(new Control('Send'));
        if (change === 'draft changed') editor.draft = 'other draft';
        if (change === 'wrong route') location.pathname = '/thread/other';
        if (change === 'live logout') links.push(new Control('Log in')); // Flight auth can remain stale.
        if (change === 'logged out') return { login: 'logged-out' };
        if (change === 'unknown login') return { login: 'unknown' };
        return { login: 'logged-in', editorReady: false };
      },
      async alertOwner() { assert.fail('unexpected owner notification'); },
    });
    const checked = await prepareMainChat(session, profile, true, reason => reports.push(reason));
    assert.equal(checked.status, 'ready');
    if (checked.status !== 'ready') assert.fail('expected preflight readiness');
    assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
    const chat = await checked.prepare();
    if (change === 'target before insertion') workspace.targetId = 'replaced';
    if (reason) {
      await assert.rejects(chat.submit(text, { aborted: false }), { message: change === 'target before insertion' ? reason : `Send blocked: ${reason}` });
    } else {
      await chat.submit(text, { aborted: false });
      await assert.rejects(chat.submit(text, { aborted: false }), /Workspace changed|Editor changed/);
    }
    const inserted = Number(change !== 'target before insertion');
    assert.equal(disposals, inserted);
    assert.deepEqual(reports, inserted && reason ? [reason] : []);
    assert.equal(editor.value, change === 'draft changed' ? 'other draft' : inserted ? text : '');
    assert.deepEqual(effects, { writes: inserted, inputs: inserted, clicks: Number(!reason) });
  });
}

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
    async recheckDraftPage(): Promise<never> { throw new Error('Unexpected draft page'); },
  };
  await assert.rejects(prepareMainChat(session, { profileId: 'other', museAccountId: 'sample' }), /Profile mismatch/);
  assert.equal(checks, 0);
  await assert.rejects(prepareMainChat(session, { profileId: 'profile', museAccountId: 'sample' }), /Muse unavailable/);
  assert.equal(checks, 1);
});
