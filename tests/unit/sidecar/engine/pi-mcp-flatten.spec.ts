/**
 * WS-A1.6 — flatten external/web MCP tools for non-OpenAI-Responses Pi routes.
 *
 * Asserts the FLATTEN deliverable (PR-2) on top of PR-1's routing index:
 *   - Non-OpenAI route: external/web servers' tools appear as named
 *     `mcp__<server>__<tool>` functions AND the `{tool,args}` `mcp` proxy tool
 *     is DROPPED (named-tool ergonomics, no envelope).
 *   - The flattened tool's execute() routes through manager.callTool().
 *   - A deferred un-authed OAuth server keeps a minimal lazy `mcp` connect path.
 *   - OpenAI-Responses route is UNREGRESSED: still proxy mode, external tools
 *     NOT flattened, getFlattenableToolDefs() never called.
 *   - cron sessionType gates eager stdio connects OFF.
 *   - bridgeExternalMcpTools() unit: namespacing + inputSchema→parameters +
 *     callTool routing + $schema strip / empty-schema default.
 *
 * Uses a FAKE manager (the same approach external-mcp-manager.spec.ts uses for
 * proxy-tool routing) so this spec does NOT import the real MCP SDK. The
 * connection-free snapshot/OAuth-defer internals of getFlattenableToolDefs()
 * are covered separately against the real ExternalMcpManager.
 *
 * Mocking: canonical Pi-runner triple-mock prelude (matches mcp-proxy-gate.spec.ts)
 * so importing pi-tools.mjs transitively does NOT pull pi-coding-agent TUI deps
 * into the jsdom unit project.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs', () => ({
  runSubagent: vi.fn().mockResolvedValue({ text: '', error: false, exitCode: 0 }),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-chain-executor.mjs', () => ({
  executeChain: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '' }] }),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs', () => ({
  executeParallel: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '' }] }),
}));

import {
  buildPiCustomTools,
  bridgeExternalMcpTools,
} from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';

const baseDeps = {
  conversationId: 'flat-conv',
  requestId: 'flat-req',
  log: () => {},
  memoryInvoke: () => Promise.resolve([]),
  cwd: process.cwd(),
  effort: 'low',
};

const EXA_DEFS = [
  {
    serverName: 'exa',
    tools: [
      {
        name: 'web_search_exa',
        description: 'Semantic web search',
        inputSchema: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
      },
    ],
  },
];

function makeFakeManager({ flatten = [], deferred = [], callTool }: any = {}) {
  const serverNames = [
    ...new Set([
      'exa',
      'firecrawl',
      ...flatten.map((def: any) => def.serverName).filter(Boolean),
      ...deferred,
    ]),
  ];
  return {
    serverNames,
    getFlattenableToolDefs: vi.fn(async () => ({
      defs: flatten,
      deferredOAuthServers: deferred,
    })),
    callTool: callTool ?? vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] })),
    // surface the `mcp` proxy tool may read on construction / status:
    searchTools: () => [],
    findToolServer: () => null,
    serverForTool: () => null,
    describeTool: async () => null,
    getOAuthStatus: () => null,
    connectNonOAuthUnconnected: async () => {},
  };
}

const names = (tools: any[]) => tools.map((t) => String(t?.name || ''));

describe('WS-A1.6 — flatten external/web MCP tools (non-OpenAI Pi routes)', () => {
  it('forwards stable turn getters into internal MCP extraction', async () => {
    const getRequestId = vi.fn(() => 'turn-2-request');
    const getConversationId = vi.fn(() => 'flat-conv');
    const extractor = vi.fn(async () => []);

    await buildPiCustomTools({
      ...baseDeps,
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      getRequestId,
      getConversationId,
      _extractMcpToolDefs: extractor,
    });

    expect(extractor).toHaveBeenCalledWith(
      expect.objectContaining({ getRequestId, getConversationId }),
    );
  });

  it('flattens external tools as named mcp__server__tool and DROPS the `mcp` proxy', async () => {
    const mgr = makeFakeManager({ flatten: EXA_DEFS });
    const { tools, mcpExposure } = await buildPiCustomTools({
      ...baseDeps,
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      mcpManager: mgr,
    });
    const n = names(tools as any[]);
    expect(n).toContain('mcp__exa__web_search_exa'); // named, no envelope
    expect(n).not.toContain('mcp'); // proxy tool dropped
    expect(n).toContain('mcp__orion-tools__context_cache'); // internal still flattened
    expect(mgr.getFlattenableToolDefs).toHaveBeenCalledWith({ eagerStdio: true });
    expect((mcpExposure as any).byServer.exa).toMatchObject({
      exposure: 'flattened_named_tools',
      parityLabel: 'pass',
      visibleTools: ['mcp__exa__web_search_exa'],
    });
  }, 15_000);

  it("flattened external tool's execute() routes through manager.callTool()", async () => {
    const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'RESULT' }] }));
    const mgr = makeFakeManager({ flatten: EXA_DEFS, callTool });
    const { tools } = await buildPiCustomTools({
      ...baseDeps,
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      mcpManager: mgr,
    });
    const exa = (tools as any[]).find((t) => t.name === 'mcp__exa__web_search_exa');
    expect(exa).toBeTruthy();
    const res = await exa.execute('cid', { query: 'hi' }, undefined, undefined, {});
    expect(callTool).toHaveBeenCalledWith('exa', 'web_search_exa', { query: 'hi' });
    expect(res.content[0].text).toBe('RESULT');
  });

  it('deferred un-authed OAuth server keeps the lazy `mcp` connect path and flattens nothing external', async () => {
    const mgr = makeFakeManager({ flatten: [], deferred: ['notion'] });
    const { tools, mcpExposure } = await buildPiCustomTools({
      ...baseDeps,
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      mcpManager: mgr,
    });
    const n = names(tools as any[]);
    expect(n).toContain('mcp'); // lazy connect path retained for the un-authed server
    expect(n.some((x) => x.startsWith('mcp__exa__'))).toBe(false);
    expect((mcpExposure as any).byServer.notion).toMatchObject({
      exposure: 'deferred',
      parityLabel: 'deferred',
    });
  });

  it('OpenAI-Responses route is UNREGRESSED: proxy retained, external NOT flattened, getFlattenableToolDefs not called', async () => {
    const mgr = makeFakeManager({ flatten: EXA_DEFS });
    const { tools } = await buildPiCustomTools({
      ...baseDeps,
      route: { engine: 'pi', provider: 'openai', modelId: 'gpt-5-mini' },
      mcpManager: mgr,
    });
    const n = names(tools as any[]);
    expect(n).toContain('mcp'); // proxy mode keeps the envelope tool
    expect(n.some((x) => x.startsWith('mcp__exa__'))).toBe(false);
    expect(mgr.getFlattenableToolDefs).not.toHaveBeenCalled();
  });

  describe('SID-174 — external flatten threshold → lazy proxy fallback', () => {
    const manyToolDefs = (count: number) => [
      {
        serverName: 'todoist',
        tools: Array.from({ length: count }, (_, i) => ({
          name: `tool_${i}`,
          description: `Synthetic tool ${i}`,
          inputSchema: { type: 'object', properties: {} },
        })),
      },
    ];
    const googleRoute = {
      engine: 'pi',
      provider: 'google',
      modelId: 'gemini-2.5-flash',
    };

    it('61 tools (> default 60) → zero flattened externals, `mcp` proxy registered', async () => {
      const logs: string[] = [];
      const mgr = makeFakeManager({ flatten: manyToolDefs(61) });
      const { tools, mcpExposure } = await buildPiCustomTools({
        ...baseDeps,
        log: (m: string) => logs.push(m),
        route: googleRoute,
        mcpManager: mgr,
      });
      const n = names(tools as any[]);
      expect(n.some((x) => x.startsWith('mcp__todoist__'))).toBe(false);
      expect(n).toContain('mcp'); // lazy proxy fallback
      expect(n).toContain('mcp__orion-tools__context_cache'); // internal still flattened
      expect(logs.some((m) => m.includes('using lazy mcp proxy'))).toBe(true);
      expect(logs.some((m) => m.includes('schema tokens avoided'))).toBe(true);
      expect((mcpExposure as any).byServer.todoist).toMatchObject({
        exposure: 'equivalent_via_proxy',
        parityLabel: 'equivalent_via_proxy',
        reason: 'external_flatten_threshold_exceeded',
      });
    });

    it('60 tools (boundary) → all flattened, no proxy', async () => {
      const mgr = makeFakeManager({ flatten: manyToolDefs(60) });
      const { tools } = await buildPiCustomTools({
        ...baseDeps,
        route: googleRoute,
        mcpManager: mgr,
      });
      const n = names(tools as any[]);
      expect(n.filter((x) => x.startsWith('mcp__todoist__'))).toHaveLength(60);
      expect(n).not.toContain('mcp');
    });

    it('ORION_MCP_FLATTEN_MAX env override is respected (10 → 11 tools trip the proxy)', async () => {
      const saved = process.env.ORION_MCP_FLATTEN_MAX;
      process.env.ORION_MCP_FLATTEN_MAX = '10';
      try {
        const mgr = makeFakeManager({ flatten: manyToolDefs(11) });
        const { tools } = await buildPiCustomTools({
          ...baseDeps,
          route: googleRoute,
          mcpManager: mgr,
        });
        const n = names(tools as any[]);
        expect(n.some((x) => x.startsWith('mcp__todoist__'))).toBe(false);
        expect(n).toContain('mcp');
      } finally {
        if (saved === undefined) delete process.env.ORION_MCP_FLATTEN_MAX;
        else process.env.ORION_MCP_FLATTEN_MAX = saved;
      }
    });

    it('threshold trip keeps deferred OAuth servers reachable via the same proxy', async () => {
      const mgr = makeFakeManager({ flatten: manyToolDefs(61), deferred: ['notion'] });
      const { tools } = await buildPiCustomTools({
        ...baseDeps,
        route: googleRoute,
        mcpManager: mgr,
      });
      const n = names(tools as any[]);
      expect(n).toContain('mcp');
      expect(n.some((x) => x.startsWith('mcp__todoist__'))).toBe(false);
    });
  });

  it('cron sessionType gates eager stdio connects OFF (eagerStdio:false)', async () => {
    const mgr = makeFakeManager({ flatten: EXA_DEFS });
    await buildPiCustomTools({
      ...baseDeps,
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      mcpManager: mgr,
      sessionType: 'cron',
    });
    expect(mgr.getFlattenableToolDefs).toHaveBeenCalledWith({ eagerStdio: false });
  });

  describe('bridgeExternalMcpTools (unit)', () => {
    it('namespaces names, uses inputSchema as parameters, routes execute() to callTool()', async () => {
      const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'X' }] }));
      const piTools = bridgeExternalMcpTools({ callTool }, 'exa', EXA_DEFS[0].tools, {
        log: () => {},
      });
      expect(piTools).toHaveLength(1);
      expect(piTools[0].name).toBe('mcp__exa__web_search_exa');
      expect(piTools[0].parameters.type).toBe('object');
      expect(piTools[0].parameters.properties.query).toBeTruthy();
      const r = await piTools[0].execute('id', { query: 'q' });
      expect(callTool).toHaveBeenCalledWith('exa', 'web_search_exa', { query: 'q' });
      expect(r.content[0].text).toBe('X');
    });

    it('defaults parameters to empty object when inputSchema is missing, and strips $schema', () => {
      const piTools = bridgeExternalMcpTools(
        { callTool: vi.fn() },
        'svc',
        [
          { name: 'noargs' },
          {
            name: 'withschema',
            inputSchema: {
              $schema: 'http://json-schema.org/draft-07/schema#',
              type: 'object',
              properties: { x: { type: 'number' } },
            },
          },
        ],
        { log: () => {} },
      );
      const noargs = piTools.find((t: any) => t.name === 'mcp__svc__noargs');
      expect(noargs!.parameters).toEqual({ type: 'object', properties: {} });
      const ws = piTools.find((t: any) => t.name === 'mcp__svc__withschema');
      expect(ws!.parameters.$schema).toBeUndefined();
      expect(ws!.parameters.type).toBe('object');
      expect(ws!.parameters.properties.x).toBeTruthy();
    });
  });
});
