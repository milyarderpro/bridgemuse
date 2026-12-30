import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserSession } from '../browser/browser-session.ts';
import type { AgentProfile } from '../config/account-access.ts';
import { observeMuse, type MuseEvaluationPage } from './muse-session.ts';

export interface ChatMessage {
  id: string;
  turn: string;
  role: 'user' | 'assistant';
  text: string;
}

export interface ChatSnapshot {
  messages: ChatMessage[];
  busy: boolean;
}

export class BusyChat extends Error {}

type Operation = { kind: 'read' } | { kind: 'insert' | 'send'; baseline: ChatSnapshot; text: string };

/** Runs entirely inside the managed page. Never navigate, clear a draft or guess a control. */
export function inspectMainChat(operation: Operation, scope: Window = window): ChatSnapshot | undefined {
  const { document, location } = scope;
  if (scope.top !== scope || location.origin !== 'https://muse.ai' || location.pathname !== '/' ||
      !['', '?aymh_complete=1'].includes(location.search) || location.hash ||
      document.querySelector('[aria-label="Remove attachment"], [role="dialog"], input[type="password"]')) return;
  const visible = (element: Element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    element.getClientRects().length > 0;
  const editors = Array.from(document.querySelectorAll('textarea')).filter(visible);
  const [editor] = editors;
  if (editors.length !== 1 || !editor.matches('textarea[data-hatch-composer-prehydration-input]:enabled') ||
      editor.readOnly || editor.closest('[inert], [aria-disabled="true"], [aria-readonly="true"]') ||
      editor.value !== (operation.kind === 'send' ? operation.text : '')) return;
  const controls = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], a, [role="link"]')).filter(visible);
  const labels = (control: HTMLElement) => [control.innerText.trim(), control.title, control.getAttribute('aria-label')];
  if (controls.some(control => labels(control).some(label => label && /^(log in|sign in|sign up)$/iu.test(label.trim())))) return;
  const sends = controls.filter(button => button.getAttribute('aria-label') === 'Send');
  if (sends.length > 1) return;
  const busy = !!document.querySelector('[aria-label="Stop"], [aria-label="Stop task"]');
  const messages: ChatMessage[] = [];
  const ids = new Set<string>();
  for (const row of document.querySelectorAll<HTMLElement>('[data-message-id]')) {
    if (row.closest('aside, nav, [role="menu"], [role="navigation"], [role="complementary"]')) continue;
    const { messageId: id, messageRole: role, messageTurnId: turn } = row.dataset;
    if (role !== 'user' && role !== 'assistant') continue;
    if (!id?.trim() || !turn?.trim() || ids.has(id) || row.parentElement?.closest('[data-message-id]')) return;
    ids.add(id);
    // A message with embedded controls has no proven plain-text boundary in VS1.
    if (!visible(row) || row.querySelector('button, [role="button"], [role="menu"], [role="status"], nav, aside')) return;
    messages.push({ id, turn, role, text: row.innerText });
  }
  const snapshot = { messages, busy };
  if (operation.kind === 'read') return snapshot;
  if (busy || JSON.stringify(snapshot) !== JSON.stringify(operation.baseline)) return;
  // Flight props survive in-place logout. Require the live Chats control observed in spike 005/nav.cjs.
  const chats = controls.filter(control => control.matches('button, [role="button"]') &&
    labels(control).includes('Chats\nOpen chat and side chats'));
  const [send] = sends;
  if (chats.length !== 1 || chats[0].closest('[inert], [aria-disabled="true"], :disabled, [data-message-id]') ||
      sends.length !== 1 || !(send instanceof HTMLButtonElement) || !send.matches(':enabled') ||
      send.closest('[inert], [aria-disabled="true"], [data-message-id]')) return;
  // Native ownership accounts for form overrides. Proximity alone cannot establish the composer.
  const form = editor.form;
  if (!form || send.form !== form || !form.contains(editor) || !form.contains(send) ||
      form.querySelectorAll('textarea').length !== 1) return;
  if (operation.kind === 'insert') {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (!setter) return;
    setter.call(editor, operation.text);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    send.click();
  }
  return snapshot;
}

export interface ChatPage extends MuseEvaluationPage {
  evaluate(inspect: typeof waitForChatMutation): Promise<void>;
  evaluate(inspect: typeof inspectMainChat, operation: Operation): Promise<ChatSnapshot | undefined>;
  evaluate(...args: Parameters<MuseEvaluationPage['evaluate']>): ReturnType<MuseEvaluationPage['evaluate']>;
}

export interface MainChat {
  baseline: ChatSnapshot;
  submit(text: string, signal: Pick<AbortSignal, 'aborted'>): Promise<void>;
  read(): Promise<ChatSnapshot>;
  waitForChange(): Promise<void>;
}

function waitForChatMutation(): Promise<void> {
  return new Promise(resolve => {
    const observer = new MutationObserver(wake);
    const timer = setTimeout(wake, 2_000);
    function wake() {
      clearTimeout(timer);
      observer.disconnect();
      resolve();
    }
    observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['data-message-id', 'data-message-turn-id', 'data-message-role'] });
  });
}

type Session = Pick<BrowserSession<ChatPage>, 'hasBinding' | 'captureManualLoginGuard' | 'ensureReady' | 'recheckReadyPage'>;

export async function prepareMainChat(session: Session, profile: AgentProfile): Promise<MainChat> {
  const { profileId, museAccountId } = profile;
  if (!session.hasBinding(profileId, museAccountId)) throw new Error('Profile mismatch');
  const active = session.captureManualLoginGuard(profileId);
  const ready = await session.ensureReady(profileId);
  if (ready.status !== 'ready' || ready.page.profileId !== profileId || !active()) throw new Error('Muse unavailable');
  const workspace = ready.page;
  const { page, targetId } = workspace;
  const current = () => active() && !!targetId && workspace.targetId === targetId &&
    workspace.page === page && workspace.profileId === profileId;

  async function recheckTarget() {
    const checked = await session.recheckReadyPage(workspace);
    if (checked.status !== 'ready' || checked.page.page !== page || checked.page.targetId !== targetId ||
        checked.page.profileId !== profileId || !current()) throw new Error('Workspace changed');
  }

  async function read(): Promise<ChatSnapshot> {
    await recheckTarget();
    const snapshot = await page.evaluate(inspectMainChat, { kind: 'read' });
    if (!snapshot || !current()) throw new Error('Main chat unavailable');
    return snapshot;
  }

  const baseline = await read();
  if (baseline.busy) throw new BusyChat('Chat locked');
  async function submit(text: string, signal: Pick<AbortSignal, 'aborted'>) {
    // BrowserSession requires an empty editor; after insertion the draft blocks a readiness check.
    await recheckTarget();
    if (signal.aborted || !current() || !await page.evaluate(inspectMainChat, { kind: 'insert', baseline, text })) {
      throw new Error('Editor changed');
    }
    // Allow the controlled editor to settle, then verify the held page and live controls again.
    await delay(450);
    if (signal.aborted || !current()) throw new Error('Workspace changed');
    const login = await observeMuse(workspace);
    if (signal.aborted || !current() || login.login !== 'logged-in' ||
        !await page.evaluate(inspectMainChat, { kind: 'send', baseline, text })) {
      throw new Error('Send unverified');
    }
  }
  return { baseline, submit, read, waitForChange: () => page.evaluate(waitForChatMutation) };
}
