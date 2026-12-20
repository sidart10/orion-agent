/**
 * Memory context functions for the para-context-hook.
 *
 * Handles FTS5-based memory recall, user preferences, async enrichment
 * reading, and first-turn vector recall. Uses node:sqlite via createRequire
 * for ESM compat.
 */

import { readFileSync } from 'fs';
import { join, basename } from 'path';
import { createRequire } from 'module';
import { getOrionHome } from '../../lib/paths.mjs';

// createRequire enables loading node:sqlite (CJS-only) from ESM context
const _require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// Memory Stopwords (separate from PARA STOPWORDS — tuned for recall queries)
// ---------------------------------------------------------------------------

const MEMORY_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'are', 'was', 'were',
  'been', 'has', 'have', 'had', 'not', 'but', 'all', 'can', 'will', 'would',
  'could', 'should', 'into', 'about', 'over', 'after', 'before', 'between',
  'under', 'again', 'then', 'than', 'your', 'they', 'what', 'when', 'where',
  'which', 'while', 'also', 'just', 'like', 'more', 'some', 'only', 'other',
  'each', 'them', 'these', 'those', 'does', 'doing', 'during', 'here', 'there',
  'please', 'help', 'want', 'need', 'make', 'know', 'think', 'look', 'tell',
  'give', 'find', 'show', 'how', 'who', 'whom', 'why', 'every', 'both',
  'few', 'many', 'much', 'most', 'own', 'same', 'such', 'may', 'might',
  'shall', 'her', 'his', 'its', 'our', 'you',
]);

// ---------------------------------------------------------------------------
// Keyword extraction
// ---------------------------------------------------------------------------

/**
 * Extract keywords from a user prompt for FTS5 memory search.
 * Handles punctuation splitting, deduplication, and stopword filtering.
 * @param {string} prompt
 * @returns {string[]}
 */
export function extractMemoryKeywords(prompt) {
  if (!prompt || typeof prompt !== 'string') return [];

  const words = prompt
    .toLowerCase()
    .split(/[\s,.:;!?()\[\]{}"'`\-\/\\]+/)
    .filter(w => w.length >= 3 && !MEMORY_STOPWORDS.has(w));

  return [...new Set(words)].slice(0, 8);
}

// ---------------------------------------------------------------------------
// Database access
// ---------------------------------------------------------------------------

/**
 * Open a read-only DatabaseSync connection to the memory DB.
 * Returns null if ORION_DB_PATH is not set or node:sqlite unavailable.
 * @returns {object|null}
 */
export function openMemoryDb() {
  const dbPath = process.env.ORION_DB_PATH;
  if (!dbPath) return null;
  try {
    const { DatabaseSync } = _require('node:sqlite');
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Memory context (FTS5 + entity boosting + recency)
// ---------------------------------------------------------------------------

// Internal: minimum prompt length for vector recall (short prompts not worth the latency)
const VECTOR_RECALL_MIN_PROMPT_LENGTH = 30;
// Internal: timeout for vector recall IPC (must be well under 2s hook timeout)
const VECTOR_RECALL_TIMEOUT_MS = 800;

/**
 * Run FTS5 query against the memory index and return structured results.
 * Pure synchronous function — no vector recall, no async.
 *
 * @param {string} prompt - User message text
 * @param {string|null} activeProjectDir - Active project directory for entity-scoped boosting
 * @returns {{ ftsLines: string[], ftsContentKeys: Set<string> } | string | null}
 *   - Object with ftsLines + dedup keys when FTS finds results
 *   - String when returning an onboarding hint (empty DB)
 *   - null when no results or no DB
 */
function runFtsQuery(prompt, activeProjectDir) {
  const db = openMemoryDb();
  if (!db) return null;

  try {
    // Check if memory_fts table exists
    const ftsCheck = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='memory_fts'"
    ).get();
    if (!ftsCheck) {
      const chunksCheck = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='memory_chunks'"
      ).get();
      db.close();
      if (chunksCheck) {
        return '<memory-context empty="true">No memories indexed yet. Use /remember to save important information.</memory-context>';
      }
      return null;
    }

    // Check for empty DB (onboarding hint)
    const countRow = db.prepare('SELECT COUNT(*) as c FROM memory_chunks').get();
    if (!countRow || countRow.c === 0) {
      db.close();
      return '<memory-context empty="true">No memories stored yet. Use /remember to save important information.</memory-context>';
    }

    const keywords = extractMemoryKeywords(prompt);
    if (keywords.length === 0) { db.close(); return null; }

    // Use OR for broader recall; BM25 ranks by relevance
    const ftsQuery = keywords.map(w => `"${w.replace(/"/g, '')}"`).join(' OR ');

    // Step 1: FTS query returns matching IDs with BM25 scores
    const ftsRows = db.prepare(
      'SELECT id, bm25(memory_fts) as rank FROM memory_fts WHERE memory_fts MATCH ? ORDER BY rank LIMIT 8'
    ).all(ftsQuery);

    if (!ftsRows || ftsRows.length === 0) { db.close(); return null; }

    // Filter: BM25 returns negative values (more negative = better match)
    const filtered = ftsRows.filter(r => r.rank < -0.5);
    if (filtered.length === 0) { db.close(); return null; }

    // Step 2: Fetch metadata from memory_chunks for matched IDs (includes importance for IMPL-006)
    const ids = filtered.map(r => r.id);
    const placeholders = ids.map(() => '?').join(',');

    // Check if importance column exists (v19+ schema) for backward compat
    let hasImportanceCol = false;
    try {
      const colInfo = db.prepare("PRAGMA table_info(memory_chunks)").all();
      hasImportanceCol = colInfo.some(c => c.name === 'importance');
    } catch { /* pre-v19 schema */ }

    const selectCols = hasImportanceCol
      ? 'id, text, source, entity_id, entity_type, memory_type, julianday(\'now\') - julianday(updated_at) as days_old, importance'
      : 'id, text, source, entity_id, entity_type, memory_type, julianday(\'now\') - julianday(updated_at) as days_old';
    const rows = db.prepare(
      `SELECT ${selectCols} FROM memory_chunks WHERE id IN (${placeholders}) ORDER BY updated_at DESC`
    ).all(...ids);

    if (!rows || rows.length === 0) { db.close(); return null; }

    // Step 2B: Fetch top consolidation insight if available (IMPL-006)
    let consolidationInsight = null;
    try {
      const consolidationCheck = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='memory_consolidations'"
      ).get();
      if (consolidationCheck && keywords.length > 0) {
        // Search consolidations for relevant insight using keyword LIKE matching
        for (const kw of keywords.slice(0, 3)) {
          const pattern = `%${kw}%`;
          const cr = db.prepare(
            "SELECT summary, insight FROM memory_consolidations WHERE LOWER(summary) LIKE ?1 OR LOWER(COALESCE(insight, '')) LIKE ?1 ORDER BY created_at DESC LIMIT 1"
          ).get(pattern);
          if (cr) {
            consolidationInsight = cr.insight || cr.summary;
            break;
          }
        }
      }
    } catch {
      // Consolidation search is best-effort
    }

    db.close();

    // Entity-scoped boosting + importance weighting (IMPL-006)
    let activeEntitySlug = null;
    if (activeProjectDir) {
      activeEntitySlug = basename(activeProjectDir);
    }

    // Sort: high-importance first, then entity-scoped, then by recency
    const sorted = rows.sort((a, b) => {
      // Importance tier: importance >= 0.7 is "high"
      const aHigh = (a.importance ?? 0) >= 0.7 ? 1 : 0;
      const bHigh = (b.importance ?? 0) >= 0.7 ? 1 : 0;
      if (aHigh !== bHigh) return bHigh - aHigh;

      const aMatch = activeEntitySlug && a.entity_id && a.entity_id.includes(activeEntitySlug) ? 1 : 0;
      const bMatch = activeEntitySlug && b.entity_id && b.entity_id.includes(activeEntitySlug) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      return (a.days_old ?? 999) - (b.days_old ?? 999);
    });

    // Take top 5 after boosting
    const top = sorted.slice(0, 5);

    const ftsLines = top.map(r => {
      const snippet = r.text.length > 200 ? r.text.substring(0, 200) + '...' : r.text;
      const sourceTag = r.source === 'learning' ? 'learning' : 'para';
      const label = r.entity_id ? `${sourceTag}:${r.entity_id}` : sourceTag;
      const age = r.days_old != null
        ? (r.days_old < 1 ? 'today' : `${Math.round(r.days_old)}d ago`)
        : '';
      return `- [${label}${age ? ` | ${age}` : ''}] ${snippet}`;
    });

    // Build dedup key set from first 100 chars of each FTS result text
    const ftsContentKeys = new Set(top.map(r => r.text.slice(0, 100)));

    return { ftsLines, ftsContentKeys, consolidationInsight };
  } catch (err) {
    process.stderr.write(`[para-context-hook] Memory context error: ${err.message}\n`);
    return null;
  }
}

/**
 * Format FTS lines (and optional merged vector lines) into XML output.
 * When a consolidation insight is available, appends it as a separate section.
 * @param {string[]} lines - Formatted result lines
 * @param {string|null} [consolidationInsight] - Optional consolidation insight to append
 * @returns {string} XML memory context
 */
function formatMemoryContextXml(lines, consolidationInsight) {
  let xml = `<memory-context relevance="fts">\n${lines.join('\n')}\n</memory-context>`;
  if (consolidationInsight) {
    const snippet = consolidationInsight.length > 300
      ? consolidationInsight.substring(0, 300) + '...'
      : consolidationInsight;
    xml += `\n<memory-insight source="consolidation">\n${snippet}\n</memory-insight>`;
  }
  return xml;
}

/**
 * Extract the text content from a vector recall result object.
 * Handles multiple field names: content, text, snippet (from Rust IPC).
 * @param {object} result - Vector recall result
 * @returns {string} Extracted text content
 */
function extractVectorResultText(result) {
  return result.content || result.text || result.snippet || '';
}

/**
 * Get memory context via enhanced FTS5 query against the memory index.
 *
 * When called with only (prompt, activeProjectDir), behaves synchronously
 * and returns FTS-only results (backward compatible).
 *
 * When called with an optional third parameter { conversationId, vectorRecallFn },
 * and it is the first turn of a session (no enrichment cache), attempts a
 * synchronous vector recall with an 800ms timeout. Returns a Promise in this case.
 *
 * @param {string} prompt - User message text
 * @param {string|null} activeProjectDir - Active project directory for entity-scoped boosting
 * @param {{ conversationId?: string, vectorRecallFn?: Function }} [options] - Optional vector recall config
 * @returns {string|null|Promise<string|null>} XML memory context, or null, or a Promise thereof
 */
export function getMemoryContext(prompt, activeProjectDir, options) {
  if (!prompt) return null;

  const ftsResult = runFtsQuery(prompt, activeProjectDir);

  // If FTS returned an onboarding hint string, return it directly
  if (typeof ftsResult === 'string') return ftsResult;

  const { conversationId, vectorRecallFn } = options || {};

  // Determine if we should attempt first-turn vector recall
  const shouldAttemptVectorRecall = (
    vectorRecallFn &&
    conversationId &&
    prompt.length > VECTOR_RECALL_MIN_PROMPT_LENGTH &&
    !getEnrichmentFromPriorTurn(conversationId) // null = first turn
  );

  if (!shouldAttemptVectorRecall) {
    // Synchronous path — no vector recall, return FTS results only
    if (!ftsResult) return null;
    return formatMemoryContextXml(ftsResult.ftsLines, ftsResult.consolidationInsight);
  }

  // Async path — attempt vector recall with timeout, merge with FTS
  return (async () => {
    const ftsLines = ftsResult ? [...ftsResult.ftsLines] : [];
    const ftsContentKeys = ftsResult ? ftsResult.ftsContentKeys : new Set();

    try {
      const vectorResults = await Promise.race([
        vectorRecallFn(prompt),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('vector recall timeout')), VECTOR_RECALL_TIMEOUT_MS)
        ),
      ]);

      if (vectorResults && Array.isArray(vectorResults) && vectorResults.length > 0) {
        // Merge with FTS results, dedup by checking first 100 chars of content
        for (const vr of vectorResults) {
          const vrText = extractVectorResultText(vr);
          if (!vrText) continue;

          const key = vrText.slice(0, 100);
          if (!ftsContentKeys.has(key)) {
            ftsContentKeys.add(key);
            const snippet = vrText.length > 200 ? vrText.substring(0, 200) + '...' : vrText;
            const source = vr.source || 'memory';
            const sourceTag = source === 'learning' ? 'learning' : 'para';
            const label = vr.entityId
              ? `${sourceTag}:${vr.entityId}`
              : (vr.entity_id ? `${sourceTag}:${vr.entity_id}` : sourceTag);
            ftsLines.push(`- [${label}] ${snippet}`);
          }
        }
      }
    } catch {
      // Vector recall failed or timed out — FTS results still returned
    }

    if (ftsLines.length === 0) return null;
    return formatMemoryContextXml(ftsLines, ftsResult?.consolidationInsight);
  })();
}

// ---------------------------------------------------------------------------
// User Preferences (cached query for USER_PREFERENCE entries)
// ---------------------------------------------------------------------------

// Module singleton: safe because sidecar runs one query at a time (single SDK process).
// If concurrent queries are ever added, replace with request-scoped cache.
let _prefsCache = null;
let _prefsCacheTime = 0;
const PREFS_CACHE_TTL = 300_000; // 5 minutes

/**
 * Get user preferences from memory_chunks.
 * @returns {string|null} XML user preferences or null
 */
export function getUserPreferences() {
  if (_prefsCache !== undefined && _prefsCache !== null && Date.now() - _prefsCacheTime < PREFS_CACHE_TTL) {
    return _prefsCache;
  }

  const db = openMemoryDb();
  if (!db) return null;

  try {
    const tableCheck = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='memory_chunks'"
    ).get();
    if (!tableCheck) { db.close(); _prefsCache = null; _prefsCacheTime = Date.now(); return null; }

    const rows = db.prepare(
      "SELECT text FROM memory_chunks WHERE source = 'learning' AND memory_type = 'USER_PREFERENCE' ORDER BY updated_at DESC LIMIT 5"
    ).all();
    db.close();

    if (!rows || rows.length === 0) {
      _prefsCache = null;
      _prefsCacheTime = Date.now();
      return null;
    }

    _prefsCache = `<user-preferences>\n${rows.map(r => `- ${r.text}`).join('\n')}\n</user-preferences>`;
    _prefsCacheTime = Date.now();
    return _prefsCache;
  } catch {
    _prefsCache = null;
    _prefsCacheTime = Date.now();
    return null;
  }
}

// ---------------------------------------------------------------------------
// Recent agent activity (from para_task_runs — first-class task-run record)
// ---------------------------------------------------------------------------

let _agentActivityCache = null;
let _agentActivityCacheTime = 0;
const AGENT_ACTIVITY_CACHE_TTL = 30_000; // 30s (matches the retired agent-states block cadence)

/**
 * Recent PARA agent activity, sourced from the first-class `para_task_runs`
 * table (Phase 3 · 3f). Replaces the retired `.orion/agent-states/*.md`
 * regex-scrape: instead of reading agent-authored Post-it markdown, this reads
 * the typed task-run record (joined with `agents` for the display name +
 * `para_tasks` for the task title). Returns up to 5 runs from the last 24h, or
 * null when there is no recent activity / the table is unavailable.
 * @returns {string|null}
 */
export function getRecentAgentActivity() {
  if (_agentActivityCache !== null && Date.now() - _agentActivityCacheTime < AGENT_ACTIVITY_CACHE_TTL) {
    return _agentActivityCache;
  }

  const db = openMemoryDb();
  if (!db) return null;

  try {
    const tableCheck = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='para_task_runs'"
    ).get();
    if (!tableCheck) { db.close(); _agentActivityCache = null; _agentActivityCacheTime = Date.now(); return null; }

    // COALESCE picks the most-recent lifecycle timestamp; created_at is NOT NULL
    // (DEFAULT datetime('now')) so the expression is never null. hoursAgo is
    // computed in SQL via julianday to avoid TEXT-timestamp parsing in JS.
    const rows = db.prepare(
      `SELECT a.name AS agentName,
              t.title AS taskTitle,
              r.status AS status,
              CAST(round((julianday('now') - julianday(
                COALESCE(r.completed_at, r.started_at, r.dispatched_at, r.created_at)
              )) * 24) AS INTEGER) AS hoursAgo
         FROM para_task_runs r
         JOIN agents a ON a.id = r.agent_id
         LEFT JOIN para_tasks t ON t.id = r.task_id
        WHERE COALESCE(r.completed_at, r.started_at, r.dispatched_at, r.created_at) > datetime('now', '-1 day')
        ORDER BY COALESCE(r.completed_at, r.started_at, r.dispatched_at, r.created_at) DESC
        LIMIT 5`
    ).all();
    db.close();

    if (!rows || rows.length === 0) {
      _agentActivityCache = null;
      _agentActivityCacheTime = Date.now();
      return null;
    }

    const lines = rows.map((r) => {
      const name = r.agentName || 'agent';
      const hrs = Number.isFinite(r.hoursAgo) ? Math.max(0, r.hoursAgo) : 0;
      const title = r.taskTitle ? ` "${r.taskTitle}"` : '';
      const status = r.status ? ` — ${r.status}${title}` : title;
      return `- ${name}: ${hrs}h ago${status}`;
    });

    _agentActivityCache = `Recent PARA agent activity:\n${lines.join('\n')}`;
    _agentActivityCacheTime = Date.now();
    return _agentActivityCache;
  } catch {
    _agentActivityCache = null;
    _agentActivityCacheTime = Date.now();
    return null;
  }
}

// ---------------------------------------------------------------------------
// Async Enrichment Reader (reads prior turn's hybrid search results)
// ---------------------------------------------------------------------------

/**
 * Read hybrid search enrichment from the prior turn's cache file.
 * @param {string|undefined} conversationId
 * @returns {string|null} XML enrichment context or null
 */
export function getEnrichmentFromPriorTurn(conversationId) {
  if (!conversationId) return null;
  const enrichDir = join(getOrionHome(), '.cache', 'memory-enrichment');
  const filePath = join(enrichDir, `${conversationId}.json`);
  try {
    const data = JSON.parse(readFileSync(filePath, 'utf-8'));
    // TTL: 2 minutes — shorter window keeps enrichment fresh across turns
    if (Date.now() - data.ts > 120_000) return null;
    if (!data.results || data.results.length === 0) return null;
    return `<memory-enrichment source="hybrid">\n${data.results}\n</memory-enrichment>`;
  } catch {
    return null;
  }
}
