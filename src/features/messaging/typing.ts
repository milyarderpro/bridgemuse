const TYPING_REFRESH_MS = 4_000;
const MAX_ACTIVITY_AGE_MS = 2_000;

/** The indicator owns no prompt or delivery claim. A slow request never overlaps another. */
export function trackTyping(send: (signal: AbortSignal) => Promise<unknown>, signal: AbortSignal, report: (code: string) => void) {
  let active = false;
  let disposed = false;
  let observedAt = 0;
  let timer: NodeJS.Timeout | undefined;
  let request: AbortController | undefined;

  function refresh() {
    timer = undefined;
    if (!active || signal.aborted || request || performance.now() - observedAt > MAX_ACTIVITY_AGE_MS) return;
    const started = performance.now();
    const controller = new AbortController();
    request = controller;
    const timeout = setTimeout(() => controller.abort(), TYPING_REFRESH_MS - 100).unref();
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) return send(controller.signal);
    }).catch(() => {
      if (active && !signal.aborted) report('messaging: typing unavailable');
    }).finally(() => {
      clearTimeout(timeout);
      request = undefined;
      if (active && !signal.aborted) {
        timer = setTimeout(refresh, Math.max(0, TYPING_REFRESH_MS - (performance.now() - started))).unref();
      }
    });
  }

  function setActive(next: boolean) {
    if (next && (signal.aborted || disposed)) return;
    if (next) observedAt = performance.now();
    if (next === active) {
      if (next && !timer && !request) refresh();
      return;
    }
    active = next;
    clearTimeout(timer);
    timer = undefined;
    if (next) refresh();
    else request?.abort();
  }

  const stop = () => setActive(false);
  signal.addEventListener('abort', stop, { once: true });
  return { setActive, [Symbol.dispose]() { disposed = true; signal.removeEventListener('abort', stop); stop(); } };
}
