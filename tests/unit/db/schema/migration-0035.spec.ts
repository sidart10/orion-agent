/**
 * Tests for Migration 0035: Normalize source_path (strip /tasks.yaml suffix)
 *
 * After the YAML task migration, some source_path values in para_tasks still
 * have a /tasks.yaml suffix (legacy format). This migration strips that suffix
 * so all paths are plain entity directories.
 *
 * Also verifies the dual-format handling in task-prompt-generator.mjs has been
 * removed since the migration normalizes the data at the source.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const RUNNER_PATH = path.resolve(__dirname, '../../../../src/db/migrations/runner.ts');
const TASK_PROMPT_GEN_PATH = path.resolve(
  __dirname,
  '../../../../src-tauri/sidecar/query/task-prompt-generator.mjs'
);
const TASK_INVOKE_PATH = path.resolve(
  __dirname,
  '../../../../src-tauri/src/sidecar/registry/task_invoke.rs'
);

describe('Migration 0035: Normalize source_path', () => {
  let runnerContent: string;

  beforeAll(() => {
    runnerContent = fs.readFileSync(RUNNER_PATH, 'utf-8');
  });

  // ---------- Migration SQL ----------

  it('UPDATE strips /tasks.yaml suffix from source_path', () => {
    expect(runnerContent).toContain(
      "SET source_path = REPLACE(source_path, '/tasks.yaml', '')"
    );
  });

  it('only targets rows with /tasks.yaml in the path', () => {
    expect(runnerContent).toContain("WHERE source_path LIKE '%/%/tasks.yaml'");
  });

  // ---------- Function wiring ----------

  it('defines applyMigration0035 function', () => {
    expect(runnerContent).toContain('applyMigration0035');
  });

  it('calls applyMigration0035 in applyMigrations function', () => {
    const applyMigrationsBody = runnerContent.slice(
      runnerContent.indexOf('export async function applyMigrations')
    );
    expect(applyMigrationsBody).toContain('applyMigration0035');
  });

  it('stamps version 35 in schema_migrations', () => {
    expect(runnerContent).toContain('VALUES (35');
  });

  // ---------- Dual-format cleanup ----------

  it('task-prompt-generator no longer has tasks.yaml dual-format handling', () => {
    const genContent = fs.readFileSync(TASK_PROMPT_GEN_PATH, 'utf-8');
    expect(genContent).not.toContain("endsWith('/tasks.yaml')");
    expect(genContent).not.toContain("endsWith('\\\\tasks.yaml')");
  });

  it('task-prompt-generator no longer imports dirname', () => {
    const genContent = fs.readFileSync(TASK_PROMPT_GEN_PATH, 'utf-8');
    // dirname should not appear in the import line
    expect(genContent).not.toMatch(/import\s*\{[^}]*dirname[^}]*\}\s*from\s*'node:path'/);
  });

  it('task_invoke.rs has updated comment (no legacy reference)', () => {
    const rustContent = fs.readFileSync(TASK_INVOKE_PATH, 'utf-8');
    expect(rustContent).not.toContain('legacy source_path (entity_dir/tasks.yaml)');
    expect(rustContent).toContain('LIKE pattern for seq computation');
  });
});
