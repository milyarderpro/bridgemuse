// Disposable nonproduction experiment for ordinary text in both directions.
import { Agent } from 'node:https';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { BrowserSession } from '/home/admin/Workspace/Projects/bridgemuse/src/browser/browser-session.ts';
import { createLinuxBrowserControl } from '/home/admin/Workspace/Projects/bridgemuse/src/browser/linux-browser-control.ts';
import { lockBridgeController } from '/home/admin/Workspace/Projects/bridgemuse/src/browser/linux-controller-lock.ts';
import { PROVISIONED_PROFILE_LABEL } from '/home/admin/Workspace/Projects/bridgemuse/src/config/browser-profile-bindings.ts';
import { readTelegramConfig } from '/home/admin/Workspace/Projects/bridgemuse/src/config/telegram.ts';
import { splitText } from '/home/admin/Workspace/Projects/bridgemuse/src/features/messaging/text-delivery.ts';
import { bindMainChat, inspectMainChat, PromptNotDispatched, PromptRejectedBeforeInsert,
  SendBlockedBeforeClick, WorkspaceBlocked } from '/home/admin/Workspace/Projects/bridgemuse/src/muse/main-chat.ts';
import { observeMuse } from '/home/admin/Workspace/Projects/bridgemuse/src/muse/muse-session.ts';
import { generalNotifier, generalSender } from '/home/admin/Workspace/Projects/bridgemuse/src/telegram/delivery.ts';
import { classifyPollingFailure, pollTelegram } from '/home/admin/Workspace/Projects/bridgemuse/src/telegram/polling.ts';
import { serializeBrowserAccess } from './serialize-browser-access.mjs';

const require = createRequire('/home/admin/Workspace/Projects/bridgemuse/package.json');
const { Api } = require('grammy');
const { AbortController } = require('abort-controller');
const controller = new AbortController();
const stop = () => controller.abort();
const { signal } = controller;
const deadline = setTimeout(stop, 30 * 60_000);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
const agent = new Agent({ family: 4, keepAlive: true });
let stage = 'configuration';
let observerFailure;
const useBrowser = serializeBrowserAccess();

async function readTexts(session, workspace, epoch) {
  const check = await session.recheckReadyPage(workspace, 'read');
  if (check.status !== 'ready') throw new WorkspaceBlocked(check.reason, 'Read guard blocked');
  const texts = await workspace.page.evaluate(expectedEpoch => {
    if (window.top !== window || location.origin !== 'https://muse.ai' || location.pathname !== '/' ||
        !['', '?aymh_complete=1'].includes(location.search) || location.hash || performance.timeOrigin !== expectedEpoch) return;
    return [...document.querySelectorAll('[data-message-role="assistant"],[data-message-role="user"]')]
      .filter(row => !row.closest('aside,nav,[role="menu"],[role="status"]') && row.getClientRects().length)
      .map(row => {
        const body = row.querySelector('[data-hatch-assistant-message-body]') ?? row;
        const blocks = [...body.querySelectorAll('[data-hatch-markdown-streaming],[data-hatch-plain-text]')];
        const text = (blocks.length ? blocks.map(block => block.innerText).join('\n') : body.innerText).trim();
        return { assistant: row.dataset.messageRole === 'assistant', text };
      });
  }, epoch);
  if (!texts || (check.isCurrent && !await check.isCurrent())) throw new Error('Workspace changed');
  return texts;
}

async function relayReplies(session, workspace, epoch, previous, send) {
  let delivered = previous.map(() => undefined);
  while (!signal.aborted) {
    await delay(800);
    const texts = await useBrowser(() => signal.aborted ? undefined : readTexts(session, workspace, epoch));
    if (!texts || signal.aborted) return;
    const aligned = alignTexts(previous, delivered, texts);
    if (!aligned) continue;
    delivered = aligned.delivered;
    for (const [index, { assistant, text }] of texts.entries()) {
      if (!assistant || !text || !aligned.changed[index] || signal.aborted) continue;
      const parts = splitText(text);
      if (!parts.length) continue;
      const sent = delivered[index] ?? [];
      for (const [partIndex, part] of parts.entries()) {
        const old = sent[partIndex];
        if (old?.text === part) continue;
        const receipt = await send(part, old ? { kind: 'edit', messageId: old.receipt } : undefined);
        sent[partIndex] = { text: part, receipt };
      }
      delivered[index] = sent;
      console.log(`telegram: ${text.length} characters, ${parts.length} part(s) confirmed`);
    }
    previous = texts;
  }
}

// Older history can load above the chat after a wake. Compare from the last
// known text, never from the first visible row. Only edit replies sent here.
function alignTexts(previous, delivered, current) {
  const same = (left, right) => left?.assistant === right?.assistant && left?.text === right?.text;
  const matched = current.map(() => undefined);
  const changed = current.map(() => false);
  if (!previous.length) return { delivered: matched, changed: changed.fill(true) };
  let before = previous.length - 1;
  let after = -1;
  while (before >= 0) {
    const old = previous[before];
    let longest = 0;
    for (let position = 0; position < current.length; position++) {
      if (!old.text || !same(current[position], old)) continue;
      let length = 1;
      while (length <= before && length <= position && same(current[position - length], previous[before - length])) length++;
      if (length > longest) {
        longest = length;
        after = position;
      }
    }
    if (after >= 0) break;
    before--;
  }
  if (before < 0) return;
  let start = after + 1;
  for (let i = before; i >= 0 && after >= 0; i--, after--) {
    if (!same(previous[i], current[after])) break;
    matched[after] = delivered[i];
  }
  for (let i = before + 1; i < previous.length; i++, start++) {
    if (current[start]?.assistant !== previous[i].assistant) return;
    matched[start] = delivered[i];
    changed[start] = !!delivered[i] || !previous[i].text;
  }
  changed.fill(true, start);
  return { delivered: matched, changed };
}

async function dispatch(muse, text) {
  let mayHaveClicked = false;
  try {
    const prepared = await muse.prepare();
    if (!prepared.targetId || !prepared.baseline.documentEpoch || prepared.baseline.busy || signal.aborted) throw new Error();
    const chat = await prepared.wakeIfIdle(signal, step => console.log(`muse: ${step}`)) ?? prepared;
    if (signal.aborted || chat.targetId !== prepared.targetId || chat.baseline.documentEpoch !== prepared.baseline.documentEpoch) {
      throw new Error();
    }
    mayHaveClicked = true;
    await chat.submit(text, signal, undefined, step => {
      if (step === 'insert-guard') mayHaveClicked = false;
      if (step === 'send-guard') mayHaveClicked = true;
      console.log(`muse: ${step}`);
    });
    console.log(`muse: guarded-click-returned`);
  } catch (error) {
    const rejected = !mayHaveClicked || error instanceof PromptNotDispatched || error instanceof PromptRejectedBeforeInsert ||
      error instanceof SendBlockedBeforeClick;
    console.log(`muse: ${rejected ? 'not-dispatched' : 'unknown-outcome'}`);
    return rejected ? `Muse belum menerima pesan ini.` :
      `Pengiriman ke Muse belum terkonfirmasi.`;
  }
}

try {
  const { token, binding, ownerTelegramUserId } = readTelegramConfig();
  const api = new Api(token, { baseFetchConfig: { agent, redirect: 'error' } });
  stage = 'telegram-identity';
  const [bot, owner, webhook] = await Promise.all([
    api.getMe(signal), api.getChat(ownerTelegramUserId, signal), api.getWebhookInfo(signal),
  ]);
  if (bot.is_bot !== true || String(bot.id) !== binding.botId || owner.type !== 'private' ||
      String(owner.id) !== ownerTelegramUserId || webhook.url || webhook.pending_update_count !== 0) throw new Error();
  using lock = lockBridgeController();
  const { profileId } = binding;
  const control = createLinuxBrowserControl({ profileIds: [profileId],
    profileNames: new Map([[profileId, PROVISIONED_PROFILE_LABEL]]), allowProcessClose: false, allowRestart: true });
  const session = new BrowserSession({ bindings: [binding], processControl: control, observeMuse,
    alertOwner: async () => {}, allowRelaunch: false });
  try {
    stage = 'reconnect';
    if (!await control.reconnectIfOccupied()) throw new Error();
    const active = session.captureManualLoginGuard(profileId);
    const ready = await session.ensureExistingReady(profileId);
    if (ready.status !== 'ready' || !active()) throw new Error();
    const workspace = ready.page;
    const muse = bindMainChat(session, workspace, active, reason => console.log(`muse-send-guard: ${reason}`));
    stage = 'preflight';
    if (await muse.preflight() !== 'ready' || signal.aborted) throw new Error();
    const notify = generalNotifier({ sendMessage: (chatId, text) => api.sendMessage(chatId, text, undefined, signal) },
      ownerTelegramUserId);
    stage = 'live-poll';
    const { documentEpoch } = (await muse.prepare()).baseline;
    if (!documentEpoch) throw new Error('Missing document');
    const initial = await readTexts(session, workspace, documentEpoch);
    const destination = { kind: 'telegram', botId: binding.botId, chatId: ownerTelegramUserId, location: { kind: 'main' } };
    const sender = generalSender(api, binding.botId, ownerTelegramUserId);
    const observer = relayReplies(session, workspace, documentEpoch, initial,
      (text, change) => sender(destination, text, change)).catch(error => {
      if (!signal.aborted) observerFailure = error instanceof WorkspaceBlocked ? error.reason : 'observation-or-delivery';
    }).finally(stop);
    try {
      await pollTelegram(api, signal, async (update, isStartupBacklog) => {
        const message = update.message;
        if (isStartupBacklog || signal.aborted || message?.chat.type !== 'private' ||
            String(message.chat.id) !== ownerTelegramUserId || String(message.from?.id) !== ownerTelegramUserId ||
            message.from.is_bot !== false || !message.text?.trim()) return;
        console.log(`telegram: ${message.text.length} characters received`);
        const notice = await useBrowser(() => signal.aborted ? undefined : dispatch(muse, message.text));
        if (notice && !signal.aborted) await notify(notice);
      }, () => console.log('READY: private text relay, 30 minutes, no database.'));
    } finally {
      stop();
      await observer;
    }
  } finally {
    await control.disconnect();
  }
} catch (error) {
  if (!signal.aborted) console.log(`test-stopped: ${stage} ${classifyPollingFailure(error)}`);
} finally {
  clearTimeout(deadline);
  agent.destroy();
  console.log(`RESULT: ${observerFailure ?? 'stopped'}`);
  if (observerFailure) process.exitCode = 1;
}
