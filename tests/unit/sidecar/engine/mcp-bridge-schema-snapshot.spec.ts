import { describe, it, expect, vi } from 'vitest';

// Stub the heavy Pi subagent runner / executors so importing pi-tools.mjs
// (transitively via buildPiCustomTools → createOrionTools) doesn't pull in
// @earendil-works/pi-coding-agent (which has TUI deps that fail to load in
// jsdom — the unit project environment).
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
  extractMcpToolDefs,
  bridgeMcpTools,
  buildPiCustomTools,
} from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';

describe('mcp-bridge schema snapshot', () => {
  it('produces stable JSON Schema for every bridged tool', async () => {
    const servers = await extractMcpToolDefs({
      log: () => {},
      invoke: () => Promise.resolve([]),
      cwd: process.cwd(),
    });

    const allParameters: Record<string, unknown> = {};
    for (const { serverName, tools } of servers) {
      const bridged = bridgeMcpTools(serverName, tools as any, { log: () => {} });
      for (const tool of bridged) {
        allParameters[tool.name] = tool.parameters;
      }
    }

    expect(allParameters).toMatchSnapshot();
  });

  it('context_cache root has type:object (not bare oneOf)', async () => {
    const servers = await extractMcpToolDefs({
      log: () => {},
      invoke: () => Promise.resolve([]),
      cwd: process.cwd(),
    });

    const orionTools = servers.find((s: any) => s.serverName === 'orion-tools');
    const ctxCache = orionTools?.tools.find((t: any) => t.name === 'context_cache');
    expect(ctxCache).toBeDefined();

    const bridged = bridgeMcpTools('orion-tools', (ctxCache ? [ctxCache] : []) as any, {
      log: () => {},
    });

    expect(bridged[0]?.parameters.type).toBe('object');
    expect(Array.isArray(bridged[0]?.parameters.oneOf)).toBe(true);
  });
});

describe('mcp-bridge schema snapshot > proxy mode (Phase 5)', () => {
  // Phase 5 (PEX-extend-mcp-proxy-internal-2026-04-28): with proxyInternalMcp:true
  // (the new default), buildPiCustomTools returns ZERO bridged mcp__<server>__<tool>
  // tools — only direct Pi primitives + the `mcp` proxy. The OpenAI strict-validator
  // therefore never sees context_cache's discriminatedUnion at session start.
  it('proxy on: tool surface = direct primitives + mcp proxy (no mcp__* tools)', async () => {
    const result = await buildPiCustomTools({
      proxyInternalMcp: true,
      conversationId: 'test-conv',
      requestId: 'test-req',
      log: () => {},
      memoryInvoke: () => Promise.resolve([]),
      cwd: process.cwd(),
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      effort: 'low',
      // No agentsDir — agents_list/agent_info skipped
      // No emit/getRequestId for ask_user_question — skipped
    });

    const names = (result.tools || [])
      .map((t: any) => String(t.name || ''))
      .sort();

    // Assert NO bridged mcp__* tools in proxy mode
    expect(names.some((n: string) => n.startsWith('mcp__'))).toBe(false);

    // The `mcp` proxy is registered when CombinedMcpManager exists
    expect(names).toContain('mcp');

    // Direct primitives that don't depend on emit/agentsDir
    expect(names).toContain('TodoWrite');
    expect(names).toContain('knowledge_search');
    // No executable child authority is fabricated by this metadata-only
    // fixture. The declarative catalog path covers the conditional tool.
    expect(names).not.toContain('spawn_subagent');

    // mcpToolDefs is still returned so audit logs / cron parity work
    expect(Array.isArray(result.mcpToolDefs)).toBe(true);
    expect(result.mcpToolDefs.length).toBeGreaterThan(0);

    // Snapshot the full sorted name list for regression catch
    expect(names).toMatchSnapshot();
  });

  it('proxy off: legacy bridge behavior preserved (mcp__<server>__<tool> tools present)', async () => {
    const result = await buildPiCustomTools({
      proxyInternalMcp: false,
      conversationId: 'test-conv',
      requestId: 'test-req',
      log: () => {},
      memoryInvoke: () => Promise.resolve([]),
      cwd: process.cwd(),
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      effort: 'low',
    });

    const names = (result.tools || []).map((t: any) => String(t.name || ''));
    // Legacy mode: at least one mcp__* tool should be present
    expect(names.some((n: string) => n.startsWith('mcp__'))).toBe(true);
    // mcp__orion-tools__context_cache is the canary — it's the OpenAI-incompatible
    // tool whose legacy registration the proxy mode is designed to hide.
    expect(names).toContain('mcp__orion-tools__context_cache');
  });
});
