import type { DatabaseSync } from 'node:sqlite';
import type { AccountAccess } from '../config/account-access.ts';
import { conflict, denied, isIdentifier, nullableText, requireId, text, transaction, type Row } from './sqlite.ts';

export type TelegramLocation = { kind: 'main' } | { kind: 'topic'; telegramTopicId: string };

/** Use identities from authenticated adapters, never from user payloads. */
export interface TelegramPrincipal {
  kind: 'telegram';
  botId: string;
  chatId: string;
  senderUserId: string;
  chatType: string;
  location: TelegramLocation;
}

export interface AgentPrincipal {
  kind: 'agent';
  agentId: string;
}

export type Principal = TelegramPrincipal | AgentPrincipal;

export type Navigation = { kind: 'main' } | { kind: 'side'; binding: 'pending' }
  | { kind: 'side'; binding: 'permanent'; museThreadId: string };

export interface ConversationRoute {
  conversationId: string;
  profileId: string;
  museAccountId: string;
  navigation: Navigation;
  title: string;
}

interface NewRoute {
  conversationId: string;
  profileId: string;
  title: string;
}

function positiveTelegramId(value: unknown): value is string {
  return isIdentifier(value) && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));
}

function resolveTelegram(access: AccountAccess, principal: TelegramPrincipal) {
  const { botId, chatId, senderUserId, chatType, location } = principal;
  if (!isIdentifier(botId) || !positiveTelegramId(chatId) || chatId !== senderUserId || chatType !== 'private') denied();
  if (location?.kind !== 'main' && location?.kind !== 'topic') denied();
  if (location.kind === 'main' && 'telegramTopicId' in location) denied();
  const topicId = location.kind === 'topic' ? location.telegramTopicId : null;
  if (location.kind === 'topic' && !positiveTelegramId(topicId)) denied();

  const binding = access.resolveTelegramBinding(botId, senderUserId, chatType);
  if (!binding || binding.botId !== botId || !isIdentifier(binding.profileId) || !isIdentifier(binding.museAccountId)) denied();
  return { ...binding, topicId };
}

function readRoute(row: Row): ConversationRoute {
  const threadId = nullableText(row, 'thread_id');
  let navigation: Navigation = { kind: 'side', binding: 'pending' };
  if (row.location === 'main') navigation = { kind: 'main' };
  else if (threadId !== null) navigation = { kind: 'side', binding: 'permanent', museThreadId: threadId };
  return {
    conversationId: text(row, 'conversation_id'), profileId: text(row, 'profile_id'),
    museAccountId: text(row, 'muse_account_id'), title: text(row, 'title'), navigation,
  };
}

export function conversationRoutes(database: DatabaseSync, access: AccountAccess) {
  const selectById = database.prepare('SELECT * FROM conversations WHERE conversation_id = ?');
  const selectTelegram = database.prepare(`SELECT * FROM conversations
    WHERE bot_id = ? AND chat_id = ? AND location = ? AND topic_id IS ?`);

  function authorizeRoute(principal: Principal, profileId: string) {
    if (!isIdentifier(profileId)) denied();
    if (principal?.kind === 'telegram') {
      const binding = resolveTelegram(access, principal);
      if (binding.profileId !== profileId) denied();
      return {
        ownerId: principal.senderUserId, botId: principal.botId, chatId: principal.chatId,
        location: principal.location.kind, topicId: binding.topicId, museAccountId: binding.museAccountId,
      };
    }
    if (principal?.kind !== 'agent' || !isIdentifier(principal.agentId)) denied();
    const profile = access.resolveAgentProfile(principal.agentId, profileId);
    if (!profile || profile.profileId !== profileId || !isIdentifier(profile.museAccountId)) denied();
    return {
      ownerId: principal.agentId, botId: null, chatId: null,
      location: 'agent-side', topicId: null, museAccountId: profile.museAccountId,
    };
  }

  function authorizeRow(principal: Principal, row: Row): ConversationRoute {
    if (principal?.kind !== row.owner_kind) denied();
    const identity = authorizeRoute(principal, text(row, 'profile_id'));
    const matches = row.owner_id === identity.ownerId && row.bot_id === identity.botId && row.chat_id === identity.chatId
      && row.location === identity.location && row.topic_id === identity.topicId && row.muse_account_id === identity.museAccountId;
    if (!matches) denied();
    return readRoute(row);
  }

  function getRoute(principal: Principal, conversationId: string): ConversationRoute {
    requireId(conversationId);
    const row = selectById.get(conversationId);
    if (!row) denied();
    return authorizeRow(principal, row);
  }

  function findTelegramRoute(principal: TelegramPrincipal): ConversationRoute | undefined {
    if (principal?.kind !== 'telegram') denied();
    const { topicId } = resolveTelegram(access, principal);
    const row = selectTelegram.get(principal.botId, principal.chatId, principal.location.kind, topicId);
    return row ? authorizeRow(principal, row) : undefined;
  }

  /** Lists only routes belonging to the authorized bot and private chat, including pending topics. */
  function listTelegramSideRoutes(principal: TelegramPrincipal): ConversationRoute[] {
    if (principal?.kind !== 'telegram') denied();
    const binding = resolveTelegram(access, principal);
    return database.prepare(`SELECT * FROM conversations WHERE owner_kind = 'telegram' AND owner_id = ?
      AND bot_id = ? AND chat_id = ? AND profile_id = ? AND muse_account_id = ? AND location = 'topic' ORDER BY rowid`)
      .all(principal.senderUserId, principal.botId, principal.chatId, binding.profileId, binding.museAccountId).map(readRoute);
  }

  function saveRoute(principal: Principal, input: NewRoute): ConversationRoute {
    const { conversationId, profileId, title } = input;
    const identity = authorizeRoute(principal, profileId);
    requireId(conversationId);
    if (typeof title !== 'string') throw new Error('Invalid conversation title');
    return transaction(database, () => {
      const existing = selectById.get(conversationId);
      if (existing) {
        const route = authorizeRow(principal, existing);
        if (route.profileId !== profileId) conflict();
        return route;
      }
      if (principal.kind === 'telegram') {
        const paired = findTelegramRoute(principal);
        if (paired) return paired;
      }
      const inserted = database.prepare(`INSERT INTO conversations
        (conversation_id, profile_id, muse_account_id, owner_kind, owner_id, bot_id, chat_id, location, topic_id, title)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(conversationId, profileId,
        identity.museAccountId, principal.kind, identity.ownerId, identity.botId, identity.chatId,
        identity.location, identity.topicId, title);
      if (inserted.changes !== 1) conflict();
      return getRoute(principal, conversationId);
    });
  }

  /** Call only after verifying a native side thread belongs to this conversation. */
  function bindThread(principal: Principal, conversationId: string, museThreadId: string): ConversationRoute {
    requireId(museThreadId);
    return transaction(database, () => {
      const route = getRoute(principal, conversationId);
      if (route.navigation.kind !== 'side') conflict();
      if (route.navigation.binding === 'permanent') {
        if (route.navigation.museThreadId !== museThreadId) conflict();
        return route;
      }
      const occupied = database.prepare('SELECT 1 FROM conversations WHERE muse_account_id = ? AND thread_id = ?')
        .get(route.museAccountId, museThreadId);
      if (occupied) conflict();
      database.prepare('UPDATE conversations SET thread_id = ? WHERE conversation_id = ?').run(museThreadId, conversationId);
      return getRoute(principal, conversationId);
    });
  }

  return { saveRoute, findTelegramRoute, listTelegramSideRoutes, getRoute, bindThread };
}
