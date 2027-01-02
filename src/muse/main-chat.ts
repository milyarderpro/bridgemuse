import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserSession } from '../browser/browser-session.ts';
import type { WorkspaceStage } from '../browser/local-browser-platform.ts';
import type { BlockReason, ProfilePage } from '../browser/session-control.ts';
import type { AgentProfile } from '../config/account-access.ts';
import { KnownHistoryUnverified, matchHistoryOverlap, readConversationAppend, retainedHistory, sameIdentity,
  type MessageBody, type MessageIdentity } from '../database/general-checkpoint.ts';
import type { MuseEvaluationPage } from './muse-session.ts';

export type { MessageIdentity } from '../database/general-checkpoint.ts';

export type ChatMessage = MessageBody;

export interface MessageExclusions {
  ids: string[];
  turns: string[];
  allowReusedAssistantTurns?: true;
}

export interface ChatBaseline {
  messages: MessageIdentity[];
  busy: boolean;
  documentEpoch?: number;
  /** The committed body that accompanied the verified background composer; no task provenance. */
  backgroundProgress?: ChatMessage;
}

export interface ChatSnapshot extends ChatBaseline {
  messages: (MessageIdentity | ChatMessage)[];
  pendingOutgoing?: true;
  activity?: 'responding' | 'background' | 'waiting-owner' | 'failed';
}

export class BusyChat extends Error {}

const IDLE_WAKE_BUDGET_MS = 25_000;
const IDLE_WAKE_POLL_MS = 250;
const CONVERSATION_BUSY_WAIT_MS = 5_000;
const CONVERSATION_BUSY_POLL_MS = 250;

type ReadOperation = { kind: 'read'; history?: MessageIdentity[]; outgoing?: MessageIdentity;
  following?: MessageIdentity[]; exclusions?: MessageExclusions; captureDocument?: boolean;
  anchor?: { documentEpoch: number; text: string; confirmedOutgoing?: MessageIdentity }; checkReady?: true;
  quoteParent?: MessageIdentity; verifiedQuote?: { outgoing: MessageIdentity; parent: MessageIdentity };
  heldTranscript?: { documentEpoch: number; bodies: readonly ChatMessage[]; conversationRows?: MessageIdentity[] } };
export interface HeldQuotedPrompt {
  documentEpoch: number;
  history: MessageIdentity[];
  outgoing: MessageIdentity;
  text: string;
  parent: MessageIdentity;
  following?: MessageIdentity[];
  exclusions?: MessageExclusions;
}
type WriteOperation = { kind: 'insert' | 'send' | 'quote-menu' | 'quote-menu-ready' | 'quote-select' | 'quote-ready' | 'quote-cleanup'; baseline: ChatBaseline; text: string; heldBodies?: readonly ChatMessage[];
  conversation?: 'check' | 'observe' | 'release'; checkHistoryChange?: true; replyParent?: MessageIdentity };
type UiProbe = { kind: 'preflight'; allowBusyObservation?: true; requireIdle?: true };
const UI_STATUSES = ['ready', 'not-main', 'page-obstructed', 'editor-unsafe', 'login-conflict', 'busy',
  'composer-unverified', 'composer-changed', 'draft-mismatch', 'chat-changed', 'chats-unverified',
  'send-missing', 'send-ambiguous', 'send-disabled', 'send-unbound', 'input-unavailable', 'conversation-busy', 'conversation-released',
  'idle-rollover-before-insert', 'quote-unverified', 'quote-menu-open', 'quote-selected'] as const;
export type UiStatus = typeof UI_STATUSES[number];
export type SendProblem = Exclude<UiStatus, 'ready'> | BlockReason | 'workspace-changed' | 'workspace-unverified' |
  'draft-unverified' | 'send-unverified' | 'page-evaluation';
type ReportSendProblem = (reason: SendProblem) => void;

interface InsertedDraft {
  root: Element;
  editor: HTMLTextAreaElement;
  used: boolean;
  backgroundStop?: HTMLElement;
  quote?: QuoteSelection;
}
interface QuoteSelection {
  source: HTMLElement;
  button: HTMLElement;
  sourceText: string;
  composer: Element;
  editor: HTMLTextAreaElement;
  menu?: HTMLElement;
  selected?: true;
  preview?: { dismiss: HTMLElement; ancestors: Element[]; body?: HTMLElement };
  interrupted?: boolean;
  capture?: () => void;
  stopCapture?: () => void;
  stopWatching?: () => void;
}
interface NativeUserQuote {
  header: Element;
  button: HTMLButtonElement;
  body: Element;
  paragraph: HTMLElement;
}
interface NativeJumpEvidence extends NativeUserQuote {
  sourceRow: HTMLElement;
  rows: HTMLElement[];
  identities: MessageIdentity[];
}
type ChatInspection = ChatSnapshot | UiStatus | InsertedDraft | QuoteSelection | undefined;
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

/** The DOM returned before click. The inserted draft still belongs to the Owner. */
export class SendBlockedBeforeClick extends Error {
  readonly reason: 'draft-mismatch' | 'send-disabled' | 'send-missing' | 'workspace-changed' | 'workspace-unverified' | BlockReason;

  constructor(reason: SendBlockedBeforeClick['reason'], options?: ErrorOptions) {
    super(`Send blocked: ${reason}`, options);
    this.reason = reason;
  }
}

export class HeldTranscriptChanged extends Error {}
/** The adapter stopped before dispatching Send and can safely cancel this prompt claim. */
export class PromptRejectedBeforeInsert extends Error {
  readonly reason?: SendProblem;

  constructor(reason?: SendProblem, options?: ErrorOptions) {
    super(reason ? `Insert blocked: ${reason}` : 'Insert blocked', options);
    this.reason = reason;
  }
}
export class ConversationAppendedBeforeSend extends Error {}

/** Runs inside the managed page. Never navigate, alter a foreign draft or guess a control. */
export function inspectMainChat(operation: ReadOperation, draft?: NativeJumpEvidence,
  scope?: Window): ChatSnapshot | Promise<ChatSnapshot | undefined> | undefined;
export function inspectMainChat(operation: WriteOperation | UiProbe, draft?: ChatInspection, scope?: Window): ChatInspection;
export function inspectMainChat(operation: ReadOperation | WriteOperation | UiProbe, draft?: ChatInspection | NativeJumpEvidence,
  scope: Window = window): ChatInspection | Promise<ChatSnapshot | undefined> {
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
  const quoteSelector = '[aria-label="Dismiss quote"]';
  const quoteButtons = () => Array.from(document.querySelectorAll<HTMLElement>(quoteSelector));
  const needsOwnQuote = operation.kind !== 'read' && operation.kind !== 'preflight' && operation.replyParent &&
    (operation.kind === 'insert' || operation.kind === 'send' || operation.kind === 'quote-ready' || operation.kind === 'quote-cleanup');
  if (!needsOwnQuote && quoteButtons().length) return blocked('quote-unverified');
  const editors = Array.from(document.querySelectorAll('textarea')).filter(visible);
  const [editor] = editors;
  if (editors.length !== 1 || !editor.matches('textarea[data-hatch-composer-prehydration-input]:enabled') ||
      editor.readOnly || editor.closest('[inert], [aria-disabled="true"], [aria-readonly="true"]')) return blocked('editor-unsafe');
  if (operation.kind === 'send' ? editor.value !== operation.text : editor.value !== '') {
    return blocked(operation.kind === 'send' ? 'draft-mismatch' : 'editor-unsafe');
  }
  // Never inspect labels inside a restored message, or a control wrapping the transcript.
  const messageSelector = '[data-message-id], [data-message-role="user"], [data-message-role="assistant"]';
  const unsafeRoot = 'button, a, input, textarea, select, form, [role], [contenteditable], [tabindex], [onclick], ' +
    'nav, aside, menu, details, summary, img, svg, canvas, audio, video, iframe, object, embed, script, style, template, ' +
    '[hidden], [aria-hidden="true"], [data-activity-id], [data-hatch-activity], [data-hatch-surrogate]';
  const unsafe = `${unsafeRoot}, [data-message-id]`;
  if (operation.kind === 'quote-cleanup') {
    const selection = draft && typeof draft === 'object' && 'source' in draft ? draft : undefined;
    if (!operation.replyParent || expectedEpoch === undefined || !selection || selection.interrupted || selection.editor !== editor ||
        editor.closest('[data-hatch-composer-root]') !== selection.composer) return 'quote-unverified';
    verifiedQuotePreview(selection)?.dismiss.click();
    return 'quote-unverified';
  }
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
  const composerStop = controls.some(control => control.getAttribute('aria-label') === 'Stop' &&
    control.closest('[data-hatch-composer-root], [data-hatch-composer-chrome], form')?.contains(editor));
  const streamingRows = Array.from(document.querySelectorAll('[data-hatch-markdown-streaming="true"]')).flatMap(body => {
    const row = body.closest('[data-message-role="assistant"]');
    return row && visible(body) && !body.closest('aside, nav, [role="menu"]') ? [row] : [];
  });
  const foregroundBusy = composerStop || !!document.querySelector(
    '[aria-label="Stop"], [data-hatch-composer-action="stop"], [data-pel-click="chat_stop_response"], [data-hatch-markdown-streaming="true"]');
  const taskStops = document.querySelectorAll<HTMLElement>('[aria-label="Stop task"], [data-pel-click="status_activity_stop_click"]');
  const [taskStop] = taskStops;
  const busySignal = foregroundBusy || taskStops.length > 0;
  if (operation.kind === 'preflight' && operation.requireIdle && busySignal) return 'busy';
  const observesBusy = operation.kind === 'preflight' && operation.allowBusyObservation && busySignal;
  const checksOwnedConversation = operation.kind === 'send' && operation.conversation !== undefined;
  const cannotClick = checksOwnedConversation && operation.conversation !== 'check';
  const composerSelector = 'div[data-hatch-composer-chrome][data-hatch-composer-variant]';
  const backgroundComposer = editor.closest('[data-hatch-composer-root="true"]');
  const backgroundChrome = editor.closest('div[data-hatch-composer-chrome="true"][data-hatch-composer-variant="default"]');
  const taskPanel = taskStop?.closest('div[data-slot="collapsible-content"][data-state="open"]');
  const timeline = taskPanel?.parentElement?.closest('[data-pel-impression="timeline_impression"]');
  // Muse hides the timeline cancel affordance under an opacity-zero wrapper. It is only
  // a task marker, never a click target. Require its open, visible panel and laid-out button.
  const taskWrapper = taskStop?.parentElement?.parentElement;
  const passiveTaskMarker = taskWrapper && taskPanel && visible(taskPanel) &&
    taskWrapper.matches('div') && taskStop.parentElement?.matches('span') &&
    taskPanel.contains(taskWrapper) && scope.getComputedStyle(taskWrapper).opacity === '0' &&
    taskStop.checkVisibility({ visibilityProperty: true }) && taskStop.getClientRects().length > 0 &&
    !taskStop.closest('[inert], [aria-disabled="true"], :disabled');
  const isBackgroundCandidate = !foregroundBusy && taskStops.length === 1 &&
    taskStop.matches('button[aria-label="Stop task"][data-pel-click="status_activity_stop_click"]') && (isActionable(taskStop) || passiveTaskMarker) &&
    !!timeline &&
    !taskStop.closest('[data-hatch-composer-root], [data-hatch-composer-chrome], form, [data-hatch-markdown-streaming], ' +
      '[data-hatch-plain-text], [aria-hidden="true"], aside, nav, [role="menu"]') &&
    !!backgroundComposer && !!backgroundChrome &&
    !backgroundComposer.closest('[inert], [aria-disabled="true"], [aria-hidden="true"], [data-message-id]') &&
    !backgroundComposer.contains(timeline) && !backgroundChrome.contains(timeline) &&
    document.querySelectorAll('[data-hatch-composer-root]').length === 1 &&
    editor.matches('textarea[data-hatch-composer-prehydration-input="true"]') &&
    (operation.kind === 'send' || ['chat_tap_attachment', 'chat_tap_dictation'].every(action => {
      const buttons = document.querySelectorAll<HTMLElement>(`[data-pel-click="${action}"]`);
      return buttons.length === 1 && buttons[0].matches('button') && isActionable(buttons[0]) &&
        !buttons[0].closest('[aria-hidden="true"]') &&
        backgroundComposer.contains(buttons[0]);
    }));
  const checksComposer = operation.kind !== 'read' || operation.checkReady || isBackgroundCandidate;
  const sends = !checksComposer || observesBusy ? controls.filter(control => control.getAttribute('aria-label') === 'Send') :
    allControls.filter(control => labels(control).some(label => label && /^send$/iu.test(label.trim())));
  const [send] = sends;
  let root: Element | null = null;
  if (checksComposer) {
    if (!checksOwnedConversation && sends.length > 1) return blocked('send-ambiguous');
    if (busySignal && !isBackgroundCandidate && !observesBusy && !checksOwnedConversation) return blocked('busy');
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
    if (busySignal && !isBackgroundCandidate && checksOwnedConversation) return 'conversation-busy';
    if (isBackgroundCandidate && !observesBusy && operation.kind !== 'send' && send) return blocked('busy');
    if (isBackgroundCandidate && operation.kind === 'send' && !cannotClick) {
      const exactSends = document.querySelectorAll('[aria-label="Send"]');
      if (exactSends.length > 1) return 'send-ambiguous';
      if (!send) return 'send-missing';
      if (exactSends[0] !== send || !backgroundComposer.contains(send) || send.closest('[aria-hidden="true"]')) return 'send-unbound';
    }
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
  const history = operation.kind === 'read' ? operation.history :
    operation.kind === 'preflight' ? undefined : operation.baseline.messages;
  const matchesPrefix = (expected: MessageIdentity[]) => expected.every((row, index) => {
    const current = messages[index];
    return current?.id === row.id && current.turn === row.turn && current.role === row.role;
  });
  const changedPrefix = !!history && !matchesPrefix(history);
  let backgroundProgress: ChatMessage | undefined;
  if (isBackgroundCandidate && !changedPrefix && root === backgroundChrome && Number.isFinite(documentEpoch) && documentEpoch > 0 &&
      (operation.kind === 'read' || !history || messages.length === history.length)) {
    const latest = messages.at(-1);
    const row = rows.at(-1);
    if (latest?.role === 'assistant' && row &&
        (row.matches('[data-hatch-markdown-streaming="false"]') || row.querySelector('[data-hatch-markdown-streaming="false"]'))) {
      const text = readMessageText(row, true);
      if (text?.trim() && !text.includes('\0')) backgroundProgress = { ...latest, text };
    }
  }
  const busy = busySignal && !backgroundProgress;
  if (operation.kind === 'preflight') return busy && !observesBusy ? 'busy' : 'ready';
  if (operation.kind === 'read' && operation.checkReady && busy) return;
  if (operation.kind === 'read' && operation.heldTranscript && backgroundProgress) return;
  if (operation.kind !== 'read') {
    if (busy) return checksOwnedConversation ? 'conversation-busy' : 'busy';
    const expected = operation.baseline.backgroundProgress;
    if (backgroundProgress || expected) {
      if (!expected || !backgroundProgress || !expectedEpoch || operation.replyParent ||
          expected.id !== backgroundProgress.id || expected.turn !== backgroundProgress.turn ||
          expected.role !== backgroundProgress.role || expected.text !== backgroundProgress.text) return 'chat-changed';
      if (operation.kind === 'send' && (!draft || typeof draft !== 'object' || !('root' in draft) ||
          draft.backgroundStop !== taskStop)) return 'chat-changed';
    }
  }
  const activity = composerStop ? 'responding' : backgroundProgress ? 'background' : undefined;
  const snapshot: ChatSnapshot = { messages, busy, ...(activity ? { activity } : {}), ...(backgroundProgress ? { backgroundProgress } : {}),
    ...(operation.kind === 'read' && (operation.captureDocument || backgroundProgress) &&
    Number.isFinite(documentEpoch) && documentEpoch > 0 ? { documentEpoch } : {}) };
  if (!history) return snapshot;
  // Return identities before the setter, so the Node adapter can apply the shared overlap proof.
  if (operation.kind === 'insert' && operation.checkHistoryChange &&
      (changedPrefix || messages.length !== history.length)) return snapshot;
  if (operation.kind !== 'read' && (operation.conversation === 'observe' ||
      (operation.conversation === 'check' && (changedPrefix || messages.length !== history.length)))) {
    // No click. Let the controller prove overlap before reading new bodies.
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
    const verified = operation.verifiedQuote;
    const trusted = verified?.outgoing ?? operation.anchor?.confirmedOutgoing;
    const request = messages[history.length];
    if (!request) return operation.outgoing || trusted ? undefined : snapshot;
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
    const nativeQuote = readNativeUserQuote(requestRow);
    if (trusted && (trusted.id !== request.id || trusted.turn !== request.turn || trusted.role !== request.role)) return;
    if (operation.quoteParent && (!nativeQuote || !operation.anchor)) return;
    if (verified && !nativeQuote) return;
    if (nativeQuote && !operation.quoteParent && !trusted) return;
    const prompt = readMessageText(requestRow, false, nativeQuote);
    // An empty, structurally readable row can precede hydration. Malformed content still fails closed.
    if (prompt === '' && operation.anchor && !operation.checkReady && requestRow.matches('[data-message-item]')) {
      return { ...snapshot, pendingOutgoing: true };
    }
    if (prompt === undefined || (operation.anchor && operation.anchor.text !== prompt)) return;
    // Only a live jump proves a parent. Durable requester evidence authorizes the body alone.
    messages[history.length] = { ...request, text: prompt, ...(verified ? { replyTo: verified.parent } : {}) };
    // A known old ID also disqualifies every assistant sibling under its current label.
    const taintedTurns = new Set<string>();
    for (const row of tail) if (priorIds.has(row.id)) taintedTurns.add(row.turn);
    for (let index = history.length + 1; index < messages.length; index++) {
      const identity = messages[index];
      const overlap = operation.exclusions?.allowReusedAssistantTurns || backgroundProgress;
      if ((priorTurns.has(identity.turn) && !overlap) || taintedTurns.has(identity.turn) || priorIds.has(identity.id)) continue;
      const needsAnchor = !!overlap || identity.turn !== request.turn;
      // During overlap even a row sharing the request's label needs the anchored identity check.
      if (needsAnchor && (!operation.anchor || !operation.outgoing || !operation.following?.[index - history.length - 1])) continue;
      const row = rows[index];
      const text = readMessageText(row, needsAnchor || row.matches('[data-message-item]'));
      // Preserve the observed identity even if a new unlinked row fails the text boundary.
      if (needsAnchor && (text === undefined || text.includes('\0'))) continue;
      if (text === undefined) return;
      messages[index] = { ...identity, text };
      if ((!needsAnchor || overlap) && operation.anchor && streamingRows.includes(row)) snapshot.activity = 'responding';
    }
    if (operation.quoteParent && nativeQuote && operation.anchor && prompt) {
      // The normal submit loop can observe a provisional client row, but it cannot prove its quote or confirm it.
      if (messages.length === history.length + 1 && request.turn === request.id && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(request.id)) {
        return snapshot;
      }
      const parent = operation.quoteParent;
      const sourceIndex = history.findIndex(row => row.id === parent.id && row.turn === parent.turn && row.role === parent.role);
      const sourceRow = rows[sourceIndex];
      const sourceIdentity = messages[sourceIndex];
      if (!sourceIdentity || !sourceRow?.matches('div[data-message-id]') || !isActionable(nativeQuote.button) ||
          !isUniqueRow(sourceRow) || !isUniqueRow(requestRow)) return;
      if (draft && typeof draft === 'object' && 'sourceRow' in draft) {
        if (draft.sourceRow !== sourceRow || draft.button !== nativeQuote.button || draft.header !== nativeQuote.header ||
            draft.body !== nativeQuote.body || draft.paragraph !== nativeQuote.paragraph ||
            !draft.rows.every((row, index) => row === rows[index]) || !matchesPrefix(draft.identities) ||
            !hasUniqueHighlight(sourceRow)) return;
        const { id, turn, role } = sourceIdentity;
        messages[history.length] = { ...request, text: prompt, replyTo: { id, turn, role } };
      } else {
        return verifyNativeJump(operation, { ...nativeQuote, sourceRow, rows, identities: messages });
      }
    }
    return snapshot;
  }
  if (messages.length !== history.length || busy !== operation.baseline.busy) return blocked('chat-changed');
  if (operation.heldBodies && !matchesHeldBodies(operation.heldBodies)) return blocked('chat-changed');
  let quote: QuoteSelection | undefined;
  if (operation.replyParent) {
    // The source row must be in the exact verified baseline on this document, not located by text.
    if (expectedEpoch === undefined || !root || busy) return 'quote-unverified';
    const parent = operation.replyParent;
    const index = messages.findIndex(row => row.id === parent.id && row.role === parent.role && row.turn === parent.turn);
    const source = rows[index];
    if (!source) return 'quote-unverified';
    const sourceText = readMessageText(source, source.matches('[data-message-item]') && parent.role === 'assistant');
    const buttons = Array.from(source.querySelectorAll<HTMLElement>('button[aria-label="More options"][aria-haspopup="menu"]'));
    const [button] = buttons;
    if (!sourceText?.trim() || buttons.length !== 1 || !isActionable(button)) return 'quote-unverified';
    const menuNodes = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]'));
    const ownsMenu = (menu: HTMLElement) => !!button.id.trim() && !!menu.id.trim() &&
      button.getAttribute('aria-expanded') === 'true' && button.getAttribute('aria-controls') === menu.id &&
      menu.getAttribute('aria-labelledby') === button.id &&
      Array.from(document.querySelectorAll('[id]')).filter(node => node.id === menu.id || node.id === button.id).length === 2 &&
      button.id !== menu.id;
    const composer = editor.closest('[data-hatch-composer-root]');
    if (!composer || document.querySelectorAll('[data-hatch-composer-root]').length !== 1 ||
        (!composer.contains(root) && !root.contains(composer))) return 'quote-unverified';
    if (operation.kind === 'quote-menu') {
      if (menuNodes().length || button.getAttribute('aria-expanded') === 'true') return 'quote-unverified';
      const selection: QuoteSelection = { source, button, sourceText, composer, editor };
      if (typeof document.addEventListener === 'function') {
        const stop = new AbortController();
        const interrupt = (event: Event) => { if (event.isTrusted) selection.interrupted = true; };
        const options = { capture: true, signal: stop.signal };
        document.addEventListener('pointerdown', interrupt, options);
        document.addEventListener('keydown', interrupt, options);
        const timeout = setTimeout(() => { selection.interrupted = true; selection.stopWatching?.(); }, 5_000);
        selection.stopWatching = () => { clearTimeout(timeout); stop.abort(); selection.stopCapture?.(); };
      }
      watchQuoteCandidate(selection, menuNodes, () => selection.menu, node => { selection.menu = node; });
      button.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, pointerType: 'mouse', button: 0, buttons: 1, isPrimary: true,
      }));
      selection.capture?.();
      return selection;
    }
    quote = draft && typeof draft === 'object' ? ('source' in draft ? draft : 'root' in draft ? draft.quote : undefined) : undefined;
    if (!quote || quote.interrupted || quote.source !== source || quote.button !== button || quote.sourceText !== sourceText ||
        quote.composer !== composer || quote.editor !== editor) return 'quote-unverified';
    if (operation.kind === 'quote-menu-ready' || operation.kind === 'quote-select') {
      quote.capture?.();
      const menu = quote.menu;
      const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .filter(item => visible(item) && item.innerText.trim() === 'Reply');
      if (quote.interrupted || quote.selected || !menu || !visible(menu) || !ownsMenu(menu) ||
          items.length !== 1 || !menu.contains(items[0]) || !isActionable(items[0])) {
        return 'quote-unverified';
      }
      if (operation.kind === 'quote-menu-ready') return 'ready';
      const selection = quote;
      selection.stopCapture?.();
      watchQuoteCandidate(selection, quoteButtons, () => selection.preview?.dismiss, dismiss => {
        const ancestors: Element[] = [];
        for (let body = dismiss.parentElement; body && body !== composer && !body.contains(editor); body = body.parentElement) {
          ancestors.push(body);
        }
        selection.preview = { dismiss, ancestors };
      });
      selection.selected = true;
      items[0].click();
      selection.capture?.();
      return 'quote-selected';
    }
    if (menuNodes().some(visible) || !verifiedQuotePreview(quote, send)) return 'quote-unverified';
    if (operation.kind === 'quote-ready') return 'ready';
  }
  if (operation.kind === 'quote-menu' || operation.kind === 'quote-menu-ready' || operation.kind === 'quote-select' || operation.kind === 'quote-ready') return 'quote-unverified';
  if (operation.kind === 'insert') {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (!setter || !root) return blocked('input-unavailable');
    setter.call(editor, operation.text);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return { root, editor, used: false, ...(backgroundProgress ? { backgroundStop: taskStop } : {}), ...(quote ? { quote } : {}) };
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
  quote?.stopWatching?.();
  send.click();
  return 'ready';

  function isActionable(control: HTMLElement) {
    return visible(control) && !control.closest('[inert], [aria-disabled="true"], :disabled');
  }

  function isUniqueRow(row: HTMLElement) {
    return Array.from(document.querySelectorAll<HTMLElement>('[data-message-id]'))
      .filter(candidate => candidate.dataset.messageId === row.dataset.messageId).length === 1;
  }

  function hasUniqueHighlight(source: HTMLElement) {
    const highlighted = document.querySelectorAll('.hatch-reply-highlight');
    return highlighted.length === 1 && highlighted[0] === source;
  }

  async function verifyNativeJump(read: ReadOperation, evidence: NativeJumpEvidence): Promise<ChatSnapshot | undefined> {
    const failure = () => new Error('Native quote parent unverified');
    if (document.querySelectorAll('.hatch-reply-highlight').length || document.visibilityState !== 'visible') throw failure();
    const { button, sourceRow, header, body, paragraph, rows } = evidence;
    const boundNodes = [...rows, button, header, body, paragraph];
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    let interrupted = false;
    let sawSourceHighlight = false;
    const interrupt = (event: Event) => { if (event.isTrusted) interrupted = true; };
    document.addEventListener('pointerdown', interrupt, options);
    document.addEventListener('keydown', interrupt, options);
    document.addEventListener('visibilitychange', interrupt, options);
    scope.addEventListener('pagehide', interrupt, options);
    const hasHighlight = (classes: string | null) => classes?.split(/\s+/u).includes('hatch-reply-highlight') ?? false;
    function observe(records: MutationRecord[]) {
      // Work backwards to see class transitions even if multiple changes landed in one batch.
      const nextClasses = new Map<Node, string | null>();
      for (const record of records.reverse()) {
        if (record.type === 'attributes' && record.attributeName === 'class' && record.target instanceof Element) {
          const next = nextClasses.has(record.target) ? nextClasses.get(record.target) ?? null : record.target.getAttribute('class');
          if (hasHighlight(next) !== hasHighlight(record.oldValue)) {
            if (record.target === sourceRow && hasHighlight(next)) sawSourceHighlight = true;
            else interrupted = true;
          }
          nextClasses.set(record.target, record.oldValue);
        } else if (record.type === 'attributes' && boundNodes.some(node => node === record.target)) {
          interrupted = true;
        }
        if (Array.from(record.removedNodes).some(node => boundNodes.some(bound => node.contains(bound)))) interrupted = true;
        if ([...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element &&
            (node.matches('.hatch-reply-highlight') || node.querySelector('.hatch-reply-highlight')))) interrupted = true;
      }
      if (document.querySelectorAll('.hatch-reply-highlight').length && !hasUniqueHighlight(sourceRow)) interrupted = true;
    }
    const observer = new MutationObserver(observe);
    try {
      observer.observe(document, { childList: true, subtree: true, attributes: true, attributeOldValue: true,
        attributeFilter: ['class', 'data-message-id', 'data-message-role', 'data-message-turn-id', 'data-pel-click', 'type', 'title'] });
      button.click();
      // The jump can commit asynchronously. Leave a bounded window for conflicting highlights or replacements.
      await new Promise<void>(resolve => setTimeout(resolve, 350));
      observe(observer.takeRecords());
      if (interrupted || !sawSourceHighlight || document.visibilityState !== 'visible' || !hasUniqueHighlight(sourceRow)) throw failure();
      const checked = inspectMainChat(read, evidence, scope);
      if (!checked || typeof checked !== 'object' || !('messages' in checked)) throw failure();
      return checked;
    } finally {
      observer.disconnect();
      controller.abort();
    }
  }

  function watchQuoteCandidate(selection: QuoteSelection, candidates: () => HTMLElement[],
    bound: () => HTMLElement | undefined, bind: (node: HTMLElement) => void) {
    const capture = () => {
      if (selection.interrupted) return;
      const nodes = candidates();
      const original = bound();
      if (nodes.length > 1 || (original && nodes[0] !== original)) selection.interrupted = true;
      else if (!original && nodes[0]) bind(nodes[0]);
    };
    // Bind the first UI commit, even at opacity zero. The caller polls readiness on these same nodes.
    const observer = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(capture);
    observer?.observe(document, { childList: true, subtree: true, attributes: true });
    const timeout = observer && setTimeout(() => observer.disconnect(), 5_000);
    selection.capture = capture;
    selection.stopCapture = () => { clearTimeout(timeout); observer?.disconnect(); };
  }

  function verifiedQuotePreview(selection: QuoteSelection, send?: HTMLElement) {
    selection.capture?.();
    if (!selection.selected || selection.interrupted || !selection.preview) return;
    const preview = readQuotePreview(selection.composer, selection.sourceText, selection.editor, send);
    if (preview?.dismiss !== selection.preview.dismiss || !selection.preview.ancestors.includes(preview.body) ||
        (selection.preview.body && selection.preview.body !== preview.body)) return;
    selection.preview.body = preview.body;
    return preview;
  }

  function readQuotePreview(composer: Element, sourceText: string, editor: HTMLTextAreaElement, send?: HTMLElement) {
    const buttons = quoteButtons();
    const [dismiss] = buttons;
    if (buttons.length !== 1 || !dismiss.matches('button') ||
        !composer.contains(dismiss) || !isActionable(dismiss)) return;
    const normalize = (text: string) => text.replace(/\s+/gu, ' ').trim();
    const expected = normalize(sourceText);
    for (let body = dismiss.parentElement; body && body !== composer && !body.contains(editor); body = body.parentElement) {
      if (!body.matches('div') || !visible(body) || body.querySelector(messageSelector) || (send && body.contains(send))) continue;
      const actual = body.innerText.trim();
      const headingEnd = actual.indexOf('\n');
      if (normalize(actual) === expected || (headingEnd > 0 && normalize(actual.slice(headingEnd + 1)) === expected)) {
        return { dismiss, body };
      }
      const content = Array.from(body.children).filter((child): child is HTMLElement =>
        child instanceof HTMLElement && visible(child) && !child.contains(dismiss));
      if (content.length === 2 && normalize(content[0].innerText) && normalize(content[1].innerText) === expected) return { dismiss, body };
    }
  }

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

  function readNativeUserQuote(row: HTMLElement): NativeUserQuote | undefined {
    if (!row.matches('div[data-message-item][data-message-role="user"][data-message-id]')) return;
    let shell = soleChild(row);
    while (shell?.matches('div') && !shell.matches('div[data-state][data-slot]')) {
      if (shell.matches(unsafe)) return;
      shell = soleChild(shell);
    }
    if (!shell?.matches('div[data-state][data-slot]') || shell.matches(unsafe)) return;
    const parts = elementChildren(shell);
    if (parts?.length !== 2 || parts.some(part => !part.matches('div') || part.matches(unsafe))) return;
    const [header, content] = parts;
    const heading = elementChildren(header);
    if (heading?.length !== 2) return;
    const [icon, label] = heading;
    const svg = soleChild(icon);
    function isSvgIcon(element: Element): boolean {
      return element.matches('svg, g, path, circle, line, polyline, polygon, rect, ellipse') &&
        !element.matches('[role], [tabindex], [onclick], [contenteditable], [data-message-id]') &&
        elementChildren(element)?.every(isSvgIcon) === true;
    }
    function isPlainSpan(element: Element) {
      return element.matches('span') && !element.matches(unsafe) && element.childNodes.length === 1 &&
        element.firstChild?.nodeType === 3;
    }
    if (!icon.matches('span[aria-hidden="true"]') || icon.matches('[role], [tabindex], [onclick], [contenteditable], [data-message-id]') ||
        !svg?.matches('svg') || !isSvgIcon(svg) || icon.textContent?.trim() ||
        !isPlainSpan(label) || !/^You replied to\s+\S/u.test(label.textContent?.trim() ?? '')) return;
    const children = elementChildren(content);
    if (children?.length !== 2) return;
    const [button, body] = children;
    const jumpSelector = '[data-pel-click="chat_jump_to_reply"]';
    const excerpt = soleChild(button);
    const normalize = (text: string) => text.replace(/\s+/gu, ' ').trim();
    const title = normalize(excerpt?.getAttribute('title') ?? '');
    if (!(button instanceof HTMLButtonElement) || !button.matches(`button[type="button"]${jumpSelector}`) ||
        button.matches('[role], [contenteditable], [onclick], [form], [formaction], [popovertarget], [command], [commandfor], ' +
          '[hidden], [aria-hidden="true"], [data-message-id]') ||
        button.parentElement?.closest('button, a, [role="button"], [role="link"], [contenteditable], [inert], [hidden], [aria-hidden="true"]') ||
        row.querySelectorAll(jumpSelector).length !== 1 || !excerpt?.matches('span[dir="auto"][title]') || !isPlainSpan(excerpt) ||
        !title || normalize(excerpt.textContent ?? '') !== title || !body.matches('div') || body.matches(unsafe)) return;
    const paragraphs = body.querySelectorAll<HTMLElement>('p');
    if (paragraphs.length === 1) return { header, button, body, paragraph: paragraphs[0] };
  }

  function readMessageText(row: HTMLElement, requireMarkedItem = false, nativeQuote = readNativeUserQuote(row)): string | undefined {
    const boundary = '[data-hatch-plain-text], [data-hatch-markdown-streaming]';
    const candidates = row.querySelectorAll<HTMLElement>(boundary);
    if (candidates.length > 1 || (row.matches(boundary) && candidates.length)) return;
    if (requireMarkedItem && (!row.matches('[data-message-item]') || (!row.matches(boundary) && !candidates.length))) return;
    const isUnmarkedUserItem = row.dataset.messageRole === 'user' && row.matches('[data-message-item]') &&
      !candidates.length && !row.matches(boundary);
    const paragraphs = isUnmarkedUserItem ? row.querySelectorAll<HTMLElement>('p') : [];
    const [paragraph] = paragraphs;
    if (paragraphs.length > 1 || (paragraph && paragraph.childElementCount !== 0) ||
        (nativeQuote && paragraph !== nativeQuote.paragraph)) return;
    const content = candidates[0] ?? paragraph ?? row;
    if (!visible(content) || row.matches(unsafeRoot)) return;
    // Only inline labels inside the marked assistant markdown are text. Never
    // substitute the destination for the label or interact with the link.
    if (content.querySelector(unsafe)) {
      const body = row.querySelector('div[data-hatch-assistant-message-body]');
      if (row.dataset.messageRole !== 'assistant' || !row.matches('[data-message-item]') ||
          !content.matches('div[dir][data-hatch-markdown-streaming]') || !body?.contains(content)) return;
      for (const link of content.querySelectorAll<HTMLElement>(unsafe)) {
        if (!link.matches('a') || !visible(link) || link.childElementCount ||
            link.getAttributeNames().some(name => !['href', 'target', 'rel', 'class'].includes(name)) ||
            link.getAttribute('target') !== '_blank' || link.getAttribute('rel') !== 'noopener noreferrer') return;
        const href = link.getAttribute('href');
        const label = link.innerText;
        if (!href || !/^https:\/\//iu.test(href) || /[\s\x00-\x1f\x7f]/u.test(href) || !URL.canParse(href) || !label.trim() ||
            label.trim() === href || label !== link.textContent || label.includes('\0')) return;
      }
    }
    if (content !== row) {
      // Read only the marked body. Recognized presentation controls can sit beside it, never inside it.
      let hasOptions = false;
      let hasUserLabel = false;
      let hasPresentationAction = false;
      const presentationBody = row.dataset.messageRole === 'assistant' && row.matches(presentationItem) &&
        content.matches('div[dir][data-hatch-markdown-streaming]') && row.querySelector('div[data-hatch-assistant-message-body]');
      function isolated(parent: Element): boolean {
        for (const child of parent.childNodes) {
          if (child === content || child.nodeType === 8) continue;
          if (child === nativeQuote?.header || child === nativeQuote?.button) continue;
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
                style.width === '1px' && style.height === '1px') {
              hasUserLabel = true;
              continue;
            }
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
      if (content.matches(unsafe) || !isolated(row) || (nativeQuote && (!hasUserLabel || !hasOptions))) return;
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
  evaluateHandle(inspect: typeof inspectMainChat, operation: WriteOperation, draft: DraftHandle): Promise<DraftHandle>;
  evaluate(...args: Parameters<MuseEvaluationPage['evaluate']>): ReturnType<MuseEvaluationPage['evaluate']>;
}

export type ChatTiming = (stage: 'idle-wake' | 'insert-guard' | 'draft-ready' | 'send-guard' | 'click', start: number) => void;

export interface MainChat {
  baseline: ChatBaseline;
  targetId?: string;
  wakeIfIdle?(signal: Pick<AbortSignal, 'aborted'>, timing?: ChatTiming): Promise<MainChat | void>;
  submit(text: string, signal: Pick<AbortSignal, 'aborted'>, heldBodies?: readonly ChatMessage[], timing?: ChatTiming,
    conversationOnly?: true, conversationHistoryLength?: number, replyParent?: MessageIdentity): Promise<void>;
  read(history: MessageIdentity[], outgoing?: MessageIdentity, following?: MessageIdentity[],
    exclusions?: MessageExclusions): Promise<ChatSnapshot>;
  readReady?(history: MessageIdentity[], outgoing: MessageIdentity, following: MessageIdentity[],
    exclusions?: MessageExclusions): Promise<ChatSnapshot | undefined>;
  readReadyAfterReconnect?: MainChat['readReady'];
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
      attributeFilter: ['data-message-id', 'data-message-turn-id', 'data-message-role', 'aria-label', 'data-hatch-markdown-streaming'] });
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
      await page.page.evaluate(inspectMainChat, { kind: 'preflight', requireIdle: true }) === 'ready' && active();
  } } : { status };
}

export function bindMainChat(session: Pick<Session, 'recheckReadyPage' | 'recheckDraftPage' | 'ensureExistingReady'>,
  workspace: ProfilePage<ChatPage>, active: () => boolean, reportSendProblem?: ReportSendProblem) {
  const profileId = workspace.profileId;
  const { targetId } = workspace;
  let { page } = workspace;
  const current = () => active() && !!targetId && workspace.targetId === targetId &&
    workspace.page === page && workspace.profileId === profileId;

  async function recheckTarget(phase: 'read' | 'insert' | 'send' = 'read', preflightTarget?: PreflightTarget,
    expectedPage = workspace) {
    const checked = await (preflightTarget ? preflightTarget.recheck() :
      phase === 'send' ? session.recheckDraftPage(expectedPage, phase) : session.recheckReadyPage(expectedPage, phase));
    if (checked.status === 'blocked') throw new WorkspaceBlocked(checked.reason, 'Workspace changed');
    if (checked.page.page !== expectedPage.page || checked.page.targetId !== targetId || checked.page.profileId !== profileId || !current()) {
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

  async function inspectSnapshot(operation: ReadOperation, olderRows?: Map<string, MessageIdentity>, readPage = page) {
    if (olderRows?.size) {
      operation = { ...operation, exclusions: { ...operation.exclusions,
        ids: [...(operation.exclusions?.ids ?? []), ...olderRows.keys()],
        turns: [...(operation.exclusions?.turns ?? []), ...Array.from(olderRows.values(), row => row.turn)] } };
    }
    function verifyTail(snapshot: ChatSnapshot | undefined, historyLength: number) {
      if (snapshot?.messages.slice(historyLength).some(row => olderRows?.has(row.id))) throw new KnownHistoryUnverified();
      return snapshot;
    }
    const snapshot = await readPage.evaluate(inspectMainChat, operation);
    const { history, anchor, following } = operation;
    const outgoing = operation.outgoing ?? operation.verifiedQuote?.outgoing;
    if (snapshot || operation.quoteParent || !history || !anchor || (!history.length && !outgoing)) {
      return verifyTail(snapshot, history?.length ?? 0);
    }
    // Align the live prefix before reading bodies. The original prompt and any observed replies stay protected.
    const currentRows = await readPage.evaluate(inspectMainChat, { kind: 'read', captureDocument: true });
    if (!currentRows || currentRows.documentEpoch !== anchor.documentEpoch) return;
    const rows = outgoing ? [...history, outgoing, ...(following ?? [])] : history;
    const align = (messages: MessageIdentity[]) => outgoing ? retainedHistory(messages, { rows, history }, targetId, true) :
      matchHistoryOverlap(messages, rows, history.length, history.length, targetId);
    const { trim, prefix } = align(currentRows.messages);
    const visible = currentRows.messages.slice(0, prefix + history.length - trim);
    const historical = [...history, ...visible];
    const checked = await readPage.evaluate(inspectMainChat, { ...operation, history: visible, exclusions: {
      ...operation.exclusions,
      ids: [...(operation.exclusions?.ids ?? []), ...historical.map(row => row.id)],
      turns: [...(operation.exclusions?.turns ?? []), ...historical.map(row => row.turn)],
    } });
    if (!checked) return;
    align(checked.messages);
    verifyTail(checked, visible.length);
    for (const row of visible.slice(0, prefix)) olderRows?.set(row.id, row);
    // Keep the caller's original identity-only prefix, never synthesize a body or receipt.
    return { ...checked, messages: [...history, ...checked.messages.slice(visible.length)] };
  }

  async function readSnapshot(operation: ReadOperation, olderRows?: Map<string, MessageIdentity>): Promise<ChatSnapshot> {
    const guard = await recheckTarget();
    const snapshot = await inspectSnapshot(operation, olderRows);
    if (operation.anchor && !guard) await recheckTarget();
    if (!snapshot || (guard && !await guard()) || !current()) throw new Error('Main chat unavailable');
    return snapshot;
  }

  function read(history: MessageIdentity[], outgoing?: MessageIdentity, following?: MessageIdentity[], exclusions?: MessageExclusions) {
    return readSnapshot({ kind: 'read', history, outgoing, following, exclusions });
  }

  /** Re-observe an exact held outgoing row on the original document, without resuming submission. */
  async function readHeldQuotedPrompt({ documentEpoch, history, outgoing, text, parent, following, exclusions }: HeldQuotedPrompt) {
    if (!Number.isFinite(documentEpoch) || documentEpoch <= 0 || outgoing.role !== 'user' || !text.trim()) return;
    const snapshot = await readRecheckedSnapshot({ kind: 'read', history, outgoing, following, exclusions,
      anchor: { documentEpoch, text }, quoteParent: parent });
    const prompt = snapshot?.messages[history.length];
    if (prompt && 'text' in prompt && prompt.text === text && sameIdentity(parent, prompt.replyTo)) return snapshot;
  }

  async function readRecheckedSnapshot(operation: ReadOperation, signal?: Pick<AbortSignal, 'aborted'>) {
    const guard = await recheckTarget();
    if ((guard && !await guard()) || !current()) throw new WorkspaceBlocked('control-unavailable', 'Workspace changed');
    if (signal?.aborted) return;
    const snapshot = await inspectSnapshot(operation);
    if (!guard) await recheckTarget();
    if ((guard && !await guard()) || !current()) throw new WorkspaceBlocked('control-unavailable', 'Workspace changed');
    return snapshot;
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

  async function prepare(confirmedText?: string, confirmedOutgoing?: MessageIdentity): Promise<MainChat> {
    const baseline = await readSnapshot({ kind: 'read', captureDocument: true });
    return bindBaseline(baseline, confirmedText, confirmedOutgoing);
  }

  function bindBaseline(baseline: ChatBaseline, confirmedText?: string, confirmedOutgoing?: MessageIdentity): MainChat {
    if (baseline.busy && confirmedText === undefined) throw new BusyChat('Chat locked');
    let attempted = confirmedText !== undefined;
    let submittedText = confirmedText;
    let submittedQuote: { parent: MessageIdentity; signal: Pick<AbortSignal, 'aborted'> } | undefined;
    let verifiedQuote: ReadOperation['verifiedQuote'];
    let olderRows = new Map<string, MessageIdentity>();
    function sendFailure(reason: SendProblem) {
      reportSendProblem?.(reason);
      return new Error(`Send ${reason === 'page-evaluation' ? 'unconfirmed' : 'blocked'}: ${reason}`);
    }
    function sendGuardFailure(cause?: unknown) {
      const reason = cause instanceof WorkspaceBlocked ? cause.reason : cause === undefined ? 'workspace-changed' : 'workspace-unverified';
      reportSendProblem?.(reason);
      return new SendBlockedBeforeClick(reason, { cause });
    }
    async function recheckBeforeSend(hasInsertedDraft = false) {
      try {
        return await recheckTarget(hasInsertedDraft ? 'send' : 'insert');
      } catch (error) {
        if (error instanceof WorkspaceBlocked && error.reason === 'muse-login-required') {
          if (hasInsertedDraft) reportSendProblem?.(error.reason);
          throw new PromptNotDispatched();
        }
        throw error;
      }
    }
    async function submit(text: string, signal: Pick<AbortSignal, 'aborted'>, heldBodies?: readonly ChatMessage[], timing?: ChatTiming,
      conversationOnly?: true, conversationHistoryLength?: number, replyParent?: MessageIdentity) {
      let stageStarted = timing ? performance.now() : 0;
      if (attempted) throw new Error('Editor changed');
      let isInsertAllowed: boolean;
      try {
        const canInsert = await recheckBeforeSend();
        isInsertAllowed = !canInsert || await canInsert();
      } catch (error) {
        if (error instanceof PromptNotDispatched) throw error;
        throw new PromptRejectedBeforeInsert(error instanceof WorkspaceBlocked ? error.reason : 'workspace-unverified', { cause: error });
      }
      if (!isInsertAllowed || signal.aborted || !current()) throw new PromptRejectedBeforeInsert('workspace-changed');
      // Textareas normalize CR and CRLF; do not write text the editor cannot retain exactly.
      if (!text.trim() || text.includes('\r')) throw new PromptRejectedBeforeInsert('input-unavailable');
      timing?.('insert-guard', stageStarted);
      if (timing) stageStarted = performance.now();
      attempted = true;
      // Keep the actual DOM identities in the page, without mutating the composer to mark it.
      const operation = { baseline, text, heldBodies, conversation: conversationOnly ? 'check' as const : undefined, replyParent };
      const checkHistoryChange = !conversationOnly && !heldBodies && !replyParent && targetId && baseline.documentEpoch && !baseline.busy ? true : undefined;
      let selection: DraftHandle | undefined;
      async function recheckQuoteTarget() {
        const guard = await recheckBeforeSend();
        if ((guard && !await guard()) || signal.aborted || !current()) throw new PromptRejectedBeforeInsert('quote-unverified');
      }
      async function cleanupQuote(handle: DraftHandle) {
        try {
          const guard = await recheckBeforeSend();
          if (current() && (!guard || await guard()) && current()) {
            await page.evaluate(inspectMainChat, { ...operation, kind: 'quote-cleanup' }, handle);
          }
        } catch {
          reportSendProblem?.('draft-unverified');
        }
      }
      async function stopQuoteWatch(handle: DraftHandle) {
        await handle.evaluate(result => {
          if (result && typeof result === 'object' && 'source' in result) result.stopWatching?.();
          return undefined;
        }).catch(() => reportSendProblem?.('draft-unverified'));
      }
      async function waitForQuote(check: () => Promise<boolean>) {
        const deadline = performance.now() + 750;
        do {
          if (signal.aborted || !current()) break;
          if (await check()) return;
          await delay(25);
        } while (performance.now() < deadline);
        throw new PromptRejectedBeforeInsert('quote-unverified');
      }
      if (replyParent) {
        if (!baseline.documentEpoch) throw new PromptRejectedBeforeInsert('quote-unverified');
        try {
          const handle = selection = await page.evaluateHandle(inspectMainChat, { ...operation, kind: 'quote-menu' });
          const opened = await handle.evaluate(result => result && typeof result === 'object' && 'source' in result ? 'quote-menu-open' : undefined);
          if (opened !== 'quote-menu-open') throw new PromptRejectedBeforeInsert('quote-unverified');
          await waitForQuote(async () => await page.evaluate(inspectMainChat, { ...operation, kind: 'quote-menu-ready' }, handle) === 'ready');
          await recheckQuoteTarget();
          if (await page.evaluate(inspectMainChat, { ...operation, kind: 'quote-select' }, selection) !== 'quote-selected') {
            throw new PromptRejectedBeforeInsert('quote-unverified');
          }
          await waitForQuote(async () => await page.evaluate(inspectMainChat, { ...operation, kind: 'quote-ready' }, handle) === 'ready');
          await recheckQuoteTarget();
        } catch (error) {
          if (selection) {
            await cleanupQuote(selection);
            await stopQuoteWatch(selection);
            await selection.dispose().catch(() => reportSendProblem?.('draft-unverified'));
          }
          if (error instanceof WorkspaceBlocked || error instanceof PromptRejectedBeforeInsert) throw error;
          throw new PromptRejectedBeforeInsert('quote-unverified');
        }
      }
      const draft = await (selection ? page.evaluateHandle(inspectMainChat, { ...operation, kind: 'insert' }, selection) :
        page.evaluateHandle(inspectMainChat, { ...operation, kind: 'insert', checkHistoryChange })).catch(() => {
        throw sendFailure('draft-unverified');
      }).catch(async error => {
        // Evaluation failure does not prove the setter never ran.
        if (selection) await stopQuoteWatch(selection);
        await selection?.dispose().catch(() => reportSendProblem?.('draft-unverified'));
        throw error;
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
          if (!result || typeof result !== 'object') return result;
          if (!('root' in result)) return 'messages' in result ? result : undefined;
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
        if (selection && inserted && inserted !== 'ready') {
          // A returned inspection status or transcript snapshot precedes the setter.
          await cleanupQuote(selection);
        }
        if (inserted && typeof inserted === 'object') {
          if (checkHistoryChange) {
            let reason: 'idle-rollover-before-insert' | 'chat-changed' = 'idle-rollover-before-insert';
            try {
              retainedHistory(inserted.messages, { rows: baseline.messages, history: baseline.messages }, targetId);
            } catch (error) {
              if (!(error instanceof KnownHistoryUnverified)) throw error;
              reason = 'chat-changed';
            }
            reportSendProblem?.(reason);
            throw new PromptRejectedBeforeInsert(reason);
          }
          const { appended, trim, prefix } = proveAppend(inserted);
          if (appended.length) throw new ConversationAppendedBeforeSend();
          if (trim || prefix) throw new PromptRejectedBeforeInsert('idle-rollover-before-insert');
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
        if (signal.aborted || !current()) throw sendGuardFailure();
        timing?.('draft-ready', stageStarted);
        if (timing) stageStarted = performance.now();
        let canSend: boolean;
        try {
          const guard = await recheckBeforeSend(true);
          canSend = !guard || await guard();
        } catch (error) {
          if (error instanceof PromptNotDispatched) throw error;
          // This guard only checks the binding. The first evaluation that could click is below.
          throw sendGuardFailure(error);
        }
        if (!canSend || signal.aborted || !current()) throw sendGuardFailure();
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
        if (status === 'draft-mismatch' || status === 'send-disabled' || status === 'send-missing') {
          reportSendProblem?.(status);
          throw new SendBlockedBeforeClick(status);
        }
        if (conversationOnly && typeof status === 'string' && status !== 'ready' && UI_STATUSES.includes(status)) {
          reportSendProblem?.(status);
          throw new HeldTranscriptChanged();
        }
        if (heldBodies && status === 'chat-changed') throw new HeldTranscriptChanged();
        if (status === 'quote-unverified') throw new HeldTranscriptChanged();
        if (status !== 'ready') throw sendFailure(typeof status === 'string' && UI_STATUSES.includes(status) ? status : 'send-unverified');
        submittedText = text;
        if (replyParent) submittedQuote = { parent: replyParent, signal };
        timing?.('click', stageStarted);
      } catch (error) {
        provedNoDispatch = error instanceof PromptNotDispatched || error instanceof SendBlockedBeforeClick || error instanceof HeldTranscriptChanged ||
          error instanceof PromptRejectedBeforeInsert || error instanceof ConversationAppendedBeforeSend;
        throw error;
      } finally {
        if (selection && !submittedQuote) await stopQuoteWatch(selection);
        await selection?.dispose().catch(() => reportSendProblem?.('draft-unverified'));
        await draft.dispose().catch(error => {
          // Handle disposal cannot turn a proven non-dispatch into an uncertain click.
          if (!provedNoDispatch) throw error;
          reportSendProblem?.('draft-unverified');
        });
      }
    }
    function submissionAnchor() {
      return submittedText !== undefined && baseline.documentEpoch !== undefined ?
        { text: submittedText, documentEpoch: baseline.documentEpoch, confirmedOutgoing } : undefined;
    }
    async function wakeIfIdle(signal: Pick<AbortSignal, 'aborted'>, timing?: ChatTiming) {
      const { documentEpoch } = baseline;
      const mouse = page.mouse;
      function verifyWorkspace() {
        if (signal.aborted) throw new Error('Stopping');
        if (!current()) throw new WorkspaceBlocked('control-unavailable', 'Workspace changed');
      }
      verifyWorkspace();
      if (baseline.backgroundProgress || !mouse || documentEpoch === undefined) return;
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
    async function readReadySnapshot(operation: ReadOperation, remembered?: Map<string, MessageIdentity>, readWorkspace = workspace) {
      const guard = await recheckTarget('read', undefined, readWorkspace);
      const snapshot = await inspectSnapshot(operation, remembered, readWorkspace.page);
      if (!guard) await recheckTarget('read', undefined, readWorkspace);
      if ((guard && !await guard()) || !current()) throw new WorkspaceBlocked('control-unavailable', 'Workspace changed');
      return snapshot;
    }
    function readyOperation(history: MessageIdentity[], outgoing: MessageIdentity, following: MessageIdentity[],
      exclusions?: MessageExclusions): ReadOperation | undefined {
      const anchor = submissionAnchor();
      if (!anchor || (submittedQuote && !verifiedQuote)) return;
      return { kind: 'read', history, outgoing, following, exclusions, anchor, checkReady: true, captureDocument: true, verifiedQuote };
    }
    return { baseline, targetId, submit, wakeIfIdle, waitForChange,
      async read(history, outgoing, following, exclusions) {
        const operation: ReadOperation = { kind: 'read', history, outgoing, following, exclusions, anchor: submissionAnchor(),
          verifiedQuote };
        if (!submittedQuote || verifiedQuote) return readSnapshot(operation, olderRows);
        if (history.length !== baseline.messages.length || !baseline.messages.every((row, index) => sameIdentity(row, history[index]))) {
          throw new Error('Main chat unavailable');
        }
        // Retry only an unavailable read while Send commits, never a jump whose evidence was rejected.
        for (let attempt = 0; attempt < 3 && !submittedQuote.signal.aborted; attempt++) {
          const snapshot = await readRecheckedSnapshot({ ...operation, quoteParent: submittedQuote.parent }, submittedQuote.signal);
          if (submittedQuote.signal.aborted) break;
          if (snapshot) {
            const quote = snapshot.messages[history.length];
            if (quote && 'text' in quote && quote.replyTo) {
              verifiedQuote = { outgoing: { id: quote.id, turn: quote.turn, role: quote.role }, parent: quote.replyTo };
            }
            return snapshot;
          }
          if (attempt < 2) await waitForChange(150);
        }
        throw new Error('Main chat unavailable');
      },
      async readReady(history, outgoing, following, exclusions) {
        const operation = readyOperation(history, outgoing, following, exclusions);
        if (operation) return readReadySnapshot(operation, olderRows);
      },
      async readReadyAfterReconnect(history, outgoing, following, exclusions) {
        const operation = readyOperation(history, outgoing, following, exclusions);
        if (!operation || !current()) return;
        const previousWorkspace = workspace;
        // Only the legacy idle handoff can adopt a fresh wrapper for the original target and document.
        const ready = await session.ensureExistingReady?.(profileId);
        if (ready?.status !== 'ready' || ready.page.targetId !== targetId || ready.page.profileId !== profileId ||
            ready.page.page === page || workspace !== previousWorkspace || !current()) return;
        const remembered = new Map(olderRows);
        const snapshot = await readReadySnapshot(operation, remembered, ready.page);
        if (!snapshot || snapshot.documentEpoch !== baseline.documentEpoch || workspace !== previousWorkspace || !current()) return;
        // The released observer will resume on a changed reply. Adopt the verified wrapper only
        // after the anchored read, so its next read cannot fall back to the disconnected page.
        workspace = ready.page;
        page = workspace.page;
        olderRows = remembered;
        return snapshot;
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
  return { preflight, prepare: () => prepare(), read, readHeldQuotedPrompt, waitForChange, targetId,
    async resume(text: string, confirmedOutgoing?: MessageIdentity) {
      const { baseline, read, readReady, readReadyAfterReconnect, proveHeldTranscript, readConversation } = await prepare(text, confirmedOutgoing);
      return { baseline, read, readReady, readReadyAfterReconnect, proveHeldTranscript, readConversation, waitForChange, targetId };
    } };
}
