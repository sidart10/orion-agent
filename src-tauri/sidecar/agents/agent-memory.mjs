/**
 * Agent accumulation memory (Phase 3 / 3a — MEM-01, Option 2).
 *
 * The *accumulation half* of agent memory: a model-callable, per-agent,
 * MARKDOWN-ONLY store an agent appends durable facts/decisions to during a
 * session. This is DISTINCT from:
 *   - the static-seed D8 `<agentsDir>/<slug>/MEMORY.md` (hand-authored, ships
 *     with the agent — never written by this module);
 *   - the shared SDK auto-memory `<vault>/.orion/memory/` (vault-wide, generic
 *     Write-tool path);
 *   - the `memory_chunks` RAG DB — THIS MODULE NEVER WRITES TO THE DB.
 *     (`4eb2ad66` deleted the old `remember` MCP tool precisely because it
 *     wrote into `memory_chunks`. Indexing markdown → chunks is a separate
 *     later pass (3e).)
 *
 * Store location (E-B): the SDK-native per-agent dir
 *   `<vaultRoot>/.orion/agent-memory/<slug>/MEMORY.md`
 * — one canonical per-agent dir (the same path `session-config.mjs` symlinks
 * for a future Claude-native consumer). The default-Orion bucket (no agent
 * bound) is the slug `orion`.
 *
 * Caps (3d) are enforced at the WRITE site so the loader never has to silently
 * empty an oversized file: ≤ AUTO_MEMORY_MAX_LINES lines / ≤ AUTO_MEMORY_MAX_BYTES
 * bytes. When an append would exceed the cap the OLDEST entries are trimmed and
 * a VISIBLE marker is kept — never a silent drop, never an empty file.
 *
 * The write tool (registered on the `orion` MCP server) and this loader are
 * shared by every caller. Pi is the only runtime (Spec 9).
 *
 * D9 (subagent no-leak): the loader is only ever called from the TOP-LEVEL
 * system-prompt path — `engine/pi-session-host.mjs`. The subagent-dispatch
 * path (`pi-subagent-runner.mjs`) assembles its own AGENTS.md-only body and
 * never calls this module, so accumulation never leaks into a subagent's
 * dispatched body.
 *
 * @module agents/agent-memory
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "fs";
import { join, basename } from "path";

// ---------------------------------------------------------------------------
// Caps — SINGLE SOURCE OF TRUTH (pi-system-prompt.mjs re-imports these).
// Mirrors Claude SDK cli.js Q14() auto-memory caps.
// ---------------------------------------------------------------------------

/** Hard cap on lines kept in a per-agent MEMORY.md (and emitted into the prompt). */
export const AUTO_MEMORY_MAX_LINES = 200;

/**
 * Hard cap (bytes) on a per-agent MEMORY.md. Enforced at the write site so the
 * file can never grow unbounded — the loader therefore never has to treat an
 * oversized file as empty.
 */
export const AUTO_MEMORY_MAX_BYTES = 50 * 1024;

/** Default bucket slug when no agent is bound (default-Orion chat). */
export const DEFAULT_AGENT_MEMORY_SLUG = "orion";

/** Visible marker line inserted when the OLDEST entries are trimmed by the cap. */
const TRIM_MARKER = "<!-- older entries trimmed to stay within the memory cap -->";

/** Stable heading written once at the top of a fresh per-agent bundle. */
const BUNDLE_HEADER = "# Agent Memory";

// ---------------------------------------------------------------------------
// Slug sanitization (mirrors resolveAgentDir's path-traversal guard).
// ---------------------------------------------------------------------------

/**
 * Normalize an agent slug to a safe single path segment, or fall back to the
 * default-Orion bucket. Rejects path-traversal-shaped slugs (`/`, `\`, `..`).
 *
 * @param {string|null|undefined} slug
 * @returns {string} A safe slug, never empty.
 */
export function safeAgentMemorySlug(slug) {
  if (!slug || typeof slug !== "string") return DEFAULT_AGENT_MEMORY_SLUG;
  const trimmed = slug.trim();
  if (!trimmed) return DEFAULT_AGENT_MEMORY_SLUG;
  if (
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    basename(trimmed) !== trimmed
  ) {
    return DEFAULT_AGENT_MEMORY_SLUG;
  }
  return trimmed;
}

/**
 * Resolve the per-agent memory directory.
 *
 * @param {object} params
 * @param {string|null|undefined} params.vaultRoot - Vault root (e.g. getOrionHome()/ORION_VAULT_ROOT).
 * @param {string|null|undefined} params.agentSlug  - Active top-level agent slug (or null → default Orion).
 * @returns {string|null} Absolute dir path, or null when no vault is available.
 */
export function resolveAgentMemoryDir({ vaultRoot, agentSlug }) {
  if (!vaultRoot || typeof vaultRoot !== "string") return null;
  const slug = safeAgentMemorySlug(agentSlug);
  return join(vaultRoot, ".orion", "agent-memory", slug);
}

/** Resolve the per-agent MEMORY.md file path (null when no vault). */
export function resolveAgentMemoryFile({ vaultRoot, agentSlug }) {
  const dir = resolveAgentMemoryDir({ vaultRoot, agentSlug });
  return dir ? join(dir, "MEMORY.md") : null;
}

// ---------------------------------------------------------------------------
// Cap enforcement (3d) — pure helper, easy to unit-test.
// ---------------------------------------------------------------------------

/**
 * Trim `text` so it respects BOTH the line cap and the byte cap. Trimming
 * removes the OLDEST content lines (those right after the header) and inserts a
 * VISIBLE marker. The header line is always preserved. Never returns empty
 * content for non-empty input — at minimum the header + marker survive.
 *
 * @param {string} text
 * @returns {string}
 */
export function enforceAgentMemoryCap(text) {
  if (typeof text !== "string" || text.length === 0) return text;

  let lines = text.split("\n");

  // Split header (first line if it's our bundle header) from body so trimming
  // never discards the heading.
  let header = null;
  if (lines.length > 0 && lines[0].trim() === BUNDLE_HEADER) {
    header = lines[0];
    lines = lines.slice(1);
  }

  let trimmed = false;
  // Drop oldest body lines until BOTH caps are satisfied. Account for the
  // marker line that will be inserted once any trimming has occurred.
  while (lines.length > 0 && exceedsCap(header, lines, trimmed)) {
    lines.shift();
    trimmed = true;
  }

  const bodyLines = trimmed ? [TRIM_MARKER, ...lines] : lines;
  return rebuild(header, bodyLines);
}

/** True when header+body (plus a marker when `trimmed`) exceeds either cap. */
function exceedsCap(header, lines, trimmed) {
  const effective = trimmed ? [TRIM_MARKER, ...lines] : lines;
  const lineCount = (header ? 1 : 0) + effective.length;
  if (lineCount > AUTO_MEMORY_MAX_LINES) return true;
  const bytes = Buffer.byteLength(rebuild(header, effective), "utf8");
  return bytes > AUTO_MEMORY_MAX_BYTES;
}

function rebuild(header, bodyLines) {
  const parts = [];
  if (header) parts.push(header);
  parts.push(...bodyLines);
  return parts.join("\n");
}

// ---------------------------------------------------------------------------
// Entry formatting + append (the write tool's core).
// ---------------------------------------------------------------------------

/**
 * Format a single provenance-stamped markdown entry.
 *
 * @param {object} params
 * @param {string} params.content
 * @param {string} [params.kind='fact']      - 'fact' | 'episode'
 * @param {string[]} [params.tags]
 * @param {string} [params.source='agent']   - provenance source label
 * @param {string|null} [params.conversationId]
 * @param {Date} [params.now]                 - injectable clock for tests
 * @returns {string} The entry block (no trailing newline).
 */
export function formatAgentMemoryEntry({
  content,
  kind = "fact",
  tags,
  source = "agent",
  conversationId = null,
  now = new Date(),
}) {
  const date = now.toISOString().slice(0, 10); // YYYY-MM-DD
  const metaBits = [`kind: ${kind}`, `date: ${date}`, `source: ${source}`];
  if (conversationId) metaBits.push(`session: ${conversationId}`);
  if (Array.isArray(tags) && tags.length > 0) {
    const clean = tags.map((t) => String(t).trim()).filter(Boolean);
    if (clean.length > 0) metaBits.push(`tags: ${clean.join(", ")}`);
  }
  const body = String(content).trim();
  // `- [meta]` provenance line, then the content indented under it.
  return `- [${metaBits.join(" · ")}]\n  ${body.replace(/\n/g, "\n  ")}`;
}

/**
 * Append a provenance-stamped markdown entry to the per-agent bundle, enforcing
 * the cap at the write site. In-sidecar fs (bypasses the sandbox entirely).
 *
 * NEVER writes to memory_chunks / any DB.
 *
 * @param {object} params
 * @param {string|null|undefined} params.vaultRoot
 * @param {string|null|undefined} params.agentSlug
 * @param {string} params.content
 * @param {string} [params.kind='fact']
 * @param {string[]} [params.tags]
 * @param {string} [params.source='agent']
 * @param {string|null} [params.conversationId]
 * @param {Date} [params.now]
 * @param {function} [params.invoke] - Optional memory-invoke bridge fn
 *   `(command, args) => Promise`. When supplied, a successful write fires the
 *   VAL-003 enqueue-only `index_path` signal (fail-soft) so the remembered fact
 *   becomes searchable on the next query. This path lives OUTSIDE the PARA
 *   body-walk, so the explicit MEMORY.md path + `source: 'agent-memory'` are
 *   required for the indexer to reach it (indexer.rs supports source="agent-memory").
 * @returns {{ ok: boolean, path?: string, slug?: string, reason?: string, trimmed?: boolean }}
 */
export function appendAgentMemory({
  vaultRoot,
  agentSlug,
  content,
  kind = "fact",
  tags,
  source = "agent",
  conversationId = null,
  now = new Date(),
  invoke = null,
}) {
  if (!content || typeof content !== "string" || !content.trim()) {
    return { ok: false, reason: "empty content" };
  }
  const dir = resolveAgentMemoryDir({ vaultRoot, agentSlug });
  if (!dir) {
    // Fail-safe: no vault (boot-before-auth) → skip the write gracefully.
    return { ok: false, reason: "no vault root" };
  }
  const slug = safeAgentMemorySlug(agentSlug);
  const filePath = join(dir, "MEMORY.md");

  try {
    mkdirSync(dir, { recursive: true });

    let existing = "";
    if (existsSync(filePath)) {
      try {
        existing = readFileSync(filePath, "utf8");
      } catch {
        existing = "";
      }
    }

    const entry = formatAgentMemoryEntry({
      content,
      kind,
      tags,
      source,
      conversationId,
      now,
    });

    let next;
    if (existing.trim().length === 0) {
      next = `${BUNDLE_HEADER}\n\n${entry}\n`;
    } else {
      const base = existing.endsWith("\n") ? existing : `${existing}\n`;
      next = `${base}${entry}\n`;
    }

    const before = next;
    const capped = enforceAgentMemoryCap(next);
    const trimmed = capped !== before;

    writeFileSync(filePath, capped.endsWith("\n") ? capped : `${capped}\n`, "utf8");

    // VAL-003: signal the Rust reindex queue (enqueue-only, AD1) so this
    // remembered fact is searchable on the next query. The per-agent MEMORY.md
    // lives OUTSIDE the PARA body-walk, so we target the explicit path with
    // source='agent-memory'. Fail-soft + fire-and-forget: a signal failure must
    // NEVER break the (already-completed) markdown write.
    if (typeof invoke === "function") {
      try {
        Promise.resolve(
          invoke("index_path", {
            path: filePath,
            source: "agent-memory",
            entityType: "document",
          }),
        ).catch(() => {});
      } catch {
        // synchronous throw from a misbehaving bridge — ignore (fail-soft)
      }
    }

    return { ok: true, path: filePath, slug, trimmed };
  } catch (err) {
    return { ok: false, reason: err?.message || String(err), path: filePath, slug };
  }
}

// ---------------------------------------------------------------------------
// Episodic journal: a dated, append-only daily log that feeds compounding
// synthesis. This is deliberately separate from the capped per-agent memory
// bundle above; trimming a journal would silently destroy early decisions.
// ---------------------------------------------------------------------------

/** Stable heading written once at the top of a fresh per-day journal file. */
const JOURNAL_HEADER_PREFIX = "# Journal";

/**
 * Resolve the per-vault journal directory.
 *
 * @param {object} params
 * @param {string|null|undefined} params.vaultRoot
 * @returns {string|null} Absolute dir path, or null when no vault is available.
 */
export function resolveJournalDir({ vaultRoot }) {
  if (!vaultRoot || typeof vaultRoot !== "string") return null;
  return join(vaultRoot, ".orion", "journal");
}

/**
 * Resolve the dated journal file for a given day.
 *
 * @param {object} params
 * @param {string|null|undefined} params.vaultRoot
 * @param {Date} [params.now]
 * @returns {string|null} Absolute file path, or null when no vault is available.
 */
export function resolveJournalFile({ vaultRoot, now = new Date() }) {
  const dir = resolveJournalDir({ vaultRoot });
  if (!dir) return null;
  const date = now.toISOString().slice(0, 10);
  return join(dir, `${date}.md`);
}

/**
 * Append a provenance-stamped entry to the dated journal. This never trims,
 * clobbers, or writes directly to a DB; indexing is a fail-soft enqueue signal.
 *
 * @param {object} params
 * @param {string|null|undefined} params.vaultRoot
 * @param {string} params.content
 * @param {string} [params.kind='episode']
 * @param {string[]} [params.tags]
 * @param {string} [params.source='journal']
 * @param {string|null} [params.conversationId]
 * @param {Date} [params.now]
 * @param {function} [params.invoke]
 * @returns {{ ok: boolean, path?: string, date?: string, reason?: string }}
 */
export function appendJournalEntry({
  vaultRoot,
  content,
  kind = "episode",
  tags,
  source = "journal",
  conversationId = null,
  now = new Date(),
  invoke = null,
}) {
  if (!content || typeof content !== "string" || !content.trim()) {
    return { ok: false, reason: "empty content" };
  }
  const dir = resolveJournalDir({ vaultRoot });
  if (!dir) {
    return { ok: false, reason: "no vault root" };
  }

  const date = now.toISOString().slice(0, 10);
  const filePath = join(dir, `${date}.md`);

  try {
    mkdirSync(dir, { recursive: true });

    let existing = "";
    if (existsSync(filePath)) {
      try {
        existing = readFileSync(filePath, "utf8");
      } catch {
        existing = "";
      }
    }

    const entry = formatAgentMemoryEntry({
      content,
      kind,
      tags,
      source,
      conversationId,
      now,
    });

    let next;
    if (existing.trim().length === 0) {
      next = `${JOURNAL_HEADER_PREFIX} - ${date}\n\n${entry}\n`;
    } else {
      const base = existing.endsWith("\n") ? existing : `${existing}\n`;
      next = `${base}${entry}\n`;
    }

    writeFileSync(filePath, next.endsWith("\n") ? next : `${next}\n`, "utf8");

    if (typeof invoke === "function") {
      try {
        Promise.resolve(
          invoke("index_path", {
            path: filePath,
            source: "journal",
            entityType: "document",
          }),
        ).catch(() => {});
      } catch {
        // Fail-soft: the markdown write already succeeded.
      }
    }

    return { ok: true, path: filePath, date };
  } catch (err) {
    return { ok: false, reason: err?.message || String(err), path: filePath, date };
  }
}

// ---------------------------------------------------------------------------
// Loader (3c) — capped read → top-level system-prompt section.
// ---------------------------------------------------------------------------

/**
 * Build the per-agent accumulation-memory section for the TOP-LEVEL system
 * prompt. Capped read with a VISIBLE truncation marker (never silent-empty).
 * Returns '' when there is no vault or no bundle content yet (section omitted).
 *
 * D9: callers MUST only invoke this from top-level prompt builders, never from
 * the subagent-dispatch path.
 *
 * @param {object} params
 * @param {string|null|undefined} params.vaultRoot
 * @param {string|null|undefined} params.agentSlug
 * @returns {string} The section, or '' when empty/unavailable.
 */
export function buildAgentMemorySection({ vaultRoot, agentSlug }) {
  const filePath = resolveAgentMemoryFile({ vaultRoot, agentSlug });
  if (!filePath || !existsSync(filePath)) return "";

  let raw;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
  if (!raw || raw.trim().length === 0) return "";

  // Defensive load-time cap (the write site already enforces it, but a file
  // edited by hand could exceed it). VISIBLE marker, never empty.
  let content = raw;
  const lines = raw.split("\n");
  if (lines.length > AUTO_MEMORY_MAX_LINES) {
    const capped = lines.slice(0, AUTO_MEMORY_MAX_LINES);
    capped.push(`... (truncated, agent MEMORY.md > ${AUTO_MEMORY_MAX_LINES} lines)`);
    content = capped.join("\n");
  } else if (Buffer.byteLength(raw, "utf8") > AUTO_MEMORY_MAX_BYTES) {
    // Byte-cap overflow: keep a head slice with a visible marker rather than
    // dropping everything (the silent-empty bug this whole design avoids).
    const head = Buffer.from(raw, "utf8")
      .subarray(0, AUTO_MEMORY_MAX_BYTES)
      .toString("utf8");
    content = `${head}\n... (truncated, agent MEMORY.md > ${AUTO_MEMORY_MAX_BYTES} bytes)`;
  }

  return (
    "# Accumulated Agent Memory\n\n" +
    "This is your own accumulated working memory for this agent identity. It was " +
    "written by you in past sessions via the `remember` tool. Build on it; do not repeat it back verbatim.\n\n" +
    content.trim()
  );
}

// ---------------------------------------------------------------------------
// Bundle enumeration (Phase 4 / 4a — memory-distillation cron consumer).
// ---------------------------------------------------------------------------

/**
 * Enumerate every per-agent memory bundle that exists under
 * `<vaultRoot>/.orion/agent-memory/`. A "bundle" is a subdirectory that
 * contains a `MEMORY.md` file. Returns one descriptor per bundle so the
 * nightly distillation cron can iterate the agents that have accumulated
 * memory without re-deriving the path convention.
 *
 * fs-only — this NEVER touches the DB (preserves the module invariant). Fully
 * defensive: returns `[]` when `vaultRoot` is falsy, when the
 * `.orion/agent-memory` directory is absent, or on any fs error.
 *
 * @param {string|null|undefined} vaultRoot - Vault root (getOrionHome()/ORION_VAULT_ROOT).
 * @returns {{ slug: string, dir: string, filePath: string }[]}
 */
export function listAgentMemoryBundles(vaultRoot) {
  if (!vaultRoot || typeof vaultRoot !== "string") return [];

  const baseDir = join(vaultRoot, ".orion", "agent-memory");
  let entries;
  try {
    if (!existsSync(baseDir)) return [];
    entries = readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const bundles = [];
  for (const entry of entries) {
    try {
      // Resolve real directories — accept symlinks-to-dirs too (statSync on
      // the joined path). A plain file directly under agent-memory is skipped.
      const dir = join(baseDir, entry.name);
      const isDir = entry.isDirectory()
        ? true
        : entry.isSymbolicLink()
          ? statSync(dir).isDirectory()
          : false;
      if (!isDir) continue;

      const filePath = join(dir, "MEMORY.md");
      if (!existsSync(filePath)) continue;

      bundles.push({ slug: entry.name, dir, filePath });
    } catch {
      // Skip an unreadable entry rather than aborting the whole enumeration.
      continue;
    }
  }
  return bundles;
}
