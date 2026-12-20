/**
 * CCW Session Manager Service Tests
 *
 * Tests for ccw/services/session-manager.mjs — the vault-aware port
 * of CCW's original session-manager.ts tool (~1000 LOC).
 *
 * Exports: sessionManager(params, deps) -> { success, result|error }
 * Operations: init, list, read, write, update, archive, mkdir, delete, stats
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let sessionManager: (params: any, deps: any) => any;

let TEST_DIR: string;
let VAULT_ROOT: string;
let PROJECT_PATH: string;

vi.mock('../../../../src-tauri/sidecar/lib/paths.mjs', () => ({
  getOrionHome: () => VAULT_ROOT,
  requireVaultRoot: () => VAULT_ROOT,
}));

function makeDeps(overrides: Record<string, any> = {}) {
  return {
    projectPath: PROJECT_PATH,
    ...overrides,
  };
}

beforeEach(async () => {
  TEST_DIR = join(
    tmpdir(),
    `ccw-sm-svc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
  VAULT_ROOT = join(TEST_DIR, 'vault');
  PROJECT_PATH = join(TEST_DIR, 'project');
  mkdirSync(PROJECT_PATH, { recursive: true });
  mkdirSync(VAULT_ROOT, { recursive: true });

  const mod = await import(
    '../../../../src-tauri/sidecar/ccw/services/session-manager.mjs'
  );
  sessionManager = mod.sessionManager;
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ============================================================
// Module Shape
// ============================================================

describe('sessionManager module shape', () => {
  it('exports a sessionManager function', () => {
    expect(typeof sessionManager).toBe('function');
  });
});

// ============================================================
// Validation
// ============================================================

describe('validation', () => {
  it('rejects missing operation', () => {
    const result = sessionManager({}, makeDeps());
    expect(result.success).toBe(false);
    expect(result.error).toContain('operation');
  });

  it('rejects unknown operation', () => {
    const result = sessionManager({ operation: 'bogus' }, makeDeps());
    expect(result.success).toBe(false);
    expect(result.error).toContain('Unknown operation');
  });

  it('rejects invalid session_id format with path traversal', () => {
    const result = sessionManager(
      { operation: 'read', session_id: '../../../etc/passwd', content_type: 'session' },
      makeDeps()
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('Invalid session_id');
  });

  it('rejects session_id with shell injection characters', () => {
    const result = sessionManager(
      { operation: 'read', session_id: '$(rm -rf /)', content_type: 'session' },
      makeDeps()
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('Invalid session_id');
  });

  it('rejects session_id longer than 100 characters', () => {
    const longId = 'a'.repeat(101);
    const result = sessionManager(
      { operation: 'read', session_id: longId, content_type: 'session' },
      makeDeps()
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('session_id');
  });

  it('rejects path_params with traversal characters', () => {
    // First create a session so we reach the path_params validation
    sessionManager(
      { operation: 'init', session_id: 'WFS-traversal-test', metadata: { type: 'active' } },
      makeDeps()
    );

    const result = sessionManager(
      {
        operation: 'read',
        session_id: 'WFS-traversal-test',
        content_type: 'task',
        path_params: { task_id: '../../etc' },
      },
      makeDeps()
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('path traversal');
  });
});

// ============================================================
// Operation: init
// ============================================================

describe('operation: init', () => {
  it('creates a new active session with directory structure', () => {
    const result = sessionManager(
      {
        operation: 'init',
        session_id: 'WFS-test-2026-03-22',
        metadata: { project: 'test-project', type: 'active', description: 'Test' },
      },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.operation).toBe('init');
    expect(result.result.session_id).toBe('WFS-test-2026-03-22');
    expect(result.result.location).toBe('active');
    expect(result.result.directories_created).toContain('.task');
    expect(result.result.directories_created).toContain('.summaries');
    expect(result.result.directories_created).toContain('.process');
  });

  it('rejects init without session_id', () => {
    const result = sessionManager({ operation: 'init' }, makeDeps());
    expect(result.success).toBe(false);
    expect(result.error).toContain('session_id');
  });

  it('rejects init when session already exists', () => {
    sessionManager(
      {
        operation: 'init',
        session_id: 'WFS-dup-test',
        metadata: { type: 'active' },
      },
      makeDeps()
    );

    const result = sessionManager(
      {
        operation: 'init',
        session_id: 'WFS-dup-test',
        metadata: { type: 'active' },
      },
      makeDeps()
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('already exists');
  });

  it('creates lite-plan session with minimal structure', () => {
    const result = sessionManager(
      {
        operation: 'init',
        session_id: 'lite-plan-test',
        location: 'lite-plan',
        metadata: { type: 'lite-plan' },
      },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.location).toBe('lite-plan');
    // Lite sessions should NOT have .task, .summaries, .process
    expect(result.result.directories_created).toEqual([]);
  });

  it('creates lite-fix session from metadata type', () => {
    const result = sessionManager(
      {
        operation: 'init',
        session_id: 'lite-fix-test',
        metadata: { type: 'lite-fix' },
      },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.location).toBe('lite-fix');
  });

  it('writes session metadata file when metadata provided', () => {
    const result = sessionManager(
      {
        operation: 'init',
        session_id: 'WFS-meta-test',
        metadata: { project: 'meta-project', description: 'Has metadata' },
      },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.metadata).toBeDefined();
    expect(result.result.metadata.session_id).toBe('WFS-meta-test');
    expect(result.result.metadata.status).toBe('initialized');
    expect(result.result.metadata.created_at).toBeDefined();
  });
});

// ============================================================
// Operation: list
// ============================================================

describe('operation: list', () => {
  it('returns empty lists when no sessions exist', () => {
    const result = sessionManager({ operation: 'list' }, makeDeps());
    expect(result.success).toBe(true);
    expect(result.result.total).toBe(0);
  });

  it('lists active sessions with WFS prefix filter', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-active-1', metadata: { type: 'active' } },
      makeDeps()
    );
    sessionManager(
      { operation: 'init', session_id: 'WFS-active-2', metadata: { type: 'active' } },
      makeDeps()
    );

    const result = sessionManager(
      { operation: 'list', location: 'active' },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.active.length).toBe(2);
  });

  it('lists lite-plan sessions with no prefix filter', () => {
    sessionManager(
      {
        operation: 'init',
        session_id: 'my-lite-plan',
        location: 'lite-plan',
        metadata: { type: 'lite-plan' },
      },
      makeDeps()
    );

    const result = sessionManager(
      { operation: 'list', location: 'lite-plan' },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.litePlan.length).toBe(1);
  });

  it('lists all sessions across all locations', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-all-1', metadata: { type: 'active' } },
      makeDeps()
    );
    sessionManager(
      {
        operation: 'init',
        session_id: 'lite-all-1',
        location: 'lite-plan',
        metadata: { type: 'lite-plan' },
      },
      makeDeps()
    );

    const result = sessionManager(
      { operation: 'list', location: 'all' },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.total).toBe(2);
  });

  it('includes metadata when requested', () => {
    sessionManager(
      {
        operation: 'init',
        session_id: 'WFS-meta-list',
        metadata: { project: 'meta-proj', description: 'With meta' },
      },
      makeDeps()
    );

    const result = sessionManager(
      { operation: 'list', location: 'active', include_metadata: true },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.active.length).toBe(1);
    expect(result.result.active[0].metadata).toBeDefined();
    expect(result.result.active[0].metadata.project).toBe('meta-proj');
  });
});

// ============================================================
// Operation: read
// ============================================================

describe('operation: read', () => {
  it('reads session metadata JSON', () => {
    sessionManager(
      {
        operation: 'init',
        session_id: 'WFS-read-test',
        metadata: { project: 'read-proj' },
      },
      makeDeps()
    );

    const result = sessionManager(
      { operation: 'read', session_id: 'WFS-read-test', content_type: 'session' },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.content.session_id).toBe('WFS-read-test');
    expect(result.result.is_json).toBe(true);
  });

  it('rejects read without session_id', () => {
    const result = sessionManager(
      { operation: 'read', content_type: 'session' },
      makeDeps()
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('session_id');
  });

  it('rejects read without content_type', () => {
    const result = sessionManager(
      { operation: 'read', session_id: 'WFS-no-ct' },
      makeDeps()
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('content_type');
  });

  it('rejects read for non-existent session', () => {
    const result = sessionManager(
      { operation: 'read', session_id: 'WFS-nonexistent', content_type: 'session' },
      makeDeps()
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('not found');
  });

  it('auto-detects session location across directories', () => {
    // Create in lite-plan
    sessionManager(
      {
        operation: 'init',
        session_id: 'auto-detect-test',
        location: 'lite-plan',
        metadata: { type: 'lite-plan' },
      },
      makeDeps()
    );

    // Read without specifying location
    const result = sessionManager(
      { operation: 'read', session_id: 'auto-detect-test', content_type: 'session-metadata' },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.location).toBe('lite-plan');
  });
});

// ============================================================
// Operation: write
// ============================================================

describe('operation: write', () => {
  it('writes a plan file (markdown)', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-write-test', metadata: { type: 'active' } },
      makeDeps()
    );

    const result = sessionManager(
      {
        operation: 'write',
        session_id: 'WFS-write-test',
        content_type: 'plan',
        content: '# Implementation Plan\n\n## Phase 1\nDo stuff',
      },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.operation).toBe('write');
    expect(result.result.message).toContain('written');
  });

  it('writes a task JSON file', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-task-write', metadata: { type: 'active' } },
      makeDeps()
    );

    const taskData = { title: 'Task 1', status: 'pending', description: 'Do this' };
    const result = sessionManager(
      {
        operation: 'write',
        session_id: 'WFS-task-write',
        content_type: 'task',
        content: taskData,
        path_params: { task_id: 'T001' },
      },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.written_content).toEqual(taskData);
  });

  it('rejects write without content', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-no-content', metadata: { type: 'active' } },
      makeDeps()
    );

    const result = sessionManager(
      {
        operation: 'write',
        session_id: 'WFS-no-content',
        content_type: 'plan',
      },
      makeDeps()
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('content');
  });

  it('rejects write for non-existent session', () => {
    const result = sessionManager(
      {
        operation: 'write',
        session_id: 'WFS-ghost',
        content_type: 'plan',
        content: 'data',
      },
      makeDeps()
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('not found');
  });
});

// ============================================================
// Operation: update
// ============================================================

describe('operation: update', () => {
  it('shallow-merges into existing JSON file', () => {
    sessionManager(
      {
        operation: 'init',
        session_id: 'WFS-update-test',
        metadata: { project: 'update-proj', status: 'initialized' },
      },
      makeDeps()
    );

    const result = sessionManager(
      {
        operation: 'update',
        session_id: 'WFS-update-test',
        content_type: 'session',
        content: { status: 'in-progress', started_at: '2026-03-22T12:00:00Z' },
      },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.merged_data.status).toBe('in-progress');
    expect(result.result.merged_data.started_at).toBe('2026-03-22T12:00:00Z');
    // Original fields preserved
    expect(result.result.merged_data.session_id).toBe('WFS-update-test');
  });

  it('rejects update with non-object content', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-update-str', metadata: { type: 'active' } },
      makeDeps()
    );

    const result = sessionManager(
      {
        operation: 'update',
        session_id: 'WFS-update-str',
        content_type: 'session',
        content: 'not an object',
      },
      makeDeps()
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('object');
  });

  it('rejects update on non-JSON content type', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-update-md', metadata: { type: 'active' } },
      makeDeps()
    );

    const result = sessionManager(
      {
        operation: 'update',
        session_id: 'WFS-update-md',
        content_type: 'plan',
        content: { key: 'value' },
      },
      makeDeps()
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('JSON');
  });
});

// ============================================================
// Operation: archive
// ============================================================

describe('operation: archive', () => {
  it('moves active session to archive', () => {
    sessionManager(
      {
        operation: 'init',
        session_id: 'WFS-archive-test',
        metadata: { project: 'archive-proj' },
      },
      makeDeps()
    );

    const result = sessionManager(
      { operation: 'archive', session_id: 'WFS-archive-test' },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.status).toBe('archived');
    expect(result.result.session_id).toBe('WFS-archive-test');
  });

  it('returns already_archived for archived sessions', () => {
    sessionManager(
      {
        operation: 'init',
        session_id: 'WFS-already-arch',
        metadata: { project: 'arch-proj' },
      },
      makeDeps()
    );

    sessionManager(
      { operation: 'archive', session_id: 'WFS-already-arch' },
      makeDeps()
    );

    // Archive again
    const result = sessionManager(
      { operation: 'archive', session_id: 'WFS-already-arch' },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.status).toBe('already_archived');
  });

  it('rejects archiving lite sessions', () => {
    sessionManager(
      {
        operation: 'init',
        session_id: 'lite-no-archive',
        location: 'lite-plan',
        metadata: { type: 'lite-plan' },
      },
      makeDeps()
    );

    const result = sessionManager(
      { operation: 'archive', session_id: 'lite-no-archive' },
      makeDeps()
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('Lite sessions');
  });

  it('updates task statuses to completed on archive', () => {
    sessionManager(
      {
        operation: 'init',
        session_id: 'WFS-arch-tasks',
        metadata: { project: 'task-proj' },
      },
      makeDeps()
    );

    // Write a task
    sessionManager(
      {
        operation: 'write',
        session_id: 'WFS-arch-tasks',
        content_type: 'task',
        content: { title: 'Task', status: 'in_progress' },
        path_params: { task_id: 'T001' },
      },
      makeDeps()
    );

    // Archive
    sessionManager(
      { operation: 'archive', session_id: 'WFS-arch-tasks' },
      makeDeps()
    );

    // Read the archived task to verify status was updated
    const readResult = sessionManager(
      {
        operation: 'read',
        session_id: 'WFS-arch-tasks',
        content_type: 'task',
        path_params: { task_id: 'T001' },
      },
      makeDeps()
    );

    expect(readResult.success).toBe(true);
    expect(readResult.result.content.status).toBe('completed');
    expect(readResult.result.content.completed_at).toBeDefined();
  });
});

// ============================================================
// Operation: mkdir
// ============================================================

describe('operation: mkdir', () => {
  it('creates directories within a session', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-mkdir-test', metadata: { type: 'active' } },
      makeDeps()
    );

    const result = sessionManager(
      {
        operation: 'mkdir',
        session_id: 'WFS-mkdir-test',
        dirs: ['.chat', '.brainstorming', '.review'],
      },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.directories_created).toEqual(['.chat', '.brainstorming', '.review']);
  });

  it('rejects mkdir without dirs array', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-mkdir-no-dirs', metadata: { type: 'active' } },
      makeDeps()
    );

    const result = sessionManager(
      { operation: 'mkdir', session_id: 'WFS-mkdir-no-dirs' },
      makeDeps()
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('dirs');
  });
});

// ============================================================
// Operation: delete
// ============================================================

describe('operation: delete', () => {
  it('deletes a file within the session', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-del-test', metadata: { type: 'active' } },
      makeDeps()
    );

    // Write a file first
    sessionManager(
      {
        operation: 'write',
        session_id: 'WFS-del-test',
        content_type: 'plan',
        content: '# Plan',
      },
      makeDeps()
    );

    const result = sessionManager(
      {
        operation: 'delete',
        session_id: 'WFS-del-test',
        file_path: 'IMPL_PLAN.md',
      },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.deleted).toBe('IMPL_PLAN.md');
  });

  it('rejects delete with path traversal in file_path', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-del-traversal', metadata: { type: 'active' } },
      makeDeps()
    );

    const result = sessionManager(
      {
        operation: 'delete',
        session_id: 'WFS-del-traversal',
        file_path: '../../etc/passwd',
      },
      makeDeps()
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('path traversal');
  });

  it('rejects delete when file does not exist', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-del-missing', metadata: { type: 'active' } },
      makeDeps()
    );

    const result = sessionManager(
      {
        operation: 'delete',
        session_id: 'WFS-del-missing',
        file_path: 'nonexistent.md',
      },
      makeDeps()
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('not found');
  });
});

// ============================================================
// Operation: stats
// ============================================================

describe('operation: stats', () => {
  it('returns task statistics for a session', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-stats-test', metadata: { type: 'active' } },
      makeDeps()
    );

    // Write tasks with various statuses
    sessionManager({
      operation: 'write',
      session_id: 'WFS-stats-test',
      content_type: 'task',
      content: { title: 'T1', status: 'pending' },
      path_params: { task_id: 'T001' },
    }, makeDeps());

    sessionManager({
      operation: 'write',
      session_id: 'WFS-stats-test',
      content_type: 'task',
      content: { title: 'T2', status: 'completed' },
      path_params: { task_id: 'T002' },
    }, makeDeps());

    sessionManager({
      operation: 'write',
      session_id: 'WFS-stats-test',
      content_type: 'task',
      content: { title: 'T3', status: 'in_progress' },
      path_params: { task_id: 'T003' },
    }, makeDeps());

    const result = sessionManager(
      { operation: 'stats', session_id: 'WFS-stats-test' },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.tasks.total).toBe(3);
    expect(result.result.tasks.pending).toBe(1);
    expect(result.result.tasks.completed).toBe(1);
    expect(result.result.tasks.in_progress).toBe(1);
  });

  it('reports plan existence', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-stats-plan', metadata: { type: 'active' } },
      makeDeps()
    );

    // No plan yet
    let result = sessionManager(
      { operation: 'stats', session_id: 'WFS-stats-plan' },
      makeDeps()
    );
    expect(result.result.has_plan).toBe(false);

    // Write plan
    sessionManager({
      operation: 'write',
      session_id: 'WFS-stats-plan',
      content_type: 'plan',
      content: '# Plan',
    }, makeDeps());

    result = sessionManager(
      { operation: 'stats', session_id: 'WFS-stats-plan' },
      makeDeps()
    );
    expect(result.result.has_plan).toBe(true);
  });

  it('counts summaries', () => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-stats-summ', metadata: { type: 'active' } },
      makeDeps()
    );

    sessionManager({
      operation: 'write',
      session_id: 'WFS-stats-summ',
      content_type: 'summary',
      content: '# Summary for T001',
      path_params: { task_id: 'T001' },
    }, makeDeps());

    sessionManager({
      operation: 'write',
      session_id: 'WFS-stats-summ',
      content_type: 'summary',
      content: '# Summary for T002',
      path_params: { task_id: 'T002' },
    }, makeDeps());

    const result = sessionManager(
      { operation: 'stats', session_id: 'WFS-stats-summ' },
      makeDeps()
    );

    expect(result.success).toBe(true);
    expect(result.result.summaries).toBe(2);
  });
});

// ============================================================
// PATH_ROUTES content type routing
// ============================================================

describe('content type routing', () => {
  beforeEach(() => {
    sessionManager(
      { operation: 'init', session_id: 'WFS-routing', metadata: { type: 'active' } },
      makeDeps()
    );
  });

  it('routes "plan" to IMPL_PLAN.md', () => {
    sessionManager({
      operation: 'write',
      session_id: 'WFS-routing',
      content_type: 'plan',
      content: '# Plan',
    }, makeDeps());

    const result = sessionManager({
      operation: 'read',
      session_id: 'WFS-routing',
      content_type: 'plan',
    }, makeDeps());

    expect(result.success).toBe(true);
    expect(result.result.path).toContain('IMPL_PLAN.md');
  });

  it('routes "todo" to TODO_LIST.md', () => {
    sessionManager({
      operation: 'write',
      session_id: 'WFS-routing',
      content_type: 'todo',
      content: '# Todo List',
    }, makeDeps());

    const result = sessionManager({
      operation: 'read',
      session_id: 'WFS-routing',
      content_type: 'todo',
    }, makeDeps());

    expect(result.success).toBe(true);
    expect(result.result.path).toContain('TODO_LIST.md');
  });

  it('routes "context" to context-package.json', () => {
    sessionManager({
      operation: 'write',
      session_id: 'WFS-routing',
      content_type: 'context',
      content: { files: [], description: 'test' },
    }, makeDeps());

    const result = sessionManager({
      operation: 'read',
      session_id: 'WFS-routing',
      content_type: 'context',
    }, makeDeps());

    expect(result.success).toBe(true);
    expect(result.result.path).toContain('context-package.json');
    expect(result.result.is_json).toBe(true);
  });

  it('routes "process" with filename param', () => {
    sessionManager({
      operation: 'write',
      session_id: 'WFS-routing',
      content_type: 'process',
      content: '# Process Log',
      path_params: { filename: 'step-1.md' },
    }, makeDeps());

    const result = sessionManager({
      operation: 'read',
      session_id: 'WFS-routing',
      content_type: 'process',
      path_params: { filename: 'step-1.md' },
    }, makeDeps());

    expect(result.success).toBe(true);
    expect(result.result.path).toContain('.process');
    expect(result.result.path).toContain('step-1.md');
  });

  it('routes "review-dim" with dimension param', () => {
    sessionManager({
      operation: 'mkdir',
      session_id: 'WFS-routing',
      dirs: ['.review', '.review/dimensions'],
    }, makeDeps());

    sessionManager({
      operation: 'write',
      session_id: 'WFS-routing',
      content_type: 'review-dim',
      content: { score: 8, notes: 'Good' },
      path_params: { dimension: 'correctness' },
    }, makeDeps());

    const result = sessionManager({
      operation: 'read',
      session_id: 'WFS-routing',
      content_type: 'review-dim',
      path_params: { dimension: 'correctness' },
    }, makeDeps());

    expect(result.success).toBe(true);
    expect(result.result.path).toContain('dimensions/correctness.json');
  });

  it('errors on missing required path params', () => {
    const result = sessionManager({
      operation: 'read',
      session_id: 'WFS-routing',
      content_type: 'task',
      // Missing path_params.task_id
    }, makeDeps());

    expect(result.success).toBe(false);
    expect(result.error).toContain('Missing path_params');
  });
});

// ============================================================
// Vault integration
// ============================================================

describe('vault integration', () => {
  it('returns error when no vault active for write operations', async () => {
    // Import the mocked paths module and override requireVaultRoot
    const pathsMod = await import('../../../../src-tauri/sidecar/lib/paths.mjs');
    const original = pathsMod.requireVaultRoot;

    // Temporarily override to return null (simulating no vault)
    (pathsMod as any).requireVaultRoot = () => null;

    try {
      const result = sessionManager(
        {
          operation: 'init',
          session_id: 'WFS-no-vault',
          metadata: { type: 'active' },
        },
        makeDeps()
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('vault');
    } finally {
      // Restore
      (pathsMod as any).requireVaultRoot = original;
    }
  });
});
