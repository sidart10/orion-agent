#!/usr/bin/env node
/**
 * check-ambient-legacy-data.mjs
 *
 * NON-DESTRUCTIVE reporting tool for the ambient-background-services removal
 * (WFS-remove-ambient-background-services-2026-05-27).
 *
 * Under the "DB inert policy", the ambient
 * removal does NOT drop any table, column, or row. The write paths that fed
 * these tables are gone, but the rows are preserved for forensic value. This
 * script reports what is now inert so an operator can make an INFORMED,
 * explicitly-approved purge decision later (it never makes that decision and
 * never mutates anything).
 *
 * What it reports:
 *   1. Row counts for the legacy ambient tables (cron_telemetry, heartbeat_state,
 *      memory_consolidations) + the HEARTBEAT_INSIGHT-sourced memory_chunks.
 *   2. cron_jobs payload audit — any user job whose payload
 *      references a removed model-preference KEY NAME as if it were a model id.
 *   3. Presence + mtime of the ambient flag file `.orion/para-review-due.json`
 *      and a count of recently-modified `_meta.yaml` files under the vault.
 *
 * Output: human-readable text to stderr + a single JSON object to stdout.
 *
 * IMPORTANT: this script ONLY runs SELECT / read-only queries and stat() calls.
 * It opens the DB read-only (mode=ro). It NEVER writes, deletes, or migrates.
 *
 * Usage:
 *   node scripts/check-ambient-legacy-data.mjs            # auto-detect active profile
 *   node scripts/check-ambient-legacy-data.mjs --uid UID  # explicit profile uid
 *   node scripts/check-ambient-legacy-data.mjs --db PATH  # explicit DB path
 *   node scripts/check-ambient-legacy-data.mjs --json     # suppress text, JSON only
 */

import { readFileSync, statSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// --- arg parsing -----------------------------------------------------------
const argv = process.argv.slice(2);
function argVal(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}
const JSON_ONLY = argv.includes('--json');
const EXPLICIT_DB = argVal('--db');
const EXPLICIT_UID = argVal('--uid');

function log(...args) {
  if (!JSON_ONLY) process.stderr.write(args.join(' ') + '\n');
}

// --- path resolution (mirrors Rust: dirs::data_dir()/com.orion.butler) ------
// On macOS dirs::data_dir() == ~/Library/Application Support
function appDataDir() {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'com.orion.butler');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    return join(appData, 'com.orion.butler');
  }
  // linux: $XDG_DATA_HOME or ~/.local/share
  const xdg = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  return join(xdg, 'com.orion.butler');
}

function resolveActiveUid() {
  if (EXPLICIT_UID) return EXPLICIT_UID;
  // bound-account.json is the canonical active-account marker (set on sign-in)
  try {
    const bound = JSON.parse(readFileSync(join(appDataDir(), 'bound-account.json'), 'utf8'));
    if (bound?.uid) return bound.uid;
  } catch { /* fall through */ }
  // fallback: most-recently-modified profiles/<uid>/orion.db
  try {
    const profilesDir = join(appDataDir(), 'profiles');
    const entries = readdirSync(profilesDir);
    let best = null;
    for (const uid of entries) {
      try {
        const m = statSync(join(profilesDir, uid, 'orion.db')).mtimeMs;
        if (!best || m > best.m) best = { uid, m };
      } catch { /* no db for this profile */ }
    }
    return best?.uid ?? null;
  } catch {
    return null;
  }
}

function resolveDbPath() {
  if (EXPLICIT_DB) return EXPLICIT_DB;
  const uid = resolveActiveUid();
  if (!uid) return null;
  return join(appDataDir(), 'profiles', uid, 'orion.db');
}

function vaultRoot(uid) {
  // PARA vault lives at ~/Orion/vaults/<uid>/ (verified vault-directory-conventions.md)
  return join(homedir(), 'Orion', 'vaults', uid);
}

// --- safe read-only query helpers ------------------------------------------
function tableExists(db, name) {
  const row = db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?")
    .get(name);
  return !!row;
}

function countRows(db, table, where = '') {
  if (!tableExists(db, table)) return { table, exists: false, count: null };
  try {
    const sql = `SELECT COUNT(*) AS c FROM ${table}${where ? ' WHERE ' + where : ''}`;
    const row = db.prepare(sql).get();
    return { table, exists: true, count: Number(row.c), where: where || null };
  } catch (err) {
    return { table, exists: true, count: null, error: String(err?.message || err) };
  }
}

function columnExists(db, table, column) {
  if (!tableExists(db, table)) return false;
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    return cols.some((c) => c.name === column);
  } catch {
    return false;
  }
}

// --- main ------------------------------------------------------------------
const report = {
  generatedAt: new Date().toISOString(),
  script: 'scripts/check-ambient-legacy-data.mjs',
  policy: 'NON-DESTRUCTIVE — read-only. No DROP/DELETE/UPDATE performed.',
  workflow: 'WFS-remove-ambient-background-services-2026-05-27',
  dbPath: null,
  activeUid: null,
  tableCounts: [],
  schemaColumns: {},
  cronJobsPayloadAudit: { matchedRows: [], note: null },
  vaultFlags: {},
  errors: [],
};

const uid = EXPLICIT_DB ? (EXPLICIT_UID || null) : resolveActiveUid();
const dbPath = resolveDbPath();
report.activeUid = uid;
report.dbPath = dbPath;

log('=== Ambient Legacy Data Report (NON-DESTRUCTIVE) ===');
log('Generated:', report.generatedAt);
log('Active UID:', uid ?? '(unresolved)');
log('Profile DB:', dbPath ?? '(unresolved)');
log('');

if (!dbPath) {
  report.errors.push('Could not resolve an active profile DB path (no bound-account.json, no profiles/*/orion.db).');
  log('ERROR: no active profile DB found. Pass --db PATH or --uid UID.');
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.exit(0); // informational tool — exit 0 even when nothing found
}

let db;
try {
  // readonly open — belt-and-braces against accidental mutation
  db = new DatabaseSync(dbPath, { readOnly: true });
} catch (err) {
  report.errors.push(`Failed to open DB read-only: ${String(err?.message || err)}`);
  log('ERROR opening DB:', String(err?.message || err));
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.exit(0);
}

try {
  // 1. Legacy table row counts -------------------------------------------------
  log('--- Legacy ambient table row counts ---');
  const counts = [
    countRows(db, 'cron_telemetry'),
    countRows(db, 'heartbeat_state'),
    countRows(db, 'memory_consolidations'),
    // HEARTBEAT_INSIGHT-sourced memory chunks (heartbeat.mjs wrote these)
    columnExists(db, 'memory_chunks', 'source')
      ? countRows(db, 'memory_chunks', "source LIKE '%HEARTBEAT_INSIGHT%'")
      : { table: 'memory_chunks', exists: tableExists(db, 'memory_chunks'), count: null, note: "no 'source' column — HEARTBEAT_INSIGHT filter skipped" },
  ];
  report.tableCounts = counts;
  for (const c of counts) {
    const label = c.where ? `${c.table} WHERE ${c.where}` : c.table;
    if (!c.exists) log(`  ${label}: TABLE ABSENT`);
    else if (c.count === null) log(`  ${label}: (uncounted) ${c.note || c.error || ''}`);
    else log(`  ${label}: ${c.count} rows`);
  }
  log('');

  // schema-retained columns ---------------------------------------------------
  report.schemaColumns = {
    'para_projects.heartbeat_cadence': columnExists(db, 'para_projects', 'heartbeat_cadence'),
    'para_areas.heartbeat_cadence': columnExists(db, 'para_areas', 'heartbeat_cadence'),
  };
  log('--- Schema-retained inert columns (anchor map §H) ---');
  for (const [k, v] of Object.entries(report.schemaColumns)) {
    log(`  ${k}: ${v ? 'present (inert — no writer)' : 'absent'}`);
  }
  log('');

  // 2. cron_jobs payload audit -------------------------------------------------
  log('--- cron_jobs payload audit (stale model-preference-key references) ---');
  if (tableExists(db, 'cron_jobs') && columnExists(db, 'cron_jobs', 'payload')) {
    const rows = db
      .prepare(
        `SELECT id, name, payload FROM cron_jobs
         WHERE payload LIKE '%heartbeat_model%'
            OR payload LIKE '%enrichment_model%'
            OR payload LIKE '%consolidation_model%'
            OR payload LIKE '%dream_model%'`
      )
      .all();
    report.cronJobsPayloadAudit.matchedRows = rows.map((r) => ({
      id: r.id,
      name: r.name,
      payloadExcerpt: String(r.payload || '').slice(0, 300),
    }));
    if (rows.length === 0) {
      report.cronJobsPayloadAudit.note =
        'ZERO rows — no user cron job references a removed model-preference key as a model id. No action needed.';
      log('  ZERO matching rows (expected case — no action needed).');
    } else {
      report.cronJobsPayloadAudit.note =
        'NON-ZERO rows. Per AI-WITH-YOU gate, this report does NOT rewrite payloads. The operator must manually edit each affected job to use a real model id (e.g. google/gemini-2.5-flash).';
      log(`  ${rows.length} rows reference a removed model-preference key — see JSON for ids/names. NOT auto-rewritten (AI-WITH-YOU gate).`);
    }
  } else {
    report.cronJobsPayloadAudit.note = 'cron_jobs table or payload column absent — audit skipped.';
    log('  cron_jobs/payload absent — skipped.');
  }
  log('');

  // 3. Vault ambient-flag presence + mtimes ------------------------------------
  log('--- Vault ambient artifacts (mtime only — read-only stat) ---');
  if (uid) {
    const vr = vaultRoot(uid);
    const reviewDue = join(vr, '.orion', 'para-review-due.json');
    let reviewInfo = { path: reviewDue, exists: false, mtime: null };
    try {
      const s = statSync(reviewDue);
      reviewInfo = { path: reviewDue, exists: true, mtime: new Date(s.mtimeMs).toISOString() };
    } catch { /* absent */ }
    report.vaultFlags.paraReviewDue = reviewInfo;
    log(`  para-review-due.json: ${reviewInfo.exists ? 'present (mtime ' + reviewInfo.mtime + ')' : 'absent'}`);

    // count _meta.yaml under vault modified in the last 24h (forensic signal only)
    let recentMeta = 0;
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    function walk(dir, depth) {
      if (depth > 6) return;
      let ents;
      try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (e.name.startsWith('.git')) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p, depth + 1);
        else if (e.name === '_meta.yaml') {
          try { if (statSync(p).mtimeMs >= cutoff) recentMeta++; } catch { /* skip */ }
        }
      }
    }
    walk(vr, 0);
    report.vaultFlags.recentMetaYaml24h = recentMeta;
    log(`  _meta.yaml modified in last 24h: ${recentMeta}`);
  } else {
    log('  (no uid — vault checks skipped)');
  }
  log('');
} finally {
  try { db.close(); } catch { /* ignore */ }
}

log('=== End report — no data was modified ===');
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
