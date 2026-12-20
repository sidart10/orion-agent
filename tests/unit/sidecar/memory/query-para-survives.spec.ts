/**
 * IMPL-001 (WFS-remove-ambient-background-services-2026-05-27) — PRESERVATION GUARDRAIL
 *
 * `query_para` is the MCP read-only tool that returns PARA overview / projects /
 * tasks / inbox, backed directly by PARA query helpers (para_list_entities,
 * task_list, para_list_inbox) via invoke(). It is INDEPENDENT of the ambient
 * para-reconciler.mjs (the ambient _meta.yaml / CLAUDE.md writer) being deleted.
 * PARA reads must keep working without the reconciler.
 *
 * This spec PASSES at IMPL-001 and MUST continue to pass after IMPL-002/005.
 *
 * Anchor map: memory substrate PRESERVE; preserve query_para per session constraints.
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

describe('query_para survives (IMPL-001 preservation guardrail)', () => {
  it('registers a query_para tool in the orion MCP server', async () => {
    const { tools } = await buildServerWithMockInvoke(
      vi.fn().mockResolvedValue([]),
    );
    const queryPara = tools.find((t) => t.name === 'query_para');
    expect(queryPara, 'query_para tool was not registered').toBeDefined();
  });

  it('query_para (tasks scope) delegates to the task_list PARA helper', async () => {
    const invoke = vi.fn().mockResolvedValue([]);
    const { tools } = await buildServerWithMockInvoke(invoke);
    const queryPara = tools.find((t) => t.name === 'query_para')!;

    await queryPara.handler({ scope: 'tasks', detail: 'summary' });

    expect(invoke).toHaveBeenCalledWith('task_list', expect.any(Object));
  });

  it('query_para (overview scope) reads PARA entities + tasks + inbox without para-reconciler', async () => {
    const invoke = vi.fn().mockResolvedValue([]);
    const { tools } = await buildServerWithMockInvoke(invoke);
    const queryPara = tools.find((t) => t.name === 'query_para')!;

    await queryPara.handler({ scope: 'overview' });

    const calledCommands = invoke.mock.calls.map((c) => c[0]);
    expect(calledCommands).toContain('para_list_entities');
    expect(calledCommands).toContain('task_list');
    expect(calledCommands).toContain('para_list_inbox');
    // The reconciler command must NOT be part of a read path.
    expect(calledCommands).not.toContain('para_reconcile');
  });
});
