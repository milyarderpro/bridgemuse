import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { transaction } from '../../src/database/sqlite.ts';
import { databaseFile } from './fixtures.ts';

test('preserves the original SQLite failure when INSERT OR ROLLBACK already ended the transaction', (context) => {
  using database = new DatabaseSync(databaseFile(context));
  database.exec('CREATE TABLE items (id INTEGER PRIMARY KEY) STRICT');
  assert.throws(() => transaction(database, () => {
    database.exec('INSERT INTO items VALUES (1)');
    database.exec('INSERT OR ROLLBACK INTO items VALUES (1)');
  }), /UNIQUE constraint failed: items.id/);
  assert.equal(database.isTransaction, false);
  assert.equal(database.prepare('SELECT 1 FROM items').get(), undefined);
});
