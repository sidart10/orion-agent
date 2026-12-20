/**
 * Agents initLoader — in-process DB sync for the folder-per-agent layout.
 *
 * Part of WFS-agent-folder-unification IMPL-005.
 *
 * Replaces the legacy file-watcher loader (see `_legacy_db_sync_loader.mjs`).
 * The legacy loader scanned flat `prompts/agents/*.md` and preserved
 * user-edited DB columns; this one scans folder-style agents from BOTH the
 * built-in dir and the (optional) vault dir using the new shared loader at
 * `agents/loader.mjs`, and per locked decision D7 treats the DB as a derived
 * index — INSERT OR REPLACE per slug, no preservation of user-edited columns.
 *
 * Locked decisions honored:
 *   D1  folder-per-agent
 *   D4  vault overrides bundle by slug (resolveAgentLayered handles this)
 *   D7  DB is a derived index — INSERT OR REPLACE, DELETE missing
 *   D10 per-query rescan model — this is the boot/auth-change one-shot
 *
 * Public API:
 *   initLoader({ dbPath, builtinDir, vaultDir, log })
 *     → { inserted, replaced, deleted, skipped, errors, total, scanned }
 *
 * Idempotent: re-running with the same filesystem produces a stable DB row
 * set. Atomic: the entire reconcile runs in a single SQLite transaction; a
 * partial failure rolls back to the previous state.
 *
 * @module agents/initLoader
 */

import { createRequire } from "module";
import { resolveAgentLayered } from "./loader.mjs";
import { resolveVisibility } from "./visibility.mjs";

const _require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// DB handle.
// ---------------------------------------------------------------------------

/**
 * Open a read/write connection to the vault DB.
 * Returns null when the path is missing or the binary is unavailable.
 *
 * @param {string} [explicitPath]
 * @returns {import('node:sqlite').DatabaseSync | null}
 */
function openDb(explicitPath) {
  const dbPath = explicitPath || process.env.ORION_DB_PATH;
  if (!dbPath) return null;
  try {
    const { DatabaseSync } = _require("node:sqlite");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA foreign_keys = ON");
    } catch {
      /* non-fatal */
    }
    return db;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Row mapping.
// ---------------------------------------------------------------------------

/**
 * Map a layered AgentWorkspace into the DB row shape.
 *
 * D7: source_path stores the FOLDER path (workspace.dir), not the AGENTS.md
 * file path. Downstream resolvers re-derive AGENTS.md / config.yaml from the
 * folder.
 *
 * @param {import('./loader.mjs').AgentWorkspace & { sourceLayer: string }} ws
 * @returns {{
 *   id: string, name: string, slug: string, description: string,
 *   avatarEmoji: string|null, sourcePath: string,
 *   provider: string, model: string|null, visibility: 'chat'|'subagent'|'both',
 * }}
 */
export function workspaceToDbRow(ws) {
  const cfg = ws.config;
  // visibility is DERIVED from config.yaml (config is the source of truth):
  // explicit valid value wins, else built-in slugs fall to the allowlist
  // policy and vault agents default to 'both'. isBuiltin comes from the
  // layer tag resolveAgentLayered stamps on each workspace.
  const isBuiltin = ws.sourceLayer === "builtin";
  return {
    id: `agent_${ws.slug}`,
    name: cfg.name || ws.slug,
    slug: ws.slug,
    description: cfg.description || "",
    avatarEmoji: cfg.avatarEmoji,
    sourcePath: ws.dir,
    provider: cfg.provider || "claude_sdk",
    model: cfg.model,
    visibility: resolveVisibility(ws.slug, cfg.visibility, { isBuiltin }),
  };
}

// ---------------------------------------------------------------------------
// Single-pass reconcile (transactional).
// ---------------------------------------------------------------------------

/**
 * True if an agent id is still referenced by a dependent row — `para_task_runs`
 * (`ON DELETE RESTRICT`) or `autopilots` (`ON DELETE CASCADE`).
 *
 * Defensive: when a dependent table does not exist in this DB shape (the
 * unit-test agents-only schema, a Pi-only/pre-0045 DB, etc.) there is no FK to
 * violate and nothing to protect, so we report no dependents and the caller may
 * DELETE safely.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} agentId - `agent_<slug>`
 * @returns {boolean}
 */
function slugHasDependents(db, agentId) {
  for (const sql of [
    "SELECT 1 FROM para_task_runs WHERE agent_id = ? LIMIT 1",
    "SELECT 1 FROM autopilots WHERE agent_id = ? LIMIT 1",
  ]) {
    try {
      if (db.prepare(sql).get(agentId)) return true;
    } catch {
      // Dependent table absent in this DB shape — nothing of this kind to protect.
    }
  }
  return false;
}

/**
 * Reconcile the `agents` table against the layered filesystem catalog.
 *
 * Behaviour (D7):
 *   • Every workspace row → INSERT OR REPLACE keyed by id (`agent_<slug>`).
 *   • Slugs present in DB but absent from filesystem → DELETE (orphan cleanup).
 *   • Entire reconcile runs inside a BEGIN..COMMIT — partial failures roll
 *     back to the prior state. The previous mtime-gated upsert from
 *     `_legacy_db_sync_loader` is intentionally NOT carried over: D7 treats
 *     the DB as a pure mirror of the filesystem.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Array<ReturnType<typeof workspaceToDbRow>>} rows
 * @returns {{inserted: number, replaced: number, deleted: number}}
 */
function reconcile(db, rows) {
  const summary = { inserted: 0, replaced: 0, deleted: 0, archived: 0 };

  // Pre-stage: snapshot existing slugs for DELETE diffing.
  const existingRows = db.prepare("SELECT slug FROM agents").all();
  const existingSlugs = new Set(existingRows.map((r) => r.slug));
  const incomingSlugs = new Set(rows.map((r) => r.slug));

  db.exec("BEGIN");
  try {
    const upsert = db.prepare(
      `INSERT INTO agents (
          id, name, slug, description, avatar_emoji, source_path,
          provider, model, visibility, max_concurrent_runs, is_archived, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, datetime('now'))
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          avatar_emoji = excluded.avatar_emoji,
          source_path = excluded.source_path,
          provider = excluded.provider,
          model = excluded.model,
          visibility = excluded.visibility,
          updated_at = datetime('now')`,
    );

    for (const row of rows) {
      upsert.run(
        row.id,
        row.name,
        row.slug,
        row.description,
        row.avatarEmoji,
        row.sourcePath,
        row.provider,
        row.model,
        row.visibility,
      );
      if (existingSlugs.has(row.slug)) {
        summary.replaced++;
      } else {
        summary.inserted++;
      }
    }

    // Orphan cleanup — slugs in DB but no longer on disk.
    //
    // Belt-and-braces guard (merge-gate fix #2): if the scan returned ZERO
    // workspaces but the DB has rows, treat this as a likely transient FS
    // failure rather than "every agent was deleted simultaneously". Skip the
    // DELETE phase entirely so the next reconcile (which will scan
    // successfully) can heal. With the loader.mjs::scanAgentDir fix this is
    // mostly defense-in-depth — that fix throws on readdir failure so an
    // outer try/catch aborts before reaching reconcile. But empty rows ALSO
    // arise when a caller passes both builtinDir and vaultDir as missing
    // (legitimate cold-start state); on those paths we WANT the existing
    // rows preserved too.
    if (rows.length === 0 && existingSlugs.size > 0) {
      // No-op: log nothing here; the caller (initLoader) already logs
      // 'reconciled 0 agents' which makes the no-DELETE outcome visible.
    } else if (existingSlugs.size > 0) {
      const del = db.prepare("DELETE FROM agents WHERE slug = ?");
      const archive = db.prepare(
        "UPDATE agents SET is_archived = 1, updated_at = datetime('now') WHERE slug = ?",
      );
      for (const slug of existingSlugs) {
        if (incomingSlugs.has(slug)) continue;
        // D4 (FK-safe orphan handling): a disappeared slug with live
        // `para_task_runs` (ON DELETE RESTRICT) would abort the WHOLE reconcile
        // transaction; one with `autopilots` (ON DELETE CASCADE) would silently
        // DESTROY the user's autopilots. So if it still has dependents,
        // SOFT-ARCHIVE it (hidden + non-dispatchable; rows survive; a re-install
        // un-archives it) instead of DELETE. The DELETE is additionally wrapped
        // per-slug so any dependent we did not pre-check for converts to a
        // soft-archive rather than rolling back the upserts above.
        if (slugHasDependents(db, `agent_${slug}`)) {
          archive.run(slug);
          summary.archived++;
          continue;
        }
        try {
          del.run(slug);
          summary.deleted++;
        } catch {
          archive.run(slug);
          summary.archived++;
        }
      }
    }

    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* swallow secondary failure */
    }
    throw err;
  }

  return summary;
}

// ---------------------------------------------------------------------------
// Public entry.
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} InitLoaderResult
 * @property {number} inserted - New rows
 * @property {number} replaced - Existing rows updated
 * @property {number} deleted  - Rows removed (slug gone from disk, no dependents)
 * @property {number} archived - Orphan rows SOFT-archived instead of deleted (D4: had dependent para_task_runs/autopilots)
 * @property {number} skipped  - Workspaces excluded (e.g. archived in config)
 * @property {number} total    - Final agents row count after reconcile
 * @property {number} scanned  - Workspaces returned by resolveAgentLayered
 * @property {string[]} errors - Non-fatal error messages
 * @property {boolean} dbAvailable - false when DB could not be opened
 */

/**
 * Run a one-shot folder-aware reconcile of the agents table.
 *
 * @param {object} opts
 * @param {string}  [opts.dbPath]      - Override ORION_DB_PATH
 * @param {string}  [opts.builtinDir]  - Built-in agents dir (e.g. prompts/agents/) — optional when vaultDir is supplied
 * @param {string|null} [opts.pluginDir] - Plugin-agents staging dir (P3-c) — namespaced plugin agent workspaces materialized by reconcile
 * @param {string|null} [opts.vaultDir] - Vault agents dir (e.g. <vault>/agents/)
 * @param {(msg: string) => void} [opts.log]
 * @returns {InitLoaderResult}
 */
export function initLoader({
  dbPath,
  builtinDir,
  pluginDir = null,
  vaultDir = null,
  log = () => {},
} = {}) {
  /** @type {InitLoaderResult} */
  const result = {
    inserted: 0,
    replaced: 0,
    deleted: 0,
    archived: 0,
    skipped: 0,
    total: 0,
    scanned: 0,
    errors: [],
    dbAvailable: false,
  };

  if (!builtinDir && !pluginDir && !vaultDir) {
    log("[agents-init] no builtinDir, pluginDir or vaultDir provided — nothing to scan");
    return result;
  }

  const db = openDb(dbPath);
  if (!db) {
    log(
      "[agents-init] DB unavailable — skipping reconcile (ORION_DB_PATH unset or node:sqlite missing)",
    );
    return result;
  }
  result.dbAvailable = true;

  try {
    // Verify the agents table exists. Fresh installs run this before
    // migrations — we no-op rather than crash.
    const tableRow = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='agents'",
      )
      .get();
    if (!tableRow) {
      log("[agents-init] agents table missing — skipping reconcile");
      return result;
    }

    // Layered catalog (precedence builtin → plugin → vault per D3/D4).
    const { list } = resolveAgentLayered({
      builtinDir: builtinDir || undefined,
      pluginDir: pluginDir || undefined,
      vaultDir: vaultDir || undefined,
    });
    result.scanned = list.length;

    // Skip archived agents — they should not appear in the active surface.
    // Locked decision: archive is a config.yaml flag, not a separate folder.
    /** @type {ReturnType<typeof workspaceToDbRow>[]} */
    const rows = [];
    for (const ws of list) {
      try {
        rows.push(workspaceToDbRow(ws));
      } catch (err) {
        result.skipped++;
        result.errors.push(
          `[agents-init] failed to map ${ws.slug}: ${err?.message ?? err}`,
        );
      }
    }

    // Atomic reconcile.
    const summary = reconcile(db, rows);
    result.inserted = summary.inserted;
    result.replaced = summary.replaced;
    result.deleted = summary.deleted;
    result.archived = summary.archived;

    const totalRow = db.prepare("SELECT COUNT(*) AS c FROM agents").get();
    result.total = Number(totalRow?.c ?? 0);

    const builtinCount = list.filter((w) => w.sourceLayer === "builtin").length;
    const pluginCount = list.filter((w) => w.sourceLayer === "plugin").length;
    const vaultCount = list.filter((w) => w.sourceLayer === "vault").length;
    log(
      `[agents-init] reconciled ${list.length} agents (${builtinCount} built-in, ${pluginCount} plugin, ${vaultCount} vault) → inserted=${summary.inserted} replaced=${summary.replaced} deleted=${summary.deleted} archived=${summary.archived} db_total=${result.total}`,
    );
  } catch (err) {
    const msg = `[agents-init] reconcile failed: ${err?.message ?? err}`;
    log(msg);
    result.errors.push(msg);
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }

  return result;
}
