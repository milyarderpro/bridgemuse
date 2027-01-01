import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserSession } from '../browser/browser-session.ts';
import type { WorkspaceStage } from '../browser/local-browser-platform.ts';
import type { BlockReason, ProfilePage } from '../browser/session-control.ts';
import type { AgentProfile } from '../config/account-access.ts';
import { OBSERVED_HISTORY_WINDOW, readConversationAppend, retainedHistory, type MessageBody, type MessageIdentity } from '../database/general-checkpoint.ts';
import type { MuseEvaluationPage } from './muse-session.ts';

export type { MessageIdentity } from '../database/general-checkpoint.ts';

export type ChatMessage = MessageBody;

export interface MessageExclusions {
  ids: string[];
  turns: string[];
}

export interface ChatBaseline {
  messages: MessageIdentity[];
  busy: boolean;
  documentEpoch?: number;
}

export interface ChatSnapshot extends ChatBaseline {
  messages: (MessageIdentity | ChatMessage)[];
  pendingOutgoing?: true;
}

export class BusyChat extends Error {}

const IDLE_WAKE_BUDGET_MS = 25_000;
const IDLE_WAKE_POLL_MS = 250;
const CONVERSATION_BUSY_WAIT_MS = 5_000;
const CONVERSATION_BUSY_POLL_MS = 250;

type ReadOperation = { kind: 'read'; history?: MessageIdentity[]; outgoing?: MessageIdentity;
  following?: MessageIdentity[]; exclusions?: MessageExclusions; captureDocument?: boolean;
  anchor?: { documentEpoch: number; text: string }; checkReady?: true;
  heldTranscript?: { documentEpoch: number; bodies: readonly ChatMessage[]; conversationRows?: MessageIdentity[] } };
type WriteOperation = { kind: 'insert' | 'send'; baseline: ChatBaseline; text: string; heldBodies?: readonly ChatMessage[];
  conversation?: 'check' | 'observe' | 'release'; rolloverWindow?: number };
type UiProbe = { kind: 'preflight'; allowBusyObservation?: true };
const UI_STATUSES = ['ready', 'not-main', 'page-obstructed', 'editor-unsafe', 'login-conflict', 'busy',
  'composer-unverified', 'composer-changed', 'draft-mismatch', 'chat-changed', 'chats-unverified',
  'send-missing', 'send-ambiguous', 'send-disabled', 'send-unbound', 'input-unavailable', 'conversation-busy', 'conversation-released',
  'idle-rollover-before-insert'] as const;
export type UiStatus = typeof UI_STATUSES[number];
export type SendProblem = Exclude<UiStatus, 'ready'> | BlockReason | 'workspace-changed' | 'workspace-unverified' |
  'draft-unverified' | 'send-unverified' | 'page-evaluation';
type ReportSendProblem = (reason: SendProblem) => void;

interface InsertedDraft {
  root: Element;
  editor: HTMLTextAreaElement;
  used: boolean;
}
type ChatInspection = ChatSnapshot | UiStatus | InsertedDraft | undefined;
interface DraftHandle {
  evaluate(inspect: (result: ChatInspection) => UiStatus | ChatSnapshot | undefined |
    Promise<UiStatus | ChatSnapshot | undefined>): Promise<UiStatus | ChatSnapshot | undefined>;
  dispose(): Promise<void>;
}

export class WorkspaceBlocked extends Error {
  readonly reason: BlockReason;

  constructor(reason: BlockReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

/** A verified logout stopped this submission before Send was dispatched. */
export class PromptNotDispatched extends WorkspaceBlocked {
  constructor() { super('muse-login-required', 'Muse logged out before Send'); }
}

export class HeldTranscriptChanged extends Error {}
export class PromptRejectedBeforeInsert extends Error {
  readonly reason?: Exclude<UiStatus, 'ready'>;

  constructor(reason?: Exclude<UiStatus, 'ready'>) {
    super(reason ? `Insert blocked: ${reason}` : 'Insert blocked');
    this.reason = reason;
  }
}
export class ConversationAppendedBeforeSend extends Error {}

/** Runs inside the managed page. Never navigate, alter a foreign draft or guess a control. */
export function inspectMainChat(operation: ReadOperation | WriteOperation | UiProbe, draft?: ChatInspection,
  scope: Window = window): ChatInspection {
  const { document, location } = scope;
  const blocked = (status: UiStatus) => operation.kind === 'read' ? undefined : status;
  if (scope.top !== scope || location.origin !== 'https://muse.ai' || location.pathname !== '/' ||
      !['', '?aymh_complete=1'].includes(location.search) || location.hash) return blocked('not-main');
  const documentEpoch = scope.performance?.timeOrigin;
  const expectedEpoch = operation.kind === 'read' ? operation.heldTranscript?.documentEpoch ?? operation.anchor?.documentEpoch :
    operation.kind === 'preflight' ? undefined : operation.baseline.documentEpoch;
  if (expectedEpoch !== undefined && expectedEpoch !== documentEpoch) return blocked('chat-changed');
  if (document.querySelector('[aria-label="Remove attachment"], [role="dialog"], input[type="password"]')) {
    return blocked('page-obstructed');
  }
  const visible = (element: Element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    element.getClientRects().length > 0;
  const editors = Array.from(document.querySelectorAll('textarea')).filter(visible);
  const [editor] = editors;
  if (editors.length !== 1 || !editor.matches('textarea[data-hatch-composer-prehydration-input]:enabled') ||
      editor.readOnly || editor.closest('[inert], [aria-disabled="true"], [aria-readonly="true"]')) return blocked('editor-unsafe');
  if (operation.kind === 'send' ? editor.value !== operation.text : editor.value !== '') {
    return blocked(operation.kind === 'send' ? 'draft-mismatch' : 'editor-unsafe');
  }
  // Never inspect labels inside a restored message, or a control wrapping the transcript.
  const messageSelector = '[data-message-id], [data-message-role="user"], [data-message-role="assistant"]';
  const presentationItem = 'div[data-message-item][data-message-has-presentation]';
  const presentationUnsafe = '[role], [contenteditable], [onclick], [formaction], [data-message-id], ' +
    '[data-hatch-plain-text], [data-hatch-markdown-streaming]';
  const allControls = Array.from(document.querySelectorAll<HTMLElement>(
    'button, [role="button"], a, [role="link"], input[type="submit"], input[type="button"], input[type="image"], [aria-label="Send" i]',
  )).filter(control => !control.closest(messageSelector) && !control.querySelector(messageSelector));
  const controls = allControls.filter(visible);
  const labels = (control: HTMLElement) => [control.innerText?.trim(), control.title, control.getAttribute('aria-label'),
    control.matches('input[type="submit"], input[type="button"]') ? control.getAttribute('value') : null];
  if (controls.some(control => labels(control).some(label => label && /^(log in|sign in|sign up)$/iu.test(label.trim())))) {
    return blocked('login-conflict');
  }
  // Flight props can survive in-place logout. Require the same live Chats control before reading any transcript.
  const chats = controls.filter(control => control.matches('button, [role="button"]') &&
    labels(control).includes('Chats\nOpen chat and side chats'));
  if (chats.length !== 1 || chats[0].closest('[inert], [aria-disabled="true"], :disabled, [data-message-id]')) {
    return blocked('chats-unverified');
  }
  const busy = !!document.querySelector('[aria-label="Stop"], [aria-label="Stop task"]');
  const observesBusy = operation.kind === 'preflight' && operation.allowBusyObservation && busy;
  const checksOwnedConversation = operation.kind === 'send' && operation.conversation !== undefined;
  const cannotClick = checksOwnedConversation && operation.conversation !== 'check';
  const checksComposer = operation.kind !== 'read' || operation.checkReady;
  const sends = !checksComposer || observesBusy ? controls.filter(control => control.getAttribute('aria-label') === 'Send') :
    allControls.filter(control => labels(control).some(label => label && /^send$/iu.test(label.trim())));
  const [send] = sends;
  let root: Element | null = null;
  if (checksComposer) {
    if (!checksOwnedConversation && sends.length > 1) return blocked('send-ambiguous');
    if (busy && !observesBusy && !checksOwnedConversation) return blocked('busy');
    const composerSelector = 'div[data-hatch-composer-chrome][data-hatch-composer-variant]';
    const markedRoots = Array.from(document.querySelectorAll(composerSelector)).filter(visible);
    const markedRoot = editor.closest(composerSelector);
    const form = editor.form;
    if (markedRoot || markedRoots.length || editor.closest('[data-hatch-composer-chrome], [data-hatch-composer-variant]')) {
      if (!markedRoot || markedRoots.length !== 1 || markedRoots[0] !== markedRoot) return blocked('composer-unverified');
      root = markedRoot;
    } else {
      root = form;
    }
    if (!root || !root.contains(editor) || root.querySelectorAll('textarea').length !== 1 ||
        root.closest('[inert], [aria-disabled="true"], [data-message-id]')) return blocked('composer-unverified');
    if (operation.kind === 'send' && (!draft || typeof draft !== 'object' || !('root' in draft) ||
        draft.used || draft.root !== root || draft.editor !== editor)) return blocked('composer-changed');
    if (busy && checksOwnedConversation) return 'conversation-busy';
    if (sends.length > 1) return blocked('send-ambiguous');
    const composer = root;
    if (controls.some(control => control !== send && composer.contains(control) &&
        control.matches('button[type="submit"], input[type="submit"], input[type="image"]'))) return blocked('send-unbound');

    // Only the marked composer is known to omit Send when empty.
    if (!observesBusy && !cannotClick && !send && (!markedRoot || operation.kind === 'send')) return blocked('send-missing');
    if (!observesBusy && !cannotClick && send) {
      if (!visible(send)) return blocked('send-missing');
      if (!(send instanceof HTMLButtonElement) || !send.matches(':enabled') ||
          send.closest('[inert], [aria-disabled="true"], [data-message-id]')) return blocked('send-disabled');
      if (send.getAttribute('aria-label') !== 'Send' || !root.contains(send) ||
          (markedRoot && send.closest(composerSelector) !== root) || send.form !== form ||
          (form && (!form.contains(editor) || !form.contains(send)))) return blocked('send-unbound');
    }
    if (!Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set) return blocked('input-unavailable');
  } else if (sends.length > 1) return blocked('send-ambiguous');

  // Prove the complete ordered identity prefix before touching any message body.
  const messages: ChatSnapshot['messages'] = [];
  const rows: HTMLElement[] = [];
  const ids = new Set<string>();
  for (const row of document.querySelectorAll<HTMLElement>(messageSelector)) {
    if (row.closest('aside, nav, [role="menu"], [role="navigation"], [role="complementary"], [role="status"]')) continue;
    const { messageId: id, messageRole: role, messageTurnId: turn } = row.dataset;
    if (role === 'status') continue;
    if ((role !== 'user' && role !== 'assistant') || !id?.trim() || id !== id.trim() ||
        !turn?.trim() || turn !== turn.trim() || /[\x00-\x1f\x7f]/u.test(id + turn) || ids.has(id) ||
        row.parentElement?.closest('[data-message-id]') || !visible(row)) return blocked('chat-changed');
    ids.add(id);
    messages.push({ id, turn, role });
    rows.push(row);
  }
  // No native conversation ID is proven here. Require one direct row lane, not a shared page wrapper.
  // In a read with an outgoing anchor this also checks its parent, before reading any body.
  const lane = rows[0]?.parentElement;
  if (rows.length && (!lane || lane.matches('html, body, main, [role="main"]') ||
      lane.contains(editor) || lane.contains(chats[0]) || rows.some(row => row.parentElement !== lane))) {
    return blocked('chat-changed');
  }
  if (operation.kind === 'preflight') return 'ready';
  const snapshot = { messages, busy, ...(operation.kind === 'read' && operation.captureDocument &&
    Number.isFinite(documentEpoch) && documentEpoch > 0 ? { documentEpoch } : {}) };
  const history = operation.kind === 'read' ? operation.history : operation.baseline.messages;
  if (!history) return snapshot;
  const matchesPrefix = (expected: MessageIdentity[]) => expected.every((row, index) => {
    const current = messages[index];
    return current?.id === row.id && current.turn === row.turn && current.role === row.role;
  });
  const changedPrefix = !matchesPrefix(history);
  if (operation.kind === 'insert' && operation.rolloverWindow === messages.length && history.length > messages.length &&
      matchesPrefix(history.slice(-messages.length))) return 'idle-rollover-before-insert';
  if (operation.kind !== 'read' && (operation.conversation === 'observe' ||
      (operation.conversation === 'check' && (changedPrefix || messages.length !== history.length)))) {
    // No click. Let the controller apply the same rollover proof used by recovery, without reading new bodies.
    return snapshot;
  }
  if (changedPrefix) return blocked('chat-changed');

  if (operation.kind === 'read') {
    if (operation.heldTranscript) {
      if (messages.length !== history.length || !matchesHeldBodies(operation.heldTranscript.bodies)) return;
      for (const expected of operation.heldTranscript.conversationRows ?? []) {
        const index = messages.findIndex(row => row.id === expected.id && row.role === 'assistant' && row.turn === expected.turn);
        if (index < 0) return;
        const row = rows[index];
        const text = readMessageText(row, true);
        if (text?.trim()) messages[index] = { ...messages[index], text };
        else if (!isConversationWidget(row) && !isConversationMedia(row)) return;
      }
      return snapshot;
    }
    const request = messages[history.length];
    if (!request) return operation.outgoing ? undefined : snapshot;
    const priorTurns = new Set(operation.exclusions?.turns);
    for (const row of history) priorTurns.add(row.turn);
    const priorIds = new Set(operation.exclusions?.ids);
    if (request.role !== 'user' || priorTurns.has(request.turn) || priorIds.has(request.id) || (operation.outgoing &&
        (request.id !== operation.outgoing.id || request.turn !== operation.outgoing.turn))) return;
    const tail = messages.slice(history.length + 1);
    if (tail.some(message => message.role !== 'assistant')) return;
    if (operation.following?.some((previous, index) => {
      const current = tail[index];
      return current?.id !== previous.id || current.turn !== previous.turn || current.role !== previous.role;
    })) return;
    const requestRow = rows[history.length];
    const prompt = readMessageText(requestRow);
    // An empty, structurally readable row can precede hydration. Malformed content still fails closed.
    if (prompt === '' && operation.anchor && !operation.checkReady && requestRow.matches('[data-message-item]')) {
      return { ...snapshot, pendingOutgoing: true };
    }
    if (prompt === undefined || (operation.anchor && operation.anchor.text !== prompt)) return;
    messages[history.length] = { ...request, text: prompt };
    // A known old ID also disqualifies every assistant sibling under its current label.
    for (const row of tail) if (priorIds.has(row.id)) priorTurns.add(row.turn);
    for (let index = history.length + 1; index < messages.length; index++) {
      const identity = messages[index];
      if (priorTurns.has(identity.turn) || priorIds.has(identity.id)) continue;
      const unlinked = identity.turn !== request.turn;
      // A different turn has no task provenance. Read its body only after a confirmed prompt and a second identity check.
      if (unlinked && (!operation.anchor || !operation.outgoing || !operation.following?.[index - history.length - 1])) continue;
      const row = rows[index];
      const text = readMessageText(row, unlinked || row.matches('[data-message-item]'));
      // Preserve the observed identity even if a new unlinked row fails the text boundary.
      if (unlinked && (text === undefined || text.includes('\0'))) continue;
      if (text === undefined) return;
      messages[index] = { ...identity, text };
    }
    return snapshot;
  }
  if (messages.length !== history.length || busy !== operation.baseline.busy) return blocked('chat-changed');
  if (operation.heldBodies && !matchesHeldBodies(operation.heldBodies)) return blocked('chat-changed');
  if (operation.kind === 'insert') {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (!setter || !root) return blocked('input-unavailable');
    setter.call(editor, operation.text);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return { root, editor, used: false };
  }
  if (!draft || typeof draft !== 'object' || !('used' in draft)) return blocked('composer-changed');
  if (operation.conversation === 'release') {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (!setter) return blocked('input-unavailable');
    draft.used = true;
    setter.call(editor, '');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return 'conversation-released';
  }
  if (!send) return blocked('composer-changed');
  draft.used = true;
  send.click();
  return 'ready';

  function matchesHeldBodies(bodies: readonly ChatMessage[]) {
    let userTurn: string | undefined;
    let index = -1;
    for (const expected of bodies) {
      index = messages.findIndex(({ id }, position) => position > index && id === expected.id);
      const actual = messages[index];
      const row = rows[index];
      if (expected.role === 'user') userTurn = expected.turn;
      const unlinked = expected.role === 'assistant' && expected.turn !== userTurn;
      if (!actual || actual.role !== expected.role || actual.turn !== expected.turn ||
          readMessageText(row, expected.role === 'assistant' && (expected.conversationOnly || unlinked || row.matches('[data-message-item]'))) !== expected.text) {
        return false;
      }
    }
    return true;
  }

  function isConversationWidget(row: HTMLElement) {
    const boundary = '[data-message-item], [data-hatch-plain-text], [data-hatch-markdown-streaming]';
    if (row.matches(boundary) || row.querySelector(boundary)) return false;
    let hasControl = false;
    function onlyControls(parent: Element): boolean {
      return Array.from(parent.childNodes).every(child => {
        if (child.nodeType === 8 || (child.nodeType === 3 && !child.textContent?.trim())) return true;
        if (!(child instanceof HTMLElement)) return false;
        if (child.matches('button, [role="button"]')) {
          hasControl = true;
          return true;
        }
        return child.matches('div, span, section') && onlyControls(child);
      });
    }
    return onlyControls(row) && hasControl;
  }

  function elementChildren(parent: Element): Element[] | undefined {
    const children: Element[] = [];
    for (const child of parent.childNodes) {
      if (child instanceof Element) children.push(child);
      else if (child.nodeType !== 8 && (child.nodeType !== 3 || child.textContent?.trim())) return;
    }
    return children;
  }

  function soleChild(parent: Element): Element | undefined {
    const children = elementChildren(parent);
    if (children?.length === 1) return children[0];
  }

  function isPresentationAction(excluded: Element) {
    if (!excluded.matches('div[data-copy-exclude]') || excluded.matches(presentationUnsafe) || excluded.querySelector(presentationUnsafe)) return false;
    let child = excluded;
    for (let depth = 0; depth < 3; depth++) {
      const wrapper = soleChild(child);
      if (!wrapper?.matches('div')) return false;
      child = wrapper;
    }
    const button = soleChild(child);
    const label = button && soleChild(button);
    return !!button?.matches('button[type][aria-disabled]') && !!label?.matches('span') &&
      Array.from(label.childNodes).every(node => node.nodeType === 3 || node.nodeType === 8);
  }

  function isConversationMedia(row: HTMLElement) {
    if (!row.matches(presentationItem) || row.querySelector(presentationUnsafe)) return false;
    let children = elementChildren(row);
    while (children?.length === 1 && children[0].matches('div') && !children[0].matches('[data-copy-exclude]')) {
      children = elementChildren(children[0]);
    }
    if (children?.length !== 2) return false;
    const [media, toolbar] = children;
    if (!media.matches('div') || !toolbar.matches('div[data-copy-exclude]')) return false;
    let hasMedia = false;
    function mediaBranch(wrapper: Element): boolean {
      return elementChildren(wrapper)?.every(child => {
        if (child.matches('div')) return mediaBranch(child);
        if (hasMedia || !child.matches('span')) return false;
        const button = soleChild(child);
        const parts = button && elementChildren(button);
        if (!parts || parts.length > 2 || (parts.length === 2 &&
            (!parts[1].matches('div') || parts[1].childNodes.length))) return false;
        const image = parts[0];
        hasMedia = !!button?.matches('button[data-hatch-thread-media]') && !!image?.matches('img') &&
          elementChildren(image)?.length === 0;
        return hasMedia;
      }) === true;
    }
    let buttons = 0;
    function iconsOnly(parent: Element): boolean {
      return elementChildren(parent)?.every(child => child.matches('span, svg, g, path, circle, line, polyline, polygon, rect, ellipse') &&
        iconsOnly(child)) === true;
    }
    function toolbarBranch(wrapper: Element): boolean {
      return elementChildren(wrapper)?.every(child => {
        if (child.matches('div')) return toolbarBranch(child);
        if (!child.matches('button') || child.matches('button[data-hatch-thread-media]') || !iconsOnly(child)) return false;
        buttons++;
        return true;
      }) === true;
    }
    return mediaBranch(media) && hasMedia && toolbarBranch(toolbar) && buttons === 3 &&
      !row.textContent?.trim() && !row.innerText.trim();
  }

  function readMessageText(row: HTMLElement, requireMarkedItem = false): string | undefined {
    const boundary = '[data-hatch-plain-text], [data-hatch-markdown-streaming]';
    const candidates = row.querySelectorAll<HTMLElement>(boundary);
    if (candidates.length > 1 || (row.matches(boundary) && candidates.length)) return;
    if (requireMarkedItem && (!row.matches('[data-message-item]') || (!row.matches(boundary) && !candidates.length))) return;
    const isUnmarkedUserItem = row.dataset.messageRole === 'user' && row.matches('[data-message-item]') &&
      !candidates.length && !row.matches(boundary);
    const paragraphs = isUnmarkedUserItem ? row.querySelectorAll<HTMLElement>('p') : [];
    const [paragraph] = paragraphs;
    if (paragraphs.length > 1 || (paragraph && paragraph.childElementCount !== 0)) return;
    const content = candidates[0] ?? paragraph ?? row;
    const unsafeRoot = 'button, a, input, textarea, select, form, [role], [contenteditable], [tabindex], [onclick], ' +
      'nav, aside, menu, details, summary, img, svg, canvas, audio, video, iframe, object, embed, script, style, template, ' +
      '[hidden], [aria-hidden="true"], [data-activity-id], [data-hatch-activity], [data-hatch-surrogate]';
    const unsafe = `${unsafeRoot}, [data-message-id]`;
    if (!visible(content) || content.querySelector(unsafe) || row.matches(unsafeRoot)) return;
    if (content !== row) {
      // Read only the marked body. Recognized presentation controls can sit beside it, never inside it.
      let hasOptions = false;
      let hasPresentationAction = false;
      const presentationBody = row.dataset.messageRole === 'assistant' && row.matches(presentationItem) &&
        content.matches('div[dir][data-hatch-markdown-streaming]') && row.querySelector('div[data-hatch-assistant-message-body]');
      function isolated(parent: Element): boolean {
        for (const child of parent.childNodes) {
          if (child === content || child.nodeType === 8) continue;
          if (child.nodeType === 3 && !child.textContent?.trim()) continue;
          if (!(child instanceof HTMLElement)) return false;
          // Muse prefixes the user's plain paragraph with a clipped screen-reader label.
          // Never discard a visible sibling, extra instruction, or label in an assistant row.
          if (paragraph && child === paragraph.previousElementSibling && parent.childElementCount === 2 &&
              child.matches('span.sr-only[data-copy-exclude]') && child.attributes.length === 2 &&
              child.childNodes.length === 1 &&
              child.firstChild?.nodeType === 3 && child.textContent?.trim() === 'You:') {
            const style = scope.getComputedStyle(child);
            if (style.position === 'absolute' && style.clipPath === 'inset(50%)' && style.overflow === 'hidden' &&
                style.width === '1px' && style.height === '1px') continue;
          }
          if (!hasPresentationAction && presentationBody && presentationBody.contains(content) && parent.contains(content) &&
              isPresentationAction(child)) {
            hasPresentationAction = true;
          } else if (child.matches('button[aria-label="More options"]')) {
            if (hasOptions || child.textContent?.trim() || child.contains(content) ||
                child.querySelector('button, a, input, [role="button"], [role="menu"]')) return false;
            hasOptions = true;
          } else if (!child.matches('div, span, section') || child.matches(unsafe) || !isolated(child)) return false;
        }
        return true;
      }
      if (content.matches(unsafe) || !isolated(row)) return;
    }
    const text = content.innerText;
    return !paragraph || text === content.textContent ? text : undefined;
  }
}

export function inspectMuseConnection(epoch: number): { status: 'connected' } |
  { status: 'idle'; wheel?: { x: number; y: number; deltaY: number } } |
  { status: 'workspace-changed' | 'unfocused' } | undefined {
  if (window.top !== window || location.origin !== 'https://muse.ai' || location.pathname !== '/' ||
      !['', '?aymh_complete=1'].includes(location.search) || location.hash || performance.timeOrigin !== epoch) {
    return { status: 'workspace-changed' };
  }
  if (document.visibilityState !== 'visible' || !document.hasFocus()) return { status: 'unfocused' };
  const labels = Array.from(document.querySelectorAll<HTMLElement>('[data-pel-impression="status_limit_reached_impression"] span[title]'))
    .filter(label => {
      if (label.closest('[data-message-id]') || !label.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
          !/^(idle|connected)$/iu.test(label.title) || label.title.toLowerCase() !== label.textContent?.trim().toLowerCase()) return false;
      const rect = label.getBoundingClientRect();
      return rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight;
    });
  if (labels.length !== 1) return;
  if (labels[0].title.toLowerCase() === 'connected') return { status: 'connected' };
  const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-message-id][data-message-role="user"], [data-message-id][data-message-role="assistant"]'));
  const lane = rows.at(-1)?.parentElement;
  if (!lane || rows.some(row => row.parentElement !== lane)) return { status: 'idle' };
  for (let element: HTMLElement | null = lane; element; element = element.parentElement) {
    const style = getComputedStyle(element);
    const overflow = element.scrollHeight - element.clientHeight;
    if (overflow < 8 || !/^(auto|scroll)$/u.test(style.overflowY)) continue;
    const rect = element.getBoundingClientRect();
    const left = Math.max(rect.left, 0), right = Math.min(rect.right, innerWidth);
    const top = Math.max(rect.top, 0), bottom = Math.min(rect.bottom, innerHeight);
    if (left >= right || top >= bottom) return;
    const x = Math.round((left + right) / 2), y = Math.round((top + bottom) / 2);
    const hit = document.elementFromPoint(x, y);
    if (!hit || !element.contains(hit) || hit.closest('textarea, input, [role="dialog"]')) return;
    const canScrollUp = style.flexDirection === 'column-reverse' ? element.scrollTop > -overflow + 8 : element.scrollTop > 8;
    return { status: 'idle', wheel: { x, y, deltaY: canScrollUp ? -112 : 112 } };
  }
  return { status: 'idle' };
}

export interface ChatPage extends MuseEvaluationPage {
  mouse?: { move(x: number, y: number): Promise<void>; wheel(options: { deltaY: number }): Promise<void> };
  evaluate(inspect: typeof inspectMuseConnection, epoch: number): Promise<ReturnType<typeof inspectMuseConnection>>;
  evaluate(inspect: typeof waitForChatMutation, timeoutMs?: number): Promise<void>;
  evaluate(inspect: typeof inspectMainChat, operation: ReadOperation): Promise<ChatSnapshot | undefined>;
  evaluate(inspect: typeof inspectMainChat, operation: UiProbe): Promise<UiStatus>;
  evaluate(inspect: typeof inspectMainChat, operation: WriteOperation, draft: DraftHandle): Promise<UiStatus | ChatSnapshot>;
  evaluateHandle(inspect: typeof inspectMainChat, operation: WriteOperation): Promise<DraftHandle>;
  evaluate(...args: Parameters<MuseEvaluationPage['evaluate']>): ReturnType<MuseEvaluationPage['evaluate']>;
}

export type ChatTiming = (stage: 'idle-wake' | 'insert-guard' | 'draft-ready' | 'send-guard' | 'click', start: number) => void;

export interface MainChat {
  baseline: ChatBaseline;
  targetId?: string;
  wakeIfIdle?(signal: Pick<AbortSignal, 'aborted'>, timing?: ChatTiming): Promise<MainChat | void>;
  submit(text: string, signal: Pick<AbortSignal, 'aborted'>, heldBodies?: readonly ChatMessage[], timing?: ChatTiming,
    conversationOnly?: true, conversationHistoryLength?: number): Promise<void>;
  read(history: MessageIdentity[], outgoing?: MessageIdentity, following?: MessageIdentity[],
    exclusions?: MessageExclusions): Promise<ChatSnapshot>;
  readReady?(history: MessageIdentity[], outgoing: MessageIdentity, following: MessageIdentity[],
    exclusions?: MessageExclusions): Promise<ChatSnapshot | undefined>;
  proveHeldTranscript?(history: MessageIdentity[], bodies: readonly ChatMessage[]): Promise<boolean>;
  readConversation?(history: MessageIdentity[], bodies: readonly ChatMessage[], rows: MessageIdentity[]): Promise<ChatSnapshot | undefined>;
  waitForChange(timeoutMs?: number): Promise<void>;
}

function waitForChatMutation(timeoutMs = 350): Promise<void> {
  return new Promise(resolve => {
    const observer = new MutationObserver(wake);
    const timer = setTimeout(wake, timeoutMs);
    function wake() {
      clearTimeout(timer);
      observer.disconnect();
      resolve();
    }
    observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['data-message-id', 'data-message-turn-id', 'data-message-role'] });
  });
}

type Session = Pick<BrowserSession<ChatPage>, 'hasBinding' | 'captureManualLoginGuard' | 'ensureReady' |
  'recheckReadyPage' | 'recheckDraftPage'> & Partial<Pick<BrowserSession<ChatPage>, 'ensureChatReady' | 'ensureExistingReady'>>;
type PreflightTarget = { recheck: () => ReturnType<Session['recheckReadyPage']>; isCurrent: () => boolean };
type ChatPreflight = { status: Exclude<UiStatus, 'ready'> } | {
  status: 'ready'; prepare(): Promise<MainChat>; verifyClose(page: ProfilePage<ChatPage>): Promise<boolean>;
};

export function prepareMainChat(session: Session, profile: AgentProfile, preflight?: false, reportSendProblem?: ReportSendProblem): Promise<MainChat>;
export function prepareMainChat(session: Session, profile: AgentProfile, preflight: true, reportSendProblem?: ReportSendProblem,
  reportStage?: (stage: WorkspaceStage) => void, allowBusyObservation?: true): Promise<ChatPreflight>;
export async function prepareMainChat(session: Session, profile: AgentProfile, preflight = false,
  reportSendProblem?: ReportSendProblem, reportStage?: (stage: WorkspaceStage) => void,
  allowBusyObservation?: true): Promise<MainChat | ChatPreflight> {
  const { profileId, museAccountId } = profile;
  if (!session.hasBinding(profileId, museAccountId)) throw new Error('Profile mismatch');
  const active = session.captureManualLoginGuard(profileId);
  let target: PreflightTarget | undefined;
  if (preflight) reportStage?.('preflight-browser-readiness');
  const check = allowBusyObservation ? session.ensureExistingReady : session.ensureReady;
  if (!check) throw new Error('Restart workspace proof is unavailable');
  const ready = !preflight && session.ensureChatReady ? await session.ensureChatReady(profileId) :
    await check.call(session, profileId, preflight ? (recheck, isCurrent) => { target = { recheck, isCurrent }; } : undefined);
  if (ready.status === 'blocked') {
    reportStage?.(`preflight-browser-${ready.reason}`);
    throw new WorkspaceBlocked(ready.reason, 'Muse unavailable');
  }
  if (ready.page.profileId !== profileId || !active()) {
    reportStage?.('preflight-browser-control-unavailable');
    throw new WorkspaceBlocked('control-unavailable', 'Muse unavailable');
  }
  const chat = bindMainChat(session, ready.page, active, reportSendProblem);
  if (!preflight) return chat.prepare();
  reportStage?.('preflight-browser-ready');
  const status = await chat.preflight(target, reportStage, allowBusyObservation);
  return status === 'ready' ? { status, prepare: chat.prepare, async verifyClose(page) {
    // The close controller holds its own exact target proof while this read-only DOM check runs.
    return page === ready.page && active() &&
      await page.page.evaluate(inspectMainChat, { kind: 'preflight' }) === 'ready' && active();
  } } : { status };
}

export function bindMainChat(session: Pick<Session, 'recheckReadyPage' | 'recheckDraftPage'>,
  workspace: ProfilePage<ChatPage>, active: () => boolean, reportSendProblem?: ReportSendProblem) {
  const profileId = workspace.profileId;
  const { page, targetId } = workspace;
  const current = () => active() && !!targetId && workspace.targetId === targetId &&
    workspace.page === page && workspace.profileId === profileId;

  async function recheckTarget(phase: 'read' | 'insert' | 'send' = 'read', preflightTarget?: PreflightTarget) {
    const checked = await (preflightTarget ? preflightTarget.recheck() :
      phase === 'send' ? session.recheckDraftPage(workspace, phase) : session.recheckReadyPage(workspace, phase));
    if (checked.status === 'blocked') throw new WorkspaceBlocked(checked.reason, 'Workspace changed');
    if (checked.page.page !== page || checked.page.targetId !== targetId || checked.page.profileId !== profileId || !current()) {
      throw new WorkspaceBlocked('control-unavailable', 'Workspace changed');
    }
    return checked.isCurrent;
  }

  async function preflight(target?: PreflightTarget, reportStage?: (stage: WorkspaceStage) => void,
    allowBusyObservation?: true): Promise<UiStatus> {
    reportStage?.('preflight-dom-target-check');
    try {
      await recheckTarget('read', target);
      reportStage?.('preflight-dom-target-verified');
      const status = await page.evaluate(inspectMainChat, allowBusyObservation ? { kind: 'preflight', allowBusyObservation } : { kind: 'preflight' });
      if (!current() || (target && !target.isCurrent())) throw new WorkspaceBlocked('control-unavailable', 'Workspace changed');
      if (!UI_STATUSES.includes(status)) throw new Error('Preflight status unavailable');
      return status;
    } catch (error) {
      reportStage?.(error instanceof WorkspaceBlocked ? `preflight-dom-target-${error.reason}` : 'preflight-dom-probe-unavailable');
      throw error;
    }
  }

  async function inspectSnapshot(operation: ReadOperation) {
    const snapshot = await page.evaluate(inspectMainChat, operation);
    const { history, anchor, outgoing, following } = operation;
    if (snapshot || !history || !anchor || !outgoing || !following?.length) return snapshot;
    // Muse can drop the oldest rows while idle. Prove the whole retained turn before reading bodies.
    const currentRows = await page.evaluate(inspectMainChat, { kind: 'read', captureDocument: true });
    if (!currentRows || currentRows.documentEpoch !== anchor.documentEpoch) return;
    const rows = [...history, outgoing, ...following];
    const { trim } = retainedHistory(currentRows.messages, { rows, history, confirmed: true, released: true }, targetId, true);
    const visible = currentRows.messages.slice(0, history.length - trim);
    const checked = await page.evaluate(inspectMainChat, { ...operation, history: visible, exclusions: {
      ids: [...(operation.exclusions?.ids ?? []), ...history.map(row => row.id)],
      turns: [...(operation.exclusions?.turns ?? []), ...history.map(row => row.turn)],
    } });
    // Keep the caller's original identity-only prefix, never synthesize a body or receipt.
    if (checked) return { ...checked, messages: [...history, ...checked.messages.slice(visible.length)] };
  }

  async function readSnapshot(operation: ReadOperation): Promise<ChatSnapshot> {
    const guard = await recheckTarget();
    const snapshot = await inspectSnapshot(operation);
    if (operation.anchor && !guard) await recheckTarget();
    if (!snapshot || (guard && !await guard()) || !current()) throw new Error('Main chat unavailable');
    return snapshot;
  }

  function read(history: MessageIdentity[], outgoing?: MessageIdentity, following?: MessageIdentity[], exclusions?: MessageExclusions) {
    return readSnapshot({ kind: 'read', history, outgoing, following, exclusions });
  }

  async function waitForChange(timeoutMs?: number) {
    try {
      if (timeoutMs === undefined) await page.evaluate(waitForChatMutation);
      else await page.evaluate(waitForChatMutation, timeoutMs);
    } catch {
      await recheckTarget();
      throw new Error('Chat observation unavailable');
    }
  }

  async function prepare(confirmedText?: string): Promise<MainChat> {
    const baseline = await readSnapshot({ kind: 'read', captureDocument: true });
    return bindBaseline(baseline, confirmedText);
  }

  function bindBaseline(baseline: ChatBaseline, confirmedText?: string): MainChat {
    if (baseline.busy && confirmedText === undefined) throw new BusyChat('Chat locked');
    let attempted = confirmedText !== undefined;
    let submittedText = confirmedText;
    function sendFailure(reason: SendProblem) {
      reportSendProblem?.(reason);
      return new Error(`Send ${reason === 'page-evaluation' ? 'unconfirmed' : 'blocked'}: ${reason}`);
    }
    async function recheckBeforeSend(hasInsertedDraft = false) {
      try {
        return await recheckTarget(hasInsertedDraft ? 'send' : 'insert');
      } catch (error) {
        if (error instanceof WorkspaceBlocked && error.reason === 'muse-login-required') {
          if (hasInsertedDraft) reportSendProblem?.(error.reason);
          throw new PromptNotDispatched();
        }
        if (!hasInsertedDraft) throw error;
        throw sendFailure(error instanceof WorkspaceBlocked ? error.reason : 'workspace-unverified');
      }
    }
    async function submit(text: string, signal: Pick<AbortSignal, 'aborted'>, heldBodies?: readonly ChatMessage[], timing?: ChatTiming,
      conversationOnly?: true, conversationHistoryLength?: number) {
      let stageStarted = timing ? performance.now() : 0;
      const canInsert = await recheckBeforeSend();
      if ((canInsert && !await canInsert()) || signal.aborted || !current() || attempted || !text.trim()) throw new Error('Editor changed');
      // Textareas normalize CR and CRLF; do not write text the editor cannot retain exactly.
      if (text.includes('\r')) throw new Error('Insert blocked: input-unavailable');
      timing?.('insert-guard', stageStarted);
      if (timing) stageStarted = performance.now();
      attempted = true;
      // Keep the actual DOM identities in the page, without mutating the composer to mark it.
      const operation = { baseline, text, heldBodies, conversation: conversationOnly ? 'check' as const : undefined };
      const rolloverWindow = !conversationOnly && !heldBodies && targetId && baseline.documentEpoch && !baseline.busy ? OBSERVED_HISTORY_WINDOW : undefined;
      const draft = await page.evaluateHandle(inspectMainChat, { ...operation, kind: 'insert', rolloverWindow }).catch(() => {
        throw sendFailure('draft-unverified');
      });
      let provedNoDispatch = false;
      function proveAppend(snapshot: ChatSnapshot) {
        if (!targetId || !baseline.documentEpoch || conversationHistoryLength === undefined) throw new HeldTranscriptChanged();
        try {
          return readConversationAppend(snapshot.messages, { rows: baseline.messages,
            history: baseline.messages.slice(0, conversationHistoryLength), trimThrough: baseline.messages.length }, targetId);
        } catch (cause) {
          throw new HeldTranscriptChanged('Conversation identities changed before Send', { cause });
        }
      }
      async function releaseAfterAppend(status: UiStatus | ChatSnapshot): Promise<never> {
        // The first evaluation explicitly returned before click. All further evaluations are non-clicking.
        const deadline = performance.now() + CONVERSATION_BUSY_WAIT_MS;
        async function verifyDraftTarget() {
          const guard = await recheckBeforeSend(true);
          if ((guard && !await guard()) || signal.aborted || !current() || performance.now() >= deadline) throw new HeldTranscriptChanged();
        }
        try {
          while (true) {
            if (typeof status === 'object') {
              if (proveAppend(status).appended.length) {
                const visibleIds = new Set(status.messages.map(row => row.id));
                await verifyDraftTarget();
                const released = await page.evaluate(inspectMainChat, { ...operation, kind: 'send', conversation: 'release',
                  baseline: { ...baseline, messages: status.messages }, heldBodies: heldBodies?.filter(row => visibleIds.has(row.id)) }, draft);
                if (released === 'conversation-released') throw new ConversationAppendedBeforeSend();
                if (released !== 'conversation-busy') throw new HeldTranscriptChanged();
              }
            } else if (status !== 'conversation-busy') throw new HeldTranscriptChanged();
            await delay(CONVERSATION_BUSY_POLL_MS);
            await verifyDraftTarget();
            status = await page.evaluate(inspectMainChat, { ...operation, kind: 'send', conversation: 'observe' }, draft);
          }
        } catch (error) {
          if (error instanceof ConversationAppendedBeforeSend || error instanceof PromptNotDispatched || error instanceof HeldTranscriptChanged) {
            throw error;
          }
          throw new HeldTranscriptChanged('Conversation could not be reverified before Send', { cause: error });
        }
      }
      try {
        const inserted = await draft.evaluate(async result => {
          if (!result || typeof result !== 'object' || !('root' in result)) return result;
          const { root } = result;
          const enabled = () => root.querySelector('button[aria-label="Send"]:enabled:not([aria-disabled="true"])');
          if (typeof MutationObserver !== 'undefined' && !enabled()) {
            await new Promise<void>(resolve => {
              function finish() {
                observer.disconnect();
                clearTimeout(timer);
                resolve();
              }
              const observer = new MutationObserver(() => { if (enabled()) finish(); });
              const timer = setTimeout(finish, 450);
              observer.observe(root, { childList: true, subtree: true, attributes: true });
            });
          }
          return 'ready';
        }).catch(() => { throw sendFailure('draft-unverified'); });
        if (inserted && typeof inserted === 'object') {
          if (proveAppend(inserted).appended.length) throw new ConversationAppendedBeforeSend();
          throw new HeldTranscriptChanged();
        }
        if (heldBodies && inserted === 'chat-changed') throw new HeldTranscriptChanged();
        if (inserted !== 'ready') {
          // A recognized status returned by inspectMainChat's insert path precedes the textarea setter.
          if (inserted && UI_STATUSES.includes(inserted)) {
            reportSendProblem?.(inserted);
            throw new PromptRejectedBeforeInsert(inserted);
          }
          throw sendFailure('draft-unverified');
        }
        if (signal.aborted || !current()) throw sendFailure('workspace-changed');
        timing?.('draft-ready', stageStarted);
        if (timing) stageStarted = performance.now();
        const canSend = await recheckBeforeSend(true);
        if ((canSend && !await canSend()) || signal.aborted || !current()) throw sendFailure('workspace-changed');
        timing?.('send-guard', stageStarted);
        if (timing) stageStarted = performance.now();
        let status: UiStatus | ChatSnapshot;
        try {
          status = await page.evaluate(inspectMainChat, { ...operation, kind: 'send' }, draft);
        } catch {
          throw sendFailure('page-evaluation');
        }
        if (conversationOnly && (status === 'conversation-busy' || typeof status === 'object')) {
          await releaseAfterAppend(status);
        }
        if (conversationOnly && typeof status === 'string' && status !== 'ready' && UI_STATUSES.includes(status)) {
          reportSendProblem?.(status);
          throw new HeldTranscriptChanged();
        }
        if (heldBodies && status === 'chat-changed') throw new HeldTranscriptChanged();
        if (status !== 'ready') throw sendFailure(typeof status === 'string' && UI_STATUSES.includes(status) ? status : 'send-unverified');
        submittedText = text;
        timing?.('click', stageStarted);
      } catch (error) {
        provedNoDispatch = error instanceof PromptNotDispatched || error instanceof HeldTranscriptChanged ||
          error instanceof PromptRejectedBeforeInsert || error instanceof ConversationAppendedBeforeSend;
        throw error;
      } finally {
        await draft.dispose().catch(error => {
          // Handle disposal cannot turn a proven non-dispatch into an uncertain click.
          if (!provedNoDispatch) throw error;
          reportSendProblem?.('draft-unverified');
        });
      }
    }
    function submissionAnchor() {
      return submittedText !== undefined && baseline.documentEpoch !== undefined ?
        { text: submittedText, documentEpoch: baseline.documentEpoch } : undefined;
    }
    async function wakeIfIdle(signal: Pick<AbortSignal, 'aborted'>, timing?: ChatTiming) {
      const { documentEpoch } = baseline;
      const mouse = page.mouse;
      function verifyWorkspace() {
        if (signal.aborted) throw new Error('Stopping');
        if (!current()) throw new WorkspaceBlocked('control-unavailable', 'Workspace changed');
      }
      verifyWorkspace();
      if (!mouse || documentEpoch === undefined) return;
      async function readConnection(epoch: number) {
        const connection = await page.evaluate(inspectMuseConnection, epoch);
        verifyWorkspace();
        if (connection?.status === 'workspace-changed') throw new WorkspaceBlocked('control-unavailable', 'Workspace changed');
        return connection;
      }
      const idle = await readConnection(documentEpoch);
      if (idle?.status !== 'idle') return;
      const started = performance.now();
      const deadline = started + IDLE_WAKE_BUDGET_MS;
      function remainingWakeMs() {
        verifyWorkspace();
        const remaining = deadline - performance.now();
        if (remaining <= 0) throw new Error('Muse idle: wake timed out');
        return remaining;
      }
      try {
        if (!idle.wheel) throw new Error('Muse idle: wake surface unverified');
        const guard = await recheckTarget('insert');
        async function verifyTarget() {
          if (!guard) await recheckTarget('insert');
          else if (!await guard()) {
            throw new WorkspaceBlocked('control-unavailable', 'Workspace changed');
          }
          remainingWakeMs();
        }
        await verifyTarget();
        const { x, y, deltaY } = idle.wheel;
        await mouse.move(x, y);
        await verifyTarget();
        let connection = await readConnection(documentEpoch);
        remainingWakeMs();
        // Moving the mouse can start reconnecting and temporarily remove the label.
        if (connection?.status === 'idle') {
          if (connection.wheel?.x !== x || connection.wheel.y !== y || connection.wheel.deltaY !== deltaY) {
            throw new Error('Muse idle: wake surface changed');
          }
          await mouse.wheel({ deltaY });
          remainingWakeMs();
          connection = await readConnection(documentEpoch);
          remainingWakeMs();
        }
        while (connection?.status !== 'connected') {
          if (connection?.status === 'unfocused') throw new WorkspaceBlocked('control-unavailable', 'Workspace changed');
          await waitForChange(Math.min(IDLE_WAKE_POLL_MS, remainingWakeMs()));
          remainingWakeMs();
          connection = await readConnection(documentEpoch);
          remainingWakeMs();
        }
        await verifyTarget();
      } finally {
        timing?.('idle-wake', started);
      }
      const refreshed = await readReadySnapshot({ kind: 'read', checkReady: true, captureDocument: true });
      verifyWorkspace();
      if (!refreshed || refreshed.busy || refreshed.documentEpoch !== documentEpoch) {
        throw new WorkspaceBlocked('control-unavailable', 'Workspace changed after wake');
      }
      return bindBaseline(refreshed);
    }
    async function readReadySnapshot(operation: ReadOperation) {
      const guard = await recheckTarget();
      const snapshot = await inspectSnapshot(operation);
      if (!guard) await recheckTarget();
      if ((guard && !await guard()) || !current()) throw new WorkspaceBlocked('control-unavailable', 'Workspace changed');
      return snapshot;
    }
    return { baseline, targetId, submit, wakeIfIdle, waitForChange,
      read(history, outgoing, following, exclusions) {
        return readSnapshot({ kind: 'read', history, outgoing, following, exclusions, anchor: submissionAnchor() });
      },
      async readReady(history, outgoing, following, exclusions) {
        const anchor = submissionAnchor();
        if (!anchor) return;
        return readReadySnapshot({ kind: 'read', history, outgoing, following,
          exclusions, anchor, checkReady: true, captureDocument: true });
      },
      async proveHeldTranscript(history, bodies) {
        const { documentEpoch } = baseline;
        if (!documentEpoch) return false;
        const snapshot = await readReadySnapshot({ kind: 'read', history, checkReady: true,
          heldTranscript: { documentEpoch, bodies } });
        return !!snapshot && !snapshot.busy && !snapshot.pendingOutgoing;
      },
      async readConversation(history, bodies, rows) {
        const { documentEpoch } = baseline;
        if (!documentEpoch) return;
        return readReadySnapshot({ kind: 'read', history, checkReady: true,
          heldTranscript: { documentEpoch, bodies, conversationRows: rows } });
      },
    };
  }
  return { preflight, prepare, read, waitForChange, targetId,
    async resume(text: string) {
      const { baseline, read, readReady, proveHeldTranscript, readConversation } = await prepare(text);
      return { baseline, read, readReady, proveHeldTranscript, readConversation, waitForChange, targetId };
    } };
}
