/**
 * CLI Database Helper
 *
 * Opens SQLite connections using the config file (NOT env vars).
 * Short-lived connections (open → query → close) avoid stale WAL reads.
 */

import { createRequire } from 'module';
import { getConfig } from './config.mjs';

const _require = createRequire(import.meta.url);

/**
 * Open a SQLite connection to the Orion database.
 * @param {boolean} readOnly - Open in read-only mode (default: true)
 * @returns {import('node:sqlite').DatabaseSync}
 */
export function openDb(readOnly = true) {
  const { dbPath } = getConfig();
  if (!dbPath) throw new Error('dbPath not set in CLI config');
  const { DatabaseSync } = _require('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly });
  // WAL mode + busy timeout required for concurrent access with Rust/cron
  // (matches pragmas set in handler.mjs for cron DB)
  if (!readOnly) {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA busy_timeout = 30000');
  }
  return db;
}
