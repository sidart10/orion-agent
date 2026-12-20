/**
 * Phase-1 "1e" — existing-vault runtime migration: legacy `_meta.yaml`
 * (whole-file YAML) -> `index.md` (YAML frontmatter fence + markdown body).
 *
 * The filesystem half of the gated Phase-1 cutover. Pairs with the DB-side
 * migration `0054` (`src/db/migrations/runner.ts::applyMigration0054`, which
 * re-values `para_*.path` FILE->DIR). This module renames the on-disk manifest;
 * 0054 re-values the DB path. The run is marker-gated: once a run finishes
 * with no failures it writes a marker, and later runs on that vault are no-ops.
 *
 * SAFETY POSTURE:
 *  - `runManifestMigration()` has one production caller: the `agents_reload`
 *    handler in `sdk-runner.mjs` (after runAgentsReconcile), which passes an
 *    explicit vault root and DB path. (`status-drift-detector.mjs` imports
 *    only `stripManifestSuffix`.)
 *  - It has NO top-level side effects: importing the module opens no DB, reads
 *    no vault. All work happens inside `runManifestMigration()`; the vault root
 *    is an argument and the DB is injected (`options.db`) or opened from
 *    `options.dbPath` (falling back to ORION_DB_PATH).
 *  - It NEVER deletes an original: each `_meta.yaml` is ARCHIVED (moved) under
 *    `<vault>/.orion/para-manifest-migration/.archived-<ISO>/` after a backup
 *    snapshot, so the rename is reversible.
 *
 * Design:
 *  - DB-row-driven walk over `para_projects` / `para_areas` / `para_resources`
 *    (the authoritative entity set — structural dirs have no row, so they are
 *    excluded by construction). `path` may be a bundle DIR (post-0054 / post-1a)
 *    or a legacy `<dir>/_meta.yaml` FILE — `stripManifestSuffix` normalizes both.
 *  - Per entity, the manifest is converted VERBATIM: the raw `_meta.yaml` bytes
 *    are wrapped in a `---` fence with an empty body. Verbatim (not
 *    parse+re-serialize) keeps it byte-faithful and the reversal trivial.
 *  - ★ MANDATORY round-trip verify (premortem T1): after writing `index.md`, it
 *    is read back via `readManifest()` and `.data` is asserted deep-equal to
 *    `parseYaml(rawMeta)`. On mismatch (e.g. the YAML contained a bare `---`
 *    line, which the lazy `FRONTMATTER_RE` would close early) the entity is
 *    ABORTED: the written `index.md` is removed, the original is left untouched,
 *    and the entity is reported in `failed[]`. The completion marker is written
 *    ONLY when `failed.length === 0`, so a re-run retries failures.
 *
 * @module para/manifest-runtime-migration
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { join, isAbsolute, dirname } from "path";
import { createRequire } from "module";
import { parse as parseYaml } from "yaml";
import { readManifest } from "./manifest-frontmatter.mjs";

const _require = createRequire(import.meta.url);

// The three PARA entity tables that use the manifest-bundle convention.
// Mirrors PARA_PATH_MIGRATED_TABLES in src/db/migrations/runner.ts (0054).
const MIGRATED_TABLES = ["para_projects", "para_areas", "para_resources"];

// The four manifest-file suffixes getProjectDir()/applyMigration0054 strip
// (POSIX + Windows). Longest match wins; each is an exact tail compare.
const MANIFEST_SUFFIXES = [
  "/_meta.yaml",
  "\\_meta.yaml",
  "/index.md",
  "\\index.md",
];

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * Normalize a DB `path` to the bundle DIR by stripping a trailing manifest-file
 * suffix. Idempotent: a path that is already a dir is returned unchanged. Pure
 * string transform — never consults the filesystem. Mirrors getProjectDir()
 * (src/lib/para/project-path.ts) — ported here because the sidecar cannot import
 * frontend TS.
 *
 * @param {string} p
 * @returns {string}
 */
export function stripManifestSuffix(p) {
  if (typeof p !== "string" || p.length === 0) return p;
  for (const suffix of MANIFEST_SUFFIXES) {
    if (p.length > suffix.length && p.endsWith(suffix)) {
      return p.slice(0, p.length - suffix.length);
    }
  }
  return p;
}

/** Filesystem-safe ISO-ish timestamp: 2026-06-17T13-22-05-123Z. */
function isoStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

/** Atomic write (tempfile + rename). */
function atomicWrite(filePath, content) {
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

/**
 * Order-insensitive structural deep-equal for the plain objects/arrays/scalars
 * that `parseYaml` produces. Used by the ★ round-trip verify so a re-parse that
 * lost or reordered fields is caught regardless of key order.
 */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null) return a === b;
  if (typeof a !== "object" || typeof b !== "object") {
    // NaN-safe scalar compare.
    return a !== a && b !== b;
  }
  const aArr = Array.isArray(a);
  const bArr = Array.isArray(b);
  if (aArr !== bArr) return false;
  if (aArr) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqual(a[k], b[k])) return false;
  }
  return true;
}

/**
 * Lazily open the profile DB via node:sqlite (mirrors tasks/runs.mjs::openDb).
 * Only reached on the real run when no `db` is injected.
 */
function openDb(explicitPath) {
  const dbPath = explicitPath || process.env.ORION_DB_PATH;
  if (!dbPath) {
    throw new Error(
      "manifest-runtime-migration: no ORION_DB_PATH set — cannot open vault database",
    );
  }
  const { DatabaseSync } = _require("node:sqlite");
  return new DatabaseSync(dbPath);
}

function migrationStateDir(vaultRoot) {
  return join(vaultRoot, ".orion", "para-manifest-migration");
}

function writeMarker(markerPath, payload) {
  mkdirSync(dirname(markerPath), { recursive: true });
  atomicWrite(
    markerPath,
    JSON.stringify({ migratedAt: new Date().toISOString(), ...payload }, null, 2) +
      "\n",
  );
}

/**
 * Enumerate entity rows from the three PARA tables, resolving each to its
 * on-disk manifest. Missing tables are skipped (defensive — live DBs have all
 * three). DB `path` rows are absolute (vault-rooted); a relative path is
 * resolved against `vaultRoot` as a fallback.
 *
 * @returns {Array<{table:string,id:string,entityDir:string,metaPath:string,indexPath:string}>}
 */
function enumerateEntities(db, vaultRoot, log) {
  const rows = [];
  for (const table of MIGRATED_TABLES) {
    let result;
    try {
      result = db.prepare(`SELECT id, path FROM ${table}`).all();
    } catch (err) {
      log(`[para-migrate] skip table ${table}: ${err?.message ?? err}`);
      continue;
    }
    for (const row of result) {
      if (!row || typeof row.path !== "string" || row.path.length === 0) continue;
      // Use the row path VERBATIM for case (never re-derive Projects/projects).
      const dirCandidate = stripManifestSuffix(row.path);
      const entityDir = isAbsolute(dirCandidate)
        ? dirCandidate
        : join(vaultRoot, dirCandidate);
      rows.push({
        table,
        id: String(row.id),
        entityDir,
        metaPath: join(entityDir, "_meta.yaml"),
        indexPath: join(entityDir, "index.md"),
      });
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Public entry
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} ManifestMigrationResult
 * @property {number} migrated   - entities converted to index.md
 * @property {number} skipped    - entities already on index.md (idempotent skip)
 * @property {Array<{table:string,id:string,entityDir:string}>} orphans - rows whose manifest is gone
 * @property {Array<{table:string,id:string,entityDir:string,error:string}>} failed - entities that did not pass the ★ verify (originals untouched)
 * @property {string|null} backupDir
 * @property {string|null} archiveDir
 * @property {string|null} markerPath
 * @property {string} reason - 'disabled'|'no_vault'|'marker_present'|'dry_run'|'migrated'|'partial'|'noop'|'error'
 * @property {Error=} error
 */

/**
 * Run the `_meta.yaml` -> `index.md` migration for one vault.
 *
 * @param {string|null|undefined} vaultRoot
 * @param {object} [options]
 * @param {*} [options.db] - injected DB handle (test / caller-owned); must expose `.prepare(sql).all()`
 * @param {string} [options.dbPath] - profile DB path (real run); falls back to ORION_DB_PATH
 * @param {boolean} [options.dryRun] - print plan, write nothing. Defaults to env ORION_PARA_MANIFEST_MIGRATION_DRY_RUN === '1'.
 * @param {(msg:string)=>void} [options.log]
 * @returns {Promise<ManifestMigrationResult>}
 */
export async function runManifestMigration(vaultRoot, options = {}) {
  const log = typeof options.log === "function" ? options.log : () => {};
  const dryRun =
    options.dryRun === true ||
    (options.dryRun === undefined &&
      process.env.ORION_PARA_MANIFEST_MIGRATION_DRY_RUN === "1");

  const base = {
    migrated: 0,
    skipped: 0,
    orphans: [],
    failed: [],
    backupDir: null,
    archiveDir: null,
    markerPath: null,
  };

  // Escape hatch — disable entirely.
  if (process.env.ORION_PARA_MANIFEST_MIGRATION_DISABLED === "1") {
    log("[para-migrate] disabled via ORION_PARA_MANIFEST_MIGRATION_DISABLED=1");
    return { ...base, reason: "disabled" };
  }

  // Guard 1: vaultRoot must exist.
  if (!vaultRoot || typeof vaultRoot !== "string" || !existsSync(vaultRoot)) {
    log(`[para-migrate] no vault root — skipping (got: ${String(vaultRoot)})`);
    return { ...base, reason: "no_vault" };
  }

  const stateDir = migrationStateDir(vaultRoot);
  const markerPath = join(stateDir, ".migrated");

  // Guard 2: marker present → already done.
  if (existsSync(markerPath)) {
    log(`[para-migrate] marker present at ${markerPath} — already migrated`);
    return { ...base, markerPath, reason: "marker_present" };
  }

  // Open DB (injected or via path). Done after the cheap guards so a disabled /
  // marked / vault-less call never touches the DB.
  let db;
  let ownsDb = false;
  try {
    if (options.db) {
      db = options.db;
    } else {
      db = openDb(options.dbPath);
      ownsDb = true;
    }
  } catch (err) {
    log(`[para-migrate] ERROR opening DB: ${err?.message ?? err}`);
    return {
      ...base,
      markerPath,
      reason: "error",
      error: err instanceof Error ? err : new Error(String(err)),
    };
  }

  try {
    const entities = enumerateEntities(db, vaultRoot, log);

    // Classify.
    const toMigrate = [];
    const orphans = [];
    let alreadyIndex = 0;
    for (const e of entities) {
      const hasIndex = existsSync(e.indexPath);
      const hasMeta = existsSync(e.metaPath);
      if (hasIndex) {
        // Already on index.md. If a straggler _meta.yaml also exists (partial
        // prior run), schedule it for cleanup so the dir ends single-manifest.
        alreadyIndex++;
        if (hasMeta) toMigrate.push({ ...e, cleanupOnly: true });
        continue;
      }
      if (!hasMeta) {
        orphans.push({ table: e.table, id: e.id, entityDir: e.entityDir });
        continue;
      }
      toMigrate.push({ ...e, cleanupOnly: false });
    }

    log(
      `[para-migrate] vault=${vaultRoot} entities=${entities.length} toMigrate=${toMigrate.length} alreadyIndex=${alreadyIndex} orphans=${orphans.length}${dryRun ? " (dry-run)" : ""}`,
    );

    // Dry-run: enumerate planned ops, write nothing.
    if (dryRun) {
      for (const e of toMigrate) {
        log(
          e.cleanupOnly
            ? `[para-migrate] DRY cleanup: remove straggler ${e.metaPath} (index.md already present)`
            : `[para-migrate] DRY convert: ${e.metaPath} → ${e.indexPath}`,
        );
      }
      for (const o of orphans) {
        log(`[para-migrate] DRY orphan: ${o.table}/${o.id} has no manifest at ${o.entityDir}`);
      }
      return {
        ...base,
        orphans,
        skipped: alreadyIndex,
        markerPath,
        reason: "dry_run",
      };
    }

    // Nothing to do — record a marker so future runs short-circuit.
    if (toMigrate.length === 0) {
      writeMarker(markerPath, {
        reason: "noop",
        entities: entities.length,
        migrated: 0,
        skipped: alreadyIndex,
        orphans: orphans.length,
      });
      log(`[para-migrate] nothing to migrate — marker written`);
      return { ...base, orphans, skipped: alreadyIndex, markerPath, reason: "noop" };
    }

    const stamp = isoStamp();
    const backupDir = join(stateDir, `.backup-${stamp}`);
    const archiveDir = join(stateDir, `.archived-${stamp}`);
    mkdirSync(backupDir, { recursive: true });
    mkdirSync(archiveDir, { recursive: true });

    // Step A: backup every original _meta.yaml we are about to touch (namespaced
    // by table/id to avoid cross-category slug collisions).
    for (const e of toMigrate) {
      if (!existsSync(e.metaPath)) continue;
      const dest = join(backupDir, e.table, e.id, "_meta.yaml");
      mkdirSync(join(backupDir, e.table, e.id), { recursive: true });
      copyFileSync(e.metaPath, dest);
    }
    log(`[para-migrate] backup created at ${backupDir}`);

    // Step B: per-entity convert + ★ verify + archive-not-delete.
    const failed = [];
    let migrated = 0;
    for (const e of toMigrate) {
      try {
        if (e.cleanupOnly) {
          // index.md already correct — just archive the straggler _meta.yaml.
          archiveOriginal(e, archiveDir);
          continue;
        }

        const rawMeta = readFileSync(e.metaPath, "utf8");

        // Guard: an already-malformed _meta.yaml (cannot parse) is reported, not
        // silently wrapped — leave it for human inspection.
        let parsedOriginal;
        try {
          parsedOriginal = parseYaml(rawMeta);
        } catch (parseErr) {
          failed.push({
            table: e.table,
            id: e.id,
            entityDir: e.entityDir,
            error: `original _meta.yaml is not valid YAML: ${parseErr?.message ?? parseErr}`,
          });
          continue;
        }

        // Verbatim fence wrap (empty body — _meta.yaml carries no body).
        const indexContent = `---\n${rawMeta.replace(/\s+$/, "")}\n---\n`;
        atomicWrite(e.indexPath, indexContent);

        // ★ MANDATORY round-trip verify.
        const reparsed = readManifest(readFileSync(e.indexPath, "utf8"));
        if (!deepEqual(reparsed.data, parsedOriginal)) {
          // Fence-ambiguous content (e.g. a bare `---` line) — abort this entity.
          rmSync(e.indexPath, { force: true });
          failed.push({
            table: e.table,
            id: e.id,
            entityDir: e.entityDir,
            error:
              "round-trip verify failed: wrapped index.md did not re-parse to the original manifest (fence-ambiguous content) — original left untouched",
          });
          continue;
        }

        // Verify passed — now (and only now) archive the original.
        archiveOriginal(e, archiveDir);
        migrated++;
        log(`[para-migrate] ok ${e.table}/${e.id}`);
      } catch (err) {
        failed.push({
          table: e.table,
          id: e.id,
          entityDir: e.entityDir,
          error: `unexpected error: ${err?.message ?? err}`,
        });
      }
    }

    // Step C: marker ONLY when every entity converted cleanly. A non-empty
    // failed[] leaves the marker absent so a corrected re-run retries them.
    if (failed.length === 0) {
      writeMarker(markerPath, {
        reason: "migrated",
        entities: entities.length,
        migrated,
        skipped: alreadyIndex,
        orphans: orphans.length,
        backupDir,
        archiveDir,
      });
      log(`[para-migrate] complete migrated=${migrated} backup=${backupDir} archive=${archiveDir}`);
      return {
        ...base,
        migrated,
        skipped: alreadyIndex,
        orphans,
        backupDir,
        archiveDir,
        markerPath,
        reason: "migrated",
      };
    }

    log(
      `[para-migrate] PARTIAL migrated=${migrated} failed=${failed.length} — marker NOT written (re-run after inspecting failures)`,
    );
    return {
      ...base,
      migrated,
      skipped: alreadyIndex,
      orphans,
      failed,
      backupDir,
      archiveDir,
      markerPath,
      reason: "partial",
    };
  } finally {
    if (ownsDb && db && typeof db.close === "function") {
      try {
        db.close();
      } catch {
        /* non-fatal */
      }
    }
  }
}

/**
 * Move an entity's `_meta.yaml` into the archive dir (namespaced by table/id),
 * removing it from the bundle so `index.md` is the sole manifest. Move, not
 * delete — the rename is reversible.
 */
function archiveOriginal(e, archiveDir) {
  if (!existsSync(e.metaPath)) return;
  const destDir = join(archiveDir, e.table, e.id);
  mkdirSync(destDir, { recursive: true });
  renameSync(e.metaPath, join(destDir, "_meta.yaml"));
}
