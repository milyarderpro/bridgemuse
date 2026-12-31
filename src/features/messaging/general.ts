import { randomUUID } from 'node:crypto';
import type { AccountAccess } from '../../config/account-access.ts';
import type { openBridgeStore } from '../../database/bridge-store.ts';
import type { GeneralText } from '../../telegram/general.ts';

export type BridgeStore = ReturnType<typeof openBridgeStore>;

export function admitGeneralText(store: BridgeStore, access: AccountAccess, input: GeneralText, holdForLogin = false) {
  const { principal } = input;
  if (principal.location.kind !== 'main') return;
  const binding = access.resolveTelegramBinding(principal.botId, principal.senderUserId, principal.chatType);
  if (!binding) return;
  const route = store.saveRoute(principal, {
    conversationId: randomUUID(), profileId: binding.profileId, title: 'General',
  });
  if (route.navigation.kind !== 'main' || route.profileId !== binding.profileId ||
      route.museAccountId !== binding.museAccountId) return;
  return store.admitGeneral(principal, { ...input, conversationId: route.conversationId }, holdForLogin);
}
