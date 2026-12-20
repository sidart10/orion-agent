/**
 * CCW CLI Execution State Tests
 *
 * Tests for JSON-file persistence of CLI execution records.
 * Vault-aware: stores in .orion/ccw/executions/{id}.json
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'path';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';

let stateModule: any;

const TEST_ROOT = join(tmpdir(), 'ccw-state-test-' + process.pid);
const VAULT_ROOT = join(TEST_ROOT, 'vault');
const EXECUTIONS_DIR = join(VAULT_ROOT, '.orion', 'ccw', 'executions');

function makeRecord(overrides: Record<string, any> = {}): any {
  return {
    id: 'gem-143022-x7k2',
    timestamp: '2026-03-21T14:30:22.000Z',
    tool: 'gemini',
    model: 'gemini-2.5-pro',
    mode: 'analysis',
    prompt: 'Analyze this codebase',
    status: 'success',
    exitCode: 0,
    durationMs: 1500,
    output: { stdout: 'Analysis complete', stderr: '', truncated: false },
    ...overrides,
  };
}

beforeEach(async () => {
  // Clean test dir
  rmSync(TEST_ROOT, { recursive: true, force: true });
  mkdirSync(VAULT_ROOT, { recursive: true });

  // Set vault env
  process.env.ORION_VAULT_ROOT = VAULT_ROOT;

  vi.resetModules();
  stateModule = await import('../../../../src-tauri/sidecar/ccw/cli/state.mjs');
});

afterEach(() => {
  delete process.env.ORION_VAULT_ROOT;
  rmSync(TEST_ROOT, { recursive: true, force: true });
});

// ── generateExecutionId ──────────────────────────────────────────────

describe('generateExecutionId', () => {
  it('generates ID with gemini prefix', () => {
    const id = stateModule.generateExecutionId('gemini');
    expect(id).toMatch(/^gem-\d{6}-[a-z0-9]{4}$/);
  });

  it('generates ID with qwen prefix', () => {
    const id = stateModule.generateExecutionId('qwen');
    expect(id).toMatch(/^qwn-\d{6}-[a-z0-9]{4}$/);
  });

  it('generates ID with codex prefix', () => {
    const id = stateModule.generateExecutionId('codex');
    expect(id).toMatch(/^cdx-\d{6}-[a-z0-9]{4}$/);
  });

  it('generates ID with claude prefix', () => {
    const id = stateModule.generateExecutionId('claude');
    expect(id).toMatch(/^cld-\d{6}-[a-z0-9]{4}$/);
  });

  it('generates ID with opencode prefix', () => {
    const id = stateModule.generateExecutionId('opencode');
    expect(id).toMatch(/^opc-\d{6}-[a-z0-9]{4}$/);
  });

  it('generates ID with truncated prefix for unknown tools', () => {
    const id = stateModule.generateExecutionId('mytool');
    expect(id).toMatch(/^myt-\d{6}-[a-z0-9]{4}$/);
  });

  it('generates unique IDs on successive calls', () => {
    const ids = new Set(Array.from({ length: 10 }, () =>
      stateModule.generateExecutionId('gemini')
    ));
    // With random suffix, should be unique (extremely unlikely collision)
    expect(ids.size).toBeGreaterThanOrEqual(8);
  });
});

// ── getExecutionsDir ──────────────────────────────────────────────────

describe('getExecutionsDir', () => {
  it('returns vault-aware executions path', () => {
    const dir = stateModule.getExecutionsDir();
    expect(dir).toBe(EXECUTIONS_DIR);
  });

  it('falls back to ~/Orion when no vault', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const mod = await import('../../../../src-tauri/sidecar/ccw/cli/state.mjs');
    const dir = mod.getExecutionsDir();
    expect(dir).toContain('Orion');
    expect(dir).toContain(join('.orion', 'ccw', 'executions'));
  });
});

// ── ensureExecutionsDir ─────────────────────────────────────────────

describe('ensureExecutionsDir', () => {
  it('creates executions directory', () => {
    expect(existsSync(EXECUTIONS_DIR)).toBe(false);
    const result = stateModule.ensureExecutionsDir();
    expect(existsSync(EXECUTIONS_DIR)).toBe(true);
    expect(result).toBe(true);
  });

  it('is idempotent — succeeds if dir already exists', () => {
    mkdirSync(EXECUTIONS_DIR, { recursive: true });
    const result = stateModule.ensureExecutionsDir();
    expect(result).toBe(true);
    expect(existsSync(EXECUTIONS_DIR)).toBe(true);
  });

  it('returns false when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const mod = await import('../../../../src-tauri/sidecar/ccw/cli/state.mjs');
    const result = mod.ensureExecutionsDir();
    expect(result).toBe(false);
  });
});

// ── saveExecution ────────────────────────────────────────────────────

describe('saveExecution', () => {
  it('saves a record as JSON file', () => {
    const record = makeRecord();
    const result = stateModule.saveExecution(record);
    expect(result).toBe(true);

    const filePath = join(EXECUTIONS_DIR, `${record.id}.json`);
    expect(existsSync(filePath)).toBe(true);

    const saved = JSON.parse(readFileSync(filePath, 'utf-8'));
    expect(saved.id).toBe(record.id);
    expect(saved.tool).toBe('gemini');
    expect(saved.status).toBe('success');
    expect(saved.output.stdout).toBe('Analysis complete');
  });

  it('creates executions directory if needed', () => {
    expect(existsSync(EXECUTIONS_DIR)).toBe(false);
    stateModule.saveExecution(makeRecord());
    expect(existsSync(EXECUTIONS_DIR)).toBe(true);
  });

  it('returns false when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const mod = await import('../../../../src-tauri/sidecar/ccw/cli/state.mjs');
    const result = mod.saveExecution(makeRecord());
    expect(result).toBe(false);
  });

  it('overwrites existing record with same ID', () => {
    const record = makeRecord();
    stateModule.saveExecution(record);

    const updated = makeRecord({ status: 'error', exitCode: 1 });
    stateModule.saveExecution(updated);

    const filePath = join(EXECUTIONS_DIR, `${record.id}.json`);
    const saved = JSON.parse(readFileSync(filePath, 'utf-8'));
    expect(saved.status).toBe('error');
    expect(saved.exitCode).toBe(1);
  });
});

// ── getExecution ──────────────────────────────────────────────────────

describe('getExecution', () => {
  it('loads an existing execution record', () => {
    const record = makeRecord();
    stateModule.saveExecution(record);

    const loaded = stateModule.getExecution(record.id);
    expect(loaded).not.toBeNull();
    expect(loaded.id).toBe(record.id);
    expect(loaded.tool).toBe('gemini');
    expect(loaded.prompt).toBe('Analyze this codebase');
  });

  it('returns null for non-existent ID', () => {
    const result = stateModule.getExecution('nonexistent-id');
    expect(result).toBeNull();
  });

  it('returns null when executions dir does not exist', () => {
    const result = stateModule.getExecution('some-id');
    expect(result).toBeNull();
  });

  it('returns null for corrupted JSON', () => {
    mkdirSync(EXECUTIONS_DIR, { recursive: true });
    writeFileSync(join(EXECUTIONS_DIR, 'bad-id.json'), 'not json!!!');
    const result = stateModule.getExecution('bad-id');
    expect(result).toBeNull();
  });
});

// ── listExecutions ──────────────────────────────────────────────────

describe('listExecutions', () => {
  function saveMultiple() {
    stateModule.saveExecution(makeRecord({
      id: 'gem-100000-aaaa',
      timestamp: '2026-03-21T10:00:00.000Z',
      tool: 'gemini',
      status: 'success',
    }));
    stateModule.saveExecution(makeRecord({
      id: 'qwn-110000-bbbb',
      timestamp: '2026-03-21T11:00:00.000Z',
      tool: 'qwen',
      status: 'error',
    }));
    stateModule.saveExecution(makeRecord({
      id: 'gem-120000-cccc',
      timestamp: '2026-03-21T12:00:00.000Z',
      tool: 'gemini',
      status: 'success',
    }));
    stateModule.saveExecution(makeRecord({
      id: 'cdx-130000-dddd',
      timestamp: '2026-03-21T13:00:00.000Z',
      tool: 'codex',
      status: 'timeout',
    }));
  }

  it('returns all executions sorted by timestamp descending', () => {
    saveMultiple();
    const list = stateModule.listExecutions();
    expect(list).toHaveLength(4);
    expect(list[0].id).toBe('cdx-130000-dddd'); // newest
    expect(list[3].id).toBe('gem-100000-aaaa'); // oldest
  });

  it('respects limit option', () => {
    saveMultiple();
    const list = stateModule.listExecutions({ limit: 2 });
    expect(list).toHaveLength(2);
    expect(list[0].id).toBe('cdx-130000-dddd');
    expect(list[1].id).toBe('gem-120000-cccc');
  });

  it('filters by tool', () => {
    saveMultiple();
    const list = stateModule.listExecutions({ tool: 'gemini' });
    expect(list).toHaveLength(2);
    expect(list.every((r: any) => r.tool === 'gemini')).toBe(true);
  });

  it('filters by status', () => {
    saveMultiple();
    const list = stateModule.listExecutions({ status: 'error' });
    expect(list).toHaveLength(1);
    expect(list[0].tool).toBe('qwen');
  });

  it('combines tool and status filters', () => {
    saveMultiple();
    const list = stateModule.listExecutions({ tool: 'gemini', status: 'success' });
    expect(list).toHaveLength(2);
  });

  it('returns empty array when no executions exist', () => {
    const list = stateModule.listExecutions();
    expect(list).toEqual([]);
  });

  it('returns empty array when directory does not exist', () => {
    const list = stateModule.listExecutions();
    expect(list).toEqual([]);
  });

  it('skips corrupted files gracefully', () => {
    saveMultiple();
    writeFileSync(join(EXECUTIONS_DIR, 'corrupt.json'), '{bad json');
    const list = stateModule.listExecutions();
    expect(list).toHaveLength(4); // only the 4 valid ones
  });

  it('skips non-JSON files', () => {
    saveMultiple();
    writeFileSync(join(EXECUTIONS_DIR, 'notes.txt'), 'some notes');
    const list = stateModule.listExecutions();
    expect(list).toHaveLength(4);
  });
});

// ── deleteExecution ──────────────────────────────────────────────────

describe('deleteExecution', () => {
  it('deletes an existing execution record', () => {
    const record = makeRecord();
    stateModule.saveExecution(record);

    const filePath = join(EXECUTIONS_DIR, `${record.id}.json`);
    expect(existsSync(filePath)).toBe(true);

    const result = stateModule.deleteExecution(record.id);
    expect(result).toBe(true);
    expect(existsSync(filePath)).toBe(false);
  });

  it('returns false for non-existent execution', () => {
    const result = stateModule.deleteExecution('nonexistent-id');
    expect(result).toBe(false);
  });

  it('returns false when directory does not exist', () => {
    const result = stateModule.deleteExecution('some-id');
    expect(result).toBe(false);
  });
});

// ── Conversation Path Helpers ──────────────────────────────────────────

const CONVERSATIONS_DIR = join(VAULT_ROOT, '.orion', 'ccw', 'conversations');

describe('getConversationsDir', () => {
  it('returns vault-aware conversations path', () => {
    const dir = stateModule.getConversationsDir();
    expect(dir).toBe(CONVERSATIONS_DIR);
  });

  it('falls back to ~/Orion when no vault', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const mod = await import('../../../../src-tauri/sidecar/ccw/cli/state.mjs');
    const dir = mod.getConversationsDir();
    expect(dir).toContain('Orion');
    expect(dir).toContain(join('.orion', 'ccw', 'conversations'));
  });
});

describe('getConversationsDirForWrite', () => {
  it('returns vault-aware conversations path when vault active', () => {
    const dir = stateModule.getConversationsDirForWrite();
    expect(dir).toBe(CONVERSATIONS_DIR);
  });

  it('returns null when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const mod = await import('../../../../src-tauri/sidecar/ccw/cli/state.mjs');
    const result = mod.getConversationsDirForWrite();
    expect(result).toBeNull();
  });
});

// ── saveConversation ────────────────────────────────────────────────

function makeTurn(overrides: Record<string, any> = {}): any {
  return {
    turn: 1,
    prompt: 'What files are in this directory?',
    output: {
      stdout: 'file1.ts\nfile2.ts',
      structured: [{ type: 'text', content: 'file1.ts\nfile2.ts' }],
    },
    timestamp: '2026-03-22T10:00:00.000Z',
    status: 'success',
    duration_ms: 800,
    ...overrides,
  };
}

function makeConversation(overrides: Record<string, any> = {}): any {
  return {
    id: 'gem-143022-x7k2',
    tool: 'gemini',
    turns: [makeTurn()],
    created: '2026-03-22T10:00:00.000Z',
    updated: '2026-03-22T10:00:00.000Z',
    ...overrides,
  };
}

describe('saveConversation', () => {
  it('saves a conversation record as JSON file', () => {
    const conv = makeConversation();
    const result = stateModule.saveConversation(conv);
    expect(result).toBe(true);

    const filePath = join(CONVERSATIONS_DIR, `${conv.id}.json`);
    expect(existsSync(filePath)).toBe(true);

    const saved = JSON.parse(readFileSync(filePath, 'utf-8'));
    expect(saved.id).toBe(conv.id);
    expect(saved.tool).toBe('gemini');
    expect(saved.turns).toHaveLength(1);
    expect(saved.turns[0].prompt).toBe('What files are in this directory?');
  });

  it('creates conversations directory if needed', () => {
    expect(existsSync(CONVERSATIONS_DIR)).toBe(false);
    stateModule.saveConversation(makeConversation());
    expect(existsSync(CONVERSATIONS_DIR)).toBe(true);
  });

  it('returns false when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const mod = await import('../../../../src-tauri/sidecar/ccw/cli/state.mjs');
    const result = mod.saveConversation(makeConversation());
    expect(result).toBe(false);
  });

  it('overwrites existing conversation with same ID', () => {
    stateModule.saveConversation(makeConversation());

    const updated = makeConversation({
      turns: [makeTurn(), makeTurn({ turn: 2, prompt: 'Show me file1.ts' })],
      updated: '2026-03-22T10:05:00.000Z',
    });
    stateModule.saveConversation(updated);

    const filePath = join(CONVERSATIONS_DIR, `${updated.id}.json`);
    const saved = JSON.parse(readFileSync(filePath, 'utf-8'));
    expect(saved.turns).toHaveLength(2);
    expect(saved.updated).toBe('2026-03-22T10:05:00.000Z');
  });
});

// ── loadConversation ────────────────────────────────────────────────

describe('loadConversation', () => {
  it('loads an existing conversation', () => {
    stateModule.saveConversation(makeConversation());
    const loaded = stateModule.loadConversation('gem-143022-x7k2');
    expect(loaded).not.toBeNull();
    expect(loaded.id).toBe('gem-143022-x7k2');
    expect(loaded.tool).toBe('gemini');
    expect(loaded.turns).toHaveLength(1);
  });

  it('returns null for non-existent ID', () => {
    const result = stateModule.loadConversation('nonexistent-id');
    expect(result).toBeNull();
  });

  it('returns null when conversations dir does not exist', () => {
    const result = stateModule.loadConversation('some-id');
    expect(result).toBeNull();
  });

  it('returns null for corrupted JSON', () => {
    mkdirSync(CONVERSATIONS_DIR, { recursive: true });
    writeFileSync(join(CONVERSATIONS_DIR, 'bad-id.json'), 'not json!!!');
    const result = stateModule.loadConversation('bad-id');
    expect(result).toBeNull();
  });
});

// ── appendTurn ──────────────────────────────────────────────────────

describe('appendTurn', () => {
  it('appends a turn to an existing conversation', () => {
    stateModule.saveConversation(makeConversation());

    const newTurn = makeTurn({
      turn: 2,
      prompt: 'Show me file1.ts contents',
      output: { stdout: 'const x = 1;' },
      timestamp: '2026-03-22T10:05:00.000Z',
    });

    const updated = stateModule.appendTurn('gem-143022-x7k2', newTurn);
    expect(updated).not.toBeNull();
    expect(updated.turns).toHaveLength(2);
    expect(updated.turns[1].prompt).toBe('Show me file1.ts contents');
    expect(updated.updated).toBe('2026-03-22T10:05:00.000Z');
  });

  it('persists the appended turn to disk', () => {
    stateModule.saveConversation(makeConversation());

    const newTurn = makeTurn({
      turn: 2,
      prompt: 'Second turn',
      timestamp: '2026-03-22T10:10:00.000Z',
    });
    stateModule.appendTurn('gem-143022-x7k2', newTurn);

    // Re-load from disk to verify persistence
    const loaded = stateModule.loadConversation('gem-143022-x7k2');
    expect(loaded.turns).toHaveLength(2);
    expect(loaded.turns[1].prompt).toBe('Second turn');
  });

  it('auto-creates conversation from execution record when no conversation exists', () => {
    // Save an execution record first (provides metadata)
    stateModule.saveExecution(makeRecord({
      id: 'gem-200000-auto',
      tool: 'gemini',
    }));

    const turn = makeTurn({
      turn: 1,
      prompt: 'First turn via appendTurn',
      timestamp: '2026-03-22T11:00:00.000Z',
    });

    const result = stateModule.appendTurn('gem-200000-auto', turn);
    expect(result).not.toBeNull();
    expect(result.id).toBe('gem-200000-auto');
    expect(result.tool).toBe('gemini');
    expect(result.turns).toHaveLength(1);
    expect(result.turns[0].prompt).toBe('First turn via appendTurn');
  });

  it('returns null when no conversation and no execution record exists', () => {
    const turn = makeTurn({ turn: 1, prompt: 'orphan turn' });
    const result = stateModule.appendTurn('nonexistent-id', turn);
    expect(result).toBeNull();
  });

  it('returns null when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const mod = await import('../../../../src-tauri/sidecar/ccw/cli/state.mjs');
    const turn = makeTurn({ turn: 1 });
    const result = mod.appendTurn('some-id', turn);
    expect(result).toBeNull();
  });

  it('updates the conversation updated timestamp from the turn', () => {
    stateModule.saveConversation(makeConversation({
      created: '2026-03-22T10:00:00.000Z',
      updated: '2026-03-22T10:00:00.000Z',
    }));

    const turn = makeTurn({
      turn: 2,
      timestamp: '2026-03-22T12:30:00.000Z',
    });

    const updated = stateModule.appendTurn('gem-143022-x7k2', turn);
    expect(updated.updated).toBe('2026-03-22T12:30:00.000Z');
    // Created should NOT change
    expect(updated.created).toBe('2026-03-22T10:00:00.000Z');
  });
});

// ── getNativeSessionId ──────────────────────────────────────────────

describe('getNativeSessionId', () => {
  it('returns nativeSessionId from execution record', () => {
    stateModule.saveExecution(makeRecord({
      id: 'gem-150000-nsid',
      nativeSessionId: 'native-abc-123',
    }));

    const sid = stateModule.getNativeSessionId('gem-150000-nsid');
    expect(sid).toBe('native-abc-123');
  });

  it('returns null when execution has no nativeSessionId', () => {
    stateModule.saveExecution(makeRecord({
      id: 'gem-160000-none',
    }));

    const sid = stateModule.getNativeSessionId('gem-160000-none');
    expect(sid).toBeNull();
  });

  it('returns null when execution record does not exist', () => {
    const sid = stateModule.getNativeSessionId('nonexistent-id');
    expect(sid).toBeNull();
  });
});
