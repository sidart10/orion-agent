/**
 * Tests for `orion agent` CLI command group.
 *
 * Mirrors cron-cli.spec.ts: tests the exported `run()` directly with a real
 * in-memory SQLite DB (agents schema) and a mocked openDb/getConfig. Uses a
 * REAL temp vault folder so readAgentWorkspace runs against actual files —
 * this is what makes the "no-drift" assertion meaningful (the row sync writes
 * must deep-equal workspaceToDbRow(readAgentWorkspace(dir) tagged vault)).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';

// Acquire node builtins at RUNTIME via require, not static import. vitest 4.1's
// inline-transform of these CLI specs (server.deps.inline pulls them into the
// jsdom/client environment) chokes on a static `import ... from 'node:sqlite'`
// ("Cannot bundle built-in module"). The sidecar modules under test
// (db.mjs / initLoader.mjs) use exactly this createRequire('node:sqlite')
// pattern, so mirroring it keeps the spec out of vite's import-analysis path.
const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite') as typeof import('node:sqlite');
const { mkdtempSync, rmSync, mkdirSync, writeFileSync } = _require('fs') as typeof import('fs');
const { tmpdir } = _require('os') as typeof import('os');
const { join } = _require('path') as typeof import('path');

// --- Temp vault (created per-suite, slug folders written per-test) -----------
let vaultRoot: string;

// Mock getConfig to return our temp vault + an in-memory dbPath. vaultRoot is
// read lazily inside the factory so it reflects the per-suite temp dir.
vi.mock('../../../src-tauri/sidecar/cli/config.mjs', () => ({
  getConfig: vi.fn(() => ({
    dbPath: ':memory:',
    vaultRoot,
    firebaseUid: 'test-uid',
    appDataDir: '/mock/appdata',
    toolsDir: '/mock/tools',
    sidecarDir: '/mock/sidecar',
  })),
}));

// Mock openDb (cli/db.mjs) — return a proxy over the test DB whose close() is a
// no-op so the implementation cannot close the DB we still assert against.
vi.mock('../../../src-tauri/sidecar/cli/db.mjs', () => ({
  openDb: vi.fn(),
}));

// Capture stdout/stderr + process.exit.
let stdoutCapture: string[] = [];
let stderrCapture: string[] = [];
let exitCode: number | null = null;

let testDb: InstanceType<typeof DatabaseSync>;

// Full agents schema (runner.ts MIGRATION_0045_CREATE_AGENTS + 0052 visibility).
const AGENTS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    avatar_emoji TEXT,
    source_path TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'claude_sdk',
    model TEXT,
    custom_env TEXT,
    custom_args TEXT,
    mcp_config TEXT,
    max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
    is_archived INTEGER NOT NULL DEFAULT 0,
    visibility TEXT NOT NULL DEFAULT 'both',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`;

function createTestDb(): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(AGENTS_SCHEMA);
  return db;
}

/**
 * Write a valid folder-per-agent bundle into <vaultRoot>/agents/<slug>/.
 */
function writeAgentFolder(
  slug: string,
  config: Record<string, unknown> = {},
  opts: { agentsBody?: string; omitAgentsMd?: boolean; omitConfig?: boolean } = {},
): string {
  const dir = join(vaultRoot, 'agents', slug);
  mkdirSync(dir, { recursive: true });
  if (!opts.omitAgentsMd) {
    writeFileSync(join(dir, 'AGENTS.md'), opts.agentsBody ?? '# Agent body\n\nDo the thing.\n', 'utf8');
  }
  if (!opts.omitConfig) {
    const merged = {
      name: 'Test Agent',
      description: 'A test agent for the CLI sync verb.',
      ...config,
    };
    const yaml = Object.entries(merged)
      .map(([k, v]) => `${k}: ${typeof v === 'string' ? JSON.stringify(v) : v}`)
      .join('\n');
    writeFileSync(join(dir, 'config.yaml'), yaml + '\n', 'utf8');
  }
  return dir;
}

describe('orion agent CLI', () => {
  beforeEach(async () => {
    stdoutCapture = [];
    stderrCapture = [];
    exitCode = null;

    vaultRoot = mkdtempSync(join(tmpdir(), 'orion-agent-cli-test-'));
    mkdirSync(join(vaultRoot, 'agents'), { recursive: true });

    testDb = createTestDb();

    const { openDb } = await import('../../../src-tauri/sidecar/cli/db.mjs');
    const dbProxy = new Proxy(testDb, {
      get(target, prop) {
        if (prop === 'close') return () => {}; // no-op
        const val = (target as any)[prop];
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
    (openDb as ReturnType<typeof vi.fn>).mockReturnValue(dbProxy);

    vi.spyOn(process.stdout, 'write').mockImplementation((data: string | Uint8Array) => {
      stdoutCapture.push(String(data));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((data: string | Uint8Array) => {
      stderrCapture.push(String(data));
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exitCode = code ?? 0;
      throw new Error(`process.exit(${code})`);
    }) as unknown as typeof process.exit);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    try { testDb?.close(); } catch { /* ignore */ }
    try { rmSync(vaultRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  // =========================================================================
  // SYNC
  // =========================================================================

  describe('agent sync', () => {
    it('upserts the correct columns for a seeded vault folder', async () => {
      const dir = writeAgentFolder('my-helper', {
        name: 'My Helper',
        description: 'Helps with things.',
        avatar_emoji: '🤖',
        provider: 'claude_sdk',
        model: 'claude-sonnet-4-6',
        visibility: 'subagent',
      });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      await run('sync', ['my-helper'], {}, false);

      const out = stdoutCapture.join('');
      expect(out).toContain('Synced agent: agent_my-helper');

      const row = testDb
        .prepare('SELECT * FROM agents WHERE id = ?')
        .get('agent_my-helper') as Record<string, unknown>;

      expect(row).toBeDefined();
      expect(row.id).toBe('agent_my-helper');
      expect(row.name).toBe('My Helper');
      expect(row.slug).toBe('my-helper');
      expect(row.description).toBe('Helps with things.');
      expect(row.avatar_emoji).toBe('🤖');
      expect(row.source_path).toBe(dir);
      expect(row.provider).toBe('claude_sdk');
      expect(row.model).toBe('claude-sonnet-4-6');
      expect(row.visibility).toBe('subagent');
      expect(row.is_archived).toBe(0);
      expect(row.max_concurrent_runs).toBe(1);
    });

    it('writes model NULL when config omits it', async () => {
      writeAgentFolder('no-model', { name: 'No Model', description: 'No model set.' });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      await run('sync', ['no-model'], {}, false);

      const row = testDb
        .prepare('SELECT model, provider, visibility FROM agents WHERE id = ?')
        .get('agent_no-model') as Record<string, unknown>;
      expect(row.model).toBeNull();
      expect(row.provider).toBe('claude_sdk'); // default
      expect(row.visibility).toBe('both'); // vault default when unset
    });

    it('returns JSON result in json mode', async () => {
      writeAgentFolder('json-agent', { name: 'JSON Agent', description: 'Json desc.' });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      await run('sync', ['json-agent'], {}, true);

      const out = stdoutCapture.join('');
      const parsed = JSON.parse(out);
      expect(parsed.success).toBe(true);
      expect(parsed.id).toBe('agent_json-agent');
      expect(parsed.slug).toBe('json-agent');
      expect(parsed.name).toBe('JSON Agent');
      expect(parsed.visibility).toBe('both');
    });

    it('is idempotent — re-run yields the same row and preserves runtime columns', async () => {
      writeAgentFolder('idem', { name: 'Idem', description: 'Idempotent agent.', model: 'claude-haiku-4-5' });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      await run('sync', ['idem'], {}, false);

      // Simulate a runtime-only mutation that the reconcile/sync must NOT clobber.
      testDb
        .prepare("UPDATE agents SET custom_env = ?, max_concurrent_runs = ?, is_archived = ? WHERE id = ?")
        .run('{"FOO":"bar"}', 5, 0, 'agent_idem');

      const before = testDb.prepare('SELECT * FROM agents WHERE id = ?').get('agent_idem') as Record<string, unknown>;

      // Re-run sync (idempotent).
      await run('sync', ['idem'], {}, false);

      const after = testDb.prepare('SELECT * FROM agents WHERE id = ?').get('agent_idem') as Record<string, unknown>;

      // Only one row.
      const count = (testDb.prepare('SELECT COUNT(*) AS c FROM agents').get() as { c: number }).c;
      expect(count).toBe(1);

      // Derived columns stable.
      expect(after.name).toBe(before.name);
      expect(after.description).toBe(before.description);
      expect(after.model).toBe(before.model);
      expect(after.provider).toBe(before.provider);
      expect(after.visibility).toBe(before.visibility);

      // Runtime-only columns preserved on conflict (ON CONFLICT DO UPDATE omits them).
      expect(after.custom_env).toBe('{"FOO":"bar"}');
      expect(after.max_concurrent_runs).toBe(5);
      expect(after.is_archived).toBe(0);
    });

    it('NO DRIFT — the synced row matches workspaceToDbRow(readAgentWorkspace(dir) tagged vault)', async () => {
      const dir = writeAgentFolder('drift-check', {
        name: 'Drift Check',
        description: 'Drift assertion agent.',
        avatar_emoji: '🧪',
        model: 'claude-sonnet-4-6',
        visibility: 'both',
      });

      // Independently derive the expected row using the SAME loader path the CLI uses.
      const { readAgentWorkspace } = await import('../../../src-tauri/sidecar/agents/loader.mjs');
      const { workspaceToDbRow } = await import('../../../src-tauri/sidecar/agents/initLoader.mjs');
      const ws = readAgentWorkspace(dir) as any;
      expect(ws).toBeTruthy();
      ws.sourceLayer = 'vault';
      const expected = workspaceToDbRow(ws);

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      await run('sync', ['drift-check'], {}, false);

      const row = testDb.prepare('SELECT * FROM agents WHERE id = ?').get('agent_drift-check') as Record<string, unknown>;

      // The columns sync wrote (excluding timestamps/runtime defaults) must equal
      // the loader-derived row exactly — zero drift vs the reconcile / Rust ref.
      expect({
        id: row.id,
        name: row.name,
        slug: row.slug,
        description: row.description,
        avatarEmoji: row.avatar_emoji,
        sourcePath: row.source_path,
        provider: row.provider,
        model: row.model,
        visibility: row.visibility,
      }).toEqual({
        id: expected.id,
        name: expected.name,
        slug: expected.slug,
        description: expected.description,
        avatarEmoji: expected.avatarEmoji,
        sourcePath: expected.sourcePath,
        provider: expected.provider,
        model: expected.model,
        visibility: expected.visibility,
      });
    });

    it('FAILS LOUDLY when the agent folder is missing', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      try {
        await run('sync', ['does-not-exist'], {}, false);
      } catch { /* process.exit throws */ }

      expect(exitCode).toBe(1);
      const err = stderrCapture.join('');
      expect(err).toContain('Invalid or missing agent folder');

      // Nothing written.
      const count = (testDb.prepare('SELECT COUNT(*) AS c FROM agents').get() as { c: number }).c;
      expect(count).toBe(0);
    });

    it('FAILS LOUDLY when AGENTS.md is missing', async () => {
      writeAgentFolder('no-body', { name: 'No Body', description: 'Missing AGENTS.md' }, { omitAgentsMd: true });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      try {
        await run('sync', ['no-body'], {}, false);
      } catch { /* process.exit throws */ }

      expect(exitCode).toBe(1);
    });

    it('FAILS LOUDLY when config.yaml lacks a description', async () => {
      // name present, description missing → parseConfigYaml returns null → readAgentWorkspace null.
      const dir = join(vaultRoot, 'agents', 'no-desc');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'AGENTS.md'), '# Body\n', 'utf8');
      writeFileSync(join(dir, 'config.yaml'), 'name: "No Desc"\n', 'utf8');

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      try {
        await run('sync', ['no-desc'], {}, false);
      } catch { /* process.exit throws */ }

      expect(exitCode).toBe(1);
    });

    it('errors when no slug is provided', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      try {
        await run('sync', [], {}, false);
      } catch { /* process.exit throws */ }

      expect(exitCode).toBe(1);
    });

    it('returns JSON error in json mode on invalid folder', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      try {
        await run('sync', ['missing'], {}, true);
      } catch { /* process.exit throws */ }

      const out = stdoutCapture.join('');
      const parsed = JSON.parse(out);
      expect(parsed.error).toBeDefined();
      expect(exitCode).toBe(1);
    });
  });

  // =========================================================================
  // LIST
  // =========================================================================

  describe('agent list', () => {
    function insertAgentRow(overrides: Record<string, unknown> = {}) {
      const defaults = {
        id: 'agent_seed',
        name: 'Seed Agent',
        slug: 'seed',
        description: 'Seeded',
        avatar_emoji: null,
        source_path: '/mock/agents/seed',
        provider: 'claude_sdk',
        model: null,
        visibility: 'both',
        is_archived: 0,
      };
      const row = { ...defaults, ...overrides };
      const cols = Object.keys(row).join(', ');
      const placeholders = Object.keys(row).map(() => '?').join(', ');
      testDb.prepare(`INSERT INTO agents (${cols}) VALUES (${placeholders})`).run(...Object.values(row) as any);
    }

    it('returns (no results) when no agents exist', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      await run('list', [], {}, false);
      expect(stdoutCapture.join('')).toContain('no results');
    });

    it('lists only non-archived agents in table format', async () => {
      insertAgentRow({ id: 'agent_alpha', slug: 'alpha', name: 'Alpha' });
      insertAgentRow({ id: 'agent_beta', slug: 'beta', name: 'Beta' });
      insertAgentRow({ id: 'agent_gone', slug: 'gone', name: 'Archived One', is_archived: 1 });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      await run('list', [], {}, false);

      const out = stdoutCapture.join('');
      expect(out).toContain('Alpha');
      expect(out).toContain('Beta');
      expect(out).not.toContain('Archived One');
    });

    it('returns a JSON array in json mode (non-archived only)', async () => {
      insertAgentRow({ id: 'agent_j1', slug: 'j1', name: 'J One', visibility: 'chat' });
      insertAgentRow({ id: 'agent_j2', slug: 'j2', name: 'J Two', is_archived: 1 });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      await run('list', [], {}, true);

      const out = stdoutCapture.join('');
      const parsed = JSON.parse(out);
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed.length).toBe(1);
      expect(parsed[0].name).toBe('J One');
      expect(parsed[0].slug).toBe('j1');
      expect(parsed[0].visibility).toBe('chat');
    });
  });

  // =========================================================================
  // UNKNOWN COMMAND
  // =========================================================================

  describe('unknown subcommand', () => {
    it('exits with error for an unknown subcommand', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      try {
        await run('frobnicate', [], {}, false);
      } catch { /* process.exit throws */ }
      expect(exitCode).toBe(1);
    });

    it('exits with error when no subcommand given', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/agent.mjs');
      try {
        await run(null, [], {}, false);
      } catch { /* process.exit throws */ }
      expect(exitCode).toBe(1);
    });
  });
});
