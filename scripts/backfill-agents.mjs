#!/usr/bin/env node
/**
 * Agent Backfill Script — folder + vault aware (WFS-agent-folder-unification IMPL-005).
 *
 * Reconciles the `agents` DB table against the folder-per-agent layout
 * scanned from BOTH the built-in dir (`prompts/agents/<slug>/`) and the
 * optional vault dir (`<vault>/agents/<slug>/`).
 *
 * Per locked decision D7 the DB is a derived index — INSERT OR REPLACE per
 * slug, no preservation of user-edited columns. Slugs that disappear from the
 * filesystem are DELETE'd. The whole reconcile runs inside a single SQLite
 * transaction.
 *
 * The runtime equivalent invoked by the sidecar at boot/auth-change lives at
 * `src-tauri/sidecar/agents/initLoader.mjs` and uses `node:sqlite`. This CLI
 * uses `better-sqlite3` for dev-friendly invocation outside the sidecar.
 *
 * Usage:
 *   node scripts/backfill-agents.mjs --db <path>
 *   node scripts/backfill-agents.mjs --db <path> --vault-dir <vault-root>
 *   node scripts/backfill-agents.mjs --db <path> --builtin-dir <override>
 *   node scripts/backfill-agents.mjs --dry-run
 *
 * Env fallbacks (when CLI flags are absent):
 *   ORION_DB_PATH        →  --db
 *   ORION_VAULT_ROOT     →  --vault-dir parent (script appends `/agents`)
 *
 * Backward-compat:
 *   The legacy single-file helpers `parseFrontmatter`, `buildAgentRow`, and
 *   `upsertAgent` are still exported so the IMPL-000-era spec at
 *   `tests/unit/scripts/backfill-agents.spec.ts` keeps working. They are NOT
 *   used by the new `main()` flow — they remain for fixture-level coverage of
 *   the old shape until IMPL-009 lands and that spec is rewritten.
 *
 * See docs/architecture/cross-platform-development.md — all paths go through
 * `path.join()` / `path.resolve()`.
 */

import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import Database from "better-sqlite3";

import {
  resolveAgentLayered,
} from "../src-tauri/sidecar/agents/loader.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const DEFAULT_BUILTIN_DIR = join(REPO_ROOT, "prompts", "agents");

// ─────────────────────────────────────────────────────────────────────────────
// CLI parsing
// ─────────────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  /** @type {{
   *   dbPath: string | null,
   *   builtinDir: string,
   *   vaultDir: string | null,
   *   dryRun: boolean,
   *   quiet: boolean,
   * }} */
  const out = {
    dbPath: null,
    builtinDir: DEFAULT_BUILTIN_DIR,
    vaultDir: null,
    dryRun: false,
    quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--db") {
      out.dbPath = argv[++i];
    } else if (arg === "--builtin-dir" || arg === "--agents-dir") {
      // --agents-dir kept as legacy alias for the same flag.
      out.builtinDir = resolve(argv[++i]);
    } else if (arg === "--vault-dir") {
      // Caller supplies the vault ROOT; we append /agents.
      const raw = argv[++i];
      out.vaultDir = raw ? join(resolve(raw), "agents") : null;
    } else if (arg === "--vault-agents-dir") {
      // Direct override: caller supplies the agents dir itself.
      out.vaultDir = resolve(argv[++i]);
    } else if (arg === "--dry-run") {
      out.dryRun = true;
    } else if (arg === "--quiet") {
      out.quiet = true;
    } else if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      printUsage();
      process.exit(2);
    }
  }
  return out;
}

function printUsage() {
  console.log(
    [
      "Usage:",
      "  node scripts/backfill-agents.mjs --db <path> [options]",
      "",
      "Options:",
      "  --db <path>              Required (or set ORION_DB_PATH)",
      "  --builtin-dir <path>     Override built-in agents dir (default: <repo>/prompts/agents)",
      "  --vault-dir <vault-root> Vault ROOT — script appends /agents (or set ORION_VAULT_ROOT)",
      "  --vault-agents-dir <p>   Direct override for the vault agents dir (advanced)",
      "  --dry-run                Scan + log, do not write to DB",
      "  --quiet                  Suppress informational logs",
    ].join("\n"),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Frontmatter helpers (legacy compatibility — kept for the IMPL-000 spec).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Extract `---\n...\n---` frontmatter block and parse it as YAML.
 * Returns `null` when the file has no frontmatter or YAML is malformed.
 *
 * @deprecated Folder-style agents use `parseConfigYaml` from
 *   `src-tauri/sidecar/agents/loader.mjs`. This helper is preserved so the
 *   pre-IMPL-005 spec file remains green; new code should not import it.
 *
 * @param {string} content
 * @param {string} fileLabel
 */
function parseFrontmatter(content, fileLabel) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  try {
    const parsed = parseYaml(match[1]);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch (err) {
    console.warn(
      `  WARN: ${fileLabel} has malformed YAML frontmatter — skipping`,
    );
    return null;
  }
}

/**
 * Derive an agent record from a parsed frontmatter object.
 * @deprecated Pre-IMPL-005 helper retained for legacy spec only.
 *
 * @param {Record<string, unknown>} fm
 * @param {string} slug
 * @param {string} sourcePath
 */
function buildAgentRow(fm, slug, sourcePath) {
  const name = typeof fm.name === "string" ? fm.name.trim() : slug;
  const rawDesc = typeof fm.description === "string" ? fm.description : "";
  const description =
    rawDesc
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .shift() ?? "";
  const avatarEmoji =
    typeof fm.avatar_emoji === "string" && fm.avatar_emoji.length > 0
      ? fm.avatar_emoji
      : typeof fm.avatar === "string" && fm.avatar.length > 0
        ? fm.avatar
        : null;
  return {
    id: `agent_${slug}`,
    name,
    slug,
    description,
    avatarEmoji,
    sourcePath,
  };
}

/**
 * Upsert one agent row, preserving user customizations.
 * @deprecated Pre-IMPL-005 helper retained for legacy spec only. The new
 *   reconcile (`runReconcile`) uses INSERT OR REPLACE per D7 and does NOT
 *   preserve user fields.
 *
 * @param {Database.Database} db
 * @param {ReturnType<typeof buildAgentRow>} row
 * @returns {'inserted' | 'updated' | 'noop'}
 */
function upsertAgent(db, row) {
  const existing = db
    .prepare(
      "SELECT id, source_path, description, name FROM agents WHERE slug = ?",
    )
    .get(row.slug);

  if (!existing) {
    db.prepare(
      `INSERT INTO agents (
          id, name, slug, description, avatar_emoji, source_path,
          provider, max_concurrent_runs, is_archived
        ) VALUES (?, ?, ?, ?, ?, ?, 'claude_sdk', 1, 0)`,
    ).run(
      row.id,
      row.name,
      row.slug,
      row.description,
      row.avatarEmoji,
      row.sourcePath,
    );
    return "inserted";
  }

  const metadataChanged =
    existing.source_path !== row.sourcePath ||
    existing.description !== row.description ||
    existing.name !== row.name;
  if (!metadataChanged) return "noop";

  db.prepare(
    `UPDATE agents
       SET name = ?,
           description = ?,
           avatar_emoji = ?,
           source_path = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE slug = ?`,
  ).run(row.name, row.description, row.avatarEmoji, row.sourcePath, row.slug);
  return "updated";
}

// ─────────────────────────────────────────────────────────────────────────────
// Folder-aware reconcile (D7 — DB is derived index).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Map an AgentWorkspace into the DB row shape.
 *
 * Mirrors `workspaceToDbRow` in `src-tauri/sidecar/agents/initLoader.mjs` —
 * keep the two in sync. (Cannot import the sidecar helper here because the
 * standalone script must run on a Node version that lacks `node:sqlite`.)
 *
 * @param {object} ws  AgentWorkspace from `loader.mjs`
 * @returns {object}
 */
export function workspaceToDbRow(ws) {
  const cfg = ws.config;
  return {
    id: `agent_${ws.slug}`,
    name: cfg.name || ws.slug,
    slug: ws.slug,
    description: cfg.description || "",
    avatarEmoji: cfg.avatarEmoji,
    sourcePath: ws.dir,
    provider: cfg.provider || "claude_sdk",
    model: cfg.model,
  };
}

/**
 * Run the folder-aware reconcile against an open better-sqlite3 handle.
 *
 * D7 semantics:
 *   • Every workspace row → INSERT OR REPLACE (ON CONFLICT(id) DO UPDATE).
 *   • Slugs in DB but not on disk → DELETE.
 *   • Single transaction; rollback on partial failure.
 *
 * @param {Database.Database} db
 * @param {{builtinDir?: string, vaultDir?: string|null}} opts
 * @returns {{
 *   inserted: number, replaced: number, deleted: number,
 *   scanned: number, builtin: number, vault: number, total: number,
 * }}
 */
export function runReconcile(db, opts = {}) {
  const { list } = resolveAgentLayered({
    builtinDir: opts.builtinDir || undefined,
    vaultDir: opts.vaultDir || undefined,
  });

  const rows = list.map(workspaceToDbRow);
  const incomingSlugs = new Set(rows.map((r) => r.slug));
  const existing = db
    .prepare("SELECT slug FROM agents")
    .all()
    .map((r) => r.slug);

  const summary = {
    inserted: 0,
    replaced: 0,
    deleted: 0,
    scanned: list.length,
    builtin: list.filter((w) => w.sourceLayer === "builtin").length,
    vault: list.filter((w) => w.sourceLayer === "vault").length,
    total: 0,
  };

  const upsertStmt = db.prepare(
    `INSERT INTO agents (
        id, name, slug, description, avatar_emoji, source_path,
        provider, model, max_concurrent_runs, is_archived, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        avatar_emoji = excluded.avatar_emoji,
        source_path = excluded.source_path,
        provider = excluded.provider,
        model = excluded.model,
        updated_at = datetime('now')`,
  );
  const deleteStmt = db.prepare("DELETE FROM agents WHERE slug = ?");

  // better-sqlite3 transaction wrapper.
  const txn = db.transaction(() => {
    const existingSet = new Set(existing);
    for (const row of rows) {
      upsertStmt.run(
        row.id,
        row.name,
        row.slug,
        row.description,
        row.avatarEmoji,
        row.sourcePath,
        row.provider,
        row.model,
      );
      if (existingSet.has(row.slug)) summary.replaced++;
      else summary.inserted++;
    }
    for (const slug of existingSet) {
      if (!incomingSlugs.has(slug)) {
        deleteStmt.run(slug);
        summary.deleted++;
      }
    }
  });
  txn();

  const totalRow = db.prepare("SELECT COUNT(*) AS c FROM agents").get();
  summary.total = Number(totalRow?.c ?? 0);
  return summary;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────────

function main() {
  const args = parseArgs(process.argv.slice(2));
  let { dbPath, builtinDir, vaultDir, dryRun, quiet } = args;

  // Env fallbacks.
  if (!dbPath && process.env.ORION_DB_PATH) {
    dbPath = process.env.ORION_DB_PATH;
  }
  if (!vaultDir && process.env.ORION_VAULT_ROOT) {
    vaultDir = join(resolve(process.env.ORION_VAULT_ROOT), "agents");
  }

  // Validate built-in dir.
  if (!existsSync(builtinDir) || !statSync(builtinDir).isDirectory()) {
    if (!quiet) {
      console.warn(
        `[backfill-agents] WARN: built-in agents dir not found at ${builtinDir} — continuing with vault-only scan`,
      );
    }
    builtinDir = null;
  }

  // Vault dir is optional. Warn but don't fail when missing.
  if (vaultDir && (!existsSync(vaultDir) || !statSync(vaultDir).isDirectory())) {
    if (!quiet) {
      console.warn(
        `[backfill-agents] vault agents dir not present at ${vaultDir} — continuing with built-in only`,
      );
    }
    vaultDir = null;
  }

  if (dryRun) {
    const { list } = resolveAgentLayered({
      builtinDir: builtinDir || undefined,
      vaultDir: vaultDir || undefined,
    });
    if (!quiet) {
      console.log(
        `[backfill-agents] DRY-RUN: would reconcile ${list.length} agents`,
      );
      for (const ws of list) {
        console.log(`  ${ws.sourceLayer.padEnd(7)} ${ws.slug.padEnd(32)} ${ws.dir}`);
      }
    }
    process.exit(0);
  }

  if (!dbPath) {
    console.error(
      "ERROR: --db <path> (or ORION_DB_PATH) is required. Use --dry-run to scan without writing.",
    );
    printUsage();
    process.exit(2);
  }

  const resolvedDb = resolve(dbPath);
  if (!existsSync(resolvedDb)) {
    console.error(`ERROR: database file not found at ${resolvedDb}`);
    process.exit(1);
  }

  if (!quiet) {
    console.log(`[backfill-agents] DB:        ${resolvedDb}`);
    console.log(`[backfill-agents] Built-in:  ${builtinDir || "(none)"}`);
    console.log(`[backfill-agents] Vault:     ${vaultDir || "(none)"}`);
  }

  const db = new Database(resolvedDb);
  db.pragma("foreign_keys = ON");

  let summary;
  try {
    summary = runReconcile(db, { builtinDir, vaultDir });
  } finally {
    db.close();
  }

  if (!quiet) {
    console.log(
      `[backfill-agents] Done: scanned=${summary.scanned} (built-in=${summary.builtin} vault=${summary.vault}) inserted=${summary.inserted} replaced=${summary.replaced} deleted=${summary.deleted} db_total=${summary.total}`,
    );
  }
}

// Only run when invoked directly (not when imported for tests).
const invokedPath = resolve(process.argv[1] || "");
const thisPath = resolve(fileURLToPath(import.meta.url));
if (invokedPath === thisPath) {
  main();
}

// Exported for tests (legacy + new).
export { parseFrontmatter, buildAgentRow, upsertAgent };
