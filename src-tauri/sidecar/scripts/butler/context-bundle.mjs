#!/usr/bin/env node
/**
 * context-bundle.mjs — Unified context snapshot for Orion
 *
 * Gathers PARA state, recent memory entries, and recent sessions into a single
 * JSON bundle. Agents call this via Bash to get full awareness without burning
 * tokens on multi-step lookups.
 *
 * Usage:
 *   node scripts/butler/context-bundle.mjs --format json
 *   node scripts/butler/context-bundle.mjs --format json --verbose
 *   node scripts/butler/context-bundle.mjs --format json --section memory
 *   node scripts/butler/context-bundle.mjs --format json --section para
 */
import { openDb, getDbPath } from './lib/db.mjs';
import { getParaSnapshot } from './lib/para.mjs';
import { outputJson, outputError, parseArgs } from './lib/format.mjs';

const args = parseArgs(process.argv);
const section = args.section || 'all';

try {
  const result = { timestamp: new Date().toISOString() };

  // PARA snapshot (filesystem)
  if (section === 'all' || section === 'para') {
    result.para = getParaSnapshot();
  }

  // Memory + Sessions (SQLite)
  if (section === 'all' || section === 'memory' || section === 'sessions') {
    let db;
    try {
      db = openDb();

      if (section === 'all' || section === 'memory') {
        const recentLearnings = db
          .prepare(
            `SELECT text, memory_type, created_at FROM memory_chunks
             WHERE source = 'learning'
             ORDER BY created_at DESC LIMIT 10`
          )
          .all();

        const recentPreferences = db
          .prepare(
            `SELECT key, value, updated_at FROM user_preferences ORDER BY updated_at DESC`
          )
          .all();

        result.memory = {
          recentLearnings: recentLearnings.map(r => ({
            text: r.text,
            type: r.memory_type,
            createdAt: r.created_at,
          })),
          recentPreferences: recentPreferences.map(r => ({
            key: r.key,
            value: r.value,
            updatedAt: r.updated_at,
          })),
        };
      }

      if (section === 'all' || section === 'sessions') {
        const recentSessions = db
          .prepare(
            `SELECT si.id, si.conversation_id, si.type, si.display_name, si.last_active,
                    c.message_count
             FROM session_index si
             LEFT JOIN conversations c ON c.id = si.conversation_id
             WHERE si.is_active = 1
             ORDER BY si.last_active DESC
             LIMIT 5`
          )
          .all();

        result.sessions = {
          recent: recentSessions.map(s => ({
            id: s.conversation_id,
            title: s.display_name,
            type: s.type,
            lastActive: s.last_active,
            messageCount: s.message_count || 0,
          })),
        };
      }

      db.close();
    } catch (dbErr) {
      // DB unavailable — return partial data
      if (section === 'all' || section === 'memory') {
        result.memory = { error: dbErr.message, recentLearnings: [], recentPreferences: [] };
      }
      if (section === 'all' || section === 'sessions') {
        result.sessions = { error: dbErr.message, recent: [] };
      }
    }
  }

  outputJson(result);
} catch (err) {
  outputError(err.message, 'CONTEXT_BUNDLE_ERROR');
}
