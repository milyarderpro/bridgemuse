import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { trackTyping } from '../../../src/features/messaging/typing.ts';

test('typing refreshes during active text, stops on inactivity and aborts an in-flight action', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stopped = new AbortController();
  const requests: AbortSignal[] = [];
  const errors: string[] = [];
  using indicator = trackTyping(async signal => {
    requests.push(signal);
    if (requests.length === 1) throw new Error('Synthetic transport failure');
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  }, stopped.signal, error => errors.push(error));
  indicator.setActive(true);
  await setImmediate();
  assert.equal(requests.length, 1);
  assert.deepEqual(errors, ['messaging: typing unavailable']);
  t.mock.timers.tick(4_000);
  await setImmediate();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].aborted, false);
  indicator.setActive(false);
  await setImmediate();
  assert.equal(requests[1].aborted, true);
  t.mock.timers.tick(8_000);
  await setImmediate();
  assert.equal(requests.length, 2);
  indicator.setActive(true);
  await setImmediate();
  assert.equal(requests.length, 3);
  stopped.abort();
  assert.equal(requests[2].aborted, true);
  t.mock.timers.tick(8_000);
  await setImmediate();
  assert.equal(requests.length, 3);
});
