/**
 * Migration 0015: Cron Tables -- Schema Tests
 *
 * TDD GREEN Phase: Validates the SQL migration file for the cron_jobs and cron_runs tables.
 *
 * Tests verify:
 * - cron_jobs table creation with correct columns and CHECK constraints
 * - cron_runs table creation with FK to cron_jobs
 * - All expected indexes (4 for cron_jobs, 3 for cron_runs)
 * - Schema version recorded in schema_migrations
 *
 * Test ID Convention: MIG-0015-{SEQ}
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

// =============================================================================
// Load Migration SQL
// =============================================================================

let upSql: string

beforeAll(() => {
  upSql = readFileSync(
    join(process.cwd(), 'src/db/migrations/0015_add_cron_tables_up.sql'),
    'utf-8'
  )
})

// =============================================================================
// cron_jobs Table
// =============================================================================

describe('Migration 0015: cron_jobs table', () => {
  it('MIG-0015-001: creates cron_jobs table', () => {
    expect(upSql).toContain('CREATE TABLE')
    expect(upSql).toContain('cron_jobs')
  })

  it('MIG-0015-002: uses IF NOT EXISTS for idempotent creation', () => {
    expect(upSql).toContain('CREATE TABLE IF NOT EXISTS cron_jobs')
  })

  it('MIG-0015-003: has TEXT PRIMARY KEY for id', () => {
    // cron_jobs.id should be TEXT PK (matching project cjob_xxx ID format)
    expect(upSql).toMatch(/id\s+TEXT\s+(PRIMARY KEY|NOT NULL)/)
  })

  it('MIG-0015-004: has name column (NOT NULL)', () => {
    expect(upSql).toMatch(/name\s+TEXT\s+NOT NULL/)
  })

  it('MIG-0015-005: has schedule_kind column (NOT NULL) with CHECK constraint', () => {
    expect(upSql).toMatch(/schedule_kind\s+TEXT\s+NOT NULL/)
    expect(upSql).toMatch(/CHECK\s*\(\s*schedule_kind\s+IN\s*\(\s*'at'\s*,\s*'every'\s*,\s*'cron'\s*\)\s*\)/i)
  })

  it('MIG-0015-006: has schedule_config column (NOT NULL)', () => {
    expect(upSql).toMatch(/schedule_config\s+TEXT\s+NOT NULL/)
  })

  it('MIG-0015-007: has payload column (NOT NULL)', () => {
    expect(upSql).toMatch(/payload\s+TEXT\s+NOT NULL/)
  })

  it('MIG-0015-008: has project_id column (nullable)', () => {
    expect(upSql).toMatch(/project_id\s+TEXT/)
    // Should NOT be NOT NULL -- jobs can be project-independent
    expect(upSql).not.toMatch(/project_id\s+TEXT\s+NOT NULL/)
  })

  it('MIG-0015-009: has area_id column (nullable)', () => {
    expect(upSql).toMatch(/area_id\s+TEXT/)
    expect(upSql).not.toMatch(/area_id\s+TEXT\s+NOT NULL/)
  })

  it('MIG-0015-010: has enabled column with default true (1)', () => {
    expect(upSql).toMatch(/enabled\s+INTEGER\s+.*DEFAULT\s+1/i)
  })

  it('MIG-0015-011: has last_run_at column (nullable)', () => {
    expect(upSql).toMatch(/last_run_at\s+TEXT/)
  })

  it('MIG-0015-012: has next_run_at column (nullable)', () => {
    expect(upSql).toMatch(/next_run_at\s+TEXT/)
  })

  it('MIG-0015-013: has created_at column (NOT NULL)', () => {
    expect(upSql).toMatch(/created_at\s+TEXT\s+NOT NULL/)
  })

  it('MIG-0015-014: has updated_at column (NOT NULL)', () => {
    expect(upSql).toMatch(/updated_at\s+TEXT\s+NOT NULL/)
  })

  it('MIG-0015-015: has permission_mode column with CHECK constraint', () => {
    expect(upSql).toMatch(/permission_mode\s+TEXT\s+NOT NULL/)
    expect(upSql).toMatch(/CHECK\s*\(\s*permission_mode\s+IN\s*\(\s*'restricted'\s*,\s*'preapproved'\s*\)\s*\)/i)
  })

  it('MIG-0015-016: has created_by column with CHECK constraint', () => {
    expect(upSql).toMatch(/created_by\s+TEXT\s+NOT NULL/)
    expect(upSql).toMatch(/CHECK\s*\(\s*created_by\s+IN\s*\(\s*'user'\s*,\s*'agent'\s*\)\s*\)/i)
  })
})

// =============================================================================
// cron_runs Table
// =============================================================================

describe('Migration 0015: cron_runs table', () => {
  it('MIG-0015-020: creates cron_runs table', () => {
    expect(upSql).toContain('CREATE TABLE')
    expect(upSql).toContain('cron_runs')
  })

  it('MIG-0015-021: uses IF NOT EXISTS for idempotent creation', () => {
    expect(upSql).toContain('CREATE TABLE IF NOT EXISTS cron_runs')
  })

  it('MIG-0015-022: has TEXT PRIMARY KEY for id', () => {
    // Within the cron_runs CREATE TABLE block
    const runsBlock = extractTableBlock(upSql, 'cron_runs')
    expect(runsBlock).toMatch(/id\s+TEXT\s+(PRIMARY KEY|NOT NULL)/)
  })

  it('MIG-0015-023: has job_id column (NOT NULL)', () => {
    const runsBlock = extractTableBlock(upSql, 'cron_runs')
    expect(runsBlock).toMatch(/job_id\s+TEXT\s+NOT NULL/)
  })

  it('MIG-0015-024: has FK from job_id to cron_jobs(id) with ON DELETE CASCADE', () => {
    // When a job is deleted, all its run history should be deleted
    expect(upSql).toMatch(/FOREIGN KEY\s*\(\s*job_id\s*\)\s*REFERENCES\s+cron_jobs\s*\(\s*id\s*\)/i)
    // Runs should cascade -- no point keeping orphan run records
    expect(upSql).toMatch(/REFERENCES\s+cron_jobs\s*\(\s*id\s*\)\s*ON DELETE CASCADE/i)
  })

  it('MIG-0015-025: has status column with CHECK constraint', () => {
    const runsBlock = extractTableBlock(upSql, 'cron_runs')
    expect(runsBlock).toMatch(/status\s+TEXT\s+NOT NULL/)
    // Valid values: ok, error, skipped, timeout, running
    expect(runsBlock).toMatch(/CHECK\s*\(\s*status\s+IN\s*\(/i)
  })

  it('MIG-0015-026: has started_at column (NOT NULL)', () => {
    const runsBlock = extractTableBlock(upSql, 'cron_runs')
    expect(runsBlock).toMatch(/started_at\s+TEXT\s+NOT NULL/)
  })

  it('MIG-0015-027: has completed_at column (nullable)', () => {
    const runsBlock = extractTableBlock(upSql, 'cron_runs')
    expect(runsBlock).toMatch(/completed_at\s+TEXT/)
  })

  it('MIG-0015-028: has duration_ms column (nullable INTEGER)', () => {
    const runsBlock = extractTableBlock(upSql, 'cron_runs')
    expect(runsBlock).toMatch(/duration_ms\s+INTEGER/)
  })

  it('MIG-0015-029: has sdk_session_id column (nullable TEXT)', () => {
    const runsBlock = extractTableBlock(upSql, 'cron_runs')
    expect(runsBlock).toMatch(/sdk_session_id\s+TEXT/)
  })

  it('MIG-0015-030: has error column (nullable TEXT)', () => {
    const runsBlock = extractTableBlock(upSql, 'cron_runs')
    expect(runsBlock).toMatch(/error\s+TEXT/)
  })

  it('MIG-0015-031: has summary column (nullable TEXT)', () => {
    const runsBlock = extractTableBlock(upSql, 'cron_runs')
    expect(runsBlock).toMatch(/summary\s+TEXT/)
  })
})

// =============================================================================
// Indexes
// =============================================================================

describe('Migration 0015: Indexes', () => {
  // -- cron_jobs indexes (4) --

  it('MIG-0015-040: creates index on cron_jobs(project_id)', () => {
    expect(upSql).toMatch(/CREATE\s+INDEX\s+IF NOT EXISTS\s+idx_cron_jobs_project/i)
    expect(upSql).toMatch(/idx_cron_jobs_project\s+ON\s+cron_jobs\s*\(\s*project_id\s*\)/i)
  })

  it('MIG-0015-041: creates index on cron_jobs(area_id)', () => {
    expect(upSql).toMatch(/CREATE\s+INDEX\s+IF NOT EXISTS\s+idx_cron_jobs_area/i)
    expect(upSql).toMatch(/idx_cron_jobs_area\s+ON\s+cron_jobs\s*\(\s*area_id\s*\)/i)
  })

  it('MIG-0015-042: creates index on cron_jobs(enabled)', () => {
    expect(upSql).toMatch(/CREATE\s+INDEX\s+IF NOT EXISTS\s+idx_cron_jobs_enabled/i)
    expect(upSql).toMatch(/idx_cron_jobs_enabled\s+ON\s+cron_jobs\s*\(\s*enabled\s*\)/i)
  })

  it('MIG-0015-043: creates index on cron_jobs(next_run_at)', () => {
    expect(upSql).toMatch(/CREATE\s+INDEX\s+IF NOT EXISTS\s+idx_cron_jobs_next_run/i)
    expect(upSql).toMatch(/idx_cron_jobs_next_run\s+ON\s+cron_jobs\s*\(\s*next_run_at\s*\)/i)
  })

  // -- cron_runs indexes (3) --

  it('MIG-0015-044: creates index on cron_runs(job_id)', () => {
    expect(upSql).toMatch(/CREATE\s+INDEX\s+IF NOT EXISTS\s+idx_cron_runs_job/i)
    expect(upSql).toMatch(/idx_cron_runs_job\s+ON\s+cron_runs\s*\(\s*job_id\s*\)/i)
  })

  it('MIG-0015-045: creates index on cron_runs(status)', () => {
    expect(upSql).toMatch(/CREATE\s+INDEX\s+IF NOT EXISTS\s+idx_cron_runs_status/i)
    expect(upSql).toMatch(/idx_cron_runs_status\s+ON\s+cron_runs\s*\(\s*status\s*\)/i)
  })

  it('MIG-0015-046: creates index on cron_runs(started_at)', () => {
    expect(upSql).toMatch(/CREATE\s+INDEX\s+IF NOT EXISTS\s+idx_cron_runs_started/i)
    expect(upSql).toMatch(/idx_cron_runs_started\s+ON\s+cron_runs\s*\(\s*started_at\s*\)/i)
  })
})

// =============================================================================
// Schema Version
// =============================================================================

describe('Migration 0015: Schema version', () => {
  it('MIG-0015-050: records version 15 in schema_migrations', () => {
    expect(upSql).toMatch(/INSERT\s+(OR IGNORE\s+)?INTO\s+schema_migrations/i)
    expect(upSql).toContain('15')
  })
})

// =============================================================================
// Helpers
// =============================================================================

/**
 * Extracts the CREATE TABLE block for a given table name from the full SQL.
 * Returns the text from CREATE TABLE through the closing );
 *
 * Uses paren-depth counting to handle nested parentheses in CHECK constraints,
 * FOREIGN KEY references, etc.
 */
function extractTableBlock(sql: string, tableName: string): string {
  const startRegex = new RegExp(
    `CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${tableName}\\s*\\(`,
    'is'
  )
  const startMatch = sql.match(startRegex)
  if (!startMatch || startMatch.index === undefined) return ''

  const openParenIdx = startMatch.index + startMatch[0].length - 1
  let depth = 1
  let i = openParenIdx + 1
  while (i < sql.length && depth > 0) {
    if (sql[i] === '(') depth++
    else if (sql[i] === ')') depth--
    i++
  }
  return sql.slice(startMatch.index, i)
}
