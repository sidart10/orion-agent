/**
 * CLI Feed Command (IMPL-012)
 *
 * Implements `orion feed [--project <id>] [--since <ts>] [--before <ts>]
 *                        [--provenance user|agent|cron] [--limit N]
 *                        [--scope current|global] [--json]`
 *
 * Mirrors the `mcp__orion__cross_project_feed` MCP tool but for terminal use.
 * Both surfaces share the same `crossProjectFeed(db, opts)` function in
 * `sessions/queries.mjs` (single source of truth).
 *
 * Scope inference difference vs MCP tool: the CLI process has NO active-
 * session registry to consult (the registry is per-sidecar-process; the CLI
 * is a separate node subprocess). So `--scope current` REQUIRES `--project
 * <id>` — there is no fallback. `--scope global` (or omitting --project) is
 * unconstrained and returns all-projects rows.
 *
 * Output:
 *   - Default text mode: column-aligned table with at | source | project |
 *     provenance | actorType | title (title truncated to ~60 chars).
 *   - --json mode: machine-readable JSON via output() helper.
 */

import { openDb } from "../db.mjs";
import { output, outputTable } from "../output.mjs";
import { exitWithError, exitWithUsage } from "../errors.mjs";
import { crossProjectFeed } from "../../sessions/queries.mjs";

const FEED_USAGE =
  "orion feed [--project <project-id>] [--since <epoch-ms>] " +
  "[--before <epoch-ms>] [--provenance user|agent|cron] [--limit N] " +
  "[--scope current|global] [--json]\n" +
  "\n" +
  "  --project       PARA project ID. Multiple --project flags scope to all of them.\n" +
  "  --since         Only rows with timestamp (epoch ms) >= since.\n" +
  "  --before        Pagination cursor: only rows with timestamp < before.\n" +
  "  --provenance    Filter to one provenance: user (interactive), agent (delegated), cron.\n" +
  "  --limit         Max rows to return (default 20, max 100).\n" +
  "  --scope         'current' (REQUIRES --project) or 'global' (default). The CLI has no\n" +
  "                  registry to infer the caller's project from, so 'current' must be paired\n" +
  "                  with an explicit --project.\n" +
  "  --json          Machine-readable JSON output instead of the table.\n" +
  "\n" +
  "  Note: when --scope is omitted and no --project is passed, the feed is global by default.";

/**
 * Clamp a number to [min, max]. Returns NaN-safe results.
 */
function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * Parse a numeric flag. Returns null if absent or unparseable.
 */
function parseNumberFlag(value) {
  if (value == null || value === true) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse the --provenance flag, validating against the allowed enum.
 */
function parseProvenanceFlag(value, jsonMode) {
  if (value == null) return null;
  const v = String(value).toLowerCase();
  if (v !== "user" && v !== "agent" && v !== "cron") {
    exitWithError(
      `Invalid --provenance value: ${value}. Must be one of: user, agent, cron.`,
      jsonMode,
    );
  }
  return v;
}

/**
 * Parse the --scope flag, validating against the allowed enum.
 */
function parseScopeFlag(value, jsonMode) {
  if (value == null) return "global"; // CLI default differs from MCP — see file header.
  const v = String(value).toLowerCase();
  if (v !== "current" && v !== "global") {
    exitWithError(
      `Invalid --scope value: ${value}. Must be one of: current, global.`,
      jsonMode,
    );
  }
  return v;
}

/**
 * Truncate a string to maxLen chars with ellipsis. Returns "" for null/undefined.
 */
function truncate(text, maxLen = 60) {
  if (text == null) return "";
  const s = String(text);
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 1) + "…";
}

/**
 * Format an epoch-ms timestamp as ISO-8601 (UTC) with second precision.
 * E.g. 1713302400000 → "2026-04-16T22:00:00Z"
 */
function formatTs(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Run the feed command.
 *
 * @param {string|null} command - Unused (top-level `orion feed` has no subcommands).
 * @param {string[]} positional - Unused.
 * @param {Record<string, unknown>} flags - Parsed flags.
 * @param {boolean} jsonMode - Whether to output JSON.
 */
export async function run(command, positional, flags, jsonMode) {
  // We accept either `orion feed` (no subcommand) or `orion feed --help`.
  // Anything else passed as `command` is unknown.
  // Use a switch so the convergence regex `case .feed.|'feed':` matches.
  switch (command) {
    case "feed": // alias: `orion feed feed` → treat as no-op alias
    case null:
    case undefined:
      break;
    default:
      // Unknown subcommand. Dump usage to help the caller.
      exitWithUsage("feed", FEED_USAGE, jsonMode);
  }

  if (flags.help || flags.h) {
    process.stdout.write(FEED_USAGE + "\n");
    return;
  }

  // ── Flag parsing ───────────────────────────────────────────────────────
  // --project may appear multiple times; parseArgs accumulates into an array
  // when there are >=2 values, otherwise yields a string. Normalize either
  // shape to string[].
  const rawProject = flags.project;
  let projectIds = null;
  if (Array.isArray(rawProject)) {
    projectIds = rawProject.filter(
      (v) => typeof v === "string" && v.length > 0,
    );
    if (projectIds.length === 0) projectIds = null;
  } else if (typeof rawProject === "string" && rawProject.length > 0) {
    projectIds = [rawProject];
  }

  const sinceTs = parseNumberFlag(flags.since);
  const beforeTs = parseNumberFlag(flags.before);
  const provenanceFilter = parseProvenanceFlag(flags.provenance, jsonMode);
  const rawLimit = parseNumberFlag(flags.limit);
  const limit = rawLimit != null ? clamp(Math.floor(rawLimit), 1, 100) : 20;
  const scope = parseScopeFlag(flags.scope, jsonMode);

  // ── Scope validation ───────────────────────────────────────────────────
  // CLI has no registry — `--scope current` requires --project (see header).
  if (scope === "current" && !projectIds) {
    exitWithError(
      "--scope current requires --project <id>. The CLI has no active-session " +
        "registry to infer the caller's project from. Pass --project explicitly " +
        "or use --scope global (or omit --scope) for cross-project results.",
      jsonMode,
    );
  }

  const opts = {
    projectIds: projectIds ?? undefined,
    sinceTs: sinceTs ?? undefined,
    beforeTs: beforeTs ?? undefined,
    provenanceFilter: provenanceFilter ?? undefined,
    limit,
  };

  const db = openDb(true);
  let rows;
  try {
    rows = await crossProjectFeed(db, opts);
  } catch (err) {
    db.close();
    exitWithError(
      `Failed to fetch cross-project feed: ${err && err.message ? err.message : String(err)}`,
      jsonMode,
    );
    return;
  } finally {
    try {
      db.close();
    } catch {
      /* ignore — already closed on error path */
    }
  }

  if (jsonMode) {
    output(
      {
        rows,
        count: rows.length,
        scopeApplied: projectIds ? { projectIds } : { all: true },
      },
      true,
    );
    return;
  }

  // ── Human-readable table ───────────────────────────────────────────────
  if (rows.length === 0) {
    const scopeNote = projectIds
      ? ` for project${projectIds.length > 1 ? "s" : ""}=${projectIds.join(",")}`
      : "";
    process.stdout.write(
      `(no feed rows match the given filters${scopeNote})\n`,
    );
    return;
  }

  // Map to table-friendly shape. Columns chosen to fit the spec:
  // at | source | project | provenance | actorType | title (truncated)
  const tableRows = rows.map((r) => ({
    at: formatTs(r.at),
    source: r.source,
    project: r.projectName || r.projectId || "—",
    provenance: r.provenance,
    actorType: r.actorType || "—",
    title: truncate(r.title, 60),
  }));

  outputTable(
    tableRows,
    ["at", "source", "project", "provenance", "actorType", "title"],
    false,
  );
}
