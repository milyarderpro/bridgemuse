import type { Page } from 'puppeteer-core';
import type { AccountBinding } from '../config/account-bindings.ts';
import { PROVISIONED_PROFILE_LABEL } from '../config/browser-profile-bindings.ts';
import { BrowserSession } from '../browser/browser-session.ts';
import { createLinuxBrowserControl } from '../browser/linux-browser-control.ts';
import { observeMuse } from './muse-session.ts';
import { prepareMainChat, type MainChat } from './main-chat.ts';

export interface ManagedChat {
  prepare(): Promise<MainChat>;
  disconnect(): Promise<void>;
}

export function createManagedChat(binding: Readonly<AccountBinding>, alertOwner: () => Promise<void>): ManagedChat {
  const { profileId } = binding;
  const control = createLinuxBrowserControl({
    profileIds: [profileId], profileNames: new Map([[profileId, PROVISIONED_PROFILE_LABEL]]),
  });
  const session = new BrowserSession<Page>({ bindings: [binding], processControl: control, observeMuse, alertOwner });
  let startup: Promise<void> | undefined;
  return {
    async prepare() {
      startup ??= control.start();
      await startup;
      return prepareMainChat(session, binding);
    },
    disconnect: () => control.disconnect(),
  };
}
