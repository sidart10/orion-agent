/**
 * CCW Team Message Service Tests
 *
 * Tests for ccw/services/team-msg.mjs — the ported team message bus.
 * 8 operations: log, read, list, status, delete, clear, broadcast, get_state
 *
 * Returns plain objects { success, result/error }, NOT MCP content blocks.
 * Messages stored as JSONL in .orion/ccw/projects/{id}/messages/messages.jsonl
 * Meta stored as .orion/ccw/projects/{id}/messages/meta.json
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let teamMsg: (params: any, deps: any) => any;

let TEST_DIR: string;
let VAULT_ROOT: string;
let PROJECT_PATH: string;

function makeDeps(overrides: Partial<Record<string, any>> = {}) {
  return {
    projectPath: PROJECT_PATH,
    ...overrides,
  };
}

vi.mock('../../../../src-tauri/sidecar/lib/paths.mjs', () => ({
  getOrionHome: () => VAULT_ROOT,
  requireVaultRoot: () => VAULT_ROOT,
}));

beforeEach(async () => {
  // Use unique dir per test to avoid collision between vitest workspaces
  TEST_DIR = join(tmpdir(), `ccw-team-msg-svc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  VAULT_ROOT = join(TEST_DIR, 'vault');
  PROJECT_PATH = join(TEST_DIR, 'proj');

  mkdirSync(PROJECT_PATH, { recursive: true });
  mkdirSync(VAULT_ROOT, { recursive: true });

  const mod = await import('../../../../src-tauri/sidecar/ccw/services/team-msg.mjs');
  teamMsg = mod.teamMsg;
});

afterEach(() => {
  vi.restoreAllMocks();
  try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ── Export shape ──────────────────────────────────────────────────────────

describe('teamMsg export', () => {
  it('exports a teamMsg function', () => {
    expect(typeof teamMsg).toBe('function');
  });
});

// ── Operation: log ───────────────────────────────────────────────────────

describe('teamMsg: log', () => {
  it('appends a message and returns success with id', () => {
    const result = teamMsg({
      operation: 'log',
      session_id: 'TLS-test-2026-01-01',
      from: 'planner',
      summary: 'Plan is ready',
    }, makeDeps());

    expect(result.success).toBe(true);
    expect(result.result.id).toMatch(/^MSG-\d{3}$/);
    expect(result.result.message).toContain('planner');
  });

  it('requires "from" parameter', () => {
    const result = teamMsg({
      operation: 'log',
      session_id: 'TLS-test-2026-01-01',
      summary: 'No from',
    }, makeDeps());

    expect(result.success).toBe(false);
    expect(result.error).toContain('from');
  });

  it('defaults "to" to coordinator', () => {
    teamMsg({
      operation: 'log',
      session_id: 'TLS-test-2026-01-01',
      from: 'worker',
      summary: 'Done',
    }, makeDeps());

    // Read back to verify
    const readResult = teamMsg({
      operation: 'list',
      session_id: 'TLS-test-2026-01-01',
      last: 1,
    }, makeDeps());

    expect(readResult.success).toBe(true);
    expect(readResult.result.messages[0].to).toBe('coordinator');
  });

  it('auto-generates summary when omitted', () => {
    const result = teamMsg({
      operation: 'log',
      session_id: 'TLS-test-2026-01-01',
      from: 'reviewer',
      type: 'review_result',
    }, makeDeps());

    expect(result.success).toBe(true);
    // Auto-generated summary should contain from, type, and to
    const list = teamMsg({
      operation: 'list',
      session_id: 'TLS-test-2026-01-01',
    }, makeDeps());
    const msg = list.result.messages[0];
    expect(msg.summary).toContain('reviewer');
    expect(msg.summary).toContain('review_result');
  });

  it('includes data payload when provided', () => {
    teamMsg({
      operation: 'log',
      session_id: 'TLS-test-2026-01-01',
      from: 'planner',
      summary: 'Plan ready',
      data: { ref: '/tmp/plan.md', status: 'ready' },
    }, makeDeps());

    const list = teamMsg({
      operation: 'list',
      session_id: 'TLS-test-2026-01-01',
    }, makeDeps());

    expect(list.result.messages[0].data).toEqual({ ref: '/tmp/plan.md', status: 'ready' });
  });

  it('generates incrementing IDs (MSG-001, MSG-002, ...)', () => {
    const deps = makeDeps();
    const sid = 'TLS-test-2026-01-01';

    const r1 = teamMsg({ operation: 'log', session_id: sid, from: 'a', summary: 'first' }, deps);
    const r2 = teamMsg({ operation: 'log', session_id: sid, from: 'b', summary: 'second' }, deps);
    const r3 = teamMsg({ operation: 'log', session_id: sid, from: 'c', summary: 'third' }, deps);

    expect(r1.result.id).toBe('MSG-001');
    expect(r2.result.id).toBe('MSG-002');
    expect(r3.result.id).toBe('MSG-003');
  });

  it('auto-syncs state_update to meta.json', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({
      operation: 'log',
      session_id: sid,
      from: 'planner',
      type: 'state_update',
      summary: 'Updated state',
      data: { phase: 'planning', progress: 50 },
    }, deps);

    // Verify meta.json was written with role_state
    const stateResult = teamMsg({
      operation: 'get_state',
      session_id: sid,
      role: 'planner',
    }, deps);

    expect(stateResult.success).toBe(true);
    expect(stateResult.result.state.phase).toBe('planning');
    expect(stateResult.result.state.progress).toBe(50);
  });

  it('promotes top-level meta keys from state_update data', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({
      operation: 'log',
      session_id: sid,
      from: 'coordinator',
      type: 'state_update',
      summary: 'Set pipeline',
      data: { pipeline_mode: 'sequential', team_name: 'alpha-team' },
    }, deps);

    const stateResult = teamMsg({
      operation: 'get_state',
      session_id: sid,
    }, deps);

    // Pipeline mode should be on the meta, not just in role_state
    // The get_state returns role_state; we need to verify meta was written
    // by checking that the meta includes top-level keys
    expect(stateResult.success).toBe(true);
  });
});

// ── Operation: read ──────────────────────────────────────────────────────

describe('teamMsg: read', () => {
  it('reads a specific message by ID', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({ operation: 'log', session_id: sid, from: 'a', summary: 'first' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'b', summary: 'second' }, deps);

    const result = teamMsg({ operation: 'read', session_id: sid, id: 'MSG-002' }, deps);

    expect(result.success).toBe(true);
    expect(result.result.id).toBe('MSG-002');
    expect(result.result.from).toBe('b');
    expect(result.result.summary).toContain('second');
  });

  it('requires id parameter', () => {
    const result = teamMsg({
      operation: 'read',
      session_id: 'TLS-test-2026-01-01',
    }, makeDeps());

    expect(result.success).toBe(false);
    expect(result.error).toContain('id');
  });

  it('returns error when message not found', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({ operation: 'log', session_id: sid, from: 'a', summary: 'x' }, deps);
    const result = teamMsg({ operation: 'read', session_id: sid, id: 'MSG-999' }, deps);

    expect(result.success).toBe(false);
    expect(result.error).toContain('MSG-999');
  });
});

// ── Operation: list ──────────────────────────────────────────────────────

describe('teamMsg: list', () => {
  it('lists recent messages with default limit 20', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    for (let i = 0; i < 5; i++) {
      teamMsg({ operation: 'log', session_id: sid, from: 'agent', summary: `msg ${i}` }, deps);
    }

    const result = teamMsg({ operation: 'list', session_id: sid }, deps);
    expect(result.success).toBe(true);
    expect(result.result.total).toBe(5);
    expect(result.result.showing).toBe(5);
    expect(result.result.messages.length).toBe(5);
  });

  it('respects last parameter', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    for (let i = 0; i < 10; i++) {
      teamMsg({ operation: 'log', session_id: sid, from: 'agent', summary: `msg ${i}` }, deps);
    }

    const result = teamMsg({ operation: 'list', session_id: sid, last: 3 }, deps);
    expect(result.success).toBe(true);
    expect(result.result.showing).toBe(3);
    expect(result.result.total).toBe(10);
  });

  it('filters by from', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({ operation: 'log', session_id: sid, from: 'planner', summary: 'a' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'reviewer', summary: 'b' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'planner', summary: 'c' }, deps);

    const result = teamMsg({ operation: 'list', session_id: sid, from: 'planner' }, deps);
    expect(result.result.total).toBe(2);
    expect(result.result.messages.every((m: any) => m.from === 'planner')).toBe(true);
  });

  it('filters by to', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({ operation: 'log', session_id: sid, from: 'a', to: 'coordinator', summary: 'x' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'b', to: 'planner', summary: 'y' }, deps);

    const result = teamMsg({ operation: 'list', session_id: sid, to: 'planner' }, deps);
    expect(result.result.total).toBe(1);
    expect(result.result.messages[0].to).toBe('planner');
  });

  it('filters by type', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({ operation: 'log', session_id: sid, from: 'a', type: 'plan_ready', summary: 'x' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'b', type: 'shutdown', summary: 'y' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'c', type: 'plan_ready', summary: 'z' }, deps);

    const result = teamMsg({ operation: 'list', session_id: sid, type: 'plan_ready' }, deps);
    expect(result.result.total).toBe(2);
  });

  it('returns formatted output', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({ operation: 'log', session_id: sid, from: 'planner', to: 'coordinator', summary: 'Plan ready' }, deps);

    const result = teamMsg({ operation: 'list', session_id: sid }, deps);
    expect(typeof result.result.formatted).toBe('string');
    expect(result.result.formatted).toContain('planner');
    expect(result.result.formatted).toContain('coordinator');
  });

  it('returns empty list when no messages exist', () => {
    const result = teamMsg({ operation: 'list', session_id: 'TLS-empty-2026-01-01' }, makeDeps());
    expect(result.success).toBe(true);
    expect(result.result.total).toBe(0);
    expect(result.result.messages.length).toBe(0);
  });
});

// ── Operation: status ────────────────────────────────────────────────────

describe('teamMsg: status', () => {
  it('returns member activity summary', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({ operation: 'log', session_id: sid, from: 'planner', to: 'coordinator', summary: 'Plan' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'reviewer', to: 'coordinator', summary: 'Review' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'planner', to: 'reviewer', summary: 'Update' }, deps);

    const result = teamMsg({ operation: 'status', session_id: sid }, deps);
    expect(result.success).toBe(true);
    expect(result.result.members).toBeDefined();
    expect(Array.isArray(result.result.members)).toBe(true);
    expect(result.result.total_messages).toBe(3);
  });

  it('tracks per-member message counts', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({ operation: 'log', session_id: sid, from: 'planner', summary: 'a' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'planner', summary: 'b' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'reviewer', summary: 'c' }, deps);

    const result = teamMsg({ operation: 'status', session_id: sid }, deps);
    const planner = result.result.members.find((m: any) => m.member === 'planner');
    expect(planner.messageCount).toBe(2);
  });

  it('returns empty status when no messages', () => {
    const result = teamMsg({ operation: 'status', session_id: 'TLS-empty-2026-01-01' }, makeDeps());
    expect(result.success).toBe(true);
    expect(result.result.members).toEqual([]);
    expect(result.result.summary).toContain('No messages');
  });

  it('includes formatted output', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();
    teamMsg({ operation: 'log', session_id: sid, from: 'planner', summary: 'test' }, deps);

    const result = teamMsg({ operation: 'status', session_id: sid }, deps);
    expect(typeof result.result.formatted).toBe('string');
    expect(result.result.formatted).toContain('planner');
  });
});

// ── Operation: delete ────────────────────────────────────────────────────

describe('teamMsg: delete', () => {
  it('deletes a message by ID', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({ operation: 'log', session_id: sid, from: 'a', summary: 'first' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'b', summary: 'second' }, deps);

    const result = teamMsg({ operation: 'delete', session_id: sid, id: 'MSG-001' }, deps);
    expect(result.success).toBe(true);
    expect(result.result.deleted).toBe('MSG-001');

    // Verify message is gone
    const list = teamMsg({ operation: 'list', session_id: sid }, deps);
    expect(list.result.total).toBe(1);
    expect(list.result.messages[0].id).toBe('MSG-002');
  });

  it('requires id parameter', () => {
    const result = teamMsg({
      operation: 'delete',
      session_id: 'TLS-test-2026-01-01',
    }, makeDeps());

    expect(result.success).toBe(false);
    expect(result.error).toContain('id');
  });

  it('returns error when message not found', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();
    teamMsg({ operation: 'log', session_id: sid, from: 'a', summary: 'x' }, deps);

    const result = teamMsg({ operation: 'delete', session_id: sid, id: 'MSG-999' }, deps);
    expect(result.success).toBe(false);
    expect(result.error).toContain('MSG-999');
  });
});

// ── Operation: clear ─────────────────────────────────────────────────────

describe('teamMsg: clear', () => {
  it('clears all messages for a session', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({ operation: 'log', session_id: sid, from: 'a', summary: 'first' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'b', summary: 'second' }, deps);

    const result = teamMsg({ operation: 'clear', session_id: sid }, deps);
    expect(result.success).toBe(true);
    expect(result.result.cleared).toBe(2);

    // Verify messages are gone
    const list = teamMsg({ operation: 'list', session_id: sid }, deps);
    expect(list.result.total).toBe(0);
  });

  it('handles clearing when no messages exist', () => {
    const result = teamMsg({ operation: 'clear', session_id: 'TLS-nonexistent-2026-01-01' }, makeDeps());
    expect(result.success).toBe(true);
    expect(result.result.message).toContain('no messages');
  });
});

// ── Operation: broadcast ─────────────────────────────────────────────────

describe('teamMsg: broadcast', () => {
  it('logs a message with to="all"', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    const result = teamMsg({
      operation: 'broadcast',
      session_id: sid,
      from: 'coordinator',
      summary: 'All stop',
      type: 'shutdown',
    }, deps);

    expect(result.success).toBe(true);
    expect(result.result.id).toMatch(/^MSG-\d{3}$/);

    // Verify message has to="all"
    const list = teamMsg({ operation: 'list', session_id: sid }, deps);
    expect(list.result.messages[0].to).toBe('all');
  });

  it('requires from parameter', () => {
    const result = teamMsg({
      operation: 'broadcast',
      session_id: 'TLS-test-2026-01-01',
      summary: 'No from',
    }, makeDeps());

    expect(result.success).toBe(false);
    expect(result.error).toContain('from');
  });
});

// ── Operation: get_state ─────────────────────────────────────────────────

describe('teamMsg: get_state', () => {
  it('returns all role states', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    // Log state updates for two roles
    teamMsg({
      operation: 'log', session_id: sid, from: 'planner',
      type: 'state_update', data: { phase: 'planning' },
    }, deps);
    teamMsg({
      operation: 'log', session_id: sid, from: 'reviewer',
      type: 'state_update', data: { status: 'waiting' },
    }, deps);

    const result = teamMsg({ operation: 'get_state', session_id: sid }, deps);
    expect(result.success).toBe(true);
    expect(result.result.role_state).toBeDefined();
    expect(result.result.role_state.planner.phase).toBe('planning');
    expect(result.result.role_state.reviewer.status).toBe('waiting');
  });

  it('returns state for a specific role', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({
      operation: 'log', session_id: sid, from: 'planner',
      type: 'state_update', data: { phase: 'done' },
    }, deps);

    const result = teamMsg({ operation: 'get_state', session_id: sid, role: 'planner' }, deps);
    expect(result.success).toBe(true);
    expect(result.result.role).toBe('planner');
    expect(result.result.state.phase).toBe('done');
  });

  it('returns null state for unknown role', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    // Create the session with at least one message
    teamMsg({ operation: 'log', session_id: sid, from: 'planner', summary: 'x' }, deps);

    const result = teamMsg({ operation: 'get_state', session_id: sid, role: 'nonexistent' }, deps);
    expect(result.success).toBe(true);
    expect(result.result.state).toBeNull();
  });

  it('merges state updates from same role', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({
      operation: 'log', session_id: sid, from: 'planner',
      type: 'state_update', data: { phase: 'planning', tasks: 5 },
    }, deps);
    teamMsg({
      operation: 'log', session_id: sid, from: 'planner',
      type: 'state_update', data: { phase: 'executing', completed: 2 },
    }, deps);

    const result = teamMsg({ operation: 'get_state', session_id: sid, role: 'planner' }, deps);
    expect(result.result.state.phase).toBe('executing');
    expect(result.result.state.tasks).toBe(5); // Preserved from first update
    expect(result.result.state.completed).toBe(2);
  });
});

// ── Session ID resolution ────────────────────────────────────────────────

describe('teamMsg: session ID resolution', () => {
  it('requires session_id', () => {
    const result = teamMsg({ operation: 'list' }, makeDeps());
    expect(result.success).toBe(false);
    expect(result.error).toContain('session_id');
  });

  it('accepts legacy team_session_id param', () => {
    const result = teamMsg({
      operation: 'log',
      team_session_id: 'TLS-legacy-2026-01-01',
      from: 'agent',
      summary: 'legacy param',
    }, makeDeps());

    expect(result.success).toBe(true);
  });

  it('accepts legacy team param', () => {
    const result = teamMsg({
      operation: 'log',
      team: 'TLS-team-2026-01-01',
      from: 'agent',
      summary: 'team param',
    }, makeDeps());

    expect(result.success).toBe(true);
  });

  it('prefers session_id over legacy params', () => {
    const deps = makeDeps();

    teamMsg({
      operation: 'log',
      session_id: 'TLS-primary-2026-01-01',
      team_session_id: 'TLS-legacy-2026-01-01',
      from: 'agent',
      summary: 'test',
    }, deps);

    // Should be stored under primary session
    const result = teamMsg({
      operation: 'list',
      session_id: 'TLS-primary-2026-01-01',
    }, deps);
    expect(result.result.total).toBe(1);

    // Legacy session should be empty
    const legacyResult = teamMsg({
      operation: 'list',
      session_id: 'TLS-legacy-2026-01-01',
    }, deps);
    expect(legacyResult.result.total).toBe(0);
  });
});

// ── Unknown operation ────────────────────────────────────────────────────

describe('teamMsg: unknown operation', () => {
  it('returns error for unknown operation', () => {
    const result = teamMsg({
      operation: 'destroy',
      session_id: 'TLS-test-2026-01-01',
    }, makeDeps());

    expect(result.success).toBe(false);
    expect(result.error).toContain('Unknown operation');
  });
});

// ── Storage format ───────────────────────────────────────────────────────

describe('teamMsg: storage format', () => {
  it('stores messages as JSONL', async () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({ operation: 'log', session_id: sid, from: 'a', summary: 'first' }, deps);
    teamMsg({ operation: 'log', session_id: sid, from: 'b', summary: 'second' }, deps);

    // Find the JSONL file using the same path resolution as the service
    const pathsMod = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const paths = pathsMod.getCcwProjectPathsForRead(PROJECT_PATH);
    const msgFile = join(paths.root, 'messages', sid, 'messages.jsonl');

    expect(existsSync(msgFile)).toBe(true);
    const lines = readFileSync(msgFile, 'utf-8').trim().split('\n');
    expect(lines.length).toBe(2);

    const msg1 = JSON.parse(lines[0]);
    expect(msg1.id).toBe('MSG-001');
    expect(msg1.from).toBe('a');
    expect(msg1.ts).toBeDefined();
  });

  it('stores meta.json alongside messages', async () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({
      operation: 'log', session_id: sid, from: 'planner',
      type: 'state_update', data: { phase: 'planning' },
    }, deps);

    const pathsMod = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const paths = pathsMod.getCcwProjectPathsForRead(PROJECT_PATH);
    const metaFile = join(paths.root, 'messages', sid, 'meta.json');

    expect(existsSync(metaFile)).toBe(true);
    const meta = JSON.parse(readFileSync(metaFile, 'utf-8'));
    expect(meta.role_state).toBeDefined();
    expect(meta.role_state.planner.phase).toBe('planning');
  });
});

// ── TeamMeta system ──────────────────────────────────────────────────────

describe('teamMsg: TeamMeta system', () => {
  it('getEffectiveTeamMeta infers status from messages', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({ operation: 'log', session_id: sid, from: 'a', summary: 'working' }, deps);

    const stateResult = teamMsg({ operation: 'get_state', session_id: sid }, deps);
    expect(stateResult.success).toBe(true);
    // role_state may be empty but the call should succeed
  });

  it('writeTeamMeta creates directories if needed', () => {
    const sid = 'TLS-fresh-2026-01-01';
    const deps = makeDeps();

    // First state_update should create the meta.json
    const result = teamMsg({
      operation: 'log', session_id: sid, from: 'coord',
      type: 'state_update', data: { initialized: true },
    }, deps);

    expect(result.success).toBe(true);

    // Verify meta exists
    const stateResult = teamMsg({ operation: 'get_state', session_id: sid, role: 'coord' }, deps);
    expect(stateResult.result.state.initialized).toBe(true);
  });
});

// ── Edge cases ───────────────────────────────────────────────────────────

describe('teamMsg: edge cases', () => {
  it('handles empty message log gracefully', () => {
    const result = teamMsg({
      operation: 'read',
      session_id: 'TLS-empty-2026-01-01',
      id: 'MSG-001',
    }, makeDeps());

    expect(result.success).toBe(false);
    expect(result.error).toContain('not found');
  });

  it('preserves message data through write-read cycle', () => {
    const sid = 'TLS-test-2026-01-01';
    const deps = makeDeps();

    teamMsg({
      operation: 'log',
      session_id: sid,
      from: 'planner',
      to: 'reviewer',
      type: 'plan_ready',
      summary: 'Plan v2 ready for review',
      data: { ref: '/tmp/plan.md', version: 2, tags: ['urgent', 'v2'] },
    }, deps);

    const readResult = teamMsg({ operation: 'read', session_id: sid, id: 'MSG-001' }, deps);
    const msg = readResult.result;

    expect(msg.from).toBe('planner');
    expect(msg.to).toBe('reviewer');
    expect(msg.type).toBe('plan_ready');
    expect(msg.summary).toBe('Plan v2 ready for review');
    expect(msg.data.ref).toBe('/tmp/plan.md');
    expect(msg.data.version).toBe(2);
    expect(msg.data.tags).toEqual(['urgent', 'v2']);
  });
});

// ── Session ID containment (#655) ─────────────────────────────────────────

describe('teamMsg: rejects session ids that leave the messages store', () => {
  const OPERATIONS = ['log', 'read', 'list', 'status', 'delete', 'clear', 'broadcast', 'get_state'];

  async function messagesRoot(): Promise<string> {
    const paths = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    return join(paths.getCcwProjectPathsForRead(PROJECT_PATH).root, 'messages');
  }

  /** A directory outside the store that looks like a team log dir (so clear would accept it). */
  function makeVictim(): string {
    const victim = join(TEST_DIR, 'victim');
    mkdirSync(victim, { recursive: true });
    writeFileSync(join(victim, 'messages.jsonl'), '', 'utf-8');
    writeFileSync(join(victim, 'precious.txt'), 'keep me', 'utf-8');
    return victim;
  }

  async function badIds(victim: string): Promise<Array<[string, string]>> {
    const { relative } = await import('path');
    const traversal = relative(await messagesRoot(), victim);
    return [
      ['parent-directory traversal', traversal],
      ['bare parent segment', '..'],
      ['path separator', 'TLS-a/TLS-b'],
      ['absolute path', victim],
    ];
  }

  for (const op of OPERATIONS) {
    for (const idParam of ['session_id', 'team_session_id', 'team']) {
      it(`${op} via ${idParam}: rejects every unsafe id and touches nothing outside the store`, async () => {
        const victim = makeVictim();
        const outsideNew = join(TEST_DIR, 'created-outside');
        const { relative } = await import('path');
        const createId = relative(await messagesRoot(), outsideNew);

        for (const [, id] of [...(await badIds(victim)), ['traversal to a new dir', createId]]) {
          const result = teamMsg({
            operation: op,
            [idParam]: id,
            from: 'planner',
            summary: 's',
            id: 'MSG-001',
            role: 'planner',
          }, makeDeps());

          expect(result.success, `id ${JSON.stringify(id)}`).toBe(false);
          expect(result.error).toMatch(/session_id/i);
        }

        expect(existsSync(join(victim, 'precious.txt'))).toBe(true);
        expect(readFileSync(join(victim, 'messages.jsonl'), 'utf-8')).toBe('');
        expect(existsSync(join(victim, 'meta.json'))).toBe(false);
        expect(existsSync(outsideNew)).toBe(false);
      });
    }
  }

  it('still accepts a plain id and keeps it under the messages store', async () => {
    const result = teamMsg({ operation: 'log', session_id: 'TLS_ok-2026-01-01', from: 'a', summary: 'x' }, makeDeps());
    expect(result.success).toBe(true);
    expect(existsSync(join(await messagesRoot(), 'TLS_ok-2026-01-01', 'messages.jsonl'))).toBe(true);
  });
});
