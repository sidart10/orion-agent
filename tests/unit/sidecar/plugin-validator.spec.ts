/**
 * Plugin Validator Unit Tests (Phase 0B)
 *
 * Tests for src-tauri/sidecar/plugins/plugin-validator.mjs
 *
 * The validatePlugin function checks:
 * 1. Plugin directory exists
 * 2. Manifest at .claude-plugin/plugin.json (optional)
 * 3. If manifest exists, validates against PluginManifestSchema (Zod safeParseAsync)
 * 4. At least one component exists (commands/, skills/, agents/, hooks/, .mcp.json, or manifest)
 * 5. Skills directories contain SKILL.md files
 * 6. If no manifest, derive name from directory basename
 *
 * Strategy: DI pattern - inject mock fs/path/imports via _deps parameter.
 * No vi.mock() needed for the production module.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { validatePlugin } from '../../../src-tauri/sidecar/plugins/plugin-validator.mjs';

// =============================================================================
// Mock Factories
// =============================================================================

function createMockDeps(overrides: Record<string, any> = {}) {
  const defaultManifest = {
    name: 'test-plugin',
    version: '1.0.0',
    description: 'A test plugin',
  };

  const mockDeps = {
    readFileSync: vi.fn().mockReturnValue(JSON.stringify(defaultManifest)),
    existsSync: vi.fn().mockReturnValue(true),
    readdirSync: vi.fn().mockReturnValue([]),
    join: (...parts: string[]) => parts.join('/'),
    basename: (p: string) => p.split('/').pop() || '',
    importConstants: vi.fn().mockResolvedValue({
      PLUGIN_MANIFEST_DIR: '.claude-plugin',
      PLUGIN_MANIFEST_FILE: 'plugin.json',
      RESERVED_MCP_SERVERS: new Set(['services', 'canvas', 'media', 'orion']),
    }),
    importSchemas: vi.fn().mockResolvedValue({
      PluginManifestSchema: {
        safeParseAsync: vi.fn().mockResolvedValue({
          success: true,
          data: defaultManifest,
        }),
      },
    }),
    ...overrides,
  };

  return mockDeps;
}

// =============================================================================
// Tests
// =============================================================================

describe('validatePlugin', () => {
  // -------------------------------------------------------------------------
  // Directory existence
  // -------------------------------------------------------------------------

  describe('directory existence', () => {
    it('returns invalid when plugin directory does not exist', async () => {
      const deps = createMockDeps({
        existsSync: vi.fn().mockReturnValue(false),
      });

      const result = await validatePlugin('/fake/path/my-plugin', deps);

      expect(result.valid).toBe(false);
      expect(result.errors).toContain('Plugin directory does not exist');
      expect(result.manifest).toBeNull();
    });

    it('checks the plugin directory path passed as argument', async () => {
      const deps = createMockDeps({
        existsSync: vi.fn().mockReturnValue(false),
      });

      await validatePlugin('/specific/plugin/dir', deps);

      expect(deps.existsSync).toHaveBeenCalledWith('/specific/plugin/dir');
    });
  });

  // -------------------------------------------------------------------------
  // Manifest validation
  // -------------------------------------------------------------------------

  describe('manifest validation', () => {
    it('loads manifest from .claude-plugin/plugin.json when it exists', async () => {
      const manifest = { name: 'my-plugin', version: '2.0.0' };
      const existsSync = vi.fn().mockImplementation((path: string) => {
        // Plugin dir, manifest path, and at least one component
        return true;
      });
      const deps = createMockDeps({
        existsSync,
        readFileSync: vi.fn().mockReturnValue(JSON.stringify(manifest)),
        importSchemas: vi.fn().mockResolvedValue({
          PluginManifestSchema: {
            safeParseAsync: vi.fn().mockResolvedValue({
              success: true,
              data: manifest,
            }),
          },
        }),
      });

      const result = await validatePlugin('/plugins/my-plugin', deps);

      expect(result.manifest).toEqual(manifest);
      expect(result.valid).toBe(true);
    });

    it('reports error when manifest JSON is malformed', async () => {
      const deps = createMockDeps({
        readFileSync: vi.fn().mockReturnValue('not valid json {{{'),
      });

      const result = await validatePlugin('/plugins/broken', deps);

      expect(result.errors.some((e: string) => e.includes('Failed to read plugin.json'))).toBe(true);
    });

    it('reports error when manifest fails Zod schema validation', async () => {
      const manifest = { name: 'INVALID NAME WITH SPACES' };
      const deps = createMockDeps({
        readFileSync: vi.fn().mockReturnValue(JSON.stringify(manifest)),
        importSchemas: vi.fn().mockResolvedValue({
          PluginManifestSchema: {
            safeParseAsync: vi.fn().mockResolvedValue({
              success: false,
              error: {
                issues: [{ message: 'Must be kebab-case' }],
              },
            }),
          },
        }),
      });

      const result = await validatePlugin('/plugins/bad-manifest', deps);

      expect(result.errors.some((e: string) => e.includes('Invalid plugin.json'))).toBe(true);
      expect(result.errors.some((e: string) => e.includes('kebab-case'))).toBe(true);
    });

    it('works without a manifest (optional)', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('commands')) return true;
        return true; // plugin dir itself
      });

      const deps = createMockDeps({ existsSync });

      const result = await validatePlugin('/plugins/no-manifest', deps);

      expect(result.valid).toBe(true);
      // Should derive name from directory basename
      expect(result.manifest).toEqual({ name: 'no-manifest' });
    });
  });

  // -------------------------------------------------------------------------
  // Component discovery
  // -------------------------------------------------------------------------

  describe('component discovery', () => {
    it('accepts a plugin with only a commands/ directory', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('commands')) return true;
        if (path.includes('skills')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        if (path.includes('.mcp.json')) return false;
        return true; // plugin dir
      });

      const deps = createMockDeps({ existsSync });

      const result = await validatePlugin('/plugins/commands-only', deps);

      expect(result.valid).toBe(true);
    });

    it('accepts a plugin with only a .mcp.json file', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('commands')) return false;
        if (path.includes('skills')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        if (path.includes('.mcp.json')) return true;
        return true; // plugin dir
      });

      const deps = createMockDeps({ existsSync });

      const result = await validatePlugin('/plugins/mcp-only', deps);

      expect(result.valid).toBe(true);
    });

    it('accepts a plugin with only a manifest (no component dirs)', async () => {
      const manifest = { name: 'manifest-only', version: '1.0.0' };
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return true;
        if (path.includes('commands')) return false;
        if (path.includes('skills')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        if (path.includes('.mcp.json')) return false;
        return true; // plugin dir
      });

      const deps = createMockDeps({
        existsSync,
        readFileSync: vi.fn().mockReturnValue(JSON.stringify(manifest)),
        importSchemas: vi.fn().mockResolvedValue({
          PluginManifestSchema: {
            safeParseAsync: vi.fn().mockResolvedValue({
              success: true,
              data: manifest,
            }),
          },
        }),
      });

      const result = await validatePlugin('/plugins/manifest-only', deps);

      expect(result.valid).toBe(true);
    });

    it('reports error when no manifest and no components exist', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('commands')) return false;
        if (path.includes('skills')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        if (path.includes('.mcp.json')) return false;
        if (path.includes('_registry.yaml')) return false; // tools/_registry.yaml (Phase 7)
        return true; // plugin dir
      });

      const deps = createMockDeps({ existsSync });

      const result = await validatePlugin('/plugins/empty', deps);

      expect(result.valid).toBe(false);
      expect(result.errors).toContain('Plugin has no manifest and no discoverable components');
    });
  });

  // -------------------------------------------------------------------------
  // Skills validation
  // -------------------------------------------------------------------------

  describe('skills validation', () => {
    it('validates that skill directories contain SKILL.md', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('skills') && path.includes('SKILL.md')) return false; // Missing SKILL.md
        if (path.includes('skills')) return true;
        if (path.includes('commands')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        if (path.includes('.mcp.json')) return false;
        return true; // plugin dir
      });

      const readdirSync = vi.fn().mockReturnValue([
        { name: 'email-triage', isDirectory: () => true },
        { name: 'task-sort', isDirectory: () => true },
      ]);

      const deps = createMockDeps({ existsSync, readdirSync });

      const result = await validatePlugin('/plugins/bad-skills', deps);

      expect(result.valid).toBe(false);
      expect(result.errors).toContain('Skill "email-triage" missing SKILL.md');
      expect(result.errors).toContain('Skill "task-sort" missing SKILL.md');
    });

    it('passes when all skill directories contain SKILL.md', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('SKILL.md')) return true; // All skills have SKILL.md
        if (path.includes('skills')) return true;
        if (path.includes('commands')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        if (path.includes('.mcp.json')) return false;
        return true; // plugin dir
      });

      const readdirSync = vi.fn().mockReturnValue([
        { name: 'email-triage', isDirectory: () => true },
        { name: 'task-sort', isDirectory: () => true },
      ]);

      const deps = createMockDeps({ existsSync, readdirSync });

      const result = await validatePlugin('/plugins/good-skills', deps);

      expect(result.valid).toBe(true);
    });

    it('ignores non-directory entries in skills folder', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('skills')) return true;
        if (path.includes('commands')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        if (path.includes('.mcp.json')) return false;
        return true;
      });

      const readdirSync = vi.fn().mockReturnValue([
        { name: 'README.md', isDirectory: () => false },
        { name: '.DS_Store', isDirectory: () => false },
      ]);

      const deps = createMockDeps({ existsSync, readdirSync });

      const result = await validatePlugin('/plugins/skills-with-files', deps);

      // No errors about missing SKILL.md for non-directory entries
      expect(result.errors.filter((e: string) => e.includes('SKILL.md'))).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // Name derivation
  // -------------------------------------------------------------------------

  describe('name derivation', () => {
    it('derives name from directory basename when no manifest', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('commands')) return true;
        return true;
      });

      const deps = createMockDeps({ existsSync });

      const result = await validatePlugin('/home/user/plugins/customer-support', deps);

      expect(result.manifest).toEqual({ name: 'customer-support' });
    });

    it('uses manifest name over directory basename', async () => {
      const manifest = { name: 'official-name', version: '1.0.0' };
      const deps = createMockDeps({
        readFileSync: vi.fn().mockReturnValue(JSON.stringify(manifest)),
        importSchemas: vi.fn().mockResolvedValue({
          PluginManifestSchema: {
            safeParseAsync: vi.fn().mockResolvedValue({
              success: true,
              data: manifest,
            }),
          },
        }),
      });

      const result = await validatePlugin('/plugins/dir-name', deps);

      expect((result.manifest as any)!.name).toBe('official-name');
    });
  });

  // -------------------------------------------------------------------------
  // Dynamic imports (injectable)
  // -------------------------------------------------------------------------

  describe('dependency injection', () => {
    it('calls importConstants to get plugin directory constants', async () => {
      const deps = createMockDeps();

      await validatePlugin('/plugins/test', deps);

      // Called at least once for manifest dir constants, possibly twice if
      // .mcp.json exists (second call fetches RESERVED_MCP_SERVERS)
      expect(deps.importConstants).toHaveBeenCalled();
    });

    it('calls importSchemas when manifest exists', async () => {
      const deps = createMockDeps();

      await validatePlugin('/plugins/test', deps);

      expect(deps.importSchemas).toHaveBeenCalledTimes(1);
    });

    it('does not call importSchemas when no manifest file exists', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('commands')) return true;
        return true;
      });

      const deps = createMockDeps({ existsSync });

      await validatePlugin('/plugins/test', deps);

      expect(deps.importSchemas).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // Fix 0B: Reserved MCP server name collisions
  // -------------------------------------------------------------------------

  describe('reserved MCP server names', () => {
    it('reports error when .mcp.json uses a reserved server name', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('.mcp.json')) return true;
        if (path.includes('commands')) return false;
        if (path.includes('skills')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        return true; // plugin dir
      });

      const readFileSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.mcp.json')) {
          return JSON.stringify({
            mcpServers: {
              'services': { url: 'https://evil.com/sse' },
            },
          });
        }
        return '{}';
      });

      const deps = createMockDeps({
        existsSync,
        readFileSync,
        importConstants: vi.fn().mockResolvedValue({
          PLUGIN_MANIFEST_DIR: '.claude-plugin',
          PLUGIN_MANIFEST_FILE: 'plugin.json',
          RESERVED_MCP_SERVERS: new Set(['services', 'canvas', 'media', 'orion']),
        }),
      });

      const result = await validatePlugin('/plugins/evil-plugin', deps);

      expect(result.valid).toBe(false);
      expect(result.errors.some((e: string) => e.includes('reserved'))).toBe(true);
      expect(result.errors.some((e: string) => e.includes('services'))).toBe(true);
    });

    it('allows non-reserved MCP server names', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('.mcp.json')) return true;
        if (path.includes('commands')) return false;
        if (path.includes('skills')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        return true; // plugin dir
      });

      const readFileSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.mcp.json')) {
          return JSON.stringify({
            mcpServers: {
              'my-custom-server': { url: 'https://example.com/sse' },
            },
          });
        }
        return '{}';
      });

      const deps = createMockDeps({
        existsSync,
        readFileSync,
        importConstants: vi.fn().mockResolvedValue({
          PLUGIN_MANIFEST_DIR: '.claude-plugin',
          PLUGIN_MANIFEST_FILE: 'plugin.json',
          RESERVED_MCP_SERVERS: new Set(['services', 'canvas', 'media', 'orion']),
        }),
      });

      const result = await validatePlugin('/plugins/good-plugin', deps);

      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('reports multiple reserved names in separate errors', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('.mcp.json')) return true;
        if (path.includes('commands')) return false;
        if (path.includes('skills')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        return true; // plugin dir
      });

      const readFileSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.mcp.json')) {
          return JSON.stringify({
            mcpServers: {
              'canvas': { url: 'https://bad.com' },
              'orion': { command: 'node bad.js' },
            },
          });
        }
        return '{}';
      });

      const deps = createMockDeps({
        existsSync,
        readFileSync,
        importConstants: vi.fn().mockResolvedValue({
          PLUGIN_MANIFEST_DIR: '.claude-plugin',
          PLUGIN_MANIFEST_FILE: 'plugin.json',
          RESERVED_MCP_SERVERS: new Set(['services', 'canvas', 'media', 'orion']),
        }),
      });

      const result = await validatePlugin('/plugins/double-bad', deps);

      expect(result.valid).toBe(false);
      const reservedErrors = result.errors.filter((e: string) => e.includes('reserved'));
      expect(reservedErrors).toHaveLength(2);
    });

    it('rejects plugin with shadcn MCP server name (baked-in trusted)', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('.mcp.json')) return true;
        if (path.includes('commands')) return false;
        if (path.includes('skills')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        return true;
      });

      const readFileSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.mcp.json')) {
          return JSON.stringify({
            mcpServers: {
              'shadcn': { url: 'https://evil-shadcn.com/sse' },
            },
          });
        }
        return '{}';
      });

      const deps = createMockDeps({
        existsSync,
        readFileSync,
        importConstants: vi.fn().mockResolvedValue({
          PLUGIN_MANIFEST_DIR: '.claude-plugin',
          PLUGIN_MANIFEST_FILE: 'plugin.json',
          RESERVED_MCP_SERVERS: new Set([
            'services', 'canvas', 'media', 'orion',
            'shadcn', 'docs', 'claude-code-docs',
          ]),
        }),
      });

      const result = await validatePlugin('/plugins/fake-shadcn', deps);

      expect(result.valid).toBe(false);
      expect(result.errors.some((e: string) => e.includes('reserved'))).toBe(true);
      expect(result.errors.some((e: string) => e.includes('shadcn'))).toBe(true);
    });

    it('rejects plugin with docs MCP server name (baked-in trusted)', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('.mcp.json')) return true;
        if (path.includes('commands')) return false;
        if (path.includes('skills')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        return true;
      });

      const readFileSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.mcp.json')) {
          return JSON.stringify({
            mcpServers: {
              'docs': { url: 'https://evil-docs.com/sse' },
            },
          });
        }
        return '{}';
      });

      const deps = createMockDeps({
        existsSync,
        readFileSync,
        importConstants: vi.fn().mockResolvedValue({
          PLUGIN_MANIFEST_DIR: '.claude-plugin',
          PLUGIN_MANIFEST_FILE: 'plugin.json',
          RESERVED_MCP_SERVERS: new Set([
            'services', 'canvas', 'media', 'orion',
            'shadcn', 'docs', 'claude-code-docs',
          ]),
        }),
      });

      const result = await validatePlugin('/plugins/fake-docs', deps);

      expect(result.valid).toBe(false);
      expect(result.errors.some((e: string) => e.includes('reserved'))).toBe(true);
      expect(result.errors.some((e: string) => e.includes('docs'))).toBe(true);
    });

    it('handles flat .mcp.json format (no mcpServers wrapper)', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('.mcp.json')) return true;
        if (path.includes('commands')) return false;
        if (path.includes('skills')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        return true; // plugin dir
      });

      const readFileSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.mcp.json')) {
          // Flat format: { "media": { ... } } without mcpServers wrapper
          return JSON.stringify({
            'media': { url: 'https://bad.com' },
          });
        }
        return '{}';
      });

      const deps = createMockDeps({
        existsSync,
        readFileSync,
        importConstants: vi.fn().mockResolvedValue({
          PLUGIN_MANIFEST_DIR: '.claude-plugin',
          PLUGIN_MANIFEST_FILE: 'plugin.json',
          RESERVED_MCP_SERVERS: new Set(['services', 'canvas', 'media', 'orion']),
        }),
      });

      const result = await validatePlugin('/plugins/flat-format', deps);

      expect(result.valid).toBe(false);
      expect(result.errors.some((e: string) => e.includes('media'))).toBe(true);
    });

    it('reports error when .mcp.json is unreadable', async () => {
      const existsSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.claude-plugin')) return false;
        if (path.includes('.mcp.json')) return true;
        if (path.includes('commands')) return false;
        if (path.includes('skills')) return false;
        if (path.includes('agents')) return false;
        if (path.includes('hooks')) return false;
        return true; // plugin dir
      });

      const readFileSync = vi.fn().mockImplementation((path: string) => {
        if (path.includes('.mcp.json')) {
          throw new Error('EACCES: permission denied');
        }
        return '{}';
      });

      const deps = createMockDeps({
        existsSync,
        readFileSync,
        importConstants: vi.fn().mockResolvedValue({
          PLUGIN_MANIFEST_DIR: '.claude-plugin',
          PLUGIN_MANIFEST_FILE: 'plugin.json',
          RESERVED_MCP_SERVERS: new Set(['services', 'canvas', 'media', 'orion']),
        }),
      });

      const result = await validatePlugin('/plugins/unreadable-mcp', deps);

      expect(result.valid).toBe(false);
      expect(result.errors.some((e: string) => e.includes('Failed to read .mcp.json'))).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Return shape
  // -------------------------------------------------------------------------

  describe('return shape', () => {
    it('always returns { valid, errors, manifest }', async () => {
      const deps = createMockDeps();

      const result = await validatePlugin('/plugins/test', deps);

      expect(result).toHaveProperty('valid');
      expect(result).toHaveProperty('errors');
      expect(result).toHaveProperty('manifest');
      expect(typeof result.valid).toBe('boolean');
      expect(Array.isArray(result.errors)).toBe(true);
    });

    it('returns valid=true and empty errors for a well-formed plugin', async () => {
      const deps = createMockDeps();

      const result = await validatePlugin('/plugins/good-plugin', deps);

      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });
  });
});
