import type { CDPSession } from 'puppeteer-core';
import { CHROMIUM_ERROR_URL, isExactMuseMainUrl } from './local-browser-platform.ts';

const CDP_PROOF_TIMEOUT = { timeout: 1_500 };

// Serialized into the main world of the SDK target. Keep the resulting function bound to
// this document: a new execution context must not inherit authorization for the old one.
export function bindNativeProxyRetry(url: string, errorUrl: string): (() => boolean) | undefined {
  function retryButton() {
    if (window.top !== window || location.href !== errorUrl || document.URL !== errorUrl ||
        document.querySelector('form')) return;

    // Chromium's net-error template supplies reloadButton/reloadUrl only for an offered
    // non-POST reload. A button label or .error-code alone cannot establish that contract.
    const data = 'loadTimeDataRaw' in window ? window.loadTimeDataRaw : undefined;
    if (!data || typeof data !== 'object' || !('errorCode' in data) ||
        data.errorCode !== 'ERR_PROXY_CONNECTION_FAILED' || !('reloadButton' in data)) return;
    const reload = data.reloadButton;
    if (!reload || typeof reload !== 'object' || !('reloadUrl' in reload) || reload.reloadUrl !== url) return;
    const controller = 'errorPageController' in window ? window.errorPageController : undefined;
    if (!controller || typeof controller !== 'object' || !('reloadButtonClick' in controller) ||
        typeof controller.reloadButtonClick !== 'function') return;

    const codes = document.querySelectorAll('.error-code');
    const buttons = document.querySelectorAll('#reload-button');
    const [button] = buttons;
    if (codes.length !== 1 || codes[0].textContent?.trim() !== 'ERR_PROXY_CONNECTION_FAILED' ||
        buttons.length !== 1 || !(button instanceof HTMLButtonElement) || button.form ||
        button.matches(':disabled') || button.closest('[hidden], [inert]') || !button.getClientRects().length ||
        getComputedStyle(button).visibility !== 'visible' || !('url' in button) || button.url !== url ||
        button.getAttribute('onclick') !== 'reloadButtonClick(this.url);') return;
    return button;
  }

  const originalDocument = document;
  const originalButton = retryButton();
  if (!originalButton) return;
  return () => {
    if (document !== originalDocument || retryButton() !== originalButton) return false;
    originalButton.click();
    return true;
  };
}

export async function clickVerifiedProxyRetry(session: CDPSession, url: string, proof: {
  recheckInventory(): Promise<boolean>;
  authorize(): boolean;
  markAttempted(): void;
}): Promise<boolean> {
  if (!isExactMuseMainUrl(url)) return false;

  async function readErrorFrame() {
    const { frameTree } = await session.send('Page.getFrameTree', undefined, CDP_PROOF_TIMEOUT);
    const { frame, childFrames } = frameTree;
    if (frame.id && frame.loaderId && frame.parentId === undefined && !childFrames?.length &&
        frame.url === CHROMIUM_ERROR_URL && !frame.urlFragment && frame.unreachableUrl === url) return frame;
  }

  const frame = await readErrorFrame();
  if (!frame) return false;
  const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
    expression: `(${bindNativeProxyRetry.toString()})(${JSON.stringify(url)}, ${JSON.stringify(CHROMIUM_ERROR_URL)})`,
  }, CDP_PROOF_TIMEOUT);
  const objectId = result.objectId;
  if (!objectId) return false;
  try {
    if (exceptionDetails || result.type !== 'function' || !await proof.recheckInventory()) return false;

    const current = await readErrorFrame();
    if (current?.id !== frame.id || current.loaderId !== frame.loaderId || !proof.authorize()) return false;
    // Consume the launch's allowance before dispatch. A lost reply is an uncertain click.
    proof.markAttempted();
    const clicked = await session.send('Runtime.callFunctionOn', {
      objectId, functionDeclaration: 'function () { return this(); }', returnByValue: true,
    }, CDP_PROOF_TIMEOUT);
    return !clicked.exceptionDetails && clicked.result.value === true;
  } finally {
    // Navigation can destroy the context and release the object before this command.
    await session.send('Runtime.releaseObject', { objectId }, CDP_PROOF_TIMEOUT).catch(() => {});
  }
}
