/**
 * READ-ONLY boot-time PARA status-drift detector.
 *
 * The "surface, don't auto-fix" half of the status-drift guard. A regression
 * once mass-archived projects/areas in the DB while their folders stayed in the
 * active location and manifests still said active. The sibling migration 0055
 * + CLI audit catch FUTURE write-time drift; this detector catches drift that
 * arrived via ANY mechanism (a raw `sqlite3` UPDATE, an external tool, a past
 * regression) by comparing each PARA entity's DB `status` against filesystem
 * truth and SURFACING the mismatch.
 *
 * AI-WITH-YOU GATE — this module is strictly READ-ONLY. It performs ZERO
 * writes: no UPDATE / INSERT / DELETE, ever. Whether an entity is archived or
 * active is a user-meaning decision; auto-flipping it would violate the gate.
 * v1 LOGS / RETURNS the drift; a user-facing accept-UI is an explicit
 * FOLLOW-UP, out of scope here.
 *
 * SAFETY POSTURE (mirrors manifest-runtime-migration.mjs):
 *  - NO top-level side effects: importing the module opens no DB, reads no
 *    vault. All work happens inside `detectStatusDrift()`, and both the vault
 *    root and the DB handle are explicit arguments.
 *  - Reuses `stripManifestSuffix` (DB `path` -> bundle DIR) and the both-format
 *    `readManifest` so an `index.md` (frontmatter fence) or a legacy
 *    `_meta.yaml` resolves identically.
 *  - Escape hatch: `ORION_PARA_DRIFT_DETECT_DISABLED=1` short-circuits.
 *
 * SOURCE-OF-TRUTH RULE (filesystem-derived status):
 *  - entity dir is under `/Archive/` (case-insensitive) AND exists -> 'archived'
 *  - entity dir is under the active category (Projects/Areas/Resources) AND
 *    exists -> manifest frontmatter `status: paused` => 'paused', else 'active'
 *    (an entity in the active location is NEVER 'archived')
 *  - dir does not exist (stale path / orphan) -> SKIP: reported as an orphan,
 *    never guessed, never counted as drift.
 *
 * DRIFT DECISION (archived-ness XOR — the ONLY FS-derivable drift):
 *  The per-table DB status enums carry many legitimate ACTIVE-LOCATION values
 *  beyond 'active'/'paused' — e.g. 'completed'/'cancelled' (projects),
 *  'dormant' (areas). A naive `dbStatus != fsStatus` comparison would
 *  false-flag every completed/cancelled/dormant entity as drift (its dir is in
 *  the active location, so fsStatus resolves to 'active'/'paused'). That is a
 *  false positive: those statuses coexist perfectly with a non-Archive folder.
 *  So drift is reduced to the archived-ness mismatch only:
 *    dbArchived = (DB status === 'archived')
 *    fsArchived = (resolved existing dir is under /Archive/)
 *    DRIFT  <=>  dbArchived !== fsArchived
 *  When archived-ness agrees, the entity is NOT drift regardless of the exact
 *  active-location status. The headline bug case still fires: DB 'archived' but
 *  dir in `Projects/` -> dbArchived=true, fsArchived=false -> drift
 *  ({ dbStatus: 'archived', fsStatus: 'active' }). The inverse (DB 'active' but
 *  dir under Archive/) is drift too. The informative fsStatus string
 *  (archived vs active/paused) is still recorded for the log message.
 *
 * @module para/status-drift-detector
 */

import { existsSync, readFileSync } from "fs";
import { join, isAbsolute, sep } from "path";
import { createRequire } from "module";

import { stripManifestSuffix } from "./manifest-runtime-migration.mjs";
import { readManifest } from "./manifest-frontmatter.mjs";

const _require = createRequire(import.meta.url);

// The three PARA entity tables that carry a filesystem-backed status.
// Mirrors MIGRATED_TABLES in manifest-runtime-migration.mjs.
const DRIFT_TABLES = ["para_projects", "para_areas", "para_resources"];

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * Lazily open the profile DB **read-only** via node:sqlite. Only reached on the
 * real run when no `db` is injected. The `readOnly: true` flag is a hard guard:
 * even a buggy SQL statement could not write. Mirrors the openDb shape in
 * manifest-runtime-migration.mjs / tasks/runs.mjs but pins read-only.
 */
function openDbReadOnly(explicitPath) {
  const dbPath = explicitPath || process.env.ORION_DB_PATH;
  if (!dbPath) {
    throw new Error(
      "status-drift-detector: no ORION_DB_PATH set — cannot open vault database",
    );
  }
  const { DatabaseSync } = _require("node:sqlite");
  return new DatabaseSync(dbPath, { readOnly: true });
}

/**
 * True when `entityDir` lives under an `Archive` path segment (case-insensitive).
 * Split on the OS separator so `Projects/Archive-of-things` does NOT match — only
 * a whole path segment named "archive" counts.
 *
 * @param {string} entityDir
 * @returns {boolean}
 */
export function isUnderArchive(entityDir) {
  if (typeof entityDir !== "string" || entityDir.length === 0) return false;
  // Normalize both POSIX and Windows separators before segmenting.
  const segments = entityDir.split(/[\\/]/);
  return segments.some((s) => s.toLowerCase() === "archive");
}

/**
 * Derive the TRUE status of a PARA entity from the filesystem.
 *
 * @param {string} entityDir absolute bundle directory
 * @returns {{ fsStatus: 'archived'|'paused'|'active'|null, orphan: boolean }}
 *   `orphan: true` (fsStatus null) when the dir does not exist — caller SKIPS it.
 */
export function deriveFsStatus(entityDir) {
  // Orphan: dir gone (stale path). Never guess.
  if (!existsSync(entityDir)) {
    return { fsStatus: null, orphan: true };
  }

  // Archive location wins: an existing dir under /Archive/ is 'archived'.
  if (isUnderArchive(entityDir)) {
    return { fsStatus: "archived", orphan: false };
  }

  // Active location: an entity here is NEVER 'archived'. Read the manifest to
  // distinguish 'paused' from 'active'; default to 'active' on any read miss.
  let manifestStatus = null;
  try {
    const indexPath = join(entityDir, "index.md");
    const metaPath = join(entityDir, "_meta.yaml");
    const manifestPath = existsSync(indexPath)
      ? indexPath
      : existsSync(metaPath)
        ? metaPath
        : null;
    if (manifestPath) {
      const { data } = readManifest(readFileSync(manifestPath, "utf8"));
      if (data && typeof data.status === "string") {
        manifestStatus = data.status.toLowerCase();
      }
    }
  } catch {
    /* unreadable manifest — fall through to 'active' (location is active) */
  }

  return {
    fsStatus: manifestStatus === "paused" ? "paused" : "active",
    orphan: false,
  };
}

/**
 * Enumerate entity rows from the three PARA tables, resolving each to its
 * on-disk bundle dir. Missing tables/columns are skipped defensively. DB `path`
 * rows are absolute (vault-rooted); a relative path resolves against `vaultRoot`.
 * Uses the row path VERBATIM for case (never re-derive Projects/projects).
 *
 * @returns {Array<{table:string,id:string,name:string|null,dbStatus:string|null,entityDir:string}>}
 */
function enumerateEntities(db, vaultRoot, log) {
  const rows = [];
  for (const table of DRIFT_TABLES) {
    let result;
    try {
      result = db.prepare(`SELECT id, name, status, path FROM ${table}`).all();
    } catch (err) {
      log(`[para-drift] skip table ${table}: ${err?.message ?? err}`);
      continue;
    }
    for (const row of result) {
      if (!row || typeof row.path !== "string" || row.path.length === 0) {
        continue;
      }
      const dirCandidate = stripManifestSuffix(row.path);
      const entityDir = isAbsolute(dirCandidate)
        ? dirCandidate
        : join(vaultRoot, dirCandidate);
      rows.push({
        table,
        id: String(row.id),
        name: typeof row.name === "string" ? row.name : null,
        dbStatus: typeof row.status === "string" ? row.status : null,
        entityDir,
      });
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Public entry
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} StatusDrift
 * @property {string} table   - source PARA table
 * @property {string} id      - entity id
 * @property {string|null} name
 * @property {string|null} dbStatus - status as stored in the DB
 * @property {string} fsStatus       - status derived from the filesystem
 * @property {string} reason         - short human cause string
 */

/**
 * @typedef {Object} StatusOrphan
 * @property {string} table
 * @property {string} id
 * @property {string} path - the resolved (missing) entity dir
 */

/**
 * @typedef {Object} StatusDriftResult
 * @property {number} checked            - entities examined (dir existed)
 * @property {StatusDrift[]} drifts      - DB status != derived FS status
 * @property {StatusOrphan[]} orphans    - rows whose dir is gone (skipped, not drift)
 * @property {string} reason - 'disabled'|'no_vault'|'error'|'clean'|'drift'
 * @property {Error=} error
 */

/**
 * Detect DB-vs-filesystem status drift for one vault. READ-ONLY: examines rows
 * and the filesystem, writes nothing.
 *
 * @param {string|null|undefined} vaultRoot
 * @param {object} [options]
 * @param {*} [options.db] - injected DB handle (test / caller-owned); must expose `.prepare(sql).all()`
 * @param {string} [options.dbPath] - profile DB path (real run); falls back to ORION_DB_PATH
 * @param {(msg:string)=>void} [options.log]
 * @returns {Promise<StatusDriftResult>}
 */
export async function detectStatusDrift(vaultRoot, options = {}) {
  const log = typeof options.log === "function" ? options.log : () => {};

  const base = { checked: 0, drifts: [], orphans: [] };

  // Escape hatch — disable entirely.
  if (process.env.ORION_PARA_DRIFT_DETECT_DISABLED === "1") {
    log("[para-drift] disabled via ORION_PARA_DRIFT_DETECT_DISABLED=1");
    return { ...base, reason: "disabled" };
  }

  // Guard: vaultRoot must exist.
  if (!vaultRoot || typeof vaultRoot !== "string" || !existsSync(vaultRoot)) {
    log(`[para-drift] no vault root — skipping (got: ${String(vaultRoot)})`);
    return { ...base, reason: "no_vault" };
  }

  // Open DB read-only (injected or via path). Done after the cheap guards so a
  // disabled / vault-less call never touches the DB.
  let db;
  let ownsDb = false;
  try {
    if (options.db) {
      db = options.db;
    } else {
      db = openDbReadOnly(options.dbPath);
      ownsDb = true;
    }
  } catch (err) {
    log(`[para-drift] ERROR opening DB: ${err?.message ?? err}`);
    return {
      ...base,
      reason: "error",
      error: err instanceof Error ? err : new Error(String(err)),
    };
  }

  try {
    const entities = enumerateEntities(db, vaultRoot, log);

    const drifts = [];
    const orphans = [];
    let checked = 0;

    for (const e of entities) {
      const { fsStatus, orphan } = deriveFsStatus(e.entityDir);

      if (orphan) {
        // Stale path — never guess, never count as drift.
        orphans.push({ table: e.table, id: e.id, path: e.entityDir });
        continue;
      }

      checked++;

      // DRIFT = archived-ness mismatch ONLY. Comparing the exact status strings
      // would false-flag legitimate active-location statuses (completed,
      // cancelled, dormant, paused) — those all coexist with a non-Archive
      // folder. Reduce to the one meaningful, FS-derivable signal: is the DB
      // row archived vs is the dir actually under /Archive/.
      const dbNorm =
        typeof e.dbStatus === "string" ? e.dbStatus.toLowerCase() : null;
      const dbArchived = dbNorm === "archived";
      const fsArchived = fsStatus === "archived";

      if (dbArchived !== fsArchived) {
        drifts.push({
          table: e.table,
          id: e.id,
          name: e.name,
          dbStatus: e.dbStatus,
          fsStatus,
          reason: `DB status '${e.dbStatus ?? "null"}' (${dbArchived ? "archived" : "active"}) != filesystem location '${fsStatus}' (${fsArchived ? "archived" : "active"})`,
        });
      }
    }

    return {
      checked,
      drifts,
      orphans,
      reason: drifts.length > 0 ? "drift" : "clean",
    };
  } catch (err) {
    log(`[para-drift] ERROR during scan: ${err?.message ?? err}`);
    return {
      ...base,
      reason: "error",
      error: err instanceof Error ? err : new Error(String(err)),
    };
  } finally {
    // Only close a DB this module opened — never an injected, caller-owned one.
    if (ownsDb && db && typeof db.close === "function") {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }
}
