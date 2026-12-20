/**
 * PARA Archive Reconcile (CLI) — RC3 Step 4.
 *
 * One-shot repair for the historical archive-writer divergence (RC3): before
 * the Step-2 single-writer landing, three archive paths disagreed on the
 * destination + DB side-effects, leaving the vault with:
 *
 *   1. STALE DB ROWS — the old UI archive was move-only: it moved the entity dir
 *      into `Archive/` but never set `status='archived'` or repointed `path`, so
 *      the sidebar (DB-status-driven) still shows the project as active. This is
 *      Sid's live "archiving from the sidebar doesn't archive it" bug.
 *   2. NON-CANONICAL DIRS — the old agent/CLI archive used a FLAT `Archive/<slug>`
 *      (or lowercase `Archive/areas/...`) destination instead of the canonical
 *      nested `Archive/<Category>/<YYYY-MM>/<slug>`.
 *
 * This reconcile relocates non-canonical archived dirs to the canonical bucket,
 * repairs the manifest `archived_from`, and fixes the DB row (`status='archived'`
 * + `path`). It is DRY-RUN by default (prints a plan + writes a JSON report);
 * `--apply` executes with an abort-on-collision guard and per-action rollback.
 * Fail-closed without an active vault.
 *
 * Standalone CLI process — no IPC bridge to the Rust registry — so it honors the
 * SAME path contract as `para-entity.mjs::archiveEntity` /
 * `para_invoke::compute_archive_destination` directly.
 */

import { join, basename } from 'path';
import { randomUUID } from 'crypto';
import {
  existsSync,
  readFileSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
  renameSync,
} from 'fs';
import { stringify as stringifyYaml } from 'yaml';
import { readManifest } from '../../para/manifest-frontmatter.mjs';

/** type → canonical category directory (matches Rust `category_dir`). */
export const CATEGORY_DIRS = { project: 'Projects', area: 'Areas', resource: 'Resources' };
/** canonical category dir → entity type (the inverse). */
const DIR_TO_TYPE = { Projects: 'project', Areas: 'area', Resources: 'resource' };
/** canonical category dirs + their lowercase drift variants (skipped by the flat scan). */
const CATEGORY_DIR_NAMES = ['Projects', 'Areas', 'Resources', 'projects', 'areas', 'resources'];
const ENTITY_TABLES = { project: 'para_projects', area: 'para_areas', resource: 'para_resources' };

/** True when `name` looks like a `YYYY-MM` archive bucket (matches Rust). */
export function isYearMonthBucket(name) {
  return /^\d{4}-\d{2}$/.test(name);
}

/** Normalize a manifest `archived_from` value to a lowercase-singular category. */
export function normalizeCategory(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let s = raw.trim().toLowerCase();
  if (s.endsWith('s')) s = s.slice(0, -1);
  return s === 'project' || s === 'area' || s === 'resource' ? s : null;
}

/**
 * Read `archived_from` + `id` from a bundle's manifest (index.md, then legacy
 * _meta.yaml). Returns `{ archivedFrom, manifestId }` (either may be null).
 */
function readManifestMeta(dir) {
  for (const name of ['index.md', '_meta.yaml']) {
    const p = join(dir, name);
    if (existsSync(p)) {
      try {
        const { data } = readManifest(readFileSync(p, 'utf-8'));
        const meta = data || {};
        return {
          archivedFrom: normalizeCategory(meta.archived_from),
          manifestId: typeof meta.id === 'string' ? meta.id : null,
        };
      } catch {
        /* unreadable manifest → treat as absent */
      }
    }
  }
  return { archivedFrom: null, manifestId: null };
}

function capitalize(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function describeDir(path, slug, layout, categoryFromPath) {
  const { archivedFrom, manifestId } = readManifestMeta(path);
  return { path, slug, layout, categoryFromPath, archivedFrom, manifestId };
}

/**
 * Scan `<vault>/Archive/` for archived entity directories across all three
 * historical layouts:
 *   - canonical nested `Archive/<Category>/<YYYY-MM>/<slug>`
 *   - lowercase-category `Archive/<category>/<slug>` (convention drift)
 *   - flat orphan `Archive/<slug>` (no category bucket)
 *
 * Returns raw dir descriptors `{ path, slug, layout, categoryFromPath,
 * archivedFrom, manifestId }`. Impure: only reads the filesystem.
 */
export function scanArchiveDirs(vaultRoot) {
  const archiveBase = join(vaultRoot, 'Archive');
  if (!existsSync(archiveBase)) return [];
  const out = [];

  const dirEntries = (p) => {
    try {
      return readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {
      return [];
    }
  };

  for (const top of dirEntries(archiveBase)) {
    const topName = top.name;
    if (topName.startsWith('.') || topName.startsWith('_')) continue; // skip .pending / reports
    const topPath = join(archiveBase, topName);

    const categoryFromPath = DIR_TO_TYPE[topName] || DIR_TO_TYPE[capitalize(topName)] || null;
    const isCategoryDir = CATEGORY_DIR_NAMES.includes(topName);

    if (isCategoryDir) {
      // Recurse: either YYYY-MM buckets (canonical) or slug dirs directly (lowercase drift).
      for (const mid of dirEntries(topPath)) {
        const midPath = join(topPath, mid.name);
        if (isYearMonthBucket(mid.name)) {
          for (const leaf of dirEntries(midPath)) {
            out.push(describeDir(join(midPath, leaf.name), leaf.name, 'canonical', categoryFromPath));
          }
        } else {
          // Archive/<category>/<slug> with no YYYY-MM bucket.
          out.push(describeDir(midPath, mid.name, 'category-flat', categoryFromPath));
        }
      }
    } else if (!isYearMonthBucket(topName)) {
      // Flat orphan: Archive/<slug>.
      out.push(describeDir(topPath, topName, 'flat', null));
    }
  }
  return out;
}

/**
 * Join scanned archive dirs to DB rows + resolve each one's canonical category
 * and destination. PURE given its inputs (no fs/db) so it is unit-testable.
 *
 * @param {object} opts
 * @param {string} opts.vaultRoot
 * @param {Array} opts.archiveDirs  - from scanArchiveDirs()
 * @param {Array} opts.dbRows       - [{ id, type, status, path }] across all 3 tables
 * @param {string} opts.yearMonth   - 'YYYY-MM' bucket for relocations
 * @returns {Array} candidates — see planArchiveReconcile input shape
 */
export function buildCandidates({ vaultRoot, archiveDirs, dbRows, yearMonth }) {
  const byId = new Map();
  const bySlug = new Map(); // slug → array of rows (ambiguity-aware)
  for (const r of dbRows) {
    byId.set(r.id, r);
    const slug = basename(r.path || '');
    if (!bySlug.has(slug)) bySlug.set(slug, []);
    bySlug.get(slug).push(r);
  }

  return archiveDirs.map((d) => {
    // Join to a DB row: prefer an exact manifest-id match, else a unique slug match.
    let dbRow = null;
    let ambiguous = false;
    if (d.manifestId && byId.has(d.manifestId)) {
      dbRow = byId.get(d.manifestId);
    } else {
      const matches = bySlug.get(d.slug) || [];
      if (matches.length === 1) dbRow = matches[0];
      else if (matches.length > 1) ambiguous = true;
    }

    // Category: manifest archived_from → path-derived → DB row type.
    const category = d.archivedFrom || d.categoryFromPath || (dbRow ? dbRow.type : null);

    let canonicalPath = null;
    let isCanonical = false;
    if (category) {
      const categoryDir = CATEGORY_DIRS[category];
      canonicalPath = join(vaultRoot, 'Archive', categoryDir, yearMonth, d.slug);
      // Already canonical only when the dir physically sits in a YYYY-MM bucket
      // under the category that matches the resolved category.
      isCanonical = d.layout === 'canonical' && category === (d.categoryFromPath || category);
    }

    return {
      slug: d.slug,
      currentPath: d.path,
      category,
      canonicalPath,
      isCanonical,
      archivedFrom: d.archivedFrom,
      dbRow: dbRow
        ? { id: dbRow.id, type: dbRow.type, table: ENTITY_TABLES[dbRow.type], status: dbRow.status, path: dbRow.path }
        : null,
      ambiguous,
    };
  });
}

/**
 * Pure planner: turn joined candidates into a deterministic action list.
 * No filesystem, no DB — fully unit-testable.
 *
 * @returns {{ actions: Array, warnings: string[], skipped: number }}
 */
export function planArchiveReconcile(candidates) {
  const actions = [];
  const warnings = [];
  let skipped = 0;

  for (const c of candidates) {
    if (c.ambiguous) {
      warnings.push(`ambiguous: '${c.slug}' matches multiple DB rows by slug; skipped (resolve manually)`);
      continue;
    }
    if (!c.category) {
      warnings.push(`undeterminable category for archived dir '${c.slug}' (${c.currentPath}); skipped`);
      continue;
    }

    const finalPath = c.isCanonical ? c.currentPath : c.canonicalPath;
    const move = c.isCanonical ? null : { from: c.currentPath, to: finalPath };

    let dbUpdate = null;
    if (c.dbRow && (c.dbRow.status !== 'archived' || c.dbRow.path !== finalPath)) {
      dbUpdate = {
        id: c.dbRow.id,
        type: c.dbRow.type,
        table: c.dbRow.table,
        fromStatus: c.dbRow.status,
        fromPath: c.dbRow.path,
        status: 'archived',
        path: finalPath,
      };
    }

    let manifestFix = null;
    if (c.archivedFrom !== c.category) {
      manifestFix = { path: finalPath, category: c.category };
    }

    if (!move && !dbUpdate && !manifestFix) {
      skipped += 1;
      continue;
    }
    actions.push({ slug: c.slug, category: c.category, move, dbUpdate, manifestFix });
  }

  return { actions, warnings, skipped };
}

// ---------------------------------------------------------------------------
// Apply (impure) — guarded, per-action, with rollback of the move on failure.
// ---------------------------------------------------------------------------

function applyManifestFix(dir, category) {
  for (const name of ['index.md', '_meta.yaml']) {
    const p = join(dir, name);
    if (!existsSync(p)) continue;
    const { data, body, format } = readManifest(readFileSync(p, 'utf-8'));
    const meta = data || {};
    if (meta.status !== 'archived') meta.status = 'archived';
    if (!meta.archived_at) meta.archived_at = new Date().toISOString();
    meta.archived_from = category;
    if (format === 'index.md') {
      writeFileSync(p, `---\n${stringifyYaml(meta)}---\n${body || ''}`, 'utf-8');
    } else {
      writeFileSync(p, stringifyYaml(meta), 'utf-8');
    }
    return true;
  }
  return false;
}

/**
 * Execute one planned action: move (collision-guarded) → manifest fix → DB
 * update + best-effort audit. Returns a result record. Throws only on a move
 * collision or a move/DB failure (after rolling the move back).
 */
function applyAction(db, action) {
  const result = {
    slug: action.slug,
    category: action.category,
    moved: false,
    dbUpdated: false,
    manifestFixed: false,
  };
  let movedTo = null;

  if (action.move) {
    const { from, to } = action.move;
    if (existsSync(to)) {
      throw new Error(
        `reconcile: collision — '${to}' already exists; aborted to avoid overwriting '${action.slug}'.`
      );
    }
    mkdirSync(join(to, '..'), { recursive: true });
    renameSync(from, to);
    movedTo = to;
    result.moved = true;
  }

  const dir = action.move ? action.move.to : action.manifestFix?.path || action.dbUpdate?.path;

  try {
    if (action.manifestFix && dir) {
      result.manifestFixed = applyManifestFix(dir, action.manifestFix.category);
    }
    if (action.dbUpdate) {
      const u = action.dbUpdate;
      const now = new Date().toISOString();
      db.prepare(`UPDATE ${u.table} SET status = ?, path = ?, updated_at = ? WHERE id = ?`).run(
        u.status,
        u.path,
        now,
        u.id
      );
      result.dbUpdated = true;
      // Best-effort audit (never fatal).
      if (u.fromStatus !== 'archived') {
        try {
          db.prepare(
            `INSERT INTO entity_changes (
               id, entity_id, entity_type, field_name, old_value, new_value,
               change_type, detected_at, source, conversation_id
             ) VALUES (?, ?, ?, 'status', ?, 'archived', 'status_change', ?, 'cli_reconcile', NULL)`
          ).run(randomUUID(), u.id, u.type, u.fromStatus, new Date().toISOString());
        } catch (auditErr) {
          console.error(
            `[para-reconcile] best-effort audit write failed for ${u.type} ${u.id}: ${auditErr?.message || auditErr}`
          );
        }
      }
    }
  } catch (err) {
    // Roll the move back so disk + DB never diverge.
    if (movedTo) {
      try {
        renameSync(movedTo, action.move.from);
      } catch {
        /* best-effort */
      }
    }
    throw err;
  }

  return result;
}

/**
 * Orchestrate the reconcile end-to-end.
 *
 * @param {object} opts
 * @param {import('node:sqlite').DatabaseSync} opts.db
 * @param {string} opts.vaultRoot   - REQUIRED (fail-closed without it)
 * @param {boolean} [opts.apply]    - false (default) = dry-run; true = execute
 * @param {string} [opts.yearMonth] - override the bucket (defaults to current UTC month)
 * @returns {{ dryRun: boolean, plan: object, applied?: Array, errors?: Array, reportPath?: string }}
 */
export function runReconcile({ db, vaultRoot, apply = false, yearMonth }) {
  if (!vaultRoot) {
    throw new Error('reconcile-archive: no active vault. Sign in first.');
  }
  const ym = yearMonth || new Date().toISOString().slice(0, 7);

  const archiveDirs = scanArchiveDirs(vaultRoot);

  // Pull every entity row across the three tables (id, status, path + type tag).
  const dbRows = [];
  for (const [type, table] of Object.entries(ENTITY_TABLES)) {
    try {
      const rows = db.prepare(`SELECT id, status, path FROM ${table}`).all();
      for (const r of rows) dbRows.push({ id: r.id, type, status: r.status, path: r.path });
    } catch (err) {
      console.error(`[para-reconcile] could not read ${table}: ${err?.message || err}`);
    }
  }

  const candidates = buildCandidates({ vaultRoot, archiveDirs, dbRows, yearMonth: ym });
  const plan = planArchiveReconcile(candidates);

  if (!apply) {
    // DRY-RUN: write a JSON report next to the Archive root for the user to review.
    const report = {
      generatedAt: new Date().toISOString(),
      vaultRoot,
      yearMonth: ym,
      scanned: archiveDirs.length,
      dbRows: dbRows.length,
      ...plan,
    };
    let reportPath = null;
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      reportPath = join(vaultRoot, 'Archive', `_reconcile_report_${stamp}.json`);
      mkdirSync(join(vaultRoot, 'Archive'), { recursive: true });
      writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf-8');
    } catch (err) {
      console.error(`[para-reconcile] could not write dry-run report: ${err?.message || err}`);
    }
    return { dryRun: true, plan, reportPath };
  }

  // APPLY: execute each action; collect successes + per-action errors.
  const applied = [];
  const errors = [];
  for (const action of plan.actions) {
    try {
      applied.push(applyAction(db, action));
    } catch (err) {
      errors.push({ slug: action.slug, error: err?.message || String(err) });
    }
  }
  return { dryRun: false, plan, applied, errors };
}
