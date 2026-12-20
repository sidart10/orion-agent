/**
 * Integration test — Pi proxy mode hides internal SDK MCP tool surface
 * (Phase 5 — PEX-extend-mcp-proxy-internal-2026-04-28, EXEC-007).
 *
 * Drives `buildPiCustomTools` (no real Pi SDK init — pi-coding-agent is
 * mocked) and asserts:
 *   1. The customTools array passed to a Pi session would NOT contain any
 *      `mcp__*` tool name (the OpenAI strict-validator never sees those
 *      schemas at session start).
 *   2. The `mcp` proxy is registered.
 *   3. `mcp.search('cache')` against the real InternalMcpManager finds
 *      `context_cache`, proving the discoverability contract holds.
 *   4. Cron-mode child-toolset (the spawn_subagent inheritance set) MUST
 *      include the `mcp` proxy — without it, cron subagents would lose
 *      access to internal tools entirely (regression vs today's bridged
 *      surface). EXEC-005 fixed this in cron/context.mjs.
 */
import { describe, it, expect, vi } from 'vitest';

// Stub the heavy Pi subagent runner / executors — same pattern as
// tests/unit/sidecar/engine/internal-mcp-proxy.spec.ts.
vi.mock('../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs', () => ({
  runSubagent: vi.fn().mockResolvedValue({ text: '', error: false, exitCode: 0 }),
}));
vi.mock('../../../src-tauri/sidecar/engine/pi-chain-executor.mjs', () => ({
  executeChain: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '' }] }),
}));
vi.mock('../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs', () => ({
  executeParallel: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '' }] }),
}));

import { buildPiCustomTools } from '../../../src-tauri/sidecar/engine/mcp-bridge.mjs';

const baseDeps = {
  conversationId: 'integ-conv',
  requestId: 'integ-req',
  log: () => {},
  memoryInvoke: () => Promise.resolve([]),
  cwd: process.cwd(),
  route: { engine: 'pi' as const, provider: 'openai', modelId: 'gpt-5-mini' },
  effort: 'low',
};

describe('Pi proxy mode (Phase 5) — internal MCP tools hidden behind `mcp` proxy', () => {
  it('proxy mode ON: customTools contains NO mcp__<server>__<tool> names', async () => {
    const result = await buildPiCustomTools({
      ...baseDeps,
      proxyInternalMcp: true,
    });
    const names = (result.tools as any[]).map((t) => String(t.name || ''));
    const bridgedNames = names.filter((n) => n.startsWith('mcp__'));
    expect(bridgedNames).toEqual([]);
  });

  it('proxy mode ON: the `mcp` proxy is registered', async () => {
    const result = await buildPiCustomTools({
      ...baseDeps,
      proxyInternalMcp: true,
    });
    const names = (result.tools as any[]).map((t) => String(t.name || ''));
    expect(names).toContain('mcp');
  });

  it('proxy mode ON: invoking the proxy with search("cache") finds context_cache', async () => {
    const result = await buildPiCustomTools({
      ...baseDeps,
      proxyInternalMcp: true,
    });
    const proxy = (result.tools as any[]).find((t) => t.name === 'mcp');
    expect(proxy).toBeTruthy();
    const callResult = await proxy.execute(
      'integ-call-id',
      { search: 'cache' },
      undefined,
      undefined,
      undefined,
    );
    const text = callResult.content?.[0]?.text || '';
    expect(text).toMatch(/context_cache/);
  });

  it('proxy mode OFF (escape hatch): legacy bridge surface preserved (mcp__<server>__<tool> present)', async () => {
    const result = await buildPiCustomTools({
      ...baseDeps,
      proxyInternalMcp: false,
    });
    const names = (result.tools as any[]).map((t) => String(t.name || ''));
    expect(names.some((n) => n.startsWith('mcp__'))).toBe(true);
    expect(names).toContain('mcp__orion-tools__context_cache');
  });

  it('mcpToolDefs is preserved in the result envelope (audit-log / cron parity)', async () => {
    const result = await buildPiCustomTools({
      ...baseDeps,
      proxyInternalMcp: true,
    });
    expect(Array.isArray(result.mcpToolDefs)).toBe(true);
    expect(result.mcpToolDefs.length).toBeGreaterThan(0);
    const serverNames = result.mcpToolDefs.map((d: any) => d.serverName).sort();
    expect(serverNames).toContain('orion-tools');
  });

  it('cron child-toolset inheritance: replicates EXEC-005 contract (mcp proxy in childToolset)', async () => {
    // Simulate the cron/context.mjs childToolset construction: the cron
    // builder filters `baseTools` to remove UI tools and concatenates the
    // `mcp` tool from piResult.tools so spawn_subagent children retain
    // proxy access. Without this, cron subagents would regress.
    const result = await buildPiCustomTools({
      ...baseDeps,
      proxyInternalMcp: true,
    });
    const baseTools: any[] = []; // sandbox tools placeholder
    const childToolset = [
      ...baseTools.filter(
        (t) =>
          !['ask_user_question', 'TodoWrite', 'spawn_subagent', 'switch_model'].includes(t.name),
      ),
      ...(result.tools as any[]).filter((t) => t.name === 'mcp'),
    ];
    expect(childToolset.some((t: any) => t.name === 'mcp')).toBe(true);
  });

  it('no-user proxy mode keeps internal tools reachable while external servers are fully absent', async () => {
    const externalCall = vi.fn();
    const externalConnect = vi.fn();
    const externalList = vi.fn().mockResolvedValue([
      { name: 'external_search', description: 'External search' },
    ]);
    const externalSearchTools = vi.fn().mockReturnValue([
      {
        server: 'external-docs',
        name: 'external_search',
        description: 'External search',
      },
    ]);
    const externalDescribe = vi.fn().mockReturnValue({
      server: 'external-docs',
      name: 'external_search',
      description: 'External search',
    });
    const externalStatus = vi.fn().mockReturnValue({
      'external-docs': { status: 'connected', tools: 1 },
    });
    const externalManager = {
      serverNames: ['external-docs', 'orion'],
      connect: externalConnect,
      listTools: externalList,
      callTool: externalCall,
      searchTools: externalSearchTools,
      describeTool: externalDescribe,
      findToolServer: vi.fn().mockReturnValue('external-docs'),
      getStatus: externalStatus,
      getOAuthStatus: vi.fn(),
    };

    const result = await buildPiCustomTools({
      ...baseDeps,
      mcpManager: externalManager,
      proxyInternalMcp: true,
      noUserAvailable: true,
      noUserExternalToolsPermissionSafe: false,
    });
    const proxy = (result.tools as any[]).find((tool) => tool.name === 'mcp');
    expect(proxy).toBeTruthy();
    expect(proxy.description).toContain('orion-tools');
    expect(proxy.description).not.toContain('external-docs');

    const externalSearch = await proxy.execute(
      'external-search',
      { search: 'external' },
      undefined,
      undefined,
      undefined,
    );
    expect(externalSearch.content[0].text).not.toContain('external-docs');
    expect(externalSearch.content[0].text).not.toContain('external_search');
    expect(externalSearch.content[0].text).toContain('server: orion');

    const externalResult = await proxy.execute(
      'external-call',
      { server: 'external-docs', tool: 'external_search', args: '{}' },
      undefined,
      undefined,
      undefined,
    );
    expect(externalResult.content[0].text).toContain(
      'requires approval, but no user is available',
    );
    expect(externalCall).not.toHaveBeenCalled();
    expect(externalConnect).not.toHaveBeenCalled();

    const internalDescribe = await proxy.execute(
      'internal-describe',
      { server: 'orion', describe: 'query_para' },
      undefined,
      undefined,
      undefined,
    );
    expect(internalDescribe.content[0].text).toContain(
      'query_para (server: orion)',
    );

    const externalConnectResult = await proxy.execute(
      'external-connect',
      { connect: 'external-docs' },
      undefined,
      undefined,
      undefined,
    );
    expect(externalConnectResult.content[0].text).toContain('Failed to connect');

    const status = await proxy.execute(
      'status',
      {},
      undefined,
      undefined,
      undefined,
    );
    expect(status.content[0].text).toContain('orion:');
    expect(status.content[0].text).not.toContain('external-docs');

    expect(externalCall).not.toHaveBeenCalled();
    expect(externalConnect).not.toHaveBeenCalled();
    expect(externalList).not.toHaveBeenCalled();
    expect(externalSearchTools).not.toHaveBeenCalled();
    expect(externalDescribe).not.toHaveBeenCalled();
    expect(externalStatus).not.toHaveBeenCalled();

    const internalSearch = await proxy.execute(
      'internal-search',
      { search: 'cache' },
      undefined,
      undefined,
      undefined,
    );
    expect(internalSearch.content[0].text).toMatch(/context_cache/);
  });

  it('fails closed when internal extraction is empty and never exposes the external manager', async () => {
    const externalManager = {
      serverNames: ['external-docs'],
      connect: vi.fn(),
      listTools: vi.fn(),
      callTool: vi.fn(),
      searchTools: vi.fn(),
      describeTool: vi.fn(),
      findToolServer: vi.fn(),
      getStatus: vi.fn(),
    };

    const result = await buildPiCustomTools({
      ...baseDeps,
      mcpManager: externalManager,
      proxyInternalMcp: true,
      noUserAvailable: true,
      noUserExternalToolsPermissionSafe: false,
      _extractMcpToolDefs: vi.fn().mockResolvedValue([]),
    } as any);

    const names = (result.tools as any[]).map((tool) => tool.name);
    expect(names).not.toContain('mcp');
    expect(names.some((name) => name.startsWith('mcp__external-docs__'))).toBe(false);
    expect(externalManager.connect).not.toHaveBeenCalled();
    expect(externalManager.listTools).not.toHaveBeenCalled();
    expect(externalManager.callTool).not.toHaveBeenCalled();
    expect(externalManager.searchTools).not.toHaveBeenCalled();
    expect(externalManager.describeTool).not.toHaveBeenCalled();
    expect(externalManager.findToolServer).not.toHaveBeenCalled();
    expect(externalManager.getStatus).not.toHaveBeenCalled();
  });

  it('no-user flatten mode skips external definition enumeration entirely', async () => {
    const getFlattenableToolDefs = vi.fn().mockRejectedValue(
      new Error('must not enumerate external MCP'),
    );
    const result = await buildPiCustomTools({
      ...baseDeps,
      mcpManager: {
        serverNames: ['external-stdio'],
        getFlattenableToolDefs,
      },
      proxyInternalMcp: false,
      noUserAvailable: true,
      noUserExternalToolsPermissionSafe: false,
      sessionType: 'cron',
    });

    expect(getFlattenableToolDefs).not.toHaveBeenCalled();
    const names = (result.tools as any[]).map((tool) => tool.name);
    expect(names).toContain('mcp__orion__query_para');
    expect(names.some((name) => name.startsWith('mcp__external-stdio__'))).toBe(false);
    expect(names).not.toContain('mcp');
  });
});
