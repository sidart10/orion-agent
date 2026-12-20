/**
 * HTML Artifact Tests
 *
 * HISTORY: Phase 4 originally split html_artifact into a standalone MCP tool.
 * It has since been RE-MERGED into the unified `canvas` tool as the `html`
 * action (the handler still reports `action: 'html_artifact'` in its result
 * for frontend routing). These tests cover:
 * 1. The canvas MCP server registration surface (no standalone html_artifact)
 * 2. The canvas tool's `html` action behavior (success/title/error/logging)
 */

import { describe, test, expect, vi } from 'vitest';

import { createCanvasMcpServer } from '../../../src-tauri/sidecar/canvas/canvas-tools.mjs';

// Mock SDK dependencies (same pattern as canvas-tools.spec.ts)
function createMockDeps() {
  const tools: Array<{
    name: string;
    handler: (input: Record<string, unknown>) => Promise<unknown>;
  }> = [];

  const mockTool = (
    name: string,
    _description: string,
    schema: unknown,
    handler: (input: Record<string, unknown>) => Promise<unknown>,
  ) => {
    if (
      schema &&
      typeof schema === 'object' &&
      typeof (schema as any).safeParseAsync !== 'function'
    ) {
      throw new Error(
        `Tool "${name}" schema must be a z.object() instance. Got: ${JSON.stringify(schema).substring(0, 100)}`,
      );
    }
    const toolDef = { name, handler, schema };
    tools.push(toolDef);
    return toolDef;
  };

  const mockCreateSdkMcpServer = (config: { name: string; version: string; tools: unknown[] }) => ({
    ...config,
    _type: 'mock-mcp-server',
  });

  return {
    tool: mockTool,
    createSdkMcpServer: mockCreateSdkMcpServer,
    log: vi.fn(),
    tools,
  };
}

function getToolHandler(deps: ReturnType<typeof createMockDeps>, toolName: string) {
  const toolDef = deps.tools.find((t) => t.name === toolName);
  if (!toolDef)
    throw new Error(
      `Tool ${toolName} not found. Available: ${deps.tools.map((t) => t.name).join(', ')}`,
    );
  return toolDef.handler;
}

describe('html artifact via canvas tool', () => {
  describe('MCP server registration', () => {
    test('registers the current canvas tool surface (html_artifact is an action, not a tool)', () => {
      const deps = createMockDeps();
      createCanvasMcpServer(deps);

      const toolNames = deps.tools.map((t) => t.name);
      expect(toolNames).toContain('canvas');
      expect(toolNames).toContain('sheet_operation');
      expect(toolNames).toContain('social_preview');
      expect(toolNames).toContain('list_media');
      expect(toolNames).toContain('canvas_screenshot');
      expect(toolNames).toContain('canvas_snapshot');
      // The standalone tool was re-merged into canvas as the `html` action
      expect(toolNames).not.toContain('html_artifact');
    });
  });

  describe('canvas html action handler', () => {
    test('returns success with html content', async () => {
      const deps = createMockDeps();
      createCanvasMcpServer(deps);
      const handler = getToolHandler(deps, 'canvas');

      const result = (await handler({
        action: 'html',
        html: '<h1>Hello World</h1>',
      })) as Record<string, unknown>;

      expect(result.success).toBe(true);
      expect(result.action).toBe('html_artifact');
      expect(result.title).toBe('HTML Artifact');
      expect(result.contentLength).toBe(20);
    });

    test('uses provided title when given', async () => {
      const deps = createMockDeps();
      createCanvasMcpServer(deps);
      const handler = getToolHandler(deps, 'canvas');

      const result = (await handler({
        action: 'html',
        html: '<div>Dashboard</div>',
        title: 'My Dashboard',
      })) as Record<string, unknown>;

      expect(result.success).toBe(true);
      expect(result.title).toBe('My Dashboard');
    });

    test('returns error when html is missing', async () => {
      const deps = createMockDeps();
      createCanvasMcpServer(deps);
      const handler = getToolHandler(deps, 'canvas');

      const result = (await handler({ action: 'html' })) as Record<string, unknown>;

      expect(result).toHaveProperty('isError', true);
    });

    test('logs the html length', async () => {
      const deps = createMockDeps();
      createCanvasMcpServer(deps);
      const handler = getToolHandler(deps, 'canvas');

      await handler({
        action: 'html',
        html: '<p>Test content</p>',
        title: 'Test',
      });

      expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('HTML artifact'));
      expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('19 chars'));
    });

    // WS-E: the canvas render is a client-side side-effect; the sidecar cannot
    // confirm it. The result must be HONEST about dispatch, never claim a
    // completed render.
    test('html result is honest about dispatch (no false "rendered" claim)', async () => {
      const deps = createMockDeps();
      createCanvasMcpServer(deps);
      const handler = getToolHandler(deps, 'canvas');

      const result = (await handler({
        action: 'html',
        html: '<h1>Hi</h1>',
        title: 'Doc',
      })) as Record<string, unknown>;

      expect(result.dispatched).toBe(true);
      expect(String(result.message)).toMatch(/dispatched/i);
      // Must NOT falsely assert a completed render (e.g. "rendered: Doc" /
      // "successfully rendered"). It may still *caution against* over-claiming.
      expect(String(result.message)).not.toMatch(/\b(successfully rendered|rendered:)/i);
    });
  });
});
