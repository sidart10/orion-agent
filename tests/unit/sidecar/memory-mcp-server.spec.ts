/**
 * Memory MCP Server Registration Tests
 *
 * Verifies that the memory MCP server is wired into the query handler
 * alongside canvas and cron servers.
 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';

describe('Memory MCP Server Registration', () => {
  // T17: Memory MCP Server Created in Handler
  it('MEM-REG-017: createMemoryMcpServer is importable and callable', async () => {
    const { createMemoryMcpServer } = await import('../../../src-tauri/sidecar/memory/tools.mjs');

    expect(typeof createMemoryMcpServer).toBe('function');

    // Call it with mock deps (same pattern as canvas)
    const tools: unknown[] = [];
    const mockTool = vi.fn((...args: unknown[]) => {
      const def = { name: args[0], handler: args[3] };
      tools.push(def);
      return def;
    });
    const mockServer = vi.fn((config: Record<string, unknown>) => ({ ...config, _mock: true }));

    const server = createMemoryMcpServer({
      log: vi.fn(),
      tool: mockTool,
      createSdkMcpServer: mockServer,
      invoke: vi.fn(),
    });

    expect(server).toBeDefined();
    expect(server.name).toBe('orion');
    expect(server._mock).toBe(true);
  });

  // T18: Memory Server Present in the query-time MCP surface
  // (F-007 decomposition moved the assembly to query/assemble-mcp-servers.mjs;
  // Spec 2 / mega-plan Task 5 replaced that with the engine-neutral catalog —
  // the memory raw defs now register as the catalog's 'orion' group.)
  it('MEM-REG-018: neutral-mcp-catalog.mjs registers the memory defs as the "orion" group', () => {
    const catalogSource = readFileSync('src-tauri/sidecar/query/neutral-mcp-catalog.mjs', 'utf-8');

    // Should source raw defs from the memory factory's builder
    expect(catalogSource).toContain('buildMemoryToolDefs');

    // Should register the group under the canonical 'orion' key
    expect(catalogSource).toMatch(/internalToolGroups\.set\(\s*"orion"/);

    // And auto-trust the server name (C3)
    expect(catalogSource).toMatch(/internalServerNames\.add\("orion"\)/);
  });
});
