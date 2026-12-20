/**
 * Tests for Migration 0026: para_tasks table
 *
 * Phase 0: Command Center Task Infrastructure
 *
 * Verifies migration constants and apply function exist in runner.ts.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const RUNNER_PATH = path.resolve(__dirname, '../../../../src/db/migrations/runner.ts');

describe('Migration 0026: para_tasks', () => {
  let runnerContent: string;

  beforeAll(() => {
    runnerContent = fs.readFileSync(RUNNER_PATH, 'utf-8');
  });

  it('has migration SQL constant for CREATE TABLE para_tasks', () => {
    expect(runnerContent).toContain('CREATE TABLE IF NOT EXISTS para_tasks');
  });

  it('creates all 19 columns in the table DDL', () => {
    const columns = [
      'id',
      'title',
      'status',
      'priority',
      'due_date',
      'do_date',
      'assignee',
      'blocked_by',
      'project_id',
      'area_id',
      'parent_id',
      'url',
      'notes',
      'tags',
      'is_archived',
      'source_path',
      'created_at',
      'updated_at',
      'completed_at',
    ];
    for (const col of columns) {
      expect(runnerContent).toContain(col);
    }
  });

  it('creates 8 indexes', () => {
    const indexes = [
      'idx_para_tasks_status',
      'idx_para_tasks_project',
      'idx_para_tasks_area',
      'idx_para_tasks_due',
      'idx_para_tasks_do',
      'idx_para_tasks_parent',
      'idx_para_tasks_source',
      'idx_para_tasks_archived',
    ];
    for (const idx of indexes) {
      expect(runnerContent).toContain(idx);
    }
  });

  it('defines applyMigration0026 function', () => {
    expect(runnerContent).toContain('applyMigration0026');
  });

  it('calls applyMigration0026 in applyMigrations function', () => {
    // Find the applyMigrations function body and check it calls 0026
    const applyMigrationsBody = runnerContent.slice(
      runnerContent.indexOf('export async function applyMigrations')
    );
    expect(applyMigrationsBody).toContain('applyMigration0026');
  });

  it('stamps version 26 in schema_migrations', () => {
    expect(runnerContent).toContain('VALUES (26');
  });
});
