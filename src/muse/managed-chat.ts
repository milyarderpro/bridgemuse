import type { Page } from 'puppeteer-core';
import type { AccountBinding } from '../config/account-bindings.ts';
import { PROVISIONED_PROFILE_LABEL } from '../config/browser-profile-bindings.ts';
import { BrowserSession } from '../browser/browser-session.ts';
import { createLinuxBrowserControl } from '../browser/linux-browser-control.ts';
import type { WorkspaceStage } from '../browser/local-browser-platform.ts';
import { observeMuse } from './muse-session.ts';
import { prepareMainChat, type MainChat, type UiStatus } from './main-chat.ts';

export interface ManagedChat {
  prepare(): Promise<MainChat>;
  disconnect(): Promise<void>;
}

interface PreflightWorkspace extends ManagedChat {
  prepare(): Promise<MainChat>;
  prepare(preflight: true): Promise<UiStatus>;
}

export function createManagedChat(binding: Readonly<AccountBinding>, alertOwner: () => Promise<void>,
  reportStage?: (stage: WorkspaceStage) => void): PreflightWorkspace {
  const { profileId } = binding;
  const control = createLinuxBrowserControl({
    profileIds: [profileId], profileNames: new Map([[profileId, PROVISIONED_PROFILE_LABEL]]), reportStage,
  });
  const session = new BrowserSession<Page>({ bindings: [binding], processControl: control, observeMuse, alertOwner });
  let startup: Promise<void> | undefined;
  let prepareCheckedPage: (() => Promise<MainChat>) | undefined;
  function prepare(): Promise<MainChat>;
  function prepare(preflight: true): Promise<UiStatus>;
  async function prepare(preflight = false): Promise<MainChat | UiStatus> {
    startup ??= control.start();
    await startup;
    if (!preflight) return prepareCheckedPage ? prepareCheckedPage() : prepareMainChat(session, binding);
    const checked = await prepareMainChat(session, binding, true);
    if (checked.status === 'ready') prepareCheckedPage = checked.prepare;
    return checked.status;
  }
  return { prepare, disconnect: () => control.disconnect() };
}
