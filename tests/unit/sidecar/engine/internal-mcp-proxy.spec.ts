/**
 * End-to-end-ish proxy flow test (Phase 5 — PEX-extend-mcp-proxy-internal).
 *
 * Wires the full proxy stack — extractMcpToolDefs → InternalMcpManager →
 * CombinedMcpManager → createMcpProxyTool — and exercises the discover-then-
 * use pattern (search → describe → call) against the real `context_cache`
 * tool. This is the ground-truth gate that proxy mode preserves the
 * behavior the bridged registration gave today.
 *
 * Invariants asserted:
 *   1. `mcp.search('cache')` returns at least `context_cache`.
 *   2. `mcp.describe('context_cache')` returns its parameter schema.
 *   3. `mcp.call('context_cache', {op:'status'})` returns a non-error result.
 */
import { describe, it, expect, vi } from 'vitest';

// Stub the heavy Pi subagent runner / executors so importing pi-tools.mjs
// (transitively for createMcpProxyTool resolution) doesn't pull in
// @earendil-works/pi-coding-agent (TUI deps fail to load in jsdom).
vi.mock('../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs', () => ({
  runSubagent: vi.fn().mockResolvedValue({ text: '', error: false, exitCode: 0 }),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-chain-executor.mjs', () => ({
  executeChain: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '' }] }),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs', () => ({
  executeParallel: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '' }] }),
}));

import { extractMcpToolDefs } from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';
import { InternalMcpManager } from '../../../../src-tauri/sidecar/engine/internal-mcp-manager.mjs';
import { CombinedMcpManager } from '../../../../src-tauri/sidecar/engine/combined-mcp-manager.mjs';
import { createOrionTools } from '../../../../src-tauri/sidecar/engine/pi-tools.mjs';

async function buildProxyToolBackedByInternal() {
  const servers = await extractMcpToolDefs({
    log: () => {},
    invoke: () => Promise.resolve([]),
    cwd: process.cwd(),
  });
  const internal = new InternalMcpManager(servers, { log: () => {} });
  const combined = new CombinedMcpManager(null, internal, { log: () => {} });
  // Only the proxy tool — pass empty mcpToolDefs so nothing else is bridged.
  const orionResult: any = createOrionTools({
    invoke: null as any,
    log: () => {},
    mcpToolDefs: [],
    mcpManager: combined,
  } as any);
  const tools = orionResult.tools as any[];
  const proxy = tools.find((t) => t.name === 'mcp');
  if (!proxy) throw new Error('expected `mcp` proxy tool to be registered');
  return proxy;
}

describe('mcp proxy → InternalMcpManager (Phase 5)', () => {
  it('search("cache") finds context_cache', async () => {
    const proxy = await buildProxyToolBackedByInternal();
    const result = await proxy.execute('test-call-id', { search: 'cache' }, undefined, undefined, undefined);
    const text = result.content?.[0]?.text || '';
    expect(text).toMatch(/context_cache/);
  });

  it('describe("context_cache") returns the parameter schema', async () => {
    const proxy = await buildProxyToolBackedByInternal();
    const result = await proxy.execute('test-call-id', { describe: 'context_cache' }, undefined, undefined, undefined);
    const text = result.content?.[0]?.text || '';
    // The describe output prints the JSON schema fenced in ```json …```
    expect(text).toMatch(/Parameters/);
    expect(text).toMatch(/"type"/);
    // context_cache uses discriminatedUnion('op', ...) — schema text contains "op"
    expect(text).toMatch(/"op"/);
  });

  it('call context_cache via proxy produces a non-error envelope', async () => {
    const proxy = await buildProxyToolBackedByInternal();
    const result = await proxy.execute(
      'test-call-id',
      { tool: 'context_cache', args: JSON.stringify({ op: 'status' }) },
      undefined,
      undefined,
      undefined,
    );
    // Whatever context_cache returns (entry-count info or a sensible error
    // when the cache is empty), the envelope must NOT include details.error.
    expect(result.details?.error).not.toBe(true);
    // And the content should be a text array (proxy normalization invariant)
    expect(Array.isArray(result.content)).toBe(true);
    expect(typeof result.content[0]?.text).toBe('string');
  });
});
