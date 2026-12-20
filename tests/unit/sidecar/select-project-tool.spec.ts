/**
 * Tests for select_project MCP tool
 *
 * Tests the select_project tool added to the orion MCP server in memory/tools.mjs.
 * Uses the same DI mock pattern as memory-tools.spec.ts.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock fs module before importing the tools
// ESM modules need `default` export to satisfy `import fs from 'fs'` patterns
vi.mock('fs', () => {
  const mock = {
    existsSync: vi.fn(() => false),
    readdirSync: vi.fn(() => []),
    readFileSync: vi.fn(() => ''),
  };
  return { ...mock, default: mock };
});

const { existsSync, readdirSync, readFileSync } = await import('fs');

// ---------------------------------------------------------------------------
// DI mock factory (matches memory-tools.spec.ts pattern)
// ---------------------------------------------------------------------------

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
    // Validate schema is a Zod object (has safeParseAsync)
    if (schema && typeof schema === 'object' && typeof (schema as any).safeParseAsync !== 'function') {
      throw new Error(
        `Tool "${name}" schema must be a z.object() instance. Got: ${JSON.stringify(schema).substring(0, 100)}`,
      );
    }
    const toolDef = { name, handler };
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
    invoke: vi.fn(),
    emit: vi.fn(),
    getRequestId: vi.fn(() => 'req-001'),
    getConversationId: vi.fn(() => 'conv-001'),
    tools,
  };
}

function getToolHandler(deps: ReturnType<typeof createMockDeps>, toolName: string) {
  const toolDef = deps.tools.find(t => t.name === toolName);
  if (!toolDef) throw new Error(`Tool "${toolName}" not found. Available: ${deps.tools.map(t => t.name).join(', ')}`);
  return toolDef.handler;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('select_project tool', () => {
  let deps: ReturnType<typeof createMockDeps>;
  let handler: (input: Record<string, unknown>) => Promise<unknown>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(existsSync).mockReset();
    vi.mocked(readdirSync).mockReset();
    vi.mocked(readFileSync).mockReset();

    deps = createMockDeps();
    const { createMemoryMcpServer } = await import(
      '../../../src-tauri/sidecar/memory/tools.mjs'
    );
    createMemoryMcpServer(deps);
    handler = getToolHandler(deps, 'select_project');
  });

  it('is registered in the orion MCP server', () => {
    const toolNames = deps.tools.map(t => t.name);
    expect(toolNames).toContain('select_project');
  });

  it('server registers the full current tool surface (20 factories incl. select_project)', () => {
    // The orion server grew well past the original 5-tool surface (PARA
    // split tools, session queries, task runs, spawn_session, ...).
    // deps.tools collects every tool() factory call (20 — spawn_session is
    // constructed but only SERVED when allowSpawn=true; `remember` added
    // Phase 3a / MEM-01 2026-06-17; `reindex` added R9 / Phase 8 2026-06-20).
    expect(deps.tools).toHaveLength(20);
    expect(deps.tools.map(t => t.name)).toContain('select_project');
  });

  describe('slug-based lookup', () => {
    it('emits projectContextChange for existing project slug', async () => {
      vi.mocked(existsSync).mockReturnValue(true);

      const result = await handler({ projectSlug: 'website-redesign' }) as any;

      expect(deps.emit).toHaveBeenCalledOnce();
      expect(deps.emit).toHaveBeenCalledWith(expect.objectContaining({
        type: 'projectContextChange',
        projectSlug: 'website-redesign',
        action: 'selected',
        conversationId: 'conv-001',
      }));
      expect(result.content[0].text).toContain('website-redesign');
      expect(result.isError).toBeUndefined();
    });

    it('returns error for non-existent project slug', async () => {
      vi.mocked(existsSync).mockReturnValue(false);

      const result = await handler({ projectSlug: 'nonexistent' }) as any;

      expect(deps.emit).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('nonexistent');
    });
  });

  describe('name-based lookup', () => {
    it('resolves project name to slug via _meta.yaml scan', async () => {
      vi.mocked(readdirSync).mockReturnValue([
        { name: 'website-redesign', isDirectory: () => true } as any,
        { name: 'mobile-app', isDirectory: () => true } as any,
      ]);
      vi.mocked(readFileSync).mockImplementation((path: any) => {
        if (String(path).includes('website-redesign')) return 'name: Website Redesign\n';
        if (String(path).includes('mobile-app')) return 'name: Mobile App\n';
        throw new Error('ENOENT');
      });

      const result = await handler({ projectName: 'Website Redesign' }) as any;

      expect(deps.emit).toHaveBeenCalledOnce();
      expect(deps.emit).toHaveBeenCalledWith(expect.objectContaining({
        projectSlug: 'website-redesign',
        action: 'selected',
      }));
      expect(result.content[0].text).toContain('website-redesign');
    });

    it('handles case-insensitive name matching', async () => {
      vi.mocked(readdirSync).mockReturnValue([
        { name: 'my-project', isDirectory: () => true } as any,
      ]);
      vi.mocked(readFileSync).mockReturnValue('name: My Project\n');

      const result = await handler({ projectName: 'my project' }) as any;

      expect(deps.emit).toHaveBeenCalledOnce();
      expect(result.isError).toBeUndefined();
    });

    it('returns error when name not found', async () => {
      vi.mocked(readdirSync).mockReturnValue([
        { name: 'other-project', isDirectory: () => true } as any,
      ]);
      vi.mocked(readFileSync).mockReturnValue('name: Other Project\n');

      const result = await handler({ projectName: 'Nonexistent Project' }) as any;

      expect(deps.emit).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Nonexistent Project');
    });

    it('skips directories without _meta.yaml (no fallback to dir name)', async () => {
      vi.mocked(readdirSync).mockReturnValue([
        { name: 'my-project', isDirectory: () => true } as any,
      ]);
      vi.mocked(readFileSync).mockImplementation(() => { throw new Error('ENOENT'); });

      // Directories without _meta.yaml are skipped in name-based lookup
      const result = await handler({ projectName: 'my-project' }) as any;

      expect(deps.emit).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
    });

    it('skips hidden directories during name scan', async () => {
      vi.mocked(readdirSync).mockReturnValue([
        { name: '.hidden', isDirectory: () => true } as any,
        { name: 'visible', isDirectory: () => true } as any,
      ]);
      vi.mocked(readFileSync).mockReturnValue('name: Visible\n');

      const result = await handler({ projectName: 'Visible' }) as any;

      expect(deps.emit).toHaveBeenCalledOnce();
      expect(deps.emit).toHaveBeenCalledWith(expect.objectContaining({
        projectSlug: 'visible',
      }));
    });
  });

  describe('external_path resolution (block-aware manifest read)', () => {
    const EXT_PATH = '/Users/dev/external-project';

    it('resolves external_path from an index.md-only (migrated) project', async () => {
      // The project dir exists, index.md exists (so _meta.yaml is NOT read),
      // and the external path exists on disk.
      vi.mocked(existsSync).mockImplementation((path: any) => {
        const p = String(path);
        if (p.endsWith('index.md')) return true;
        if (p === EXT_PATH) return true;
        // The project dir itself exists; _meta.yaml is irrelevant here.
        return !p.endsWith('_meta.yaml');
      });
      vi.mocked(readFileSync).mockImplementation((path: any) => {
        const p = String(path);
        if (p.endsWith('index.md')) {
          // index.md uses a leading frontmatter fence.
          return `---\nname: External Project\nexternal_path: ${EXT_PATH}\n---\n## Body\n`;
        }
        throw new Error('ENOENT'); // _meta.yaml must NOT be read for a migrated entity
      });

      await handler({ projectSlug: 'external-project' });

      const emittedEvent = deps.emit.mock.calls[0][0];
      // resolvedProjectPath must be the external folder, not the vault dir.
      expect(emittedEvent.projectPath).toBe(EXT_PATH);
    });

    it('resolves external_path from a legacy _meta.yaml-only project', async () => {
      // No index.md → falls back to _meta.yaml (plain YAML, no fence).
      vi.mocked(existsSync).mockImplementation((path: any) => {
        const p = String(path);
        if (p.endsWith('index.md')) return false; // migrated file absent
        if (p === EXT_PATH) return true;
        return true; // project dir + _meta.yaml present
      });
      vi.mocked(readFileSync).mockImplementation((path: any) => {
        const p = String(path);
        if (p.endsWith('_meta.yaml')) {
          return `name: Legacy Project\nexternal_path: ${EXT_PATH}\n`;
        }
        throw new Error('ENOENT');
      });

      await handler({ projectSlug: 'legacy-project' });

      const emittedEvent = deps.emit.mock.calls[0][0];
      expect(emittedEvent.projectPath).toBe(EXT_PATH);
    });

    it('keeps the vault path when the external_path does not exist on disk', async () => {
      vi.mocked(existsSync).mockImplementation((path: any) => {
        const p = String(path);
        if (p.endsWith('index.md')) return true;
        if (p === EXT_PATH) return false; // external folder missing → no resolution
        return true;
      });
      vi.mocked(readFileSync).mockImplementation((path: any) => {
        const p = String(path);
        if (p.endsWith('index.md')) {
          return `---\nname: External Project\nexternal_path: ${EXT_PATH}\n---\n`;
        }
        throw new Error('ENOENT');
      });

      await handler({ projectSlug: 'external-project' });

      const emittedEvent = deps.emit.mock.calls[0][0];
      // Falls back to the in-vault project directory.
      expect(emittedEvent.projectPath).not.toBe(EXT_PATH);
      expect(emittedEvent.projectPath).toContain('external-project');
    });
  });

  describe('error handling', () => {
    it('returns error when projects directory is missing', async () => {
      vi.mocked(readdirSync).mockImplementation(() => { throw new Error('ENOENT'); });

      const result = await handler({ projectName: 'Anything' }) as any;

      expect(result.isError).toBe(true);
    });

    it('does not emit when emit is not provided', async () => {
      // Create server without emit
      const noDeps = { ...createMockDeps(), emit: undefined } as any;
      const { createMemoryMcpServer } = await import(
        '../../../src-tauri/sidecar/memory/tools.mjs'
      );
      createMemoryMcpServer(noDeps);
      const noEmitHandler = getToolHandler(noDeps, 'select_project');

      vi.mocked(existsSync).mockReturnValue(true);
      const result = await noEmitHandler({ projectSlug: 'my-project' }) as any;

      // Should still return success, just no event emitted
      expect(result.content[0].text).toContain('my-project');
      expect(result.isError).toBeUndefined();
    });
  });

  describe('event shape', () => {
    it('emitted event has all required fields for Rust deserialization', async () => {
      vi.mocked(existsSync).mockReturnValue(true);

      await handler({ projectSlug: 'test-project' });

      const emittedEvent = deps.emit.mock.calls[0][0];
      expect(emittedEvent).toHaveProperty('type', 'projectContextChange');
      expect(emittedEvent).toHaveProperty('id', 'req-001');
      expect(emittedEvent).toHaveProperty('conversationId', 'conv-001');
      expect(emittedEvent).toHaveProperty('projectPath');
      expect(emittedEvent).toHaveProperty('projectSlug', 'test-project');
      expect(emittedEvent).toHaveProperty('action', 'selected');
    });

    it('projectPath includes full path to project directory', async () => {
      vi.mocked(existsSync).mockReturnValue(true);

      await handler({ projectSlug: 'my-proj' });

      const emittedEvent = deps.emit.mock.calls[0][0];
      expect(emittedEvent.projectPath).toContain('Orion');
      expect(emittedEvent.projectPath).toContain('Projects');
      expect(emittedEvent.projectPath).toContain('my-proj');
    });
  });

  describe('Zod schema validation', () => {
    it('schema passes safeParseAsync check (Zod v4 compatible)', () => {
      // This is implicitly tested by createMockDeps().tool() which validates safeParseAsync
      // If the schema were invalid, createMemoryMcpServer would have thrown
      expect(deps.tools.find(t => t.name === 'select_project')).toBeDefined();
    });
  });
});
