/**
 * Memory MCP Tools (Epic 6, Phase 4)
 *
 * Provides knowledge_search, user_profile, and select_project tools.
 * Write operations (remember) have been removed — use CLI: `orion knowledge store`.
 * Uses the canvas-tools DI pattern: dependencies (log, tool, createSdkMcpServer, invoke)
 * are injected rather than imported directly.
 *
 * @param {object} deps
 * @param {function} deps.log - Logging function
 * @param {function} deps.tool - SDK tool() factory
 * @param {function} deps.createSdkMcpServer - SDK createSdkMcpServer() factory
 * @param {function} deps.invoke - Invoke bridge function for Rust IPC
 * @returns {McpSdkServerConfigWithInstance}
 */

import { z } from "zod";
import { homedir } from "os";
import { basename, dirname, join } from "path";
import { existsSync, readdirSync, readFileSync } from "fs";
import { getOrionHome, requireVaultRoot } from "../lib/paths.mjs";
// Phase 3a (MEM-01): per-agent MARKDOWN accumulation store. The `remember`
// tool appends here — NEVER to memory_chunks (the old `remember` wrote chunks;
// 4eb2ad66 removed it for exactly that reason).
import { appendAgentMemory, appendJournalEntry } from "../agents/agent-memory.mjs";
import { readManifest } from "../para/manifest-frontmatter.mjs";
// SID-121: pure-SQL PARA reads run in-process (direct SQLite) instead of the
// Rust memory-invoke IPC round trip; falls back to invoke on any error.
import { createParaRead } from "./para-direct.mjs";
import {
  formatTasks,
  formatEntities,
  formatInbox,
  formatProjectSummary,
  formatNotFound,
  formatTaskSummary,
} from "./para-formatters.mjs";
import {
  createEntity,
  updateEntity,
  archiveEntity,
  linkEntities as linkEntitiesOp,
  findEntityBySlug,
  addToInbox,
  processInboxItem,
} from "../para/operations.mjs";
import {
  listSessions,
  sessionTranscript,
  sessionSummary,
  peekSession,
  crossProjectFeed,
  VALID_SESSION_TYPES,
} from "../sessions/queries.mjs";
import { getRegistry } from "../sessions/registry.mjs";
import { openDb } from "../cli/db.mjs";
import { withDelegationSpan } from "../observability/langfuse-helpers.mjs";
// Multica backend port (IMPL-001): task_runs helpers used by mcp__orion__manage_task_run.
import {
  getRun as _taskRunsGetRun,
  listRuns as _taskRunsListRuns,
  completeRun as _taskRunsCompleteRun,
} from "../tasks/runs.mjs";
// Multica backend port (IMPL-003): comments helper for mcp__orion__create_task_comment.
import { createComment as _createTaskComment } from "../tasks/comments.mjs";

/**
 * Normalize a stored memory path to the current vault root.
 * Handles migration from flat ~/Orion/ to vault ~/Orion/vaults/{uid}/.
 */
function normalizeMemoryPath(storedPath) {
  if (!storedPath) return storedPath;
  const currentRoot = getOrionHome();
  const legacyRoot = join(homedir(), "Orion");
  // If the stored path is under legacy root but current is vault root, remap
  if (currentRoot !== legacyRoot && storedPath.startsWith(legacyRoot + "/")) {
    const relative = storedPath.slice(legacyRoot.length);
    return currentRoot + relative;
  }
  return storedPath;
}

/**
 * R9 follow-up (Phase 8): resolve a PARA entity path to its BUNDLE DIRECTORY for
 * reindex, mirroring Rust `para_invoke::bundle_dir_for_reindex`. A create-entity
 * resource is a folder bundle (`_meta.yaml`/`index.md` manifest + CLAUDE.md +
 * body), and the reindex queue's recursive walk (`reindex_queue::index_one_path`)
 * only reindexes the whole bundle when handed the DIRECTORY — a single
 * `_meta.yaml` path would index just the manifest and miss the body. So strip a
 * trailing manifest filename; pass any other path (already a directory) through.
 * Cross-platform via node:path basename/dirname.
 *
 * @param {string} p - Entity path (bundle dir, `_meta.yaml`, or `index.md`)
 * @returns {string} The bundle directory to enqueue.
 */
function bundleDirForReindex(p) {
  const name = basename(p).toLowerCase();
  if (name === "_meta.yaml" || name === "index.md") {
    return dirname(p);
  }
  return p;
}

// IMPL-006: Stopwords for the proactive_context tokenizer.
// Hand-curated English closed-class words. Kept small (~45 entries) so
// we retain signal words like "auth", "react", "schema" while dropping
// filler. `extractPromptKeywords` below keeps its own richer list for the
// memory-awareness hook's separate heuristic path.
const PROACTIVE_CONTEXT_STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "of",
  "to",
  "for",
  "and",
  "or",
  "in",
  "on",
  "at",
  "by",
  "from",
  "with",
  "as",
  "is",
  "are",
  "was",
  "were",
  "it",
  "this",
  "that",
  "these",
  "those",
  "i",
  "you",
  "he",
  "she",
  "we",
  "they",
  "me",
  "him",
  "her",
  "us",
  "them",
  "my",
  "your",
  "his",
  "its",
  "our",
  "their",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "but",
  "not",
  "no",
  "if",
  "then",
  "so",
  "than",
]);

/**
 * Tokenize a free-form context string into up to 10 keywords.
 * IMPL-006: lowercase → split on non-alphanumeric → drop < 3 chars →
 * drop stopwords → dedupe (order-preserving) → top 10.
 *
 * @param {string} context
 * @returns {string[]} keywords in original order
 */
function tokenizeProactiveContext(context) {
  if (!context || typeof context !== "string") return [];
  const lowered = context.toLowerCase();
  // Split on any non-alphanumeric run.
  const raw = lowered.split(/[^a-z0-9]+/).filter(Boolean);
  const seen = new Set();
  const keywords = [];
  for (const word of raw) {
    if (word.length < 3) continue;
    if (PROACTIVE_CONTEXT_STOPWORDS.has(word)) continue;
    if (seen.has(word)) continue;
    seen.add(word);
    keywords.push(word);
    if (keywords.length >= 10) break;
  }
  return keywords;
}

// SEC-1: Regex-based secrets scrubber for session content
const SECRET_PATTERNS = [
  /sk-ant-[a-zA-Z0-9-_]{20,}/g,
  /sk-[a-zA-Z0-9]{32,}/g,
  /ghp_[a-zA-Z0-9]{36,}/g,
  /ghu_[a-zA-Z0-9]{36,}/g,
  /AKIA[A-Z0-9]{16}/g,
  /eyJ[a-zA-Z0-9_-]{50,}\.[a-zA-Z0-9_-]{50,}/g,
  /xox[bpsar]-[a-zA-Z0-9-]{10,}/g,
  /[a-zA-Z0-9_-]*[Ss]ecret[a-zA-Z0-9_-]*\s*[:=]\s*['"][^'"]{8,}['"]/g,
];

function scrubSecrets(text) {
  if (!text || typeof text !== "string") return text;
  let scrubbed = text;
  for (const pattern of SECRET_PATTERNS) {
    scrubbed = scrubbed.replace(pattern, "[REDACTED]");
  }
  return scrubbed;
}

/**
 * Wrap a text string as an MCP CallToolResult.
 * The MCP CallToolResult schema requires an object with a content array,
 * not a bare string.
 * @param {string} text - The text content to return
 * @param {boolean} [isError=false] - Whether this is an error result
 * @returns {{ content: Array<{type: string, text: string}>, isError?: boolean }}
 */
function textResult(text, isError = false) {
  const result = { content: [{ type: "text", text }] };
  if (isError) result.isError = true;
  return result;
}

/**
 * Wrap a structured value (object/array) as an MCP CallToolResult.
 * Stringifies the value as pretty JSON inside the SDK's required
 * `content[].text` envelope so Claude can parse it directly.
 *
 * @param {unknown} value - The structured payload to return.
 * @returns {{ content: Array<{type: string, text: string}> }}
 */
function jsonResult(value) {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}

/**
 * Resolve a loosely-specified entity reference (raw id / slug / name) against a
 * candidate list to an exact entity. PURE — unit-testable. Match precedence:
 * exact id → exact slug → exact name → substring (slug|name). Case-insensitive.
 * Returns the matched candidate `{id,name,slug}` or null.
 *
 * Why: `knowledge_graph` `op='query'` keys on an EXACT `entity_id`; the agent
 * frequently guesses a slug/name (e.g. `proj_orion` for `proj_orion-launch-2026`)
 * → `memory_edge_query` returns nothing → a bare empty graph. This recovers the
 * id so the query lands on the first try.
 */
export function resolveEntityCandidate(candidates, raw) {
  if (!raw || !Array.isArray(candidates)) return null;
  const q = String(raw).trim().toLowerCase();
  if (!q) return null;
  const eq = (v) => (v || "").toLowerCase() === q;
  const has = (v) => (v || "").toLowerCase().includes(q);
  return (
    candidates.find((c) => eq(c.id)) ||
    candidates.find((c) => eq(c.slug)) ||
    candidates.find((c) => eq(c.name)) ||
    candidates.find((c) => has(c.slug) || has(c.name)) ||
    null
  );
}

/**
 * List PARA entities across project/area/resource as `{id, name, slug}` for
 * graph entity resolution + the empty-result hint. Fail-soft per type
 * (logs + skips). `slug` is the bundle-dir basename of `path`.
 */
export async function listGraphEntities(invoke, log) {
  const out = [];
  const paraRead = createParaRead(invoke, { log });
  for (const type of ["project", "area", "resource"]) {
    try {
      const res = await paraRead("para_list_entities", { type, limit: 200 });
      for (const e of res?.entities || []) {
        const slug =
          String(e.path || "")
            .split(/[\\/]/)
            .filter(Boolean)
            .pop() || "";
        out.push({ id: e.id, name: e.name || "", slug });
      }
    } catch (err) {
      log?.(`[knowledge_graph] entity list (${type}) failed: ${err.message}`);
    }
  }
  return out;
}

const TASK_STATUS_LABELS = {
  todo: "todo",
  queued: "queued",
  in_progress: "in progress",
  done: "done",
  blocked: "blocked",
};

const LEGACY_TASK_STATUS_MAP = {
  registered: "todo",
  planned: "todo",
  executing: "in_progress",
  paused: "blocked",
  failed: "blocked",
  completed: "done",
};

const TASK_OPEN_STATUSES = new Set(["todo", "queued", "in_progress", "blocked"]);

function localDateString(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeTaskStatus(status) {
  if (typeof status !== "string") return null;
  if (Object.prototype.hasOwnProperty.call(TASK_STATUS_LABELS, status)) return status;
  return LEGACY_TASK_STATUS_MAP[status] || null;
}

function normalizeStatusCounts(statusCounts = {}) {
  const normalized = {};
  for (const [status, count] of Object.entries(statusCounts || {})) {
    const key = normalizeTaskStatus(status) || status || "unknown";
    normalized[key] = (normalized[key] || 0) + Number(count || 0);
  }
  return normalized;
}

function summarizeTaskResult(result, todayDate = localDateString()) {
  const tasks = Array.isArray(result) ? result : result?.tasks || [];
  const statusCounts = normalizeStatusCounts(result?.statusCounts);

  if (!result?.statusCounts) {
    for (const task of tasks) {
      const status = normalizeTaskStatus(task.status) || task.status || "unknown";
      statusCounts[status] = (statusCounts[status] || 0) + 1;
    }
  }

  const sampleOpenCount = tasks.filter((task) => {
    const status = normalizeTaskStatus(task.status) || task.status;
    return !task.isArchived && !task.is_archived && TASK_OPEN_STATUSES.has(status);
  }).length;
  const sampleOverdueCount = tasks.filter((task) => {
    const status = normalizeTaskStatus(task.status) || task.status;
    const due = task.dueDate || task.due_date;
    return !task.isArchived && !task.is_archived && TASK_OPEN_STATUSES.has(status) && due && due < todayDate;
  }).length;

  return {
    tasks,
    count: Number.isFinite(result?.count) ? Number(result.count) : tasks.length,
    statusCounts,
    openCount: Number.isFinite(result?.openCount) ? Number(result.openCount) : sampleOpenCount,
    overdueCount: Number.isFinite(result?.overdueCount) ? Number(result.overdueCount) : sampleOverdueCount,
  };
}

function formatTaskCountSummary(stats) {
  if (!stats.count) return "No tasks found.";

  const parts = [];
  for (const status of ["todo", "queued", "in_progress", "blocked", "done"]) {
    const count = stats.statusCounts[status] || 0;
    if (count > 0) parts.push(`${count} ${TASK_STATUS_LABELS[status]}`);
  }
  for (const [status, count] of Object.entries(stats.statusCounts)) {
    if (TASK_STATUS_LABELS[status] || !count) continue;
    parts.push(`${count} ${status}`);
  }

  return parts.length > 0
    ? `${stats.count} tasks: ${parts.join(", ")}`
    : `${stats.count} tasks.`;
}

function formatOverviewWithExactCounts({ projects, tasks, inbox }, todayDate = localDateString()) {
  const sections = [];

  const projectList = projects?.entities || [];
  const activeProjects = projectList.filter((p) => p.status !== "archived" && p.status !== "completed");
  sections.push(`Projects: ${activeProjects.length} active`);
  if (activeProjects.length > 0) {
    const names = activeProjects.slice(0, 5).map((p) => p.name || p.slug);
    sections.push(`  ${names.join(", ")}${activeProjects.length > 5 ? ` (+${activeProjects.length - 5} more)` : ""}`);
  }

  const taskStats = summarizeTaskResult(tasks, todayDate);
  sections.push(`Tasks: ${taskStats.openCount} open${taskStats.overdueCount > 0 ? ` (${taskStats.overdueCount} overdue)` : ""}`);

  const statusParts = [];
  for (const status of ["todo", "queued", "in_progress", "blocked"]) {
    const count = taskStats.statusCounts[status] || 0;
    if (count > 0) statusParts.push(`${count} ${TASK_STATUS_LABELS[status]}`);
  }
  if (statusParts.length > 0) sections.push(`  ${statusParts.join(", ")}`);

  const inboxItems = inbox?.items || [];
  const unprocessed = inboxItems.filter((item) => !item.processed);
  sections.push(`Inbox: ${unprocessed.length} unprocessed`);

  return sections.join("\n");
}

/**
 * Create the orion MCP server with the standard memory + PARA + session tools.
 *
 * IMPL-008 gating context (sessionType, spawnDepth, allowSpawn):
 *   These three fields control whether the (forthcoming, IMPL-009)
 *   `spawn_session` tool is included in the returned server's tools array.
 *   They have NO effect on any other tool — when missing they default to
 *   safe values (sessionType='ad-hoc', spawnDepth=0, allowSpawn=false), so
 *   the worst case is that spawn_session is omitted, which is the secure
 *   default.
 *
 *   - sessionType: 'chat' | 'ad-hoc' | 'project' | 'cron' | 'agent' | string
 *   - spawnDepth: 0 for top-level user sessions, N for N-deep spawned children
 *   - allowSpawn: boolean — pre-computed by handler.mjs as
 *                 (sessionType === 'chat' && spawnDepth === 0)
 *
 * @param {object} deps
 * @param {function} deps.log
 * @param {function} deps.tool
 * @param {function} deps.createSdkMcpServer
 * @param {function} deps.invoke
 * @param {function} [deps.emit]
 * @param {function} [deps.getRequestId]
 * @param {function} [deps.getConversationId]
 * @param {string} [deps.sessionType='ad-hoc']
 * @param {number} [deps.spawnDepth=0]
 * @param {boolean} [deps.allowSpawn=false]
 * @returns {McpSdkServerConfigWithInstance}
 */
export function createMemoryMcpServer({
  log,
  tool,
  createSdkMcpServer,
  invoke,
  emit,
  getRequestId,
  getConversationId,
  // IMPL-008: gating context for spawn_session (IMPL-009).
  // Defaults are deliberately the most-restrictive: when handler.mjs forgets
  // to thread these through, spawn_session ends up omitted (fail-safe).
  sessionType = "ad-hoc",
  spawnDepth = 0,
  allowSpawn = false,
  // Phase 3a (MEM-01): per-agent accumulation memory (the `remember` tool).
  // `agentSlug` = the active top-level agent (null/unset → default-Orion
  // bucket). `vaultRoot` = the vault to write under (null → write skipped
  // gracefully, boot-before-auth). Both threaded from the two call sites
  // (query/neutral-mcp-catalog.mjs; engine/mcp-bridge.mjs extractMcpToolDefs).
  agentSlug = null,
  vaultRoot = null,
}) {
  // SID-121: direct-SQL reads for task_list / para_list_entities /
  // para_list_inbox; every other command passes through to invoke unchanged.
  const paraRead = createParaRead(invoke, { log });

  // Handler for knowledge_search
  const knowledgeSearchSchema = z.object({
    query: z.string(),
    maxResults: z.number().optional(),
    source: z.string().optional(),
    entityId: z.string().optional(),
    minImportance: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe(
        "Minimum importance threshold (0.0-1.0). Only return chunks with importance >= this value.",
      ),
    topics: z
      .array(z.string())
      .optional()
      .describe(
        "Topic filter. Chunks with matching topics get a relevance boost.",
      ),
    includeConsolidations: z
      .boolean()
      .optional()
      .describe(
        "Include synthesized cross-entity insights in results (1.2x relevance boost).",
      ),
    includeRelated: z
      .boolean()
      .optional()
      .describe(
        "Include 1-hop edge neighbors of the top hit's entity_id (via memory_edges, strength > 0.2). Appended after primary hits with 0.2x score boost.",
      ),
  });

  async function handleKnowledgeSearch(input) {
    try {
      const results = await invoke("memory_search", {
        query: input.query,
        maxResults: input.maxResults || 5,
        source: input.source === "all" ? undefined : input.source,
        entityId: input.entityId,
        minImportance: input.minImportance,
        topics: input.topics,
        includeConsolidations: input.includeConsolidations,
        // IMPL-008: forward the opt-in 1-hop edge traversal flag. camelCase at the
        // JS boundary; memory_invoke.rs maps it to SearchFilters.include_related.
        includeRelated: input.includeRelated,
      });
      if (!results || results.length === 0) {
        return textResult("No relevant memories found.");
      }
      return textResult(
        results
          .map((r, i) => {
            const displayPath = normalizeMemoryPath(r.path);
            const sourceLabel =
              r.source === "consolidation"
                ? "insight"
                : r.source === "agent-memory"
                  ? "memory"
                  : r.source;
            return `[${i + 1}] (score: ${r.score.toFixed(2)}, source: ${sourceLabel})${displayPath ? ` [${displayPath}]` : ""}\n${r.snippet}`;
          })
          .join("\n\n"),
      );
    } catch (err) {
      return textResult(`Error searching memory: ${err.message}`, true);
    }
  }

  const knowledgeSearchTool = tool(
    "knowledge_search",
    "Search memory and knowledge base for relevant past context, learnings, and conversations. Use when you need to recall user preferences, find prior discussions, or search stored knowledge.",
    knowledgeSearchSchema,
    handleKnowledgeSearch,
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  // recall alias REMOVED 2026-05-28 — was a redundant alias of knowledge_search; prompt migration complete
  //
  // Phase 3a (MEM-01): `remember` REINSTATED — but it now appends MARKDOWN to a
  // per-agent accumulation bundle, NOT to memory_chunks (the RAG DB). The old
  // remember (removed 4eb2ad66) wrote chunks; this one writes
  // `<vault>/.orion/agent-memory/<slug>/MEMORY.md` via in-sidecar fs (bypasses
  // the sandbox). Indexing markdown → chunks is a separate later pass (3e).
  // Bare-name `remember` resolves on BOTH engines (no bridged collision).
  const rememberSchema = z.object({
    content: z
      .string()
      .describe(
        "The durable fact, decision, or learning to remember (markdown allowed).",
      ),
    kind: z
      .enum(["fact", "episode"])
      .optional()
      .describe(
        "'fact' for stable knowledge/decisions (default); 'episode' for a notable event in this session.",
      ),
    tags: z
      .array(z.string())
      .optional()
      .describe("Optional short tags for later retrieval (e.g. ['preference', 'auth'])."),
  });

  async function handleRemember(input) {
    try {
      // Resolve the vault root: prefer the threaded value, else the live
      // write-path resolver (null when no vault → skip gracefully).
      const resolvedVault = vaultRoot || requireVaultRoot();
      const conversationId =
        typeof getConversationId === "function" ? getConversationId() : null;
      if (input.kind === "episode") {
        const result = appendJournalEntry({
          vaultRoot: resolvedVault,
          content: input.content,
          kind: "episode",
          tags: input.tags,
          source: "journal",
          conversationId,
          invoke,
        });
        if (!result.ok) {
          if (result.reason === "no vault root") {
            return textResult(
              "Memory not saved: no active vault yet. Try again once signed in.",
              true,
            );
          }
          return textResult(`Could not log to journal: ${result.reason}`, true);
        }
        return textResult(`Logged to journal (${result.date}).`);
      }

      const result = appendAgentMemory({
        vaultRoot: resolvedVault,
        agentSlug,
        content: input.content,
        kind: input.kind || "fact",
        tags: input.tags,
        source: "agent",
        conversationId,
        // VAL-003: thread the invoke bridge so the write fires the enqueue-only
        // index_path signal (fail-soft) and the fact is searchable next query.
        invoke,
      });
      if (!result.ok) {
        if (result.reason === "no vault root") {
          return textResult(
            "Memory not saved: no active vault yet. Try again once signed in.",
            true,
          );
        }
        return textResult(`Could not save memory: ${result.reason}`, true);
      }
      const trimNote = result.trimmed
        ? " (oldest entries were trimmed to stay within the memory cap)"
        : "";
      return textResult(
        `Remembered (kind: ${input.kind || "fact"}) for agent '${result.slug}'.${trimNote}`,
      );
    } catch (err) {
      return textResult(`Error saving memory: ${err.message}`, true);
    }
  }

  const rememberTool = tool(
    "remember",
    "Durably remember a fact, decision, or learning in your own per-agent memory (a markdown store that persists across conversations). Use for stable knowledge worth recalling later — user preferences, decisions and their rationale, hard-won fixes — NOT for chit-chat or transient details. Reads come from knowledge_search; this is the WRITE side.",
    rememberSchema,
    handleRemember,
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  // R9 (Phase 8): make an externally-written vault file searchable NOW. The
  // capture sink (`orion para capture-resource`) runs in the CLI, which has NO
  // bridge to the in-process reindex queue (reindex_queue.rs is an mpsc channel
  // reachable only from the long-running sidecar), so the sink returns
  // `needsReindex: true` and stops. The capture SKILLS close that seam by
  // calling THIS tool — which DOES have the invoke bridge — with the path the
  // sink wrote, mirroring the VAL-003 enqueue-only `index_path` signal the
  // `remember` tool fires. Path-scoped, idempotent, fail-soft.
  const reindexSchema = z.object({
    path: z
      .string()
      .describe(
        "Absolute path to (re)index. For `scope: 'file'` (default) this is the single file path the sink returned (e.g. from `orion para capture-resource`). For `scope: 'entity'` this is the entity's bundle directory — or its `_meta.yaml`/`index.md` — as returned by `orion para create-entity`.",
      ),
    scope: z
      .enum(["file", "entity"])
      .optional()
      .describe(
        "What `path` points at. 'file' (default) = one written file (the capture-sink case); indexed as-is. 'entity' = a PARA folder-entity from `orion para create-entity` (a bundle of manifest + body); the whole bundle DIRECTORY is indexed recursively, so a `_meta.yaml`/`index.md` path is resolved to its directory first (the body is never missed).",
      ),
  });
  async function handleReindex(input) {
    const rawPath = input?.path;
    if (typeof rawPath !== "string" || rawPath.length === 0) {
      return textResult(
        "Reindex skipped: a non-empty file path is required.",
        true,
      );
    }
    if (typeof invoke !== "function") {
      return textResult(
        `Reindex unavailable (no memory bridge in this session); ${rawPath} will be indexed at the next reindex.`,
        true,
      );
    }
    // For an entity bundle, resolve the manifest path → bundle DIRECTORY so the
    // queue's recursive walk indexes the whole bundle (manifest + body), and tag
    // it `source: 'para'` to match how PARA entities are normally indexed
    // (Rust enqueue_entity_reindex). A capture FILE is indexed as-is (`capture`).
    const isEntity = input?.scope === "entity";
    const path = isEntity ? bundleDirForReindex(rawPath) : rawPath;
    const source = isEntity ? "para" : "capture";
    try {
      const result = await invoke("index_path", {
        path,
        source,
        entityType: "resource",
      });
      const enqueued = result && result.enqueued;
      return textResult(
        enqueued
          ? `Reindex enqueued for ${path} — searchable on the next query.`
          : `Reindex signal sent for ${path} (queue not ready; it will be picked up at the next reindex).`,
      );
    } catch (err) {
      // Fail-soft: the file is already written; surface the issue but never
      // claim the save itself failed.
      return textResult(
        `Could not enqueue reindex for ${path}: ${err.message}. The file is saved and will be indexed at the next reindex.`,
        true,
      );
    }
  }
  const reindexTool = tool(
    "reindex",
    "Make a just-written or externally-dropped vault file searchable NOW by enqueueing it for (re)indexing into the knowledge base. Call it right after writing OUTSIDE the normal entity path: for a captured file (e.g. after `orion para capture-resource` files a new Resource, deduped:false) pass its `path` (default `scope: 'file'`); for a PARA folder-entity (e.g. after `orion para create-entity` creates a Resource) pass its bundle directory with `scope: 'entity'` so the whole bundle (manifest + body) is indexed. Path-scoped and fail-soft: it returns immediately and the content becomes searchable on the next query. It is NOT a full-vault rebuild (that is Settings → Memory → Reindex now).",
    reindexSchema,
    handleReindex,
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  const userProfileTool = tool(
    "user_profile",
    "Get consolidated user preferences, patterns, and context. Use to personalize responses.",
    z.object({}),
    async () => {
      try {
        const [prefs, results] = await Promise.all([
          invoke("memory_get_by_type", {
            memoryType: "USER_PREFERENCE",
            limit: 20,
          }),
          invoke("memory_search", {
            query: "user preferences patterns routines",
            maxResults: 10,
            source: "learning",
            minScore: 0.0,
          }),
        ]);
        return textResult(formatUserProfile(prefs, results));
      } catch (err) {
        return textResult(`Error loading user profile: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  // Session read tools (sessions_list, session_history, session_context) REMOVED in Phase 6.
  // Migrated to CLI: `orion session list`, `orion session history`, `orion session context`.

  // Phase 5: Project auto-selection tool
  const selectProjectTool = tool(
    "select_project",
    `Select a PARA project as the active context for this conversation.
On every first message, assess whether the user's request relates to an existing project (check the PARA snapshot for project names). If it likely matches a project — even if not an exact keyword match — call this tool to set the project context. The UI will auto-switch to show the project in the sidebar.
Prefer making a reasonable guess over leaving the session unlinked. Most messages relate to an active project. Only skip if the message is truly generic (greetings, general questions).`,
    z
      .object({
        projectSlug: z
          .string()
          .optional()
          .describe("Directory name (slug) of the project"),
        projectName: z
          .string()
          .optional()
          .describe("Display name of the project"),
      })
      .refine((data) => data.projectSlug || data.projectName, {
        message: "Provide either projectSlug or projectName",
      }),
    async (input) => {
      const projectsDir = join(getOrionHome(), "Projects");
      let slug = input.projectSlug;
      let projectPath = null;

      if (slug) {
        projectPath = join(projectsDir, slug);
        if (!existsSync(projectPath)) {
          return textResult(`Error: Project not found: ${slug}`, true);
        }
      } else {
        // Name-based lookup: scan project dirs for matching _meta.yaml name
        try {
          const dirs = readdirSync(projectsDir, { withFileTypes: true }).filter(
            (d) => d.isDirectory() && !d.name.startsWith("."),
          );
          for (const d of dirs) {
            const entityDir = join(projectsDir, d.name);
            const indexMd = join(entityDir, "index.md");
            const metaPath = existsSync(indexMd)
              ? indexMd
              : join(entityDir, "_meta.yaml");
            try {
              const content = readFileSync(metaPath, "utf-8");
              const rawName = readManifest(content).data?.name;
              const name =
                rawName === undefined || rawName === null
                  ? d.name
                  : typeof rawName === "string"
                    ? rawName.trim()
                    : String(rawName);
              if (name.toLowerCase() === input.projectName.toLowerCase()) {
                slug = d.name;
                projectPath = join(projectsDir, d.name);
                break;
              }
            } catch {
              /* skip dirs without _meta.yaml */
            }
          }
        } catch {
          /* projects dir missing */
        }

        if (!slug) {
          return textResult(
            `Error: No project found with name "${input.projectName}"`,
            true,
          );
        }
      }

      // Resolve external path if project links to an outside folder.
      // Block-aware manifest read: prefer index.md (migrated), fall back to
      // _meta.yaml (legacy). readManifest() parses both formats, so an
      // index.md-only entity's external_path is no longer missed.
      let resolvedProjectPath = projectPath;
      try {
        const indexMd = join(projectPath, "index.md");
        const manifestPath = existsSync(indexMd)
          ? indexMd
          : join(projectPath, "_meta.yaml");
        const manifestContent = readFileSync(manifestPath, "utf-8");
        const rawExtPath = readManifest(manifestContent).data?.external_path;
        if (typeof rawExtPath === "string") {
          const extPath = rawExtPath.trim();
          if (extPath && existsSync(extPath)) {
            resolvedProjectPath = extPath;
          }
        }
      } catch {
        /* manifest missing or unreadable — use vault path */
      }

      // Emit projectContextChange event — reuses same pipeline as project-detect-hook
      if (emit) {
        emit({
          type: "projectContextChange",
          id: getRequestId?.() || "",
          conversationId: getConversationId?.() || "",
          projectPath: resolvedProjectPath,
          projectSlug: slug,
          action: "selected",
        });
      }

      log(
        `[SELECT-PROJECT] Project selected: ${slug} at ${resolvedProjectPath}`,
      );
      return textResult(
        `Project selected: ${slug}. The UI will update to show this project.`,
      );
    },
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  // knowledge_insights tool REMOVED 2026-05-28 — read memory_consolidations, whose only
  // writer (the ambient consolidation-engine) was deleted 2026-05-27, so it always returned
  // "no insights". proactive_context (includeConsolidations:true) covers the surviving rows.

  // ── PARA MCP Tools (Phase 3) ──────────────────────────────────────────

  /**
   * query_para — Read projects, tasks, areas, inbox, or get an overview.
   * Returns pre-formatted text optimized for conversation context.
   */
  const queryParaTool = tool(
    "query_para",
    `Query PARA data: projects, tasks, areas, or inbox. Returns pre-formatted text optimized for conversation.
Use scope to select what to query. Use detail to control verbosity:
- "counts": Just totals (fastest, smallest context)
- "summary": Title + status + priority per item (default)
- "full": All fields including notes, activity, dates
Use filter to narrow results by project, status, assignee, priority, or due date.`,
    z.object({
      scope: z
        .enum(["projects", "tasks", "areas", "resources", "inbox", "overview"])
        .describe("What to query"),
      detail: z
        .enum(["counts", "summary", "full"])
        .default("summary")
        .describe("Response verbosity"),
      filter: z
        .object({
          projectId: z.string().optional().describe("Project ID or slug"),
          areaId: z.string().optional().describe("Area ID or slug"),
          status: z
            .string()
            .optional()
            .describe(
              "Filter by status: todo, queued, in_progress, done, blocked",
            ),
          priority: z
            .union([z.number(), z.string()])
            .optional()
            .describe(
              "Filter by priority: 1-5 or urgent/high/medium/low/lowest",
            ),
          assignee: z
            .string()
            .optional()
            .describe("Filter by assignee: user, orion, collaborative"),
          today: z
            .boolean()
            .optional()
            .describe("Only tasks due/scheduled today"),
        })
        .optional(),
      limit: z
        .number()
        .min(1)
        .max(50)
        .optional()
        .describe("Max items (default: 20)"),
    }),
    async (input) => {
      try {
        const typeMap = {
          projects: "project",
          areas: "area",
          resources: "resource",
        };

        if (input.scope === "tasks") {
          const detail = input.detail || "summary";
          const todayDate = localDateString();
          const result = await paraRead("task_list", {
            projectId: input.filter?.projectId,
            areaId: input.filter?.areaId,
            status: input.filter?.status,
            priority: input.filter?.priority,
            assignee: input.filter?.assignee,
            todayOnly: input.filter?.today,
            todayDate: input.filter?.today ? todayDate : undefined,
            includeCounts: detail === "counts",
            limit: input.limit || 20,
          });
          if (detail === "counts") {
            return textResult(formatTaskCountSummary(summarizeTaskResult(result, todayDate)));
          }
          const tasks = Array.isArray(result) ? result : result?.tasks || [];
          return textResult(formatTasks(tasks, detail));
        }

        if (input.scope === "inbox") {
          const result = await paraRead("para_list_inbox", {
            limit: input.limit || 20,
          });
          return textResult(
            formatInbox(result?.items || [], input.detail || "summary"),
          );
        }

        if (input.scope === "overview") {
          const todayDate = localDateString();
          const [projects, tasks, inbox] = await Promise.all([
            paraRead("para_list_entities", { type: "project", limit: 50 }),
            paraRead("task_list", { limit: 20, includeCounts: true, todayDate }),
            paraRead("para_list_inbox", { limit: 50 }),
          ]);
          return textResult(formatOverviewWithExactCounts({ projects, tasks, inbox }, todayDate));
        }

        // projects | areas | resources
        const type = typeMap[input.scope];
        if (!type) return textResult(`Invalid scope: ${input.scope}`, true);

        const result = await paraRead("para_list_entities", {
          type,
          status: input.filter?.status,
          limit: input.limit || 20,
        });

        const entities = result?.entities || [];
        const detail = input.detail || "summary";

        // Enrich projects with task counts, linked resources, area names
        if (type === "project" && detail !== "counts" && entities.length > 0) {
          const enriched = [];
          for (const project of entities) {
            let taskCounts = {};
            let linkedResources = [];
            let areaName = null;

            try {
              // Get exact task counts grouped by canonical status for this project.
              const taskResult = await paraRead("task_list", {
                projectId: project.id,
                limit: 20,
                includeCounts: true,
                todayDate: localDateString(),
              });
              taskCounts = summarizeTaskResult(taskResult).statusCounts;
            } catch {
              /* skip enrichment on error */
            }

            try {
              // Resolve area name if area_id is set
              if (project.areaId || project.area_id) {
                const areaResult = await paraRead("para_list_entities", {
                  type: "area",
                  limit: 50,
                });
                const areas = areaResult?.entities || [];
                const area = areas.find(
                  (a) => a.id === (project.areaId || project.area_id),
                );
                if (area) areaName = area.name;
              }
            } catch {
              /* skip */
            }

            enriched.push(
              formatProjectSummary(
                project,
                taskCounts,
                linkedResources,
                areaName,
              ),
            );
          }
          return textResult(
            enriched.map((line, i) => `${i + 1}. ${line}`).join("\n"),
          );
        }

        return textResult(formatEntities(entities, type, detail));
      } catch (err) {
        return textResult(`Error querying PARA: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  /**
   * manage_task — Create, update, complete, or archive tasks.
   */
  const manageTaskTool = tool(
    "manage_task",
    `Create, update, complete, or archive tasks. Returns a confirmation message.
- create: requires title. Optional: priority, projectId, areaId, dueDate, doDate, assignee, notes, tags, blockedBy
- update: requires taskId. Include only fields to change.
- complete: requires taskId. Marks as done.
- archive: requires taskId. Soft-deletes.`,
    z.object({
      action: z.enum(["create", "update", "complete", "archive"]),
      taskId: z
        .string()
        .optional()
        .describe("Required for update/complete/archive"),
      title: z.string().optional().describe("Task title (required for create)"),
      status: z
        .string()
        .optional()
        .describe("New status: todo, queued, in_progress, done, blocked"),
      priority: z.union([z.number(), z.string()]).optional(),
      projectId: z
        .string()
        .optional()
        .describe("Project ID or slug to link task"),
      areaId: z.string().optional().describe("Area ID or slug"),
      dueDate: z.string().optional().describe("Due date YYYY-MM-DD"),
      doDate: z.string().optional().describe("Planned work date YYYY-MM-DD"),
      assignee: z.string().optional().describe("user, orion, or collaborative"),
      notes: z.string().optional(),
      tags: z.array(z.string()).optional(),
      blockedBy: z.string().optional(),
    }),
    async (input) => {
      try {
        if (input.action === "create") {
          if (!input.title)
            return textResult("title is required for create", true);

          // Resolve entityPath from projectId if available
          let entityPath = "";
          if (input.projectId) {
            try {
              const { entityDir } = findEntityBySlug(input.projectId);
              entityPath = entityDir;
            } catch {
              // Fall through — Rust will use projectId directly
            }
          }

          const result = await invoke("task_create", {
            title: input.title,
            entityPath,
            priority: input.priority,
            status: input.status || "todo",
            dueDate: input.dueDate,
            doDate: input.doDate,
            assignee: input.assignee,
            notes: input.notes,
            tags: input.tags ? JSON.stringify(input.tags) : undefined,
            blockedBy: input.blockedBy,
            projectId: input.projectId,
            areaId: input.areaId,
          });
          const taskId = result?.id || result?.taskId || "unknown";
          return textResult(`Created task: "${input.title}" (${taskId})`);
        }

        if (input.action === "update") {
          if (!input.taskId)
            return textResult("taskId is required for update", true);
          const changes = {};
          for (const key of [
            "title",
            "status",
            "priority",
            "dueDate",
            "doDate",
            "assignee",
            "notes",
            "blockedBy",
            "projectId",
            "areaId",
          ]) {
            if (input[key] !== undefined) changes[key] = input[key];
          }
          if (input.tags !== undefined)
            changes.tags = JSON.stringify(input.tags);
          await invoke("task_update", { taskId: input.taskId, ...changes });
          return textResult(
            `Updated task ${input.taskId}: ${Object.keys(changes).join(", ")}`,
          );
        }

        if (input.action === "complete") {
          if (!input.taskId)
            return textResult("taskId is required for complete", true);
          await invoke("task_complete", { taskId: input.taskId });
          return textResult(`Completed task ${input.taskId}`);
        }

        if (input.action === "archive") {
          if (!input.taskId)
            return textResult("taskId is required for archive", true);
          await invoke("task_delete", { taskId: input.taskId });
          return textResult(`Archived task ${input.taskId}`);
        }

        return textResult(`Unknown action: ${input.action}`, true);
      } catch (err) {
        return textResult(`Error managing task: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  /**
   * manage_entity — Create, update, or archive PARA entities (projects, areas, resources).
   * Filesystem scaffolding (directory + _meta.yaml + CLAUDE.md) is handled by operations.mjs.
   */
  const manageEntityTool = tool(
    "manage_entity",
    `Create, update, or archive PARA entities (projects, areas, resources).
Returns a confirmation message.
- create: requires type + name. Optional: description, kind, priority, deadline, template ('full' for .claude/rules/ scaffold)
- update: requires slug. Include only fields to change.
- archive: requires slug. Moves to Archive/. If the project has OPEN tasks the archive is refused until you pass openTaskAction — ask the USER which they want first (never decide silently): 'archive' freezes the open tasks with the project; 'move' + moveToProjectId re-parents them to a successor project.`,
    z.object({
      action: z.enum(["create", "update", "archive"]),
      openTaskAction: z
        .enum(["archive", "move"])
        .optional()
        .describe(
          "Project archive only — what to do with OPEN tasks. Ask the user before choosing.",
        ),
      moveToProjectId: z
        .string()
        .optional()
        .describe(
          "Target project id (proj_xxx) for openTaskAction 'move'",
        ),
      type: z
        .enum(["project", "area", "resource"])
        .optional()
        .describe("Entity type (required for create)"),
      slug: z
        .string()
        .optional()
        .describe("Entity slug (required for update/archive)"),
      name: z
        .string()
        .optional()
        .describe("Display name (required for create)"),
      status: z.string().optional(),
      priority: z.string().optional(),
      description: z.string().optional(),
      kind: z
        .string()
        .optional()
        .describe(
          "software, writing, business, learning, creative, event, research, general",
        ),
      deadline: z.string().optional().describe("YYYY-MM-DD"),
      template: z
        .string()
        .optional()
        .describe("'full' to scaffold .claude/rules/ (projects only)"),
      // Resource-only fields (inert for projects/areas — buildMetaYaml gates
      // them to type==='resource'; createEntity routes them only via
      // resourceFields). The controlled sub-type vocabulary lives in the enum.
      resourceType: z
        .enum(["bookmark", "paper", "transcript", "note", "collection"])
        .optional()
        .describe(
          "Resource sub-type (resources only): bookmark|paper|transcript|note|collection",
        ),
      category: z
        .string()
        .optional()
        .describe("Resource category/topic (resources only)"),
      tags: z
        .string()
        .optional()
        .describe("Comma-separated tags (resources only)"),
      sourceUrl: z
        .string()
        .optional()
        .describe("Source URL for provenance + dedup (resources only)"),
    }),
    async (input) => {
      try {
        // Resolve vaultRoot inside the handler (not at registration time)
        // so extractMcpToolDefs doesn't trip on missing vault.
        const vaultRoot = getOrionHome();
        if (!vaultRoot)
          return textResult(
            "Cannot manage entity: no active vault. Sign in first.",
            true,
          );

        if (input.action === "create") {
          if (!input.type || !input.name)
            return textResult("type and name required for create", true);
          const result = await createEntity(invoke, log, {
            type: input.type,
            name: input.name,
            metadata: {
              description: input.description,
              kind: input.kind,
              priority: input.priority,
              deadline: input.deadline,
              template: input.template,
              // Resource handles (resourceFields in createEntity extracts these
              // for type==='resource'; ignored for project/area). Sub-type goes
              // to resourceType → the para_resources.type column.
              resourceType: input.resourceType,
              category: input.category,
              tags: input.tags,
              sourceUrl: input.sourceUrl,
            },
          });
          return textResult(
            `Created ${input.type}: ${result.name} at ${result.path}`,
          );
        }

        if (input.action === "update") {
          if (!input.slug) return textResult("slug required for update", true);
          const changes = {};
          for (const k of [
            "name",
            "status",
            "description",
            "priority",
            "deadline",
            "kind",
          ]) {
            if (input[k] !== undefined) changes[k] = input[k];
          }
          const result = await updateEntity(invoke, log, {
            slug: input.slug,
            changes,
          });
          return textResult(
            `Updated ${input.slug}: ${Object.keys(changes).join(", ")}`,
          );
        }

        if (input.action === "archive") {
          if (!input.slug) return textResult("slug required for archive", true);
          const result = await archiveEntity(invoke, log, {
            slug: input.slug,
            openTaskAction: input.openTaskAction,
            moveToProjectId: input.moveToProjectId,
          });
          return textResult(
            `Archived ${input.slug} from ${result.archivedFrom}/ to Archive/`,
          );
        }

        return textResult(`Unknown action: ${input.action}`, true);
      } catch (err) {
        return textResult(`Error managing entity: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  /**
   * link_entities — Link two PARA entities (resource <-> project, resource <-> area).
   */
  const linkEntitiesTool = tool(
    "link_entities",
    `Link two PARA entities. Supports resource<->project and resource<->area bindings.
Provide entity IDs (proj_xxx, res_xxx, area_xxx) or slugs.
Returns confirmation of the link created.`,
    z.object({
      fromId: z.string().describe("First entity ID or slug"),
      toId: z.string().describe("Second entity ID or slug"),
      relationship: z
        .string()
        .optional()
        .default("related")
        .describe("Relationship label"),
    }),
    async (input) => {
      try {
        // Resolve slugs to IDs if needed
        let fromId = input.fromId;
        let toId = input.toId;

        if (
          !fromId.startsWith("proj_") &&
          !fromId.startsWith("area_") &&
          !fromId.startsWith("res_")
        ) {
          try {
            const found = findEntityBySlug(fromId);
            if (found.currentMeta?.id) fromId = found.currentMeta.id;
          } catch {
            /* use slug as-is */
          }
        }
        if (
          !toId.startsWith("proj_") &&
          !toId.startsWith("area_") &&
          !toId.startsWith("res_")
        ) {
          try {
            const found = findEntityBySlug(toId);
            if (found.currentMeta?.id) toId = found.currentMeta.id;
          } catch {
            /* use slug as-is */
          }
        }

        await linkEntitiesOp(invoke, {
          fromId,
          toId,
          relationship: input.relationship,
        });
        return textResult(
          `Linked ${input.fromId} <-> ${input.toId} (${input.relationship || "related"})`,
        );
      } catch (err) {
        return textResult(`Error linking entities: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  /**
   * IMPL-W1-B: knowledge_graph — agent surface over memory_edges.
   *
   * Wraps the already-shipped Rust commands `memory_edge_upsert` and
   * `memory_edge_query` behind a single MCP tool with an `op` discriminator.
   * Sibling of `link_entities` (which handles structural PARA FKs): this tool
   * targets the weighted/typed semantic graph in `memory_edges`.
   *
   * Design constraints (BRS-memory-evolution synthesis §2):
   *   - Six edge types: belongs_to, depends_on, references, related_to,
   *     spawned_from, uses.
   *   - `source` is hardcoded to `'agent'` for this surface — agents cannot
   *     claim to write `user` / `inferred` / `yaml_sync` edges. Those values
   *     are reserved for explicit user action, classifier output (W1-E), and
   *     backfill (W1-A) respectively.
   *   - Strength is required (Rust rejects missing with `strength required
   *     (f64)` per memory_invoke.rs) and clamped to [0, 1].
   *   - `memory_edge_query` is 1-hop only in Rust. depth=2 is a JS-side
   *     expansion: query seed -> query each neighbor -> dedupe by composite
   *     key (fromId, toId, edgeType).
   */
  const knowledgeGraphTool = tool(
    "knowledge_graph",
    `Read or grow the semantic memory graph (memory_edges). Two operations:
- op='query' — return 1-hop or 2-hop neighbors of an entity. Use when surfacing related context during a reasoning step.
- op='link' — create/update an edge between two entities (source is always 'agent'). Use sparingly — only when you have genuinely observed a meaningful relationship. Over-linking dilutes graph quality.

This is the semantic graph. For structural PARA parent/child bindings (resource<->project, task<->project) use link_entities instead.`,
    z.object({
      op: z.enum(["query", "link"]),
      entity_id: z
        .string()
        .optional()
        .describe(
          "Seed entity ID for op='query' (proj_*, area_*, res_*, task_*, etc.)",
        ),
      depth: z
        .union([z.literal(1), z.literal(2)])
        .optional()
        .describe(
          "Graph traversal depth for op='query'. 1 = direct neighbors, 2 = neighbors-of-neighbors (deduped). Default 1.",
        ),
      edge_types: z
        .array(z.string())
        .optional()
        .describe(
          "Filter: only return edges whose edge_type is in this list (op='query').",
        ),
      min_strength: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe(
          "Filter: only return edges with strength >= this value (op='query').",
        ),
      from_id: z
        .string()
        .optional()
        .describe("Source entity ID for op='link'."),
      to_id: z.string().optional().describe("Target entity ID for op='link'."),
      edge_type: z
        .enum([
          "belongs_to",
          "depends_on",
          "references",
          "related_to",
          "spawned_from",
          "uses",
        ])
        .optional()
        .describe(
          "Edge type for op='link'. See synthesis section 2 for semantics.",
        ),
      strength: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe(
          "Edge strength for op='link' (0.0-1.0). Required on link. Typical: 0.4-0.5 for auto-inferred, 0.7+ for user-confirmed.",
        ),
      conversation_id: z
        .string()
        .optional()
        .describe("Optional conversation ID for op='link' — provenance trail."),
    }),
    async (input) => {
      try {
        if (input.op === "link") {
          if (!input.from_id || !input.to_id || !input.edge_type) {
            return textResult(
              "Error: op='link' requires from_id, to_id, and edge_type.",
              true,
            );
          }
          if (typeof input.strength !== "number") {
            return textResult(
              "Error: op='link' requires strength (0.0-1.0). The Rust bridge rejects missing strength.",
              true,
            );
          }
          // source is NON-NEGOTIABLE: agents write 'agent' edges only.
          // The user-supplied `source` (if any) is discarded — this is
          // intentional. `user` / `inferred` / `yaml_sync` are reserved for
          // non-agent callers.
          const upsertArgs = {
            fromId: input.from_id,
            toId: input.to_id,
            edgeType: input.edge_type,
            strength: input.strength,
            source: "agent",
          };
          if (input.conversation_id) {
            upsertArgs.conversationId = input.conversation_id;
          }
          await invoke("memory_edge_upsert", upsertArgs);
          return jsonResult({
            created: true,
            edge: {
              fromId: input.from_id,
              toId: input.to_id,
              edgeType: input.edge_type,
              strength: input.strength,
              source: "agent",
              conversationId: input.conversation_id,
            },
          });
        }

        if (input.op === "query") {
          if (!input.entity_id) {
            return textResult("Error: op='query' requires entity_id.", true);
          }
          const depth = input.depth ?? 1;
          const edgeTypeFilter =
            Array.isArray(input.edge_types) && input.edge_types.length > 0
              ? new Set(input.edge_types)
              : null;
          const minStrength =
            typeof input.min_strength === "number" ? input.min_strength : null;

          const applyFilters = (edges) => {
            let out = Array.isArray(edges) ? edges : [];
            if (edgeTypeFilter) {
              out = out.filter((e) =>
                edgeTypeFilter.has(e.edgeType || e.edge_type),
              );
            }
            if (minStrength !== null) {
              out = out.filter((e) => (e.strength ?? 0) >= minStrength);
            }
            return out;
          };

          let focusId = input.entity_id;
          let candidates = null;
          let hop1Raw = await invoke("memory_edge_query", {
            entityId: focusId,
          });
          // Resolution fallback: the given id is often a guessed slug/name. If it
          // matched no edges, resolve it against the PARA entity list and re-query
          // with the exact entity_id — the #1 cause of a bare empty graph result.
          if (!Array.isArray(hop1Raw) || hop1Raw.length === 0) {
            candidates = await listGraphEntities(invoke, log);
            const match = resolveEntityCandidate(candidates, input.entity_id);
            if (match && match.id && match.id !== focusId) {
              focusId = match.id;
              hop1Raw = await invoke("memory_edge_query", { entityId: focusId });
            }
          }
          const hop1 = applyFilters(hop1Raw);

          const seen = new Set();
          const edgeKey = (e) =>
            `${e.fromId || e.from_id}|${e.toId || e.to_id}|${e.edgeType || e.edge_type}`;
          const merged = [];
          for (const e of hop1) {
            const key = edgeKey(e);
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push(e);
          }

          if (depth === 2) {
            for (const e of hop1) {
              // 2e: recurse on the entity opposite the focus (`neighborId`),
              // not `toId` — a reverse hop-1 edge has `toId === focus`. Falls
              // back to `toId` for any pre-2e row lacking the field (forward).
              const neighborId =
                e.neighborId || e.neighbor_id || e.toId || e.to_id;
              if (!neighborId) continue;
              try {
                const subRaw = await invoke("memory_edge_query", {
                  entityId: neighborId,
                });
                const sub = applyFilters(subRaw);
                for (const s of sub) {
                  const key = edgeKey(s);
                  if (seen.has(key)) continue;
                  seen.add(key);
                  merged.push(s);
                }
              } catch (err) {
                log(
                  `[knowledge_graph] hop-2 sub-query failed for ${neighborId}: ${err.message}`,
                );
              }
            }
          }

          const entitySet = new Set();
          for (const e of merged) {
            const f = e.fromId || e.from_id;
            const t = e.toId || e.to_id;
            if (f) entitySet.add(f);
            if (t) entitySet.add(t);
          }

          if (merged.length === 0) {
            // Helpful hint instead of a bare empty result: list candidate ids so
            // the agent can re-query with an EXACT entity_id (and flag the
            // edge_types filter, which can exclude an entity's actual edges).
            if (!candidates) candidates = await listGraphEntities(invoke, log);
            const sample = candidates
              .slice(0, 15)
              .map((c) => `${c.id} — ${c.name || c.slug}`)
              .join("; ");
            return jsonResult({
              edges: [],
              entities: [],
              resolvedEntityId: focusId,
              hint:
                `No graph edges for '${input.entity_id}'` +
                (focusId !== input.entity_id
                  ? ` (resolved to '${focusId}')`
                  : "") +
                `. op='query' needs an EXACT entity_id` +
                (edgeTypeFilter
                  ? "; your edge_types filter may also exclude this entity's edges (try omitting it)"
                  : "") +
                `. Candidates (id — name): ${sample || "none found"}. Re-query with one of these ids.`,
            });
          }

          return jsonResult({
            edges: merged,
            entities: [...entitySet],
            resolvedEntityId: focusId,
          });
        }

        return textResult(
          `Error: unknown op '${input.op}'. Use 'query' or 'link'.`,
          true,
        );
      } catch (err) {
        return textResult(
          `Error calling knowledge_graph: ${err.message}`,
          true,
        );
      }
    },
    // link mutates memory_edges; query is read-only. Aggregate annotations
    // reflect the worst case (readOnly: false) because the SDK cannot see
    // through the op discriminator.
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  /**
   * manage_inbox — Add items to inbox or process/triage existing items.
   */
  const manageInboxTool = tool(
    "manage_inbox",
    `Add items to inbox or process/triage existing items.
- add: captures a quick thought, task, idea, reference, or note to inbox
- process: marks an inbox item as processed, optionally filing it to an entity`,
    z.object({
      action: z.enum(["add", "process"]),
      type: z
        .enum(["task", "note", "idea", "reference", "capture"])
        .optional()
        .describe("Item type (for add)"),
      content: z
        .string()
        .optional()
        .describe("Content for the inbox item (for add)"),
      title: z.string().optional().describe("Title for the inbox item"),
      itemId: z.string().optional().describe("Inbox item ID to process"),
      targetEntitySlug: z
        .string()
        .optional()
        .describe("Entity slug to file the item into"),
    }),
    async (input) => {
      try {
        if (input.action === "add") {
          if (!input.content)
            return textResult("content is required for add", true);
          const result = await addToInbox(invoke, log, {
            type: input.type || "capture",
            content: input.content,
            title: input.title,
            source: "conversation",
          });
          return textResult(
            `Added to inbox: ${result.filename} (${result.type})`,
          );
        }

        if (input.action === "process") {
          if (!input.itemId)
            return textResult("itemId is required for process", true);
          const result = await processInboxItem(invoke, log, {
            itemId: input.itemId,
            targetEntitySlug: input.targetEntitySlug,
          });
          const filed = input.targetEntitySlug
            ? ` -> filed to ${input.targetEntitySlug}`
            : "";
          return textResult(`Processed inbox item ${input.itemId}${filed}`);
        }

        return textResult(`Unknown action: ${input.action}`, true);
      } catch (err) {
        return textResult(`Error managing inbox: ${err.message}`, true);
      }
    },
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  /**
   * IMPL-006: proactive_context — read-only, mid-reasoning context recall.
   *
   * Tokenizes a free-form `context` string into keywords, runs
   * `memory_search`, and (optionally) fetches the top hit's 1-hop edge
   * neighborhood via `memory_edge_query`. Agents call this mid-task when
   * they need background on entities, past decisions, or project state.
   *
   * Strictly read-only — NEVER writes. Does NOT re-expose the removed
   * `remember` tool (which stays removed per commit 4eb2ad66). The CLI
   * (`orion knowledge store`) is the sole write path.
   */
  const proactiveContextTool = tool(
    "proactive_context",
    `Read-only: surfaces relevant user facts based on the current reasoning context. Use mid-task when you need background on entities, past decisions, or project state. Never writes — strictly a recall tool.
Tokenizes \`context\` into keywords (drops stopwords, top 10), runs memory_search, and optionally includes 1-hop edge neighbors of the top hit when \`includeRelated\` is true.`,
    z.object({
      context: z
        .string()
        .min(1)
        .describe(
          "Free-form description of the current reasoning context (what you are thinking about, what the user asked, what you need to recall).",
        ),
      activeEntityId: z
        .string()
        .optional()
        .describe(
          "Optional PARA entity ID (proj_*, area_*, res_*) to scope the search.",
        ),
      timeHint: z
        .enum(["recent", "all"])
        .optional()
        .describe(
          "Optional temporal hint: 'recent' biases toward newer memories, 'all' searches the full corpus.",
        ),
      includeRelated: z
        .boolean()
        .optional()
        .describe(
          "If true, also fetch 1-hop edge neighbors of the top hit's entity_id (strength > 0.2, top 20, sorted by strength).",
        ),
      maxResults: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("Max primary hits (default 10)."),
    }),
    async (input) => {
      try {
        const keywords = tokenizeProactiveContext(input.context);
        if (keywords.length === 0) {
          return textResult(
            "No searchable keywords extracted from context (input was empty or entirely stopwords).",
          );
        }
        const query = keywords.join(" ");
        const maxResults = input.maxResults ?? 10;

        // Primary search. `timeHint` is forwarded as-is — the Rust
        // `memory_search` handler ignores fields it does not understand,
        // so a future scoring tweak (IMPL-007+) can start honoring it
        // without a JS-side change.
        const searchArgs = {
          query,
          maxResults,
          entityId: input.activeEntityId,
          includeConsolidations: true,
        };
        if (input.timeHint) searchArgs.timeHint = input.timeHint;

        const hitsRaw = await invoke("memory_search", searchArgs);
        const hits = Array.isArray(hitsRaw) ? hitsRaw : hitsRaw?.results || [];

        // Optional 1-hop neighborhood expansion for the top hit.
        let related = [];
        if (
          input.includeRelated === true &&
          hits.length > 0 &&
          hits[0] &&
          (hits[0].entityId || hits[0].entity_id)
        ) {
          const topEntityId = hits[0].entityId || hits[0].entity_id;
          try {
            const edgesRaw = await invoke("memory_edge_query", {
              entityId: topEntityId,
            });
            related = Array.isArray(edgesRaw)
              ? edgesRaw
              : edgesRaw?.edges || [];
          } catch (edgeErr) {
            // Neighborhood expansion is best-effort — if the edge query
            // fails we still return the primary hits rather than erroring
            // the whole call.
            log(`[proactive_context] edge_query failed: ${edgeErr.message}`);
          }
        }

        // Format response. Header → numbered hits → optional Related: list.
        const lines = [];
        lines.push(
          `Context recall (${hits.length} hit${hits.length === 1 ? "" : "s"}, keywords: ${keywords.join(", ")}):`,
        );
        if (hits.length === 0) {
          lines.push("No relevant memories found.");
        } else {
          for (let i = 0; i < hits.length; i += 1) {
            const r = hits[i];
            const source = r.source || "memory";
            const confidence =
              typeof r.score === "number" ? r.score.toFixed(2) : "—";
            const path = normalizeMemoryPath(r.path);
            const snippet = (r.snippet || "").toString().slice(0, 120);
            lines.push(
              `[${i + 1}] [${source}:${confidence}]${path ? ` ${path}` : ""} — ${snippet}`,
            );
          }
        }

        if (related.length > 0) {
          lines.push("");
          lines.push(`Related (1-hop, ${related.length}):`);
          for (const edge of related) {
            // 2e: show the entity opposite the focus (`neighborId`), not `toId`
            // — reverse edges have `toId === focus`. Falls back to `toId` only
            // for any pre-2e row without the field.
            const neighborId =
              edge.neighborId || edge.neighbor_id || edge.toId || edge.to_id;
            const edgeType = edge.edgeType || edge.edge_type || "related_to";
            const strength =
              typeof edge.strength === "number"
                ? edge.strength.toFixed(2)
                : "—";
            lines.push(`- ${neighborId} (${edgeType}, strength ${strength})`);
          }
        }

        return textResult(lines.join("\n"));
      } catch (err) {
        return textResult(
          `Error gathering proactive context: ${err.message}`,
          true,
        );
      }
    },
    {
      annotations: { readOnly: true, destructive: false, openWorld: false },
    },
  );

  // ── Session Read Tools (IMPL-003) ──────────────────────────────────────
  //
  // Re-expose the sessions/queries.mjs functions as MCP tools on the orion
  // server. These are thin Zod-validated wrappers — zero inline SQL — that
  // share the exact data layer with the `orion session` CLI commands.
  //
  // DB connection: short-lived read-only connections via the CLI's openDb()
  // helper (which reads ORION_CLI_CONFIG written by handler.mjs at query
  // start). Each tool owns its connection lifecycle: open → query → close.

  /**
   * list_sessions — Browse active sessions, filtered by type or project.
   */
  const listSessionsTool = tool(
    "list_sessions",
    `List your active sessions for inspection. Filter by type (daily/project/inbox/adhoc) or project ID. Returns an array of session metadata sorted by last-active descending. Use this to find a session ID before calling session_transcript or session_summary, or to give the user an overview of recent work.`,
    z.object({
      type: z
        .enum(VALID_SESSION_TYPES)
        .optional()
        .describe("Filter by session type: daily, project, inbox, or adhoc."),
      projectId: z
        .string()
        .optional()
        .describe("Filter to sessions linked to a specific project ID."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("Max sessions to return (default 20, max 50)."),
    }),
    async (input) => {
      const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
      const db = openDb(true);
      try {
        const sessions = await listSessions(db, {
          type: input.type ?? null,
          projectId: input.projectId ?? null,
          limit,
        });
        return jsonResult(sessions);
      } catch (err) {
        return textResult(`Error listing sessions: ${err.message}`, true);
      } finally {
        db.close();
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  /**
   * session_transcript — Read a session's message history, paginated.
   */
  const sessionTranscriptTool = tool(
    "session_transcript",
    `Read a session's message history, paginated. Returns metadata + an ordered window of messages (role, content, timestamp, tool-call count). Secrets in message content are auto-scrubbed. Use this when the user asks "what did we talk about in session X" or when you need the actual messages from a prior conversation. Returns null if no session matches.`,
    z.object({
      sessionId: z
        .string()
        .min(1)
        .describe("The session ID (from list_sessions)."),
      offset: z
        .number()
        .int()
        .min(0)
        .max(10000)
        .optional()
        .describe("Message offset for pagination (default 0)."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Max messages to return (default 20, max 100)."),
    }),
    async (input) => {
      const offset = Math.min(Math.max(input.offset ?? 0, 0), 10000);
      const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
      const db = openDb(true);
      try {
        const result = await sessionTranscript(db, input.sessionId, {
          offset,
          limit,
        });
        if (!result) {
          return textResult(`Session not found: ${input.sessionId}`, true);
        }
        return jsonResult(result);
      } catch (err) {
        return textResult(
          `Error reading session transcript: ${err.message}`,
          true,
        );
      } finally {
        db.close();
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  /**
   * session_summary — Quick context summary for a session.
   */
  const sessionSummaryTool = tool(
    "session_summary",
    `Get a quick summary of a session: metadata, first/last user message, message counts by role, and the top 10 tool names by usage. Cheaper than session_transcript when you only need a high-level recap. Returns null if no session matches.`,
    z.object({
      sessionId: z
        .string()
        .min(1)
        .describe("The session ID (from list_sessions)."),
    }),
    async (input) => {
      const db = openDb(true);
      try {
        const result = await sessionSummary(db, input.sessionId);
        if (!result) {
          return textResult(`Session not found: ${input.sessionId}`, true);
        }
        return jsonResult(result);
      } catch (err) {
        return textResult(`Error summarizing session: ${err.message}`, true);
      } finally {
        db.close();
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  /**
   * peek_session (IMPL-006) — Snapshot a live session: current state from the
   * in-memory active-session registry + the last 3 messages from the DB.
   *
   * Use mid-task when you want to know "what is this session doing right now?"
   * without pulling its full transcript. Examples:
   *   - User asks "how's the email-drafter going?" mid-conversation
   *   - You spawned a sub-task and want to check its current tool/state
   *
   * Returns isError=true when sessionId matches neither the registry nor
   * the persisted session_index.
   */
  const peekSessionTool = tool(
    "peek_session",
    `Snapshot a live session — current state, current tool, last 3 messages. Combines the in-memory registry (running/idle/blocked/completed + currentTool) with the last 3 messages from the DB. Use when the user asks about an in-flight session ("how's X going?") and you want the live status, not the full history. Cheaper than session_transcript and shows the registry's currentTool/state which session_transcript does not.`,
    z.object({
      sessionId: z
        .string()
        .min(1)
        .describe(
          "The session ID (from list_sessions) — matches both the registry key and session_index.id.",
        ),
    }),
    async (input) => {
      const db = openDb(true);
      try {
        const registry = getRegistry();
        const result = await peekSession(db, registry, input.sessionId);
        if (!result) {
          return textResult(`Session not found: ${input.sessionId}`, true);
        }
        return jsonResult(result);
      } catch (err) {
        return textResult(`Error peeking session: ${err.message}`, true);
      } finally {
        db.close();
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  // ── cross_project_feed (IMPL-012) ──────────────────────────────────────
  //
  // Surface "what's been happening across projects" — a unified, provenance-
  // tagged activity timeline UNION'd from para_tasks.activity[],
  // session_index, and cron_jobs. Wraps queries.crossProjectFeed (IMPL-011)
  // with Zod input validation + scope inference.
  //
  // Scope inference (locked design call #4 in TODO_LIST.md):
  //   - scope: 'current' (default) → infer caller's projectId from the
  //     active-session registry. If found, set projectIds=[projectId]. If
  //     the registry has no entry for this caller (flag off, ad-hoc/CLI
  //     context, or the session never registered), fall back to no-filter
  //     and surface a `noCallerContext: true` field in the response so the
  //     agent can re-prompt with explicit projectIds or scope='global'.
  //   - scope: 'global' → leave projectIds unset (caller-supplied or
  //     undefined → all-projects).
  //   - Explicit `projectIds` always wins (overrides scope inference).
  //
  // The tool is part of the BASE tools array (always available), independent
  // of the spawn_session gate. It's read-only and safe for any session type.
  // ── spawn_session (IMPL-009) ──────────────────────────────────────────
  //
  // Delegate work to a new session. Only available to top-level user-facing
  // chat sessions (the gating in tools.mjs `if (allowSpawn)` branch below
  // ensures this tool is omitted from the server's tools array for any
  // session that doesn't qualify). Defense-in-depth: the handler ALSO
  // re-checks the caller's registry entry and rejects if `spawnDepth > 0`
  // or `sessionType !== 'chat'`.
  //
  // Caps enforced via the registry counters (also IMPL-009):
  //   - Breadth: ≥ 5 active spawned children → reject
  //   - Rate:    ≥ 10 spawns in last 60s     → reject
  //
  // Sidecar→DB strategy: rather than threading a sidecar→Rust→Tauri-command
  // IPC channel just for this single call, the handler writes directly to
  // the same `conversations` + `session_index` rows that the Rust command
  // `create_session_programmatically` (commands/session.rs:484) writes.
  // The SQL is identical — both paths hit the same DB file via the shared
  // openDb() helper. This is the same pattern the existing session read
  // tools (list_sessions, session_transcript, session_summary, peek_session)
  // use, just with `openDb(false)` for write access.
  //
  // TODO (post-v1): If we ever need to cross more than the SQL boundary
  // here (e.g. side effects in Rust state managers, file scaffolding), we
  // should formalize a sidecar→Rust IPC route for create_session_programmatically
  // by adding it to memory_invoke.rs's dispatch table.
  /**
   * cross_project_feed (IMPL-012) — unified activity timeline across projects.
   *
   * Surfaces tasks, sessions, and automations as a single sorted feed so the
   * agent can answer "what's been happening?" without polling each table
   * separately. Default scope is the caller's current project (inferred from
   * the registry); pass scope='global' to widen.
   */
  const crossProjectFeedTool = tool(
    "cross_project_feed",
    `See recent activity across projects — tasks, sessions, and automations — as a unified, provenance-tagged timeline. Use when the user asks "what's been happening", "what did we do this week", "what's running", or to recall context across multiple projects.

Default scope is the CALLER'S CURRENT PROJECT (inferred from the active session). Pass scope='global' to widen to all projects, or pass an explicit projectIds[] to scope arbitrarily. Pagination via {limit, beforeTs} (timestamp cursor — stable under inserts).

Each row carries a 'provenance' tag: 'user' (interactive), 'agent' (Orion or sub-agent), or 'cron' (background automation). Filter via provenanceFilter to focus on one stream.`,
    z.object({
      projectIds: z
        .array(z.string())
        .optional()
        .describe(
          "Explicit project ID list. When provided, OVERRIDES scope inference.",
        ),
      sinceTs: z
        .number()
        .optional()
        .describe(
          "Only include rows with timestamp (epoch ms) >= sinceTs. Use for time-window queries.",
        ),
      provenanceFilter: z
        .enum(["user", "agent", "cron"])
        .optional()
        .describe(
          "Filter to a single provenance: user (interactive), agent (delegated), cron (background).",
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .default(20)
        .describe("Max rows to return (default 20, max 100)."),
      scope: z
        .enum(["current", "global"])
        .default("current")
        .describe(
          "'current' (default): scope to caller's project (inferred from registry). 'global': all projects.",
        ),
      beforeTs: z
        .number()
        .optional()
        .describe(
          "Pagination cursor: only include rows with timestamp (epoch ms) < beforeTs.",
        ),
    }),
    async (input) => {
      const db = openDb(true);
      try {
        // ── Scope inference ────────────────────────────────────────────
        // Priority order:
        //   1. explicit input.projectIds  → wins, scope ignored
        //   2. scope === 'global'         → leave projectIds undefined
        //   3. scope === 'current'        → look up caller in registry
        //
        // The registry singleton is process-wide; if the active-sessions
        // feature flag is off (ORION_ACTIVE_SESSIONS_REGISTRY !== '1'),
        // getRegistry() returns the no-op shim and `.get()` always returns
        // null. In that case scope='current' falls back to no-filter (i.e.
        // all-projects) and surfaces a `noCallerContext` diagnostic so the
        // caller can re-prompt with an explicit scope or projectIds[].
        let effectiveProjectIds = input.projectIds;
        let noCallerContext = false;
        let inferredFromCallerId = null;

        if (
          (effectiveProjectIds === undefined || effectiveProjectIds === null) &&
          input.scope !== "global"
        ) {
          // scope === 'current' (or omitted, which resolves to default 'current')
          const callerId =
            (typeof getConversationId === "function" && getConversationId()) ||
            (typeof getRequestId === "function" && getRequestId()) ||
            null;

          if (callerId) {
            const registry = getRegistry();
            const callerEntry = registry.get(callerId);
            if (callerEntry && callerEntry.projectId) {
              effectiveProjectIds = [callerEntry.projectId];
              inferredFromCallerId = callerId;
            } else {
              // Caller has no projectId in the registry (registry off, or
              // session not yet registered, or it's an ad-hoc/inbox session
              // with no project link). Fall back to no-filter; signal the
              // gap to the caller so they can re-prompt explicitly.
              noCallerContext = true;
            }
          } else {
            noCallerContext = true;
          }
        }

        const opts = {
          projectIds: effectiveProjectIds,
          sinceTs: input.sinceTs,
          provenanceFilter: input.provenanceFilter,
          limit: input.limit ?? 20,
          beforeTs: input.beforeTs,
        };

        const rows = await crossProjectFeed(db, opts);

        // Wrap rows in an envelope so we can surface scope-inference
        // diagnostics alongside the data without polluting individual rows.
        const envelope = {
          rows,
          count: rows.length,
          scopeApplied: effectiveProjectIds
            ? { projectIds: effectiveProjectIds }
            : { all: true },
        };
        if (noCallerContext) {
          envelope.noCallerContext = true;
          envelope.diagnostic =
            "scope='current' was requested but the caller's projectId could not be inferred from the registry. Returned all-projects feed as fallback. To scope explicitly, pass projectIds[] or scope='global'.";
        }
        if (inferredFromCallerId) {
          envelope.inferredFromCallerId = inferredFromCallerId;
        }

        return jsonResult(envelope);
      } catch (err) {
        return textResult(
          `Error fetching cross-project feed: ${err.message}`,
          true,
        );
      } finally {
        try {
          db.close();
        } catch {
          /* connection close failures are non-fatal */
        }
      }
    },
    { annotations: { readOnly: true, destructive: false, openWorld: false } },
  );

  // Multica backend port (IMPL-001): manage_task_run tool.
  // Exposes list / get / cancel operations on para_task_runs. Read-only except
  // for 'cancel' which transitions a running run to status='cancelled'.
  const manageTaskRunTool = tool(
    "manage_task_run",
    `Inspect and control background task runs (para_task_runs rows).

Actions:
  • list    — list recent runs, optionally filtered by taskId / agentId / status.
  • get     — fetch a single run by id with full metadata.
  • cancel  — transition a queued/dispatched/running run to 'cancelled'. Terminal states (completed/failed/cancelled) are left unchanged.

Use when the user asks "what agents are running", "cancel that background task",
"show me the transcript for run X", or when auditing autopilot activity.`,
    z.object({
      action: z
        .enum(["list", "get", "cancel"])
        .describe("Which operation to perform."),
      runId: z
        .string()
        .optional()
        .describe("Run id (required for get / cancel)."),
      taskId: z.string().optional().describe("Filter: runs for this task."),
      agentId: z.string().optional().describe("Filter: runs for this agent."),
      status: z
        .enum([
          "queued",
          "dispatched",
          "running",
          "completed",
          "failed",
          "cancelled",
        ])
        .optional()
        .describe("Filter: runs in this status."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .default(20)
        .describe("Max rows for list (default 20, max 100)."),
    }),
    async (input) => {
      try {
        if (input.action === "get") {
          if (!input.runId) {
            return textResult("manage_task_run get: runId is required", true);
          }
          const row = _taskRunsGetRun(input.runId);
          if (!row) {
            return textResult(`No task run found with id=${input.runId}`, true);
          }
          return jsonResult(row);
        }
        if (input.action === "cancel") {
          if (!input.runId) {
            return textResult(
              "manage_task_run cancel: runId is required",
              true,
            );
          }
          try {
            _taskRunsCompleteRun(input.runId, { status: "cancelled" });
            return textResult(`Cancelled run ${input.runId}`);
          } catch (err) {
            return textResult(
              `Cannot cancel run ${input.runId}: ${err?.message ?? err}`,
              true,
            );
          }
        }
        // default: list
        const rows = _taskRunsListRuns(
          {
            taskId: input.taskId,
            agentId: input.agentId,
            status: input.status,
            limit: input.limit,
          },
          {},
        );
        return jsonResult({ count: rows.length, runs: rows });
      } catch (err) {
        return textResult(
          `manage_task_run failed: ${err?.message ?? err}`,
          true,
        );
      }
    },
    { annotations: { readOnly: false, destructive: true, openWorld: false } },
  );

  // Multica backend port (IMPL-003): create_task_comment tool.
  // Posts a comment on a task from within an agent/cron run. The underlying
  // createComment() helper publishes 'comment:created' on the bus, which in
  // turn triggers the mention-parser subscriber.
  //
  // Flat comments v1 — parent_id is intentionally NOT exposed here (locked
  // decision #5). Threading is deferred to v2.
  const createTaskCommentTool = tool(
    "create_task_comment",
    `Post a markdown comment on a task. Use when an agent needs to leave a
note or status update tied to a task (not a free-form chat message).

Parameters:
  • taskId    — target task id (required).
  • bodyMd    — markdown body (required). @user / @agent:slug mentions are
                parsed automatically and written to the inbox.
  • kind      — 'comment' (default) | 'status_change' | 'run_summary' | 'system'.
  • taskRunId — optional; link the comment to a specific task run.

NOTE: threading is not supported in v1 — every comment is top-level.`,
    z.object({
      taskId: z.string().describe("FK to para_tasks(id)."),
      bodyMd: z
        .string()
        .min(1)
        .describe("Markdown body. Redacted for secrets before persist."),
      kind: z
        .enum(["comment", "status_change", "run_summary", "system"])
        .optional()
        .default("comment")
        .describe("Comment kind (defaults to 'comment')."),
      taskRunId: z
        .string()
        .optional()
        .describe("Optional FK to para_task_runs(id)."),
    }),
    async (input) => {
      try {
        // authorType='agent' — this tool can only be invoked by an agent
        // running inside the Orion MCP server. authorId falls back to a
        // generic marker when we don't have the agent slug to hand.
        const authorId =
          (typeof getConversationId === "function" && getConversationId()) ||
          "agent";
        const id = _createTaskComment({
          taskId: input.taskId,
          authorType: "agent",
          authorId,
          bodyMd: input.bodyMd,
          kind: input.kind || "comment",
          taskRunId: input.taskRunId,
        });
        return jsonResult({ commentId: id, taskId: input.taskId });
      } catch (err) {
        return textResult(
          `create_task_comment failed: ${err?.message ?? err}`,
          true,
        );
      }
    },
    { annotations: { readOnly: false, destructive: false, openWorld: false } },
  );

  const spawnSessionTool = tool(
    "spawn_session",
    `Delegate work to a new session. Use ONLY when the user has explicitly asked you to hand something off to another agent (e.g. "have the email-drafter handle this", "ask the architect to plan that"). The spawned session runs independently with its own context — it does NOT inherit the current conversation history. After spawning, briefly tell the user what you delegated and to whom; the session is visible in the Command Center rail. Returns {sessionId, conversationId, mode} for follow-up reference.

projectId defaults to the parent session's projectId if omitted (PARA scope inheritance). Pass an explicit projectId to redirect, or null to detach.

Caps: max 5 concurrent active children per parent, max 10 spawns per parent per 60 seconds.`,
    z.object({
      agentId: z
        .string()
        .min(1)
        .describe(
          "Which agent to run in the spawned session (e.g. 'email-drafter', 'architect'). Must be an installed agent.",
        ),
      prompt: z
        .string()
        .min(1)
        .describe(
          "First user message for the spawned session. The agent receives this as if a user typed it. Be specific — the spawned agent has no context from this conversation.",
        ),
      projectId: z
        .string()
        .optional()
        .describe(
          "PARA project to scope the spawned session to. Defaults to the parent session's projectId.",
        ),
      displayName: z
        .string()
        .optional()
        .describe(
          "Human-readable name shown in the Command Center session rail. Defaults to '{agentId} • {HH:MM}'.",
        ),
      mode: z
        .enum(["foreground", "background"])
        .optional()
        .describe(
          "'background' (default): spawned session runs independently, you keep talking to the user. 'foreground': UI focus may shift to the spawned session.",
        ),
    }),
    async (input) => {
      try {
        const registry = getRegistry();

        // Identify the caller. Registry key = options.conversationId || id
        // (the same expression handler.mjs uses at lifecycle wiring sites).
        // Per the deps contract above, getConversationId() returns
        // options.conversationId and getRequestId() returns the request id.
        const callerId =
          (typeof getConversationId === "function" && getConversationId()) ||
          (typeof getRequestId === "function" && getRequestId()) ||
          null;

        if (!callerId) {
          return textResult(
            "spawn_session: cannot identify caller session — refusing to spawn.",
            true,
          );
        }

        // ── Defense-in-depth checks ─────────────────────────────────────
        // The Option-A non-registration gate in tools.mjs SHOULD prevent
        // this handler from ever being reached for a non-chat / non-depth-0
        // caller. Re-check anyway: if a future SDK feature lets agents
        // alias tool names, or if the gate logic regresses, these checks
        // are the second line of defense.
        const callerEntry = registry.get(callerId);
        if (callerEntry) {
          if (callerEntry.spawnDepth > 0) {
            log(
              `[spawn_session] DEFENSE: depth check rejected caller=${callerId} spawnDepth=${callerEntry.spawnDepth}`,
            );
            return textResult(
              `spawn_session is only available in top-level user sessions (caller spawnDepth=${callerEntry.spawnDepth}, must be 0).`,
              true,
            );
          }
        }
        // Note: sessionType check is enforced at the gating layer
        // (allowSpawn flag) since the registry doesn't store sessionType.
        // The factory's `sessionType` closure variable carries it; if it's
        // not 'chat' and we still reached this handler, the gate failed.
        if (sessionType !== "chat") {
          log(
            `[spawn_session] DEFENSE: sessionType check rejected caller=${callerId} sessionType=${sessionType}`,
          );
          return textResult(
            `spawn_session is only available in top-level chat sessions (caller sessionType='${sessionType}', must be 'chat').`,
            true,
          );
        }

        // ── Cap enforcement ────────────────────────────────────────────
        // Breadth: max 5 concurrent active children per parent.
        const BREADTH_CAP = 5;
        const activeChildren = registry.countActiveChildren(callerId);
        if (activeChildren >= BREADTH_CAP) {
          log(
            `[spawn_session] BREADTH cap reached: parent=${callerId} active=${activeChildren} limit=${BREADTH_CAP}`,
          );
          return textResult(
            `spawn_session: breadth cap reached (${activeChildren} active spawned children, max ${BREADTH_CAP}). Wait for some to finish before spawning more.`,
            true,
          );
        }

        // Rate: max 10 spawns per parent per 60 seconds.
        const RATE_CAP = 10;
        const RATE_WINDOW_MS = 60_000;
        const recentSpawns = registry.countRecentSpawns(
          callerId,
          RATE_WINDOW_MS,
        );
        if (recentSpawns >= RATE_CAP) {
          log(
            `[spawn_session] RATE cap reached: parent=${callerId} recent=${recentSpawns}/${RATE_WINDOW_MS}ms limit=${RATE_CAP}`,
          );
          return textResult(
            `spawn_session: rate limit exceeded (${recentSpawns} spawns in last 60s, max ${RATE_CAP}/min). Slow down or batch the work.`,
            true,
          );
        }

        // ── projectId inheritance (PLAN §3.4.1) ────────────────────────
        // If caller omitted projectId, inherit from parent's registry entry.
        // Caller can explicitly pass a different projectId to redirect.
        const effectiveProjectId =
          input.projectId !== undefined
            ? input.projectId
            : (callerEntry?.projectId ?? null);

        // ── Wrap the actual spawn execution in a Langfuse delegation span
        // (IMPL-010). The span fires only AFTER all gating + cap checks
        // pass, so rejected attempts don't pollute the trace stream. Helper
        // is best-effort: if Langfuse is disabled or the helper throws, the
        // spawn still happens and the result still flows back unchanged.
        const spawnResult = await withDelegationSpan(
          {
            parentSessionId: callerId,
            agentId: input.agentId,
            prompt: input.prompt,
          },
          async () => {
            // ── Create session in DB ─────────────────────────────────────
            // Direct DB write mirrors the SQL in commands/session.rs:484.
            // Both paths hit the same vault DB file via openDb().
            const { randomUUID } = await import("node:crypto");
            const newSessionId = `orion-spawn-${randomUUID()}`;
            const conversationId = `conv_${newSessionId.replace("orion-", "")}`;
            const now = new Date();
            const nowIso = now.toISOString().replace(/\.\d{3}Z$/, "Z");
            const hhmm = now.toISOString().slice(11, 16); // "HH:MM" from ISO timestamp
            const resolvedDisplayName =
              input.displayName ?? `${input.agentId} • ${hhmm}`;
            const sessionTypeRow = "agent";
            const mode = input.mode ?? "background";

            const db = openDb(false); // writable connection
            try {
              // Match the Rust transaction shape: insert conversation first
              // (parent), then session_index (child with FK to conversations).
              db.exec("BEGIN");
              try {
                const convStmt = db.prepare(
                  `INSERT INTO conversations (id, type, started_at, message_count, project_id)
                   VALUES (?, ?, ?, 0, ?)
                   ON CONFLICT(id) DO NOTHING`,
                );
                convStmt.run(
                  conversationId,
                  sessionTypeRow,
                  nowIso,
                  effectiveProjectId,
                );

                const idxStmt = db.prepare(
                  `INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active)
                   VALUES (?, ?, ?, ?, ?, 1)
                   ON CONFLICT(id) DO UPDATE SET last_active = excluded.last_active, is_active = 1`,
                );
                idxStmt.run(
                  newSessionId,
                  conversationId,
                  sessionTypeRow,
                  resolvedDisplayName,
                  nowIso,
                );

                db.exec("COMMIT");
              } catch (txErr) {
                try {
                  db.exec("ROLLBACK");
                } catch {
                  /* ignore rollback failure */
                }
                throw txErr;
              }
            } finally {
              try {
                db.close();
              } catch {
                /* connection close failures are non-fatal */
              }
            }

            // ── Register spawned child in active-session registry ────────
            // parentSessionId links it to the caller for cap enforcement.
            // spawnDepth = parent.spawnDepth + 1 (parent is depth 0, so child = 1).
            try {
              registry.upsert({
                sessionId: newSessionId,
                conversationId,
                agentId: input.agentId,
                projectId: effectiveProjectId,
                state: "running",
                startedAt: Date.now(),
                lastMessageAt: Date.now(),
                currentTool: null,
                messageCount: 0,
                spawnDepth: (callerEntry?.spawnDepth ?? 0) + 1,
                parentSessionId: callerId,
              });
            } catch (regErr) {
              // Registry registration failure is non-fatal — DB row is already
              // committed and the session can be picked up via session_index.
              log(
                `[spawn_session] registry upsert failed (non-fatal): ${regErr.message}`,
              );
            }

            log(
              `[spawn_session] OK parent=${callerId} child=${newSessionId} agent=${input.agentId} project=${effectiveProjectId ?? "null"} mode=${mode}`,
            );

            return { sessionId: newSessionId, conversationId, mode };
          },
        );

        return jsonResult(spawnResult);
      } catch (err) {
        log(`[spawn_session] ERROR: ${err.message}`);
        return textResult(`Error spawning session: ${err.message}`, true);
      }
    },
    {
      annotations: { readOnly: false, destructive: false, openWorld: false },
    },
  );

  // IMPL-009: spawn_session tool registration via the IMPL-008 gating
  // mechanism. When `allowSpawn` is true (sessionType === 'chat' AND
  // spawnDepth === 0), the tool is included in the server's tools array.
  // Otherwise it's omitted entirely (Option A non-registration) — the SDK
  // never sees the tool, so an untrusted/spawned agent literally cannot
  // invoke it. Defense-in-depth lives in the handler above.
  const gatedTools = [
    knowledgeSearchTool,
    // Phase 3a (MEM-01): per-agent markdown accumulation write tool. Always in
    // the base array (both engines bridge it). Reads stay via knowledge_search.
    rememberTool,
    reindexTool,
    userProfileTool,
    selectProjectTool,
    queryParaTool,
    manageTaskTool,
    manageEntityTool,
    linkEntitiesTool,
    knowledgeGraphTool,
    manageInboxTool,
    proactiveContextTool,
    listSessionsTool,
    sessionTranscriptTool,
    sessionSummaryTool,
    peekSessionTool,
    // IMPL-012: cross_project_feed is part of the BASE tools array — always
    // available regardless of spawn-gate state. It's read-only, scope-aware
    // (defaults to caller's current project), and safe for any session type.
    crossProjectFeedTool,
    // Multica backend port (IMPL-001): manage_task_run — inspect and control
    // background task runs (list / get / cancel). Mcp tool name exposed to the
    // agent becomes mcp__orion__manage_task_run.
    manageTaskRunTool,
    // Multica backend port (IMPL-003): create_task_comment — post a comment
    // on a task from within an agent/cron run. Mcp tool name exposed to the
    // agent becomes mcp__orion__create_task_comment.
    createTaskCommentTool,
  ];

  if (allowSpawn) {
    gatedTools.push(spawnSessionTool);
    log(
      `[orion-mcp] spawn_session gate OPEN (sessionType=${sessionType}, spawnDepth=${spawnDepth}) — tool registered`,
    );
  } else {
    log(
      `[orion-mcp] spawn_session gate CLOSED (sessionType=${sessionType}, spawnDepth=${spawnDepth}) — tool omitted from server`,
    );
  }

  log(
    `Orion tools: knowledge_search, remember, reindex, user_profile, select_project, query_para, manage_task, manage_entity, link_entities, knowledge_graph, manage_inbox, proactive_context, list_sessions, session_transcript, session_summary, peek_session, cross_project_feed, manage_task_run, create_task_comment${allowSpawn ? ", spawn_session" : ""}`,
  );

  return createSdkMcpServer({
    name: "orion",
    version: "1.0.0",
    tools: gatedTools,
  });
}

/**
 * buildMemoryToolDefs — engine-neutral RAW tool definitions for the `orion`
 * MCP server (Spec 2 / mega-plan Task 5).
 *
 * Source of truth for both engines: the neutral catalog
 * (query/neutral-mcp-catalog.mjs) and the Pi bridge
 * (engine/mcp-bridge.mjs::extractMcpToolDefs) consume these raw defs;
 * the Pi bridge wraps them into runtime tool objects.
 *
 * RawToolDef shape: `{ name, description, schema (zod), handler,
 * annotations? }` — `annotations` is present ONLY when the factory passed a
 * 5th `tool()` options arg (exact 4/5-arg fidelity is preserved so the
 * Claude adapter can reconstruct the original `tool()` call byte-for-byte).
 *
 * Accepts the same deps as `createMemoryMcpServer` MINUS the SDK factories
 * (`tool` / `createSdkMcpServer`), including the H1 spawn-gate context
 * (sessionType / spawnDepth / allowSpawn) — `spawn_session` is included in
 * the returned defs ONLY when `allowSpawn === true` (Option A
 * non-registration, unchanged).
 *
 * @param {object} deps — see createMemoryMcpServer (tool/createSdkMcpServer ignored)
 * @returns {Array<{name: string, description: string, schema: object, handler: Function, annotations?: object}>}
 */
export function buildMemoryToolDefs(deps = {}) {
  const captureRawToolDef = (name, description, schema, handler, options) => {
    const def = { name, description, schema, handler };
    if (options && options.annotations !== undefined) {
      def.annotations = options.annotations;
    }
    return def;
  };
  const server = createMemoryMcpServer({
    ...deps,
    tool: captureRawToolDef,
    createSdkMcpServer: (opts) => opts,
  });
  return server?.tools ?? [];
}

/**
 * Format preferences and search results into a readable user profile.
 */
function formatUserProfile(prefs, searchResults) {
  const lines = ["## User Profile\n"];
  if (prefs && prefs.length > 0) {
    lines.push("### Preferences");
    for (const p of prefs) {
      lines.push(`- ${p.text}`);
    }
    lines.push("");
  }
  if (searchResults && searchResults.length > 0) {
    lines.push("### Related Context");
    for (const r of searchResults) {
      lines.push(`- [${r.source}] ${r.snippet.substring(0, 150)}`);
    }
  }
  const result = lines.join("\n");
  if (result === "## User Profile\n") {
    return "No user profile data found.";
  }
  return result;
}

// formatSessionHistory, formatSessionContext, formatTaskList, formatTask
// REMOVED — session tools migrated to CLI (Phase 6), PARA tool migrated to CLI (Plan G).

/**
 * Get memory context for a user prompt (used by the memory-awareness hook).
 * Performs FTS-only search via invoke bridge and returns XML-formatted context
 * suitable for injection as a system reminder.
 *
 * @param {string} prompt - User message text
 * @param {function} invoke - Invoke bridge function for Rust IPC
 * @returns {Promise<string|null>} XML-formatted memory context, or null if no results
 */
export async function getMemoryContext(prompt, invoke) {
  const keywords = extractPromptKeywords(prompt);
  if (keywords.length === 0) return null;

  let results;
  try {
    results = await invoke("memory_search", {
      query: keywords.join(" "),
      maxResults: 3,
      minScore: 0.0,
    });
  } catch {
    return null;
  }

  if (!results || results.length === 0) return null;

  const lines = results.map((r) => {
    const snippet =
      r.snippet.length > 200 ? r.snippet.substring(0, 200) + "..." : r.snippet;
    const label = r.entityId ? `${r.source}:${r.entityId}` : r.source;
    return `- [${label}] ${snippet}`;
  });

  return `<memory-context>\n${lines.join("\n")}\n</memory-context>`;
}

/**
 * Extract keywords from a user prompt for FTS-only memory search.
 * Used by the memory-awareness hook (not the MCP tools).
 *
 * @param {string} prompt - User message text
 * @returns {string[]} Keywords suitable for FTS5 query
 */
export function extractPromptKeywords(prompt) {
  if (!prompt || typeof prompt !== "string") return [];

  const STOPWORDS = new Set([
    "the",
    "and",
    "for",
    "with",
    "from",
    "this",
    "that",
    "are",
    "was",
    "were",
    "been",
    "has",
    "have",
    "had",
    "not",
    "but",
    "all",
    "can",
    "her",
    "his",
    "its",
    "our",
    "they",
    "you",
    "your",
    "will",
    "would",
    "could",
    "should",
    "may",
    "might",
    "shall",
    "into",
    "about",
    "over",
    "after",
    "before",
    "between",
    "under",
    "again",
    "then",
    "than",
    "also",
    "just",
    "more",
    "some",
    "other",
    "what",
    "which",
    "when",
    "where",
    "how",
    "who",
    "whom",
    "why",
    "each",
    "every",
    "both",
    "few",
    "many",
    "much",
    "most",
    "own",
    "same",
    "such",
    "only",
    "please",
    "help",
    "need",
    "want",
    "like",
    "know",
    "think",
    "make",
    "look",
    "tell",
    "give",
    "find",
    "show",
  ]);

  const MIN_LENGTH = 3;

  const words = prompt
    .toLowerCase()
    .split(/[\s,.:;!?()\[\]{}"'`\-\/\\]+/)
    .filter((w) => w.length >= MIN_LENGTH && !STOPWORDS.has(w));

  // Deduplicate and limit to 8 keywords
  return [...new Set(words)].slice(0, 8);
}
