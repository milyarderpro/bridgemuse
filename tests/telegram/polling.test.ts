import assert from 'node:assert/strict';
import test from 'node:test';
import { AbortController } from 'abort-controller';
import { GrammyError, HttpError } from 'grammy';
import { classifyPollingFailure, pollTelegram } from '../../src/telegram/polling.ts';

test('polling validates the entire response before receiving any update or acknowledging it', async () => {
  for (const startup of [true, false]) {
    for (const response of [null, {}, [{ update_id: 7 }, {}], [{ update_id: 7 }, null],
      [{ update_id: 7 }, { update_id: 8.5 }], [{ update_id: 7 }, { update_id: -1 }],
      [{ update_id: 7 }, { update_id: Number.MAX_SAFE_INTEGER }]]) {
      const offsets: number[] = [];
      const stop = new AbortController();
      await assert.rejects(pollTelegram({
        async getMe() { return assert.fail('Unexpected identity check'); },
        async sendMessage() { return assert.fail('Unexpected send'); },
        async getUpdates(options) {
          offsets.push(options?.offset ?? -1);
          if (offsets.length > (startup ? 1 : 2)) { stop.abort(); return []; }
          if (!startup && offsets.length === 1) return [];
          // Deliberately violate the statically typed API at the transport boundary.
          return JSON.parse(JSON.stringify(response));
        },
      }, stop.signal, async () => assert.fail('Even the valid prefix must not be received')),
      error => classifyPollingFailure(error) === 'invalid-update-batch');
      assert.deepEqual(offsets, startup ? [0] : [0, 0]);
    }
  }
});

test('a valid batch is handled in supplied order with a safe offset after all decisions', async () => {
  const stop = new AbortController();
  const lastIdWithSuccessor = Number.MAX_SAFE_INTEGER - 1;
  const received: number[] = [];
  const offsets: number[] = [];
  await pollTelegram({
    async getMe() { return assert.fail('Unexpected identity check'); },
    async sendMessage() { return assert.fail('Unexpected send'); },
    async getUpdates(options) {
      offsets.push(options?.offset ?? -1);
      if (offsets.length === 1) return [{ update_id: lastIdWithSuccessor }, { update_id: 4 }, { update_id: 4 }];
      stop.abort();
      return [];
    },
  }, stop.signal, async update => { received.push(update.update_id); });
  assert.deepEqual(received, [lastIdWithSuccessor, 4, 4]);
  assert.deepEqual(offsets, [0, Number.MAX_SAFE_INTEGER]);
});

test('startup catch-up is bounded and leaves the excess batch unacknowledged', async () => {
  const offsets: number[] = [];
  const received: number[] = [];
  await assert.rejects(pollTelegram({
    async getMe() { return assert.fail('Unexpected identity check'); },
    async sendMessage() { return assert.fail('Unexpected send'); },
    async getUpdates(options) {
      assert.equal(options?.timeout, 0);
      assert.equal(options?.limit, 10);
      offsets.push(options.offset ?? -1);
      return [{ update_id: offsets.length }];
    },
  }, new AbortController().signal, async (update, startup) => {
    assert.equal(startup, true);
    received.push(update.update_id);
  }), error => classifyPollingFailure(error) === 'startup-backlog-remaining');
  assert.deepEqual(offsets, [0, 2, 3, 4, 5]);
  assert.deepEqual(received, [1, 2, 3, 4]);
});

test('polling keeps its persisted offset through bounded transport retries', async () => {
  const stop = new AbortController();
  const offsets: number[] = [];
  const received: number[] = [];
  const error = new HttpError('Synthetic connection loss', new Error('Synthetic transport'));
  await assert.rejects(pollTelegram({
    async getMe() { throw new Error('Unexpected identity check'); },
    async sendMessage() { throw new Error('Unexpected send'); },
    async getUpdates(options) {
      offsets.push(options?.offset ?? -1);
      if (offsets.length === 1) return [{ update_id: 7 }];
      throw error;
    },
  }, stop.signal, async update => { received.push(update.update_id); }), failure => failure === error);
  assert.deepEqual(offsets, [0, 8, 8, 8]);
  assert.deepEqual(received, [7]);
});

function pollingError(code: number, retryAfter?: number) {
  return new GrammyError('Synthetic API error', { ok: false, error_code: code, description: 'Synthetic error',
    parameters: retryAfter === undefined ? {} : { retry_after: retryAfter } }, 'getUpdates', {});
}

test('one poller recovers a 5xx and 429 using the same offset, then resets its retry budget', { timeout: 5000 }, async () => {
  const stop = new AbortController();
  const offsets: number[] = [];
  const attemptTimes: number[] = [];
  const received: number[] = [];
  const result = pollTelegram({
    async getMe() { return assert.fail('Unexpected identity check'); },
    async sendMessage() { return assert.fail('Unexpected send'); },
    async getUpdates(options) {
      offsets.push(options?.offset ?? -1);
      attemptTimes.push(performance.now());
      switch (offsets.length) {
        case 1: return [{ update_id: 7 }];
        case 2: throw pollingError(502);
        case 3: throw pollingError(429, 1);
        case 4: return [{ update_id: 8 }];
        case 5: throw new HttpError('Synthetic transport', new Error('lost connection'));
        default: stop.abort(); return [];
      }
    },
  }, stop.signal, async update => { received.push(update.update_id); });
  await result;
  assert.deepEqual(offsets, [0, 8, 8, 8, 9, 9]);
  assert.ok(attemptTimes[3] - attemptTimes[2] >= 990);
  assert.deepEqual(received, [7, 8]);
});

test('polling stops on a conflict or excessive retry_after, and an in-budget wait can be cancelled', async () => {
  for (const [error, cancel] of [[pollingError(409), false], [pollingError(429, 31), false],
    [pollingError(429, 30), true]] as const) {
    const stop = new AbortController();
    let attempts = 0;
    const result = pollTelegram({
      async getMe() { return assert.fail('Unexpected identity check'); },
      async sendMessage() { return assert.fail('Unexpected send'); },
      async getUpdates() {
        attempts++;
        if (cancel) setImmediate(() => stop.abort());
        throw error;
      },
    }, stop.signal, async () => assert.fail('Unexpected update'));
    if (cancel) await result;
    else await assert.rejects(result, failure => failure === error);
    assert.equal(attempts, 1);
  }
});
