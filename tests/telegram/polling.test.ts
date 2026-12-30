import assert from 'node:assert/strict';
import test from 'node:test';
import { AbortController } from 'abort-controller';
import { HttpError } from 'grammy';
import { pollTelegram } from '../../src/telegram/polling.ts';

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
