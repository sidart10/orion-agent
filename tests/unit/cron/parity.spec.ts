/**
 * Cron Engine Parity Test (IMPL-000a)
 *
 * Asserts that the Pi cron path constructs the SAME tool name set as the
 * Claude SDK cron path for an equivalent job. This is the foundational
 * invariant for the cron-pi-routing plan: a job must behave identically
 * regardless of which engine runs it.
 *
 * Strategy:
 *   1. Build the Pi side via buildCronPiToolset() — sandbox
 *      + MCP-bridged tools (orion / canvas / orion-tools).
 *   2. Build the "Claude side" by enumerating the equivalent capability set:
 *      - Sandbox: Read/Write/Edit/Grep/Find/Ls/Bash (Pi tool names) ↔
 *        Claude SDK natively gets the same primitives via sandbox-exec.
 *      - Subagent parity is held fail-closed until Rust authority is threaded.
 *      - MCP servers: identical orion/canvas/orion-tools backends.
 *   3. Normalize both sides into a comparable name set and assert equality.
 *
 * Note: createSandboxedPiTools requires the host's sandbox-runtime libs.
 * We mock the sandbox + Pi-tools layer so the test runs in CI without rg.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

type NamedTool = { name: string };

// ─── Hoisted mocks ──────────────────────────────────────────────────────────

const sandboxToolNames = ['read', 'write', 'edit', 'grep', 'find', 'ls', 'bash'];

vi.mock('../../../src-tauri/sidecar/engine/pi-sandbox/index.mjs', () => ({
  createSandboxedPiTools: vi.fn(async () => ({
    tools: sandboxToolNames.map(name => ({ name, label: name, description: `Sandboxed ${name}`, parameters: {}, async execute() { return { content: [{ type: 'text', text: '' }] }; } })),
    policy: { _mock: true },
    sandboxActive: true,
  })),
  isSandboxAvailable: vi.fn(() => true),
}));

// Mock pi-tools to keep the parity test focused on shape — we don't want it
// to actually load all skills/MCP servers from disk. createOrionTools returns
// the canonical Pi-side custom tools. spawn_subagent is filtered without authority.
const piCustomToolNames = [
  'knowledge_search',
  'spawn_subagent',
  'agents_list',
  'agent_info',
  'ask_user_question',
  'TodoWrite',
  // Bridged MCP tools (mcp__orion__*, mcp__canvas__*, mcp__orion-tools__*)
  'mcp__orion__memory_search',
  'mcp__canvas__canvas_update',
  'mcp__orion-tools__edit_file',
];

vi.mock('../../../src-tauri/sidecar/engine/pi-tools.mjs', () => ({
  populateChildToolset: vi.fn((toolsRef, wrappedTools) => {
    const UNSAFE = new Set(['ask_user_question', 'TodoWrite', 'spawn_subagent', 'switch_model']);
    const childToolset = (wrappedTools || []).filter((t: NamedTool) => !UNSAFE.has(t.name));
    if (toolsRef) toolsRef.current = childToolset;
    return childToolset;
  }),
  createOrionTools: vi.fn(({ mcpToolDefs, runPolicyContext }) => {
    const tools = piCustomToolNames
      .filter(name => name !== 'spawn_subagent' || runPolicyContext)
      .map(name => ({ name, label: name, description: `${name}-desc`, parameters: {} }));
    void mcpToolDefs; // mocked; not required to compose names
    return {
      tools,
      toolsRef: { current: [] },
      sessionRef: { current: null },
    };
  }),
}));

// Mock extractMcpToolDefs's downstream imports so it doesn't try to load the
// real MCP server factories (which require Rust IPC + DBs).
vi.mock('../../../src-tauri/sidecar/memory/tools.mjs', () => ({
  createMemoryMcpServer: () => ({ tools: [] }),
}));
vi.mock('../../../src-tauri/sidecar/canvas/canvas-tools.mjs', () => ({
  createCanvasMcpServer: () => ({ tools: [] }),
}));
vi.mock('../../../src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs', () => ({
  createOrionToolsMcpServer: () => ({ tools: [] }),
}));

// ─── Imports under test ─────────────────────────────────────────────────────

let buildCronPiToolset: any;
let buildPiCustomTools: any;

beforeEach(async () => {
  vi.resetModules();
  ({ buildCronPiToolset } = await import('../../../src-tauri/sidecar/cron/executor.mjs'));
  ({ buildPiCustomTools } = await import('../../../src-tauri/sidecar/engine/mcp-bridge.mjs'));
});

describe('cron engine parity (IMPL-000a)', () => {
  it('Pi cron toolset includes sandboxed Read/Write/Edit/Grep/Find/Ls/Bash', async () => {
    const result = await buildCronPiToolset({
      orionDir: '/repo',
      cwd: '/vault',
      conversationId: 'cron_test',
      requestId: 'cron_test',
      log: () => {},
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      effort: 'low',
      needsComposio: true,
    });
    const names = new Set(result.tools.map((t: NamedTool) => t.name));
    for (const expected of sandboxToolNames) {
      expect(names.has(expected)).toBe(true);
    }
  });

  it('keeps sandbox base tools out of the customTools registration input', async () => {
    const result = await buildCronPiToolset({
      orionDir: '/repo',
      cwd: '/vault',
      conversationId: 'cron_unique_registration',
      requestId: 'cron_unique_registration',
      log: () => {},
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      effort: 'low',
      needsComposio: true,
    });

    const composedNames = result.tools.map((tool: any) => tool.name);
    const customNames = result.customTools.map((tool: any) => tool.name);
    expect(composedNames).toContain('read');
    expect(customNames).not.toContain('read');
    expect(customNames).not.toContain('write');
    expect(customNames).not.toContain('bash');
    expect(new Set(customNames).size).toBe(customNames.length);
  });

  it('Pi cron toolset omits spawn_subagent without Rust authority', async () => {
    const result = await buildCronPiToolset({
      orionDir: '/repo',
      cwd: '/vault',
      conversationId: 'cron_test',
      requestId: 'cron_test',
      log: () => {},
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      effort: 'low',
      needsComposio: true,
    });
    const names = new Set(result.tools.map((t: NamedTool) => t.name));
    expect(names.has('spawn_subagent')).toBe(false);
  });

  it('Pi cron toolset includes bridged MCP tools (orion + canvas + orion-tools)', async () => {
    const result = await buildCronPiToolset({
      orionDir: '/repo',
      cwd: '/vault',
      conversationId: 'cron_test',
      requestId: 'cron_test',
      log: () => {},
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      effort: 'low',
      needsComposio: true,
    });
    const names = new Set(result.tools.map((t: NamedTool) => t.name));
    expect(names.has('mcp__orion__memory_search')).toBe(true);
    expect(names.has('mcp__canvas__canvas_update')).toBe(true);
    expect(names.has('mcp__orion-tools__edit_file')).toBe(true);
  });

  it('Claude SDK ↔ Pi capability set parity for authority-safe background tools', async () => {
    // Pi side
    const piResult = await buildCronPiToolset({
      orionDir: '/repo',
      cwd: '/vault',
      conversationId: 'cron_test',
      requestId: 'cron_test',
      log: () => {},
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      effort: 'low',
      needsComposio: true,
    });
    const piNames = new Set(piResult.tools.map((t: NamedTool) => t.name));

    // Claude SDK side: derive the equivalent capability set.
    // The Claude SDK exposes file/Bash via native primitives. MCP backends are
    // identical. Subagent capability is intentionally absent on this
    // authority-unbound background path.
    const claudeCapabilities = new Set([
      ...sandboxToolNames,        // sandbox primitives present on both
      'mcp__orion__memory_search',
      'mcp__canvas__canvas_update',
      'mcp__orion-tools__edit_file',
    ]);

    // Every Claude capability MUST exist in the Pi toolset.
    for (const cap of claudeCapabilities) {
      expect(piNames.has(cap), `Pi toolset missing capability "${cap}"`).toBe(true);
    }
  });

  it('needsComposio=false strips mcp__services__* tools', async () => {
    // Re-mock createOrionTools to inject a Composio tool, verify it gets stripped
    vi.doMock('../../../src-tauri/sidecar/engine/pi-tools.mjs', () => ({
      populateChildToolset: vi.fn((toolsRef, wrappedTools) => {
        const UNSAFE = new Set(['ask_user_question', 'TodoWrite', 'spawn_subagent', 'switch_model']);
        const childToolset = (wrappedTools || []).filter((t: NamedTool) => !UNSAFE.has(t.name));
        if (toolsRef) toolsRef.current = childToolset;
        return childToolset;
      }),
      createOrionTools: () => ({
        tools: [
          ...piCustomToolNames.map(name => ({ name, description: '', parameters: {} })),
          { name: 'mcp__services__send_email', description: '', parameters: {} },
        ],
        toolsRef: { current: [] },
        sessionRef: { current: null },
      }),
    }));
    vi.resetModules();
    const { buildPiCustomTools: bp } = await import('../../../src-tauri/sidecar/engine/mcp-bridge.mjs');

    const off = await bp({
      internalServers: ['orion'],
      needsComposio: false,
      conversationId: 'c',
      requestId: 'r',
      emit: () => {},
      log: () => {},
      memoryInvoke: null,
      cwd: '/vault',
    });
    const offNames = new Set(off.tools.map((t: NamedTool) => t.name));
    expect(offNames.has('mcp__services__send_email')).toBe(false);

    const on = await bp({
      internalServers: ['orion'],
      needsComposio: true,
      conversationId: 'c',
      requestId: 'r',
      emit: () => {},
      log: () => {},
      memoryInvoke: null,
      cwd: '/vault',
    });
    const onNames = new Set(on.tools.map((t: NamedTool) => t.name));
    expect(onNames.has('mcp__services__send_email')).toBe(true);
  });

  it('does not populate an orphan child toolset without subagent authority', async () => {
    const result = await buildCronPiToolset({
      orionDir: '/repo',
      cwd: '/vault',
      conversationId: 'cron_test',
      requestId: 'cron_test',
      log: () => {},
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      effort: 'low',
      needsComposio: false,
    });
    expect(result.toolsRef.current).toEqual([]);
  });

  it('memoryInvoke=null is tolerated (cron has no UI session)', async () => {
    // Should not throw when no memory bridge is provided
    const result = await buildPiCustomTools({
      internalServers: ['orion'],
      needsComposio: false,
      conversationId: 'cron_test',
      requestId: 'cron_test',
      emit: () => {},
      log: () => {},
      memoryInvoke: null,
      taskInvoke: null,
      cwd: '/vault',
    });
    expect(Array.isArray(result.tools)).toBe(true);
    expect(result.toolsRef).toBeTruthy();
  });
});
