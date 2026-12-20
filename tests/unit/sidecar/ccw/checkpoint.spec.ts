/**
 * CCW Checkpoint Service Tests
 *
 * Tests create/save/load/list/format, null vault handling,
 * max checkpoint cleanup, and recovery message formatting.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, readdirSync, mkdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

// ── Test helpers ─────────────────────────────────────────────────────────

function makeTmpDir(): string {
  const dir = join(tmpdir(), `ccw-checkpoint-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

let mod: any;
let tmpVault: string;

beforeEach(async () => {
  vi.resetModules();
  tmpVault = makeTmpDir();
  process.env.ORION_VAULT_ROOT = tmpVault;
  mod = await import('../../../../src-tauri/sidecar/ccw/services/checkpoint.mjs');
});

afterEach(() => {
  delete process.env.ORION_VAULT_ROOT;
});

// ── createCheckpoint ─────────────────────────────────────────────────────

describe('createCheckpoint', () => {
  it('creates a checkpoint object with required fields', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    const cp = svc.createCheckpoint('sess01', 'manual');

    expect(cp.id).toBeTruthy();
    expect(cp.session_id).toBe('sess01');
    expect(cp.trigger).toBe('manual');
    expect(cp.created_at).toBeTruthy();
    expect(cp.project_path).toBe('/projects/foo');
    expect(cp.workflow_state).toBeNull();
    expect(cp.mode_states).toEqual({});
    expect(cp.memory_context).toBeNull();
  });

  it('accepts optional workflow and mode states', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    const cp = svc.createCheckpoint('sess01', 'compact', {
      workflowState: { type: 'build', phase: 'implement', pending: ['t1'], completed: ['t2'] },
      modeStates: { autopilot: { active: true, activatedAt: '2026-01-01T00:00:00Z' } },
    });

    expect(cp.workflow_state).toEqual({
      type: 'build',
      phase: 'implement',
      pending: ['t1'],
      completed: ['t2'],
    });
    expect(cp.mode_states.autopilot.active).toBe(true);
  });
});

// ── saveCheckpoint / loadCheckpoint ──────────────────────────────────────

describe('save and load', () => {
  it('saves and loads a checkpoint from disk', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    const cp = svc.createCheckpoint('sess01', 'auto');

    const savedId = svc.saveCheckpoint(cp);
    expect(savedId).toBe(cp.id);

    const loaded = svc.loadCheckpoint(cp.id);
    expect(loaded).not.toBeNull();
    expect(loaded.id).toBe(cp.id);
    expect(loaded.session_id).toBe('sess01');
    expect(loaded.trigger).toBe('auto');
  });

  it('returns null when loading non-existent checkpoint', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    expect(svc.loadCheckpoint('nonexistent')).toBeNull();
  });
});

// ── listCheckpoints ──────────────────────────────────────────────────────

describe('listCheckpoints', () => {
  it('lists checkpoints sorted by creation time (newest first)', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo', maxCheckpoints: 100 });

    // Create 3 checkpoints with unique IDs and different timestamps
    const cp1 = svc.createCheckpoint('sess01', 'auto');
    cp1.id = 'cp-sort-001';
    cp1.created_at = '2026-01-01T00:00:00.000Z';
    svc.saveCheckpoint(cp1);

    const cp2 = svc.createCheckpoint('sess01', 'manual');
    cp2.id = 'cp-sort-002';
    cp2.created_at = '2026-01-01T00:01:00.000Z';
    svc.saveCheckpoint(cp2);

    const cp3 = svc.createCheckpoint('sess01', 'compact');
    cp3.id = 'cp-sort-003';
    cp3.created_at = '2026-01-01T00:02:00.000Z';
    svc.saveCheckpoint(cp3);

    const list = svc.listCheckpoints('sess01');
    expect(list.length).toBe(3);
    // Newest first
    expect(list[0].trigger).toBe('compact');
    expect(list[2].trigger).toBe('auto');
  });

  it('filters by session ID', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo', maxCheckpoints: 100 });

    const cpA = svc.createCheckpoint('sess01', 'auto');
    cpA.id = 'cp-filter-001';
    svc.saveCheckpoint(cpA);

    const cpB = svc.createCheckpoint('sess02', 'auto');
    cpB.id = 'cp-filter-002';
    svc.saveCheckpoint(cpB);

    const list01 = svc.listCheckpoints('sess01');
    const list02 = svc.listCheckpoints('sess02');

    expect(list01.length).toBe(1);
    expect(list01[0].session_id).toBe('sess01');
    expect(list02.length).toBe(1);
    expect(list02[0].session_id).toBe('sess02');
  });

  it('returns empty array when no checkpoints exist', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    expect(svc.listCheckpoints('nonexistent')).toEqual([]);
  });
});

// ── getLatestCheckpoint ──────────────────────────────────────────────────

describe('getLatestCheckpoint', () => {
  it('returns the most recent checkpoint', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo', maxCheckpoints: 100 });

    const cp1 = svc.createCheckpoint('sess01', 'auto');
    cp1.id = 'cp-latest-001';
    cp1.created_at = '2026-01-01T00:00:00.000Z';
    svc.saveCheckpoint(cp1);

    const cp2 = svc.createCheckpoint('sess01', 'manual');
    cp2.id = 'cp-latest-002';
    cp2.created_at = '2026-01-01T01:00:00.000Z';
    svc.saveCheckpoint(cp2);

    const latest = svc.getLatestCheckpoint('sess01');
    expect(latest).not.toBeNull();
    expect(latest.trigger).toBe('manual');
  });

  it('returns null when no checkpoints exist', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    expect(svc.getLatestCheckpoint('nonexistent')).toBeNull();
  });
});

// ── Max checkpoint cleanup ───────────────────────────────────────────────

describe('cleanupOldCheckpoints', () => {
  it('removes oldest checkpoints when exceeding max', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo', maxCheckpoints: 2 });

    // Create 4 checkpoints (max is 2)
    for (let i = 0; i < 4; i++) {
      const cp = svc.createCheckpoint('sess01', 'auto');
      cp.created_at = `2026-01-01T00:0${i}:00.000Z`;
      cp.id = `cp-${i}`;
      svc.saveCheckpoint(cp);
    }

    // After cleanup, only the 2 newest should remain
    const list = svc.listCheckpoints('sess01');
    expect(list.length).toBe(2);
    // Newest first
    expect(list[0].id).toBe('cp-3');
    expect(list[1].id).toBe('cp-2');
  });
});

// ── deleteCheckpoint ─────────────────────────────────────────────────────

describe('deleteCheckpoint', () => {
  it('deletes a checkpoint by ID', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    const cp = svc.createCheckpoint('sess01', 'auto');
    svc.saveCheckpoint(cp);

    const deleted = svc.deleteCheckpoint(cp.id);
    expect(deleted).toBe(true);
    expect(svc.loadCheckpoint(cp.id)).toBeNull();
  });

  it('returns false for non-existent checkpoint', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    expect(svc.deleteCheckpoint('nonexistent')).toBe(false);
  });
});

// ── Null vault handling ──────────────────────────────────────────────────

describe('null vault handling', () => {
  it('saveCheckpoint returns null when no vault', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const m = await import('../../../../src-tauri/sidecar/ccw/services/checkpoint.mjs');

    const svc = m.createCheckpointService({ projectPath: '/projects/foo' });
    const cp = svc.createCheckpoint('sess01', 'auto');
    expect(svc.saveCheckpoint(cp)).toBeNull();
  });

  it('deleteCheckpoint returns false when no vault', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const m = await import('../../../../src-tauri/sidecar/ccw/services/checkpoint.mjs');

    const svc = m.createCheckpointService({ projectPath: '/projects/foo' });
    expect(svc.deleteCheckpoint('nonexistent')).toBe(false);
  });
});

// ── formatRecoveryMessage ────────────────────────────────────────────────

describe('formatRecoveryMessage', () => {
  it('formats a basic checkpoint', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    const cp = svc.createCheckpoint('sess01', 'compact');
    const message = svc.formatRecoveryMessage(cp);

    expect(message).toContain('# Session Checkpoint Recovery');
    expect(message).toContain('**Checkpoint ID:**');
    expect(message).toContain('**Trigger:** compact');
    expect(message).toContain('**Session:** sess01');
  });

  it('includes workflow state section', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    const cp = svc.createCheckpoint('sess01', 'auto', {
      workflowState: {
        type: 'build',
        phase: 'implement',
        pending: ['t1', 't2'],
        completed: ['t3'],
      },
    });

    const message = svc.formatRecoveryMessage(cp);
    expect(message).toContain('## Workflow State');
    expect(message).toContain('**Type:** build');
    expect(message).toContain('**Phase:** implement');
    expect(message).toContain('**Pending Tasks:** 2');
    expect(message).toContain('**Completed Tasks:** 1');
  });

  it('includes active modes section', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    const cp = svc.createCheckpoint('sess01', 'auto', {
      modeStates: {
        autopilot: { active: true, phase: 'executing' },
        ralph: { active: false },
      },
    });

    const message = svc.formatRecoveryMessage(cp);
    expect(message).toContain('## Active Modes');
    expect(message).toContain('**autopilot**');
    expect(message).toContain('Phase: executing');
    // ralph is inactive, should not appear
    expect(message).not.toContain('**ralph**');
  });

  it('includes TODO summary section', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    const cp = svc.createCheckpoint('sess01', 'auto', {
      todoSummary: { pending: 3, in_progress: 1, completed: 5 },
    });

    const message = svc.formatRecoveryMessage(cp);
    expect(message).toContain('## TODO Summary');
    expect(message).toContain('Pending: 3');
    expect(message).toContain('In Progress: 1');
    expect(message).toContain('Completed: 5');
  });

  it('includes memory context section', () => {
    const svc = mod.createCheckpointService({ projectPath: '/projects/foo' });
    const cp = svc.createCheckpoint('sess01', 'auto', {
      memoryContext: {
        summary: 'Working on auth refactor',
        keyEntities: ['AuthService', 'UserModel'],
        decisions: ['Use JWT tokens'],
        openQuestions: ['Redis vs Memcached?'],
      },
    });

    const message = svc.formatRecoveryMessage(cp);
    expect(message).toContain('## Context Memory');
    expect(message).toContain('Working on auth refactor');
    expect(message).toContain('AuthService, UserModel');
    expect(message).toContain('Use JWT tokens');
    expect(message).toContain('Redis vs Memcached?');
  });
});

// ── DEFAULT_MAX_CHECKPOINTS export ───────────────────────────────────────

describe('exports', () => {
  it('exports DEFAULT_MAX_CHECKPOINTS as 10', () => {
    expect(mod.DEFAULT_MAX_CHECKPOINTS).toBe(10);
  });
});
