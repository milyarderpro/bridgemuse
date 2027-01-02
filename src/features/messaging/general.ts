import { randomUUID } from 'node:crypto';
import type { AccountAccess } from '../../config/account-access.ts';
import type { openBridgeStore } from '../../database/bridge-store.ts';
import type { TelegramPrincipal } from '../../database/conversation-routes.ts';
import type { GeneralText } from '../../telegram/general.ts';

export type BridgeStore = ReturnType<typeof openBridgeStore>;

function resolveGeneralRoute(store: BridgeStore, access: AccountAccess, principal: TelegramPrincipal) {
  if (principal.location.kind !== 'main') return;
  const binding = access.resolveTelegramBinding(principal.botId, principal.senderUserId, principal.chatType);
  if (!binding) return;
  const route = store.saveRoute(principal, {
    conversationId: randomUUID(), profileId: binding.profileId, title: 'General',
  });
  if (route.navigation.kind !== 'main' || route.profileId !== binding.profileId ||
      route.museAccountId !== binding.museAccountId) return;
  return route;
}

export function admitGeneralText(store: BridgeStore, access: AccountAccess, input: GeneralText, hold = false) {
  const route = resolveGeneralRoute(store, access, input.principal);
  if (route) return store.admitGeneral(input.principal, { ...input, conversationId: route.conversationId }, hold);
}

export function claimGeneralEdit(store: BridgeStore, access: AccountAccess, input: GeneralText) {
  const route = resolveGeneralRoute(store, access, input.principal);
  return route !== undefined && store.claimTelegramEdit(input.principal, route.conversationId, input.updateId);
}
