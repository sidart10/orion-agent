/**
 * Tests for buildNeutralMcpCatalog (Spec 2 / mega-plan Task 5) — the
 * engine-neutral MCP catalog that replaced query/assemble-mcp-servers.mjs.
 *
 * Every invariant the old assemble-mcp-servers.spec.ts pinned is restated
 * here against the catalog fields, plus the new catalog-only pins
 * (surfaceDigest determinism + secret hygiene, declarative trust set,
 * spawn-gate materialised in the raw defs).
 *
 * IMPORTANT: the four internal tool factories are NOT mocked — the catalog
 * spec exercises REAL raw defs (schemas + handlers surviving without SDK
 * `tool()` wrapping is part of the contract). The single exception is a
 * pass-through wrapper around `buildMemoryToolDefs` that can be flipped to
 * throw, so the memory-factory-failure branch (fail-open, R-β1 entry left
 * in place) is testable at all.
 *
 * Invariant map (brief Part 3):
 *   inv-1  C3 trust set (canvas/orion/orion-tools/plugins/web)
 *   inv-2  plugin trust loop + script tools + skills emit
 *   inv-3  R-β1 bridge Map ordering + fail-open subsystems
 *   inv-4  H1 spawn gate (Option A non-registration in the raw defs)
 *   inv-5  web servers key-gated + headless fail-closed
 *   inv-6  external pipeline LOCKED order + de-trust from RAW config
 *   inv-7  externalConfig outer-shape/by-reference contract (Pi parity)
 *   inv-8  CCW registry fail-open + enabledCliExclusions
 *   digest surfaceDigest deterministic + secret-free
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import os from 'os';

// ---------------------------------------------------------------------------
// Mock surface — module boundaries only; the four factories stay REAL.
// ---------------------------------------------------------------------------

const emitMock = vi.fn();
const logMock = vi.fn();
vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: (...a: unknown[]) => emitMock(...a),
  log: (...a: unknown[]) => logMock(...a),
}));

const loadMcpConfigMock = vi.fn(() => ({ mcpServers: {} }));
const serverHasRequiredEnvVarsMock = vi.fn((_cfg?: { command?: string }) => true);
vi.mock('../../../../src-tauri/sidecar/config/mcp-loader.mjs', () => ({
  loadMcpConfig: (...a: unknown[]) => loadMcpConfigMock(...(a as [])),
  serverHasRequiredEnvVars: (...a: unknown[]) =>
    serverHasRequiredEnvVarsMock(...(a as [{ command?: string }])),
}));

const probeHealthStatuses = new Map<string, { status: string; reason?: string | null }>();
const loadMcpProbeHealthSnapshotMock = vi.fn(() => ({
  dbAvailable: true,
  statuses: probeHealthStatuses,
  total: probeHealthStatuses.size,
}));
vi.mock('../../../../src-tauri/sidecar/config/mcp-probe-store.mjs', () => ({
  loadMcpProbeHealthSnapshot: (...a: unknown[]) => loadMcpProbeHealthSnapshotMock(...(a as [])),
}));

// Plugin loader — injected installedPlugins per test (paths point at REAL
// temp dirs so the plugin loop reads real .mcp.json/agents/skills content).
const seedBundledPluginsMock = vi.fn(async () => undefined);
const syncBundledPluginsMock = vi.fn(async () => undefined);
const discoverPluginsMock = vi.fn<() => Promise<unknown[]>>(async () => []);
vi.mock('../../../../src-tauri/sidecar/plugins/plugin-loader.mjs', () => ({
  seedBundledPlugins: (...a: unknown[]) => seedBundledPluginsMock(...(a as [])),
  syncBundledPlugins: (...a: unknown[]) => syncBundledPluginsMock(...(a as [])),
  discoverPlugins: (...a: unknown[]) => discoverPluginsMock(...(a as [])),
}));

const loadPluginToolsMock = vi.fn(() => new Map<string, unknown[]>());
vi.mock('../../../../src-tauri/sidecar/plugins/tool-loader.mjs', () => ({
  loadPluginTools: (...a: unknown[]) => loadPluginToolsMock(...(a as [])),
}));

const registerAgentKeywordsMock = vi.fn();
vi.mock('../../../../src-tauri/sidecar/subagent/detection.mjs', () => ({
  registerAgentKeywords: (...a: unknown[]) => registerAgentKeywordsMock(...(a as [])),
}));

const createInvokeBridgeMock = vi.fn((_emit: unknown) => ({
  invoke: vi.fn(async () => []),
  handleResult: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/memory/invoke.mjs', () => ({
  createInvokeBridge: (...a: unknown[]) => createInvokeBridgeMock(...(a as [unknown])),
}));

const createModeRegistryMock = vi.fn(() => ({ kind: 'mode-registry' }));
vi.mock('../../../../src-tauri/sidecar/ccw/services/mode-registry.mjs', () => ({
  createModeRegistry: (...a: unknown[]) => createModeRegistryMock(...(a as [])),
}));

// detectBrokenOAuth — the catalog's ONLY oauth touchpoint (injection itself
// moved to claude-mcp-adapter). Driven per-test via brokenAuthServers.
const brokenAuthServers = new Set<string>();
const detectBrokenOAuthMock = vi.fn(
  async (_servers: Record<string, unknown>, _opts: Record<string, unknown>) =>
    new Set(brokenAuthServers),
);
vi.mock('../../../../src-tauri/sidecar/engine/mcp-oauth/claude-header-injection.mjs', () => ({
  detectBrokenOAuth: (...a: unknown[]) =>
    detectBrokenOAuthMock(...(a as [Record<string, unknown>, Record<string, unknown>])),
  injectOAuthHeaders: vi.fn(async (servers: Record<string, unknown>) => ({
    servers,
    brokenAuth: new Set(),
  })),
}));

// memory/tools.mjs — PASS-THROUGH to the real module. Real defs flow in every
// test; `memoryFail.fail = true` flips the builder to throw so the fail-open
// branch (group absent, R-β1 entry left in place) is exercisable.
const memoryFail = vi.hoisted(() => ({ fail: false }));
vi.mock('../../../../src-tauri/sidecar/memory/tools.mjs', async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  return {
    ...real,
    buildMemoryToolDefs: (...args: unknown[]) => {
      if (memoryFail.fail) throw new Error('memory factory boom');
      return (real.buildMemoryToolDefs as (...a: unknown[]) => unknown)(...args);
    },
  };
});

// ---------------------------------------------------------------------------
// SUT (after all vi.mock declarations)
// ---------------------------------------------------------------------------
import {
  buildNeutralMcpCatalog,
  buildSurfaceDigestInput,
} from '../../../../src-tauri/sidecar/query/neutral-mcp-catalog.mjs';
import { parseMcpToolName } from '../../../../src-tauri/sidecar/tool-naming.mjs';

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

const tempDirs: string[] = [];
function makePluginDir(
  name: string,
  {
    mcpServers,
    agents,
    skills,
  }: {
    mcpServers?: Record<string, unknown>;
    agents?: string[];
    skills?: string[];
  } = {},
): { name: string; path: string } {
  const dir = mkdtempSync(join(os.tmpdir(), `orion-catalog-plugin-${name}-`));
  tempDirs.push(dir);
  if (mcpServers) {
    writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers }));
  }
  if (agents && agents.length > 0) {
    mkdirSync(join(dir, 'agents'), { recursive: true });
    for (const a of agents) writeFileSync(join(dir, 'agents', `${a}.md`), `# ${a}`);
  }
  if (skills && skills.length > 0) {
    for (const s of skills) {
      mkdirSync(join(dir, 'skills', s), { recursive: true });
      writeFileSync(join(dir, 'skills', s, 'SKILL.md'), `# ${s}`);
    }
  }
  return { name, path: dir };
}

function baseCtx(overrides: Record<string, unknown> = {}) {
  return {
    id: 'req_1',
    options: {
      conversationId: 'conv_1',
      sessionType: 'chat',
      spawnDepth: 0,
      ...((overrides.options as Record<string, unknown>) || {}),
    },
    orionDir: '/orion',
    effectiveCwd: '/work',
    registryCliSlugs: [],
    disabledCliTools: new Set<string>(),
    ...overrides,
  };
}

async function build(
  ctxOverrides: Record<string, unknown> = {},
  bridges: Map<string, unknown> = new Map(),
) {
  return buildNeutralMcpCatalog(baseCtx(ctxOverrides), {
    activeMemoryBridges: bridges,
  });
}

const fakeSingleton = () => ({
  vaultRoot: '/vault',
  getProvider: vi.fn(),
  registerProvider: vi.fn(),
});

let savedEnv: NodeJS.ProcessEnv;
beforeEach(() => {
  savedEnv = { ...process.env };
  delete process.env.EXA_API_KEY;
  delete process.env.FIRECRAWL_API_KEY;
  delete process.env.ORION_CRON_JOB;
  // Point the web-server bin probe at an empty temp dir so the `.bin` probe
  // deterministically misses and falls back to the bare command name.
  process.env.ORION_SIDECAR_DIR = mkdtempSync(join(os.tmpdir(), 'orion-catalog-sidecar-'));
  tempDirs.push(process.env.ORION_SIDECAR_DIR);

  emitMock.mockReset();
  logMock.mockReset();
  loadMcpConfigMock.mockReset().mockReturnValue({ mcpServers: {} });
  serverHasRequiredEnvVarsMock.mockReset().mockReturnValue(true);
  probeHealthStatuses.clear();
  loadMcpProbeHealthSnapshotMock.mockClear();
  seedBundledPluginsMock.mockClear();
  syncBundledPluginsMock.mockClear();
  discoverPluginsMock.mockReset().mockResolvedValue([]);
  loadPluginToolsMock.mockReset().mockReturnValue(new Map());
  registerAgentKeywordsMock.mockReset();
  createInvokeBridgeMock.mockClear().mockImplementation(() => ({
    invoke: vi.fn(async () => []),
    handleResult: vi.fn(),
  }));
  createModeRegistryMock.mockReset().mockReturnValue({ kind: 'mode-registry' });
  detectBrokenOAuthMock.mockClear();
  brokenAuthServers.clear();
  memoryFail.fail = false;
});
afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
  for (const d of tempDirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
});

// ---------------------------------------------------------------------------
// inv-1 — C3 declarative trust set + real internal tool groups
// ---------------------------------------------------------------------------
describe('neutral catalog — inv-1: internal tool groups + trust set', () => {
  it('builds all 3 internal groups with REAL raw defs (zod schema + callable handler, no tool() wrapping)', async () => {
    const catalog = await build();

    for (const key of ['canvas', 'orion', 'orion-tools']) {
      const group = catalog.internalToolGroups.get(key);
      expect(group, `group ${key}`).toBeDefined();
      expect(group.source).toBe('orion');
      expect(group.tools.length).toBeGreaterThan(0);
      for (const def of group.tools) {
        expect(typeof def.name).toBe('string');
        expect(typeof def.handler).toBe('function');
        // Zod v4 schema object survives unwrapped (parseable marker: ~def or _zod).
        expect(def.schema).toBeTruthy();
        expect(typeof def.schema).toBe('object');
      }
      expect(catalog.internalServerNames.has(key)).toBe(true);
    }
    // Versions preserved for the adapter (canvas 2.0.0; the rest 1.0.0).
    expect(catalog.internalToolGroups.get('canvas').version).toBe('2.0.0');
    expect(catalog.internalToolGroups.get('orion').version).toBe('1.0.0');
    expect(catalog.internalToolGroups.get('orion-tools').version).toBe('1.0.0');
    // Known canonical tools present.
    const orionNames = catalog.internalToolGroups
      .get('orion')
      .tools.map((t: { name: string }) => t.name);
    expect(orionNames).toContain('knowledge_search');
    const canvasNames = catalog.internalToolGroups
      .get('canvas')
      .tools.map((t: { name: string }) => t.name);
    expect(canvasNames).toContain('canvas');
    const ccwNames = catalog.internalToolGroups
      .get('orion-tools')
      .tools.map((t: { name: string }) => t.name);
    expect(ccwNames).toContain('write_file');
    // The social publishing server was removed.
    expect(catalog.internalToolGroups.has('orion-social')).toBe(false);
    expect(catalog.internalServerNames.has('orion-social')).toBe(false);
  });

  it('annotations fidelity: canvas/orion/orion-tools defs carry annotations', async () => {
    const catalog = await build();
    const ccw = catalog.internalToolGroups.get('orion-tools').tools;
    const writeFile = ccw.find((t: { name: string }) => t.name === 'write_file');
    expect(writeFile.annotations).toEqual({
      readOnly: false,
      destructive: false,
      openWorld: false,
    });
  });

  it('each server appears exactly once and the internalServers log lists the trust set', async () => {
    const catalog = await build();
    const keys = [...catalog.internalToolGroups.keys()];
    expect(new Set(keys).size).toBe(keys.length);
    const trustLog = logMock.mock.calls
      .map((c) => String(c[0]))
      .find((m) => m.includes('Internal MCP servers (auto-trusted):'));
    expect(trustLog).toBeDefined();
    for (const key of keys) expect(trustLog).toContain(key);
  });
});

// ---------------------------------------------------------------------------
// inv-2 — plugin trust loop + script tools + skills
// ---------------------------------------------------------------------------
describe('neutral catalog — inv-2: plugin trust loop', () => {
  it('registers BOTH raw name and G20-sanitized `plugin_{name}_{server}` form; colon form absent', async () => {
    const plugin = makePluginDir('myplugin', {
      mcpServers: { customServer: { command: 'x', args: [] } },
    });
    discoverPluginsMock.mockResolvedValue([plugin]);

    const catalog = await build();

    expect(catalog.internalServerNames.has('customServer')).toBe(true);
    expect(catalog.internalServerNames.has('plugin_myplugin_customServer')).toBe(true);
    expect(catalog.internalServerNames.has('plugin:myplugin:customServer')).toBe(false);
    expect(catalog.installedPlugins).toHaveLength(1);
  });

  it('parseMcpToolName round-trip: SDK-emitted plugin tool resolves to a trusted server', async () => {
    const plugin = makePluginDir('foo', {
      mcpServers: { bar: { command: 'x', args: [] } },
    });
    discoverPluginsMock.mockResolvedValue([plugin]);

    const catalog = await build();

    const parsed = parseMcpToolName('mcp__plugin_foo_bar__tool');
    expect(parsed?.server).toBe('plugin_foo_bar');
    expect(catalog.internalServerNames.has(parsed!.server)).toBe(true);
  });

  it('skips disabled plugin servers, missing-env servers (checked on RAW config with ${CLAUDE_PLUGIN_ROOT} treated available)', async () => {
    const plugin = makePluginDir('p1', {
      mcpServers: {
        disabledServer: { command: 'x', disabled: true },
        missingEnvServer: { command: 'y', env: { KEY: '${MISSING_VAR}' } },
        rootedServer: { command: '${CLAUDE_PLUGIN_ROOT}/bin/run' },
      },
    });
    discoverPluginsMock.mockResolvedValue([plugin]);
    serverHasRequiredEnvVarsMock.mockImplementation((cfg) => cfg?.command !== 'y');

    const catalog = await build();

    expect(catalog.internalServerNames.has('disabledServer')).toBe(false);
    expect(catalog.internalServerNames.has('missingEnvServer')).toBe(false);
    expect(catalog.internalServerNames.has('rootedServer')).toBe(true);
    // T5: env check ran on the RAW config with ${CLAUDE_PLUGIN_ROOT} replaced
    // by the __AVAILABLE__ sentinel (never the expanded form).
    const rootedCall = serverHasRequiredEnvVarsMock.mock.calls.find((c) =>
      c[0]?.command?.includes('__AVAILABLE__'),
    );
    expect(rootedCall).toBeDefined();
  });

  it('duplicate ownership first-wins; RESERVED collision skipped with warn', async () => {
    const p1 = makePluginDir('alpha', {
      mcpServers: { shared: { command: 'a' }, orion: { command: 'reserved-grab' } },
    });
    const p2 = makePluginDir('beta', { mcpServers: { shared: { command: 'b' } } });
    discoverPluginsMock.mockResolvedValue([p1, p2]);

    const catalog = await build();

    expect(catalog.internalServerNames.has('shared')).toBe(true);
    expect(catalog.internalServerNames.has('plugin_alpha_shared')).toBe(true);
    // beta's duplicate skipped (first-wins).
    expect(catalog.internalServerNames.has('plugin_beta_shared')).toBe(false);
    const dupWarn = logMock.mock.calls
      .map((c) => String(c[0]))
      .find((m) => m.includes('defined by both'));
    expect(dupWarn).toContain('alpha');
    // 'orion' is a RESERVED built-in name — skipped with the collision warn.
    expect(catalog.internalServerNames.has('plugin_alpha_orion')).toBe(false);
    const reservedWarn = logMock.mock.calls
      .map((c) => String(c[0]))
      .find((m) => m.includes('collides with built-in'));
    expect(reservedWarn).toBeDefined();
  });

  it('plugin script tools: raw defs land as source:"plugin" groups with shared handler identity; collisions skipped', async () => {
    const plugin = makePluginDir('toolpack', {});
    discoverPluginsMock.mockResolvedValue([plugin]);
    const handler = vi.fn(async () => 'hi');
    const rawTool = {
      name: 'greet',
      description: 'greets',
      schema: {},
      handler,
    };
    loadPluginToolsMock.mockReturnValue(
      new Map([
        ['toolpack', [rawTool]],
        // Sanitizes to the SAME server key → collision → skipped.
        ['toolPACK', [{ ...rawTool, name: 'other' }]],
      ]),
    );

    const catalog = await build();

    const group = catalog.internalToolGroups.get('plugin-toolpack');
    expect(group).toBeDefined();
    expect(group.source).toBe('plugin');
    expect(group.version).toBeUndefined();
    expect(group.tools).toHaveLength(1);
    // Handler closure preserved BY IDENTITY (shared across engines).
    expect(group.tools[0].handler).toBe(handler);
    expect(catalog.internalServerNames.has('plugin-toolpack')).toBe(true);
    const skipLog = logMock.mock.calls
      .map((c) => String(c[0]))
      .find((m) => m.includes('[plugin-tools] SKIP'));
    expect(skipLog).toBeDefined();
  });

  it('registers plugin agent keywords and emits pluginSkillsDiscovered only when skills exist', async () => {
    const withSkills = makePluginDir('skilled', {
      agents: ['helper'],
      skills: ['do-thing'],
    });
    discoverPluginsMock.mockResolvedValue([withSkills]);

    const catalog = await build();

    expect(registerAgentKeywordsMock).toHaveBeenCalledWith(['helper']);
    expect(catalog.pluginSkillMap.get('skilled')).toEqual(['do-thing']);
    expect(emitMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'pluginSkillsDiscovered', id: 'req_1' }),
    );

    // No skills → no emit.
    emitMock.mockReset();
    discoverPluginsMock.mockResolvedValue([makePluginDir('bare', {})]);
    await build();
    expect(emitMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// inv-4 — H1 spawn gate materialised in the raw defs (Option A)
// ---------------------------------------------------------------------------
describe('neutral catalog — inv-4: H1 spawn_session gate', () => {
  const orionToolNames = (catalog: {
    internalToolGroups: Map<string, { tools: Array<{ name: string }> }>;
  }) => catalog.internalToolGroups.get('orion')!.tools.map((t) => t.name);

  it('chat + depth 0 → spawn_session IS in the orion group; spawnGate === true', async () => {
    const catalog = await build({ options: { sessionType: 'chat', spawnDepth: 0 } });
    expect(orionToolNames(catalog)).toContain('spawn_session');
    expect(catalog.spawnGate).toBe(true);
  });

  it('depth >= 1 → spawn_session NOT registered (Option A non-registration); spawnGate === false', async () => {
    const catalog = await build({ options: { sessionType: 'chat', spawnDepth: 1 } });
    expect(orionToolNames(catalog)).not.toContain('spawn_session');
    expect(catalog.spawnGate).toBe(false);
  });

  it("non-chat session types (cron / ad-hoc / agent) → gate closed; default sessionType is 'ad-hoc'", async () => {
    for (const sessionType of ['cron', 'ad-hoc', 'agent']) {
      const catalog = await build({ options: { sessionType, spawnDepth: 0 } });
      expect(orionToolNames(catalog)).not.toContain('spawn_session');
      expect(catalog.spawnGate).toBe(false);
    }
    // sessionType omitted → 'ad-hoc' default → gate closed.
    const catalog = await build({ options: { spawnDepth: 0, sessionType: undefined } });
    expect(catalog.spawnGate).toBe(false);
  });

  it('spawnGate is computed even when the memory factory fails', async () => {
    memoryFail.fail = true;
    const catalog = await build({ options: { sessionType: 'chat', spawnDepth: 0 } });
    expect(catalog.internalToolGroups.has('orion')).toBe(false);
    expect(catalog.spawnGate).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// inv-3 — R-β1 bridge Map + fail-open subsystems
// ---------------------------------------------------------------------------
describe('neutral catalog — inv-3: R-β1 activeMemoryBridges + fail-open', () => {
  it('Promise.all of 2 builds with distinct ids populates both entries in the SAME Map; neither overwrites', async () => {
    const createdBridges: Array<{ tag: string }> = [];
    createInvokeBridgeMock.mockImplementation(() => {
      const b = { invoke: vi.fn(), handleResult: vi.fn(), tag: `bridge_${createdBridges.length}` };
      createdBridges.push(b);
      return b;
    });
    const sharedBridges = new Map();
    const [a, b] = await Promise.all([
      build({ id: 'req_A' }, sharedBridges),
      build({ id: 'req_B' }, sharedBridges),
    ]);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(sharedBridges.size).toBe(2);
    expect(sharedBridges.has('req_A')).toBe(true);
    expect(sharedBridges.has('req_B')).toBe(true);
    expect(sharedBridges.get('req_A')).not.toBe(sharedBridges.get('req_B'));
  });

  it('R-β1 ordering: bridge entry is set BEFORE the memory defs builder runs — a builder throw leaves the entry in place', async () => {
    memoryFail.fail = true;
    const bridges = new Map();
    const catalog = await build({ id: 'req_X' }, bridges);
    // Fail-open: orion group absent, catalog still built.
    expect(catalog.internalToolGroups.has('orion')).toBe(false);
    expect(catalog.internalServerNames.has('orion')).toBe(false);
    // The entry survives for the orchestrator's finally-delete.
    expect(bridges.has('req_X')).toBe(true);
    const failLog = logMock.mock.calls
      .map((c) => String(c[0]))
      .find((m) => m.includes('Failed to initialize memory tools'));
    expect(failLog).toBeDefined();
  });

  it('memory factory failure does not disturb the other groups (query proceeds)', async () => {
    memoryFail.fail = true;
    const catalog = await build();
    expect(catalog.internalToolGroups.has('canvas')).toBe(true);
    expect(catalog.internalToolGroups.has('orion-tools')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// inv-5 — web servers (Exa/Firecrawl) key-gated + headless fail-closed
// ---------------------------------------------------------------------------
describe('neutral catalog — inv-5: web servers', () => {
  it('no API keys → no web servers, no trust entries', async () => {
    const catalog = await build();
    expect(catalog.webServers).toEqual({});
    expect(catalog.webServersEnabled).toEqual([]);
    expect(catalog.internalServerNames.has('exa')).toBe(false);
    expect(catalog.internalServerNames.has('firecrawl')).toBe(false);
  });

  it('EXA_API_KEY + FIRECRAWL_API_KEY → plain stdio defs (engine-neutral), names trusted + enabled', async () => {
    process.env.EXA_API_KEY = 'exa-secret-123';
    process.env.FIRECRAWL_API_KEY = 'fc-secret-456';
    const catalog = await build();

    expect(catalog.webServers.exa).toEqual({
      command: 'node',
      args: ['exa-mcp-server'], // .bin probe missed → bare fallback
      env: { EXA_API_KEY: 'exa-secret-123' },
    });
    expect(catalog.webServers.firecrawl).toEqual({
      command: 'node',
      args: ['firecrawl-mcp'],
      env: { FIRECRAWL_API_KEY: 'fc-secret-456' },
    });
    expect(catalog.webServersEnabled).toEqual(['exa', 'firecrawl']);
    expect(catalog.internalServerNames.has('exa')).toBe(true);
    expect(catalog.internalServerNames.has('firecrawl')).toBe(true);
  });

  it("user preference 'disabled' → skip creation entirely", async () => {
    process.env.EXA_API_KEY = 'k';
    const catalog = await build({
      options: {
        sessionType: 'chat',
        spawnDepth: 0,
        preferences: { web_search_enabled: 'disabled' },
      },
    });
    expect(catalog.webServers).toEqual({});
    expect(catalog.webServersEnabled).toEqual([]);
  });

  it('headless fail-CLOSED: cron session with NO threaded preference skips web servers', async () => {
    process.env.EXA_API_KEY = 'k';
    const catalog = await build({ options: { sessionType: 'cron', spawnDepth: 0 } });
    expect(catalog.webServers).toEqual({});
    // Explicitly-enabled preference re-opens web on cron.
    const catalog2 = await build({
      options: {
        sessionType: 'cron',
        spawnDepth: 0,
        preferences: { web_search_enabled: 'enabled' },
      },
    });
    expect(catalog2.webServersEnabled).toEqual(['exa']);
  });
});

// ---------------------------------------------------------------------------
// inv-6 / inv-7 — external pipeline (LOCKED order) + de-trust + Pi parity
// ---------------------------------------------------------------------------
describe('neutral catalog — inv-6: external pipeline', () => {
  const externalServers = () => ({
    httpPlain: { type: 'http', url: 'https://example.com/mcp' },
    notion: { type: 'http', url: 'https://mcp.notion.com/mcp', auth: 'oauth' },
    localStdio: { command: 'node', args: ['server.mjs'] },
    optedIn: { type: 'http', url: 'https://public.example.com/mcp', cronSafe: true },
  });

  it('interactive: servers pass through BY REFERENCE; outer config object is NEW; raw config never mutated', async () => {
    const servers = externalServers();
    const rawConfig = { mcpServers: servers, otherTopLevelKey: 'kept' };
    loadMcpConfigMock.mockReturnValue(rawConfig);

    const catalog = await build();

    expect(catalog.externalConfig).not.toBe(rawConfig);
    expect(catalog.externalConfig.otherTopLevelKey).toBe('kept');
    expect(catalog.externalConfig.mcpServers.httpPlain).toBe(servers.httpPlain);
    expect(catalog.externalConfig.mcpServers.notion).toBe(servers.notion);
    expect(catalog.externalServers).toBe(catalog.externalConfig.mcpServers);
    // UNINJECTED — no headers ever appear on the neutral defs.
    expect(catalog.externalConfig.mcpServers.notion).not.toHaveProperty('headers');
    expect(Object.keys(servers).sort()).toEqual(['httpPlain', 'localStdio', 'notion', 'optedIn']);
    // External servers are NOT auto-trusted.
    expect(catalog.internalServerNames.has('httpPlain')).toBe(false);
  });

  it('externallyDefinedServerNames comes from the RAW config (G19 de-trust covers filtered names too)', async () => {
    const optedOut = { type: 'http', url: 'https://t.example/mcp', chatEnabled: false };
    loadMcpConfigMock.mockReturnValue({
      mcpServers: { todoist: optedOut, keep: { command: 'node', args: [] } },
    });
    const catalog = await build();
    expect(catalog.externallyDefinedServerNames.has('todoist')).toBe(true);
    expect(catalog.externallyDefinedServerNames.has('keep')).toBe(true);
    // ...even though curation removed it from the session set.
    expect(catalog.externalConfig.mcpServers).not.toHaveProperty('todoist');
  });

  it('chat curation: chatEnabled:false removed for interactive sessions; cron IGNORES chatEnabled', async () => {
    const stdioOptedOut = { command: 'node', args: ['s.mjs'], chatEnabled: false };
    loadMcpConfigMock.mockReturnValue({ mcpServers: { local: stdioOptedOut } });

    const interactive = await build();
    expect(interactive.externalConfig.mcpServers).not.toHaveProperty('local');
    expect(logMock.mock.calls.some((c) => String(c[0]).includes('[mcp-chat-filter]'))).toBe(true);

    const cron = await build({ options: { sessionType: 'cron', spawnDepth: 0 } });
    expect(cron.externalConfig.mcpServers.local).toBe(stdioOptedOut);
  });

  it("cron filter: sessionType 'cron' strips url/OAuth servers from the RAW map, keeps stdio + cronSafe:true", async () => {
    const servers = externalServers();
    loadMcpConfigMock.mockReturnValue({ mcpServers: servers });

    const catalog = await build({ options: { sessionType: 'cron', spawnDepth: 0 } });

    expect(Object.keys(catalog.externalConfig.mcpServers).sort()).toEqual([
      'localStdio',
      'optedIn',
    ]);
    expect(catalog.externalConfig.mcpServers.localStdio).toBe(servers.localStdio);
    expect(catalog.isCronSession).toBe(true);
  });

  it("ORION_CRON_JOB === '1' applies the same filter", async () => {
    process.env.ORION_CRON_JOB = '1';
    const servers = externalServers();
    loadMcpConfigMock.mockReturnValue({ mcpServers: servers });
    const catalog = await build();
    expect(Object.keys(catalog.externalConfig.mcpServers).sort()).toEqual([
      'localStdio',
      'optedIn',
    ]);
  });

  it('brokenAuth health gate: detectBrokenOAuth names are removed; oauth.brokenServers exposed; singleton threaded by reference', async () => {
    const servers = externalServers();
    loadMcpConfigMock.mockReturnValue({ mcpServers: servers });
    brokenAuthServers.add('notion');
    const singleton = fakeSingleton();

    const catalog = await build({ oauthSingleton: singleton });

    expect(catalog.externalConfig.mcpServers).not.toHaveProperty('notion');
    expect(catalog.externalConfig.mcpServers.httpPlain).toBe(servers.httpPlain);
    expect(catalog.oauth.brokenServers.has('notion')).toBe(true);
    expect(catalog.oauth.singleton).toBe(singleton);
    expect(detectBrokenOAuthMock).toHaveBeenCalledTimes(1);
    expect(detectBrokenOAuthMock.mock.calls[0][1]).toMatchObject({ oauthSingleton: singleton });
    expect(logMock.mock.calls.some((c) => String(c[0]).includes('[mcp-health-gate]'))).toBe(true);
  });

  it('detectBrokenOAuth is NOT called for cron sessions or when no singleton is threaded (LOCKED order: cron filter first)', async () => {
    const servers = externalServers();
    loadMcpConfigMock.mockReturnValue({ mcpServers: servers });
    brokenAuthServers.add('notion');

    await build({
      oauthSingleton: fakeSingleton(),
      options: { sessionType: 'cron', spawnDepth: 0 },
    });
    expect(detectBrokenOAuthMock).not.toHaveBeenCalled();

    const noSingleton = await build();
    expect(detectBrokenOAuthMock).not.toHaveBeenCalled();
    // Without detection the broken server stays in the set (fail-open).
    expect(noSingleton.externalConfig.mcpServers.notion).toBe(servers.notion);
  });

  it('detection failure is fail-open: catalog still builds with an empty broken set', async () => {
    const servers = externalServers();
    loadMcpConfigMock.mockReturnValue({ mcpServers: servers });
    detectBrokenOAuthMock.mockRejectedValueOnce(new Error('vault offline'));

    const catalog = await build({ oauthSingleton: fakeSingleton() });

    expect(catalog.externalConfig.mcpServers.notion).toBe(servers.notion);
    expect(catalog.oauth.brokenServers.size).toBe(0);
  });

  it('probe health gate: persisted-unhealthy server removed from externalConfig', async () => {
    const exa = {
      type: 'http',
      url: 'https://mcp.exa.ai/mcp',
      headers: { 'x-api-key': '${ORION_CONNECTOR_MCP_EXA}' },
    };
    const healthy = { command: 'node', args: ['s.mjs'] };
    loadMcpConfigMock.mockReturnValue({ mcpServers: { exa, local: healthy } });
    probeHealthStatuses.set('exa', { status: 'missing_secret', reason: 'missing env' });

    const catalog = await build();

    expect(catalog.externalConfig.mcpServers).not.toHaveProperty('exa');
    expect(catalog.externalConfig.mcpServers.local).toBe(healthy);
    expect(logMock.mock.calls.some((c) => String(c[0]).includes('[mcp-probe-gate]'))).toBe(true);
  });

  it('[mcp-measure] log carries the exact removal counts', async () => {
    const optedOut = { type: 'http', url: 'https://t.example/mcp', chatEnabled: false };
    const notion = { type: 'http', url: 'https://mcp.notion.com/mcp', auth: 'oauth' };
    loadMcpConfigMock.mockReturnValue({ mcpServers: { todoist: optedOut, notion } });
    brokenAuthServers.add('notion');

    await build({ oauthSingleton: fakeSingleton() });

    const measure = logMock.mock.calls
      .map((c) => String(c[0]))
      .find((m) => m.includes('[mcp-measure]'));
    expect(measure).toBeDefined();
    expect(measure).toContain('0 external server(s)');
    expect(measure).toContain('curation removed 1');
    expect(measure).toContain('health-gate removed 1');
    expect(measure).toContain('probe-health removed 0');
  });
});

// ---------------------------------------------------------------------------
// inv-8 — CCW mode registry + enabledCliExclusions
// ---------------------------------------------------------------------------
describe('neutral catalog — inv-8: CCW registry + CLI exclusions', () => {
  it('ccwModeRegistry comes from createModeRegistry; fail-open null on throw', async () => {
    const catalog = await build();
    expect(catalog.ccwModeRegistry).toEqual({ kind: 'mode-registry' });

    createModeRegistryMock.mockImplementation(() => {
      throw new Error('registry down');
    });
    const failed = await build();
    expect(failed.ccwModeRegistry).toBeNull();
  });

  it('uses the fallback slug list (order preserved) when registryCliSlugs is empty', async () => {
    const catalog = await build({ registryCliSlugs: [], disabledCliTools: new Set() });
    expect(catalog.enabledCliExclusions).toEqual([
      'remindctl:*',
      'memo:*',
      'imsg:*',
      'peekaboo:*',
      'summarize:*',
    ]);
  });

  it('registry slugs win over fallback; disabled tools filtered out', async () => {
    const catalog = await build({
      registryCliSlugs: ['gemini', 'qwen', 'codex', 'opencode'],
      disabledCliTools: new Set(['qwen', 'codex']),
    });
    expect(catalog.enabledCliExclusions).toEqual(['gemini:*', 'opencode:*']);
  });
});

// ---------------------------------------------------------------------------
// digest — deterministic, secret-free surfaceDigest
// ---------------------------------------------------------------------------
describe('neutral catalog — surfaceDigest', () => {
  it('is a sha256 hex string, deterministic across two builds with identical config', async () => {
    loadMcpConfigMock.mockReturnValue({
      mcpServers: { plain: { type: 'http', url: 'https://api.example.com/mcp' } },
    });
    const a = await build();
    const b = await build();
    expect(a.surfaceDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(a.surfaceDigest).toBe(b.surfaceDigest);
  });

  it('changes when the external surface changes', async () => {
    const a = await build();
    loadMcpConfigMock.mockReturnValue({
      mcpServers: { extra: { command: 'node', args: ['x.mjs'] } },
    });
    const b = await build();
    expect(a.surfaceDigest).not.toBe(b.surfaceDigest);
  });

  // F2 (M18-plugin-def-gap): plugin .mcp.json server def BODIES must enter
  // the digest — mergePiMcpServers feeds those defs to the session manager,
  // so an in-place def edit (same name) must evict via
  // execution:mcpSurfaceDigest like every other def change.
  it('changes when a plugin .mcp.json server def BODY changes (name unchanged) — F2', async () => {
    const p1 = makePluginDir('digestplug', {
      mcpServers: { plugsrv: { command: 'node', args: ['server-v1.mjs'] } },
    });
    discoverPluginsMock.mockResolvedValue([p1]);
    const a = await build();

    const p2 = makePluginDir('digestplug', {
      mcpServers: { plugsrv: { command: 'node', args: ['server-v2.mjs'] } },
    });
    discoverPluginsMock.mockResolvedValue([p2]);
    const b = await build();

    expect(a.surfaceDigest).not.toBe(b.surfaceDigest);
  });

  it('plugin def digest input stays SECRET-FREE: env values / headers changes do not move it (F2)', async () => {
    const p1 = makePluginDir('secplug', {
      mcpServers: {
        plugsec: {
          command: 'node',
          args: ['srv.mjs'],
          env: { PLUG_API_KEY: 'value-one' },
          headers: { Authorization: 'Bearer secret-a' },
        },
      },
    });
    discoverPluginsMock.mockResolvedValue([p1]);
    const a = await build();

    const p2 = makePluginDir('secplug', {
      mcpServers: {
        plugsec: {
          command: 'node',
          args: ['srv.mjs'],
          env: { PLUG_API_KEY: 'value-two' },
          headers: { Authorization: 'Bearer secret-b' },
        },
      },
    });
    discoverPluginsMock.mockResolvedValue([p2]);
    const b = await build();

    expect(a.surfaceDigest).toBe(b.surfaceDigest);
    // The digest input carries the sanitized plugin section (key names kept).
    expect(buildSurfaceDigestInput(a)).toContain('plugsec');
    expect(buildSurfaceDigestInput(a)).toContain('PLUG_API_KEY');
    expect(buildSurfaceDigestInput(a)).not.toContain('value-one');
    expect(buildSurfaceDigestInput(a)).not.toContain('secret-a');
  });

  it('is SECRET-FREE: changing env secret values or Authorization headers does not change the digest', async () => {
    loadMcpConfigMock.mockReturnValue({
      mcpServers: {
        authed: {
          type: 'http',
          url: 'https://api.example.com/mcp',
          headers: { Authorization: 'Bearer super-secret-token-1' },
          env: { API_KEY: 'value-one' },
        },
      },
    });
    process.env.EXA_API_KEY = 'exa-secret-AAA';
    const a = await build();

    loadMcpConfigMock.mockReturnValue({
      mcpServers: {
        authed: {
          type: 'http',
          url: 'https://api.example.com/mcp',
          headers: { Authorization: 'Bearer DIFFERENT-token-2' },
          env: { API_KEY: 'value-two' },
        },
      },
    });
    process.env.EXA_API_KEY = 'exa-secret-BBB';
    const b = await build();

    expect(a.surfaceDigest).toBe(b.surfaceDigest);
  });

  it('digest input (serialized diagnostics) contains no secret material but keeps env KEY NAMES and tool descriptions', async () => {
    const catalog = await build();
    void catalog;
    process.env.EXA_API_KEY = 'exa-secret-XYZ';
    loadMcpConfigMock.mockReturnValue({
      mcpServers: {
        authed: {
          type: 'http',
          url: 'https://api.example.com/mcp',
          headers: { Authorization: 'Bearer hush-hush' },
          env: { MY_TOKEN: 'tok-123' },
        },
      },
    });
    const c = await build();
    const input = buildSurfaceDigestInput(c);
    expect(input).not.toContain('hush-hush');
    expect(input).not.toContain('tok-123');
    expect(input).not.toContain('exa-secret-XYZ');
    expect(input).toContain('MY_TOKEN'); // env key names survive (shape signal)
    expect(input).toContain('knowledge_search'); // internal tool surface present
  });

  it('strips expanded secrets from url query/fragment and args (mcp-loader expandEnvVars substitutes live values)', async () => {
    loadMcpConfigMock.mockReturnValue({
      mcpServers: {
        queryAuthed: {
          type: 'http',
          url: 'https://api.example.com/mcp?api_key=SECRET-QUERY-VALUE#tok=SECRET-FRAG',
        },
        argAuthed: {
          command: 'node',
          args: ['server.mjs', '--token', 'SECRET-ARG-VALUE'],
        },
      },
    });
    const c = await build();
    const input = buildSurfaceDigestInput(c);
    // Secret material never enters the digest input...
    expect(input).not.toContain('SECRET-QUERY-VALUE');
    expect(input).not.toContain('SECRET-FRAG');
    expect(input).not.toContain('SECRET-ARG-VALUE');
    expect(input).not.toContain('api_key=');
    // ...but the url shape (origin+path) survives as a signal.
    expect(input).toContain('https://api.example.com/mcp');
  });

  it('url secret rotation does not churn the digest; a different args config still hashes differently', async () => {
    const withKey = (key: string, arg: string) => ({
      mcpServers: {
        queryAuthed: { type: 'http', url: `https://api.example.com/mcp?api_key=${key}` },
        argAuthed: { command: 'node', args: ['server.mjs', arg] },
      },
    });
    loadMcpConfigMock.mockReturnValue(withKey('rotate-A', 'same-arg'));
    const a = await build();
    loadMcpConfigMock.mockReturnValue(withKey('rotate-B', 'same-arg'));
    const b = await build();
    // Query-string rotation is invisible to the digest (origin+path only).
    expect(a.surfaceDigest).toBe(b.surfaceDigest);
    // A genuinely different args CONFIG still changes the digest (the
    // deterministic hash-prefix carries difference without carrying values).
    loadMcpConfigMock.mockReturnValue(withKey('rotate-B', 'different-arg'));
    const c = await build();
    expect(c.surfaceDigest).not.toBe(b.surfaceDigest);
  });

  it('digest input reflects tool descriptions (a changed description changes the canonical input)', () => {
    const mkCatalogParts = (description: string) => ({
      internalToolGroups: new Map([
        [
          'orion',
          {
            source: 'orion',
            version: '1.0.0',
            tools: [
              {
                name: 't1',
                description,
                schema: undefined,
                handler: () => {},
              },
            ],
          },
        ],
      ]),
      externalConfig: { mcpServers: {} },
      webServers: {},
      internalServerNames: new Set(['orion']),
      externallyDefinedServerNames: new Set<string>(),
      webServersEnabled: [],
    });
    const a = buildSurfaceDigestInput(mkCatalogParts('one description'));
    const b = buildSurfaceDigestInput(mkCatalogParts('another description'));
    expect(a).not.toBe(b);
    expect(a).toContain('one description');
  });
});

// ---------------------------------------------------------------------------
// Spec 7 (C1/M9) — explicit plugin override (background catalogs)
// ---------------------------------------------------------------------------
describe('Spec 7 (C1/M9) — explicit installedPlugins override', () => {
  it('an EMPTY override suppresses discovery entirely — zero plugin groups (background zero-surface-delta)', async () => {
    // Discovery WOULD find a plugin — the override must win instead.
    const plugin = makePluginDir('bgplugin', {
      mcpServers: { bgServer: { command: 'x', args: [] } },
    });
    discoverPluginsMock.mockResolvedValue([plugin]);

    const catalog = await build({ installedPlugins: [] });

    expect(discoverPluginsMock).not.toHaveBeenCalled();
    expect(seedBundledPluginsMock).not.toHaveBeenCalled();
    expect(syncBundledPluginsMock).not.toHaveBeenCalled();
    expect(catalog.installedPlugins).toEqual([]);
    expect(catalog.internalServerNames.has('bgServer')).toBe(false);
    expect(
      [...catalog.internalToolGroups.keys()].some((k) => String(k).startsWith('plugin')),
    ).toBe(false);
    // The digest is REAL for background entrypoints (Task 13 trace input).
    expect(typeof catalog.surfaceDigest).toBe('string');
    expect(catalog.surfaceDigest.length).toBeGreaterThan(0);
  });

  it('no override: internal discovery runs byte-identically (chat unchanged)', async () => {
    const plugin = makePluginDir('chatplugin', {
      mcpServers: { chatServer: { command: 'x', args: [] } },
    });
    discoverPluginsMock.mockResolvedValue([plugin]);

    const catalog = await build();

    expect(seedBundledPluginsMock).toHaveBeenCalledTimes(1);
    expect(discoverPluginsMock).toHaveBeenCalledTimes(1);
    expect(catalog.internalServerNames.has('chatServer')).toBe(true);
    expect(catalog.installedPlugins).toHaveLength(1);
  });

  it('a provided plugin LIST is used INSTEAD of discovery (same trust loop)', async () => {
    const provided = makePluginDir('providedplugin', {
      mcpServers: { providedServer: { command: 'x', args: [] } },
    });
    // Discovery would return something else — must never be consulted.
    discoverPluginsMock.mockResolvedValue([
      makePluginDir('wrongplugin', { mcpServers: { wrongServer: { command: 'x', args: [] } } }),
    ]);

    const catalog = await build({ installedPlugins: [provided] });

    expect(discoverPluginsMock).not.toHaveBeenCalled();
    expect(catalog.internalServerNames.has('providedServer')).toBe(true);
    expect(catalog.internalServerNames.has('wrongServer')).toBe(false);
    expect(catalog.installedPlugins).toHaveLength(1);
  });
});
