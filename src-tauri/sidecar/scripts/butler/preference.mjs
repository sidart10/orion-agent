#!/usr/bin/env node
/**
 * preference.mjs — Read/write user preferences
 *
 * Uses the dedicated user_preferences table (NOT memory_chunks).
 * Supports namespaced keys: tone.default, schedule.wakeTime, etc.
 *
 * Usage:
 *   node scripts/butler/preference.mjs --action get --format json
 *   node scripts/butler/preference.mjs --action set --key "tone.default" --value "direct" --format json
 *   node scripts/butler/preference.mjs --action get --key "tone.default" --format json
 *   node scripts/butler/preference.mjs --action delete --key "tone.default" --format json
 */
import { openDb } from './lib/db.mjs';
import { outputJson, outputError, parseArgs } from './lib/format.mjs';

const args = parseArgs(process.argv);
const action = args.action || 'get';

try {
  if (action === 'get') {
    const db = openDb();

    if (args.key) {
      const row = db
        .prepare('SELECT key, value, updated_at FROM user_preferences WHERE key = ?')
        .get(args.key);

      db.close();

      if (row) {
        outputJson({ key: row.key, value: row.value, updatedAt: row.updated_at });
      } else {
        outputJson({ key: args.key, value: null, exists: false });
      }
    } else {
      const rows = db
        .prepare('SELECT key, value, updated_at FROM user_preferences ORDER BY key')
        .all();

      db.close();

      outputJson({
        timestamp: new Date().toISOString(),
        count: rows.length,
        preferences: rows.map(r => ({
          key: r.key,
          value: r.value,
          updatedAt: r.updated_at,
        })),
      });
    }
  } else if (action === 'set') {
    if (!args.key || !args.value) {
      outputError('--key and --value are required for set action', 'INVALID_ARGS');
    }

    const db = openDb({ readOnly: false });
    db.prepare(
      `INSERT INTO user_preferences (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).run(args.key, args.value);
    db.close();

    outputJson({
      action: 'set',
      key: args.key,
      value: args.value,
      success: true,
    });
  } else if (action === 'delete') {
    if (!args.key) {
      outputError('--key is required for delete action', 'INVALID_ARGS');
    }

    const db = openDb({ readOnly: false });
    const result = db.prepare('DELETE FROM user_preferences WHERE key = ?').run(args.key);
    db.close();

    outputJson({
      action: 'delete',
      key: args.key,
      deleted: result.changes > 0,
    });
  } else {
    outputError(`Unknown action: ${action}. Use get, set, or delete.`, 'INVALID_ACTION');
  }
} catch (err) {
  outputError(err.message, 'PREFERENCE_ERROR');
}
