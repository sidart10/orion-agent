/**
 * Pi Dispatch Visibility Tests (VAL-006)
 *
 * The three Pi agent-dispatch surfaces must all honour agent visibility
 * (effective `subagent` / `both` dispatchable; explicit `chat`-only excluded)
 * and must exclude archived agents:
 *
 *   1. pi-agent-loader.mjs :: loadAgentCatalog   — feeds the Pi system-prompt
 *      <available_agents> advertisement (spawn target list) + the agents_list
 *      / spawn_subagent compact list (via the same cached catalog).
 *   2. pi-tools.mjs :: buildCompactAgentList     — spawn_subagent description +
 *      agents_list output (defense-in-depth filter on the catalog).
 *   3. pi-subagent-runner.mjs :: runSubagent     — rejects a chat-only target
 *      slug, mirroring the existing archive-guard rejection shape.
 *
 * Mirrors VAL-005 (Claude-side claude-agents-map.mjs) for the Pi engine.
 *
 * Visibility default policy (agents/visibility.mjs):
 *   - explicit valid value wins
 *   - built-in CHAT_ALLOWLIST personas default to 'both'
 *   - other built-ins default to 'subagent'
 *   - vault/user agents default to 'both'
 * => Only an explicit `visibility: chat` in config.yaml excludes an agent
 *    from a dispatch surface.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

// ---------------------------------------------------------------------------
// Mock setup (hoisted) — required so runSubagent() can be invoked without a
// real LLM call. Mirrors pi-subagent-runner.spec.ts.
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const mockDispose = vi.fn();
  const mockAbort = vi.fn().mockResolvedValue(undefined);
  const mockPrompt = vi.fn();
  const mockSubscribe = vi.fn();
  const mockAgentState = { systemPrompt: '' };
  const mockSession = {
    dispose: mockDispose,
    abort: mockAbort,
    prompt: mockPrompt,
    waitForIdle: vi.fn().mockResolvedValue(undefined),
    subscribe: mockSubscribe,
    agent: { state: mockAgentState },
    // Spec 7 (F3): the migrated runner rides the REAL host→lifecycle→
    // pi-session stack, which sources final usage from getSessionStats.
    getSessionStats: vi.fn(() => ({
      tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 },
      cost: 0,
    })),
  };
  const mockGetModel = vi.fn().mockReturnValue({ provider: 'openrouter', modelId: 'test-model' });
  const mockCreateAgentSession = vi.fn().mockImplementation(async (options: any) => {
    const definitions = options.customTools || [];
    const byName = new Map(definitions.map((tool: any) => [tool.name, tool]));
    return {
      session: {
        ...mockSession,
        getActiveToolNames: () => [...(options.tools || [])],
        getAllTools: () => definitions,
        getToolDefinition: (name: string) => byName.get(name),
      },
      extensionsResult: {},
    };
  });
  const mockInMemory = vi.fn().mockReturnValue({});

  const makeTool = (name: string, description: string) => ({
    name,
    description,
    parameters: { type: 'object', properties: {} },
    execute: vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] })),
  });
  const mockCreateCodingTools = vi.fn((_cwd: string) => [
    makeTool('read', 'Read files'),
    makeTool('bash', 'Run commands'),
    makeTool('write', 'Write files'),
    makeTool('edit', 'Edit files'),
  ]);
  const mockCreateReadTool = vi.fn((_cwd: string) => makeTool('read', 'Read files'));
  const mockCreateWriteTool = vi.fn((_cwd: string) => makeTool('write', 'Write files'));
  const mockCreateEditTool = vi.fn((_cwd: string) => makeTool('edit', 'Edit files'));
  const mockCreateBashTool = vi.fn((_cwd: string) => makeTool('bash', 'Run commands'));
  const mockCreateGrepTool = vi.fn((_cwd: string) => makeTool('grep', 'Search'));
  const mockCreateFindTool = vi.fn((_cwd: string) => makeTool('find', 'Find'));
  const mockCreateLsTool = vi.fn((_cwd: string) => makeTool('ls', 'List'));
  const mockSettingsInMemory = vi.fn((_opts?: unknown) => ({
    __settings: true,
  }));
  const mockDefaultResourceLoader = vi.fn(function (opts: unknown) {
    // @ts-expect-error — test mock assigns instance state
    this.__opts = opts;
    // @ts-expect-error — test mock
    this.reload = vi.fn(async () => {});
    // @ts-expect-error — test mock
    this.getSkills = vi.fn(() => ({ skills: [], diagnostics: [] }));
    // @ts-expect-error — test mock
    this.getAgentsFiles = vi.fn(() => ({ agentsFiles: [] }));
  });

  const piCodingAgentFactory = () => ({
    createAgentSession: mockCreateAgentSession,
    codingTools: [],
    createCodingTools: mockCreateCodingTools,
    createReadTool: mockCreateReadTool,
    createWriteTool: mockCreateWriteTool,
    createEditTool: mockCreateEditTool,
    createBashTool: mockCreateBashTool,
    createGrepTool: mockCreateGrepTool,
    createFindTool: mockCreateFindTool,
    createLsTool: mockCreateLsTool,
    DefaultResourceLoader: mockDefaultResourceLoader,
    SessionManager: { inMemory: mockInMemory },
    SettingsManager: { inMemory: mockSettingsInMemory },
  });

  const piAiFactory = () => ({
    getModel: mockGetModel,
  });

  return {
    mockCreateAgentSession,
    mockPrompt,
    mockSubscribe,
    mockSession,
    piCodingAgentFactory,
    piAiFactory,
  };
});

const mockModelRegistry = {
  find: vi.fn().mockReturnValue(null),
  hasConfiguredAuth: vi.fn().mockReturnValue(false),
};
vi.mock('../../../../src-tauri/sidecar/engine/pi-model-registry.mjs', () => ({
  getOrCreateModelRegistry: () => ({
    modelRegistry: mockModelRegistry,
    authStorage: {},
  }),
  resetModelRegistry: vi.fn(),
  // pi-session.mjs imports the constant for the F4 substitution guard —
  // a mock factory missing an accessed named export throws under vitest.
  ORION_ANTHROPIC_PROVIDER: 'orion-anthropic',
}));

vi.mock('@earendil-works/pi-ai/compat', mocks.piAiFactory);
vi.mock('@earendil-works/pi-coding-agent', mocks.piCodingAgentFactory);
vi.mock('../../../../src-tauri/sidecar/engine/openrouter-guard.mjs', () => ({
  applyOpenRouterGuard: vi.fn((m: unknown) => m),
  readOpenRouterLockSlugs: vi.fn(async () => []),
}));
vi.mock('../../../../src-tauri/sidecar/usage-reporter.mjs', () => ({
  isPiProviderByok: vi.fn(() => false),
}));
vi.mock('../../../../src-tauri/sidecar/continuity/store.mjs', () => ({
  recordSubagentContinuity: vi.fn(async () => ({})),
  updateContinuity: vi.fn(async () => ({})),
}));

import { runSubagent as runSubagentRaw } from '../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs';
import {
  createRunPolicyContext,
  deriveChildRunPolicyContext,
} from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

let tempDir: string;
let agentsDir: string;

function runSubagent(agentName: string, task: string, options: Record<string, any> = {}) {
  const activeRules: unknown[] = [];
  const parent = createRunPolicyContext({
    schemaVersion: 2,
    processGeneration: 42,
    accessMode: 'sandboxed',
    workspaceRoot: tempDir,
    containmentRoot: tempDir,
    projectPath: tempDir,
    ruleRevision: 1,
    ruleGeneration: createHash('sha256').update(JSON.stringify(activeRules)).update('\n').update('[]').digest('hex'),
    securityRevision: 2,
    activeRules,
    pathGrants: [],
    userAvailable: true,
  });
  const child = deriveChildRunPolicyContext(parent, { requestedCwd: tempDir });
  return runSubagentRaw(agentName, task, {
    ...options,
    cwd: child.executionCwd,
    canUseTool: options.canUseTool || vi.fn(),
    runPolicyContext: child,
  });
}

/**
 * Drive a successful child session: subscribe stores the callback, prompt
 * fires text_delta + message_end + agent_end so runSingleAttempt resolves.
 */
function simulateSessionSuccess(text = 'Result text', usage = { input: 10, output: 5 }) {
  mocks.mockSubscribe.mockImplementation((cb: (event: any) => void) => {
    (mocks.mockSession as any)._cb = cb;
  });
  mocks.mockPrompt.mockImplementation(async () => {
    const cb = (mocks.mockSession as any)._cb;
    if (cb) {
      cb({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', text },
      });
      cb({ type: 'message_end', message: { usage } });
      cb({ type: 'agent_end', messages: [] });
    }
  });
}

/** Write a folder-layout agent (config.yaml + AGENTS.md). */
function writeFolderAgent(slug: string, config: string, body = 'Body') {
  const dir = join(agentsDir, slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), body);
  writeFileSync(join(dir, 'config.yaml'), config);
}

/** Create a minimal agents DB with the provided (slug, is_archived) rows. */
async function makeAgentsDb(rows: Array<{ slug: string; archived: boolean }>) {
  const { createRequire } = await import('module');
  const require_ = createRequire(import.meta.url);
  const { DatabaseSync } = require_('node:sqlite');
  const dbPath = join(tempDir, `agents-${Math.random().toString(36).slice(2)}.db`);
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE agents (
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
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  for (const r of rows) {
    db.prepare(
      'INSERT INTO agents (id, name, slug, description, source_path, is_archived) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(`agent_${r.slug}`, r.slug, r.slug, 'desc', `/x/${r.slug}`, r.archived ? 1 : 0);
  }
  db.close();
  return dbPath;
}

async function clearCaches() {
  const loader = await import('../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs');
  loader.clearAgentCache();
  const cache = await import('../../../../src-tauri/sidecar/agents/archive-cache.mjs');
  cache.invalidateAll();
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'orion-pi-dispatch-vis-test-'));
  agentsDir = join(tempDir, 'agents');
  mkdirSync(agentsDir, { recursive: true });
  vi.clearAllMocks();
  simulateSessionSuccess();
  await clearCaches();
});

afterEach(async () => {
  await clearCaches();
  delete process.env.ORION_DB_PATH;
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = '';
  }
});

afterAll(() => {
  try {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

// ==========================================================================
// 3.2 — loadAgentCatalog excludes chat-only + archived agents
// ==========================================================================

describe('loadAgentCatalog visibility + archive filter (VAL-006 / 3.2)', () => {
  it('excludes an agent with explicit visibility: chat', async () => {
    writeFolderAgent('chatty', 'name: chatty\ndescription: chat-only helper\nvisibility: chat');
    writeFolderAgent(
      'helper',
      'name: helper\ndescription: a dispatchable helper\nvisibility: subagent',
    );
    writeFolderAgent('both-agent', 'name: both-agent\ndescription: both\nvisibility: both');

    const { loadAgentCatalog } =
      await import('../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs');
    const catalog = loadAgentCatalog(agentsDir);
    const names = catalog.map((a: any) => a.name);

    expect(names).not.toContain('chatty');
    expect(names).toContain('helper');
    expect(names).toContain('both-agent');
  });

  it('keeps a vault agent with no visibility set (defaults to both)', async () => {
    writeFolderAgent('vaulty', 'name: vaulty\ndescription: vault default');

    const { loadAgentCatalog } =
      await import('../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs');
    const catalog = loadAgentCatalog(agentsDir);
    expect(catalog.map((a: any) => a.name)).toContain('vaulty');
  });

  it('excludes an archived agent even when visibility is dispatchable', async () => {
    process.env.ORION_DB_PATH = await makeAgentsDb([
      { slug: 'dusty', archived: true },
      { slug: 'fresh', archived: false },
    ]);
    await clearCaches();
    writeFolderAgent('dusty', 'name: dusty\ndescription: archived\nvisibility: both');
    writeFolderAgent('fresh', 'name: fresh\ndescription: active\nvisibility: both');

    const { loadAgentCatalog } =
      await import('../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs');
    const catalog = loadAgentCatalog(agentsDir);
    const names = catalog.map((a: any) => a.name);

    expect(names).not.toContain('dusty');
    expect(names).toContain('fresh');
  });
});

// ==========================================================================
// Cache invalidation — clearAgentCache() must reset _catalogCache
// (exercised by the agents_reload reload path via runAgentsReconcile).
// ==========================================================================

describe('loadAgentCatalog cache invalidation (VAL-006)', () => {
  it('re-reads after clearAgentCache so a newly-allowed agent appears', async () => {
    writeFolderAgent('late', 'name: late\ndescription: chat-only first\nvisibility: chat');

    const loader = await import('../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs');
    let catalog = loader.loadAgentCatalog(agentsDir);
    expect(catalog.map((a: any) => a.name)).not.toContain('late');

    // Flip the agent to dispatchable on disk, then invalidate (mirrors
    // runAgentsReconcile clearing the cache on `agents_reload`).
    writeFolderAgent('late', 'name: late\ndescription: now dispatchable\nvisibility: both');
    loader.clearAgentCache();

    catalog = loader.loadAgentCatalog(agentsDir);
    expect(catalog.map((a: any) => a.name)).toContain('late');
  });
});

// ==========================================================================
// 3.3 — buildCompactAgentList excludes chat-only + archived agents
// (spawn_subagent description + agents_list output)
// ==========================================================================

describe('buildCompactAgentList visibility + archive filter (VAL-006 / 3.3)', () => {
  it('does not advertise a chat-only agent in the compact list', async () => {
    writeFolderAgent('chatty', 'name: chatty\ndescription: chat-only helper\nvisibility: chat');
    writeFolderAgent('helper', 'name: helper\ndescription: dispatchable\nvisibility: subagent');

    const { __buildCompactAgentListForTest } =
      await import('../../../../src-tauri/sidecar/engine/pi-tools.mjs');
    // Warm the catalog cache before building the compact list.
    const { loadAgentCatalog } =
      await import('../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs');
    loadAgentCatalog(agentsDir);

    const list = __buildCompactAgentListForTest(agentsDir);
    expect(list).toContain('helper');
    expect(list).not.toContain('chatty');
  });

  it('does not advertise an archived agent in the compact list', async () => {
    process.env.ORION_DB_PATH = await makeAgentsDb([
      { slug: 'dusty', archived: true },
      { slug: 'fresh', archived: false },
    ]);
    await clearCaches();
    writeFolderAgent('dusty', 'name: dusty\ndescription: archived\nvisibility: both');
    writeFolderAgent('fresh', 'name: fresh\ndescription: active\nvisibility: both');

    const { __buildCompactAgentListForTest } =
      await import('../../../../src-tauri/sidecar/engine/pi-tools.mjs');
    const { loadAgentCatalog } =
      await import('../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs');
    loadAgentCatalog(agentsDir);

    const list = __buildCompactAgentListForTest(agentsDir);
    expect(list).toContain('fresh');
    expect(list).not.toContain('dusty');
  });
});

// ==========================================================================
// 3.4 — runSubagent rejects a chat-only target slug
// ==========================================================================

describe('runSubagent dispatchability guard (VAL-006 / 3.4)', () => {
  it('rejects a chat-only agent with a non-dispatchable rejection', async () => {
    writeFolderAgent(
      'chat-persona',
      'name: chat-persona\ndescription: chat-only persona\nvisibility: chat',
    );

    const emitFn = vi.fn();
    const result = await runSubagent('chat-persona', 'do work', {
      agentsDir,
      emit: emitFn,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
    });

    expect(result.exitCode).toBe(1);
    expect(result.error).toBeTruthy();
    expect(result.error).toContain('chat-persona');
    expect((result.error || '').toLowerCase()).toContain('dispatch');
    expect((result as any).code).toBe('AGENT_NOT_DISPATCHABLE');
    expect(result.agent).toBe('chat-persona');
    // The child session must NEVER have been created.
    expect(mocks.mockCreateAgentSession).not.toHaveBeenCalled();
    // start + complete still emitted so the rejection renders (mirrors archive guard).
    const startCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'subagentStart');
    const completeCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'subagentComplete');
    expect(startCall).toBeDefined();
    expect(completeCall).toBeDefined();
    expect(completeCall![0].isError).toBe(true);
  });

  it('allows a dispatchable (subagent) agent to spawn', async () => {
    writeFolderAgent('worker', 'name: worker\ndescription: dispatchable\nvisibility: subagent');

    const result = await runSubagent('worker', 'do work', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.error).toBeNull();
    expect(mocks.mockCreateAgentSession).toHaveBeenCalled();
  });

  it('allows a vault agent with no visibility set (defaults to both)', async () => {
    writeFolderAgent('vaulty', 'name: vaulty\ndescription: vault default');

    const result = await runSubagent('vaulty', 'do work', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.error).toBeNull();
    expect(mocks.mockCreateAgentSession).toHaveBeenCalled();
  });
});
