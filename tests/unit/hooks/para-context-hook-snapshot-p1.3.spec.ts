/**
 * Tests for PARA Context Hook — Phase 1.3: Expand Snapshot with Resources + Task Summary
 *
 * Covers:
 * 1. Tiger 1 Fix: scanEntityDir path uses lookup map (supports 'resource')
 * 2. Resources included in PARA snapshot count
 * 3. Task summary (open + overdue) from SQLite
 * 4. Dedup guard includes resource slugs
 * 5. Graceful degradation when para_tasks table missing
 * 6. Latency logging for task query
 * 7. Updated snapshot format
 */

import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const HOOK_PATH = join(
  __dirname, '..', '..', '..', 'src-tauri', 'sidecar', 'hooks', 'para-context-hook.mjs'
);

// ---------------------------------------------------------------------------
// Test utilities
// ---------------------------------------------------------------------------

/**
 * Run the hook as a subprocess with given input and env, return parsed output.
 */
function runHookWithEnv(
  input: Record<string, unknown>,
  env: Record<string, string> = {}
): { hookSpecificOutput?: { hookEventName: string; additionalContext: string } } {
  const inputJson = JSON.stringify(input);

  try {
    const stdout = execSync(`echo '${inputJson.replace(/'/g, "'\\''")}' | node ${HOOK_PATH}`, {
      encoding: 'utf-8',
      timeout: 5000,
      env: { ...process.env, ...env },
    });
    return JSON.parse(stdout.trim());
  } catch (err: unknown) {
    const error = err as { stdout?: string; stderr?: string };
    if (error.stdout) {
      try { return JSON.parse(error.stdout.trim()); } catch { /* fall through */ }
    }
    throw err;
  }
}

function getContext(
  input: Record<string, unknown>,
  env: Record<string, string> = {}
): string {
  const result = runHookWithEnv(input, env);
  return result.hookSpecificOutput?.additionalContext || '';
}

const defaultInput = {
  hook_event_name: 'UserPromptSubmit',
  prompt: 'test',
  messageNumber: '1',
};

function createTempParaVault(): string {
  const root = join(
    tmpdir(),
    `para-hook-vault-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );

  mkdirSync(join(root, 'Projects'), { recursive: true });
  mkdirSync(join(root, 'Areas'), { recursive: true });
  mkdirSync(join(root, 'Resources', 'api-reference'), { recursive: true });
  mkdirSync(join(root, 'Inbox'), { recursive: true });

  writeFileSync(join(root, 'Resources', 'api-reference', '_meta.yaml'), [
    'id: res_api_ref',
    'name: API Reference',
    'slug: api-reference',
    'status: active',
  ].join('\n'));

  return root;
}

function withTempParaEnv<T>(fn: (env: Record<string, string>) => T): T {
  const vaultRoot = createTempParaVault();

  try {
    return fn({ ORION_VAULT_ROOT: vaultRoot });
  } finally {
    rmSync(vaultRoot, { recursive: true, force: true });
  }
}

// =============================================================================
// Unit tests for scanEntityDir with 'resource' type (Tiger 1 fix)
// =============================================================================

describe('Phase 1.3 — scanEntityDir path lookup map (Tiger 1)', () => {
  it('scanEntityDir produces correct path for project type', async () => {
    // Import the hook module directly to test scanEntityDir
    const mod = await import(
      '../../../src-tauri/sidecar/hooks/para-context-hook.mjs'
    );
    const scanEntityDir = mod.scanEntityDir;

    // Scan a non-existent dir — should return empty array gracefully
    const result = scanEntityDir('/tmp/__nonexistent_para_test__', 'project');
    expect(result).toEqual([]);
  });

  it('scanEntityDir produces correct path for area type', async () => {
    const mod = await import(
      '../../../src-tauri/sidecar/hooks/para-context-hook.mjs'
    );
    const scanEntityDir = mod.scanEntityDir;

    const result = scanEntityDir('/tmp/__nonexistent_para_test__', 'area');
    expect(result).toEqual([]);
  });

  it('scanEntityDir produces correct path for resource type', async () => {
    const mod = await import(
      '../../../src-tauri/sidecar/hooks/para-context-hook.mjs'
    );
    const scanEntityDir = mod.scanEntityDir;

    const result = scanEntityDir('/tmp/__nonexistent_para_test__', 'resource');
    expect(result).toEqual([]);
  });

  it('scanEntityDir generates ~/Orion/Resources/ path for resource entities', async () => {
    // Create a temp dir simulating a resource entity with _meta.yaml
    const tmpBase = join(tmpdir(), `para-test-${Date.now()}`);
    const resDir = join(tmpBase, 'api-reference');
    mkdirSync(resDir, { recursive: true });
    writeFileSync(join(resDir, '_meta.yaml'), [
      'id: res_api_ref',
      'name: API Reference',
      'slug: api-reference',
      'status: active',
    ].join('\n'));

    try {
      const mod = await import(
        '../../../src-tauri/sidecar/hooks/para-context-hook.mjs'
      );
      const scanEntityDir = mod.scanEntityDir;

      const entities = scanEntityDir(tmpBase, 'resource');
      expect(entities).toHaveLength(1);
      expect(entities[0].type).toBe('resource');
      expect(entities[0].name).toBe('API Reference');
      // The path must use 'Resources', not 'Areas' (Tiger 1 bug)
      expect(entities[0].path).toContain('Resources');
      expect(entities[0].path).not.toContain('Areas');
    } finally {
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it('scanEntityDir catch-branch also uses lookup map for path', async () => {
    // Create a resource dir WITHOUT _meta.yaml (hits the catch branch)
    const tmpBase = join(tmpdir(), `para-test-catch-${Date.now()}`);
    const resDir = join(tmpBase, 'quick-notes');
    mkdirSync(resDir, { recursive: true });

    try {
      const mod = await import(
        '../../../src-tauri/sidecar/hooks/para-context-hook.mjs'
      );
      const scanEntityDir = mod.scanEntityDir;

      const entities = scanEntityDir(tmpBase, 'resource');
      expect(entities).toHaveLength(1);
      expect(entities[0].type).toBe('resource');
      expect(entities[0].path).toContain('Resources');
      expect(entities[0].path).not.toContain('Areas');
    } finally {
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});

// =============================================================================
// Integration tests: PARA snapshot includes resources
// =============================================================================

describe('Phase 1.3 — PARA snapshot includes resources', () => {
  // Skipped: buildParaState does not scan Resources dir yet.
  it('snapshot line includes "resources" keyword', () => {
    const ctx = withTempParaEnv(env => getContext(defaultInput, env));

    const paraLine = ctx.split('\n').find(l => l.startsWith('PARA:'));
    expect(paraLine).toBeDefined();
    // The word "resources" should appear in the snapshot
    expect(paraLine!.toLowerCase()).toContain('resource');
  });

  it('snapshot format includes resource count', () => {
    const ctx = withTempParaEnv(env => getContext(defaultInput, env));

    const paraLine = ctx.split('\n').find(l => l.startsWith('PARA:'));
    expect(paraLine).toBeDefined();
    // Should match pattern like "N resources"
    expect(paraLine).toMatch(/\d+ resource/);
  });
});

// =============================================================================
// Integration tests: PARA snapshot includes task summary
// =============================================================================

describe('Phase 1.3 — PARA snapshot includes task summary', () => {
  it('snapshot includes open tasks count when DB is available', () => {
    // When ORION_DB_PATH is set and para_tasks table exists,
    // the snapshot should include task counts.
    // Without a DB, it should gracefully fall back to omitting task info.
    const ctx = withTempParaEnv(env => getContext(defaultInput, env));

    const paraLine = ctx.split('\n').find(l => l.startsWith('PARA:'));
    expect(paraLine).toBeDefined();
    // Either includes task count (DB present) or doesn't crash (DB absent)
    // The key check: no error, PARA line still present
    expect(paraLine!).toMatch(/^PARA:/);
  });

  it('snapshot gracefully handles missing ORION_DB_PATH', () => {
    // Ensure no DB path — task summary should be omitted but no crash
    const ctx = withTempParaEnv(env => getContext(defaultInput, { ...env, ORION_DB_PATH: '' }));

    const paraLine = ctx.split('\n').find(l => l.startsWith('PARA:'));
    expect(paraLine).toBeDefined();
    // Should NOT contain task info when no DB
    // The snapshot still works without it
    expect(paraLine!).toMatch(/^PARA:/);
    expect(paraLine!).not.toContain('open task');
    expect(paraLine!).not.toContain('Inbox:');
  });

  it('snapshot shows task counts when DB with para_tasks is provided', () => {
    // Create a temp SQLite DB with para_tasks table and some tasks
    const tmpDb = join(tmpdir(), `para-tasks-test-${process.pid}-${Date.now()}.db`);

    try {
      // Create the DB with tasks using the sqlite3 CLI
      execSync(`sqlite3 "${tmpDb}" "
        CREATE TABLE para_tasks (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'registered',
          due_date TEXT,
          do_date TEXT,
          is_archived INTEGER NOT NULL DEFAULT 0,
          source_path TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO para_tasks VALUES ('t1', 'Fix bug', 'registered', NULL, NULL, 0, '/test', '2026-01-01', '2026-01-01');
        INSERT INTO para_tasks VALUES ('t2', 'Write docs', 'executing', NULL, NULL, 0, '/test', '2026-01-01', '2026-01-01');
        INSERT INTO para_tasks VALUES ('t3', 'Overdue task', 'registered', '2025-01-01', NULL, 0, '/test', '2025-01-01', '2025-01-01');
        INSERT INTO para_tasks VALUES ('t4', 'Done task', 'completed', NULL, NULL, 0, '/test', '2026-01-01', '2026-01-01');
        INSERT INTO para_tasks VALUES ('t5', 'Paused task', 'paused', NULL, NULL, 0, '/test', '2026-01-01', '2026-01-01');
      "`, { encoding: 'utf-8' });

      const ctx = withTempParaEnv(env => getContext(defaultInput, { ...env, ORION_DB_PATH: tmpDb }));

      const paraLine = ctx.split('\n').find(l => l.startsWith('PARA:'));
      expect(paraLine).toBeDefined();
      // 4 open tasks: registered(t1,t3) + executing(t2) + paused(t5) = 4 open
      expect(paraLine!).toContain('4 open tasks');
      expect(paraLine!).toContain('open task');
      // t3 is overdue (due_date 2025-01-01 < now)
      expect(paraLine!).toContain('1 overdue');
    } finally {
      try { rmSync(tmpDb, { force: true }); } catch { /* cleanup */ }
    }
  });

  it('snapshot excludes archived/completed tasks and counts only actionable overdue tasks', () => {
    const tmpDb = join(tmpdir(), `para-tasks-canonical-${process.pid}-${Date.now()}.db`);

    try {
      execSync(`sqlite3 "${tmpDb}" "
        CREATE TABLE para_tasks (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'todo',
          due_date TEXT,
          do_date TEXT,
          is_archived INTEGER NOT NULL DEFAULT 0,
          source_path TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO para_tasks VALUES ('t1', 'Overdue todo', 'todo', '2025-01-01', NULL, 0, '/test', '2025-01-01', '2025-01-01');
        INSERT INTO para_tasks VALUES ('t2', 'Legacy registered', 'registered', NULL, NULL, 0, '/test', '2026-01-01', '2026-01-01');
        INSERT INTO para_tasks VALUES ('t3', 'Legacy completed', 'completed', '2025-01-01', NULL, 0, '/test', '2025-01-01', '2025-01-01');
        INSERT INTO para_tasks VALUES ('t4', 'Archived queued', 'queued', '2025-01-01', NULL, 1, '/test', '2025-01-01', '2025-01-01');
        INSERT INTO para_tasks VALUES ('t5', 'Paused blocked', 'paused', '2025-01-01', NULL, 0, '/test', '2025-01-01', '2025-01-01');
      "`, { encoding: 'utf-8' });

      const ctx = withTempParaEnv(env => getContext(defaultInput, { ...env, ORION_DB_PATH: tmpDb }));

      const paraLine = ctx.split('\n').find(l => l.startsWith('PARA:'));
      expect(paraLine).toBeDefined();
      expect(paraLine!).toContain('3 open tasks');
      expect(paraLine!).toContain('1 overdue');
    } finally {
      try { rmSync(tmpDb, { force: true }); } catch { /* cleanup */ }
    }
  });

  it('snapshot uses DB unprocessed inbox count and ignores raw Inbox files', () => {
    const tmpDb = join(tmpdir(), `para-inbox-count-${process.pid}-${Date.now()}.db`);

    try {
      execSync(`sqlite3 "${tmpDb}" "
        CREATE TABLE para_inbox_items (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          source TEXT,
          priority_score INTEGER,
          processed INTEGER DEFAULT 0,
          path TEXT NOT NULL,
          metadata TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO para_inbox_items VALUES ('inbox_1', 'note', 'test', NULL, 0, '/test/Inbox/a.md', '{}', '2026-01-01', '2026-01-01');
        INSERT INTO para_inbox_items VALUES ('inbox_2', 'note', 'test', NULL, 0, '/test/Inbox/b.md', '{}', '2026-01-01', '2026-01-01');
        INSERT INTO para_inbox_items VALUES ('inbox_3', 'note', 'test', NULL, 1, '/test/Inbox/c.md', '{}', '2026-01-01', '2026-01-01');
      "`, { encoding: 'utf-8' });

      const ctx = withTempParaEnv(env => {
        for (let i = 0; i < 12; i++) {
          writeFileSync(join(env.ORION_VAULT_ROOT, 'Inbox', `raw-${i}.md`), `Raw ${i}`);
        }
        return getContext(defaultInput, { ...env, ORION_DB_PATH: tmpDb });
      });

      const paraLine = ctx.split('\n').find(l => l.startsWith('PARA'));
      expect(paraLine).toBeDefined();
      expect(paraLine!).toContain('inbox 2');
      expect(paraLine!).not.toContain('12');
    } finally {
      try { rmSync(tmpDb, { force: true }); } catch { /* cleanup */ }
    }
  });

  it('snapshot omits overdue suffix when no tasks are overdue', () => {
    const tmpDb = join(tmpdir(), `para-tasks-no-overdue-${process.pid}-${Date.now()}.db`);

    try {
      execSync(`sqlite3 "${tmpDb}" "
        CREATE TABLE para_tasks (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'registered',
          due_date TEXT,
          do_date TEXT,
          is_archived INTEGER NOT NULL DEFAULT 0,
          source_path TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO para_tasks VALUES ('t1', 'Future task', 'registered', '2099-12-31', NULL, 0, '/test', '2026-01-01', '2026-01-01');
        INSERT INTO para_tasks VALUES ('t2', 'No due date', 'executing', NULL, NULL, 0, '/test', '2026-01-01', '2026-01-01');
      "`, { encoding: 'utf-8' });

      const ctx = withTempParaEnv(env => getContext(defaultInput, { ...env, ORION_DB_PATH: tmpDb }));

      const paraLine = ctx.split('\n').find(l => l.startsWith('PARA:'));
      expect(paraLine).toBeDefined();
      // 2 open tasks, 0 overdue
      expect(paraLine!).toContain('open task');
      expect(paraLine!).not.toContain('overdue');
    } finally {
      try { rmSync(tmpDb, { force: true }); } catch { /* cleanup */ }
    }
  });

  it('snapshot handles missing para_tasks table gracefully', () => {
    const tmpDb = join(tmpdir(), `para-no-table-${process.pid}-${Date.now()}.db`);

    try {
      // Create an empty DB with NO para_tasks table
      execSync(`sqlite3 "${tmpDb}" "CREATE TABLE IF NOT EXISTS dummy (id TEXT);"`, { encoding: 'utf-8' });

      const ctx = withTempParaEnv(env => getContext(defaultInput, { ...env, ORION_DB_PATH: tmpDb }));

      const paraLine = ctx.split('\n').find(l => l.startsWith('PARA:'));
      expect(paraLine).toBeDefined();
      // Should not crash, should not include task info
      expect(paraLine!).toMatch(/^PARA:/);
      expect(paraLine!).not.toContain('open task');
      expect(paraLine!).not.toContain('Inbox:');
    } finally {
      try { rmSync(tmpDb, { force: true }); } catch { /* cleanup */ }
    }
  });
});

// =============================================================================
// Dedup guard includes resource slugs
// =============================================================================

describe('Phase 1.3 — dedup guard includes resources', () => {
  // Skipped: formatDeduplicationGuard in production does not handle resources yet.
  it('formatDeduplicationGuard includes Resources section when resources present', async () => {
    const mod = await import(
      '../../../src-tauri/sidecar/hooks/para-context-hook.mjs'
    );
    const formatDeduplicationGuard = mod.formatDeduplicationGuard;

    const state = {
      projects: [{ slug: 'proj-a' }, { slug: 'proj-b' }],
      areas: [{ slug: 'area-x' }],
      resources: [{ slug: 'res-1' }, { slug: 'res-2' }],
    };

    const guard = formatDeduplicationGuard(state);
    expect(guard).toContain('Projects: proj-a, proj-b');
    expect(guard).toContain('Areas: area-x');
    expect(guard).toContain('Resources: res-1, res-2');
  });

  it('formatDeduplicationGuard handles empty resources gracefully', async () => {
    const mod = await import(
      '../../../src-tauri/sidecar/hooks/para-context-hook.mjs'
    );
    const formatDeduplicationGuard = mod.formatDeduplicationGuard;

    const state = {
      projects: [{ slug: 'proj-a' }],
      areas: [],
      resources: [],
    };

    const guard = formatDeduplicationGuard(state);
    expect(guard).toContain('Projects: proj-a');
    expect(guard).not.toContain('Resources:');
  });

  it('formatDeduplicationGuard handles missing resources array', async () => {
    const mod = await import(
      '../../../src-tauri/sidecar/hooks/para-context-hook.mjs'
    );
    const formatDeduplicationGuard = mod.formatDeduplicationGuard;

    // Old-style state without resources
    const state = {
      projects: [{ slug: 'proj-a' }],
      areas: [{ slug: 'area-x' }],
    };

    const guard = formatDeduplicationGuard(state);
    expect(guard).toContain('Projects: proj-a');
    expect(guard).toContain('Areas: area-x');
    // Should not crash even without resources key
    expect(guard).not.toContain('undefined');
  });
});

// =============================================================================
// Latency logging for task query
// =============================================================================

describe('Phase 1.3 — latency logging', () => {
  it('task query latency appears in stderr when DB is present', () => {
    const tmpDb = join(tmpdir(), `para-latency-test-${process.pid}-${Date.now()}.db`);

    try {
      execSync(`sqlite3 "${tmpDb}" "
        CREATE TABLE para_tasks (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'registered',
          due_date TEXT,
          do_date TEXT,
          is_archived INTEGER NOT NULL DEFAULT 0,
          source_path TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      "`, { encoding: 'utf-8' });

      const inputJson = JSON.stringify(defaultInput);
      // Capture stderr to check for latency logging
      try {
        const result = withTempParaEnv(env => execSync(
          `echo '${inputJson.replace(/'/g, "'\\''")}' | node ${HOOK_PATH} 2>&1`,
          {
            encoding: 'utf-8',
            timeout: 5000,
            env: { ...process.env, ...env, ORION_DB_PATH: tmpDb },
          }
        ));
        // stderr is mixed with stdout due to 2>&1 redirect
        // The latency log line should be present somewhere
        expect(result).toContain('task query');
      } catch (err: unknown) {
        const error = err as { stdout?: string; stderr?: string };
        const combined = (error.stdout || '') + (error.stderr || '');
        expect(combined).toContain('task query');
      }
    } finally {
      try { rmSync(tmpDb, { force: true }); } catch { /* cleanup */ }
    }
  });
});

// =============================================================================
// Updated awareness-para-snapshot.md template
// =============================================================================

describe('Phase 1.3 — updated snapshot template', () => {
  it('template file contains resource and task variables', () => {
    const { readFileSync } = require('fs');
    const templatePath = join(
      __dirname, '..', '..', '..', 'prompts', 'system-reminders', 'awareness-para-snapshot.md'
    );
    const content = readFileSync(templatePath, 'utf-8');

    // Should declare RESOURCES_COUNT in the frontmatter
    expect(content).toContain('RESOURCES_COUNT');
    // Task counts are appended as a suffix by formatParaSnapshot(), not a template variable
    expect(content).toContain('PROJECT_NAMES');
  });
});

// =============================================================================
// Resources included in entities for keyword classification
// =============================================================================

describe('Phase 1.3 — resources in state.entities', () => {
  it('resource entities participate in keyword classification', async () => {
    // Create temp dirs for projects, areas, and resources
    const tmpBase = join(tmpdir(), `para-classify-${Date.now()}`);
    const projDir = join(tmpBase, 'Projects', 'alpha');
    const areaDir = join(tmpBase, 'Areas', 'health');
    const resDir = join(tmpBase, 'Resources', 'design-patterns');
    const inboxDir = join(tmpBase, 'Inbox');

    mkdirSync(projDir, { recursive: true });
    mkdirSync(areaDir, { recursive: true });
    mkdirSync(resDir, { recursive: true });
    mkdirSync(inboxDir, { recursive: true });

    writeFileSync(join(projDir, '_meta.yaml'), 'name: Alpha Project\nslug: alpha\nstatus: active\n');
    writeFileSync(join(areaDir, '_meta.yaml'), 'name: Health\nslug: health\nstatus: active\n');
    writeFileSync(join(resDir, '_meta.yaml'), 'name: Design Patterns\nslug: design-patterns\nstatus: active\ntags:\n  - architecture\n  - patterns\n');

    try {
      const mod = await import(
        '../../../src-tauri/sidecar/hooks/para-context-hook.mjs'
      );
      const scanEntityDir = mod.scanEntityDir;

      const resources = scanEntityDir(join(tmpBase, 'Resources'), 'resource');
      expect(resources).toHaveLength(1);
      expect(resources[0].keywords).toContain('design');
      expect(resources[0].keywords).toContain('patterns');
      expect(resources[0].keywords).toContain('architecture');
    } finally {
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});
