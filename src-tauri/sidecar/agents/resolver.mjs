/**
 * Agent Resolver — turn a slug into a runtime-ready config bundle.
 *
 * Used by handler.mjs at query start when options.agentSlug is set. The
 * resolver joins the DB cache (user-editable fields) with the filesystem
 * source of truth (system prompt body) so a single call produces everything
 * needed to launch a run.
 *
 * Part of Multica backend port (IMPL-001, plan §5 Phase 1).
 *
 * Locked decision #1: agents.custom_env / custom_args / mcp_config are the
 * authoritative source for those fields — the markdown file is NOT consulted
 * for them. Only the system prompt body (everything after `---` frontmatter)
 * is sourced from the filesystem.
 */

import { createRequire } from "module";
import { readFileSync, existsSync, statSync } from "fs";
import { join, isAbsolute } from "path";

const AGENTS_FILENAME = "AGENTS.md";

const _require = createRequire(import.meta.url);

/**
 * Lazily open a read-only connection to the vault DB.
 * @param {string} [explicitPath]
 */
function openDb(explicitPath) {
  const dbPath = explicitPath || process.env.ORION_DB_PATH;
  if (!dbPath) return null;
  try {
    const { DatabaseSync } = _require("node:sqlite");
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}

/**
 * Strip frontmatter from a markdown agent file and return the remainder.
 * Mirrors prompts/loader.mjs#parseFrontmatter but keyed on the `---` shape
 * (YAML-style) rather than HTML comments.
 *
 * @param {string} content
 */
function extractAgentBody(content) {
  if (typeof content !== "string") return "";
  const match = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  if (!match) return content.trim();
  return content.slice(match[0].length).trim();
}

/**
 * Safely parse a JSON column value. Returns null on empty/invalid input.
 * @param {unknown} raw
 * @returns {unknown | null}
 */
function parseJsonColumn(raw) {
  if (raw == null) return null;
  if (typeof raw !== "string") return raw;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/**
 * @typedef {object} ResolvedAgent
 * @property {object} agent - Raw agents row (camelCase fields).
 * @property {string} systemPrompt - Markdown body (frontmatter stripped).
 * @property {Record<string, string> | null} customEnv - Parsed env map.
 * @property {string[] | null} customArgs - Parsed CLI args array.
 * @property {Record<string, unknown> | null} mcpConfig - Parsed MCP config.
 */

/**
 * Resolve an agent by slug.
 *
 * @param {string} slug
 * @param {object} [opts]
 * @param {string} [opts.dbPath] - Override the DB path (default: ORION_DB_PATH env).
 * @param {string} [opts.agentsDir] - Override the agents directory (default: derive from source_path).
 * @returns {ResolvedAgent | null} `null` when slug is not found or DB is unavailable.
 */
export function resolveAgent(slug, opts = {}) {
  if (typeof slug !== "string" || slug.length === 0) return null;

  const db = openDb(opts.dbPath);
  if (!db) return null;

  try {
    // Ensure table exists before selecting — fresh installs may not have run
    // migration 0045 yet.
    const tableRow = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='agents'",
      )
      .get();
    if (!tableRow) return null;

    const row = db
      .prepare(
        `SELECT id, name, slug, description, avatar_emoji AS avatarEmoji,
                source_path AS sourcePath, provider, model,
                custom_env AS customEnv, custom_args AS customArgs,
                mcp_config AS mcpConfig,
                max_concurrent_runs AS maxConcurrentRuns,
                is_archived AS isArchived,
                created_at AS createdAt, updated_at AS updatedAt
           FROM agents
          WHERE slug = ?`,
      )
      .get(slug);

    if (!row) return null;

    // Load system prompt body from the markdown file.
    //
    // Per D7 (initLoader.mjs:70-73), source_path stores the FOLDER path
    // (e.g., prompts/agents/architect/) for folder-layout agents. Older
    // pre-WFS-agent-folder-unification rows may still contain a file path
    // (e.g., prompts/agents/architect.md). Handle both:
    //   - Directory → read <dir>/AGENTS.md
    //   - File      → read directly (legacy back-compat)
    //   - Missing   → empty systemPrompt + logged warning
    //
    // We always return a ResolvedAgent object (even on read failure) so
    // callers like dispatchAutopilotRun and runner.mjs whose null-check is
    // `if (!resolved) throw` keep working. A logged warning replaces the
    // previous silent catch so future breakage surfaces in logs.
    let systemPrompt = "";
    const candidate = row.sourcePath;
    if (typeof candidate === "string" && candidate.length > 0) {
      const resolvedPath = isAbsolute(candidate)
        ? candidate
        : opts.agentsDir
          ? join(opts.agentsDir, candidate)
          : candidate;
      if (!existsSync(resolvedPath)) {
        console.warn(
          `[resolver] source_path does not exist for agent "${slug}": ${resolvedPath}`,
        );
      } else {
        let filePath = resolvedPath;
        let isDir = false;
        try {
          isDir = statSync(resolvedPath).isDirectory();
        } catch (err) {
          console.warn(
            `[resolver] statSync failed for agent "${slug}" at ${resolvedPath}: ${err?.message ?? err}`,
          );
        }
        if (isDir) {
          filePath = join(resolvedPath, AGENTS_FILENAME);
          if (!existsSync(filePath)) {
            console.warn(
              `[resolver] ${AGENTS_FILENAME} missing inside folder for agent "${slug}": ${filePath}`,
            );
            filePath = null;
          }
        }
        if (filePath) {
          try {
            const content = readFileSync(filePath, "utf-8");
            systemPrompt = extractAgentBody(content);
          } catch (err) {
            console.warn(
              `[resolver] failed to read agent body for "${slug}" at ${filePath}: ${err?.message ?? err}`,
            );
          }
        }
      }
    }

    return {
      agent: row,
      systemPrompt,
      customEnv: /** @type {Record<string, string> | null} */ (
        parseJsonColumn(row.customEnv)
      ),
      customArgs: /** @type {string[] | null} */ (
        parseJsonColumn(row.customArgs)
      ),
      mcpConfig: /** @type {Record<string, unknown> | null} */ (
        parseJsonColumn(row.mcpConfig)
      ),
    };
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Resolve an agent by ID (`agent_<slug>`). Convenience wrapper.
 *
 * @param {string} agentId
 * @param {object} [opts]
 */
export function resolveAgentById(agentId, opts = {}) {
  if (typeof agentId !== "string") return null;
  const slug = agentId.startsWith("agent_") ? agentId.slice(6) : agentId;
  return resolveAgent(slug, opts);
}
