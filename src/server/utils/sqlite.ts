import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

/** Idle DBs use immutable mode (no locks or sidecar creation). With committed WAL
 * frames use an ordinary read-only snapshot, never wait on a busy writer. */
export function withReadOnlySqlite<T>(
  dbPath: string,
  fn: (db: DatabaseSync) => T,
): { ok: true; value: T } | { ok: false; error: string } {
  let db: DatabaseSync | null = null;
  try {
    const wal = fs.statSync(dbPath + '-wal', {throwIfNoEntry:false});
    const live = wal && wal.size > 32;
    if (live && !fs.existsSync(dbPath + '-shm')) throw Error('Incomplete WAL snapshot');
    const uri = pathToFileURL(dbPath);
    uri.searchParams.set('mode', 'ro');
    if (!live) uri.searchParams.set('immutable', '1');
    db = new DatabaseSync(uri.href, {readOnly:true, timeout:0});
    db.exec('PRAGMA query_only = ON; PRAGMA temp_store = MEMORY');
    const value = fn(db);
    return { ok: true, value };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close failure
      }
    }
  }
}

export function sqliteTableExists(db: DatabaseSync, tableName: string): boolean {
  try {
    const row = db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .get(tableName) as { ok?: number } | undefined;
    return row?.ok === 1;
  } catch {
    return false;
  }
}
