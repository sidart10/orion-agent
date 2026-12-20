/**
 * Session Queries (pure data access)
 *
 * Single source of truth for session data access. Both the CLI
 * (`orion session ...`) and the MCP tools (orion server `mcp__orion__list_sessions`,
 * `mcp__orion__session_transcript`, `mcp__orion__session_summary`) import from
 * this module.
 *
 * Each function:
 *   - accepts an opened DB connection (better-sqlite3) as the first param
 *   - returns plain JS objects (camelCase shape)
 *   - performs NO stdout writes, NO ANSI/color, NO console.log
 *   - does NOT close the DB connection (callers own connection lifecycle)
 *
 * Extracted from cli/commands/session.mjs handlers (handleList, handleHistory,
 * handleContext) without behavioral change. SQL is verbatim — improvements live
 * in later tasks, not this one.
 */

import { scrubSecrets } from "../cli/lib/scrub.mjs";

export const VALID_SESSION_TYPES = ["daily", "project", "inbox", "adhoc"];

// ========================================
// Row → JSON converters
// ========================================

/**
 * Convert a snake_case session_index/conversations join row to camelCase.
 * @param {Record<string, unknown>} row
 * @returns {Record<string, unknown>}
 */
function toSessionJson(row) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    displayName: row.display_name,
    title: row.title ?? null,
    type: row.type,
    lastActive: row.last_active,
    messageCount: row.message_count ?? 0,
    projectId: row.project_id ?? null,
    startedAt: row.started_at ?? null,
  };
}

/**
 * Convert a session metadata row to camelCase.
 * Same fields as toSessionJson but kept distinct to mirror the CLI's
 * existing data-shape boundary (handleHistory/handleContext use this shape).
 * @param {Record<string, unknown>} row
 * @returns {Record<string, unknown>}
 */
function toMetadataJson(row) {
  return {
    id: row.id,
    displayName: row.display_name,
    title: row.title ?? null,
    type: row.type,
    lastActive: row.last_active,
    messageCount: row.message_count ?? 0,
    projectId: row.project_id ?? null,
    conversationId: row.conversation_id,
    startedAt: row.started_at ?? null,
  };
}

/**
 * Parse tool_calls JSON string and count elements.
 * Returns 0 for null/empty/malformed JSON.
 * @param {string|null|undefined} toolCallsJson
 * @returns {number}
 */
function countToolCalls(toolCallsJson) {
  if (!toolCallsJson) return 0;
  try {
    const parsed = JSON.parse(toolCallsJson);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

// ========================================
// listSessions
// ========================================

/**
 * List active sessions, optionally filtered by type and/or project.
 *
 * @param {import('better-sqlite3').Database} db - Open DB connection (caller owns lifecycle).
 * @param {object} [opts]
 * @param {string|null} [opts.type] - Optional session type filter (daily|project|inbox|adhoc).
 * @param {string|null} [opts.projectId] - Optional project ID filter.
 * @param {number} [opts.limit=50] - Max rows to return. Caller is expected to clamp.
 * @returns {Promise<Array<{id: string, conversationId: string, displayName: string, title: string|null, type: string, lastActive: string, messageCount: number, projectId: string|null, startedAt: string|null}>>}
 * @throws {Error} If `opts.type` is provided and not in VALID_SESSION_TYPES.
 */
export async function listSessions(
  db,
  { type = null, projectId = null, limit = 50 } = {},
) {
  if (type && !VALID_SESSION_TYPES.includes(type)) {
    throw new Error(
      `Invalid session type: ${type}. Valid types: ${VALID_SESSION_TYPES.join(", ")}`,
    );
  }

  let sql = `
      SELECT
        si.id,
        si.conversation_id,
        si.display_name,
        c.title,
        si.type,
        si.last_active,
        COALESCE(c.message_count, 0) as message_count,
        c.project_id,
        c.started_at
      FROM session_index si
      INNER JOIN conversations c ON c.id = si.conversation_id
      WHERE si.is_active = 1
    `;
  const params = [];

  if (type) {
    sql += " AND si.type = ?";
    params.push(type);
  }
  if (projectId) {
    sql += " AND c.project_id = ?";
    params.push(projectId);
  }
  sql += " ORDER BY si.last_active DESC LIMIT ?";
  params.push(limit);

  const rows = db.prepare(sql).all(...params);
  return rows.map(toSessionJson);
}

// ========================================
// sessionTranscript
// ========================================

/**
 * Get a session's metadata + a paginated window of its messages.
 *
 * Mirrors the CLI's handleHistory data shape exactly:
 *   { metadata, messages, totalMessages, hasMore, nextOffset }
 *
 * Each message content is scrubbed via scrubSecrets() before return.
 *
 * @param {import('better-sqlite3').Database} db - Open DB connection (caller owns lifecycle).
 * @param {string} sessionId - The session id (session_index.id).
 * @param {object} [opts]
 * @param {number} [opts.offset=0] - Message offset (0-based).
 * @param {number} [opts.limit=50] - Max messages to return. Caller is expected to clamp.
 * @returns {Promise<{metadata: object, messages: Array<{id: string|number, role: string, content: string, createdAt: string, toolCallCount: number}>, totalMessages: number, hasMore: boolean, nextOffset: number} | null>}
 *   Returns `null` if no session matches `sessionId`.
 */
export async function sessionTranscript(
  db,
  sessionId,
  { offset = 0, limit = 50 } = {},
) {
  // Step 1: Get session metadata
  const metaRow = db
    .prepare(
      `
      SELECT
        si.id, si.display_name, c.title, si.type,
        si.last_active, COALESCE(c.message_count, 0) as message_count,
        c.project_id, si.conversation_id, c.started_at
      FROM session_index si
      INNER JOIN conversations c ON c.id = si.conversation_id
      WHERE si.id = ?
    `,
    )
    .get(sessionId);

  if (!metaRow) {
    return null;
  }

  const metadata = toMetadataJson(metaRow);
  const conversationId = metaRow.conversation_id;

  // Get total message count from DB (not from metadata which may be stale)
  const countRow = db
    .prepare("SELECT COUNT(*) as count FROM messages WHERE conversation_id = ?")
    .get(conversationId);
  const totalMessages = countRow?.count ?? 0;

  // Step 2: Get paginated messages
  const msgRows = db
    .prepare(
      `
      SELECT id, role, content, created_at, tool_calls
      FROM messages
      WHERE conversation_id = ?
      ORDER BY created_at ASC
      LIMIT ? OFFSET ?
    `,
    )
    .all(conversationId, limit, offset);

  const messages = msgRows.map((row) => ({
    id: row.id,
    role: row.role,
    content: scrubSecrets(row.content),
    createdAt: row.created_at,
    toolCallCount: countToolCalls(row.tool_calls),
  }));

  const hasMore = offset + messages.length < totalMessages;
  const nextOffset = offset + messages.length;

  return { metadata, messages, totalMessages, hasMore, nextOffset };
}

// ========================================
// sessionSummary
// ========================================

/**
 * Get a context summary for a session: metadata, first/last user message,
 * role counts, and the top 10 tool names by frequency.
 *
 * Mirrors the CLI's handleContext data shape exactly.
 *
 * @param {import('better-sqlite3').Database} db - Open DB connection (caller owns lifecycle).
 * @param {string} sessionId - The session id (session_index.id).
 * @returns {Promise<{metadata: object, firstUserMessage: string|null, lastUserMessage: string|null, messageCount: number, userMessageCount: number, assistantMessageCount: number, topToolNames: string[]} | null>}
 *   Returns `null` if no session matches `sessionId`.
 */
export async function sessionSummary(db, sessionId) {
  // Step 1: Get session metadata
  const metaRow = db
    .prepare(
      `
      SELECT
        si.id, si.display_name, c.title, si.type,
        si.last_active, COALESCE(c.message_count, 0) as message_count,
        c.project_id, si.conversation_id, c.started_at
      FROM session_index si
      INNER JOIN conversations c ON c.id = si.conversation_id
      WHERE si.id = ?
    `,
    )
    .get(sessionId);

  if (!metaRow) {
    return null;
  }

  const metadata = toMetadataJson(metaRow);
  const conversationId = metaRow.conversation_id;

  // Step 2: First user message
  const firstUserRow = db
    .prepare(
      `
      SELECT content FROM messages
      WHERE conversation_id = ? AND role = 'user'
      ORDER BY created_at ASC LIMIT 1
    `,
    )
    .get(conversationId);
  const firstUserMessage = firstUserRow
    ? scrubSecrets(firstUserRow.content)
    : null;

  // Step 3: Last user message
  const lastUserRow = db
    .prepare(
      `
      SELECT content FROM messages
      WHERE conversation_id = ? AND role = 'user'
      ORDER BY created_at DESC LIMIT 1
    `,
    )
    .get(conversationId);
  const lastUserMessage = lastUserRow
    ? scrubSecrets(lastUserRow.content)
    : null;

  // Step 4: Role counts
  const roleCounts = db
    .prepare(
      "SELECT role, COUNT(*) as cnt FROM messages WHERE conversation_id = ? GROUP BY role",
    )
    .all(conversationId);

  let userMessageCount = 0;
  let assistantMessageCount = 0;
  for (const rc of roleCounts) {
    if (rc.role === "user") userMessageCount = rc.cnt;
    else if (rc.role === "assistant") assistantMessageCount = rc.cnt;
  }

  // Step 5: Tool names from JSON column
  const toolRows = db
    .prepare(
      `
      SELECT tool_calls FROM messages
      WHERE conversation_id = ? AND tool_calls IS NOT NULL AND tool_calls != ''
    `,
    )
    .all(conversationId);

  const toolCounts = new Map();
  for (const row of toolRows) {
    try {
      const calls = JSON.parse(row.tool_calls);
      if (Array.isArray(calls)) {
        for (const call of calls) {
          const name = call.name || call.tool_name;
          if (name) {
            toolCounts.set(name, (toolCounts.get(name) || 0) + 1);
          }
        }
      }
    } catch {
      // Skip malformed JSON
    }
  }

  // Sort by frequency descending, take top 10
  const sortedTools = [...toolCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([name, count]) => `${name} (${count}x)`);

  return {
    metadata,
    firstUserMessage,
    lastUserMessage,
    messageCount: userMessageCount + assistantMessageCount,
    userMessageCount,
    assistantMessageCount,
    topToolNames: sortedTools,
  };
}

// ========================================
// crossProjectFeed (Phase 5 — Cross-Project Live Feed Aggregator)
// ========================================
//
// IMPL-011
//
// Aggregates a unified, provenance-tagged activity stream across THREE source
// tables (para_tasks.activity[], session_index, cron_jobs) into a single
// timeline. Used by the Command Center cross-project live feed and by the
// `mcp__orion__cross_project_feed` MCP tool (added in IMPL-012).
//
// Design notes:
//   - Pure function with the same `(db, opts)` shape as the other 3 queries.
//   - Pagination is `{limit, beforeTs}` (timestamp-cursor), NOT offset/page —
//     stable under inserts (per IMPL-011 task spec).
//   - No result cache: every call queries the DB fresh, so the feed always
//     reflects the latest writes (a flag-gated TTL cache was removed in #335).

/**
 * Map a `para_tasks.activity[]` entry's `by` field to provenance.
 * Activity entries look like: `{ at, action, by, detail? }` (per paraTasks.ts:106).
 * - `by === 'user'` → 'user'
 * - `by` starts with 'agent' or matches 'orion' → 'agent'
 * - `by === 'cron'` (or null/undefined) → 'cron'
 * @param {string|null|undefined} by
 * @returns {'user'|'agent'|'cron'}
 */
function _tagTaskProvenance(by) {
  if (!by) return "cron";
  const v = String(by).toLowerCase();
  if (v === "user") return "user";
  if (v === "cron" || v.startsWith("cron:")) return "cron";
  // Everything else (agent, orion, system, etc.) is agent-attributable.
  return "agent";
}

/**
 * Map a session_index/conversations row to provenance.
 * Per task spec step 3: type 'project' / 'adhoc' / 'inbox' / 'daily' all
 * represent user-initiated chat sessions; spawned-by-Orion sessions are
 * tracked elsewhere (registry, IMPL-008+) but the persisted session_index
 * does not yet carry that distinction. So we conservatively tag all
 * session rows as 'user' provenance for now. If/when `session_index` gains
 * a `created_by` column, this function should switch on it.
 * @param {Record<string, unknown>} _row
 * @returns {'user'|'agent'|'cron'}
 */
function _tagSessionProvenance(_row) {
  return "user";
}

/**
 * Convert an ISO-8601 datetime string (or null) to epoch milliseconds.
 * Returns 0 for null/invalid input so sort placement is deterministic
 * (oldest possible) rather than `NaN`-poisoning Array#sort.
 * @param {string|null|undefined} iso
 * @returns {number}
 */
function _isoToMs(iso) {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Build the unified timeline from raw rows of the 3 source tables.
 * Pure transform — no DB access. Exposed only via crossProjectFeed.
 *
 * @param {Array<Record<string, unknown>>} taskRows
 * @param {Array<Record<string, unknown>>} sessionRows
 * @param {Array<Record<string, unknown>>} cronRows
 * @param {object} opts
 * @returns {Array<object>}
 */
function _buildFeedRows(taskRows, sessionRows, cronRows, opts) {
  const out = [];

  // ----- para_tasks.activity (multi-row expansion) -----
  for (const t of taskRows) {
    if (!t.activity) continue;
    let entries;
    try {
      entries = JSON.parse(t.activity);
    } catch {
      continue;
    }
    if (!Array.isArray(entries)) continue;

    for (const e of entries) {
      if (!e || typeof e !== "object") continue;
      const at = _isoToMs(e.at);
      if (!at) continue;
      const provenance = _tagTaskProvenance(e.by);
      out.push({
        at,
        source: "task",
        projectId: t.project_id ?? null,
        projectName: t.project_name ?? null,
        provenance,
        actorType: e.by ? String(e.by) : "cron",
        title: e.action ? `${t.title}: ${e.action}` : t.title,
        detail: e.detail ?? null,
        taskId: t.id,
        sessionId: t.session_id ?? null,
      });
    }
  }

  // ----- session_index -----
  for (const s of sessionRows) {
    const at = _isoToMs(s.last_active);
    if (!at) continue;
    const provenance = _tagSessionProvenance(s);
    out.push({
      at,
      source: "session",
      projectId: s.project_id ?? null,
      projectName: s.project_name ?? null,
      provenance,
      actorType: s.type ? String(s.type) : "session",
      title: s.display_name || s.title || "Untitled session",
      detail: null,
      taskId: null,
      sessionId: s.id,
    });
  }

  // ----- cron_jobs -----
  for (const c of cronRows) {
    // Prefer last_run_at (actually fired) over next_run_at (scheduled).
    // For an "activity feed" both are valid; we surface whichever exists,
    // preferring last_run_at if both do.
    const at = _isoToMs(c.last_run_at) || _isoToMs(c.next_run_at);
    if (!at) continue;
    out.push({
      at,
      source: "cron",
      projectId: c.project_id ?? null,
      projectName: c.project_name ?? null,
      provenance: "cron",
      actorType: c.created_by ? String(c.created_by) : "cron",
      title: c.name || "Untitled cron job",
      detail: c.last_status ? String(c.last_status) : null,
      taskId: null,
      sessionId: null,
    });
  }

  // Filters that are easier post-UNION than in 3 separate WHERE clauses.
  let filtered = out;

  if (opts.sinceTs != null) {
    filtered = filtered.filter((r) => r.at >= opts.sinceTs);
  }
  if (opts.beforeTs != null) {
    filtered = filtered.filter((r) => r.at < opts.beforeTs);
  }
  if (opts.provenanceFilter) {
    filtered = filtered.filter((r) => r.provenance === opts.provenanceFilter);
  }

  // Sort DESC by timestamp, cap at limit.
  filtered.sort((a, b) => b.at - a.at);
  return filtered.slice(0, opts.limit ?? 50);
}

/**
 * Cross-project unified activity feed.
 *
 * UNIONs three source streams — para_tasks activity log, session_index,
 * cron_jobs — and returns a provenance-tagged timeline sorted by timestamp
 * DESC. Used by the Command Center live feed (IMPL-012/013) and the
 * `mcp__orion__cross_project_feed` MCP tool.
 *
 * @param {import('better-sqlite3').Database} db - Open DB connection (caller owns lifecycle).
 * @param {object} [opts]
 * @param {string[]|null} [opts.projectIds=null] - Scope to these project IDs. `null`/missing = all-projects.
 * @param {number|null} [opts.sinceTs=null] - Only include rows with `at >= sinceTs` (epoch ms).
 * @param {number|null} [opts.beforeTs=null] - Pagination cursor: only include rows with `at < beforeTs` (epoch ms).
 * @param {'user'|'agent'|'cron'|null} [opts.provenanceFilter=null] - Filter by provenance.
 * @param {number} [opts.limit=50] - Max rows to return.
 * @returns {Promise<Array<{at: number, source: 'task'|'session'|'cron', projectId: string|null, projectName: string|null, provenance: 'user'|'agent'|'cron', actorType: string, title: string, detail: string|null, taskId: string|null, sessionId: string|null}>>}
 */
export async function crossProjectFeed(db, opts = {}) {
  const normalized = {
    projectIds: opts.projectIds ?? null,
    sinceTs: opts.sinceTs ?? null,
    beforeTs: opts.beforeTs ?? null,
    provenanceFilter: opts.provenanceFilter ?? null,
    limit: opts.limit ?? 50,
  };

  // ---- Build SQL with optional projectIds filter ----
  // We pull broad windows from each table and let _buildFeedRows do the
  // sort/filter/cap. This is acceptable because the 3 indexes from
  // migration 0036 make project-scoped scans cheap and the limit clamps
  // worst-case rows per source.
  const projectFilter =
    normalized.projectIds && normalized.projectIds.length > 0
      ? `IN (${normalized.projectIds.map(() => "?").join(",")})`
      : null;
  const projectParams = projectFilter ? normalized.projectIds : [];

  // Per-source row cap — overshoot the user limit so post-UNION sort/filter
  // has enough material. 4x is empirical.
  const perSourceCap = Math.max(50, (normalized.limit ?? 50) * 4);

  // --- para_tasks JOIN para_projects (for projectName) ---
  let taskSql = `
      SELECT
        pt.id,
        pt.title,
        pt.project_id,
        pt.session_id,
        pt.activity,
        pt.updated_at,
        pp.name AS project_name
      FROM para_tasks pt
      LEFT JOIN para_projects pp ON pp.id = pt.project_id
      WHERE pt.activity IS NOT NULL
        AND pt.activity != ''
    `;
  const taskParams = [];
  if (projectFilter) {
    taskSql += ` AND pt.project_id ${projectFilter}`;
    taskParams.push(...projectParams);
  }
  taskSql += ` ORDER BY pt.updated_at DESC LIMIT ?`;
  taskParams.push(perSourceCap);

  // --- session_index JOIN conversations JOIN para_projects ---
  let sessionSql = `
      SELECT
        si.id,
        si.display_name,
        si.type,
        si.last_active,
        c.title,
        c.project_id,
        pp.name AS project_name
      FROM session_index si
      INNER JOIN conversations c ON c.id = si.conversation_id
      LEFT JOIN para_projects pp ON pp.id = c.project_id
      WHERE si.is_active = 1
    `;
  const sessionParams = [];
  if (projectFilter) {
    sessionSql += ` AND c.project_id ${projectFilter}`;
    sessionParams.push(...projectParams);
  }
  sessionSql += ` ORDER BY si.last_active DESC LIMIT ?`;
  sessionParams.push(perSourceCap);

  // --- cron_jobs JOIN para_projects ---
  let cronSql = `
      SELECT
        cj.id,
        cj.name,
        cj.project_id,
        cj.last_run_at,
        cj.next_run_at,
        cj.last_status,
        cj.created_by,
        pp.name AS project_name
      FROM cron_jobs cj
      LEFT JOIN para_projects pp ON pp.id = cj.project_id
      WHERE cj.enabled = 1
    `;
  const cronParams = [];
  if (projectFilter) {
    cronSql += ` AND cj.project_id ${projectFilter}`;
    cronParams.push(...projectParams);
  }
  cronSql += ` ORDER BY COALESCE(cj.last_run_at, cj.next_run_at) DESC LIMIT ?`;
  cronParams.push(perSourceCap);

  // Tables may not exist in test DBs / fresh installs — wrap in try/catch
  // and treat "missing source" as "no rows from that source" rather than
  // failing the whole query.
  const taskRows = _safeAll(db, taskSql, taskParams);
  const sessionRows = _safeAll(db, sessionSql, sessionParams);
  const cronRows = _safeAll(db, cronSql, cronParams);

  const data = _buildFeedRows(taskRows, sessionRows, cronRows, normalized);

  return data;
}

/**
 * Run `db.prepare(sql).all(...params)`, returning `[]` if the table doesn't
 * exist (e.g., partial test DBs). Other errors propagate.
 * @param {import('better-sqlite3').Database} db
 * @param {string} sql
 * @param {Array<unknown>} params
 * @returns {Array<Record<string, unknown>>}
 */
function _safeAll(db, sql, params) {
  try {
    return db.prepare(sql).all(...params);
  } catch (err) {
    const msg = err && err.message ? String(err.message) : "";
    if (/no such table/i.test(msg)) return [];
    throw err;
  }
}

// ========================================
// peekSession (IMPL-006 — Phase 3 registry-peek arm)
// ========================================
//
// Combines the live registry entry (in-memory state from sessions/registry.mjs)
// with the last 3 messages persisted to the DB. Used by:
//   - mcp__orion__peek_session — agent calls "how's the email-drafter going?"
//   - `orion session peek <id>` CLI subcommand
//
// Same purity contract as the other 4 functions in this file:
//   - db is a parameter (caller owns connection lifecycle)
//   - registry is a parameter (caller passes getRegistry() — keeps testable)
//   - returns plain JS objects (camelCase)
//   - NO stdout, NO console.log, NO ANSI
//   - returns null (does NOT throw) when sessionId is unknown to both
//     the registry AND the DB
//
// Note: deltaSinceLastPeek is reserved for v2. The PLAN risk callout
// ("Stale data if registry diverges from DB") is partially addressed
// today by surfacing both sources side-by-side so callers can detect
// divergence themselves. A proper delta API will land alongside
// SessionBroadcast (IMPL-007).

/**
 * Peek into a live session: combine the in-memory registry snapshot with
 * the last 3 messages persisted to disk.
 *
 * Lookup order:
 *   1. registry.get(sessionId)         — null if registry disabled or no entry
 *   2. session_index → conversation_id → messages (last 3 by created_at DESC)
 *
 * Returns `null` ONLY if BOTH the registry has no entry AND no row exists
 * in `session_index` for this id. (A completed session that's no longer
 * in the registry but still in the DB returns `{registryEntry: null,
 * lastMessages: [...]}`.)
 *
 * @param {import('better-sqlite3').Database} db - Open DB connection (caller owns lifecycle).
 * @param {{get: (id: string) => object|null}} registry - Registry instance (real or no-op shim).
 * @param {string} sessionId - The session id (matches session_index.id and registry key).
 * @returns {Promise<{registryEntry: object|null, lastMessages: Array<{id: string|number, role: string, content: string, createdAt: string, toolCallCount: number}>} | null>}
 */
export async function peekSession(db, registry, sessionId) {
  // Step 1: Registry snapshot (may be null when flag off or session completed).
  // Wrapped defensively because the registry contract guarantees no throws,
  // but a broken/mocked registry shouldn't crash peek.
  let registryEntry = null;
  try {
    if (registry && typeof registry.get === "function") {
      registryEntry = registry.get(sessionId) ?? null;
    }
  } catch {
    registryEntry = null;
  }

  // Step 2: Resolve conversation_id via session_index (single-row lookup).
  const idxRow = db
    .prepare(`SELECT id, conversation_id FROM session_index WHERE id = ?`)
    .get(sessionId);

  // If neither source knows about this id, signal not-found.
  if (!registryEntry && !idxRow) {
    return null;
  }

  let lastMessages = [];

  if (idxRow) {
    // Step 3: Pull the last 3 messages by created_at DESC. We reverse before
    // returning so callers receive them in natural reading order (oldest
    // first), which matches sessionTranscript's existing convention.
    const msgRows = db
      .prepare(
        `
        SELECT id, role, content, created_at, tool_calls
        FROM messages
        WHERE conversation_id = ?
        ORDER BY created_at DESC
        LIMIT 3
      `,
      )
      .all(idxRow.conversation_id);

    lastMessages = msgRows
      .map((row) => ({
        id: row.id,
        role: row.role,
        content: scrubSecrets(row.content),
        createdAt: row.created_at,
        toolCallCount: countToolCalls(row.tool_calls),
      }))
      .reverse();
  }

  return { registryEntry, lastMessages };
}

// ========================================
// activeSessions (IMPL-007 — registry-merged + DB-fallback)
// ========================================
//
// "What's running right now?" — combines two sources:
//
//   1. The in-memory registry (sessions/registry.mjs) — authoritative for
//      live state ('running' | 'idle' | 'blocked'), currentTool, agentId,
//      and spawnDepth. Only available IN-PROCESS (sidecar). The CLI runs
//      in a SEPARATE node subprocess and CANNOT reach this registry —
//      callers from the CLI path will pass `null` and get DB-only results.
//
//   2. The session_index DB table — authoritative for persistent metadata
//      and acts as a "recently-active" fallback. Filtered by `last_active`
//      within `freshnessMinutes` (default 30) so it's a reasonable
//      approximation of "active enough to matter" when the registry is
//      unreachable.
//
// When BOTH sources have a row for the same session, the registry wins
// for state/currentTool/agentId/spawnDepth. The DB row's lastActive
// (string) is preserved as displayLastActive for human-readable output.
//
// Return shape is intentionally flat (one row per session, merged) so
// the CLI can render it as a table without further joining.

/**
 * Snapshot currently-active sessions.
 *
 * @param {import('better-sqlite3').Database} db - Open DB connection (caller owns lifecycle).
 * @param {{get: (id: string) => object|null, list?: (filter?: object) => object[]} | null} registry
 *   Registry instance or `null` when unreachable (CLI path). When provided,
 *   `registry.list()` is consulted for entries the DB doesn't have yet
 *   (a session that just started but hasn't persisted). When null, only
 *   DB-backed rows are returned.
 * @param {object} [opts]
 * @param {number} [opts.limit=20] - Max rows to return.
 * @param {number} [opts.freshnessMinutes=30] - DB-fallback freshness window.
 *   Sessions whose `session_index.last_active` is older than this are
 *   excluded from the DB fallback. Set to `0` to include everything.
 * @returns {Promise<{rows: Array<{
 *   sessionId: string,
 *   conversationId: string,
 *   displayName: string,
 *   type: string,
 *   agentId: string|null,
 *   state: string|null,
 *   currentTool: string|null,
 *   spawnDepth: number|null,
 *   lastActive: string|null,
 *   source: 'registry'|'db'|'both'
 * }>, registryAvailable: boolean}>}
 */
export async function activeSessions(
  db,
  registry,
  { limit = 20, freshnessMinutes = 30 } = {},
) {
  const registryAvailable = !!(registry && typeof registry.list === "function");

  // Map<sessionId, mergedRow> — built up from both sources, registry wins
  // on overlap.
  /** @type {Map<string, object>} */
  const merged = new Map();

  // ── 1. DB-backed recently-active sessions ──────────────────────────
  // Bound by freshnessMinutes window; ORDER BY last_active DESC LIMIT N.
  // SQLite has no native datetime arithmetic, but `last_active` is ISO
  // 8601 text so a string compare against a precomputed cutoff works
  // (lexicographic order matches chronological order for ISO 8601).
  let dbSql = `
    SELECT
      si.id,
      si.conversation_id,
      si.display_name,
      si.type,
      si.last_active,
      c.project_id
    FROM session_index si
    INNER JOIN conversations c ON c.id = si.conversation_id
    WHERE si.is_active = 1
  `;
  const dbParams = [];
  if (freshnessMinutes > 0) {
    const cutoffMs = Date.now() - freshnessMinutes * 60 * 1000;
    const cutoffIso = new Date(cutoffMs).toISOString();
    dbSql += " AND si.last_active >= ?";
    dbParams.push(cutoffIso);
  }
  dbSql += " ORDER BY si.last_active DESC LIMIT ?";
  dbParams.push(limit);

  const dbRows = db.prepare(dbSql).all(...dbParams);
  for (const row of dbRows) {
    merged.set(row.id, {
      sessionId: row.id,
      conversationId: row.conversation_id,
      displayName: row.display_name || "",
      type: row.type,
      agentId: null,
      state: null,
      currentTool: null,
      spawnDepth: null,
      lastActive: row.last_active,
      source: "db",
    });
  }

  // ── 2. Registry-backed live sessions ───────────────────────────────
  // When unreachable (CLI path), skip; rows are DB-only.
  if (registryAvailable) {
    let registryEntries = [];
    try {
      registryEntries = registry.list() || [];
    } catch {
      registryEntries = [];
    }
    for (const entry of registryEntries) {
      const existing = merged.get(entry.sessionId);
      if (existing) {
        // Both sources have it — registry wins on live fields, DB metadata
        // (displayName, type, lastActive string) is preserved.
        merged.set(entry.sessionId, {
          ...existing,
          agentId: entry.agentId ?? null,
          state: entry.state ?? null,
          currentTool: entry.currentTool ?? null,
          spawnDepth:
            typeof entry.spawnDepth === "number" ? entry.spawnDepth : null,
          source: "both",
        });
      } else {
        // Registry-only row — likely a brand-new session that hasn't
        // persisted to session_index yet. Include it with whatever the
        // registry knows.
        merged.set(entry.sessionId, {
          sessionId: entry.sessionId,
          conversationId: entry.conversationId || entry.sessionId,
          displayName: "",
          type: "adhoc",
          agentId: entry.agentId ?? null,
          state: entry.state ?? null,
          currentTool: entry.currentTool ?? null,
          spawnDepth:
            typeof entry.spawnDepth === "number" ? entry.spawnDepth : 0,
          lastActive: null,
          source: "registry",
        });
      }
    }
  }

  // Sort: live (state != null) first, then by lastActive DESC.
  const rows = [...merged.values()]
    .sort((a, b) => {
      const aLive = a.state ? 1 : 0;
      const bLive = b.state ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      // Both live or both not-live: fall back to lastActive DESC, treating
      // null as "older than everything" so live registry-only rows still
      // surface above stale DB rows in the live group (already true) and
      // null-only rows sink in the not-live group.
      const aT = a.lastActive ?? "";
      const bT = b.lastActive ?? "";
      if (aT === bT) return 0;
      return aT < bT ? 1 : -1;
    })
    .slice(0, limit);

  return { rows, registryAvailable };
}
