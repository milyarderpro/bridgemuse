import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { BrowserSession } from '../../src/browser/browser-session.ts';
import { inspectMainChat, prepareMainChat, type ChatPage } from '../../src/muse/main-chat.ts';

class MessageElement {
  nodeType = 1;
  dataset: { messageId?: string; messageRole?: string; messageTurnId?: string; messageGroupId?: string } = {};
  childNodes: MessageElement[] = [];
  container?: MessageElement;
  additionalSelectors: string[] = [];
  visible = true;
  nested = false;
  readonly selector: string;
  readonly textContent: string;
  constructor(selector: string, text = '') {
    this.selector = selector;
    this.textContent = text;
  }
  get innerText(): string {
    if (this.dataset.messageTurnId === 'old') assert.fail('read historical content');
    return this.textContent;
  }
  checkVisibility() { return this.visible; }
  getClientRects() { return [1]; }
  get parentElement(): MessageElement | null { return this.nested ? this : this.container ?? null; }
  get childElementCount() { return this.childNodes.filter(child => child.nodeType === 1).length; }
  closest(selector: string) { return selector === '[data-message-id]' && this.nested ? this : null; }
  matches(selector: string) { return selector.split(', ').some(part => part === this.selector || this.additionalSelectors.includes(part)); }
  contains(element: MessageElement): boolean { return this === element || this.childNodes.some(child => child.contains(element)); }
  querySelectorAll(selector: string): MessageElement[] {
    return this.childNodes.flatMap(child => {
      const descendants = child.querySelectorAll(selector);
      return child.matches(selector) ? [child, ...descendants] : descendants;
    });
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0]; }
}

function message(id: string, role: string, turn: string, text = '') {
  const row = new MessageElement('[data-message-id]', text);
  row.dataset = { messageId: id, messageRole: role, messageTurnId: turn };
  return row;
}

function restoredRows() {
  const user = message('a', 'user', 'old');
  const assistant = message('b', 'assistant', 'old');
  user.childNodes.push(new MessageElement('button[aria-label="More options"]'));
  assistant.childNodes.push(new MessageElement('button'), new MessageElement('button'));
  return [user, assistant];
}

function composer(marked = false, rows: object[] = [], columns: MessageElement[] = []) {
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
    querySelector() { return null; }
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
    querySelector(selector: string) { return state.busy && selector.includes('Stop task') ? {} : null; },
    querySelectorAll(selector: string) {
      if (selector === 'textarea') return editors;
      if (selector.startsWith('div[data-hatch-composer-chrome]')) return root ? [root] : [];
      if (selector.startsWith('button')) return selector.includes('a,') ? [...buttons, ...links] : buttons;
      if (selector.startsWith('[data-message-id]')) return rows;
      if (selector === '[data-hatch-chat-column]') return columns;
      return [];
    },
  };
  const state = { busy: false };
  const scope = { location, document };
  Object.assign(scope, { top: scope });
  let draft: unknown;
  const inspect = (operation: { kind: string; [key: string]: unknown }, receipt?: unknown) => {
    return runInNewContext(`(${inspectMainChat.toString()})(operation, receipt)`, {
      window: scope, HTMLButtonElement: Control, HTMLTextAreaElement: Editor, HTMLElement: MessageElement, Event,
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
  return { execute, inspect, editor, editors, location, buttons, links, send, chats, effects, Control, Editor, replaceRoot, state };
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

test('preflight reports the same Send guards as insertion and click without reading message text or changing the page', () => {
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

test('restored interactive rows stay identity-only through preflight, insert, click and subsequent reads', () => {
  const rows = restoredRows();
  const { inspect, execute, buttons, Control, effects, send, editor } = composer(true, rows);
  const task = new Control('Send');
  Object.assign(task, { closest: () => rows[1] });
  Object.defineProperty(task, 'innerText', { get() { assert.fail('old control label'); } });
  buttons.push(task);
  assert.equal(execute('preflight'), 'ready');
  const baseline = execute('read');
  assert.deepEqual(JSON.parse(JSON.stringify(baseline)), { busy: false, messages: [
    { id: 'a', turn: 'old', role: 'user' }, { id: 'b', turn: 'old', role: 'assistant' },
  ] });
  const draft = inspect({ kind: 'insert', baseline, text: 'sample' });
  buttons.push(send);
  assert.equal(inspect({ kind: 'send', baseline, text: 'sample' }, draft), 'ready');
  assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: 1 });
  editor.draft = ''; // The app consumed the submitted draft.
  const user = message('c', 'user', 'fresh');
  const answer = message('d', 'assistant', 'fresh');
  const plain = new MessageElement('[data-hatch-plain-text]', 'sample');
  const stream = new MessageElement('[data-hatch-markdown-streaming]', 'result\nline');
  user.childNodes.push(plain, new MessageElement('button[aria-label="More options"]'));
  answer.childNodes.push(stream, new MessageElement('button[aria-label="More options"]'));
  rows.push(user, answer, message('e', 'assistant', 'old'));
  const outgoing = { id: 'c', turn: 'fresh', role: 'user' };
  const read = () => inspect({ kind: 'read', history: baseline.messages, outgoing });
  const expected = [...baseline.messages, { ...outgoing, text: 'sample' },
    { id: 'd', turn: 'fresh', role: 'assistant', text: 'result\nline' }, { id: 'e', turn: 'old', role: 'assistant' }];
  assert.deepEqual(structuredClone(read().messages), structuredClone(expected));
  rows.reverse();
  assert.equal(read(), undefined);
  rows.reverse();
  rows[0].dataset.messageRole = 'assistant';
  assert.equal(read(), undefined);
  rows[0].dataset.messageRole = 'user';
  rows[1].dataset.messageTurnId = 'changed';
  assert.equal(read(), undefined);
  rows[1].dataset.messageTurnId = 'old';
  rows.shift();
  assert.equal(read(), undefined);
});

test('preflight rejects broken identities; changes before either composer effect do not authorize a write or click', () => {
  for (const issue of ['duplicate', 'missing id', 'missing turn', 'hidden', 'nested', 'unknown role']) {
    const rows = restoredRows();
    const { execute, inspect, effects, editor, buttons, send } = composer(true, rows);
    const baseline = execute('read');
    const draft = inspect({ kind: 'insert', baseline, text: 'sample' });
    buttons.push(send);
    const row = rows[1];
    if (issue === 'duplicate') row.dataset.messageId = 'a';
    if (issue === 'missing id') delete row.dataset.messageId;
    if (issue === 'missing turn') delete row.dataset.messageTurnId;
    if (issue === 'hidden') row.visible = false;
    if (issue === 'nested') row.nested = true;
    if (issue === 'unknown role') row.dataset.messageRole = 'unknown';
    assert.equal(inspect({ kind: 'send', baseline, text: 'sample' }, draft), 'chat-changed', issue);
    assert.equal(editor.value, 'sample');
    editor.draft = '';
    assert.equal(execute('preflight'), 'chat-changed', issue);
    assert.equal(inspect({ kind: 'insert', baseline, text: 'sample' }), 'chat-changed', issue);
    assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: 0 });
  }
});

test('new rows need an unambiguous task turn and plain text, never a mixed row or action label', () => {
  const rows = restoredRows();
  const { inspect, execute } = composer(true, rows);
  const history = execute('read').messages;
  const user = message('c', 'user', 'fresh', 'sample');
  const reply = message('d', 'assistant', 'fresh', 'clean');
  rows.push(user, reply);
  const read = () => inspect({ kind: 'read', history });
  assert.equal(read().messages[3].text, 'clean');
  user.dataset.messageTurnId = 'old';
  assert.equal(read(), undefined);
  user.dataset.messageTurnId = 'fresh';
  reply.dataset.messageRole = 'user';
  assert.equal(read(), undefined);
  reply.dataset.messageRole = 'assistant';
  reply.dataset.messageTurnId = 'foreign';
  assert.deepEqual(structuredClone(read().messages[3]), { id: 'd', turn: 'foreign', role: 'assistant' });
  reply.dataset.messageTurnId = 'fresh';
  assert.equal(inspect({ kind: 'read', history, outgoing: { id: 'other', turn: 'fresh', role: 'user' } }), undefined);
  const body = new MessageElement('[data-hatch-plain-text]', 'only body');
  for (const unsafe of ['button', '[role]', 'aside', 'img', 'a', '[data-hatch-surrogate]']) {
    reply.childNodes = [new MessageElement(unsafe)];
    assert.equal(read(), undefined, unsafe);
    body.childNodes = [new MessageElement(unsafe)];
    reply.childNodes = [body];
    assert.equal(read(), undefined, unsafe);
    body.childNodes = [];
    reply.childNodes.push(new MessageElement(unsafe));
    assert.equal(read(), undefined, unsafe);
  }
  reply.childNodes = [body, new MessageElement('[data-hatch-markdown-streaming]')];
  assert.equal(read(), undefined);
  reply.childNodes = [body, new MessageElement('button[aria-label="More options"]', 'extra')];
  assert.equal(read(), undefined);
  reply.childNodes = [body, Object.assign(new MessageElement('text', 'extra'), { nodeType: 3 })];
  assert.equal(read(), undefined);
});

test('a clean outgoing paragraph is readable while a split-turn answer stays metadata-only', () => {
  const instruction = 'Tolong jelaskan cara merawat tanaman cabai.';
  const rows = restoredRows();
  const column = new MessageElement('[data-hatch-chat-column]');
  const columns = [column];
  const { inspect, execute, state, buttons, send, effects, editor } = composer(true, rows, columns);
  const baseline = structuredClone(execute('read'));
  const history = baseline.messages;
  const draft = inspect({ kind: 'insert', baseline, text: instruction });
  buttons.push(send);
  assert.equal(inspect({ kind: 'send', baseline, text: instruction }, draft), 'ready');
  assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: 1 });
  editor.draft = '';
  const user = message('request', 'user', 'request', instruction);
  const assistant = message('reply', 'assistant', 'reply', 'outer text');
  for (const row of [user, assistant]) {
    row.container = column;
    row.dataset.messageGroupId = row.dataset.messageId;
    row.additionalSelectors.push('[data-message-item]');
    const actions = new MessageElement('div');
    actions.childNodes.push(new MessageElement('button[aria-label="More options"]'));
    row.childNodes.push(actions);
  }
  const promptBody = new MessageElement('div');
  const paragraph = new MessageElement('p', instruction);
  paragraph.container = promptBody;
  promptBody.childNodes = [paragraph];
  user.childNodes.unshift(promptBody);
  const body = new MessageElement('[data-hatch-assistant-message-body]');
  const stream = new MessageElement('[data-hatch-markdown-streaming]', 'Unrelated answer');
  Object.defineProperty(stream, 'innerText', { get: () => assert.fail('read unlinked answer') });
  Object.defineProperty(assistant, 'innerText', { get: () => assert.fail('read unlinked row') });
  body.additionalSelectors.push('div');
  body.childNodes = [stream];
  assistant.childNodes.unshift(body);
  const read = (outgoing?: object) => inspect({ kind: 'read', history, outgoing });
  rows.push(user);
  column.childNodes.push(user);
  assert.equal(read().messages.at(-1).text, instruction);
  rows.push(assistant);
  column.childNodes.push(assistant);
  const outgoing = { id: 'request', turn: 'request', role: 'user' };
  for (const busy of [true, false]) {
    state.busy = busy;
    for (const confirmed of [undefined, outgoing]) {
      assert.deepEqual(structuredClone(read(confirmed)), { busy, messages: [...history,
        { ...outgoing, text: instruction }, { id: 'reply', turn: 'reply', role: 'assistant' }] });
    }
  }
  assert.equal(read({ ...outgoing, id: 'other' }), undefined);
  const extraInstruction = 'Tambahkan juga jadwal penyiraman.';
  const extra = new MessageElement('span', extraInstruction);
  extra.childNodes = [Object.assign(new MessageElement('text', extraInstruction), { nodeType: 3 })];
  promptBody.childNodes.push(extra);
  assistant.dataset.messageTurnId = 'request'; // Even an otherwise linked answer cannot justify reading the mixed row.
  assert.equal(read(), undefined);
  assert.equal(read(outgoing), undefined);
  assistant.dataset.messageTurnId = 'reply';
  promptBody.childNodes.pop();
  for (const extra of [new MessageElement('p', 'second paragraph'),
    new MessageElement('button'), Object.assign(new MessageElement('text', 'extra'), { nodeType: 3 })]) {
    user.childNodes.push(extra);
    assert.equal(read(), undefined, extra.selector);
    user.childNodes.pop();
  }
  rows[0].dataset.messageId = 'changed';
  assert.equal(read(), undefined);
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
      if (selector.startsWith('[data-message-id]')) return rows;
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
