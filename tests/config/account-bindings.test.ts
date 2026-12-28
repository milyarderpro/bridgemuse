import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateAccountBindings } from '../../src/config/account-bindings.ts';

const firstBinding = { botId: 'bot', museAccountId: 'account', profileId: 'profile' };
const secondBinding = { botId: 'account', museAccountId: 'profile', profileId: 'bot' };

test('trims each identifier and allows the same value in different columns', () => {
  const paddedBinding = { botId: ' bot ', museAccountId: '\taccount ', profileId: ' profile\n' };

  assert.deepEqual(validateAccountBindings([paddedBinding, secondBinding]), [firstBinding, secondBinding]);
  assert.equal(paddedBinding.botId, ' bot ');
});

test('rejects empty lists and malformed list entries', () => {
  for (const input of [undefined, null, '', firstBinding, [], [null], [[]], ['binding'], new Array(1)]) {
    assert.throws(() => validateAccountBindings(input), /account binding/i);
  }
});

test('rejects properties outside the account binding schema', () => {
  assert.throws(() => validateAccountBindings([{ ...firstBinding, unexpected: true }]), /account binding/i);
});

for (const field of ['botId', 'museAccountId', 'profileId'] as const) {
  test(`requires a non-empty string for ${field}`, () => {
    const incompleteBinding: Partial<typeof firstBinding> = { ...firstBinding };
    delete incompleteBinding[field];
    assert.throws(() => validateAccountBindings([incompleteBinding]), new RegExp(field));

    for (const value of [null, 123, '', ' \t\n ']) {
      assert.throws(() => validateAccountBindings([{ ...firstBinding, [field]: value }]), new RegExp(field));
    }
  });

  test(`rejects duplicate ${field} values before and after trimming`, () => {
    for (const value of [firstBinding[field], ` ${firstBinding[field]} `]) {
      assert.throws(
        () => validateAccountBindings([firstBinding, { ...secondBinding, [field]: value }]),
        new RegExp(`duplicate ${field}`, 'i'),
      );
    }
  });
}
