/**
 * IMPL-001 (WFS-remove-ambient-background-services-2026-05-27) — PRESERVATION GUARDRAIL
 *
 * The memory READ substrate must survive the ambient removal. `knowledge_search`
 * is an MCP read-only tool registered by `createMemoryMcpServer` (memory/tools.mjs)
 * that delegates to the `memory_search` Rust command via invoke(). It is unrelated
 * to the ambient JS scanner (memory-indexer.mjs) being deleted — the actual index
 * writer is the Rust MemoryIndexer, which also survives.
 *
 * This spec PASSES at IMPL-001 and MUST continue to pass after IMPL-002/005.
 *
 * NOTE: the orion memory MCP factory is `createMemoryMcpServer` (the anchor map and
 * context-package mistakenly referenced `createOrionMcpServer`; corrected in
 * .summaries/IMPL-001-anchor-revalidation.md).
 *
 * Anchor map: memory substrate PRESERVE (context-package memory_substrate_preserve).
 */

import { describe, it, expect, vi } from 'vitest';

interface CapturedTool {
  name: unknown;
  handler: (input: unknown) => Promise<unknown>;
}

async function buildServerWithMockInvoke(invoke: ReturnType<typeof vi.fn>) {
  const { createMemoryMcpServer } = await import(
    '../../../../src-tauri/sidecar/memory/tools.mjs'
  );

  const tools: CapturedTool[] = [];
  // tool(name, description, schema, handler, annotations)
  const mockTool = vi.fn((...args: unknown[]) => {
    const def = { name: args[0], handler: args[3] as CapturedTool['handler'] };
    tools.push(def);
    return def;
  });
  const mockServer = vi.fn((config: Record<string, unknown>) => ({
    ...config,
    _mock: true,
  }));

  const server = createMemoryMcpServer({
    log: vi.fn(),
    tool: mockTool,
    createSdkMcpServer: mockServer,
    invoke,
    emit: vi.fn(),
    getRequestId: () => 'req-test',
    getConversationId: () => 'conv-test',
  });

  return { server, tools };
}

describe('knowledge_search survives (IMPL-001 preservation guardrail)', () => {
  it('registers a knowledge_search tool in the orion MCP server', async () => {
    const { server, tools } = await buildServerWithMockInvoke(
      vi.fn().mockResolvedValue([]),
    );
    expect(server.name).toBe('orion');
    const knowledge = tools.find((t) => t.name === 'knowledge_search');
    expect(knowledge, 'knowledge_search tool was not registered').toBeDefined();
  });

  it('knowledge_search handler delegates to the memory_search command', async () => {
    const invoke = vi.fn().mockResolvedValue([
      { score: 0.9, source: 'memory', path: 'a/b.md', snippet: 'hi' },
    ]);
    const { tools } = await buildServerWithMockInvoke(invoke);
    const knowledge = tools.find((t) => t.name === 'knowledge_search')!;

    await knowledge.handler({ query: 'past discussion', maxResults: 3 });

    expect(invoke).toHaveBeenCalledWith(
      'memory_search',
      expect.objectContaining({ query: 'past discussion', maxResults: 3 }),
    );
  });
});
