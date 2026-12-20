/**
 * Nightly Stale-Detection Sweep — F-005 Archive (IMPL-015, C2 routing).
 *
 * Runs once per night (registered as a built-in cron_jobs row scheduled
 * '0 3 * * *' — see cron-service.mjs::_seedStaleDetectionJob). Scans every
 * active PARA item against enabled auto-archive rules and writes stale
 * candidates so the user can review + accept them on their own schedule.
 *
 * ── C2 routing (Consolidated Constraint #8) ─────────────────────────────────
 *   An auto-archive "rule" is an `autopilots` row with kind='archive'
 *   (see migration 0051). A "stale candidate" is an `autopilot_runs` row with
 *   status='proposed' and the archive_entity_* columns populated. There is NO
 *   standalone rule/candidate table — the canonical autopilot pipeline IS the
 *   storage. Candidates always land as `autopilot_runs` proposed rows.
 *
 * ── AI-WITH-YOU invariant (HARD regression gate — IMPL-016) ─────────────────
 *   A rule in 'suggest' mode (acceptance_mode='suggest', the DEFAULT) writes
 *   ONLY proposed `autopilot_runs` rows. It MUST NEVER move a file. The cron
 *   never archives directly on the suggest path — the user accepts in Settings
 *   / the Archive hub. This satisfies `classify-without-accept` +
 *   `app-initiated-push` (no notification — DB rows the user reviews when they
 *   choose).
 *
 *   A rule in 'auto' mode (acceptance_mode='auto') is a per-rule user opt-in
 *   gated by `assert_auto_opt_in` at rule-creation time. The ONE built-in auto
 *   exception is sessions-from-archived-parent-projects: a session is recorded
 *   as a candidate when its parent project DIRECTORY already sits under
 *   <vault>/Archive/Projects/ — detected by a filesystem scan, since archiving
 *   a PARA project directory is a pure filesystem move and never sets
 *   conversations.is_archived. Even the auto path goes through the proposed-row
 *   pipeline first for auditability (this module never calls a filesystem move).
 *
 * Dispatched in-process by cron/executor.mjs::executeIsolated when
 * payload.type === 'stale-detection' — mirrors the payload.type === 'autopilot'
 * branch. No child sidecar is spawned; this is internal bookkeeping, not LLM
 * work.
 */

import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import {
  existsSync as fsExistsSync,
  readdirSync as fsReaddirSync,
  readFileSync as fsReadFileSync,
  statSync as fsStatSync,
} from "node:fs";
import { join } from "node:path";
// VAL-1B-CLICRON: read the entity manifest through the both-format reader so an
// `index.md` (frontmatter + markdown body) yields the same fields as a legacy
// `_meta.yaml`, and a body line never contaminates a field read.
import { readManifest } from "../para/manifest-frontmatter.mjs";
import { getOrionHome, requireVaultRoot } from "../lib/paths.mjs";

const _require = createRequire(import.meta.url);

const MS_PER_DAY = 86_400_000;

/**
 * Map an `autopilots.archive_category` value to its PARA category directory.
 * Mirrors `category_dir()` in `src-tauri/src/commands/archive.rs`. Sessions
 * are intentionally absent — a session is not a filesystem PARA directory;
 * the sessions-from-archived-parent-projects rule is handled separately.
 *
 * @param {string} category - 'project' | 'area' | 'resource'
 * @returns {string|null} 'Projects' | 'Areas' | 'Resources', or null when unknown
 */
function categoryDir(category) {
  switch (category) {
    case "project":
      return "Projects";
    case "area":
      return "Areas";
    case "resource":
      return "Resources";
    default:
      return null;
  }
}

/**
 * Structural subdirectories inside Resources/ that are NOT user entities.
 * The first four are scaffolded by `ensure_vault_dirs`
 * (src-tauri/src/commands/vault.rs); see
 * docs/architecture/vault-directory-conventions.md. They are not PARA
 * entities, so they must never become archive candidates.
 */
const RESOURCES_STRUCTURAL_DIRS = new Set([
  "contacts",
  "decisions",
  "media",
  "notes",
  "templates",
  "session-logs",
]);

/** ULID-ish autopilot_runs id — matches autopilot/runner.mjs::newAutopilotRunId. */
function newAutopilotRunId() {
  return `arun_${Date.now()}_${randomBytes(6).toString("hex")}`;
}

/**
 * Read one PARA field out of an entity manifest file (`index.md` or legacy
 * `_meta.yaml`). Returns null on any failure (missing file, malformed YAML,
 * missing key). Routed through the both-format reader so an `index.md`
 * frontmatter fence is parsed (and only the fence — never a body line).
 *
 * @param {string} metaPath - absolute path to the entity's manifest
 * @param {string} field
 * @returns {string|null}
 */
export function readMetaField(metaPath, field) {
  try {
    const raw = fsReadFileSync(metaPath, "utf-8");
    const value = readManifest(raw).data?.[field];
    return value != null ? String(value) : null;
  } catch {
    return null;
  }
}

/**
 * Resolve the idle age (milliseconds since last activity) for a PARA entity
 * directory. Prefers the `_meta.yaml` `updated_at` field (set by the PARA
 * reconciler from directory mtime), falling back to the directory's own mtime
 * when `_meta.yaml` is absent or the field is unparseable.
 *
 * @param {string} entityDir - absolute path to the entity directory
 * @param {number} nowMs
 * @returns {number|null} idle age in ms, or null when the directory is gone
 */
export function resolveIdleMs(entityDir, nowMs) {
  let lastActivityMs = null;

  // Prefer the new index.md manifest; fall back to legacy _meta.yaml.
  const indexPath = join(entityDir, "index.md");
  const metaPath = fsExistsSync(indexPath)
    ? indexPath
    : join(entityDir, "_meta.yaml");
  if (fsExistsSync(metaPath)) {
    const updatedAt = readMetaField(metaPath, "updated_at");
    if (updatedAt) {
      const parsed = Date.parse(updatedAt);
      if (Number.isFinite(parsed)) lastActivityMs = parsed;
    }
  }

  if (lastActivityMs == null) {
    // Fall back to directory mtime — covers entities with no _meta.yaml yet.
    try {
      lastActivityMs = fsStatSync(entityDir).mtimeMs;
    } catch {
      return null; // directory removed mid-scan
    }
  }

  return Math.max(0, nowMs - lastActivityMs);
}

/**
 * Whether a stale candidate already exists for this entity. Prevents
 * re-suggesting an item the user has already seen — a dismissed candidate is
 * NOT re-proposed until the entity changes (a fresh `updated_at` makes it no
 * longer idle, so it drops out of the scan; if it goes idle again a new
 * candidate is created).
 *
 * "Live or terminal-by-decision" = any non-skipped status. We exclude
 * 'skipped' because a skipped run was never shown to the user, so re-proposing
 * is correct. proposed / accepted / dismissed / running / completed / failed
 * all mean "the user has (or will have) seen this candidate".
 *
 * @param {object} db - node:sqlite DatabaseSync handle
 * @param {string} autopilotId
 * @param {string} entityId
 * @returns {boolean}
 */
function hasExistingCandidate(db, autopilotId, entityId) {
  const row = db
    .prepare(
      `SELECT 1 FROM autopilot_runs
        WHERE autopilot_id = ?
          AND archive_entity_id = ?
          AND status != 'skipped'
        LIMIT 1`,
    )
    .get(autopilotId, entityId);
  return row != null;
}

/**
 * Insert a 'proposed' autopilot_runs row for one stale entity. Writes ONLY the
 * candidate row — zero filesystem side-effects. Mirrors
 * autopilot/runner.mjs::_fireSuggestPath, extended with the archive_entity_*
 * columns added by migration 0051.
 *
 * autopilot_runs.source CHECK is ('schedule','manual','webhook','api','mention')
 * — a nightly cron sweep is 'schedule'.
 *
 * @param {object} db
 * @param {object} params
 * @param {string} params.autopilotId
 * @param {string} params.entityId       - PARA entity identifier (directory name)
 * @param {string} params.entityType     - 'project' | 'area' | 'resource' | 'session'
 * @param {string} params.title          - human-readable proposed title
 * @param {string} params.reason         - why the item is a candidate
 * @returns {string} the new autopilot_runs id
 */
function insertProposedCandidate(
  db,
  { autopilotId, entityId, entityType, title, reason },
) {
  const id = newAutopilotRunId();
  db.prepare(
    `INSERT INTO autopilot_runs (
        id, autopilot_id, trigger_id, source, status, proposed_title,
        archive_entity_id, archive_entity_type, archive_reason
      ) VALUES (?, ?, NULL, 'schedule', 'proposed', ?, ?, ?, ?)`,
  ).run(id, autopilotId, title, entityId, entityType, reason);
  return id;
}

/**
 * Scan one filesystem PARA category for entities idle beyond the rule's
 * threshold and write a proposed candidate for each new one.
 *
 * SUGGEST-PATH GUARANTEE: this function only ever calls
 * `insertProposedCandidate` — it performs NO filesystem moves. The same is
 * true for the 'auto' path: auto-mode archive rules also land candidates as
 * proposed rows here (the actual move, if ever wired, belongs to an explicit
 * accept flow — never this nightly sweep).
 *
 * @param {object} db
 * @param {object} rule       - { id, archive_category, archive_days_idle, ... }
 * @param {string} vaultRoot
 * @param {number} nowMs
 * @param {function} log
 * @returns {{ scanned: number, candidatesWritten: number }}
 */
function scanFsCategory(db, rule, vaultRoot, nowMs, log) {
  const dirName = categoryDir(rule.archive_category);
  if (!dirName) {
    log(
      `[stale-detection] rule ${rule.id}: unknown archive_category ` +
        `"${rule.archive_category}" — skipping`,
    );
    return { scanned: 0, candidatesWritten: 0 };
  }

  const daysIdle = Number(rule.archive_days_idle);
  if (!Number.isFinite(daysIdle) || daysIdle <= 0) {
    log(
      `[stale-detection] rule ${rule.id}: invalid archive_days_idle ` +
        `"${rule.archive_days_idle}" — skipping`,
    );
    return { scanned: 0, candidatesWritten: 0 };
  }
  const thresholdMs = daysIdle * MS_PER_DAY;

  const categoryPath = join(vaultRoot, dirName);
  if (!fsExistsSync(categoryPath)) {
    return { scanned: 0, candidatesWritten: 0 };
  }

  let entries;
  try {
    entries = fsReaddirSync(categoryPath, { withFileTypes: true });
  } catch (err) {
    log(
      `[stale-detection] rule ${rule.id}: cannot read ${categoryPath} — ` +
        `${err?.message || err}`,
    );
    return { scanned: 0, candidatesWritten: 0 };
  }

  let scanned = 0;
  let candidatesWritten = 0;

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    // Skip hidden + structural dirs — never archive-able entities.
    if (name.startsWith(".")) continue;
    if (
      rule.archive_category === "resource" &&
      RESOURCES_STRUCTURAL_DIRS.has(name)
    ) {
      continue;
    }

    scanned++;

    const entityDir = join(categoryPath, name);
    const idleMs = resolveIdleMs(entityDir, nowMs);
    if (idleMs == null) continue; // directory vanished mid-scan
    if (idleMs < thresholdMs) continue; // still active

    // Dedup: do not re-suggest an item the user has already seen.
    if (hasExistingCandidate(db, rule.id, name)) continue;

    const idleDays = Math.floor(idleMs / MS_PER_DAY);
    const reason = `Idle ${idleDays} day(s) — exceeds the ${daysIdle}-day auto-archive threshold`;
    insertProposedCandidate(db, {
      autopilotId: rule.id,
      entityId: name,
      entityType: rule.archive_category,
      title: `Archive ${name}`,
      reason,
    });
    candidatesWritten++;
  }

  return { scanned, candidatesWritten };
}

/**
 * Collect the basenames of every archived PROJECT directory that currently
 * sits under `<vault>/Archive/Projects/`.
 *
 * Archiving a PARA project is a pure FILESYSTEM move — `archive.rs`'s
 * `handle_fs_archive` delegates to `para_move_directory`, relocating the
 * project directory to `<vault>/Archive/Projects/<YYYY-MM>/<basename>`. It
 * does NOT set `conversations.is_archived` (that flag is session-only — see
 * `handle_session_archive`). The ONLY durable signal that a project is
 * archived is therefore the directory's presence under `Archive/Projects/`.
 *
 * This mirrors `scanFsCategory`'s scan + `archive.rs::list_archived_items`'s
 * `YYYY-MM` recursion: archived entities live one level deep inside `YYYY-MM`
 * buckets, but a directory placed directly under `Archive/Projects/` is also
 * tolerated. Hidden dirs are skipped.
 *
 * @param {string} vaultRoot
 * @param {function} log
 * @returns {Set<string>} archived project directory basenames
 */
function collectArchivedProjectBasenames(vaultRoot, log) {
  const archived = new Set();
  const archiveProjects = join(vaultRoot, "Archive", "Projects");
  if (!fsExistsSync(archiveProjects)) return archived;

  let topEntries;
  try {
    topEntries = fsReaddirSync(archiveProjects, { withFileTypes: true });
  } catch (err) {
    log(
      `[stale-detection] cannot read ${archiveProjects} — ${err?.message || err}`,
    );
    return archived;
  }

  for (const entry of topEntries) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    if (name.startsWith(".")) continue;

    // A YYYY-MM bucket holds the actual archived project directories.
    if (/^\d{4}-\d{2}$/.test(name)) {
      let bucketEntries;
      try {
        bucketEntries = fsReaddirSync(join(archiveProjects, name), {
          withFileTypes: true,
        });
      } catch {
        continue;
      }
      for (const inner of bucketEntries) {
        if (inner.isDirectory() && !inner.name.startsWith(".")) {
          archived.add(inner.name);
        }
      }
    } else {
      // Tolerate an archived project placed directly under Archive/Projects/.
      archived.add(name);
    }
  }
  return archived;
}

/**
 * Built-in auto exception — sessions whose parent PROJECT already sits in
 * `Archive/`. When a project directory is archived, the chat sessions linked
 * to it are no longer reachable from an active project, so they are surfaced
 * as archive candidates. This is still routed as a proposed `autopilot_runs`
 * row — the cron never flips `session_index.is_archived` itself.
 *
 * ── Why a filesystem scan, not a `conversations.is_archived` JOIN ───────────
 * Archiving a PARA project directory never sets `conversations.is_archived`
 * (that column is session-archive-only). The durable signal is the directory
 * sitting under `<vault>/Archive/Projects/`. We therefore: (1) filesystem-scan
 * `Archive/Projects/` for archived project basenames, then (2) find live
 * sessions whose `conversations.project_id` matches one of those basenames.
 * The archive subsystem identifies a PARA entity by its directory basename
 * throughout (`archive.rs::fs_archived_item` → `id: basename`;
 * `scanFsCategory` → `entityId: name`), so `conversations.project_id` is
 * matched against the archived directory basename.
 *
 * Only non-archived sessions are considered (an already-archived session
 * needs no candidate).
 *
 * @param {object} db
 * @param {object} rule      - the archive autopilot covering sessions
 * @param {string} vaultRoot
 * @param {function} log
 * @returns {{ scanned: number, candidatesWritten: number }}
 */
function scanSessionsFromArchivedParents(db, rule, vaultRoot, log) {
  // Step 1 — which project directories are currently in Archive/Projects/?
  const archivedProjects = collectArchivedProjectBasenames(vaultRoot, log);
  if (archivedProjects.size === 0) {
    return { scanned: 0, candidatesWritten: 0 };
  }

  // Step 2 — live sessions linked to a project, with their project_id.
  let rows;
  try {
    rows = db
      .prepare(
        `SELECT si.id           AS session_id,
                si.display_name AS display_name,
                c.project_id    AS project_id
           FROM session_index si
           JOIN conversations c ON c.id = si.conversation_id
          WHERE c.project_id IS NOT NULL
            AND c.project_id != ''
            AND si.is_archived = 0`,
      )
      .all();
  } catch (err) {
    log(
      `[stale-detection] sessions-from-archived-parents query failed — ` +
        `${err?.message || err}`,
    );
    return { scanned: 0, candidatesWritten: 0 };
  }

  let scanned = 0;
  let candidatesWritten = 0;
  for (const row of rows) {
    // Map the session's project to an archived directory by basename.
    if (!archivedProjects.has(row.project_id)) continue;
    scanned++;
    if (hasExistingCandidate(db, rule.id, row.session_id)) continue;
    insertProposedCandidate(db, {
      autopilotId: rule.id,
      entityId: row.session_id,
      entityType: "session",
      title: `Archive session ${row.display_name || row.session_id}`,
      reason: "Parent project is already in Archive/",
    });
    candidatesWritten++;
  }

  return { scanned, candidatesWritten };
}

/**
 * Run the nightly stale-detection sweep.
 *
 * @param {object} deps
 * @param {object} deps.db   - node:sqlite DatabaseSync handle (REQUIRED). The
 *                             cron-service passes its own _db; tests inject a
 *                             stub. Falls back to ORION_DB_PATH when omitted.
 * @param {function} [deps.log]
 * @param {number}   [deps.nowMs] - injectable clock for deterministic tests.
 * @returns {{
 *   rulesEvaluated: number,
 *   candidatesWritten: number,
 *   itemsAutoArchived: number,
 *   skipped?: string,
 *   summary: string,
 * }}
 */
export function runStaleDetection(deps = {}) {
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const nowMs = Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();

  // ── Vault guard (vault-directory-conventions) ─────────────────────────────
  // No vault root → nothing to scan. No-op with a warning rather than crash.
  if (!requireVaultRoot()) {
    log(
      "[stale-detection] ORION_VAULT_ROOT not set — no vault to scan; skipping nightly sweep",
    );
    return {
      rulesEvaluated: 0,
      candidatesWritten: 0,
      itemsAutoArchived: 0,
      skipped: "no-vault-root",
      summary: "Stale-detection skipped — no vault root configured.",
    };
  }
  const vaultRoot = getOrionHome();

  // ── DB handle ─────────────────────────────────────────────────────────────
  let db = deps.db || null;
  let ownsDb = false;
  if (!db) {
    const dbPath = process.env.ORION_DB_PATH;
    if (!dbPath) {
      log(
        "[stale-detection] no db handle and ORION_DB_PATH unset — cannot run sweep",
      );
      return {
        rulesEvaluated: 0,
        candidatesWritten: 0,
        itemsAutoArchived: 0,
        skipped: "no-db",
        summary: "Stale-detection skipped — no database available.",
      };
    }
    const { DatabaseSync } = _require("node:sqlite");
    db = new DatabaseSync(dbPath);
    ownsDb = true;
    try {
      db.exec("PRAGMA foreign_keys = ON");
    } catch {
      /* non-fatal */
    }
  }

  let rulesEvaluated = 0;
  let candidatesWritten = 0;
  // The nightly sweep NEVER moves files (AI-WITH-YOU invariant) — even
  // 'auto' rules only write proposed candidates here. itemsAutoArchived is
  // therefore always 0 for this code path; it is surfaced in the log/return
  // shape for forward compatibility + to make the invariant auditable.
  const itemsAutoArchived = 0;

  try {
    // ── 1. Read enabled archive autopilots ──────────────────────────────────
    // An auto-archive rule is an `autopilots` row with kind='archive' and
    // status='active' (migration 0051). status IN ('paused','archived') rules
    // are skipped.
    let rules;
    try {
      rules = db
        .prepare(
          `SELECT id, name, archive_category, archive_days_idle, acceptance_mode
             FROM autopilots
            WHERE kind = 'archive'
              AND status = 'active'`,
        )
        .all();
    } catch (err) {
      log(
        `[stale-detection] failed to read archive autopilots — ` +
          `${err?.message || err}`,
      );
      return {
        rulesEvaluated: 0,
        candidatesWritten: 0,
        itemsAutoArchived: 0,
        skipped: "rule-read-failed",
        summary: `Stale-detection failed to read rules: ${err?.message || err}`,
      };
    }

    rulesEvaluated = rules.length;
    if (rulesEvaluated === 0) {
      const summary =
        "Stale-detection: 0 archive rules enabled — nothing to scan.";
      log(`[stale-detection] ${summary}`);
      return {
        rulesEvaluated: 0,
        candidatesWritten: 0,
        itemsAutoArchived: 0,
        summary,
      };
    }

    // ── 2. Evaluate each rule ───────────────────────────────────────────────
    for (const rule of rules) {
      let result;
      if (rule.archive_category === "session") {
        // Sessions are not a filesystem category — the built-in
        // sessions-from-archived-parent-projects exception. It filesystem-scans
        // Archive/Projects/ to find archived project directories.
        result = scanSessionsFromArchivedParents(db, rule, vaultRoot, log);
      } else {
        result = scanFsCategory(db, rule, vaultRoot, nowMs, log);
      }
      candidatesWritten += result.candidatesWritten;
      log(
        `[stale-detection] rule "${rule.name}" (${rule.archive_category}, ` +
          `mode=${rule.acceptance_mode}): scanned ${result.scanned}, ` +
          `wrote ${result.candidatesWritten} candidate(s)`,
      );
    }

    const summary =
      `Stale-detection complete — rules evaluated: ${rulesEvaluated}, ` +
      `candidates written: ${candidatesWritten}, items auto-archived: ${itemsAutoArchived}.`;
    log(`[stale-detection] ${summary}`);

    return { rulesEvaluated, candidatesWritten, itemsAutoArchived, summary };
  } finally {
    if (ownsDb) {
      try {
        db.close();
      } catch {
        /* non-fatal */
      }
    }
  }
}

/**
 * Cron-executor entry point. Dispatched by cron/executor.mjs::executeIsolated
 * when payload.type === 'stale-detection'. Returns the cron `ExecutionResult`
 * contract — `responseText` carries the summary so cron-service writes it into
 * `cron_runs.summary`; no LLM tokens / cost are involved.
 *
 * @param {object} job   - cron_jobs row
 * @param {object} payload - parsed payload with type='stale-detection'
 * @param {object} deps  - cron deps; deps.db is the live vault DB handle
 * @returns {Promise<import('./executor.d.mts').ExecutionResult>}
 */
export async function executeStaleDetection(job, payload, deps = {}) {
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const result = runStaleDetection({ db: deps.db, log });

  log(
    `[cron:${job?.id || "stale-detection"}] stale-detection → ` +
      `rules=${result.rulesEvaluated} candidates=${result.candidatesWritten} ` +
      `autoArchived=${result.itemsAutoArchived}` +
      (result.skipped ? ` skipped=${result.skipped}` : ""),
  );

  return {
    sessionId: null,
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    // responseText → cron_runs.summary (cron-service.executeJob reads this).
    responseText: result.summary,
  };
}
