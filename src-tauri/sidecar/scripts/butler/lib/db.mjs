/**
 * Shared database helper for butler runtime scripts.
 * Opens the Orion SQLite DB in read-only mode using node:sqlite.
 *
 * DB path resolution (same as Rust):
 *   macOS: ~/Library/Application Support/com.orionagent.app/orion.db
 *   Linux: ~/.local/share/com.orionagent.app/orion.db
 *   Or: ORION_DB_PATH env var override
 */
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { homedir, platform } from 'node:os';
import { existsSync } from 'node:fs';

export function getDbPath() {
  if (process.env.ORION_DB_PATH) return process.env.ORION_DB_PATH;
  const home = homedir();
  if (platform() === 'darwin') {
    return join(home, 'Library', 'Application Support', 'com.orionagent.app', 'orion.db');
  }
  return join(home, '.local', 'share', 'com.orionagent.app', 'orion.db');
}

export function openDb(options = {}) {
  const dbPath = getDbPath();
  if (!existsSync(dbPath)) {
    throw new Error(`Orion DB not found at: ${dbPath}`);
  }
  const db = new DatabaseSync(dbPath, { readOnly: options.readOnly ?? true });
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 30000'); // BUG-10 FIX: Match cron-service timeout
  return db;
}
