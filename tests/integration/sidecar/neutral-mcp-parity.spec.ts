/**
 * Spec 2 (mega-plan Task 5 Step 4) — old-vs-new capability parity.
 *
 * For each eligible session type (chat depth-0, subagent depth-1, agent,
 * cron) this builds the neutral catalog and BOTH engine surfaces and
 * requires exact capability parity:
 *
 *   - the catalog's per-server tool-name sets must match the frozen
 *     tool-surface fixture (tests/snapshot/tool-surface/claude-surface.json)
 *     that pinned the OLD assemble-mcp-servers surface — a historical
 *     baseline, kept as the regression anchor;
 *   - Pi: engine/mcp-bridge.mjs::extractMcpToolDefs (the production Pi
 *     source) must expose the same per-server tool names, with ONE
 *     exception: `spawn_session` is registered at chat/depth-0 on the
 *     catalog surface only (H1 Option A) and NEVER on the Pi extraction
 *     surface (Pi has spawn_subagent). The pi-surface.json fixture pins the
 *     bridged names.
 *
 * Spec 9 Task 12 deleted query/claude-mcp-adapter.mjs, so the live-engine
 * direction is now catalog ↔ Pi only. `spawn_session` consequently has no
 * engine exposure at all — pinned here so that orphan stays visible.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join, resolve } from 'path';

// ---------------------------------------------------------------------------
// Module-boundary mocks (identical policy to neutral-mcp-catalog.spec.ts —
// the four tool factories stay REAL so the parity is over real defs).
// ---------------------------------------------------------------------------
const emitMock = vi.fn();
const logMock = vi.fn();
vi.mock('../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: (...a: unknown[]) => emitMock(...a),
  log: (...a: unknown[]) => logMock(...a),
}));

const loadMcpConfigMock = vi.fn(() => ({ mcpServers: {} }));
vi.mock('../../../src-tauri/sidecar/config/mcp-loader.mjs', () => ({
  loadMcpConfig: (...a: unknown[]) => loadMcpConfigMock(...(a as [])),
  serverHasRequiredEnvVars: () => true,
}));
vi.mock('../../../src-tauri/sidecar/config/mcp-probe-store.mjs', () => ({
  loadMcpProbeHealthSnapshot: () => ({ dbAvailable: true, statuses: new Map(), total: 0 }),
}));
vi.mock('../../../src-tauri/sidecar/plugins/plugin-loader.mjs', () => ({
  seedBundledPlugins: async () => undefined,
  syncBundledPlugins: async () => undefined,
  discoverPlugins: async () => [],
}));
vi.mock('../../../src-tauri/sidecar/plugins/tool-loader.mjs', () => ({
  loadPluginTools: () => new Map(),
}));
vi.mock('../../../src-tauri/sidecar/subagent/detection.mjs', () => ({
  registerAgentKeywords: () => undefined,
}));
vi.mock('../../../src-tauri/sidecar/memory/invoke.mjs', () => ({
  createInvokeBridge: () => ({ invoke: async () => [], handleResult: () => undefined }),
}));
vi.mock('../../../src-tauri/sidecar/ccw/services/mode-registry.mjs', () => ({
  createModeRegistry: () => ({ kind: 'mode-registry' }),
}));
vi.mock('../../../src-tauri/sidecar/engine/mcp-oauth/claude-header-injection.mjs', () => ({
  detectBrokenOAuth: async () => new Set(),
  injectOAuthHeaders: async (servers: Record<string, unknown>) => ({
    servers,
    brokenAuth: new Set(),
  }),
}));

import { buildNeutralMcpCatalog } from '../../../src-tauri/sidecar/query/neutral-mcp-catalog.mjs';
import { extractMcpToolDefs } from '../../../src-tauri/sidecar/engine/mcp-bridge.mjs';

const FIXTURES = resolve(__dirname, '../../snapshot/tool-surface');

type SurfaceEntry = { name: string };
const claudeFixture = JSON.parse(readFileSync(join(FIXTURES, 'claude-surface.json'), 'utf-8')) as {
  mcp: Record<string, SurfaceEntry[]>;
};
const piFixture = JSON.parse(readFileSync(join(FIXTURES, 'pi-surface.json'), 'utf-8')) as {
  bridged_proxy_off: SurfaceEntry[];
};

const SESSION_TYPES: Array<{
  label: string;
  sessionType: string;
  spawnDepth: number;
  spawnGate: boolean;
}> = [
  { label: 'chat depth-0', sessionType: 'chat', spawnDepth: 0, spawnGate: true },
  { label: 'subagent depth-1', sessionType: 'chat', spawnDepth: 1, spawnGate: false },
  { label: 'agent', sessionType: 'agent', spawnDepth: 0, spawnGate: false },
  { label: 'cron', sessionType: 'cron', spawnDepth: 0, spawnGate: false },
];

async function buildAll(sessionType: string, spawnDepth: number) {
  const catalog = await buildNeutralMcpCatalog(
    {
      id: `req_${sessionType}_${spawnDepth}`,
      options: { conversationId: 'conv_parity', sessionType, spawnDepth },
      orionDir: '/orion',
      effectiveCwd: process.cwd(),
      registryCliSlugs: [],
      disabledCliTools: new Set(),
    },
    { activeMemoryBridges: new Map() },
  );

  // Pi surface via the production extraction path.
  const piDefs = await extractMcpToolDefs({
    log: logMock,
    invoke: async () => [],
    emit: emitMock,
    getRequestId: () => 'req_parity',
    getConversationId: () => 'conv_parity',
    cwd: process.cwd(),
  });
  const piSurface = new Map<string, string[]>(
    (piDefs as Array<{ serverName: string; tools: Array<{ name: string }> }>).map((r) => [
      r.serverName,
      r.tools.map((t) => t.name).sort(),
    ]),
  );

  const catalogSurface = new Map<string, string[]>(
    (
      [...catalog.internalToolGroups.entries()] as Array<
        [string, { tools: Array<{ name: string }> }]
      >
    ).map(([name, g]) => [name, g.tools.map((t) => t.name).sort()]),
  );

  return { catalog, catalogSurface, piSurface };
}

beforeEach(() => {
  emitMock.mockReset();
  logMock.mockReset();
  loadMcpConfigMock.mockReset().mockReturnValue({ mcpServers: {} });
  delete process.env.EXA_API_KEY;
  delete process.env.FIRECRAWL_API_KEY;
  delete process.env.ORION_CRON_JOB;
});

describe.each(SESSION_TYPES)(
  'neutral-mcp parity — $label',
  ({ sessionType, spawnDepth, spawnGate }) => {
    it('catalog ↔ Pi extraction expose EXACTLY the same capability set (H1 spawn_session orphan pinned)', async () => {
      const { catalog, catalogSurface, piSurface } = await buildAll(
        sessionType,
        spawnDepth,
      );
      expect(catalog.spawnGate).toBe(spawnGate);

      // Pi extraction covers the same three internal servers.
      expect([...piSurface.keys()].sort()).toEqual([
        'canvas',
        'orion',
        'orion-tools',
      ]);

      for (const server of catalogSurface.keys()) {
        const piNames = piSurface.get(server)!;
        const catalogNames = catalogSurface.get(server)!;
        if (server === 'orion' && spawnGate) {
          // Spec 9 Task 12: this WAS the one intentional engine asymmetry —
          // chat/depth-0 registered spawn_session on the Claude/catalog surface
          // only. With the Claude adapter deleted, spawn_session is a
          // catalog-only capability that NO engine exposes (Pi offers
          // spawn_subagent instead). Pinned as-is so the orphan stays visible.
          expect(catalogNames).toEqual([...piNames, 'spawn_session'].sort());
          expect(piNames).not.toContain('spawn_session');
        } else {
          expect(piNames, `pi ${server}`).toEqual(catalogNames);
        }
      }
    }, 60_000);

    it('matches the frozen OLD-surface fixtures (tool-surface snapshots)', async () => {
      const { catalogSurface, piSurface } = await buildAll(sessionType, spawnDepth);

      // claude-surface.json pinned the OLD assemble-based surface for
      // canvas/orion/orion-tools (built with the gate-closed default).
      for (const server of Object.keys(claudeFixture.mcp)) {
        const fixtureNames = claudeFixture.mcp[server].map((e) => e.name).sort();
        const catalogNames = [...(catalogSurface.get(server) ?? [])];
        const expected =
          server === 'orion' && spawnGate
            ? [...fixtureNames, 'spawn_session'].sort()
            : fixtureNames;
        expect(catalogNames, `fixture ${server}`).toEqual(expected);
      }

      // pi-surface.json pins the COMPOSED Pi surface (post pi-tools dedup +
      // invoke-gating), whose byte-stability is asserted by
      // tool-surface-snapshot.spec.ts against the same fixture. Here we
      // anchor the raw-extraction relationship: every fixture-listed bridged
      // tool that belongs to an internal MCP server (i.e. also appears in
      // the claude fixture's mcp section) must still be extractable.
      const extractedNames = new Set([...piSurface.values()].flat());
      const claudeFixtureNames = new Set(
        Object.values(claudeFixture.mcp).flatMap((entries) => entries.map((e) => e.name)),
      );
      for (const entry of piFixture.bridged_proxy_off) {
        if (!claudeFixtureNames.has(entry.name)) continue; // direct Pi tools etc.
        expect(extractedNames.has(entry.name), `extraction lost ${entry.name}`).toBe(true);
      }
    }, 60_000);
  },
);

describe('neutral-mcp parity — session-type capability boundaries', () => {
  it('cron: external OAuth/url servers are stripped for BOTH engines and web servers stay closed', async () => {
    process.env.EXA_API_KEY = 'k';
    loadMcpConfigMock.mockReturnValue({
      mcpServers: {
        notion: { type: 'http', url: 'https://mcp.notion.com/mcp', auth: 'oauth' },
        localStdio: { command: 'node', args: ['s.mjs'] },
      },
    });
    const { catalog } = await buildAll('cron', 0);
    expect(Object.keys(catalog.externalConfig.mcpServers)).toEqual(['localStdio']);
    expect(catalog.webServers).toEqual({});
    expect(catalog.webServersEnabled).toEqual([]);
  }, 60_000);

  it('surfaceDigest distinguishes chat depth-0 from gate-closed sessions (spawn_session is a real capability delta)', async () => {
    const a = await buildAll('chat', 0);
    const b = await buildAll('chat', 1);
    expect(a.catalog.surfaceDigest).not.toBe(b.catalog.surfaceDigest);
    const c = await buildAll('chat', 1);
    expect(b.catalog.surfaceDigest).toBe(c.catalog.surfaceDigest);
  }, 60_000);
});
