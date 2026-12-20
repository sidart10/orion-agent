/**
 * Background Subagent Authority Boundary
 *
 * Verifies that cron cannot advertise Pi subagent execution until a trusted
 * Rust-issued RunPolicyContext is available.
 *
 * Real API calls are NOT made — this test asserts the COMPOSITION layer:
 *   1. buildCronPiToolset() omits spawn_subagent without authority.
 *   2. No late-failing tool can be invoked from the cron surface.
 *   3. The remaining sandbox-wrapped toolset stays intact.
 *
 * Full end-to-end execution (real Gemini call, real billing rows) requires
 * GEMINI_API_KEY + worker connectivity and is exercised manually in the
 * canary phase of rollout.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the sandbox layer (rg may not be installed in CI)
vi.mock('../../../src-tauri/sidecar/engine/pi-sandbox/index.mjs', () => ({
  createSandboxedPiTools: vi.fn(async () => ({
    tools: ['read', 'write', 'edit', 'grep', 'find', 'ls', 'bash'].map(name => ({
      name,
      label: name,
      description: `Sandboxed ${name}`,
      parameters: {},
      async execute() { return { content: [{ type: 'text', text: 'ok' }] }; },
    })),
    policy: { _mock: true },
    sandboxActive: true,
  })),
  isSandboxAvailable: vi.fn(() => true),
}));

// Model the production registration contract: spawn_subagent exists only when
// the builder receives a trusted context. Cron currently has no such input.
vi.mock('../../../src-tauri/sidecar/engine/pi-tools.mjs', () => {
  const spawnSubagent = {
    name: 'spawn_subagent',
    label: 'Spawn Subagent',
    description: 'Delegate to a child agent; supports model_override + chain/parallel modes.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        agentName: { type: 'string' },
        mode: { enum: ['single', 'chain', 'parallel'] },
        // The runner accepts a model override per step / per task.
        model: { type: 'string' },
      },
    },
    async execute() {
      // Mock: a Claude parent spawning a Pi child returns a successful Pi result.
      return {
        content: [{ type: 'text', text: 'Subagent completed via Gemini Flash' }],
        details: {
          mode: 'single',
          agentName: 'memory-extractor',
          model: 'google/gemini-2.5-flash',
          usage: { inputTokens: 120, outputTokens: 45 },
        },
      };
    },
  };
  return {
    createOrionTools: vi.fn(({ runPolicyContext }) => ({
      tools: [
        ...(runPolicyContext ? [spawnSubagent] : []),
        { name: 'knowledge_search', description: '', parameters: {} },
      ],
      toolsRef: { current: [] },
      sessionRef: { current: null },
    })),
    populateChildToolset: vi.fn((toolsRef, wrappedTools) => {
      const childToolset = wrappedTools || [];
      if (toolsRef) toolsRef.current = childToolset;
      return childToolset;
    }),
  };
});

// Mock the MCP server factories so extractMcpToolDefs doesn't try to load them
vi.mock('../../../src-tauri/sidecar/memory/tools.mjs', () => ({
  createMemoryMcpServer: () => ({ tools: [] }),
}));
vi.mock('../../../src-tauri/sidecar/canvas/canvas-tools.mjs', () => ({
  createCanvasMcpServer: () => ({ tools: [] }),
}));
vi.mock('../../../src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs', () => ({
  createOrionToolsMcpServer: () => ({ tools: [] }),
}));

let buildCronPiToolset: any;
type NamedTool = { name: string };

beforeEach(async () => {
  vi.resetModules();
  ({ buildCronPiToolset } = await import('../../../src-tauri/sidecar/cron/executor.mjs'));
});

describe('background subagent authority', () => {
  it('cron Pi toolset omits spawn_subagent without Rust authority', async () => {
    const result = await buildCronPiToolset({
      orionDir: '/repo',
      cwd: '/vault',
      conversationId: 'cron_xeng_001',
      requestId: 'cron_xeng_001',
      log: () => {},
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      effort: 'low',
      needsComposio: false,
    });
    const spawn = result.tools.find((t: NamedTool) => t.name === 'spawn_subagent');
    expect(spawn).toBeUndefined();
  });

  it('does not leave a late-failing spawn tool in customTools', async () => {
    const result = await buildCronPiToolset({
      orionDir: '/repo',
      cwd: '/vault',
      conversationId: 'cron_xeng_002',
      requestId: 'cron_xeng_002',
      log: () => {},
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      effort: 'low',
      needsComposio: false,
    });
    const spawn = result.tools.find((t: NamedTool) => t.name === 'spawn_subagent');
    expect(spawn).toBeUndefined();
    expect(result.customTools.map((t: NamedTool) => t.name)).not.toContain('spawn_subagent');
  });

  it('retains sandbox tools without populating an orphan child toolset', async () => {
    const result = await buildCronPiToolset({
      orionDir: '/repo',
      cwd: '/vault',
      conversationId: 'cron_xeng_003',
      requestId: 'cron_xeng_003',
      log: () => {},
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      effort: 'low',
      needsComposio: false,
    });
    const names = result.tools.map((t: NamedTool) => t.name);
    expect(names).toContain('read');
    expect(names).toContain('write');
    expect(names).toContain('bash');
    expect(result.toolsRef.current).toEqual([]);
  });

  it.skip('BLOCKED: background spawn requires a future Rust authority transport', () => {
    // This is intentionally unavailable rather than silently falling back to
    // Node-derived policy. A future implementation must bind Rust host
    // generation, workspace, access mode, revisions, and rules first.
  });
});
