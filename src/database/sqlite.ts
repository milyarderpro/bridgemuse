import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';

export type Row = Record<string, SQLOutputValue>;

export function transaction<Result>(database: DatabaseSync, operation: () => Result): Result {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    // Some SQLite errors roll back the transaction themselves.
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}

export function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);
}

export function requireId(value: unknown): asserts value is string {
  if (!isIdentifier(value)) throw new Error('Invalid record identifier');
}

export function requireInteger(value: unknown, minimum: number): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new Error('Invalid record number');
  }
}

export function denied(): never {
  throw new Error('Record unavailable or access denied');
}

export function conflict(): never {
  throw new Error('Stored record conflicts with operation');
}

export function text(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== 'string') throw new Error('Invalid database text column');
  return value;
}

export function nullableText(row: Row, column: string): string | null {
  return row[column] === null ? null : text(row, column);
}

export function integer(row: Row, column: string): number {
  const value = row[column];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error('Invalid database integer column');
  return value;
}
