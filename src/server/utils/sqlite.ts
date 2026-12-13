import { DatabaseSync } from 'node:sqlite';

/**
 * Strictly read-only SQLite wrapper using Node.js built-in `node:sqlite`.
 *
 * Improvements over tokscale's bare `SQLITE_OPEN_READ_ONLY`:
 * 1. Sets a short busy timeout (`1000ms`) so live WAL-mode agent databases
 *    (Antigravity, OpenCode, Copilot, Hermes, OpenClaw) don't fail immediately
 *    with `SQLITE_BUSY` on Windows during concurrent writes.
 * 2. Enforces `PRAGMA query_only = ON` so no statement can ever mutate an
 *    active agent's database.
 * 3. Always closes cleanly in `finally` to prevent Windows file-handle locks.
 */
export function withReadOnlySqlite<T>(
  dbPath: string,
  fn: (db: DatabaseSync) => T,
): { ok: true; value: T } | { ok: false; error: string } {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, {
      readOnly: true,
      timeout: 1000,
    });
    try {
      db.exec('PRAGMA query_only = ON');
    } catch {
      // Some read-only mounts may ignore pragmas; connection is already readOnly.
    }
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
