import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { AbortController } from 'abort-controller';
import { runApp } from '../../src/app.ts';
import { BrowserSession } from '../../src/browser/browser-session.ts';
import { LocalBrowserControl, type WindowTarget } from '../../src/browser/local-browser-control.ts';
import { closeVerifiedBrowser } from '../../src/browser/linux-browser-control.ts';
import type { CloseCapableBrowser } from '../../src/browser/owned-browser-generation.ts';
import type { OwnerAlert } from '../../src/browser/session-control.ts';
import { parseTelegramConfig } from '../../src/config/telegram.ts';
import { openBridgeStore } from '../../src/database/bridge-store.ts';
import { REPLY_PROVENANCE_HELD } from '../../src/database/tasks.ts';
import { refreshConversation } from '../../src/features/messaging/provenance.ts';
import { createMessaging } from '../../src/features/messaging/service.ts';
import { bindManagedChat } from '../../src/muse/managed-chat.ts';
import { bindMainChat, ConversationAppendedBeforeSend, HeldTranscriptChanged, inspectMainChat, inspectMuseConnection, prepareMainChat, PromptNotDispatched, PromptRejectedBeforeInsert, type ChatPage } from '../../src/muse/main-chat.ts';
import { readGeneralText } from '../../src/telegram/general.ts';
import { owner, trustedAccess } from '../database/fixtures.ts';

class MessageElement {
  nodeType = 1;
  dataset: { messageId?: string; messageRole?: string; messageTurnId?: string; messageGroupId?: string } = {};
  childNodes: MessageElement[] = [];
  container?: MessageElement;
  additionalSelectors: string[] = [];
  visible = true;
  nested = false;
  attributes: string[] = [];
  computedStyle: Partial<CSSStyleDeclaration> = {};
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
  get firstChild() { return this.childNodes[0]; }
  get previousElementSibling() {
    const siblings = this.container?.childNodes.filter(child => child.nodeType === 1) ?? [];
    return siblings[siblings.indexOf(this) - 1];
  }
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
  const transcriptLane = columns[0] ?? new MessageElement('section');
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
    querySelector(selector: string) {
      return (state.busy && selector.includes('Stop task')) ||
        (state.hasAttachment && selector.includes('Remove attachment')) ? {} : null;
    },
    querySelectorAll(selector: string) {
      if (selector === 'textarea') return editors;
      if (selector.startsWith('div[data-hatch-composer-chrome]')) return root ? [root] : [];
      if (selector.startsWith('button')) return selector.includes('a,') ? [...buttons, ...links] : buttons;
      if (selector.startsWith('[data-message-id]')) {
        for (const row of rows) if (row instanceof MessageElement) row.container ??= transcriptLane;
        return rows;
      }
      if (selector === '[data-hatch-chat-column]') return columns;
      return [];
    },
  };
  const state = { busy: false, hasAttachment: false, timeOrigin: 1000 };
  const scope = { location, document, getComputedStyle: (element: MessageElement) => element.computedStyle,
    performance: { get timeOrigin() { return state.timeOrigin; } } };
  Object.assign(scope, { top: scope });
  let draft: unknown;
  const inspect = (operation: { kind: string; [key: string]: unknown }, receipt?: unknown) => {
    return runInNewContext(`(${inspectMainChat.toString()})(operation, receipt)`, {
      window: scope, HTMLButtonElement: Control, HTMLTextAreaElement: Editor, HTMLElement: MessageElement, Element: MessageElement, Event,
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

test('same-document logout with retained composer vetoes reading, insertion and click despite initial login', () => {
  for (const issue of ['no Chats', 'login link', 'aria login', 'login button']) {
    for (const afterInput of [false, true]) {
      const outgoing = message('request', 'user', 'turn');
      const body = new MessageElement('[data-hatch-plain-text]', 'visible only when signed in');
      Object.defineProperty(body, 'innerText', { get() { assert.fail('read body without current login evidence'); } });
      outgoing.childNodes.push(body);
      const rows: MessageElement[] = [];
      const { execute, inspect, editor, effects, chats, links, buttons, Control } = composer(false, rows);
      assert.ok(execute('read'));
      if (afterInput) assert.ok(execute('insert'));
      rows.push(outgoing);
      if (issue === 'no Chats') chats.visible = false;
      if (issue === 'login link') links.push(Object.assign(new Control(''), { innerText: 'Log in' }));
      if (issue === 'aria login') links.push(new Control('Sign in'));
      if (issue === 'login button') buttons.push(new Control('Log in'));
      assert.equal(execute('read'), undefined, issue);
      assert.equal(inspect({ kind: 'read', history: [] }), undefined, issue);
      assert.equal(execute(afterInput ? 'send' : 'insert'), issue === 'no Chats' ? 'chats-unverified' : 'login-conflict', issue);
      assert.equal(editor.value, afterInput ? 'sample' : '');
      assert.equal(effects.writes, Number(afterInput));
      assert.equal(effects.inputs, Number(afterInput));
      assert.equal(effects.clicks, 0);
    }
  }
});

for (const mode of ['ready', 'proxy-ready', 'proxy-busy', 'draft-at-close', 'ui-failed', 'dead-at-start', 'bot-mismatch',
  'busy', 'attachment', 'busy-at-close', 'attachment-at-close', 'transient-inventory',
  'foreign', 'changed-target', 'changed-url', 'lost-control', 'logout', 'unsafe-draft'] as const) {
  test(`app check-only uses guarded disposable workspace cleanup: ${mode}`, async () => {
    const { inspect, editor, effects, state } = composer(false, restoredRows());
    state.busy = mode === 'busy' || mode === 'proxy-busy';
    state.hasAttachment = mode === 'attachment';
    const calls: string[] = [];
    const reports: string[] = [];
    const config = parseTelegramConfig(JSON.stringify({ token: '123:synthetic_secret', botId: '123',
      ownerTelegramUserId: '456', museAccountId: 'sample' }), 'sample-profile');
    const page: ChatPage = {
      async evaluate(probe: unknown, operation?: unknown) {
        assert.equal(probe, inspectMainChat);
        assert.deepEqual(operation, { kind: 'preflight' });
        calls.push('ui');
        return mode === 'ui-failed' ? 'send-missing' : inspect({ kind: 'preflight' });
      },
      async evaluateHandle() { assert.fail('check-only must not insert a prompt'); },
    };
    const targets: WindowTarget[] = [];
    let changed = () => {};
    let exited = false;
    let draftSafe = true;
    let launched = false;
    let sdkChecks = 0;
    let recheckObservations = 0;
    let recheckLoginProbes = 0;
    let proxyError = mode === 'proxy-ready' || mode === 'proxy-busy';
    const runtime: CloseCapableBrowser<ChatPage> = {
      sdk: {
        async authenticate() {
          sdkChecks++;
          return 'authenticated';
        },
        async hasExactProfile(id) { return id === config.binding.profileId; },
        async openProfilePage(profileId) {
          calls.push('open');
          targets.push({ id: 'work', url: 'https://muse.ai/', kind: 'page' });
          changed();
          return { profileId, page, targetId: 'work' };
        },
      },
      ownership: () => exited || (launched && mode === 'dead-at-start') ? 'dead' : 'owned',
      isConnected: () => !exited && !(recheckObservations > 0 && mode === 'lost-control'),
      isLivePage: (work) => work.page === page && targets.some(({ id }) => id === work.targetId),
      pageUrl: () => proxyError ? 'chrome-error://chromewebdata/' : targets[0]?.url ?? '',
      async retryMuseProxyError(work, proof) {
        assert.equal(work.targetId, 'work');
        assert.equal(proof.url, targets[0]?.url);
        if (!proxyError || !proof.authorize()) return false;
        proof.markAttempted();
        calls.push('proxy retry');
        proxyError = false;
        return true;
      },
      targets: () => [...targets], windows: () => targets.length ? ['0x1'] : [],
      async windowId() { return 1; },
      async verifyTargets() { return mode !== 'transient-inventory' || recheckObservations !== 1; },
      onTargetChange(listener) { changed = listener; },
      async closePicker() { assert.fail('no picker'); },
      async navigate() { assert.fail('already on Muse'); },
      async closeNormally() { assert.fail('unguarded close'); },
      async guardedClose(proof) {
        calls.push('guard');
        await closeVerifiedBrowser(true, proof, async () => {
          if (mode === 'draft-at-close') editor.draft = 'synthetic draft';
          if (mode === 'busy-at-close') state.busy = true;
          if (mode === 'attachment-at-close') state.hasAttachment = true;
          return targets.map(({ id, url }) => ({ targetId: id, url, type: 'page' }));
        }, async () => {
            calls.push('close');
            targets.length = 0;
            exited = true;
          });
      },
      async waitForNormalClose() { assert.ok(exited); calls.push('normal exit'); },
      async disconnect() { calls.push('disconnect'); },
    };
    const control = new LocalBrowserControl({
      profileIds: [config.binding.profileId],
      platform: {
        directoryStatus: () => 'free',
        async launch() { calls.push('launch'); return runtime; },
      },
      async prepareMuse() {
        return { isSafe: () => draftSafe, async refresh() { draftSafe = !editor.value; } };
      },
    });
    const result = await runApp(new AbortController().signal, {
      preflight: 'check', readConfig: () => config, report: line => reports.push(line),
      openStore: () => { calls.push('store'); return assert.fail('check-only must not open SQLite'); },
      workspace(binding, alertOwner, reportStage, reportSendProblem, checkOnly) {
        assert.equal(checkOnly, true);
        assert.deepEqual(binding, config.binding);
        return bindManagedChat(binding, {
          start: async () => { await control.start(); launched = true; },
          close: guard => control.close(guard), waitForNormalClose: () => control.waitForNormalClose(),
          disconnect: () => control.disconnect(),
          async observe(location, profileId) {
            if (sdkChecks === 2 && calls.indexOf('ui') === -1) {
              recheckObservations++;
              if (mode === 'foreign') return { status: 'foreign' };
              if (mode === 'changed-target') targets[0].id = 'other';
              if (mode === 'changed-url') targets[0].url = 'https://muse.ai/?aymh_complete=1';
              if (mode === 'unsafe-draft') editor.draft = 'synthetic draft';
            }
            return control.observe(location, profileId);
          },
          isCurrent: control.isCurrent.bind(control),
          relaunchIfStillDead: control.relaunchIfStillDead.bind(control),
        }, async () => {
          await alertOwner(); // Even an attempted preflight notice must not reach Telegram.
          if (sdkChecks === 2) {
            recheckLoginProbes++;
            if (mode === 'logout') return { login: 'logged-out' };
          }
          return { login: 'logged-in', editorReady: true };
        }, alertOwner, reportSendProblem, checkOnly, reportStage);
      },
      transport: () => ({
        async getMe() { calls.push('identity'); return { id: mode === 'bot-mismatch' ? 999 : 123, is_bot: true }; },
        async getUpdates() { calls.push('poll'); return assert.fail('unexpected polling'); },
        async sendMessage() { calls.push('send'); return assert.fail('unexpected Telegram send'); },
        async sendChatAction() { calls.push('typing'); return assert.fail('unexpected Telegram typing'); },
      }),
    });
    assert.equal(result, ['ready', 'proxy-ready', 'transient-inventory'].includes(mode) ? 0 : 1);
    assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
    if (mode === 'bot-mismatch') {
      assert.deepEqual(calls, ['identity']);
      assert.deepEqual(reports, ['BridgeMuse preflight: identity (mismatch).']);
    } else if (mode === 'dead-at-start') {
      assert.deepEqual(calls, ['identity', 'launch', 'disconnect']);
      assert.ok(reports.includes('BridgeMuse preflight: stage preflight-browser-control-unavailable.'));
      assert.ok(!reports.includes('BridgeMuse preflight: stage preflight-dom-target-check.'));
      assert.ok(reports.includes('BridgeMuse preflight: blocked (control-unavailable).'));
      assert.equal(reports.at(-1), 'BridgeMuse preflight cleanup: normal close held or unconfirmed.');
    } else if (mode === 'draft-at-close' || mode === 'busy-at-close' || mode === 'attachment-at-close') {
      assert.deepEqual(calls, ['identity', 'launch', 'open', 'ui', 'guard', 'ui', 'disconnect']);
      assert.equal(editor.value, mode === 'draft-at-close' ? 'synthetic draft' : '');
      assert.equal(targets.length, 1);
      assert.equal(reports.at(-1), 'BridgeMuse preflight cleanup: normal close held or unconfirmed.');
    } else if (mode === 'ready' || mode === 'proxy-ready' || mode === 'transient-inventory') {
      assert.deepEqual(calls, ['identity', 'launch', 'open', ...(mode === 'proxy-ready' ? ['proxy retry'] : []),
        'ui', 'guard', 'ui', 'close', 'normal exit', 'disconnect']);
      assert.equal(sdkChecks, 2);
      assert.equal(recheckObservations, mode === 'transient-inventory' ? 2 : 1);
      assert.equal(recheckLoginProbes, 1);
      assert.ok(reports.includes('BridgeMuse preflight: stage preflight-dom-target-verified.'));
      assert.equal(reports.at(-2), 'BridgeMuse preflight: UI ready.');
      assert.equal(reports.at(-1), 'BridgeMuse preflight cleanup: normal close verified.');
    } else if (mode === 'foreign' || mode === 'changed-target' || mode === 'changed-url' || mode === 'lost-control' ||
        mode === 'logout' || mode === 'unsafe-draft') {
      assert.deepEqual(calls, ['identity', 'launch', 'open', 'disconnect']);
      assert.equal(sdkChecks, 2);
      assert.equal(recheckObservations, 1);
      assert.equal(recheckLoginProbes, mode === 'logout' ? 1 : 0);
      const reason = mode === 'foreign' ? 'foreign-process' : mode === 'lost-control' ? 'control-disconnected' :
        mode === 'logout' ? 'muse-login-required' : 'surface-unsafe';
      assert.ok(reports.includes('BridgeMuse preflight: stage preflight-browser-ready.'));
      assert.ok(reports.includes(`BridgeMuse preflight: stage preflight-dom-target-${reason}.`));
    } else {
      assert.deepEqual(calls, ['identity', 'launch', 'open', ...(mode === 'proxy-busy' ? ['proxy retry'] : []),
        'ui', 'disconnect']);
      assert.equal(targets.length, 1);
      const status = mode === 'busy' || mode === 'proxy-busy' ? 'busy' : mode === 'attachment' ? 'page-obstructed' : 'send-missing';
      assert.equal(reports.at(-2), `BridgeMuse preflight: UI ${status}.`);
      assert.equal(reports.at(-1), 'BridgeMuse preflight cleanup: normal close held or unconfirmed.');
    }
  });
}

test('busy restart can observe an exact main chat while draft, login and submission guards still apply', () => {
  const { inspect, state, editor, buttons, links, Control, effects } = composer(true);
  state.busy = true;
  const restart = { kind: 'preflight', allowBusyObservation: true };
  assert.equal(inspect(restart), 'ready');
  assert.equal(inspect({ kind: 'preflight' }), 'busy');
  assert.equal(inspect({ kind: 'read' })?.busy, true);
  assert.equal(inspect({ kind: 'insert', baseline: { messages: [], busy: true }, text: 'new' }), 'busy');
  editor.draft = 'private draft';
  assert.equal(inspect(restart), 'editor-unsafe');
  editor.draft = '';
  links.push(new Control('Log in'));
  assert.equal(inspect(restart), 'login-conflict');
  links.length = 0;
  buttons.shift();
  assert.equal(inspect(restart), 'chats-unverified');
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
});

for (const editAt of ['never', 'insert', 'send'] as const) {
  test(`the DOM checks held unlinked reply text at insert and Send (${editAt})`, async () => {
    const rows: MessageElement[] = [];
    const { editor, buttons, send, inspect, effects } = composer(true, rows);
    const request = message('old-prompt', 'user', 'held-turn', 'old instruction');
    function reply(text: string) {
      const row = message('held-reply', 'assistant', 'different-turn');
      row.additionalSelectors.push('[data-message-item]');
      row.childNodes.push(new MessageElement('[data-hatch-plain-text]', text));
      return row;
    }
    rows.push(request, reply('saved reply'));
    let receipt: unknown;
    const page: ChatPage = {
      async evaluate(_probe: unknown, operation?: unknown) {
        if (typeof operation !== 'object' || operation === null || !('kind' in operation) || typeof operation.kind !== 'string') {
          return assert.fail('Missing DOM operation');
        }
        if (operation.kind === 'send' && editAt === 'send') rows[1] = reply('late edit');
        return inspect({ ...operation, kind: operation.kind }, receipt);
      },
      async evaluateHandle(_inspect, operation) {
        if (editAt === 'insert') rows[1] = reply('late edit');
        const inserted = inspect(operation);
        receipt = inserted;
        if (editor.value) {
          buttons.push(send);
        }
        return { async evaluate(readReceipt) { return readReceipt(inserted); }, async dispose() {} };
      },
    };
    const workspace = { page, profileId: 'profile', targetId: 'target' };
    const ready = async () => ({ status: 'ready' as const, page: workspace });
    const chat = await bindMainChat({ recheckReadyPage: ready, recheckDraftPage: ready }, workspace, () => true).prepare();
    const submit = () => chat.submit('new instruction', { aborted: false }, [
      { id: 'old-prompt', role: 'user', turn: 'held-turn', text: 'old instruction' },
      { id: 'held-reply', role: 'assistant', turn: 'different-turn', text: 'saved reply' },
    ]);
    if (editAt === 'never') await submit();
    else await assert.rejects(submit, HeldTranscriptChanged);
    assert.equal(effects.clicks, editAt === 'never' ? 1 : 0);
    assert.equal(effects.writes, editAt === 'insert' ? 0 : 1);
  });
}

test('the exact continuation read and final Send protect two consecutive transcript pairs', () => {
  const bodies = [
    { id: 'original', role: 'user', turn: 'first', text: 'First instruction' },
    { id: 'original-reply', role: 'assistant', turn: 'different', text: 'First reply' },
    { id: 'diagnostic', role: 'user', turn: 'second', text: 'Second instruction' },
    { id: 'diagnostic-reply', role: 'assistant', turn: 'second', text: 'Second reply' },
  ] as const;
  const rows = bodies.map(({ id, role, turn, text }) => {
    const row = message(id, role, turn, role === 'user' ? text : '');
    if (role === 'assistant') {
      row.additionalSelectors.push('[data-message-item]');
      row.childNodes.push(new MessageElement('[data-hatch-plain-text]', text));
    }
    return row;
  });
  const { inspect, state, buttons, send, effects } = composer(true, rows);
  const history = bodies.map(({ id, role, turn }) => ({ id, role, turn }));
  const verify = { kind: 'read', history, checkReady: true, heldTranscript: { bodies, documentEpoch: state.timeOrigin } };
  assert.ok(inspect(verify));
  rows.push(message('unexpected', 'user', 'extra', 'Unknown input'));
  assert.equal(inspect(verify), undefined);
  rows.pop();
  assert.ok(inspect(verify));
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
  const operation = { baseline: { messages: history, documentEpoch: state.timeOrigin, busy: false },
    text: 'Next instruction', heldBodies: bodies };
  const receipt = inspect({ ...operation, kind: 'insert' });
  assert.equal(typeof receipt, 'object');
  buttons.push(send);
  rows[3].childNodes[0] = new MessageElement('[data-hatch-plain-text]', 'Same ID, changed text');
  assert.equal(inspect({ ...operation, kind: 'send' }, receipt), 'chat-changed');
  assert.equal(effects.clicks, 0);
});

test('held transcript proof checks the delivered body without reading later text or widgets', () => {
  const outgoing = { id: 'out', role: 'user', turn: 'prompt', text: 'Prompt' } as const;
  const answer = { id: 'answer', role: 'assistant', turn: 'new', text: '0123456789' } as const;
  const marked = message(answer.id, answer.role, answer.turn);
  marked.additionalSelectors.push('[data-message-item]');
  marked.childNodes.push(new MessageElement('[data-hatch-plain-text]', answer.text));
  const late = message('late', 'assistant', 'new');
  late.additionalSelectors.push('[data-message-item]');
  class UnprovenBody extends MessageElement {
    override get innerText(): never { return assert.fail('read unproven body'); }
  }
  late.childNodes.push(new UnprovenBody('[data-hatch-plain-text]', 'x'.repeat(453)));
  const widget = new UnprovenBody('[data-message-id]');
  widget.dataset = { messageId: 'widget', messageRole: 'assistant', messageTurnId: 'new' };
  for (let index = 0; index < 4; index++) widget.childNodes.push(new MessageElement('button'));
  const rows = [message(outgoing.id, outgoing.role, outgoing.turn, outgoing.text), marked, late, widget];
  const { inspect, state, effects } = composer(true, rows);
  const history = rows.map(row => ({ id: row.dataset.messageId, turn: row.dataset.messageTurnId, role: row.dataset.messageRole }));
  const proof = { kind: 'read', history, checkReady: true,
    heldTranscript: { bodies: [outgoing, answer], documentEpoch: state.timeOrigin } };
  const snapshot = inspect(proof);
  assert.ok(snapshot && typeof snapshot === 'object' && 'messages' in snapshot);
  assert.equal(JSON.stringify(snapshot.messages), JSON.stringify(history));
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
});

test('conversation reads marked text and proves a control-only row without reading its labels', () => {
  const marked = message('marked', 'assistant', 'any-turn');
  marked.additionalSelectors.push('[data-message-item]');
  marked.childNodes.push(new MessageElement('[data-hatch-plain-text]', 'Daily text'));
  class UnreadableControl extends MessageElement {
    override get innerText(): never { return assert.fail('read a control label'); }
  }
  const widget = message('widget', 'assistant', 'other-turn');
  widget.childNodes.push(new UnreadableControl('button'));
  const rows = [marked, widget];
  const { inspect, state, effects } = composer(true, rows);
  const history = rows.map(({ dataset }) => ({ id: dataset.messageId, turn: dataset.messageTurnId, role: dataset.messageRole }));
  const proof = { kind: 'read', checkReady: true, history,
    heldTranscript: { documentEpoch: state.timeOrigin, bodies: [], conversationRows: history } };
  const snapshot = inspect(proof);
  assert.ok(snapshot && typeof snapshot === 'object' && 'messages' in snapshot);
  assert.equal(JSON.stringify(snapshot.messages), JSON.stringify([{ ...history[0], text: 'Daily text' }, history[1]]));
  widget.childNodes.push(new UnreadableControl('span'));
  widget.childNodes[1].childNodes.push(new UnreadableControl('img'));
  assert.equal(inspect(proof), undefined);
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
});

test('managed conversation stages only the presentation text and proves the saved body beside media', async () => {
  const prompt = { id: 'prompt', role: 'user', turn: 'owner-turn', text: 'First prompt' } as const;
  const answer = { id: 'answer', role: 'assistant', turn: 'assistant-turn', text: 'First answer' } as const;
  const textIdentity = { id: 'daily-text', role: 'assistant', turn: 'daily-turn' } as const;
  const mediaIdentity = { ...textIdentity, id: 'daily-media' };
  const text = 'A'.repeat(424);
  const label = 'L'.repeat(27);
  const textNode = (value: string) => Object.assign(new MessageElement('text', value), { nodeType: 3 });
  const element = (tag: string, ...children: MessageElement[]) => Object.assign(new MessageElement(tag), { childNodes: children });
  class UnreadableControl extends MessageElement {
    override get innerText(): never { return assert.fail('read a presentation control'); }
  }
  const control = (selector: string, ...children: MessageElement[]) => Object.assign(new UnreadableControl('button'), {
    childNodes: children, additionalSelectors: [selector],
  });
  const presentation = (identity: typeof textIdentity | typeof mediaIdentity, rowText = '') => {
    const row = message(identity.id, identity.role, identity.turn, rowText);
    row.additionalSelectors.push('div', '[data-message-item]', 'div[data-message-item][data-message-has-presentation]');
    return row;
  };
  const stream = new MessageElement('div', text);
  stream.additionalSelectors.push('[data-hatch-markdown-streaming]', 'div[dir][data-hatch-markdown-streaming]');
  stream.childNodes.push(element('p', element('strong', textNode(text))));
  const body = element('div', element('div', element('div', stream)));
  body.additionalSelectors.push('div[data-hatch-assistant-message-body]');
  const action = control('button[type][aria-disabled]', element('span', textNode(label)));
  const excludedAction = element('div', element('div', element('div', element('div', action))));
  excludedAction.additionalSelectors.push('div[data-copy-exclude]');
  const marked = presentation(textIdentity, `${text}\n${label}`);
  marked.childNodes.push(body, excludedAction, control('button[aria-label="More options"]'));
  const media = presentation(mediaIdentity);
  const mediaButton = control('button[data-hatch-thread-media]', element('img'), element('div'));
  const mediaContent = element('div', element('div', element('span', mediaButton), element('div')));
  const toolbar = element('div', element('div', ...Array.from({ length: 3 }, () => control('button', element('svg', element('path'))))));
  toolbar.additionalSelectors.push('div[data-copy-exclude]');
  media.childNodes.push(element('div', element('div', mediaContent, toolbar)));
  const first = message(answer.id, answer.role, answer.turn);
  first.additionalSelectors.push('[data-message-item]');
  first.childNodes.push(new MessageElement('[data-hatch-plain-text]', answer.text));
  const rows = [message(prompt.id, prompt.role, prompt.turn, prompt.text), first, marked, media];
  const { inspect, effects, buttons, send } = composer(true, rows);
  let draft: ReturnType<typeof inspectMainChat>;
  const page: ChatPage = {
    async evaluate(probe: unknown, operation?: unknown, handle?: unknown) {
      assert.equal(probe, inspectMainChat);
      assert.ok(operation && typeof operation === 'object' && 'kind' in operation && typeof operation.kind === 'string');
      return structuredClone(inspect({ ...operation, kind: operation.kind }, handle ? draft : undefined));
    },
    async evaluateHandle(probe, operation) {
      assert.equal(probe, inspectMainChat);
      draft = inspect(operation);
      buttons.push(send);
      return { async evaluate(read) { return read(draft); }, async dispose() {} };
    },
  };
  const workspace = { page, profileId: 'profile-a', targetId: 'original' };
  const ready = async () => ({ status: 'ready' as const, page: workspace });
  const chat = await bindMainChat({ recheckReadyPage: ready, recheckDraftPage: ready }, workspace, () => true).prepare();
  assert.ok(chat.readConversation);
  const principal = owner('bot-a', { kind: 'main' });
  using store = openBridgeStore(':memory:', trustedAccess());
  const { conversationId } = store.saveRoute(principal, { conversationId: 'general', profileId: workspace.profileId, title: 'General' });
  const admitted = store.admitGeneral(principal, { conversationId, updateId: 1, messageId: 1, text: prompt.text });
  assert.equal(admitted.decision, 'accepted');
  const { taskId } = admitted.task;
  const promptClaim = store.claimAction(principal, { kind: 'prompt', taskId }, 'seed');
  assert.ok(promptClaim.won);
  const { messages: history } = chat.baseline;
  store.confirmPrompt(principal, { actionId: promptClaim.action.actionId, claimToken: promptClaim.claimToken, outgoingId: prompt.id }, {
    expectedRevision: 0, problemCode: null, checkpoint: JSON.stringify({ history: [], outgoingId: prompt.id, turn: prompt.turn,
      observation: { targetId: workspace.targetId, following: history.slice(1) } }),
  });
  store.saveMessage(principal, { taskId, museMessageId: answer.id, role: 'conversation', position: 1, version: 1, content: answer.text });
  const delivery = store.prepareDelivery(principal, { taskId, deliveryId: 'first-answer', version: 1, part: 0,
    source: { kind: 'conversation-message', museMessageId: answer.id }, telegramTextPart: { kind: 'send', text: answer.text } });
  const deliveryClaim = store.claimAction(principal, { kind: 'delivery', deliveryId: delivery.deliveryId }, 'seed');
  assert.ok(deliveryClaim.won);
  store.recordOutcome(principal, deliveryClaim.action.actionId, deliveryClaim.claimToken, 'confirmed', '1');
  store.holdGeneralObservation(principal, taskId, REPLY_PROVENANCE_HELD);
  const { task, bodies } = store.readProvenanceAnchor(principal, taskId);
  const candidates = [textIdentity, mediaIdentity];
  const read = () => chat.readConversation?.(history, bodies, candidates);
  for (const [parent, unsafe] of [[body, textNode('stray text')], [excludedAction, element('button')],
    [mediaContent, textNode('stray text')], [mediaButton, element('a')], [toolbar, element('button')]] as const) {
    parent.childNodes.push(unsafe);
    assert.equal(await read(), undefined);
    parent.childNodes.pop();
  }
  stream.visible = false;
  assert.equal(await read(), undefined);
  stream.visible = true;
  assert.deepEqual(structuredClone((await read())?.messages.slice(-2)), [{ ...textIdentity, text }, mediaIdentity]);
  const sent: string[] = [];
  const signal = new AbortController().signal;
  await refreshConversation({ store, principal, task, signal }, chat, async (_, body) => { sent.push(body); return '2'; });
  assert.deepEqual(sent, [text]);
  const saved = store.readProvenanceAnchor(principal, taskId);
  assert.deepEqual(saved.bodies.at(-1), { ...textIdentity, conversationOnly: true, text });
  assert.ok(store.isProvenanceSlotReleased(principal, taskId));
  assert.ok(await chat.readConversation(history, saved.bodies, []));
  assert.equal(await chat.readConversation(history, [...bodies, { ...textIdentity, conversationOnly: true, text: `${text}\n${label}` }], []), undefined);
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
  await chat.submit('Next prompt', signal, saved.bodies, undefined, true, 0);
  assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: 1 });
});

for (const mode of ['exact rollover', 'changed row', 'changed after guard', 'changed target', 'changed document', 'lost insert receipt', 'lost click receipt',
  'persisted cancellation', 'persisted cancellation with changed row'] as const) {
  test(`ordinary General submission after a released turn handles late rollover (${mode})`, async t => {
    const access = trustedAccess();
    const principal = owner('bot-a', { kind: 'main' });
    using store = openBridgeStore(':memory:', access);
    const { conversationId } = store.saveRoute(principal, { conversationId: 'general', profileId: 'profile-a', title: 'General' });
    const rows = Array.from({ length: 40 }, (_, index) => message(`history-${index}`, 'assistant', `old-${index}`));
    const { inspect, state, editor, effects } = composer(false, rows);
    const stop = new globalThis.AbortController();
    t.after(() => stop.abort());
    const sent: string[] = [], notices: string[] = [], diagnostics: string[] = [], dispatched: string[] = [];
    const insertionClaims: { id: string; historyLength: number }[] = [];
    const persisted = mode.startsWith('persisted');
    let rolloverSeen = false;
    let woke = false;
    let draft: ReturnType<typeof inspectMainChat>;
    const page: ChatPage = {
      async evaluate(probe: unknown, operation?: unknown, handle?: unknown) {
        assert.equal(probe, inspectMainChat);
        assert.ok(operation && typeof operation === 'object' && 'kind' in operation && typeof operation.kind === 'string');
        const result = inspect({ ...operation, kind: operation.kind }, handle ? draft : undefined);
        if (operation.kind === 'send' && result === 'ready') {
          const index = dispatched.push(editor.value);
          rows.push(message(`owner-${index}`, 'user', `turn-${index}`, editor.value),
            message(`reply-${index}`, 'assistant', `turn-${index}`, `Answer ${index}`));
          editor.draft = '';
          if (index === 2 && mode === 'lost click receipt') throw new Error('Synthetic lost click response');
        }
        return structuredClone(result);
      },
      async evaluateHandle(probe, operation) {
        assert.equal(probe, inspectMainChat);
        const latest = store.latestGeneralTurn(principal, conversationId);
        assert.ok(latest);
        const [action] = store.listTaskActions(principal, latest.taskId);
        assert.equal(action.status, 'claimed');
        if (operation.text === 'Next owner input') {
          insertionClaims.push({ id: action.actionId, historyLength: operation.baseline.messages.length });
          if (!persisted && !rolloverSeen) {
            assert.equal(woke, true);
            assert.equal(rows.length, 42);
            rows.splice(0, 2); // After wake's refreshed snapshot, before the actual DOM insertion guard.
            if (mode === 'changed row') rows[5] = message('unknown', 'user', 'unrelated');
            rolloverSeen = true;
          }
        }
        draft = inspect(operation);
        if (draft === 'idle-rollover-before-insert') {
          assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: 1 });
          if (mode === 'changed after guard') rows[0].dataset.messageTurnId = 'changed-visible-label';
          if (mode === 'changed target') workspace = { ...workspace, targetId: 'replacement' };
          if (mode === 'changed document') state.timeOrigin++;
          if (mode === 'lost insert receipt') throw new Error('Synthetic lost insert response');
        }
        return { async evaluate(read) { return read(draft); }, async dispose() {} };
      },
    };
    let workspace = { page, profileId: 'profile-a', targetId: 'original' };
    const ready = async () => ({ status: 'ready' as const, page: workspace });
    const service = createMessaging({ store, access, signal: stop.signal, report() {}, async notify(text) { notices.push(text); },
      async send(_, text) { sent.push(text); return String(sent.length); },
      muse: {
        async prepare() {
          const bound = bindMainChat({ recheckReadyPage: ready, recheckDraftPage: ready }, workspace, () => true, code => diagnostics.push(code));
          const chat = await bound.prepare();
          return { ...chat, async wakeIfIdle() {
            if (rows.length !== 42 || woke) return;
            woke = true;
            return bound.prepare();
          } };
        },
        async disconnect() {},
      },
    });
    const input = (id: number, text: string) => ({ principal, updateId: id, messageId: id, text });
    await service.receive(input(1, 'First owner input'));
    await service.drain();
    const [first] = store.listTasks(principal, conversationId);
    assert.ok(store.isGeneralSlotReleased(principal, first.taskId));
    assert.deepEqual(sent, ['Answer 1']);
    let cancelledId: string | undefined;
    if (persisted) {
      const cancelled = store.admitGeneral(principal, { conversationId, updateId: 2, messageId: 2, text: 'Stale cancelled input' });
      assert.equal(cancelled.decision, 'accepted');
      cancelledId = cancelled.task.taskId;
      const history = rows.map(({ dataset }) => ({ id: dataset.messageId, turn: dataset.messageTurnId, role: dataset.messageRole }));
      history[0].turn = 'retired-label'; // Nonredundant checkpoint; the old leading row is no longer rendered.
      store.recordTaskCheckpoint(principal, cancelledId, { expectedRevision: 0, checkpoint: JSON.stringify({ history }), problemCode: null });
      const claim = store.claimAction(principal, { kind: 'prompt', taskId: cancelledId }, 'old-worker');
      assert.ok(claim.won);
      store.cancelUnsentPrompt(principal, claim.action.actionId, claim.claimToken, 'muse-rejected-before-insert');
      assert.equal(store.latestGeneralTurn(principal, conversationId)?.taskId, first.taskId);
      rows.splice(0, 2);
      if (mode === 'persisted cancellation with changed row') rows[0].dataset.messageTurnId = 'changed-visible-label';
      await service.receive(input(2, 'Stale cancelled input'));
    }
    const next = input(3, 'Next owner input');
    await service.receive(next);
    await service.drain();
    await service.receive(next);
    const task = store.listTasks(principal, conversationId).at(-1);
    assert.ok(task);
    assert.equal(task.instruction, next.text);
    const matches = mode === 'exact rollover' || mode === 'persisted cancellation';
    const uncertain = mode === 'lost insert receipt' || mode === 'lost click receipt';
    const actions = store.listTaskActions(principal, task.taskId).filter(row => row.kind === 'prompt');
    assert.deepEqual(actions.map(({ status, attempt }) => [status, attempt]), mode === 'persisted cancellation with changed row' ? [] :
      [[matches ? 'confirmed' : uncertain ? 'uncertain' : 'failed', 1]]);
    assert.deepEqual(dispatched, matches || mode === 'lost click receipt' ? ['First owner input', next.text] : ['First owner input']);
    assert.deepEqual(sent, matches ? ['Answer 1', 'Answer 2'] : ['Answer 1']);
    assert.deepEqual(insertionClaims.map(row => row.historyLength), mode === 'persisted cancellation with changed row' ? [] :
      mode === 'persisted cancellation' ? [40] : mode === 'exact rollover' || mode === 'lost click receipt' ? [42, 40] : [42]);
    assert.ok(insertionClaims.every(({ id }) => id === actions[0]?.actionId));
    assert.deepEqual(diagnostics, mode === 'changed row' ? ['chat-changed'] : mode === 'lost insert receipt' ? ['draft-unverified'] :
      persisted ? [] : mode === 'lost click receipt' ? ['idle-rollover-before-insert', 'page-evaluation'] : ['idle-rollover-before-insert']);
    if (matches) {
      assert.ok(store.isGeneralSlotReleased(principal, task.taskId));
      assert.deepEqual(notices, []);
    } else assert.equal(notices.length, 1);
    if (cancelledId) {
      assert.equal(store.getTask(principal, cancelledId).status, 'cancelled');
      assert.equal(store.listTaskActions(principal, cancelledId)[0].evidence, 'muse-rejected-before-insert');
    }
    stop.abort();
    await service.drain();
  });
}

for (const mode of ['verified', 'foreign draft', 'document changed', 'interior relabel', 'unknown user', 'lost evaluation'] as const) {
  test(`conversation Send rechecks the owned draft after Stop (${mode})`, async () => {
    const rows = Array.from({ length: 40 }, (_, index) => message(`old-${index}`, 'assistant', `turn-${index}`));
    const { inspect, state, buttons, send, effects, editor } = composer(true, rows);
    const text = 'Owner input';
    let draft: ReturnType<typeof inspectMainChat>;
    let checkedBusy = false;
    let insertions = 0;
    const page: ChatPage = {
      async evaluate(probe: unknown, operation?: unknown, handle?: unknown) {
        assert.equal(probe, inspectMainChat);
        assert.ok(operation && typeof operation === 'object' && 'kind' in operation && typeof operation.kind === 'string');
        if (operation.kind === 'send' && state.busy) {
          assert.ok(handle);
          const status = inspect({ ...operation, kind: 'send' }, draft);
          assert.equal(status, 'conversation-busy'); // Stop is visible and Send is still absent.
          assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: 0 });
          checkedBusy = true;
          state.busy = false;
          if (mode === 'foreign draft') editor.draft = 'Owner-edited draft';
          if (mode === 'document changed') state.timeOrigin++;
          if (mode === 'lost evaluation') throw new Error('Response lost');
          return status;
        }
        return inspect({ ...operation, kind: operation.kind }, handle ? draft : undefined);
      },
      async evaluateHandle(probe, operation) {
        assert.equal(probe, inspectMainChat);
        draft = inspect(operation);
        if (++insertions === 1) {
          state.busy = true;
          rows.splice(0, 2);
          rows[0].dataset.messageTurnId = 'leading-one';
          rows[1].dataset.messageTurnId = 'leading-two';
          if (mode === 'interior relabel') rows[3].dataset.messageTurnId = 'interior';
          rows.push(message('first-append', mode === 'unknown user' ? 'user' : 'assistant', 'independent'),
            message('second-append', 'assistant', 'another-turn'));
        } else buttons.push(send);
        return { async evaluate(read) { return read(draft); }, async dispose() {} };
      },
    };
    const workspace = { page, profileId: 'profile', targetId: 'original' };
    const ready = async () => ({ status: 'ready' as const, page: workspace });
    const chat = bindMainChat({ recheckReadyPage: ready, recheckDraftPage: ready }, workspace, () => true);
    const signal = new AbortController().signal;
    const initial = await chat.prepare();
    await assert.rejects(initial.submit(text, signal, [], undefined, true, 36), mode === 'verified' ? ConversationAppendedBeforeSend :
      mode === 'lost evaluation' ? /Send unconfirmed: page-evaluation/ : HeldTranscriptChanged);
    assert.equal(checkedBusy, true);
    if (mode === 'verified') {
      assert.equal(editor.value, '');
      assert.deepEqual(effects, { writes: 2, inputs: 2, clicks: 0 });
      const refreshed = await chat.prepare();
      await refreshed.submit(text, signal, [], undefined, true, 34);
      assert.deepEqual(effects, { writes: 3, inputs: 3, clicks: 1 });
    } else {
      assert.equal(editor.value, mode === 'foreign draft' ? 'Owner-edited draft' : text);
      assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: 0 });
    }
  });
}

test('a silent binding change inside DOM evaluation invalidates both baseline and composer snapshots', async () => {
  const { inspect } = composer(true);
  let stable = true;
  let drift = true;
  const page: ChatPage = {
    async evaluate() {
      stable = !drift;
      return inspect({ kind: 'read', captureDocument: true });
    },
    async evaluateHandle(): Promise<never> { return assert.fail('Recovery cannot insert'); },
  };
  const workspace = { page, profileId: 'profile', targetId: 'target' };
  const chat = bindMainChat({
    async recheckReadyPage() { return { status: 'ready', page: workspace, isCurrent: async () => stable }; },
    async recheckDraftPage() { return assert.fail('No draft'); },
  }, workspace, () => true);
  await assert.rejects(chat.prepare(), /unavailable/);
  drift = false;
  const prepared = await chat.resume('prompt');
  drift = true;
  const outgoing = { id: 'request', turn: 'turn', role: 'user' } as const;
  await assert.rejects(prepared.read([], outgoing), /unavailable/);
  assert.ok(prepared.readReady);
  await assert.rejects(prepared.readReady([], outgoing, []), /changed/);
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

test('wake requires the live Connected label on the same focused Muse document', () => {
  const label = { title: 'Connected', textContent: 'Connected', closest: () => null, checkVisibility: () => true,
    getBoundingClientRect: () => ({ top: 0, right: 50, bottom: 10, left: 0 }) };
  let focused = true;
  const scope = { document: { visibilityState: 'visible', hasFocus: () => focused, querySelectorAll: () => [label] },
    location: { origin: 'https://muse.ai', pathname: '/', search: '', hash: '' },
    performance: { timeOrigin: 1000 }, innerWidth: 200, innerHeight: 200 };
  Object.assign(scope, { window: scope, top: scope });
  const status = () => runInNewContext(`(${inspectMuseConnection.toString()})(1000)?.status`, scope);
  assert.equal(status(), 'connected');
  label.textContent = 'Connecting';
  assert.equal(status(), undefined);
  focused = false;
  assert.equal(status(), 'unfocused');
  scope.performance.timeOrigin++;
  assert.equal(status(), 'workspace-changed');
});

for (const [mode, duration] of [['delayed', 7_000], ['move only', 7_000], ['already connected', 0],
  ['timeout', 25_000], ['late sample', 25_001], ['abort', 7_000], ['document changed', 7_000],
  ['focus lost', 7_000], ['target changed', 7_000], ['surface changed', 0], ['draft after wake', 7_000],
  ['new document after wake', 7_000]] as const) {
  test(`idle wake waits for verified Connected (${mode})`, async context => {
    let clock = 0;
    context.mock.method(performance, 'now', () => clock);
    const stop = new globalThis.AbortController();
    const rows = Array.from({ length: 44 }, (_, index) => message(`row-${index}`, 'assistant', `turn-${index}`));
    const { inspect, effects, editor, state } = composer(true, rows);
    const wheel = { x: 20, y: 40, deltaY: 112 };
    let moves = 0, scrolls = 0;
    let baselineReads = 0;
    const timings: { stage: string; elapsed: number }[] = [];
    const page: ChatPage = {
      mouse: {
        async move(x, y) { assert.deepEqual([x, y], [wheel.x, wheel.y]); moves++; },
        async wheel(options) { assert.deepEqual(options, { deltaY: wheel.deltaY }); scrolls++; },
      },
      async evaluate(probe: unknown, operation?: unknown) {
        if (probe === inspectMainChat) {
          assert.deepEqual(operation, baselineReads++ === 0 ? { kind: 'read', captureDocument: true } :
            { kind: 'read', checkReady: true, captureDocument: true });
          assert.ok(operation && typeof operation === 'object' && 'kind' in operation && operation.kind === 'read');
          return inspect({ ...operation, kind: operation.kind });
        }
        if (probe !== inspectMuseConnection) {
          assert.equal(typeof operation, 'number');
          assert.ok(typeof operation === 'number' && operation > 0 && operation <= 250);
          clock += operation;
          return;
        }
        assert.equal(operation, 1000);
        if (mode === 'already connected') return { status: 'connected' };
        if (!moves) return { status: 'idle', wheel };
        if (mode === 'surface changed') return { status: 'idle', wheel: { ...wheel, x: 30 } };
        if (!scrolls && mode !== 'move only') return { status: 'idle', wheel };
        if (mode === 'timeout') return;
        if (mode === 'late sample') {
          clock = 25_001;
          return { status: 'connected' };
        }
        if (clock < 7_000) return;
        if (mode === 'abort') stop.abort();
        if (mode === 'document changed') return { status: 'workspace-changed' };
        if (mode === 'focus lost') return { status: 'unfocused' };
        rows.splice(0, 4);
        if (mode === 'draft after wake') editor.draft = 'Owner draft';
        if (mode === 'new document after wake') state.timeOrigin++;
        return { status: 'connected' };
      },
      async evaluateHandle(): Promise<never> { return assert.fail('Wake cannot insert'); },
    };
    const workspace = { page, profileId: 'profile', targetId: 'target' };
    const chat = await bindMainChat({
      async recheckReadyPage() {
        return { status: 'ready', page: workspace, isCurrent: async () => mode !== 'target changed' || clock < 7_000 };
      },
      async recheckDraftPage() { return assert.fail('Wake cannot check a draft'); },
    }, workspace, () => true).prepare();
    const wake = chat.wakeIfIdle?.(stop.signal, (stage, start) => timings.push({ stage, elapsed: clock - start }));
    assert.ok(wake);
    if (mode === 'already connected') assert.equal(await wake, undefined);
    else if (mode === 'delayed' || mode === 'move only') {
      const refreshed = await wake;
      assert.ok(refreshed);
      assert.equal(refreshed.baseline.messages.length, 40);
      assert.equal(refreshed.baseline.messages[0].id, 'row-4');
      assert.equal(chat.baseline.messages.length, 44);
    }
    else await assert.rejects(wake, /wake timed out|Stopping|Workspace changed|wake surface changed/);
    assert.equal(moves, Number(mode !== 'already connected'));
    assert.equal(scrolls, Number(!['already connected', 'move only', 'surface changed'].includes(mode)));
    assert.deepEqual(timings, mode === 'already connected' ? [] : [{ stage: 'idle-wake', elapsed: duration }]);
    assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
  });
}

for (const [change, reason] of [
  ['hydrated Send', ''], ['foreign Send', 'send-unbound'], ['new root', 'composer-changed'], ['new editor', 'composer-changed'],
  ['unknown editor', 'editor-unsafe'], ['no Send', 'send-missing'], ['disabled Send', 'send-disabled'],
  ['duplicate Send', 'send-ambiguous'], ['draft changed', 'draft-mismatch'], ['wrong route', 'not-main'],
  ['live logout', 'login-conflict'], ['logged out', 'muse-login-required'], ['logout before draft', 'muse-login-required'],
  ['unknown login', 'muse-login-unknown'],
  ['target after insertion', 'surface-unsafe'], ['target before insertion', 'Workspace changed'], ['history before insert', 'chat-changed'],
]) {
  test(`marked composer submission: ${change}`, async () => {
    const rows: object[] = [];
    const { inspect, links, Control, Editor, effects, editor, editors, buttons, send, replaceRoot, location } = composer(true, rows);
    const text = '  sample 🌉\nline two  ';
    let receipt: ReturnType<typeof inspectMainChat>;
    let disposals = 0;
    let manuallyLoggedIn = false;
    let logoutBeforeDraft = false;
    const reports: string[] = [];
    const alerts: OwnerAlert[] = [];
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
        if (logoutBeforeDraft) return { login: 'logged-out' };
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
        if (change === 'logged out' && !manuallyLoggedIn) return { login: 'logged-out' };
        if (change === 'unknown login') return { login: 'unknown' };
        return { login: 'logged-in', editorReady: false };
      },
      async alertOwner(alert) { alerts.push(alert); },
    });
    const checked = await prepareMainChat(session, profile, true, reason => reports.push(reason));
    assert.equal(checked.status, 'ready');
    if (checked.status !== 'ready') assert.fail('expected preflight readiness');
    assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
    const chat = await checked.prepare();
    logoutBeforeDraft = change === 'logout before draft';
    if (change === 'target before insertion') workspace.targetId = 'replaced';
    if (change === 'history before insert') rows.push(message('new-row', 'user', 'new-turn'));
    if (reason) {
      const expected = reason === 'muse-login-required' ? PromptNotDispatched :
        change === 'history before insert' ? PromptRejectedBeforeInsert :
        { message: change === 'target before insertion' ? reason : `Send blocked: ${reason}` };
      await assert.rejects(chat.submit(text, { aborted: false }), expected);
    } else {
      const stages: string[] = [];
      await chat.submit(text, { aborted: false }, undefined, (stage, start) => {
        assert.ok(start <= performance.now());
        stages.push(stage);
      });
      assert.deepEqual(stages, ['insert-guard', 'draft-ready', 'send-guard', 'click']);
      await assert.rejects(chat.submit(text, { aborted: false }), /Workspace changed|Editor changed/);
    }
    const reachedInsert = Number(change !== 'target before insertion' && !logoutBeforeDraft);
    const inserted = change === 'history before insert' ? 0 : reachedInsert;
    assert.equal(disposals, reachedInsert);
    assert.deepEqual(reports, reachedInsert && reason ? [reason] : []);
    assert.deepEqual(alerts, reason === 'muse-login-required' ? [{ profileId: profile.profileId, reason }] : []);
    if (change === 'logged out') {
      assert.deepEqual(await session.ensureExistingReady(profile.profileId), { status: 'blocked', reason: 'manual-login-paused' });
      manuallyLoggedIn = true;
      assert.deepEqual(await session.resumeAfterManualLogin(profile.profileId), { status: 'blocked', reason: 'editor-not-ready' });
      assert.deepEqual(await session.ensureExistingReady(profile.profileId), { status: 'blocked', reason: 'manual-login-paused' });
    }
    assert.equal(editor.value, change === 'draft changed' ? 'other draft' : inserted ? text : '');
    assert.deepEqual(effects, { writes: inserted, inputs: inserted, clicks: Number(!reason) });
  });
}

for (const mode of ['confirmed', 'fresh', 'draft', 'expired', 'late-login'] as const) {
  test(`app and managed workspace handle manual login: ${mode}`, { timeout: 8000 }, async (context) => {
    const stop = new AbortController();
    const done = Promise.withResolvers<void>();
    const unsent = Promise.withResolvers<void>();
    const probed = Promise.withResolvers<void>();
    const deadline = new globalThis.AbortController();
    const expires = mode === 'expired' || mode === 'late-login';
    if (expires) context.mock.method(AbortSignal, 'timeout', (waitMs: number) => {
      assert.equal(waitMs, 120_000);
      return deadline.signal.aborted ? new globalThis.AbortController().signal : deadline.signal;
    });
    const freshUpdateId = mode === 'late-login' ? 4 : mode === 'fresh' ? 2 : 1;
    const ownerId = '456';
    const config = parseTelegramConfig(JSON.stringify({ botId: '123', token: '123:synthetic',
      ownerTelegramUserId: ownerId, museAccountId: 'sample' }), 'sample-profile');
    using store = openBridgeStore(':memory:', config.access);
    const privateSentinel = 'synthetic-private-work';
    const reply = 'Linked synthetic result';
    const incoming = (id: number, senderId = 456) => ({ update_id: id, message: { message_id: id, date: 100, text: `${privateSentinel}-${id}`,
      from: { id: senderId, is_bot: false, first_name: 'Owner' }, chat: { id: senderId, type: 'private' as const, first_name: 'Owner' } } });
    const input = readGeneralText('123', incoming(1));
    assert.ok(input);
    const { principal } = input;
    const rows = restoredRows();
    const { inspect, editor, effects } = composer(false, rows);
    const notices: string[] = [];
    const reports: string[] = [];
    const submitted: string[] = [];
    let loggedIn = true;
    let loginProbes = 0;
    let polls = 0;
    let starts = 0;
    let recoveredReads = 0;
    let readyReads = 0;
    let receipt: ReturnType<typeof inspectMainChat>;
    const handle: Awaited<ReturnType<ChatPage['evaluateHandle']>> = {
      async evaluate(readReceipt) { return readReceipt(receipt); },
      async dispose() {},
    };
    function appendReply() {
      const answer = message('answer', 'assistant', 'current');
      answer.childNodes.push(new MessageElement('[data-hatch-markdown-streaming]', reply));
      rows.push(answer);
    }
    const page: ChatPage = {
      async evaluate(probe: unknown, operation?: unknown) {
        if (!operation) {
          if ((mode === 'confirmed' || mode === 'expired') && !loginProbes) loggedIn = false;
          if (recoveredReads >= 2) done.resolve();
          await new Promise<void>(resolve => setImmediate(resolve));
          return;
        }
        assert.equal(probe, inspectMainChat);
        assert.ok(typeof operation === 'object' && 'kind' in operation && typeof operation.kind === 'string');
        const result = inspect({ ...operation, kind: operation.kind }, receipt);
        if (operation.kind === 'send' && result === 'ready') {
          submitted.push(editor.value);
          const request = message('out', 'user', 'current');
          request.childNodes.push(new MessageElement('[data-hatch-plain-text]', editor.value));
          rows.push(request);
          editor.draft = '';
          if (freshUpdateId > 1) appendReply();
        }
        if (operation.kind === 'read' && (mode === 'fresh' || loginProbes) && rows.length === 4) recoveredReads++;
        if ('checkReady' in operation && result && ++readyReads === 2) setImmediate(() => done.resolve());
        return result;
      },
      async evaluateHandle(probe, operation) {
        assert.equal(probe, inspectMainChat);
        receipt = inspect(operation);
        if (mode === 'draft') loggedIn = false;
        return handle;
      },
    };
    const profilePage = { profileId: config.binding.profileId, targetId: 'same-tab', page };
    const sdk = {
      async authenticate() { return 'authenticated' as const; },
      async hasExactProfile(profileId: string) { return profileId === profilePage.profileId; },
      async openProfilePage(): Promise<never> { return assert.fail('Unexpected new tab'); },
    };
    const loginNotice = 'BridgeMuse: silakan login manual di profil 01.';
    const heldNotice = 'BridgeMuse: status belum pasti. Perlu pemeriksaan.';
    assert.equal(await runApp(stop.signal, {
      preflight: true, readConfig: () => config, openStore: () => store, report: line => reports.push(line),
      workspace: (binding, alertOwner, _reportStage, reportSendProblem) => bindManagedChat(binding, {
        async start() { starts++; },
        async disconnect() {},
        async observe() {
          const status = loggedIn && !editor.value ? 'present' : 'draft-unsafe';
          return { status: 'owned-connected', processId: 'same-process', sdk, surface: { status, page: profilePage },
            occupancy: { windows: 1, pages: 1, startupPickerWindows: 0, peakWindows: 1, peakPages: 1, peakStartupPickerWindows: 0 } };
        },
        isCurrent: (_, profileId, expected) => profileId === profilePage.profileId && expected.processId === 'same-process' &&
          expected.sdk === sdk && expected.surface.status === (loggedIn && !editor.value ? 'present' : 'draft-unsafe') &&
          expected.surface.page === profilePage,
        async relaunchIfStillDead() { assert.fail('Unexpected new process'); },
      }, async () => {
        if (loggedIn) return { login: 'logged-in', editorReady: !editor.value };
        if (notices.includes(loginNotice) && ++loginProbes === 1) {
          setImmediate(() => {
            if (expires) {
              deadline.abort(new DOMException('Synthetic deadline', 'TimeoutError'));
              loggedIn = true;
              if (mode === 'expired') appendReply();
              return;
            }
            if (mode === 'draft') {
              stop.abort(); // Cancel the login wait while preserving the unsent draft.
              done.resolve();
              return;
            }
            loggedIn = true;
            if (mode === 'confirmed') appendReply();
          });
        }
        return { login: 'logged-out' };
      }, alertOwner, reportSendProblem),
      transport: () => ({
        async getMe() { return { id: 123, is_bot: true }; },
        async getUpdates() {
          if (++polls === 1) {
            if (freshUpdateId > 1) loggedIn = false;
            return [incoming(1), incoming(1)];
          }
          if (freshUpdateId > 1 && polls === 2) {
            await unsent.promise;
            return mode === 'late-login' ? [incoming(2, 999), incoming(3), incoming(3)] : [incoming(2), incoming(2)];
          }
          if (mode === 'late-login' && polls === 3) {
            await probed.promise;
            return [incoming(3), incoming(4), incoming(4)];
          }
          await done.promise;
          const route = store.findTelegramRoute(principal);
          assert.ok(route);
          const tasks = store.listTasks(principal, route.conversationId);
          const task = tasks.at(-1);
          assert.equal(tasks.length, freshUpdateId > 1 ? 2 : 1);
          assert.ok(task);
          assert.equal(task.instruction, `${privateSentinel}-${freshUpdateId}`);
          const actions = mode === 'draft' ? [['prompt', 'failed', 1, 'muse-logout-before-send']] : [['prompt', 'confirmed', 1, 'out']];
          if (mode === 'draft') assert.equal(task.status, 'cancelled');
          if (mode === 'confirmed' || freshUpdateId > 1) actions.push(['delivery', 'confirmed', 1, String(notices.length)]);
          if (mode === 'expired') assert.equal(task.problemCode, 'observation-held');
          assert.deepEqual(store.listTaskActions(principal, task.taskId).map(({ kind, status, attempt, evidence }) =>
            [kind, status, attempt, evidence]), actions);
          stop.abort();
          return [];
        },
        async sendMessage(chatId, text) {
          assert.equal(chatId, ownerId);
          notices.push(text);
          if (text === 'BridgeMuse: pesan belum dikirim. Periksa sesi dan editor Muse.') unsent.resolve();
          if (text === 'BridgeMuse: sesi Muse siap. Pesan ini belum dikirim; silakan kirim ulang.') probed.resolve();
          if (text === heldNotice) done.resolve();
          return { message_id: notices.length, chat: { id: 456, type: 'private' } };
        },
      }),
    }), 0);
    assert.equal(starts, 1);
    assert.equal(loginProbes, 1);
    assert.deepEqual(submitted, mode === 'draft' ? [] : [`${privateSentinel}-${freshUpdateId}`]);
    assert.equal(editor.value, mode === 'draft' ? input.text : '');
    assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: mode === 'draft' ? 0 : 1 });
    const expectedNotices = [loginNotice];
    if (freshUpdateId > 1) expectedNotices.push('BridgeMuse: pesan belum dikirim. Periksa sesi dan editor Muse.');
    if (mode === 'late-login') expectedNotices.push('BridgeMuse: sesi Muse siap. Pesan ini belum dikirim; silakan kirim ulang.');
    if (freshUpdateId > 1 || mode === 'confirmed') expectedNotices.push(reply);
    if (mode === 'expired') expectedNotices.push(heldNotice);
    assert.deepEqual(notices, expectedNotices);
    assert.ok([...notices, ...reports].every(line => !line.includes(privateSentinel)));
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
  for (const issue of ['duplicate', 'missing id', 'missing turn', 'hidden', 'nested', 'unknown role', 'foreign lane']) {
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
    if (issue === 'foreign lane') row.container = new MessageElement('section');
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
  reply.additionalSelectors.push('[onclick]');
  assert.equal(read(), undefined);
  reply.additionalSelectors.pop();
  reply.additionalSelectors.push('[data-message-item]');
  assert.equal(read(), undefined);
  reply.childNodes = [new MessageElement('[data-hatch-plain-text]', 'marked body')];
  assert.equal(read().messages[3].text, 'marked body');
  reply.additionalSelectors.push('summary');
  assert.equal(read(), undefined);
  reply.additionalSelectors.pop();
  reply.additionalSelectors.pop();
  reply.childNodes = [];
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

test('a split-turn answer needs a confirmed anchor, unchanged document and observed identity before reading text', () => {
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
  const stream = new MessageElement('[data-hatch-markdown-streaming]', 'Conversation text');
  Object.defineProperty(assistant, 'innerText', { get: () => assert.fail('read unlinked row') });
  body.additionalSelectors.push('div');
  body.childNodes = [stream];
  assistant.childNodes.unshift(body);
  const read = (outgoing?: object) => inspect({ kind: 'read', history, outgoing });
  rows.push(user);
  column.childNodes.push(user);
  assert.equal(read().messages.at(-1).text, instruction);
  const label = new MessageElement('span.sr-only[data-copy-exclude]', 'You:');
  label.attributes = ['class', 'data-copy-exclude'];
  label.childNodes = [Object.assign(new MessageElement('text', 'You:'), { nodeType: 3 })];
  label.computedStyle = { position: 'absolute', clipPath: 'inset(50%)', overflow: 'hidden', width: '1px', height: '1px' };
  promptBody.childNodes.unshift(label);
  assert.equal(read().messages.at(-1).text, instruction);
  label.computedStyle.clipPath = 'none';
  assert.equal(read(), undefined);
  label.computedStyle.clipPath = 'inset(50%)';
  label.attributes.push('title');
  assert.equal(read(), undefined);
  label.attributes.pop();
  promptBody.childNodes.shift();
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
  const reply = { id: 'reply', turn: 'reply', role: 'assistant' };
  const verified = () => inspect({ kind: 'read', history, outgoing, following: [reply],
    anchor: { documentEpoch: 1000, text: instruction } });
  assert.equal(verified().messages.at(-1).text, 'Conversation text');
  const placeholder = new MessageElement('p');
  promptBody.childNodes = [placeholder];
  assert.equal(verified().pendingOutgoing, true);
  assert.equal('text' in verified().messages.at(-1), false);
  assert.equal(read(outgoing).messages.at(-2).text, '');
  promptBody.childNodes = [paragraph];
  state.timeOrigin++;
  assert.equal(verified(), undefined);
  state.timeOrigin--;
  stream.childNodes.push(new MessageElement('button', 'Injected text'));
  assert.deepEqual(structuredClone(verified().messages.at(-1)), reply);
  stream.childNodes.pop();
  assistant.dataset.messageId = 'relabeled';
  assert.equal(verified(), undefined);
  assistant.dataset.messageId = reply.id;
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

for (const mode of ['already present', 'held on restart', 'delayed', 'relabeled late row', 'changed target', 'lost receipt', 'foreign lane',
  'bounded history', 'bounded history with internal gap'] as const) {
  test(`managed app observes split-turn text in the original General (${mode})`, { timeout: 5000 }, async () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-split-turn-'));
    const database = join(directory.path, 'bridge.sqlite');
    const config = parseTelegramConfig(JSON.stringify({ token: '123:synthetic', botId: '123', ownerTelegramUserId: '456',
      museAccountId: 'sample' }), 'profile-01');
    const instruction = 'Apa yang perlu disiapkan sebelum menanam cabai?';
    const update = { update_id: 1, message: { message_id: 10, date: 100, text: instruction,
      from: { id: 456, is_bot: false, first_name: 'Owner' }, chat: { id: 456, type: 'private', first_name: 'Owner' } } } as const;
    const input = readGeneralText('123', update);
    assert.ok(input);
    const { principal } = input;
    const bounded = mode === 'bounded history' || mode === 'bounded history with internal gap';
    const checkpointHistory = Array.from({ length: 40 }, (_, index) => ({
      id: `saved-${index}`, turn: `saved-turn-${index}`, role: index < 4 || index % 2 ? 'assistant' : 'user',
    }));
    const previousOutgoing = { id: 'prior-out', turn: 'prior-turn', role: 'user' };
    const history = bounded ? [...checkpointHistory.slice(2), previousOutgoing,
      { id: 'new-to-checkpoint', turn: 'prior-turn', role: 'assistant' }].map(({ id, turn, role }, index) =>
      message(id, role, index < 2 ? `alias-${index}` : turn)) : restoredRows();
    if (mode === 'bounded history with internal gap') history[8] = message('replacement', 'assistant', 'replacement-turn');
    const rows = [...history];
    const { inspect, editor, effects } = composer(false, rows);
    const late = message('late-old-result', 'assistant', 'old');
    const answer = message('new-answer', 'assistant', 'different');
    answer.additionalSelectors.push('[data-message-item]');
    answer.childNodes.push(new MessageElement('[data-hatch-markdown-streaming]', 'Siapkan benih dan media tanam.'));
    let foreignBodyReads = 0;
    const foreign = message('foreign-answer', 'assistant', 'foreign-turn');
    foreign.container = new MessageElement('section');
    foreign.additionalSelectors.push('[data-message-item]');
    const foreignBody = new MessageElement('[data-hatch-markdown-streaming]');
    Object.defineProperty(foreignBody, 'innerText', { get() { foreignBodyReads++; return 'Foreign text'; } });
    foreign.childNodes.push(foreignBody);
    const expectedText = 'Siapkan benih dan media tanam.';
    const held = mode === 'lost receipt' ? 'BridgeMuse: pengiriman balasan ke Telegram belum terkonfirmasi. Perlu pemeriksaan.' :
      'BridgeMuse: status belum pasti. Perlu pemeriksaan.';
    const unsent = 'BridgeMuse: pesan belum dikirim. Periksa sesi dan editor Muse.';
    const mirrored = mode === 'delayed' || mode === 'already present' || mode === 'held on restart' ||
      mode === 'lost receipt' || mode === 'bounded history';
    const priorRows = [message('late-retired-turn', 'assistant', 'saved-turn-0'),
      message('late-retired-alias-turn', 'assistant', 'saved-turn-2'),
      message('late-visible-alias-turn', 'assistant', 'alias-0'),
      message('fresh-sibling', 'assistant', 'previously-unseen-label'),
      message('durable-only-id', 'assistant', 'previously-unseen-label'),
      message('fresh-sibling-on-outgoing', 'assistant', 'current'), message('saved-1', 'assistant', 'current')];
    let oldBodyReads = 0;
    for (const row of priorRows) {
      row.additionalSelectors.push('[data-message-item]');
      const body = new MessageElement('[data-hatch-markdown-streaming]');
      Object.defineProperty(body, 'innerText', { get() { oldBodyReads++; return 'Old text'; } });
      row.childNodes.push(body);
    }
    let targetId = 'original-target';
    if (bounded) {
      using seed = openBridgeStore(database, config.access);
      const { conversationId } = seed.saveRoute(principal, { conversationId: 'original-general',
        profileId: config.binding.profileId, title: 'General' });
      const previous = seed.admitGeneral(principal, { conversationId, updateId: 99, messageId: 99, text: 'Earlier prompt' });
      assert.ok(previous.decision === 'accepted');
      const { taskId } = previous.task;
      const claim = seed.claimAction(principal, { taskId, kind: 'prompt' }, 'prior-worker');
      assert.ok(claim.won);
      seed.confirmPrompt(principal, { actionId: claim.action.actionId, claimToken: claim.claimToken, outgoingId: previousOutgoing.id }, {
        expectedRevision: 0, problemCode: null,
        checkpoint: JSON.stringify({ history: checkpointHistory, outgoingId: previousOutgoing.id, turn: previousOutgoing.turn,
          observation: { targetId: 'prior-browser-target', following: [] } }),
      });
      for (const [index, id] of ['new-to-checkpoint', 'durable-only-id'].entries()) {
        seed.saveMessage(principal, { taskId, museMessageId: id, role: 'muse', position: index + 1, version: 1, content: 'Old text' });
        const delivery = seed.prepareDelivery(principal, { taskId, deliveryId: `old-delivery-${index}`,
          source: { kind: 'message', museMessageId: id }, version: 1, part: 0 });
        const sent = seed.claimAction(principal, { kind: 'delivery', deliveryId: delivery.deliveryId }, 'prior-sender');
        assert.ok(sent.won);
        seed.recordOutcome(principal, sent.action.actionId, sent.claimToken, 'confirmed', String(70 + index));
      }
      seed.finishTask(principal, taskId, 'completed');
    }
    let receipt: ReturnType<typeof inspectMainChat>;
    let waits = 0;
    let readyReads = 0;
    let done = Promise.withResolvers<void>();
    const page: ChatPage = {
      async evaluate(probe: unknown, operation?: unknown) {
        if (!operation) {
          waits++;
          if (waits === 1 && mode === 'delayed') rows.push(answer);
          if (waits === 1 && mode === 'relabeled late row') {
            late.dataset.messageTurnId = 'different';
            late.additionalSelectors.push('[data-message-item]');
            late.childNodes.push(new MessageElement('[data-hatch-markdown-streaming]', expectedText));
          }
          if (waits >= 3) done.resolve(); // Several observations of the same snapshot.
          await new Promise<void>(resolve => setImmediate(resolve));
          return;
        }
        assert.equal(probe, inspectMainChat);
        assert.ok(typeof operation === 'object' && 'kind' in operation && typeof operation.kind === 'string');
        if (mode === 'foreign lane' && operation.kind === 'read' && 'outgoing' in operation && operation.outgoing &&
            !rows.includes(foreign)) rows.push(foreign);
        const result = inspect({ ...operation, kind: operation.kind }, receipt);
        if ('checkReady' in operation && result) {
          if (++readyReads === 1 && mode === 'bounded history' && rows.length > 40) {
            rows.splice(0, rows.length - 40); // Muse contracts the live history before the second readiness read.
          }
          if (readyReads === 2) setImmediate(() => done.resolve());
        }
        if (operation.kind === 'send' && result === 'ready') {
          const request = message('out', 'user', 'current');
          request.additionalSelectors.push('[data-message-item]');
          request.childNodes.push(new MessageElement('p', editor.value));
          rows.push(request, ...(bounded ? priorRows : [late]));
          if (mode !== 'delayed' && mode !== 'relabeled late row') rows.push(answer);
          editor.draft = '';
        }
        if (operation.kind === 'read' && 'outgoing' in operation && operation.outgoing && mode === 'changed target') {
          targetId = 'replacement-target';
        }
        return result;
      },
      async evaluateHandle(probe, operation) {
        assert.equal(probe, inspectMainChat);
        receipt = inspect(operation);
        return { async evaluate(readReceipt) { return readReceipt(receipt); }, async dispose() {} };
      },
    };
    const profileId = config.binding.profileId;
    const sdk = {
      async authenticate() { return 'authenticated' as const; },
      async hasExactProfile(id: string) { return id === profileId; },
      async openProfilePage(): Promise<never> { return assert.fail('Unexpected new tab'); },
    };
    const messages: string[] = [];
    const reports: string[] = [];
    async function run(restart: boolean) {
      const stop = new AbortController();
      let polls = 0;
      return runApp(stop.signal, { preflight: restart && mode !== 'already present' && mode !== 'held on restart', readConfig: () => config,
        openStore: () => openBridgeStore(database, config.access), report: code => reports.push(code),
        workspace: (binding, alertOwner) => bindManagedChat(binding, {
          async start() {}, async disconnect() {},
          async observe() {
            return { status: 'owned-connected', processId: 'owned', sdk,
              surface: { status: 'present', page: { profileId, targetId, page } },
              occupancy: { windows: 1, pages: 1, startupPickerWindows: 0, peakWindows: 1, peakPages: 1, peakStartupPickerWindows: 0 } };
          },
          isCurrent: (_, id, expected) => id === profileId && expected.sdk === sdk &&
            expected.surface.status === 'present' && expected.surface.page.targetId === targetId,
          async relaunchIfStillDead() { assert.fail('Unexpected process'); },
        }, async () => ({ login: 'logged-in', editorReady: !editor.value }), alertOwner),
        transport: () => ({
          async getMe() { return { id: 123, is_bot: true }; },
          async getUpdates() {
            if (++polls === 1) return [update, update, { ...update, update_id: 2,
              message: { ...update.message, message_id: 11, message_thread_id: 7 } }];
            if (!restart || mode !== 'lost receipt') await done.promise;
            stop.abort();
            return [];
          },
          async sendMessage(chatId, text, options) {
            assert.equal(chatId, '456');
            if (text !== held && text !== unsent) assert.deepEqual(options, { link_preview_options: { is_disabled: true } });
            messages.push(text);
            if (text === expectedText && mode === 'lost receipt') throw new Error('Synthetic receipt lost');
            if (text === held || text === unsent) done.resolve();
            return { message_id: messages.length, chat: { id: 456, type: 'private' } };
          },
        }),
      });
    }
    assert.equal(await run(false), 0);
    assert.equal(foreignBodyReads, 0);
    assert.equal(oldBodyReads, 0);
    if (mode === 'bounded history with internal gap') {
      assert.deepEqual(messages, [unsent]);
      assert.deepEqual(reports, ['messaging: known-history-unverified']);
      assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
      using store = openBridgeStore(database, config.access);
      const task = store.listTasks(principal, 'original-general').at(-1);
      assert.ok(task);
      assert.equal(task.status, 'cancelled');
      assert.equal(task.checkpointRevision, 0);
      assert.deepEqual(store.listTaskActions(principal, task.taskId), []);
      return;
    }
    assert.deepEqual(messages, mode === 'lost receipt' ? [expectedText, held] : mirrored ? [expectedText] : [held]);
    assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: 1 });
    {
      using store = openBridgeStore(database, config.access);
      const route = store.findTelegramRoute(principal);
      assert.ok(route);
      const tasks = store.listTasks(principal, route.conversationId);
      assert.equal(tasks.length, bounded ? 2 : 1);
      const task = tasks.at(-1);
      assert.ok(task);
      assert.equal(task.status, 'running');
      assert.equal(task.problemCode, mirrored && mode !== 'lost receipt' ? null : 'observation-held');
      assert.equal(store.isGeneralSlotReleased(principal, task.taskId), mirrored && mode !== 'lost receipt');
      if (mode === 'held on restart') {
        assert.ok(store.resumeReleasedGeneralSlot(principal, task.taskId));
        store.recordTaskCheckpoint(principal, task.taskId, { expectedRevision: task.checkpointRevision,
          checkpoint: task.checkpoint, problemCode: 'observation-held' });
      }
      const records = store.listMessages(principal, task.taskId);
      assert.deepEqual(records.map(({ role, content }) => [role, content]),
        [['requester', instruction], ...(mirrored ? [['conversation', expectedText]] : [])]);
      assert.deepEqual(store.listDeliveries(principal, task.taskId).map(({ source, status }) => [source.kind, status]),
        mirrored ? [['conversation-message', mode === 'lost receipt' ? 'uncertain' : 'confirmed']] : []);
      const event = records.find(record => record.role === 'conversation');
      if (event) {
        assert.throws(() => store.saveMessage(principal, { ...event, role: 'muse' }), /conflicts/);
        assert.throws(() => store.activateQuestion(principal, { ...event, options: [] }), /conflicts/);
        assert.throws(() => store.prepareDelivery(principal, { ...event, deliveryId: 'false-link', part: 0,
          source: { kind: 'message', museMessageId: event.museMessageId } }), /conflicts/);
      }
    }
    if (mirrored) {
      if (mode === 'already present' || mode === 'bounded history' || mode === 'held on restart') {
        waits = 0;
        done = Promise.withResolvers<void>();
        readyReads = 0;
        targetId = 'new-startup-target';
        assert.equal(await run(true), 0);
        assert.ok(readyReads >= 2, 'Startup must restore even a normally released turn');
        assert.deepEqual(messages, [expectedText]);
        using reopened = openBridgeStore(database, config.access);
        const route = reopened.findTelegramRoute(principal);
        assert.ok(route);
        const released = reopened.listTasks(principal, route.conversationId).at(-1);
        assert.ok(released);
        assert.ok(reopened.isGeneralSlotReleased(principal, released.taskId));
        assert.equal(oldBodyReads, 0);
      }
      if (mode === 'lost receipt') {
        done = Promise.withResolvers<void>();
        answer.dataset.messageTurnId = 'current'; // A persisted unlinked identity may never become a task result.
        assert.equal(await run(true), 0);
        assert.deepEqual(messages, [expectedText, held]);
        using reopened = openBridgeStore(database, config.access);
        const route = reopened.findTelegramRoute(principal);
        assert.ok(route);
        const original = reopened.listTasks(principal, route.conversationId).at(-1);
        assert.ok(original);
        assert.deepEqual(reopened.listDeliveries(principal, original.taskId).map(row => row.status), ['uncertain']);
      }
      assert.equal(effects.clicks, 1);
    }
  });
}

test('DOM reader ignores sidebar, menu and activity while requiring unique message and turn identities', () => {
  const lane = new MessageElement('section');
  const row = (id: string, role: string, turn = 'turn') => ({
    dataset: { messageId: id, messageRole: role, messageTurnId: turn }, innerText: id,
    parentElement: lane, closest: () => null, querySelector: () => null, checkVisibility: () => true, getClientRects: () => [1],
  });
  const rows = [row('menu', 'assistant'), row('activity', 'status'), row('input', 'user'), row('answer', 'assistant')];
  const chats = { ...row('chats', 'control'), matches: () => true, title: '',
    innerText: 'Chats\nOpen chat and side chats', getAttribute: () => null };
  const document = {
    querySelector: () => null,
    querySelectorAll(selector: string) {
      if (selector === 'textarea') return [{ value: '', matches: () => true, closest: () => null,
        checkVisibility: () => true, getClientRects: () => [1] }];
      if (selector.startsWith('button')) return [chats];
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
