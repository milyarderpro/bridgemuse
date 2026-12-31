import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { Connection, type ConnectionTransport } from 'puppeteer-core';
import { clickVerifiedProxyRetry } from '../../src/browser/chromium-proxy-retry.ts';

const muse = 'https://muse.ai/';
const errorPage = 'chrome-error://chromewebdata/';
const proxyError = 'ERR_PROXY_CONNECTION_FAILED';

for (const mode of ['native', 'alias', 'foreign-main', 'unreachable-mismatch', 'real-page', 'child-frame',
  'tls', 'repost', 'form', 'wrong-button-url', 'wrong-handler', 'extra-target', 'stale-window', 'stale-loader',
  'stale-button', 'lost-click-reply']) {
  test(`Chromium CDP retry proof: ${mode}`, async () => {
    const destination = mode === 'alias' ? `${muse}?aymh_complete=1` :
      mode === 'foreign-main' ? `${muse}?unknown=1` : muse;
    const target = { targetId: 'page', type: 'page', title: '', url: destination, attached: true, canAccessOpener: false };
    const frame = { id: 'top', loaderId: 'original', url: errorPage,
      unreachableUrl: mode === 'unreachable-mismatch' ? `${muse}?aymh_complete=1` : destination };
    const code = mode === 'tls' ? 'ERR_CERT_AUTHORITY_INVALID' : proxyError;
    let clicks = 0;
    let attempts = 0;
    let clicksDispatched = 0;
    let frameReads = 0;
    let invoke: unknown;
    class Button {
      url = mode === 'wrong-button-url' ? `${muse}other` : destination;
      form = null;
      matches() { return false; }
      closest() { return null; }
      getClientRects() { return [{}]; }
      getAttribute() { return mode === 'wrong-handler' ? 'otherAction();' : 'reloadButtonClick(this.url);'; }
      click() { clicks++; }
    }
    const button = new Button();
    let currentButton = button;
    const document = {
      URL: mode === 'real-page' ? muse : errorPage,
      querySelector: () => mode === 'form' ? {} : null,
      querySelectorAll: (selector: string) => selector === '.error-code' ? [{ textContent: code }] : [currentButton],
    };
    const window = {
      get top() { return window; },
      loadTimeDataRaw: { errorCode: code, reloadButton: mode === 'repost' ? undefined : { reloadUrl: destination } },
      errorPageController: { reloadButtonClick() {} },
    };
    const transport: ConnectionTransport = {
      send(message) {
        const { method, id, sessionId, params } = JSON.parse(message);
        const reply = (result: unknown) => transport.onmessage?.(JSON.stringify({ id, sessionId, result }));
        switch (method) {
          case 'Target.attachToTarget':
            transport.onmessage?.(JSON.stringify({ method: 'Target.attachedToTarget',
              params: { sessionId: 'synthetic', targetInfo: target } }));
            return reply({ sessionId: 'synthetic' });
          case 'Page.getFrameTree':
            frameReads++;
            return reply({ frameTree: {
              frame: { ...frame, loaderId: mode === 'stale-loader' && frameReads > 1 ? 'replacement' : frame.loaderId },
              childFrames: mode === 'child-frame' ? [{ frame }] : undefined,
            } });
          case 'Runtime.evaluate':
            invoke = runInNewContext(params.expression, { window, document, location: { href: document.URL },
              HTMLButtonElement: Button, getComputedStyle: () => ({ visibility: 'visible' }) });
            return reply({ result: typeof invoke === 'function' ? { type: 'function', objectId: 'document-retry' } :
              { type: 'undefined' } });
          case 'Runtime.callFunctionOn': {
            assert.equal(attempts, 1);
            assert.equal(params.objectId, 'document-retry');
            clicksDispatched++;
            assert.equal(typeof invoke, 'function');
            if (mode === 'stale-button') currentButton = new Button();
            const value = typeof invoke === 'function' && invoke();
            if (mode === 'lost-click-reply') {
              return transport.onmessage?.(JSON.stringify({ id, sessionId, error: { message: 'Synthetic lost reply' } }));
            }
            return reply({ result: { value } });
          }
          case 'Runtime.releaseObject': return reply({});
          default: assert.fail(`Unexpected command ${method}`);
        }
      },
      close() {},
    };
    const connection = new Connection('synthetic', transport);
    try {
      const session = await connection.createSession(target);
      const result = clickVerifiedProxyRetry(session, destination, {
        async recheckInventory() { return mode !== 'extra-target'; },
        authorize: () => mode !== 'stale-window',
        markAttempted: () => { attempts++; },
      });
      const ready = mode === 'native' || mode === 'alias';
      if (mode === 'lost-click-reply') await assert.rejects(result, /Synthetic lost reply/);
      else assert.equal(await result, ready);
      assert.equal(clicks, ready || mode === 'lost-click-reply' ? 1 : 0);
      assert.equal(clicksDispatched, ready || ['lost-click-reply', 'stale-button'].includes(mode) ? 1 : 0);
      assert.equal(attempts, clicksDispatched);
    } finally {
      connection.dispose();
    }
  });
}
