import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openBridgeStore } from '../../src/database/bridge-store.ts';
import { databaseFile, trustedAccess } from './fixtures.ts';

test('requires trusted policy and refuses a newer schema without changing its version', (context) => {
  const path = databaseFile(context);
  assert.throws(() => Reflect.apply(openBridgeStore, undefined, [path]), /Trusted account access/);
  using store = openBridgeStore(path, trustedAccess());
  store.close();
  const database = new DatabaseSync(path);
  try {
    const row = database.prepare('PRAGMA user_version').get();
    assert.ok(typeof row?.user_version === 'number' && row.user_version > 0);
    const newerVersion = row.user_version + 1;
    database.exec(`PRAGMA user_version = ${newerVersion}`);
    assert.throws(() => openBridgeStore(path, trustedAccess()), /Unsupported database schema version/);
    assert.equal(database.prepare('PRAGMA user_version').get()?.user_version, newerVersion);
  } finally {
    database.close();
  }
});
