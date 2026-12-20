/**
 * Tests for Migration 0029: PARA Entity Enrichment (Phase 2+3)
 *
 * Promotes fields from metadata JSON to first-class columns on
 * para_projects, para_areas, and para_resources.
 *
 * Verifies migration constants and apply function exist in runner.ts.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const RUNNER_PATH = path.resolve(__dirname, '../../../../src/db/migrations/runner.ts');

describe('Migration 0029: PARA Entity Enrichment', () => {
  let runnerContent: string;

  beforeAll(() => {
    runnerContent = fs.readFileSync(RUNNER_PATH, 'utf-8');
  });

  // ---------- Projects: 7 ALTER TABLE statements ----------

  it('adds description column to para_projects', () => {
    expect(runnerContent).toContain('ALTER TABLE para_projects ADD COLUMN description TEXT');
  });

  it('adds tags column to para_projects', () => {
    expect(runnerContent).toContain('ALTER TABLE para_projects ADD COLUMN tags TEXT');
  });

  it('adds owner column to para_projects', () => {
    expect(runnerContent).toContain('ALTER TABLE para_projects ADD COLUMN owner TEXT');
  });

  it('adds goal column to para_projects', () => {
    expect(runnerContent).toContain('ALTER TABLE para_projects ADD COLUMN goal TEXT');
  });

  it('adds start_date column to para_projects', () => {
    expect(runnerContent).toContain('ALTER TABLE para_projects ADD COLUMN start_date TEXT');
  });

  it('adds estimated_completion column to para_projects', () => {
    expect(runnerContent).toContain('ALTER TABLE para_projects ADD COLUMN estimated_completion TEXT');
  });

  it('adds progress column to para_projects', () => {
    expect(runnerContent).toContain('ALTER TABLE para_projects ADD COLUMN progress INTEGER');
  });

  // ---------- Areas: 4 ALTER TABLE statements ----------

  it('adds description column to para_areas', () => {
    expect(runnerContent).toContain('ALTER TABLE para_areas ADD COLUMN description TEXT');
  });

  it('adds tags column to para_areas', () => {
    expect(runnerContent).toContain('ALTER TABLE para_areas ADD COLUMN tags TEXT');
  });

  it('adds responsibility column to para_areas', () => {
    expect(runnerContent).toContain('ALTER TABLE para_areas ADD COLUMN responsibility TEXT');
  });

  it('adds goals column to para_areas', () => {
    expect(runnerContent).toContain('ALTER TABLE para_areas ADD COLUMN goals TEXT');
  });

  // ---------- Resources: 4 ALTER TABLE statements ----------

  it('adds description column to para_resources', () => {
    expect(runnerContent).toContain('ALTER TABLE para_resources ADD COLUMN description TEXT');
  });

  it('adds tags column to para_resources', () => {
    expect(runnerContent).toContain('ALTER TABLE para_resources ADD COLUMN tags TEXT');
  });

  it('adds type column to para_resources', () => {
    expect(runnerContent).toContain('ALTER TABLE para_resources ADD COLUMN type TEXT');
  });

  it('adds source_url column to para_resources', () => {
    expect(runnerContent).toContain('ALTER TABLE para_resources ADD COLUMN source_url TEXT');
  });

  // ---------- Indexes ----------

  it('creates idx_para_projects_owner index', () => {
    expect(runnerContent).toContain('idx_para_projects_owner');
  });

  it('creates idx_para_resources_type index', () => {
    expect(runnerContent).toContain('idx_para_resources_type');
  });

  // ---------- Function wiring ----------

  it('defines applyMigration0029 function', () => {
    expect(runnerContent).toContain('applyMigration0029');
  });

  it('calls applyMigration0029 in applyMigrations function', () => {
    const applyMigrationsBody = runnerContent.slice(
      runnerContent.indexOf('export async function applyMigrations')
    );
    expect(applyMigrationsBody).toContain('applyMigration0029');
  });

  it('stamps version 29 in schema_migrations', () => {
    expect(runnerContent).toContain('VALUES (29');
  });

  it('uses idempotent try/catch for ALTER statements (column may already exist)', () => {
    // The pattern wraps ALTER statements in try/catch for idempotent re-runs
    const section = runnerContent.slice(
      runnerContent.indexOf('applyMigration0029'),
      runnerContent.indexOf('applyMigration0029') + 2000
    );
    expect(section).toContain('try');
    expect(section).toContain('catch');
  });
});
