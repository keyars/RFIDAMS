import * as SQLite from 'expo-sqlite';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { MIGRATIONS } from './schema';
import type { Db, SqlValue } from './types';

/**
 * Opens the encrypted database (SQLCipher). The key is made once from random bytes and kept only in the
 * device's secure store; it never appears in code, logs or uploads. Wiping the handheld deletes both.
 */
const FILE = 'rfidams.db';
const KEY_NAME = 'rfidams.dbkey.v1';

let opening: Promise<Db> | null = null;
let rawHandle: SQLite.SQLiteDatabase | null = null;

export function wrap(d: SQLite.SQLiteDatabase): Db {
  // Serialize top-level transactions on this single SQLCipher connection so concurrent
  // syncBranch / syncAssets / outbox / screen writes never collide with
  // "cannot start a transaction within a transaction" (NativeDatabase.execAsync rejected).
  let txChain: Promise<unknown> = Promise.resolve();
  const self: Db = {
    run: async (sql, params = []) => { await d.runAsync(sql, params as SQLite.SQLiteBindValue[]); },
    all: async <T,>(sql: string, params: SqlValue[] = []) => (await d.getAllAsync<T>(sql, params as SQLite.SQLiteBindValue[])) as T[],
    // One connection only: SQLCipher needs the key on every connection, and an "exclusive" transaction opens a new one.
    transaction: <T,>(fn: (tx: Db) => Promise<T>): Promise<T> => {
      const next = txChain.catch(() => {}).then(async () => {
        let out!: T;
        await d.withTransactionAsync(async () => {
          const inner: Db = { run: self.run, all: self.all, transaction: (f) => f(inner) };
          out = await fn(inner);
        });
        return out;
      });
      txChain = next;
      return next;
    },
  };
  return self;
}

async function dbKey(): Promise<string> {
  const have = await SecureStore.getItemAsync(KEY_NAME);
  if (have) return have;
  const bytes = await Crypto.getRandomBytesAsync(32);
  const key = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  await SecureStore.setItemAsync(KEY_NAME, key);
  return key;
}

/** Development only: while set, every screen reads this throwaway database instead of the real one (the example audit). */
let previewDb: Db | null = null;
export function setPreviewDb(db: Db | null) { if (!__DEV__) return; previewDb = db; }

export function openDb(): Promise<Db> {
  if (previewDb) return Promise.resolve(previewDb);
  opening ??= (async () => {
    try {
      const key = await dbKey();
      const raw = await SQLite.openDatabaseAsync(FILE);
      rawHandle = raw;
      await raw.execAsync(`PRAGMA key = "x'${key}'"`);
      await raw.execAsync('PRAGMA journal_mode = WAL');
      await raw.execAsync('PRAGMA synchronous = NORMAL');
      await raw.execAsync('PRAGMA temp_store = MEMORY');
      await raw.execAsync('PRAGMA cache_size = -8000');
      await raw.execAsync('PRAGMA busy_timeout = 5000');
      const db = wrap(raw);
      const have = (await db.all<{ user_version: number }>('PRAGMA user_version'))[0]?.user_version ?? 0;
      for (let v = have; v < MIGRATIONS.length; v++) {
        await db.transaction(async (tx) => {
          for (const stmt of MIGRATIONS[v]!) await tx.run(stmt);
        });
        await raw.execAsync(`PRAGMA user_version = ${v + 1}`);
      }
      return db;
    } catch (e) {
      opening = null;
      throw e;
    }
  })();
  return opening;
}

/** Part of wiping the handheld (S-07 E): closes and deletes the database file and its key. */
export async function eraseDb(): Promise<void> {
  try { await opening; } catch { /* nothing open */ }
  opening = null;
  try { await rawHandle?.closeAsync(); } catch { /* already closed */ }
  rawHandle = null;
  await SQLite.deleteDatabaseAsync(FILE).catch(() => {});
  await SecureStore.deleteItemAsync(KEY_NAME).catch(() => {});
}
