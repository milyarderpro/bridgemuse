import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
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
import { submitPrompt } from '../../src/features/messaging/prompt.ts';
import { refreshConversation } from '../../src/features/messaging/provenance.ts';
import { recoverGeneralTask, releaseHeldDeliverySlot } from '../../src/features/messaging/recover.ts';
import { mirrorMessage, mirrorReplies } from '../../src/features/messaging/replies.ts';
import { createMessaging } from '../../src/features/messaging/service.ts';
import { bindManagedChat } from '../../src/muse/managed-chat.ts';
import { bindMainChat, ConversationAppendedBeforeSend, HeldTranscriptChanged, inspectMainChat, inspectMuseConnection, prepareMainChat, PromptNotDispatched, PromptRejectedBeforeInsert, type ChatPage, type MessageIdentity } from '../../src/muse/main-chat.ts';
import { readGeneralText } from '../../src/telegram/general.ts';
import { owner, trustedAccess } from '../database/fixtures.ts';

class MessageElement {
  id = '';
  nodeType = 1;
  dataset: { messageId?: string; messageRole?: string; messageTurnId?: string; messageGroupId?: string; rootMessageExecutionId?: string } = {};
  childNodes: MessageElement[] = [];
  container?: MessageElement;
  additionalSelectors: string[] = [];
  visible = true;
  highlighted = false;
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
  checkVisibility(options?: { opacityProperty?: boolean }) {
    return this.visible && !(options?.opacityProperty && this.closestOpacityZero());
  }
  closestOpacityZero(): boolean {
    return this.computedStyle.opacity === '0' || !!this.container?.closestOpacityZero();
  }
  getClientRects() { return [1]; }
  getAttributeNames() { return this.attributes; }
  get parentElement(): MessageElement | null { return this.nested ? this : this.container ?? null; }
  get childElementCount() { return this.childNodes.filter(child => child.nodeType === 1).length; }
  get children() { return this.childNodes.filter(child => child.nodeType === 1); }
  get firstChild() { return this.childNodes[0]; }
  getAttribute(name: string): string | null { return name === 'class' && this.highlighted ? 'hatch-reply-highlight' : null; }
  click() { assert.fail('Unexpected message control click'); }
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

class NativeJumpButton extends MessageElement {
  constructor() {
    super('button[type="button"][data-pel-click="chat_jump_to_reply"]');
    this.additionalSelectors.push('[data-pel-click="chat_jump_to_reply"]');
  }
}

const quotedUuid = 'd49abf47-c8ad-45ac-a2da-ff9b987b82af';
const splitReply = { id: 'split-reply', turn: 'split-turn', role: 'assistant', text: 'Exact split reply' } as const;

function splitReplyRow() {
  const row = message(splitReply.id, splitReply.role, splitReply.turn);
  row.additionalSelectors.push('[data-message-item]');
  row.childNodes.push(new MessageElement('[data-hatch-markdown-streaming]', splitReply.text));
  return row;
}

function nativeQuotedRow(text: string, excerpt: string) {
  function append(parent: MessageElement, ...children: MessageElement[]) {
    parent.childNodes.push(...children);
    for (const child of children) child.container = parent;
  }
  function plain(element: MessageElement) {
    const node = new MessageElement('', element.textContent);
    node.nodeType = 3;
    append(element, node);
    return element;
  }
  const row = message('quoted', 'user', 'new-turn');
  row.additionalSelectors.push('[data-message-item]', 'div[data-message-item][data-message-role="user"][data-message-id]');
  const wrapper = new MessageElement('div');
  const shell = new MessageElement('div[data-state][data-slot]');
  shell.additionalSelectors.push('div');
  const header = new MessageElement('div');
  const icon = new MessageElement('span[aria-hidden="true"]');
  append(icon, new MessageElement('svg'));
  append(header, icon, plain(new MessageElement('span', 'You replied to Muse')));
  const quote = new MessageElement('div');
  const jump = new NativeJumpButton();
  const label = plain(new MessageElement('span[dir="auto"][title]', excerpt));
  label.additionalSelectors.push('span');
  label.getAttribute = name => name === 'title' ? ` ${excerpt.replace(/\s+/gu, '\n')} ` : null;
  append(jump, label);
  const body = new MessageElement('div');
  const line = new MessageElement('div');
  const srLabel = plain(new MessageElement('span.sr-only[data-copy-exclude]', 'You:'));
  srLabel.attributes = ['class', 'data-copy-exclude'];
  srLabel.computedStyle = { position: 'absolute', clipPath: 'inset(50%)', overflow: 'hidden', width: '1px', height: '1px' };
  append(line, srLabel, plain(new MessageElement('p', text)));
  append(body, line, new MessageElement('button[aria-label="More options"]'));
  append(quote, jump, body);
  append(shell, header, quote);
  append(wrapper, shell);
  append(row, wrapper);
  return { row, jump, body, label };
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
    static [Symbol.hasInstance](value: unknown) {
      return Function.prototype[Symbol.hasInstance].call(this, value) || value instanceof NativeJumpButton;
    }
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
  const quoteDom = new Map<string, MessageElement[]>();
  const backgroundDom = new Map<string, object[]>();
  type ClassMutation = { type: string; target: MessageElement; attributeName: string; oldValue: string | null;
    addedNodes: MessageElement[]; removedNodes: MessageElement[] };
  const observers = new Set<(records: ClassMutation[]) => void>();
  class MutationObserver {
    private readonly callback: (records: ClassMutation[]) => void;
    constructor(callback: (records: ClassMutation[]) => void) { this.callback = callback; }
    observe() { observers.add(this.callback); }
    disconnect() { observers.delete(this.callback); }
    takeRecords() { return []; }
  }
  class PointerEvent extends Event {
    readonly init: PointerEventInit;
    constructor(type: string, init: PointerEventInit) { super(type, init); this.init = init; }
  }
  function commitMutation(records: ClassMutation[] = []) {
    for (const callback of observers) callback([...records]);
  }
  function highlightRows(...highlighted: MessageElement[]) {
    const selector = '.hatch-reply-highlight';
    const previous = quoteDom.get(selector) ?? [];
    quoteDom.set(selector, highlighted);
    const records: ClassMutation[] = [];
    for (const row of new Set([...previous, ...highlighted])) {
      const oldValue = row.getAttribute('class');
      row.highlighted = highlighted.includes(row);
      if (oldValue !== row.getAttribute('class')) records.push({ type: 'attributes', attributeName: 'class', target: row,
        oldValue, addedNodes: [], removedNodes: [] });
    }
    commitMutation(records);
  }
  const location = { origin: 'https://muse.ai', pathname: '/', search: '', hash: '' };
  const documentEvents = new EventTarget();
  const windowEvents = new EventTarget();
  const document = {
    visibilityState: 'visible',
    addEventListener: documentEvents.addEventListener.bind(documentEvents),
    querySelector(selector: string) {
      return backgroundDom.get(selector)?.[0] ?? (state.hasAttachment && selector.includes('Remove attachment') ? {} : null);
    },
    querySelectorAll(selector: string) {
      if (backgroundDom.has(selector)) return backgroundDom.get(selector) ?? [];
      if (selector === '[aria-label="Stop task"], [data-pel-click="status_activity_stop_click"]') {
        return state.busy ? [new MessageElement('button[aria-label="Stop task"]')] : [];
      }
      if (quoteDom.has(selector)) return quoteDom.get(selector) ?? [];
      if (selector === '[id]') return [...rows.flatMap(row => row instanceof MessageElement ? row.childNodes : []),
        ...(quoteDom.get('[role="menu"]') ?? [])].filter(node => node.id);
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
  const scope = { location, document, addEventListener: windowEvents.addEventListener.bind(windowEvents),
    getComputedStyle: (element: MessageElement) => element.computedStyle,
    performance: { get timeOrigin() { return state.timeOrigin; } } };
  Object.assign(scope, { top: scope });
  let draft: unknown;
  const inspect = (operation: { kind: string; [key: string]: unknown }, receipt?: unknown) => {
    return runInNewContext(`(${inspectMainChat.toString()})(operation, receipt)`, {
      window: scope, HTMLButtonElement: Control, HTMLTextAreaElement: Editor, HTMLElement: MessageElement, Element: MessageElement, Event,
      operation, receipt, URL, setTimeout, clearTimeout, PointerEvent, MutationObserver, AbortController: globalThis.AbortController,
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
  return { execute, inspect, editor, editors, location, buttons, links, send, chats, effects, Control, Editor, replaceRoot, state, quoteDom, backgroundDom, commitMutation, documentEvents, highlightRows };
}

for (const mode of ['clipped', 'expanded', 'released background', 'held background'] as const) test(`General recovers a confirmed operator turn with ${mode} history and one assistant append`, async () => {
  using store = openBridgeStore(':memory:', trustedAccess());
  const principal = owner('bot-a', { kind: 'main' });
  const conversationId = 'general';
  store.saveRoute(principal, { conversationId, profileId: 'profile-a', title: 'General' });
  const text = 'Synthetic operator prompt';
  const ownerInput = store.admitGeneral(principal, { conversationId, updateId: 1, messageId: 1, text: 'Initial owner input' });
  assert.ok(ownerInput.decision === 'accepted');
  store.finishTask(principal, ownerInput.task.taskId, 'cancelled');
  const admission = store.admitGeneralOperatorProbe(principal, { conversationId, text });
  assert.ok(admission.decision === 'accepted');
  const { task, task: { taskId } } = admission;
  const context = { store, principal, task, signal: { aborted: false } };
  const history: MessageIdentity[] = Array.from({ length: 44 }, (_, index) => ({
    id: `old-${index}`, turn: `old-turn-${index}`, role: index % 2 ? 'assistant' : 'user',
  }));
  const outgoing: MessageIdentity = { id: 'operator', turn: 'operator-turn', role: 'user' };
  const first: MessageIdentity = { id: 'first', turn: 'assistant-turn', role: 'assistant' };
  const appended: MessageIdentity = { ...first, id: 'appended' };
  const firstText = 'Edited operator reply';
  const appendedText = 'Summary\n' + Array.from({ length: 6 }, (_, index) => `Source ${index}: ${'details '.repeat(54)}`).join('\n');
  const replyRow = (identity: MessageIdentity, body: string) => {
    const row = message(identity.id, identity.role, identity.turn);
    row.additionalSelectors.push('[data-message-item]');
    row.childNodes.push(new MessageElement('[data-hatch-markdown-streaming]', body));
    return row;
  };
  const historyRows = history.map(row => message(row.id, row.role, row.turn));
  const promptRow = message(outgoing.id, outgoing.role, outgoing.turn, text);
  const firstRow = replyRow(first, firstText);
  const appendedRow = replyRow(appended, appendedText);
  const [markdown] = appendedRow.childNodes;
  markdown.additionalSelectors.push('div[dir][data-hatch-markdown-streaming]');
  const body = new MessageElement('div[data-hatch-assistant-message-body]');
  body.additionalSelectors.push('div');
  body.childNodes.push(markdown);
  appendedRow.childNodes = [body, new MessageElement('button[aria-label="More options"]')];
  for (let index = 0; index < 6; index++) {
    const link = new MessageElement('a', `Source ${index}`);
    const attributes = new Map([['href', `https://example.org/articles/${index}`], ['target', '_blank'],
      ['rel', 'noopener noreferrer'], ['class', 'citation']]);
    link.attributes = [...attributes.keys()];
    link.getAttribute = name => attributes.get(name) ?? null;
    markdown.childNodes.push(link);
  }
  const rows = [...historyRows, promptRow, firstRow];
  const { inspect, effects } = composer(true, rows);
  const page: ChatPage = {
    async evaluate(probe, operation) {
      assert.equal(probe, inspectMainChat, 'A ready recovered chat must not wait for a mutation');
      assert.ok(operation && typeof operation === 'object' && 'kind' in operation && operation.kind === 'read');
      return inspect({ ...operation, kind: operation.kind });
    },
    async evaluateHandle() { assert.fail('Recovery must not operate the composer'); },
  };
  const workspace = { page, profileId: 'profile-a', targetId: 'target' };
  const ready = async () => ({ status: 'ready' as const, page: workspace });
  const observer = bindMainChat({ recheckReadyPage: ready, recheckDraftPage: ready }, workspace, () => true);
  const muse = {
    async prepare() { assert.fail('Recovery must not prepare a submission'); },
    async recover() { return observer; }, async disconnect() {},
  };
  const claim = store.claimAction(principal, { kind: 'prompt', taskId }, 'original-worker');
  assert.ok(claim.won);
  store.confirmPrompt(principal, { actionId: claim.action.actionId, claimToken: claim.claimToken, outgoingId: outgoing.id }, {
    expectedRevision: 0, problemCode: null, checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn,
      observation: { targetId: workspace.targetId, documentEpoch: 1000, following: [first] } }),
  });
  await mirrorMessage(context, { ...first, text: 'Original operator reply' }, 1, async () => '2', 'conversation');
  await mirrorMessage(context, { ...first, text: firstText }, 1, async (_destination, body, change) => {
    assert.equal(body, firstText);
    assert.deepEqual(change, { kind: 'edit', messageId: '2' });
    return '2';
  }, 'conversation');
  if (mode === 'held background' || mode === 'released background') {
    store.recordTaskCheckpoint(principal, taskId, { expectedRevision: 1, problemCode: null,
      checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn,
        observation: { targetId: workspace.targetId, documentEpoch: 1000, following: [first], requiresExplicitOrigin: true } }) });
    store.releaseGeneralSlot(principal, taskId, { expectedRevision: 2, targetId: workspace.targetId,
      replies: [{ ...first, text: firstText }], backgroundProgress: { ...first, text: firstText } });
    if (mode === 'held background') {
      assert.ok(store.resumeReleasedGeneralSlot(principal, taskId));
      const { checkpointRevision } = store.getTask(principal, taskId);
      store.recordTaskCheckpoint(principal, taskId, { expectedRevision: checkpointRevision, problemCode: null,
        checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn,
          observation: { targetId: workspace.targetId, documentEpoch: 1000, following: [first, appended],
            backgroundProgress: first, requiresExplicitOrigin: true } }) });
      store.holdGeneralObservation(principal, taskId, 'reply-provenance-held');
    }
  } else store.holdGeneralObservation(principal, taskId, 'observation-held');

  const resumed = await observer.resume(text, outgoing);
  assert.equal(resumed.baseline.messages.length, 46);
  if (mode === 'clipped') rows.splice(0, 13);
  else rows.unshift(message('older-from-scroll', 'assistant', 'older-turn', 'Do not mirror this history'));
  const retainedStart = mode === 'clipped' ? 0 : 1;
  const retainedIdentity = history[mode === 'clipped' ? 13 : 0];
  rows.push(appendedRow);
  const expectedRows = rows.slice();
  const read = () => resumed.read(history, outgoing, [first]);
  for (const changed of [
    [...expectedRows.slice(0, 5), message('foreign', 'assistant', 'foreign-turn'), ...expectedRows.slice(6)],
    [...expectedRows.slice(0, retainedStart), message(retainedIdentity.id, retainedIdentity.role, 'conflicting-turn'),
      ...expectedRows.slice(retainedStart + 1)],
    [...expectedRows.slice(0, -2), appendedRow, replyRow({ ...appended, id: 'extra' }, 'Extra')],
    [...expectedRows.slice(0, -1), message('foreign-user', 'user', 'unknown-turn')],
    [...expectedRows.slice(0, -1), historyRows[1]],
  ]) {
    rows.splice(0, rows.length, ...changed);
    await assert.rejects(read, /known-history-unverified|Main chat unavailable/u);
  }
  rows.splice(0, rows.length, ...expectedRows);
  const snapshot = await read();
  assert.deepEqual(structuredClone(snapshot.messages.slice(history.length)), [{ ...outgoing, text }, { ...first, text: firstText }, appended]);
  assert.ok(resumed.readReady);
  const link = markdown.childNodes[0];
  const original = link.getAttribute;
  for (const invalid of ['hidden', 'protocol', 'control', 'nested', 'handler', 'download', 'unmarked'] as const) {
    link.visible = invalid !== 'hidden';
    link.getAttribute = name => invalid === 'protocol' && name === 'href' ? 'javascript:void(0)' : original(name);
    if (invalid === 'control') markdown.childNodes.push(new MessageElement('button'));
    if (invalid === 'nested') link.childNodes.push(new MessageElement('button'));
    if (invalid === 'handler' || invalid === 'download') link.attributes.push(invalid === 'handler' ? 'onclick' : 'download');
    if (invalid === 'unmarked') markdown.additionalSelectors.length = 0;
    const rejected = await resumed.readReady(history, outgoing, [first, appended]);
    assert.deepEqual(structuredClone(rejected?.messages.at(-1)), appended, invalid);
    link.visible = true;
    link.getAttribute = original;
    if (invalid === 'control') markdown.childNodes.pop();
    link.childNodes = [];
    link.attributes.length = 4;
    if (invalid === 'unmarked') markdown.additionalSelectors.push('div[dir][data-hatch-markdown-streaming]');
  }
  const readyWithAppend = await resumed.readReady(history, outgoing, [first, appended]);
  assert.equal(readyWithAppend?.busy, false);
  assert.deepEqual(structuredClone(readyWithAppend?.messages.slice(history.length)),
    [{ ...outgoing, text }, { ...first, text: firstText }, { ...appended, text: appendedText }]);
  if (mode === 'expanded') {
    const [older] = rows.splice(0, 1);
    rows.push(older);
    await assert.rejects(read, /known-history-unverified/u);
    rows.splice(0, rows.length, ...expectedRows);
  }

  const sent: string[] = [];
  let unchanged: (() => Promise<boolean>) | undefined;
  await recoverGeneralTask(context, muse, async (_destination, body, change) => {
    assert.equal(change, undefined);
    assert.equal(body, appendedText);
    sent.push(body);
    return '3';
  }, (_observe, check) => { unchanged = check; });
  assert.deepEqual(sent, [appendedText]);
  assert.ok(store.isGeneralSlotReleased(principal, taskId));
  assert.equal(await unchanged?.(), true);
  await recoverGeneralTask(context, muse, async () => assert.fail('Confirmed delivery must not replay'),
    (_observe, check) => { unchanged = check; });
  assert.equal(await unchanged?.(), true);

  const next = store.admitGeneral(principal, { conversationId, updateId: 2, messageId: 2, text: 'Next prompt' });
  assert.ok(next.decision === 'accepted');
  let reachedSubmit = false;
  await assert.rejects(submitPrompt({ ...context, task: next.task }, { ...muse, async prepare() {
    const chat = await observer.prepare();
    return { ...chat, wakeIfIdle: undefined, async submit() {
      reachedSubmit = true;
      throw new PromptRejectedBeforeInsert('chat-changed');
    } };
  } }), PromptRejectedBeforeInsert);
  assert.equal(reachedSubmit, true);
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
});

for (const scenario of ['exact parent', 'recovered split reply', 'held split delivery', 'wrong target', 'extra body', 'interrupted', 'stale highlight', 'multiple highlights', 'transient wrong target',
  'missing highlight', 'swapped source', 'swapped button', 'changed document', 'mismatched title', 'unsupported assistant'] as const) {
  test(`held quoted prompt: ${scenario}`, async () => {
    const text = 'Follow up\n\nwith  exact spacing';
    const excerpt = 'Identical source text';
    const parent: MessageIdentity = { id: 'parent', role: 'assistant', turn: 'parent-turn' };
    const other: MessageIdentity = { id: 'other', role: 'assistant', turn: 'other-turn' };
    const source = message(parent.id, parent.role, parent.turn, excerpt);
    const decoy = message(other.id, other.role, other.turn, excerpt);
    for (const row of [source, decoy]) row.additionalSelectors.push('div[data-message-id]');
    const { row, jump, body, label } = nativeQuotedRow(text, excerpt);
    const rows = [source, decoy, row];
    const { inspect, highlightRows, documentEvents, effects, state } = composer(true, rows);
    const split = scenario === 'recovered split reply' || scenario === 'held split delivery';
    const outgoing: MessageIdentity = split ? { id: quotedUuid, turn: quotedUuid, role: 'user' } :
      { id: 'quoted', role: 'user', turn: 'new-turn' };
    const following: MessageIdentity[] = [];
    if (split) {
      row.dataset.messageId = outgoing.id;
      row.dataset.messageTurnId = outgoing.turn;
      const { id, turn, role } = splitReply;
      following.push({ id, turn, role });
      rows.push(splitReplyRow());
    }
    const history = [parent, other];
    if (scenario === 'stale highlight') highlightRows(source);
    if (scenario === 'extra body') {
      const extra = new MessageElement('', 'Extra body text');
      extra.nodeType = 3;
      body.childNodes.push(extra);
    }
    if (scenario === 'mismatched title') label.getAttribute = () => 'Different text';
    if (scenario === 'unsupported assistant') {
      const response = message('response', 'assistant', outgoing.turn);
      response.additionalSelectors.push('[data-message-item]');
      response.childNodes.push(new MessageElement('[data-hatch-markdown-streaming]', 'Reply'), new NativeJumpButton());
      rows.push(response);
    }
    let jumped = 0;
    jump.click = () => {
      jumped++;
      if (scenario === 'missing highlight') return;
      if (scenario === 'wrong target') highlightRows(decoy);
      else if (scenario === 'multiple highlights') highlightRows(source, decoy);
      else if (scenario === 'swapped source') {
        const replacement = message(parent.id, parent.role, parent.turn, excerpt);
        replacement.additionalSelectors.push('div[data-message-id]');
        rows[0] = replacement;
        highlightRows(replacement);
      } else {
        if (scenario === 'transient wrong target') highlightRows(decoy);
        highlightRows(source);
        if (scenario === 'swapped button' && jump.container) {
          const replacement = new NativeJumpButton();
          replacement.childNodes = [label];
          replacement.container = jump.container;
          jump.container.childNodes[0] = replacement;
        }
        if (scenario === 'changed document') state.timeOrigin++;
        if (scenario === 'interrupted') {
          const event = new Event('pointerdown');
          Object.defineProperty(event, 'isTrusted', { value: true });
          documentEvents.dispatchEvent(event);
        }
      }
    };
    const page: ChatPage = {
      async evaluate(probe, operation) {
        assert.equal(probe, inspectMainChat);
        assert.ok(operation && typeof operation === 'object' && 'kind' in operation && typeof operation.kind === 'string');
        return inspect({ ...operation, kind: operation.kind });
      },
      async evaluateHandle() { assert.fail('Held observation must never operate the composer'); },
    };
    const workspace = { page, profileId: 'profile', targetId: 'target' };
    const ready = async () => ({ status: 'ready' as const, page: workspace });
    const observer = bindMainChat({ recheckReadyPage: ready, recheckDraftPage: ready }, workspace, () => true);
    const reread = () => observer.readHeldQuotedPrompt({ history, outgoing, parent, text, following, documentEpoch: 1000 });
    await assert.rejects(observer.read(history, outgoing), /Main chat unavailable/u);
    if (split || scenario === 'exact parent') {
      const snapshot = await reread();
      assert.deepEqual(structuredClone(snapshot?.messages[history.length]), { ...outgoing, text, replyTo: parent });
      assert.equal(jumped, 1);
      if (split) {
        assert.deepEqual(structuredClone(snapshot?.messages.at(-1)), splitReply);
        const untrusted = await observer.resume(text);
        await assert.rejects(untrusted.read(history, outgoing, following), /Main chat unavailable/u);
        assert.ok(untrusted.readReady);
        assert.equal(await untrusted.readReady(history, outgoing, following), undefined);
        const trusted = await observer.resume(text, outgoing);
        const recovered = await trusted.read(history, outgoing, following);
        assert.deepEqual(structuredClone(recovered.messages.slice(history.length)), [{ ...outgoing, text }, splitReply]);
        for (const [trustedText, trustedIdentity] of [[text, other], ['Wrong text', outgoing]] as const) {
          const mismatched = await observer.resume(trustedText, trustedIdentity);
          await assert.rejects(mismatched.read(history, outgoing, following), /Main chat unavailable/u);
        }

        using store = openBridgeStore(':memory:', trustedAccess());
        const principal = owner('bot-a', { kind: 'main' });
        const conversationId = 'general';
        store.saveRoute(principal, { conversationId, profileId: 'profile-a', title: 'General' });
        const admission = store.admitGeneral(principal, { conversationId, updateId: 1, messageId: 1, text });
        assert.ok(admission.decision === 'accepted');
        const { task, task: { taskId } } = admission;
        const claim = store.claimAction(principal, { kind: 'prompt', taskId }, 'stopped-worker');
        assert.ok(claim.won);
        store.recordOutcome(principal, claim.action.actionId, claim.claimToken, 'uncertain');
        const held = store.recordTaskCheckpoint(principal, taskId, { expectedRevision: 0, checkpoint: JSON.stringify({ history }),
          problemCode: 'observation-held' });
        store.reconcileObservedPrompt(principal, { actionId: claim.action.actionId, attempt: 1, outgoingId: outgoing.id }, {
          expectedRevision: held.checkpointRevision, problemCode: null, checkpoint: JSON.stringify({ history, outgoingId: outgoing.id,
            turn: outgoing.turn, observation: { targetId: workspace.targetId, documentEpoch: 1000, following } }),
        });
        const signal = new globalThis.AbortController().signal;
        const context = { store, principal, task, signal };
        const muse = { async recover() { return bindMainChat({ recheckReadyPage: ready, recheckDraftPage: ready }, workspace, () => true); },
          async prepare() { return observer.prepare(); }, async disconnect() {} };
        const noSend = async () => assert.fail('Recovery must not dispatch another Telegram message');
        await mirrorMessage(context, splitReply, 1, async () => '2', 'conversation');
        const heldReply = { id: 'held-reply', turn: outgoing.turn, role: 'assistant', text: 'Second reply' } as const;
        if (scenario === 'held split delivery') {
          rows.push(message(heldReply.id, heldReply.role, heldReply.turn, heldReply.text));
          const { id, turn, role } = heldReply;
          store.recordTaskCheckpoint(principal, taskId, { expectedRevision: store.getTask(principal, taskId).checkpointRevision,
            problemCode: null, checkpoint: JSON.stringify({ history, outgoingId: outgoing.id, turn: outgoing.turn,
              observation: { targetId: workspace.targetId, documentEpoch: 1000, following: [...following, { id, turn, role }] } }) });
          store.saveMessage(principal, { taskId, museMessageId: heldReply.id, position: 2, version: 1,
            content: heldReply.text, role: 'muse' });
          const delivery = store.prepareDelivery(principal, { taskId, deliveryId: 'held-delivery',
            source: { kind: 'message', museMessageId: heldReply.id }, version: 1, part: 0,
            telegramTextPart: { kind: 'send', text: heldReply.text } });
          const dispatch = store.claimAction(principal, { kind: 'delivery', deliveryId: delivery.deliveryId }, 'stopped-worker');
          assert.ok(dispatch.won);
          store.recordOutcome(principal, dispatch.action.actionId, dispatch.claimToken, 'uncertain');
          store.holdGeneralObservation(principal, taskId, 'observation-held');
          assert.equal(await releaseHeldDeliverySlot(context, muse, signal), true);
          assert.equal(store.isHeldDeliverySlotReleased(principal, taskId), true);
        } else {
          for (let recovery = 0; recovery < 2; recovery++) {
            let unchanged: (() => Promise<boolean>) | undefined;
            await recoverGeneralTask(context, muse, noSend, (_observe, check) => { unchanged = check; });
            assert.equal(store.isGeneralSlotReleased(principal, taskId), true);
            assert.equal(await unchanged?.(), true);
          }
        }
        const next = store.admitGeneral(principal, { conversationId, updateId: 3, messageId: 3, text: 'Next prompt' });
        assert.ok(next.decision === 'accepted');
        await assert.rejects(submitPrompt({ ...context, task: next.task }, { ...muse, async prepare() {
          const chat = await muse.prepare();
          return { ...chat, async submit(_text, _signal, bodies) {
            assert.deepEqual(structuredClone(bodies), scenario === 'held split delivery' ? [{ ...outgoing, text }, splitReply, heldReply] : undefined);
            throw new PromptRejectedBeforeInsert('chat-changed');
          } };
        } }), PromptRejectedBeforeInsert);
        assert.equal(jumped, 1);
      }
    } else if (['extra body', 'mismatched title', 'unsupported assistant'].includes(scenario)) {
      assert.equal(await reread(), undefined);
      assert.equal(jumped, 0);
    } else {
      await assert.rejects(reread, /Native quote parent unverified/u);
      assert.equal(jumped, scenario === 'stale highlight' ? 0 : 1);
    }
    assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
  });
}

for (const scenario of ['valid', 'verified quote after clipping', 'hydrated UUID', 'staggered visibility', 'swapped hidden menu', 'swapped hidden preview',
  'missing ownership', 'swapped menu', 'own cleanup', 'foreign draft', 'unknown outgoing shape',
  'foreign', 'wrong preview', 'replaced preview', 'duplicate row menu', 'duplicate Reply', 'document changed'] as const) {
  test(`native Muse quote guards the exact row, preview and composer: ${scenario}`, async () => {
    const text = 'same source\nline';
    const clipsAfterVerification = scenario === 'verified quote after clipping';
    const liveSplit = scenario === 'valid' || clipsAfterVerification || scenario === 'hydrated UUID';
    const parent: MessageIdentity = { id: 'parent', turn: 'turn-parent', role: liveSplit ? 'user' : 'assistant' };
    const other: MessageIdentity = { id: 'other', turn: liveSplit ? parent.turn : 'turn-other', role: 'assistant' };
    const rows = [message(parent.id, parent.role, parent.turn), message(other.id, other.role, other.turn)];
    const { inspect, effects, quoteDom, buttons, send, editor, state, commitMutation, highlightRows } = composer(true, rows);
    const menu = new MessageElement('[role="menu"]');
    menu.id = 'owned-menu';
    menu.getAttribute = name => name === 'aria-labelledby' ? 'options-0' : null;
    const reply = new MessageElement('[role="menuitem"]', 'Reply');
    menu.childNodes = [reply];
    const root = new MessageElement('[data-hatch-composer-root]');
    quoteDom.set(root.selector, [root]);
    let opened = 0;
    let selected = 0;
    let dismissed = 0;
    const staggered = scenario === 'staggered visibility';
    const throughAdapter = liveSplit || staggered || scenario.startsWith('swapped hidden') ||
      ['missing ownership', 'swapped menu', 'own cleanup', 'foreign draft', 'unknown outgoing shape'].includes(scenario);
    function showQuote(body: string) {
      const preview = new MessageElement('div', body);
      const dismiss = new MessageElement('button');
      dismiss.click = () => { dismissed++; quoteDom.delete('[aria-label="Dismiss quote"]'); };
      preview.childNodes = [dismiss];
      dismiss.container = preview;
      preview.container = root;
      root.childNodes = [preview];
      quoteDom.set('[aria-label="Dismiss quote"]', [dismiss]);
      if (staggered || scenario === 'swapped hidden preview') {
        dismiss.visible = preview.visible = false;
        // Visibility transitions do not mutate the DOM.
        setTimeout(() => { dismiss.visible = true; }, 35);
        setTimeout(() => {
          if (scenario === 'swapped hidden preview') {
            const replacement = new MessageElement('button');
            replacement.container = preview;
            preview.childNodes = [replacement];
            quoteDom.set('[aria-label="Dismiss quote"]', [replacement]);
            commitMutation();
          }
          preview.visible = true;
        }, 70);
      }
      commitMutation();
    }
    reply.click = () => {
      selected++;
      const fade = () => { quoteDom.delete(menu.selector); quoteDom.delete(reply.selector); commitMutation(); };
      const show = () => showQuote(scenario === 'wrong preview' ? 'Replying to\nwrong same source line' : 'Replying to\nsame source   line');
      if (throughAdapter) {
        setTimeout(show, 10);
        setTimeout(fade, 65);
      } else {
        fade();
        show();
      }
    };
    for (const [index, row] of rows.entries()) {
      const body = new MessageElement('[data-hatch-plain-text]', text);
      const button = new class extends MessageElement {
        dispatchEvent(event: Event) {
          assert.equal(index, 0, 'Do not select the sibling with identical text');
          assert.equal(event.type, 'pointerdown');
          assert.ok('init' in event);
          assert.deepEqual(JSON.parse(JSON.stringify(event.init)), {
            bubbles: true, cancelable: true, pointerType: 'mouse', button: 0, buttons: 1, isPrimary: true,
          });
          opened++;
          quoteDom.set(menu.selector, [menu]);
          quoteDom.set(reply.selector, scenario === 'duplicate Reply' ? [reply, new MessageElement(reply.selector, 'Reply')] : [reply]);
          if (staggered || scenario === 'swapped hidden menu') {
            menu.visible = reply.visible = false;
            setTimeout(() => {
              if (scenario === 'swapped hidden menu') {
                const replacement = new MessageElement(menu.selector);
                replacement.id = menu.id;
                replacement.getAttribute = menu.getAttribute;
                replacement.childNodes = [reply];
                quoteDom.set(menu.selector, [replacement]);
                commitMutation();
              }
              menu.visible = true;
            }, 35);
            setTimeout(() => { reply.visible = true; }, 70);
          }
          commitMutation();
        }
      }('button[aria-label="More options"]');
      button.additionalSelectors = ['button[aria-label="More options"][aria-haspopup="menu"]'];
      button.id = `options-${index}`;
      button.getAttribute = name => {
        if (name === 'aria-expanded') return quoteDom.has(menu.selector) ? 'true' : 'false';
        return name === 'aria-controls' && scenario !== 'missing ownership' ? menu.id : null;
      };
      row.childNodes = [body, button];
      if (!index && scenario === 'duplicate row menu') row.childNodes.push(button);
    }
    // Model the verified chrome inside the outer composer; the quote is its own sibling branch.
    root.contains = element => Object.is(element, send.root) || MessageElement.prototype.contains.call(root, element);
    const closest = editor.closest.bind(editor);
    Object.defineProperty(editor, 'closest', { value: (selector: string) => selector === root.selector ? root : closest(selector) });
    const operation = { baseline: { busy: false, documentEpoch: 1000, messages: [parent, other] }, text: 'Follow up', replyParent: parent };
    if (throughAdapter) {
      type Handle = Awaited<ReturnType<ChatPage['evaluateHandle']>>;
      const handles = new Map<unknown, ReturnType<typeof inspectMainChat>>();
      let advanceOutgoing: (() => void) | undefined;
      const page: ChatPage = {
        async evaluate(probe: unknown, operation?: unknown, handle?: unknown) {
          if (advanceOutgoing && typeof operation === 'number') { advanceOutgoing(); return; }
          if (scenario === 'unknown outgoing shape' && typeof operation === 'number') return;
          assert.equal(probe, inspectMainChat);
          assert.ok(operation && typeof operation === 'object' && 'kind' in operation && typeof operation.kind === 'string');
          if (operation.kind === 'quote-select' && scenario === 'swapped menu') {
            const replacement = new MessageElement(menu.selector);
            replacement.id = menu.id;
            replacement.getAttribute = menu.getAttribute;
            replacement.childNodes = [reply];
            quoteDom.set(menu.selector, [replacement]);
          }
          return inspect({ ...operation, kind: operation.kind }, handles.get(handle));
        },
        async evaluateHandle(probe, operation, prior?: Handle) {
          assert.equal(probe, inspectMainChat);
          if (operation.kind === 'insert' && scenario === 'own cleanup') rows.push(message('unexpected', 'assistant', 'changed'));
          if (operation.kind === 'insert' && scenario === 'foreign draft') {
            showQuote('Replying to\nsame source line');
            editor.draft = 'Owner draft';
          }
          const result = inspect(operation, handles.get(prior));
          if (operation.kind === 'insert' && editor.value) buttons.push(send);
          const handle: Handle = { async evaluate(read) { return read(result); }, async dispose() { handles.delete(handle); } };
          handles.set(handle, result);
          return handle;
        },
      };
      const workspace = { page, profileId: 'profile', targetId: 'target' };
      const ready = async () => ({ status: 'ready' as const, page: workspace });
      const guards: string[] = [];
      const chat = await bindMainChat({ async recheckReadyPage(_page, phase) { guards.push(phase ?? 'read'); return ready(); },
        async recheckDraftPage() { guards.push('send'); return ready(); } }, workspace, () => true).prepare();
      const submit = () => chat.submit(operation.text, { aborted: false }, undefined, undefined, undefined, undefined, parent);
      const success = staggered || liveSplit || scenario === 'unknown outgoing shape';
      if (liveSplit) {
        using store = openBridgeStore(':memory:', trustedAccess());
        const principal = owner('bot-a', { kind: 'main' });
        const conversationId = 'general';
        store.saveRoute(principal, { conversationId, profileId: 'profile-a', title: 'General' });
        const original = store.admitGeneral(principal, { conversationId, updateId: 1, messageId: 1, text });
        assert.ok(original.decision === 'accepted');
        const { taskId } = original.task;
        const claim = store.claimAction(principal, { kind: 'prompt', taskId }, 'prior-worker');
        assert.ok(claim.won);
        store.confirmPrompt(principal, { actionId: claim.action.actionId, claimToken: claim.claimToken, outgoingId: parent.id }, {
          expectedRevision: 0, problemCode: null, checkpoint: JSON.stringify({ history: [], outgoingId: parent.id, turn: parent.turn }),
        });
        store.saveMessage(principal, { taskId, museMessageId: other.id, position: 1, version: 1, content: text, role: 'muse' });
        store.finishTask(principal, taskId, 'completed');
        const next = store.admitGeneral(principal, { conversationId, updateId: 2, messageId: 2, text: operation.text });
        assert.ok(next.decision === 'accepted');
        const { row, jump } = nativeQuotedRow(operation.text, 'same source line');
        const pendingRow = nativeQuotedRow('', 'same source line').row;
        const outgoing: MessageIdentity = { id: quotedUuid, role: 'user', turn: quotedUuid };
        for (const quoted of [row, pendingRow]) {
          quoted.dataset.messageId = outgoing.id;
          quoted.dataset.messageTurnId = outgoing.turn;
        }
        rows[0].additionalSelectors.push('div[data-message-id]');
        let jumped = 0;
        jump.click = () => { jumped++; setTimeout(() => highlightRows(rows[0]), 20); };
        const click = send.click.bind(send);
        send.click = () => {
          click();
          editor.draft = '';
          quoteDom.delete('[aria-label="Dismiss quote"]');
          if (scenario === 'hydrated UUID') rows.push(pendingRow);
          else rows.push(row);
        };
        let waits = 0;
        advanceOutgoing = () => {
          waits++;
          assert.equal(jumped, 0, 'Do not jump before Muse shows a following assistant');
          if (rows.at(-1) === pendingRow) rows[rows.length - 1] = row;
          else if (rows.at(-1) === row) rows.push(splitReplyRow());
          else assert.fail('Unexpected wait after Muse shows the split reply');
        };
        const context = { store, principal, task: next.task, signal: { aborted: false }, replyToMessageId: 1 };
        const accepted = await submitPrompt(context, { async prepare() { return chat; }, async disconnect() {} });
        assert.ok(accepted);
        assert.deepEqual(structuredClone(accepted.outgoing), { ...outgoing, text: operation.text, replyTo: parent });
        assert.equal(waits, scenario === 'hydrated UUID' ? 2 : 1);
        assert.equal(jumped, 1);
        assert.deepEqual(guards.slice(0, 5), ['read', 'insert', 'insert', 'insert', 'send']);
        if (clipsAfterVerification) {
          rows.shift();
          const read = await chat.read(accepted.baseline.messages, accepted.outgoing, [splitReply]);
          assert.deepEqual(structuredClone(read.messages[accepted.baseline.messages.length]), structuredClone(accepted.outgoing));
          const replyRow = rows.at(-1);
          assert.ok(replyRow);
          replyRow.dataset.messageTurnId = 'changed-after-quote';
          await assert.rejects(chat.read(accepted.baseline.messages, accepted.outgoing, [splitReply]), /known-history-unverified/u);
          replyRow.dataset.messageTurnId = splitReply.turn;
        }
        const sent: string[] = [];
        await mirrorReplies(context, { ...accepted, live: true }, async (_, reply, action) => {
          assert.equal(action, undefined);
          sent.push(reply);
          return '3';
        });
        assert.deepEqual(sent, [splitReply.text]);
        assert.equal(store.isGeneralSlotReleased(principal, next.task.taskId), true);
        assert.equal(jumped, 1);
      } else if (success) {
        await submit();
        assert.deepEqual(guards, ['read', 'insert', 'insert', 'insert', 'send']);
      } else await assert.rejects(submit, PromptRejectedBeforeInsert);
      assert.equal(opened, 1);
      assert.equal(selected, scenario === 'missing ownership' || scenario === 'swapped menu' || scenario === 'swapped hidden menu' ? 0 : 1);
      assert.equal(handles.size, 0);
      assert.deepEqual(effects, success ? { writes: 1, inputs: 1, clicks: 1 } : { writes: 0, inputs: 0, clicks: 0 });
      assert.equal(dismissed, scenario === 'own cleanup' ? 1 : 0);
      if (scenario === 'foreign draft') assert.equal(editor.value, 'Owner draft');
      if (scenario === 'unknown outgoing shape') {
        editor.draft = '';
        quoteDom.delete('[aria-label="Dismiss quote"]');
        rows.push(message('quoted', 'user', 'new-turn', 'Replying to\nsame source\nFollow up'));
        await assert.rejects(chat.read([parent, other]), /Main chat unavailable/u);
        assert.equal(dismissed, 0);
      }
      return;
    }
    if (scenario === 'foreign') {
      showQuote('Replying to\nsame source line');
      assert.equal(inspect({ kind: 'read' }), undefined);
      assert.equal(inspect({ ...operation, replyParent: undefined, kind: 'insert' }), 'quote-unverified');
    }
    const selection = inspect({ ...operation, kind: 'quote-menu' });
    if (scenario === 'foreign' || scenario === 'duplicate row menu') assert.equal(selection, 'quote-unverified');
    else {
      assert.equal(opened, 1);
      const status = inspect({ ...operation, kind: 'quote-select' }, selection);
      if (scenario === 'duplicate Reply') assert.equal(status, 'quote-unverified');
      else {
        assert.equal(status, 'quote-selected');
        assert.equal(selected, 1);
        const draft = inspect({ ...operation, kind: 'insert' }, selection);
        if (scenario === 'wrong preview') assert.equal(draft, 'quote-unverified');
        else {
          assert.equal(effects.writes, 1);
          buttons.push(send);
          if (scenario === 'replaced preview') showQuote('Replying to\nsame source line');
          if (scenario === 'document changed') state.timeOrigin++;
          assert.equal(inspect({ ...operation, kind: 'send' }, draft), scenario === 'document changed' ? 'chat-changed' : 'quote-unverified');
        }
      }
    }
    assert.equal(effects.clicks, 0);
  });
}

test('composer Stop proves active text while Stop task alone neither types nor permits input', () => {
  const { inspect, buttons, Control, state, editor, effects } = composer(true);
  const stop = new Control('Stop');
  const closest = stop.closest.bind(stop);
  Object.defineProperty(stop, 'closest', { value: (selector: string) => selector.includes('[data-message-id]') ? null :
    selector.includes('[data-hatch-composer-root]') ? { contains: (control: unknown) => control === editor } : closest(selector) });
  const baseline = { busy: false, messages: [], documentEpoch: 1000 };
  const insert = () => inspect({ kind: 'insert', text: 'No effect', baseline });
  buttons.push(stop);
  assert.equal(inspect({ kind: 'read' }).activity, 'responding');
  assert.equal(insert(), 'busy');
  state.busy = true;
  assert.equal(inspect({ kind: 'read' }).activity, 'responding');
  buttons.pop();
  assert.equal(inspect({ kind: 'read' }).activity, undefined);
  assert.equal(inspect({ kind: 'read', checkReady: true }), undefined);
  assert.equal(insert(), 'busy');
  assert.equal(effects.writes, 0);
});

test('the Muse adaptor still reads body growth after the streaming marker becomes false and older rows leave the window', async () => {
  const clipped = { id: 'old-first', turn: 'old-request', role: 'user' } as const;
  const retained = { id: 'old-reply', turn: 'old-response', role: 'assistant' } as const;
  const outgoing = { id: 'new-prompt', turn: 'new-request', role: 'user' } as const;
  const response = { id: 'new-reply', turn: 'new-response', role: 'assistant' } as const;
  const history = [clipped, retained];
  const prompt = 'Write two short lines.';
  const rows = [...history.map(({ id, turn, role }) => message(id, role, turn)),
    message(outgoing.id, outgoing.role, outgoing.turn, prompt)];
  const responseRow = message(response.id, response.role, response.turn);
  responseRow.additionalSelectors.push('[data-message-item]');
  const body = new MessageElement('div[data-hatch-assistant-message-body]');
  body.additionalSelectors.push('div');
  responseRow.childNodes.push(body);
  rows.push(responseRow);
  const { inspect, backgroundDom, effects } = composer(true, rows);
  const page: ChatPage = {
    async evaluate(probe, operation) {
      assert.equal(probe, inspectMainChat);
      assert.ok(operation && typeof operation === 'object' && 'kind' in operation && operation.kind === 'read');
      return inspect(operation);
    },
    async evaluateHandle() { assert.fail('Reading must leave the composer untouched'); },
  };
  const workspace = { page, profileId: 'profile', targetId: 'main' };
  const recheck = async () => ({ status: 'ready' as const, page: workspace });
  const adaptor = bindMainChat({ recheckReadyPage: recheck, recheckDraftPage: recheck }, workspace, () => true);
  const chat = await adaptor.resume(prompt, outgoing);
  const initial = await chat.read(history, outgoing);
  assert.deepEqual(structuredClone(initial.messages.at(-1)), response);

  let renderedText = 'First line.';
  const markdown = new MessageElement('[data-hatch-markdown-streaming]');
  markdown.additionalSelectors.push('div[dir][data-hatch-markdown-streaming]', '[data-hatch-markdown-streaming="true"]');
  Object.defineProperty(markdown, 'innerText', { get: () => renderedText });
  markdown.closest = selector => selector === '[data-message-role="assistant"]' ? responseRow : null;
  body.childNodes.push(markdown);
  backgroundDom.set('[data-hatch-markdown-streaming="true"]', [markdown]);
  const readResponse = async () => structuredClone((await chat.read(history, outgoing, [response])).messages.at(-1));
  assert.deepEqual(await readResponse(), { ...response, text: 'First line.' });

  markdown.additionalSelectors = ['div[dir][data-hatch-markdown-streaming]', '[data-hatch-markdown-streaming="false"]'];
  backgroundDom.delete('[data-hatch-markdown-streaming="true"]');
  assert.deepEqual(await readResponse(), { ...response, text: 'First line.' });

  renderedText = 'First line.\nSecond line.';
  assert.deepEqual(await readResponse(), { ...response, text: 'First line.\nSecond line.' });
  rows.shift();
  renderedText = 'First line.\nSecond line.\nThird line.';
  assert.deepEqual(await readResponse(), { ...response, text: 'First line.\nSecond line.\nThird line.' });
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
});

test('observed timeline and committed split-turn progress permit only a verified background insert and Send', async () => {
  const taskSelector = '[aria-label="Stop task"], [data-pel-click="status_activity_stop_click"]';
  const foregroundSelector = '[aria-label="Stop"], [data-hatch-composer-action="stop"], [data-pel-click="chat_stop_response"], [data-hatch-markdown-streaming="true"]';
  const panelSelector = 'div[data-slot="collapsible-content"][data-state="open"]';
  const timelineSelector = '[data-pel-impression="timeline_impression"]';
  for (const issue of ['verified', 'passive marker', 'passive hidden panel', 'passive without layout', 'passive wrong wrapper',
    'no background baseline', 'foreground action', 'streaming', 'duplicate Stop task', 'closed panel',
    'Stop task in composer', 'hidden Stop task', 'uncommitted body', 'missing dictation', 'disabled attachment', 'early Send',
    'foreign quote', 'foreground before Send', 'document changed', 'turn relabeled', 'draft changed', 'ambiguous Send',
    'disabled Send', 'missing Send', 'foreign Send', 'replacement Stop task', 'progress edited']) {
    const prompt = message('prompt-a', 'user', 'request-a', 'Task A');
    const progress = splitReplyRow();
    const commit = progress.childNodes[0];
    commit.additionalSelectors.push('[data-hatch-markdown-streaming="false"]');
    const rows = [prompt, progress];
    const { inspect, buttons, send, editor, backgroundDom, state, effects, quoteDom } = composer(true, rows);
    const composerRoot = editor.closest('[data-hatch-composer-root="true"]');
    const taskStop = new MessageElement('button[aria-label="Stop task"][data-pel-click="status_activity_stop_click"]');
    const panel = new MessageElement(panelSelector);
    const timeline = new MessageElement(timelineSelector);
    panel.container = timeline;
    timeline.closest = selector => timeline.matches(selector) ? timeline : null;
    taskStop.closest = selector => selector === panelSelector ? panel : null;
    if (issue.startsWith('passive')) {
      const wrapper = new MessageElement(issue === 'passive wrong wrapper' ? 'span' : 'div');
      const span = new MessageElement('span');
      wrapper.computedStyle.opacity = '0';
      for (const [parent, child] of [[panel, wrapper], [wrapper, span], [span, taskStop]]) {
        parent.childNodes.push(child);
        child.container = parent;
      }
      if (issue === 'passive hidden panel') panel.visible = false;
      if (issue === 'passive without layout') taskStop.getClientRects = () => [];
      assert.equal(taskStop.checkVisibility({ opacityProperty: true }), false);
    }
    const [, attachment, dictation] = buttons;
    backgroundDom.set(taskSelector, [taskStop]);
    backgroundDom.set('[data-hatch-composer-root]', composerRoot ? [composerRoot] : []);
    backgroundDom.set('[data-pel-click="chat_tap_attachment"]', [attachment]);
    backgroundDom.set('[data-pel-click="chat_tap_dictation"]', [dictation]);
    backgroundDom.set(foregroundSelector, [new MessageElement('button[aria-label="Stop"][data-pel-click="chat_stop_response"][data-hatch-composer-action="stop"]')]);
    assert.equal(inspect({ kind: 'read' }).busy, true);
    backgroundDom.delete(foregroundSelector);
    if (issue.startsWith('passive') && issue !== 'passive marker') {
      assert.equal(inspect({ kind: 'preflight' }), 'busy', issue);
      assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
      continue;
    }
    assert.equal(inspect({ kind: 'preflight' }), 'ready');
    assert.equal(inspect({ kind: 'preflight', requireIdle: true }), 'busy');
    const read = () => inspect({ kind: 'read', checkReady: true, captureDocument: true });
    const baseline = read();
    assert.equal(baseline.activity, 'background');
    assert.deepEqual(JSON.parse(JSON.stringify(baseline.backgroundProgress)), splitReply);
    assert.deepEqual(JSON.stringify(read()), JSON.stringify(baseline));
    assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });

    const revealSend = () => {
      buttons.splice(1, 2, send); // The empty controls disappear when Send appears.
      backgroundDom.set('[aria-label="Send"]', [send]);
    };
    if (issue === 'verified' || issue === 'passive marker') {
      let inserted: ReturnType<typeof inspect>;
      const guards: string[] = [];
      const page: ChatPage = {
        async evaluate(probe: unknown, operation?: unknown, handle?: unknown) {
          assert.equal(probe, inspectMainChat);
          assert.ok(operation && typeof operation === 'object' && 'kind' in operation && typeof operation.kind === 'string');
          return inspect({ ...operation, kind: operation.kind }, handle ? inserted : undefined);
        },
        async evaluateHandle(probe, operation) {
          assert.equal(probe, inspectMainChat);
          inserted = inspect(operation);
          assert.equal(editor.value, 'Task B');
          revealSend();
          return { async evaluate(read) { return read(inserted); }, async dispose() {} };
        },
      };
      const workspace = { page, profileId: 'profile', targetId: 'main' };
      const adapter = bindMainChat({
        async recheckReadyPage(_page, phase) { guards.push(phase ?? ''); return { status: 'ready', page: workspace }; },
        async recheckDraftPage() { guards.push('send'); return { status: 'ready', page: workspace }; },
      }, workspace, () => true);
      const chat = await adapter.prepare();
      await chat.submit('Task B', new AbortController().signal);
      assert.deepEqual(guards, ['read', 'insert', 'send']);
      assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: 1 });
      editor.draft = '';
      buttons.pop();
      backgroundDom.delete('[aria-label="Send"]');
      backgroundDom.delete(taskSelector);
      const request = { id: 'prompt-b', role: 'user', turn: 'request-b' } as const;
      const freshRow = { id: 'fresh', role: 'assistant', turn: 'fresh-turn' } as const;
      const lateRow = { id: 'late-a', role: 'assistant', turn: freshRow.turn } as const;
      rows.push(message(request.id, request.role, request.turn, 'Task B'));
      for (const [identity, body] of [[freshRow, 'Fresh assistant text'], [lateRow, 'A final']] as const) {
        const row = message(identity.id, identity.role, identity.turn);
        row.dataset.messageGroupId = freshRow.turn;
        row.dataset.rootMessageExecutionId = identity.id === lateRow.id ? 'unrelated-final-execution' : 'execution-b';
        row.additionalSelectors.push('[data-message-item]');
        row.childNodes.push(new MessageElement('[data-hatch-markdown-streaming]', body));
        rows.push(row);
      }
      const { messages: history } = chat.baseline;
      const first = await chat.read(history, request);
      assert.deepEqual(JSON.parse(JSON.stringify(first.messages.slice(-2))), [freshRow, lateRow]);
      const following = [freshRow, lateRow];
      const exclusions = { ids: [splitReply.id], turns: [splitReply.turn], allowReusedAssistantTurns: true as const };
      const repeated = await chat.read(history, request, following, exclusions);
      assert.deepEqual(JSON.parse(JSON.stringify(repeated.messages.slice(-2))),
        [{ ...freshRow, text: 'Fresh assistant text' }, { ...lateRow, text: 'A final' }]);
      Object.defineProperty(rows.at(-1)?.childNodes[0] ?? assert.fail('missing assistant body'), 'innerText', { value: 'A final edited' });
      const edited = await chat.read(history, request, following, exclusions);
      assert.deepEqual(JSON.parse(JSON.stringify(edited.messages.at(-1))), { ...lateRow, text: 'A final edited' });
      continue;
    }
    if (issue === 'foreground action') backgroundDom.set(foregroundSelector, [new MessageElement('[data-hatch-composer-action="stop"]')]);
    if (issue === 'streaming') backgroundDom.set(foregroundSelector, [new MessageElement('[data-hatch-markdown-streaming="true"]')]);
    if (issue === 'duplicate Stop task') backgroundDom.set(taskSelector, [taskStop, new MessageElement(taskStop.selector)]);
    if (issue === 'closed panel') taskStop.closest = () => null;
    if (issue === 'Stop task in composer') taskStop.closest = selector => selector === panelSelector ? panel : timeline;
    if (issue === 'hidden Stop task') taskStop.visible = false;
    if (issue === 'uncommitted body') commit.additionalSelectors.length = 0;
    if (issue === 'missing dictation') backgroundDom.delete('[data-pel-click="chat_tap_dictation"]');
    if (issue === 'disabled attachment') Object.defineProperty(attachment, 'closest', { value: () => attachment });
    if (issue === 'early Send') buttons.push(send);
    if (issue === 'foreign quote') quoteDom.set('[aria-label="Dismiss quote"]', [new MessageElement('button')]);
    const operation = { text: 'Task B', baseline: issue === 'no background baseline' ? { ...baseline, backgroundProgress: undefined } : baseline };
    const draft = inspect({ ...operation, kind: 'insert' });
    if (['no background baseline', 'foreground action', 'streaming', 'duplicate Stop task', 'closed panel', 'Stop task in composer',
      'hidden Stop task', 'uncommitted body', 'missing dictation', 'disabled attachment', 'early Send', 'foreign quote'].includes(issue)) {
      assert.equal(typeof draft, 'string', issue);
      assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 }, issue);
      continue;
    }
    assert.equal(editor.value, 'Task B');
    revealSend();
    if (issue === 'foreground before Send') backgroundDom.set(foregroundSelector, [commit]);
    if (issue === 'document changed') state.timeOrigin++;
    if (issue === 'turn relabeled') progress.dataset.messageTurnId = 'relabel';
    if (issue === 'draft changed') editor.draft = 'foreign draft';
    if (issue === 'ambiguous Send') backgroundDom.set('[aria-label="Send"]', [send, new MessageElement('button')]);
    if (issue === 'disabled Send') send.enabled = false;
    if (issue === 'missing Send') {
      buttons.pop();
      backgroundDom.delete('[aria-label="Send"]');
    }
    if (issue === 'foreign Send') send.root = null;
    if (issue === 'progress edited') Object.defineProperty(commit, 'innerText', { value: 'Updated progress' });
    if (issue === 'replacement Stop task') {
      const replacement = new MessageElement(taskStop.selector);
      replacement.closest = taskStop.closest;
      backgroundDom.set(taskSelector, [replacement]);
    }
    assert.notEqual(inspect({ ...operation, kind: 'send' }, draft), 'ready', issue);
    assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: 0 }, issue);
  }
});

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

test('the marked Muse composer protects an existing draft even after its Send button becomes actionable', () => {
  const { execute, editor, send, buttons, effects } = composer(true);
  assert.equal(execute('preflight'), 'ready'); // The marked empty composer has no Send button.

  editor.draft = 'Existing owner draft';
  buttons.push(send);
  send.visible = false;
  assert.equal(execute('preflight'), 'editor-unsafe');

  send.visible = true;
  assert.equal(execute('preflight'), 'editor-unsafe');
  assert.equal(execute('insert'), 'editor-unsafe');
  assert.equal(editor.value, 'Existing owner draft');
  assert.deepEqual(effects, { writes: 0, inputs: 0, clicks: 0 });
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
        assert.deepEqual(operation, calls.includes('ui') ? { kind: 'preflight', requireIdle: true } : { kind: 'preflight' });
        calls.push('ui');
        return mode === 'ui-failed' ? 'send-missing' : inspect({ kind: 'preflight', ...(calls.filter(call => call === 'ui').length > 1 && { requireIdle: true }) });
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

for (const mode of ['exact rollover', 'clipped assistant', 'wake clips assistant', 'wake expands prefix', 'insert sees expanded prefix',
  'post-send clip', 'post-send expansion', 'post-send gap', 'interior relabel', 'unrelated leading assistant', 'new user at insert',
  'changed row', 'changed after guard', 'changed protected reply', 'changed target', 'changed document', 'lost insert receipt', 'lost click receipt',
  'persisted cancellation', 'persisted cancellation with clipped assistant', 'persisted cancellation with redundant baseline',
  'persisted cancellation with expanded prefix', 'persisted cancellation with changed row', 'persisted cancellation with changed target',
  'persisted cancellation with changed document', 'persisted rebind then cancellation'] as const) {
  test(`ordinary General submission after a released turn handles late rollover (${mode})`, async t => {
    const access = trustedAccess();
    const principal = owner('bot-a', { kind: 'main' });
    const persisted = mode.startsWith('persisted');
    const rebindThenCancel = mode === 'persisted rebind then cancellation';
    using directory = persisted ? mkdtempDisposableSync(join(tmpdir(), 'bridge-rollover-')) : undefined;
    const database = directory ? join(directory.path, 'bridge.sqlite') : ':memory:';
    using initialStore = openBridgeStore(database, access);
    let store = initialStore;
    const { conversationId } = store.saveRoute(principal, { conversationId: 'general', profileId: 'profile-a', title: 'General' });
    const expands = mode.includes('expand') || mode === 'post-send expansion';
    const clippedLengths: Partial<Record<typeof mode, number>> = {
      'clipped assistant': 31, 'wake clips assistant': 44, 'persisted cancellation with clipped assistant': 35,
    };
    const windowLength = rebindThenCancel ? 57 : expands ? 59 : clippedLengths[mode] ?? 40;
    const trim = 57 - windowLength;
    const rows = Array.from({ length: 55 }, (_, index) => message(`history-${index}`, index === trim + 1 ? 'user' : 'assistant',
      index === trim && mode !== 'unrelated leading assistant' ? `old-${trim - 1}` : `old-${index}`));
    const { inspect, state, editor, effects } = composer(false, rows);
    const stop = new globalThis.AbortController();
    const firstStop = persisted ? new globalThis.AbortController() : stop;
    t.after(() => { firstStop.abort(); stop.abort(); });
    const sent: string[] = [], notices: string[] = [], diagnostics: string[] = [], dispatched: string[] = [];
    const insertionClaims: { id: string; historyLength: number }[] = [];
    const clipsAssistant = mode !== 'exact rollover' && mode !== 'persisted cancellation';
    const duringWake = mode.startsWith('wake');
    const afterSend = mode.startsWith('post-send');
    function changeHistory() {
      assert.equal(rows.length, afterSend ? 59 : 57);
      if (expands) {
        rows.unshift(message('scroll-user', 'user', 'scroll-turn', 'Old prompt'), message('scroll-answer', 'assistant', 'scroll-turn', 'Old reply'));
        return;
      }
      rows.splice(0, trim);
      if (clipsAssistant) rows[0].dataset.messageTurnId = rows[0].dataset.messageId;
      if (mode === 'interior relabel') rows[2].dataset.messageTurnId = rows[2].dataset.messageId;
      if (mode === 'changed row' || mode === 'post-send gap') rows[5] = message('unknown', 'user', 'unrelated');
      if (mode === 'new user at insert') rows.push(message('unexpected-user', 'user', 'other-turn'));
    }
    let rolloverSeen = false;
    let woke = false;
    let draft: ReturnType<typeof inspectMainChat>;
    const page: ChatPage = {
      mouse: {
        async move() { woke = true; if (duringWake) changeHistory(); },
        async wheel() { assert.fail('Mouse movement is enough to wake this fixture'); },
      },
      async evaluate(probe: unknown, operation?: unknown, handle?: unknown) {
        if (probe === inspectMuseConnection) {
          return rows.length === 57 && !woke ? { status: 'idle', wheel: { x: 20, y: 40, deltaY: 112 } } : { status: 'connected' };
        }
        assert.equal(probe, inspectMainChat);
        assert.ok(operation && typeof operation === 'object' && 'kind' in operation && typeof operation.kind === 'string');
        const result = inspect({ ...operation, kind: operation.kind }, handle ? draft : undefined);
        if (operation.kind === 'send' && result === 'ready') {
          const index = dispatched.push(editor.value);
          rows.push(message(`owner-${index}`, 'user', `turn-${index}`, editor.value),
            message(`reply-${index}`, 'assistant', `turn-${index}`, `Answer ${index}`));
          editor.draft = '';
          if (index === 2 && afterSend) changeHistory();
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
          if (!persisted && !duringWake && !afterSend && !rolloverSeen) {
            assert.equal(woke, true);
            changeHistory(); // After wake's refreshed snapshot, before the DOM insertion guard.
            rolloverSeen = true;
          }
        }
        if (rebindThenCancel && operation.text === 'Rejected after rebind') {
          rows.push(message('unexpected-user', 'user', 'new-turn'));
          draft = inspect(operation);
          rows.pop();
        } else draft = inspect(operation);
        if (draft && typeof draft === 'object' && 'messages' in draft) {
          assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: 1 });
          if (mode === 'changed after guard') rows[0].dataset.messageTurnId = 'changed-visible-label';
          if (mode === 'changed protected reply') rows[rows.length - 1].dataset.messageTurnId = 'changed-reply-label';
          if (mode === 'changed target') workspace = { ...workspace, targetId: 'replacement' };
          if (mode === 'changed document') state.timeOrigin++;
          if (mode === 'lost insert receipt') throw new Error('Synthetic lost insert response');
        }
        return { async evaluate(read) { return read(draft); }, async dispose() {} };
      },
    };
    let workspace = { page, profileId: 'profile-a', targetId: 'original' };
    const ready = async () => ({ status: 'ready' as const, page: workspace });
    const bind = () => bindMainChat({ recheckReadyPage: ready, recheckDraftPage: ready }, workspace, () => true,
      code => diagnostics.push(code));
    const createService = (signal: AbortSignal) => createMessaging({ store, access, signal, report() {}, async notify(text) { notices.push(text); },
      async send(_, text) { sent.push(text); return String(sent.length); },
      muse: {
        async prepare() { return bind().prepare(); },
        async recover() { return bind(); },
        async disconnect() {},
      },
    });
    const firstService = createService(firstStop.signal);
    const input = (id: number, text: string) => ({ principal, updateId: id, messageId: id, text });
    await firstService.receive(input(1, 'First owner input'));
    await firstService.drain();
    const [first] = store.listTasks(principal, conversationId);
    assert.ok(store.isGeneralSlotReleased(principal, first.taskId));
    assert.deepEqual(sent, ['Answer 1']);
    let cancelledId: string | undefined;
    if (rebindThenCancel) {
      firstStop.abort();
      await firstService.drain();
      workspace = { ...workspace, targetId: 'replacement' };
      state.timeOrigin++;
      initialStore.close();
    } else if (persisted) {
      const cancelled = store.admitGeneral(principal, { conversationId, updateId: 2, messageId: 2, text: 'Stale cancelled input' });
      assert.equal(cancelled.decision, 'accepted');
      cancelledId = cancelled.task.taskId;
      const history = rows.map(({ dataset }) => ({ id: dataset.messageId, turn: dataset.messageTurnId, role: dataset.messageRole }));
      // Exercise both a redundant baseline and a cancelled baseline from a different viewport.
      if (mode === 'persisted cancellation with expanded prefix') history.shift();
      else if (mode !== 'persisted cancellation with redundant baseline') history[0].turn = 'retired-label';
      store.recordTaskCheckpoint(principal, cancelledId, { expectedRevision: 0, checkpoint: JSON.stringify({ history }), problemCode: null });
      const claim = store.claimAction(principal, { kind: 'prompt', taskId: cancelledId }, 'old-worker');
      assert.ok(claim.won);
      store.cancelUnsentPrompt(principal, claim.action.actionId, claim.claimToken, 'muse-rejected-before-insert');
      assert.equal(store.latestGeneralTurn(principal, conversationId)?.taskId, first.taskId);
      firstStop.abort();
      await firstService.drain();
      changeHistory();
      if (mode === 'persisted cancellation with changed row') rows[0].dataset.messageTurnId = 'changed-visible-label';
      if (mode === 'persisted cancellation with changed target') workspace = { ...workspace, targetId: 'replacement' };
      if (mode === 'persisted cancellation with changed document') state.timeOrigin++;
      initialStore.close();
    }
    using reopened = persisted ? openBridgeStore(database, access) : undefined;
    store = reopened ?? initialStore;
    const service = persisted ? createService(stop.signal) : firstService;
    if (persisted) {
      const pollingReady = await service.prepareToPoll(principal);
      assert.equal(pollingReady, mode !== 'persisted cancellation with changed row');
      await service.receive(input(2, rebindThenCancel ? 'Rejected after rebind' : 'Stale cancelled input'));
      if (rebindThenCancel) {
        await service.drain();
        const rejected = store.listTasks(principal, conversationId).find(row => row.instruction === 'Rejected after rebind');
        assert.ok(rejected);
        cancelledId = rejected.taskId;
        assert.equal(rejected.status, 'cancelled');
      }
      assert.deepEqual(dispatched, ['First owner input']);
      assert.deepEqual(sent, ['Answer 1']);
    }
    const next = input(3, 'Next owner input');
    await service.receive(next);
    await service.drain();
    await service.receive(next);
    const task = store.listTasks(principal, conversationId).find(row => row.instruction === next.text);
    const matches = ['exact rollover', 'clipped assistant', 'wake clips assistant', 'wake expands prefix', 'insert sees expanded prefix',
      'post-send clip', 'post-send expansion',
      'persisted cancellation', 'persisted cancellation with clipped assistant', 'persisted cancellation with redundant baseline',
      'persisted cancellation with expanded prefix', 'persisted rebind then cancellation'].includes(mode);
    const uncertain = mode === 'lost insert receipt' || mode === 'lost click receipt' || mode === 'post-send gap';
    const blockedOnPrepare = persisted && !matches;
    if (mode === 'persisted cancellation with changed row') assert.equal(task, undefined);
    else assert.ok(task);
    const actions = task ? store.listTaskActions(principal, task.taskId).filter(row => row.kind === 'prompt') : [];
    assert.deepEqual(actions.map(({ status, attempt }) => [status, attempt]), blockedOnPrepare ? [] :
      [[matches ? 'confirmed' : uncertain ? 'uncertain' : 'failed', 1]]);
    assert.deepEqual(dispatched, matches || mode === 'lost click receipt' || mode === 'post-send gap' ?
      ['First owner input', next.text] : ['First owner input']);
    assert.deepEqual(sent, matches ? ['Answer 1', 'Answer 2'] : ['Answer 1']);
    const effectCount = dispatched.length;
    assert.deepEqual(effects, { writes: effectCount, inputs: effectCount, clicks: effectCount });
    assert.deepEqual(insertionClaims.map(row => row.historyLength), blockedOnPrepare ? [] :
      persisted || duringWake ? [windowLength] : !afterSend && (matches || mode === 'lost click receipt') ? [57, windowLength] : [57]);
    assert.ok(insertionClaims.every(({ id }) => id === actions[0]?.actionId));
    assert.deepEqual(diagnostics, ['changed row', 'interior relabel', 'unrelated leading assistant', 'new user at insert',
      'persisted rebind then cancellation'].includes(mode) ? ['chat-changed'] :
      mode === 'lost insert receipt' ? ['draft-unverified'] : persisted || duringWake || afterSend ? [] :
      mode === 'lost click receipt' ? ['idle-rollover-before-insert', 'page-evaluation'] : ['idle-rollover-before-insert']);
    if (matches) {
      assert.ok(task);
      assert.ok(store.isGeneralSlotReleased(principal, task.taskId));
      assert.equal(notices.length, rebindThenCancel ? 1 : 0);
    } else assert.ok(notices.length >= 1);
    if (cancelledId) {
      assert.equal(store.getTask(principal, cancelledId).status, 'cancelled');
      assert.equal(store.listTaskActions(principal, cancelledId)[0].evidence, 'muse-rejected-before-insert');
    }
    stop.abort();
    await service.drain();
  });
}

for (const mode of ['same target', 'target changed', 'document changed', 'reply changed', 'history missing', 'unsafe surface'] as const) {
  test(`legacy idle handoff after a CDP reconnect: ${mode}`, { timeout: 5_000 }, async t => {
    const config = parseTelegramConfig(JSON.stringify({ token: '123:synthetic_secret', botId: '123',
      ownerTelegramUserId: '456', museAccountId: 'sample' }), 'profile-a');
    const { binding, access } = config;
    const principal = { ...owner('123', { kind: 'main' }), chatId: '456', senderUserId: '456' };
    using store = openBridgeStore(':memory:', access);
    const stop = new globalThis.AbortController();
    const rows: MessageElement[] = [];
    const { inspect, editor, effects, state } = composer(false, rows);
    const prompts: string[] = [], replies: string[] = [], notices: string[] = [];
    const replyEdited = Promise.withResolvers<void>();
    function makePage(): ChatPage {
      let draft: ReturnType<typeof inspectMainChat>;
      return {
        async evaluate(probe: unknown, operation?: unknown) {
          assert.equal(probe, inspectMainChat);
          assert.ok(operation && typeof operation === 'object' && 'kind' in operation && typeof operation.kind === 'string');
          const result = inspect({ ...operation, kind: operation.kind }, draft);
          if (operation.kind === 'send' && result === 'ready') {
            const turn = prompts.push(editor.value);
            rows.push(message(`owner-${turn}`, 'user', `turn-${turn}`, editor.value),
              message(`reply-${turn}`, 'assistant', `turn-${turn}`, `Answer ${turn}`));
            editor.draft = '';
          }
          return result;
        },
        async evaluateHandle(probe, operation) {
          assert.equal(probe, inspectMainChat);
          draft = inspect(operation);
          return { async evaluate(read) { return read(draft); }, async dispose() {} };
        },
      };
    }
    function connect(targetId: string) {
      return { page: { profileId: binding.profileId, targetId, page: makePage() }, sdk: {
        async authenticate() { return 'authenticated' as const; },
        async hasExactProfile(id: string) { return id === binding.profileId; },
        async openProfilePage(): Promise<never> { return assert.fail('Unexpected new tab'); },
      } };
    }
    let connection = connect('original');
    let isUnsafe = false;
    const muse = bindManagedChat(binding, {
      async start() {}, async disconnect() {},
      async observe() {
        return { status: 'owned-connected', processId: 'owned', sdk: connection.sdk,
          surface: isUnsafe ? { status: 'unsafe' } : { status: 'present', page: connection.page },
          occupancy: { windows: 1, pages: 1, startupPickerWindows: 0, peakWindows: 1, peakPages: 1, peakStartupPickerWindows: 0 } };
      },
      isCurrent: (_, id, expected) => id === binding.profileId && !isUnsafe && expected.sdk === connection.sdk &&
        expected.surface.status === 'present' && expected.surface.page === connection.page,
      async checkBoundTarget(location, id, expected) { return async () => this.isCurrent?.(location, id, expected) === true; },
      async relaunchIfStillDead() { assert.fail('Unexpected relaunch'); },
    }, async () => ({ login: 'logged-in', editorReady: !editor.value }), async () => assert.fail('Unexpected login alert'));
    const service = createMessaging({ store, access, muse: { ...muse, recover: undefined }, signal: stop.signal,
      report() {}, async notify(text) { notices.push(text); },
      async send(_, text, change) {
        if (!change) return String(replies.push(text));
        assert.deepEqual(change, { kind: 'edit', messageId: '1' });
        replies[0] = text;
        replyEdited.resolve();
        return change.messageId;
      } });
    t.after(() => stop.abort());
    const receive = (id: number, text: string) => service.receive({ principal, updateId: id, messageId: id, text });
    await receive(1, 'First prompt');
    await service.drain();
    assert.deepEqual(replies, ['Answer 1']);
    const route = store.findTelegramRoute(principal);
    assert.ok(route);
    const [first] = store.listTasks(principal, route.conversationId);
    assert.ok(store.isGeneralSlotReleased(principal, first.taskId));

    connection = connect(mode === 'target changed' ? 'replacement' : 'original');
    isUnsafe = mode === 'unsafe surface';
    if (mode === 'document changed') state.timeOrigin++;
    if (mode === 'reply changed') rows[1] = message('reply-1', 'assistant', 'turn-1', 'Changed answer');
    if (mode === 'history missing') rows.shift();
    await receive(2, 'Fresh prompt');
    await service.drain();
    await receive(2, 'Fresh prompt');

    const canSubmit = mode === 'same target';
    assert.deepEqual(prompts, canSubmit ? ['First prompt', 'Fresh prompt'] : ['First prompt']);
    assert.deepEqual(notices, canSubmit ? [] : ['⚠️ Muse not ready. Silakan coba lagi nanti.']);
    if (mode === 'reply changed') {
      // No cold recovery: the original live observer must rebind, edit the reply, and release again.
      await Promise.race([replyEdited.promise, new Promise<void>((_, reject) => {
        setTimeout(() => reject(new Error('Rebound observer did not mirror the edit')), 1_200).unref();
      })]);
      for (let attempt = 0; attempt < 40 && !store.isGeneralSlotReleased(principal, first.taskId); attempt++) await delay(20);
      assert.ok(store.isGeneralSlotReleased(principal, first.taskId));
      await receive(3, 'Another fresh prompt');
      await service.drain();
      assert.deepEqual(prompts, ['First prompt', 'Another fresh prompt']);
    }
    assert.deepEqual(replies, mode === 'reply changed' ? ['Changed answer', 'Answer 2'] :
      canSubmit ? ['Answer 1', 'Answer 2'] : ['Answer 1']);
    assert.deepEqual(effects, { writes: prompts.length, inputs: prompts.length, clicks: prompts.length });
    stop.abort();
    await service.drain();
  });
}

for (const mode of ['verified', 'foreign draft', 'document changed', 'interior relabel', 'unknown user', 'lost evaluation'] as const) {
  test(`conversation Send rechecks the owned draft after Stop (${mode})`, async () => {
    const rows = Array.from({ length: 40 }, (_, index) => message(`old-${index}`, 'assistant', index >= 1 && index <= 3 ? 'leading-turn' : `turn-${index}`));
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
          rows[0].dataset.messageTurnId = rows[0].dataset.messageId;
          rows[1].dataset.messageTurnId = rows[0].dataset.messageId;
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
        change === 'history before insert' || change === 'target before insertion' ? PromptRejectedBeforeInsert :
        { message: `Send blocked: ${reason}` };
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

for (const mode of ['confirmed', 'fresh', 'draft', 'expired', 'late-login', 'startup-paused', 'startup-reconnect', 'startup-preparation'] as const) {
  test(`app and managed workspace handle manual login: ${mode}`, { timeout: 8000 }, async (context) => {
    const stop = new AbortController();
    const done = Promise.withResolvers<void>();
    const unsent = Promise.withResolvers<void>();
    const probed = Promise.withResolvers<void>();
    const preflightChecked = Promise.withResolvers<void>();
    const deadline = new globalThis.AbortController();
    const expires = mode === 'expired';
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
    const incoming = (id: number, senderId = 456) => ({ update_id: id, message: { message_id: id,
      date: Math.ceil(Date.now() / 1_000) + 2, text: `${privateSentinel}-${id}`,
      from: { id: senderId, is_bot: false, first_name: 'Owner' }, chat: { id: senderId, type: 'private' as const, first_name: 'Owner' } } });
    const input = readGeneralText('123', incoming(1));
    assert.ok(input);
    const { principal } = input;
    const rows = restoredRows();
    const { inspect, editor, effects } = composer(false, rows);
    const notices: string[] = [];
    const reports: string[] = [];
    const submitted: string[] = [];
    const isStartupPaused = mode === 'startup-paused' || mode === 'startup-reconnect' || mode === 'startup-preparation';
    const occupancy = { windows: 1, pages: 1, startupPickerWindows: 0, peakWindows: 1, peakPages: 1, peakStartupPickerWindows: 0 };
    let isPreparationPending = mode === 'startup-preparation';
    let completedPreparation = 0;
    let loggedIn = !isStartupPaused;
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
          if (freshUpdateId > 1 || isStartupPaused) appendReply();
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
    const notReady = '⚠️ Muse not ready. Silakan coba lagi nanti.';
    assert.equal(await runApp(stop.signal, {
      preflight: mode !== 'startup-reconnect', readConfig: () => config, openStore: () => store, report(line) {
        reports.push(line);
        if (line === 'BridgeMuse preflight: UI ready.' || line === 'BridgeMuse preflight: blocked (muse-login-required).' ||
            line.startsWith('BridgeMuse: workspace (')) {
          preflightChecked.resolve();
        }
      },
      workspace: (binding, alertOwner, _reportStage, reportSendProblem) => bindManagedChat(binding, {
        async start() { starts++; },
        ...(mode === 'startup-reconnect' ? { async reconnectIfOccupied() { return true; } } : {}),
        async disconnect() {},
        async observe() {
          if (isPreparationPending) return { status: 'owned-connected', processId: 'same-process', sdk, occupancy,
            surface: { status: 'preparation-pending', async resumePreparation(verifyMuse) {
              if (!await verifyMuse(profilePage)) return;
              completedPreparation++;
              isPreparationPending = false;
              return occupancy;
            } } };
          const status = loggedIn && !editor.value ? 'present' : 'draft-unsafe';
          return { status: 'owned-connected', processId: 'same-process', sdk, surface: { status, page: profilePage }, occupancy };
        },
        isCurrent: (_, profileId, expected) => profileId === profilePage.profileId && expected.processId === 'same-process' &&
          expected.sdk === sdk && expected.surface.status === (loggedIn && !editor.value ? 'present' : 'draft-unsafe') &&
          expected.surface.page === profilePage,
        async relaunchIfStillDead() { assert.fail('Unexpected new process'); },
      }, async () => {
        if (loggedIn) return { login: 'logged-in', editorReady: !editor.value };
        if (notices.includes(loginNotice) && ++loginProbes === 1 && mode !== 'late-login') {
          setImmediate(() => {
            if (expires) {
              deadline.abort(new DOMException('Synthetic deadline', 'TimeoutError'));
              loggedIn = true;
              if (mode === 'expired') appendReply();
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
        async getUpdates({ timeout } = {}) {
          if (timeout === 0) return [];
          if (++polls === 1) {
            await preflightChecked.promise;
            if (isStartupPaused) loggedIn = true;
            if (freshUpdateId > 1) loggedIn = false;
            return [incoming(1), incoming(1)];
          }
          if (freshUpdateId > 1 && polls === 2) {
            await unsent.promise;
            if (mode === 'fresh') loggedIn = true;
            return mode === 'late-login' ? [incoming(2, 999), incoming(3), incoming(3)] : [incoming(2), incoming(2)];
          }
          if (mode === 'late-login' && polls === 3) {
            await probed.promise;
            loggedIn = true;
            return [incoming(3), incoming(4), incoming(4)];
          }
          await done.promise;
          const route = store.findTelegramRoute(principal);
          assert.ok(route);
          const tasks = store.listTasks(principal, route.conversationId);
          const task = tasks.at(-1);
          assert.equal(tasks.length, mode === 'late-login' ? 3 : freshUpdateId > 1 ? 2 : 1);
          assert.ok(task);
          assert.equal(task.instruction, `${privateSentinel}-${freshUpdateId}`);
          const actions = mode === 'draft' ? [['prompt', 'failed', 1, 'muse-logout-before-send']] : [['prompt', 'confirmed', 1, 'out']];
          if (mode === 'draft') assert.equal(task.status, 'cancelled');
          if (mode === 'confirmed' || freshUpdateId > 1 || isStartupPaused) {
            actions.push(['delivery', 'confirmed', 1, String(notices.length)]);
          }
          if (mode === 'expired') assert.equal(task.problemCode, 'observation-held');
          assert.deepEqual(store.listTaskActions(principal, task.taskId).map(({ kind, status, attempt, evidence }) =>
            [kind, status, attempt, evidence]), actions);
          stop.abort();
          return [];
        },
        async sendMessage(chatId, text) {
          assert.equal(chatId, ownerId);
          notices.push(text);
          if (text === notReady) {
            if (polls === 3) probed.resolve();
            else unsent.resolve();
            if (mode === 'draft' || isStartupPaused) done.resolve();
          }
          if (text === heldNotice) done.resolve();
          return { message_id: notices.length, chat: { id: 456, type: 'private' } };
        },
      }),
    }), 0);
    assert.equal(starts, mode === 'startup-reconnect' ? 0 : 1);
    assert.equal(completedPreparation, mode === 'startup-preparation' ? 1 : 0);
    assert.equal(loginProbes, mode === 'fresh' || mode === 'draft' || isStartupPaused ? 0 : 1);
    assert.deepEqual(submitted, mode === 'draft' ? [] : [`${privateSentinel}-${freshUpdateId}`]);
    assert.equal(editor.value, mode === 'draft' ? input.text : '');
    assert.deepEqual(effects, { writes: 1, inputs: 1, clicks: mode === 'draft' ? 0 : 1 });
    const expectedNotices = isStartupPaused && mode !== 'startup-reconnect' ? [] : [loginNotice];
    if (freshUpdateId > 1 || mode === 'draft') expectedNotices.push(notReady);
    if (mode === 'late-login') expectedNotices.push(notReady);
    if (freshUpdateId > 1 || mode === 'confirmed' || isStartupPaused) expectedNotices.push(reply);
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
  'pre-insert target proof lost', 'insert response lost', 'send disabled', 'draft mismatch', 'send missing', 'send missing interrupted before notice',
  'control lost before send evaluation', 'send evaluation response lost without click', 'click response lost',
  'bounded history', 'bounded history with internal gap'] as const) {
  test(`managed app observes split-turn text in the original General (${mode})`, { timeout: 5000 }, async () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'bridge-split-turn-'));
    const database = join(directory.path, 'bridge.sqlite');
    const config = parseTelegramConfig(JSON.stringify({ token: '123:synthetic', botId: '123', ownerTelegramUserId: '456',
      museAccountId: 'sample' }), 'profile-01');
    const instruction = 'Apa yang perlu disiapkan sebelum menanam cabai?';
    const update = { update_id: 1, message: { message_id: 10, date: Math.ceil(Date.now() / 1_000) + 30, text: instruction,
      from: { id: 456, is_bot: false, first_name: 'Owner' }, chat: { id: 456, type: 'private', first_name: 'Owner' } } } as const;
    const input = readGeneralText('123', update);
    assert.ok(input);
    const { principal } = input;
    const bounded = mode === 'bounded history' || mode === 'bounded history with internal gap';
    const checkpointHistory = Array.from({ length: 40 }, (_, index) => ({
      id: `saved-${index}`, turn: index >= 1 && index <= 3 ? 'saved-turn-2' : `saved-turn-${index}`, role: index < 4 || index % 2 ? 'assistant' : 'user',
    }));
    const previousOutgoing = { id: 'prior-out', turn: 'prior-turn', role: 'user' };
    const history = bounded ? [...checkpointHistory.slice(2), previousOutgoing,
      { id: 'new-to-checkpoint', turn: 'prior-turn', role: 'assistant' }].map(({ id, turn, role }, index) =>
      message(id, role, index < 2 ? 'saved-2' : turn)) : restoredRows();
    if (mode === 'bounded history with internal gap') history[8] = message('replacement', 'assistant', 'replacement-turn');
    const rows = [...history];
    const { inspect, editor, effects, send } = composer(false, rows);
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
    const unsent = '⚠️ Muse not ready. Silakan coba lagi nanti.';
    const mirrored = mode === 'delayed' || mode === 'already present' || mode === 'held on restart' ||
      mode === 'lost receipt' || mode === 'bounded history';
    const priorRows = [message('late-retired-turn', 'assistant', 'saved-turn-0'),
      message('late-retired-alias-turn', 'assistant', 'saved-turn-2'),
      message('late-visible-alias-turn', 'assistant', 'saved-2'),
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
    let sendEvaluations = 0;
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
        if (operation.kind === 'send') {
          sendEvaluations++;
          if (mode === 'send evaluation response lost without click') throw new Error('Synthetic lost response');
        }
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
        if (operation.kind === 'send' && mode === 'click response lost') throw new Error('Synthetic click response lost');
        return result;
      },
      async evaluateHandle(probe, operation) {
        assert.equal(probe, inspectMainChat);
        receipt = inspect(operation);
        if (mode === 'insert response lost') throw new Error('Synthetic insert response lost after the setter');
        if (mode === 'send disabled') send.enabled = false;
        if (mode === 'draft mismatch') editor.draft = 'Owner replacement draft';
        if (mode === 'send missing' || mode === 'send missing interrupted before notice') send.visible = false;
        if (mode === 'control lost before send evaluation') targetId = 'replacement-target';
        return { async evaluate(readReceipt) { return readReceipt(receipt); }, async dispose() {} };
      },
    };
    const profileId = config.binding.profileId;
    const stablePage = { profileId, targetId, page };
    const sdk = {
      async authenticate() { return 'authenticated' as const; },
      async hasExactProfile(id: string) { return id === profileId; },
      async openProfilePage(): Promise<never> { return assert.fail('Unexpected new tab'); },
    };
    const messages: string[] = [];
    const reports: string[] = [];
    const interruptedNotice = mode === 'send missing interrupted before notice';
    async function run(restart: boolean) {
      const stop = new AbortController();
      let polls = 0;
      return runApp(stop.signal, { preflight: restart && !interruptedNotice && mode !== 'already present' && mode !== 'held on restart',
        readConfig: () => config, openStore: () => openBridgeStore(database, config.access), report(code) {
          reports.push(code);
          if (interruptedNotice && !restart && code === 'messaging: prompt not sent (send-missing)') {
            stop.abort();
            done.resolve();
          }
        },
        workspace: (binding, alertOwner) => bindManagedChat(binding, {
          async start() {}, async disconnect() {},
          async observe() {
            return { status: 'owned-connected', processId: 'owned', sdk,
              surface: { status: 'present', page: mode === 'pre-insert target proof lost' ? stablePage : { profileId, targetId, page } },
              occupancy: { windows: 1, pages: 1, startupPickerWindows: 0, peakWindows: 1, peakPages: 1, peakStartupPickerWindows: 0 } };
          },
          isCurrent: (_, id, expected) => id === profileId && expected.sdk === sdk &&
            expected.surface.status === 'present' && expected.surface.page.targetId === targetId,
          ...(mode === 'pre-insert target proof lost' ? {
            async checkBoundTarget(_location: unknown, _id: unknown, _expected: unknown, writing: boolean) {
              return async () => !writing;
            },
          } : {}),
          async relaunchIfStillDead() { assert.fail('Unexpected process'); },
        }, async () => ({ login: 'logged-in', editorReady: !editor.value }), alertOwner),
        transport: () => ({
          async getMe() { return { id: 123, is_bot: true }; },
          async getUpdates({ timeout } = {}) {
            if (timeout === 0) return [];
            if (++polls === 1 && !(restart && interruptedNotice)) return [update, update, { ...update, update_id: 2,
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
    if (interruptedNotice) {
      assert.deepEqual(messages, []);
      done = Promise.withResolvers<void>();
      assert.equal(await run(true), 0);
    }
    assert.equal(foreignBodyReads, 0);
    assert.equal(oldBodyReads, 0);
    if (mode === 'pre-insert target proof lost' || mode === 'insert response lost' || mode === 'send disabled' ||
        mode === 'draft mismatch' || mode === 'send missing' || interruptedNotice || mode === 'control lost before send evaluation' ||
        mode === 'send evaluation response lost without click' || mode === 'click response lost') {
      const isPreInsert = mode === 'pre-insert target proof lost';
      const missingSend = mode === 'send missing' || interruptedNotice;
      const preClickProof = mode === 'send disabled' || mode === 'draft mismatch' || missingSend || mode === 'control lost before send evaluation';
      const isProvenUnsent = isPreInsert || preClickProof;
      assert.deepEqual(messages, [isProvenUnsent ? unsent : held]);
      assert.deepEqual(effects, { writes: Number(!isPreInsert), inputs: Number(!isPreInsert), clicks: Number(mode === 'click response lost') });
      if (preClickProof) assert.equal(editor.value, mode === 'draft mismatch' ? 'Owner replacement draft' : instruction);
      if (mode === 'control lost before send evaluation') assert.equal(sendEvaluations, 0);
      if (missingSend || mode === 'draft mismatch' || mode === 'send evaluation response lost without click') assert.equal(sendEvaluations, 1);
      using store = openBridgeStore(database, config.access);
      const route = store.findTelegramRoute(principal);
      assert.ok(route);
      const [task] = store.listTasks(principal, route.conversationId);
      assert.equal(task.status, isProvenUnsent ? 'cancelled' : 'queued');
      const [action] = store.listTaskActions(principal, task.taskId);
      assert.equal(action.status, isProvenUnsent ? 'failed' : 'uncertain');
      if (preClickProof) {
        const evidence = { 'send disabled': 'muse-send-disabled', 'draft mismatch': 'muse-draft-mismatch',
          'send missing': 'muse-send-missing', 'send missing interrupted before notice': 'muse-send-missing',
          'control lost before send evaluation': 'muse-control-lost-before-send' };
        assert.equal(action.evidence, evidence[mode]);
        assert.equal(store.latestGeneralTurn(principal, route.conversationId), undefined);
        assert.equal(store.readGeneralRejectionNotice(principal, { conversationId: route.conversationId, updateId: 1 }).state, 'confirmed');
      }
      return;
    }
    if (mode === 'bounded history with internal gap') {
      assert.deepEqual(messages, [unsent]);
      assert.deepEqual(reports, ['messaging: startup recovery checked', 'BridgeMuse: Telegram admission ready (startup queue empty).',
        'messaging: prompt not sent (known-history-unverified)']);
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
