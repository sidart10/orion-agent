/**
 * Auto-Archive AI-WITH-YOU Regression Gate — F-005 (PARA's 4th Cornerstone),
 * IMPL-016.
 *
 * THIS IS THE F-005 REGRESSION GATE. It is the named test file the F-005 spec
 * mandates. Its single purpose: prove that the auto-archive system NEVER
 * archives autonomously.
 *
 * ── The invariant under test ────────────────────────────────────────────────
 *   The nightly suggest-mode sweep (`cron/stale-detection.mjs::runStaleDetection`)
 *   writes `autopilot_runs` rows with `status='proposed'` — and MOVES ZERO
 *   FILES. An archive only ever happens AFTER the user accepts a proposed
 *   candidate (`autopilot_run` proposed → user accept), or via a per-rule
 *   `acceptance_mode='auto'` opt-in that the Rust `assert_auto_opt_in` guard
 *   gates at rule-creation time.
 *
 * ── C2 routing ──────────────────────────────────────────────────────────────
 *   Auto-archive runs entirely on the autopilot pipeline.
 *   A "rule" is an `autopilots` row with `kind='archive'`; a "candidate" is an
 *   `autopilot_runs` proposed row. There is NO `auto_archive_rules` table and NO
 *   `stale_candidates` table — this file asserts neither is created or queried.
 *
 * ── How the no-move guarantee is verified ───────────────────────────────────
 *   1. The whole filesystem-mutation surface is spied: `fs.renameSync`,
 *      `fs.rename`, `fs.cpSync`, `fs.rmSync`, `fs.rmdirSync`, `fs.unlinkSync`.
 *      After a full sweep, every spy MUST have a zero call count.
 *   2. A real PARA entity directory is created on a tempdir vault BEFORE the
 *      sweep, and asserted byte-identical (same path, same children) AFTER —
 *      proving the directory was not moved into `Archive/`.
 *   3. No `Archive/` directory is created by the sweep.
 *   4. Source-level: `stale-detection.mjs` contains no reference to
 *      `para_move_directory` / `archive_item` / a raw `rename` move.
 *
 * Uses a real in-process `node:sqlite` DB on a tempdir vault — mirrors
 * `tests/unit/sidecar/cron/stale-detection.spec.ts` and the autopilot runner
 * tests.
 *
 * Test ID convention: AWY-{SEQ}.
 *
 * @see src-tauri/sidecar/cron/stale-detection.mjs — the sweep under test
 * @see docs/design/reference/ai-with-you-gate.md — the gate this enforces
 * @see tests/unit/components/archive/archive-store.spec.ts — the store-side gate
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'module'

// =============================================================================
// fs mock — instrument the filesystem-MUTATION primitives so the sweep can be
// proven move-free.
//
// ESM module namespaces are not configurable, so `vi.spyOn(fs, 'renameSync')`
// fails. Instead we `vi.mock('fs')` with a factory that re-exports the REAL
// `fs` verbatim — except every mutation fn (`renameSync`, `rename`, `cpSync`,
// `rmSync`, `rmdirSync`, `unlinkSync`) is wrapped in a `vi.fn` that still calls
// through to the real implementation. The wrappers are spyable; the sweep's
// behaviour is unchanged. Read-only fns (`readFileSync`, `mkdirSync`, …) pass
// straight through, so the tempdir-vault setup is real.
// =============================================================================

/** A callable, assertable mock — the shape of each filesystem-move spy. */
type FsSpy = ReturnType<typeof vi.fn<(...args: unknown[]) => unknown>>

const { fsMoveSpies } = vi.hoisted(() => ({
  fsMoveSpies: {
    renameSync: vi.fn(),
    rename: vi.fn(),
    cpSync: vi.fn(),
    rmSync: vi.fn(),
    rmdirSync: vi.fn(),
    unlinkSync: vi.fn(),
  } as Record<
    'renameSync' | 'rename' | 'cpSync' | 'rmSync' | 'rmdirSync' | 'unlinkSync',
    FsSpy
  >,
}))

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  // Each wrapper records the call on the hoisted spy, then delegates to the
  // real implementation — instrumentation only, no behaviour change.
  const wrap =
    <K extends keyof typeof fsMoveSpies>(name: K, real: (...a: any[]) => any) =>
    (...args: any[]) => {
      fsMoveSpies[name](...args)
      return real(...args)
    }
  return {
    ...actual,
    default: actual,
    renameSync: wrap('renameSync', actual.renameSync),
    rename: wrap('rename', actual.rename),
    cpSync: wrap('cpSync', actual.cpSync),
    rmSync: wrap('rmSync', actual.rmSync),
    rmdirSync: wrap('rmdirSync', actual.rmdirSync),
    unlinkSync: wrap('unlinkSync', actual.unlinkSync),
  }
})

import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readdirSync,
  existsSync,
  utimesSync,
  readFileSync,
} from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const require_ = createRequire(import.meta.url)

import {
  runStaleDetection,
  executeStaleDetection,
} from '../../../src-tauri/sidecar/cron/stale-detection.mjs'

const MS_PER_DAY = 86_400_000

// Absolute path to the sweep module — used for the source-level assertions.
const STALE_DETECTION_PATH = join(
  process.cwd(),
  'src-tauri/sidecar/cron/stale-detection.mjs',
)

let tempDir: string
let vaultRoot: string
let dbPath: string
let prevVaultRoot: string | undefined
let prevDbPath: string | undefined

// =============================================================================
// Schema — the migration-0051 archive slice (mirrors stale-detection.spec.ts).
// =============================================================================

function setupSchema(db: any): void {
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      source_path TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'claude_sdk'
    );

    CREATE TABLE autopilots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      project_id TEXT,
      task_title_template TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 3,
      status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'paused', 'archived')),
      acceptance_mode TEXT NOT NULL DEFAULT 'suggest'
        CHECK (acceptance_mode IN ('suggest', 'auto')),
      kind TEXT NOT NULL DEFAULT 'task',
      archive_category TEXT,
      archive_days_idle INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      type TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT
    );

    CREATE TABLE session_index (
      id TEXT PRIMARY KEY,
      conversation_id TEXT,
      type TEXT,
      display_name TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT
    );

    CREATE TABLE autopilot_runs (
      id TEXT PRIMARY KEY,
      autopilot_id TEXT NOT NULL REFERENCES autopilots(id) ON DELETE CASCADE,
      trigger_id TEXT,
      source TEXT NOT NULL CHECK (source IN ('schedule', 'manual', 'webhook', 'api', 'mention')),
      status TEXT NOT NULL DEFAULT 'proposed'
        CHECK (status IN ('proposed', 'accepted', 'dismissed', 'auto_enqueued', 'running', 'completed', 'failed', 'skipped')),
      proposed_title TEXT NOT NULL,
      proposed_notes TEXT,
      task_id TEXT,
      task_run_id TEXT,
      triggered_at TEXT NOT NULL DEFAULT (datetime('now')),
      decided_at TEXT,
      completed_at TEXT,
      error TEXT,
      archive_entity_id TEXT,
      archive_entity_type TEXT,
      archive_reason TEXT
    );
  `)
}

/** Insert an archive autopilot rule (`autopilots` row, kind='archive'). */
function insertArchiveRule(
  db: any,
  id: string,
  fields: Partial<{
    name: string
    archive_category: string
    archive_days_idle: number
    acceptance_mode: 'suggest' | 'auto'
    status: 'active' | 'paused' | 'archived'
  }> = {},
): void {
  const f = {
    name: 'Archive stale projects',
    archive_category: 'project',
    archive_days_idle: 90,
    acceptance_mode: 'suggest' as 'suggest' | 'auto',
    status: 'active' as 'active' | 'paused' | 'archived',
    ...fields,
  }
  db.prepare(
    `INSERT INTO autopilots (
        id, name, agent_id, task_title_template, kind,
        archive_category, archive_days_idle, acceptance_mode, status
      ) VALUES (?, ?, 'agent_system_archive', '[archive-rule]', 'archive', ?, ?, ?, ?)`,
  ).run(
    id,
    f.name,
    f.archive_category,
    f.archive_days_idle,
    f.acceptance_mode,
    f.status,
  )
}

/**
 * Create a PARA entity directory (with a real child file) whose `_meta.yaml`
 * `updated_at` is `idleDays` ago. Returns the directory path.
 */
function makeEntity(
  category: 'Projects' | 'Areas' | 'Resources',
  name: string,
  idleDays: number,
): string {
  const dir = join(vaultRoot, category, name)
  mkdirSync(dir, { recursive: true })
  const updatedAt = new Date(Date.now() - idleDays * MS_PER_DAY).toISOString()
  const entityType =
    category === 'Projects'
      ? 'project'
      : category === 'Areas'
        ? 'area'
        : 'resource'
  writeFileSync(
    join(dir, '_meta.yaml'),
    `name: ${name}\ntype: ${entityType}\nupdated_at: ${updatedAt}\n`,
    'utf-8',
  )
  // A real content file so a move would be observable.
  writeFileSync(join(dir, 'README.md'), `# ${name}\n`, 'utf-8')
  const past = (Date.now() - idleDays * MS_PER_DAY) / 1000
  try {
    utimesSync(dir, past, past)
  } catch {
    /* best-effort */
  }
  return dir
}

/** Open a fresh handle to the test DB. */
function openDb(): any {
  const { DatabaseSync } = require_('node:sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON')
  return db
}

/** Sorted child names of a directory — used for the byte-identity assertion. */
function listChildren(dir: string): string[] {
  return readdirSync(dir).sort()
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'orion-aiwithyou-gate-test-'))
  vaultRoot = join(tempDir, 'vault')
  dbPath = join(tempDir, 'test.db')
  mkdirSync(join(vaultRoot, 'Projects'), { recursive: true })
  mkdirSync(join(vaultRoot, 'Areas'), { recursive: true })
  mkdirSync(join(vaultRoot, 'Resources'), { recursive: true })

  const { DatabaseSync } = require_('node:sqlite')
  const db = new DatabaseSync(dbPath)
  setupSchema(db)
  db.prepare(
    `INSERT INTO agents (id, name, slug, source_path)
     VALUES ('agent_system_archive', 'Archive (system)', 'system-archive', '<system>/archive')`,
  ).run()
  db.close()

  prevVaultRoot = process.env.ORION_VAULT_ROOT
  prevDbPath = process.env.ORION_DB_PATH
  process.env.ORION_VAULT_ROOT = vaultRoot
  process.env.ORION_DB_PATH = dbPath
})

afterEach(() => {
  if (prevVaultRoot === undefined) delete process.env.ORION_VAULT_ROOT
  else process.env.ORION_VAULT_ROOT = prevVaultRoot
  if (prevDbPath === undefined) delete process.env.ORION_DB_PATH
  else process.env.ORION_DB_PATH = prevDbPath
  rmSync(tempDir, { recursive: true, force: true })
})

/**
 * Reset the filesystem-mutation spies to a clean slate. The tempdir-vault
 * setup runs in `beforeEach` and may legitimately mkdir/write; call this AFTER
 * setup, immediately before the sweep, so only sweep-time mutations count.
 *
 * Returns the live spy handles. The sweep must trip NONE of them.
 */
function spyFsMutations() {
  fsMoveSpies.renameSync.mockClear()
  fsMoveSpies.rename.mockClear()
  fsMoveSpies.cpSync.mockClear()
  fsMoveSpies.rmSync.mockClear()
  fsMoveSpies.rmdirSync.mockClear()
  fsMoveSpies.unlinkSync.mockClear()
  return fsMoveSpies
}

/** Assert that no filesystem-mutation spy was called during the sweep. */
function expectZeroFsMutations(spies: typeof fsMoveSpies): void {
  expect(spies.renameSync).not.toHaveBeenCalled()
  expect(spies.rename).not.toHaveBeenCalled()
  expect(spies.cpSync).not.toHaveBeenCalled()
  expect(spies.rmSync).not.toHaveBeenCalled()
  expect(spies.rmdirSync).not.toHaveBeenCalled()
  expect(spies.unlinkSync).not.toHaveBeenCalled()
}

// =============================================================================
// GATE 1 — suggest-mode sweep writes proposed rows and moves ZERO files
// =============================================================================

describe('AI-WITH-YOU gate — suggest-mode sweep never moves a file', () => {
  it('AWY-01: a stale item produces a proposed autopilot_runs row, no filesystem move', () => {
    const db = openDb()
    insertArchiveRule(db, 'ap_archive', {
      archive_category: 'project',
      archive_days_idle: 90,
      acceptance_mode: 'suggest',
    })
    const entityDir = makeEntity('Projects', 'q1-launch-planning', 150)
    const childrenBefore = listChildren(entityDir)

    const spies = spyFsMutations()
    const result = runStaleDetection({ db, log: () => {} })

    // A candidate was written.
    expect(result.candidatesWritten).toBe(1)
    expect(result.itemsAutoArchived).toBe(0)

    // It is a PROPOSED autopilot_runs row — the AI-WITH-YOU seam.
    const row: any = db
      .prepare(
        `SELECT status, source, archive_entity_id, archive_entity_type,
                task_id, task_run_id
           FROM autopilot_runs`,
      )
      .get()
    expect(row.status).toBe('proposed')
    expect(row.source).toBe('schedule')
    expect(row.archive_entity_id).toBe('q1-launch-planning')
    expect(row.archive_entity_type).toBe('project')
    // C2: a candidate is NOT a task — task_id / task_run_id are NULL.
    expect(row.task_id).toBeNull()
    expect(row.task_run_id).toBeNull()

    // THE GATE: zero filesystem mutations.
    expectZeroFsMutations(spies)

    // The entity directory is byte-identical — it was NOT moved into Archive/.
    expect(existsSync(entityDir)).toBe(true)
    expect(listChildren(entityDir)).toEqual(childrenBefore)
    expect(
      existsSync(join(vaultRoot, 'Archive', 'Projects', 'q1-launch-planning')),
    ).toBe(false)

    db.close()
  })

  it('AWY-02: the sweep creates NO Archive/ directory at all', () => {
    const db = openDb()
    insertArchiveRule(db, 'ap_archive', { archive_days_idle: 30 })
    makeEntity('Projects', 'very-stale', 400)

    runStaleDetection({ db, log: () => {} })

    // The sweep proposes — it never scaffolds the cold-storage tree.
    expect(existsSync(join(vaultRoot, 'Archive'))).toBe(false)
    db.close()
  })

  it('AWY-03: many stale items across categories → many proposed rows, still zero moves', () => {
    const db = openDb()
    insertArchiveRule(db, 'ap_projects', {
      archive_category: 'project',
      archive_days_idle: 60,
    })
    insertArchiveRule(db, 'ap_areas', {
      name: 'Archive stale areas',
      archive_category: 'area',
      archive_days_idle: 60,
    })
    insertArchiveRule(db, 'ap_resources', {
      name: 'Archive stale resources',
      archive_category: 'resource',
      archive_days_idle: 60,
    })

    const dirs = [
      makeEntity('Projects', 'old-project-a', 200),
      makeEntity('Projects', 'old-project-b', 200),
      makeEntity('Areas', 'old-area', 200),
      makeEntity('Resources', 'old-resource', 200),
    ]
    const before = dirs.map((d) => ({ d, kids: listChildren(d) }))

    const spies = spyFsMutations()
    const result = runStaleDetection({ db, log: () => {} })

    expect(result.candidatesWritten).toBe(4)
    expect(result.itemsAutoArchived).toBe(0)

    const proposed: any = db
      .prepare(
        `SELECT COUNT(*) AS n FROM autopilot_runs WHERE status = 'proposed'`,
      )
      .get()
    expect(proposed.n).toBe(4)

    // THE GATE: not one filesystem mutation across 3 rules / 4 candidates.
    expectZeroFsMutations(spies)
    // Every directory is untouched.
    for (const { d, kids } of before) {
      expect(existsSync(d)).toBe(true)
      expect(listChildren(d)).toEqual(kids)
    }
    db.close()
  })
})

// =============================================================================
// GATE 2 — even an 'auto'-mode rule lands a PROPOSED row, never a direct move
// =============================================================================

describe('AI-WITH-YOU gate — auto-mode rules still route through proposed rows', () => {
  it('AWY-04: an auto-mode fs rule writes a proposed row and moves zero files', () => {
    // 'auto' mode is a per-rule opt-in gated by assert_auto_opt_in at rule
    // creation. Even so, the nightly sweep itself only ever WRITES the
    // proposed candidate — the move (if any) belongs to the explicit accept
    // flow, never this cron.
    const db = openDb()
    insertArchiveRule(db, 'ap_auto', {
      archive_category: 'project',
      archive_days_idle: 30,
      acceptance_mode: 'auto',
    })
    const dir = makeEntity('Projects', 'auto-stale-project', 90)
    const before = listChildren(dir)

    const spies = spyFsMutations()
    const result = runStaleDetection({ db, log: () => {} })

    expect(result.candidatesWritten).toBe(1)
    expect(result.itemsAutoArchived).toBe(0)

    const row: any = db
      .prepare('SELECT status FROM autopilot_runs')
      .get()
    // Auto-mode candidate is STILL a proposed row — not auto_enqueued, not a move.
    expect(row.status).toBe('proposed')

    expectZeroFsMutations(spies)
    expect(listChildren(dir)).toEqual(before)
    db.close()
  })

  it('AWY-05: the sessions-from-archived-parent auto exception writes a proposed row, no move', () => {
    // The ONE built-in auto exception (sessions whose parent project DIRECTORY
    // is already in Archive/) — still a proposed autopilot_runs row. The sweep
    // detects the archived project by FILESYSTEM scan of Archive/Projects/,
    // since archiving a PARA project directory never sets
    // conversations.is_archived.
    const db = openDb()
    insertArchiveRule(db, 'ap_sessions', {
      name: 'Archive sessions of archived projects',
      archive_category: 'session',
      archive_days_idle: 0,
      acceptance_mode: 'auto',
    })
    // Parent project's DIRECTORY has been archived (filesystem move into
    // Archive/Projects/<YYYY-MM>/). This mkdir runs BEFORE spyFsMutations() so
    // it does not count as a sweep-time mutation.
    const ym = new Date().toISOString().slice(0, 7) // YYYY-MM
    mkdirSync(join(vaultRoot, 'Archive', 'Projects', ym, 'projA'), {
      recursive: true,
    })
    // A live session linked to that project (by basename).
    db.prepare(
      "INSERT INTO conversations (id, project_id, type, is_archived) VALUES ('conv_sess', 'projA', 'adhoc', 0)",
    ).run()
    db.prepare(
      "INSERT INTO session_index (id, conversation_id, type, display_name, is_archived) VALUES ('sess_A', 'conv_sess', 'adhoc', 'UX review notes', 0)",
    ).run()

    const spies = spyFsMutations()
    const result = runStaleDetection({ db, log: () => {} })

    expect(result.candidatesWritten).toBe(1)
    expect(result.itemsAutoArchived).toBe(0)

    const row: any = db
      .prepare(
        'SELECT status, archive_entity_id, archive_entity_type FROM autopilot_runs',
      )
      .get()
    expect(row.status).toBe('proposed')
    expect(row.archive_entity_id).toBe('sess_A')
    expect(row.archive_entity_type).toBe('session')

    // A session archive is DB-only — and the SWEEP does not even do that.
    // The session row is still live; the cron only proposed it.
    const session: any = db
      .prepare("SELECT is_archived FROM session_index WHERE id = 'sess_A'")
      .get()
    expect(session.is_archived).toBe(0) // sweep did NOT flip it

    expectZeroFsMutations(spies)
    db.close()
  })
})

// =============================================================================
// GATE 3 — the proposed → accept flow is the ONLY archive path
// =============================================================================

describe('AI-WITH-YOU gate — archive happens only after proposed → user accept', () => {
  it('AWY-06: a candidate stays "proposed" until an explicit decision is recorded', () => {
    const db = openDb()
    insertArchiveRule(db, 'ap_archive', { archive_days_idle: 90 })
    makeEntity('Projects', 'pending-project', 120)

    // Nightly sweep.
    runStaleDetection({ db, log: () => {} })

    // Before any user action the candidate is 'proposed' — NOT accepted,
    // NOT auto_enqueued. Nothing happened to the entity.
    let row: any = db
      .prepare('SELECT status, decided_at FROM autopilot_runs')
      .get()
    expect(row.status).toBe('proposed')
    expect(row.decided_at).toBeNull()

    // A second nightly run does NOT escalate the candidate — dedup holds it.
    runStaleDetection({ db, log: () => {} })
    const count: any = db
      .prepare("SELECT COUNT(*) AS n FROM autopilot_runs")
      .get()
    expect(count.n).toBe(1)
    row = db.prepare('SELECT status FROM autopilot_runs').get()
    expect(row.status).toBe('proposed') // still just a proposal
    db.close()
  })

  it('AWY-07: a DISMISSED candidate is never re-proposed and never archived by the sweep', () => {
    const db = openDb()
    insertArchiveRule(db, 'ap_archive', { archive_days_idle: 90 })
    const dir = makeEntity('Projects', 'dismissed-project', 120)

    runStaleDetection({ db, log: () => {} })
    // The user dismisses the proposal (the AI-WITH-YOU "redirect" seam).
    db.prepare(
      "UPDATE autopilot_runs SET status = 'dismissed', decided_at = datetime('now') WHERE archive_entity_id = ?",
    ).run('dismissed-project')

    const spies = spyFsMutations()
    // The next nightly sweep must respect the dismissal — no new proposal,
    // and absolutely no archive of the dismissed entity.
    runStaleDetection({ db, log: () => {} })

    const rows: any[] = db
      .prepare(
        'SELECT status FROM autopilot_runs WHERE archive_entity_id = ?',
      )
      .all('dismissed-project')
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('dismissed') // not re-proposed

    expectZeroFsMutations(spies)
    expect(existsSync(dir)).toBe(true) // the entity survives, untouched
    db.close()
  })

  it('AWY-08: the only "auto_enqueued" path is an accepted decision — the sweep never sets it', () => {
    const db = openDb()
    insertArchiveRule(db, 'ap_archive', {
      archive_days_idle: 90,
      acceptance_mode: 'auto',
    })
    makeEntity('Projects', 'never-auto-enqueued', 120)

    runStaleDetection({ db, log: () => {} })

    // The sweep writes ONLY 'proposed'. It never writes 'accepted',
    // 'auto_enqueued', 'running', or 'completed' — those are post-decision
    // statuses owned by the accept flow, not the nightly cron.
    const statuses: any[] = db
      .prepare('SELECT DISTINCT status FROM autopilot_runs')
      .all()
    expect(statuses).toEqual([{ status: 'proposed' }])
    db.close()
  })
})

// =============================================================================
// GATE 4 — C2: no standalone tables; candidates ARE autopilot_runs rows
// =============================================================================

describe('AI-WITH-YOU gate — C2 routing: no standalone archive tables', () => {
  it('AWY-09: stale candidates are autopilot_runs rows — no stale_candidates table exists', () => {
    const db = openDb()
    insertArchiveRule(db, 'ap_archive', { archive_days_idle: 90 })
    makeEntity('Projects', 'c2-project', 120)

    runStaleDetection({ db, log: () => {} })

    // The candidate lives in autopilot_runs.
    const inAutopilotRuns: any = db
      .prepare(
        "SELECT COUNT(*) AS n FROM autopilot_runs WHERE status = 'proposed'",
      )
      .get()
    expect(inAutopilotRuns.n).toBe(1)

    // There is NO standalone stale_candidates / auto_archive_rules table.
    const tables: any[] = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('stale_candidates', 'auto_archive_rules')",
      )
      .all()
    expect(tables).toEqual([])
    db.close()
  })

  it('AWY-10: the sweep reads rules from autopilots (kind=archive), not a rules table', () => {
    const db = openDb()
    // An archive rule IS an autopilots row.
    insertArchiveRule(db, 'ap_via_autopilots', { archive_days_idle: 90 })
    makeEntity('Projects', 'autopilot-rule-project', 120)

    const result = runStaleDetection({ db, log: () => {} })
    // The rule was found and evaluated from the autopilots table.
    expect(result.rulesEvaluated).toBe(1)
    expect(result.candidatesWritten).toBe(1)
    db.close()
  })
})

// =============================================================================
// GATE 5 — boundary safety: fresh items, paused rules, empty state
// =============================================================================

describe('AI-WITH-YOU gate — boundary cases stay zero-move', () => {
  it('AWY-11: an item within the idle threshold is NOT proposed and NOT moved', () => {
    const db = openDb()
    insertArchiveRule(db, 'ap_archive', { archive_days_idle: 90 })
    const dir = makeEntity('Projects', 'fresh-project', 10) // still active
    const before = listChildren(dir)

    const spies = spyFsMutations()
    const result = runStaleDetection({ db, log: () => {} })

    expect(result.candidatesWritten).toBe(0)
    const count: any = db
      .prepare('SELECT COUNT(*) AS n FROM autopilot_runs')
      .get()
    expect(count.n).toBe(0)
    expectZeroFsMutations(spies)
    expect(listChildren(dir)).toEqual(before)
    db.close()
  })

  it('AWY-12: a paused archive rule produces no proposal and no move', () => {
    const db = openDb()
    insertArchiveRule(db, 'ap_paused', {
      archive_days_idle: 30,
      status: 'paused',
    })
    const dir = makeEntity('Projects', 'would-be-stale', 365)

    const spies = spyFsMutations()
    const result = runStaleDetection({ db, log: () => {} })

    // status='paused' rules are not even read by the sweep.
    expect(result.rulesEvaluated).toBe(0)
    expect(result.candidatesWritten).toBe(0)
    expectZeroFsMutations(spies)
    expect(existsSync(dir)).toBe(true)
    db.close()
  })

  it('AWY-13: zero archive rules → zero proposals, zero moves', () => {
    const db = openDb()
    // No archive autopilots at all.
    makeEntity('Projects', 'unwatched-project', 999)

    const spies = spyFsMutations()
    const result = runStaleDetection({ db, log: () => {} })

    expect(result.rulesEvaluated).toBe(0)
    expect(result.candidatesWritten).toBe(0)
    expectZeroFsMutations(spies)
    db.close()
  })
})

// =============================================================================
// GATE 6 — the cron-executor entry point upholds the same invariant
// =============================================================================

describe('AI-WITH-YOU gate — executeStaleDetection (cron entry point)', () => {
  it('AWY-14: executeStaleDetection proposes candidates and moves zero files', async () => {
    const db = openDb()
    insertArchiveRule(db, 'ap_archive', { archive_days_idle: 90 })
    const dir = makeEntity('Projects', 'cron-entry-project', 200)
    const before = listChildren(dir)

    const spies = spyFsMutations()
    const job = { id: 'cjob_builtin_stale_detection' }
    const payload = { type: 'stale-detection' }
    const execResult = await executeStaleDetection(job, payload, {
      db,
      log: () => {},
    })

    // The cron ExecutionResult contract — no LLM cost, summary carried.
    expect(execResult.costUsd).toBe(0)
    expect(execResult.inputTokens).toBe(0)
    expect(execResult.outputTokens).toBe(0)
    expect(execResult.responseText).toContain('candidates written: 1')

    const row: any = db
      .prepare('SELECT status FROM autopilot_runs')
      .get()
    expect(row.status).toBe('proposed')

    // THE GATE: the cron entry point is also move-free.
    expectZeroFsMutations(spies)
    expect(listChildren(dir)).toEqual(before)
    db.close()
  })
})

// =============================================================================
// GATE 7 — source-level: stale-detection.mjs has no archive/move primitive
// =============================================================================

describe('AI-WITH-YOU gate — source-level guard on stale-detection.mjs', () => {
  it('AWY-15: stale-detection.mjs never references para_move_directory / archive_item / a move', () => {
    const source = readFileSync(STALE_DETECTION_PATH, 'utf-8')

    // Strip block + line comments so the doc-comment that NAMES the banned
    // primitives (to explain the invariant) does not produce a false hit.
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^[ \t]*\/\/.*$/gm, '')

    // No filesystem-move primitive in executable code.
    expect(code).not.toMatch(/\bpara_move_directory\b/)
    expect(code).not.toMatch(/\barchive_item\b/)
    expect(code).not.toMatch(/\brenameSync\b/)
    expect(code).not.toMatch(/\bfs\.rename\b/)
    expect(code).not.toMatch(/\bcpSync\b/)

    // C2: no standalone-table names in executable code.
    expect(code).not.toMatch(/\bstale_candidates\b/)
    expect(code).not.toMatch(/\bauto_archive_rules\b/)

    // Positive: the sweep DOES insert proposed autopilot_runs rows.
    expect(code).toContain('autopilot_runs')
    expect(code).toContain("'proposed'")
  })
})
