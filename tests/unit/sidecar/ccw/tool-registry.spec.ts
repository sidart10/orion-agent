/**
 * CCW CLI Tool Registry Tests
 *
 * Tests for cli-tools.json configuration management:
 * load, save, ensure, enable/disable, model getters, and listing.
 * Follows vault-aware pattern: null-safe when no vault is active.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

// ── Test helpers ─────────────────────────────────────────────────────────

function makeTmpDir(): string {
  const dir = join(tmpdir(), `ccw-tool-registry-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

let mod: any;
let tmpVault: string;

beforeEach(async () => {
  vi.resetModules();
  tmpVault = makeTmpDir();
  process.env.ORION_VAULT_ROOT = tmpVault;
  mod = await import('../../../../src-tauri/sidecar/ccw/cli/tool-registry.mjs');
});

afterEach(() => {
  delete process.env.ORION_VAULT_ROOT;
});

// ── getConfigPath ───────────────────────────────────────────────────────

describe('getConfigPath', () => {
  it('returns a path under .orion/ccw/ in the vault root', () => {
    const configPath = mod.getConfigPath();
    expect(configPath).toBe(join(tmpVault, '.orion', 'ccw', 'cli-tools.json'));
  });

  it('returns a path even when no vault is active (for reads)', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    mod = await import('../../../../src-tauri/sidecar/ccw/cli/tool-registry.mjs');
    const configPath = mod.getConfigPath();
    // Should still return a path (fallback to ~/Orion/)
    expect(configPath).toBeTruthy();
    expect(configPath).toContain('.orion/ccw/cli-tools.json');
  });
});

// ── DEFAULT_TOOLS_CONFIG ────────────────────────────────────────────────

describe('DEFAULT_TOOLS_CONFIG', () => {
  it('is exported and has the expected shape', () => {
    const config = mod.DEFAULT_TOOLS_CONFIG;
    expect(config).toBeDefined();
    expect(config.version).toBe('1.0.0');
    expect(config.tools).toBeDefined();
    expect(config.tools.gemini).toEqual({ enabled: true, tags: [], type: 'builtin' });
    expect(config.tools.qwen).toEqual({ enabled: true, tags: [], type: 'builtin' });
    expect(config.tools.codex).toEqual({ enabled: true, tags: [], type: 'builtin' });
    expect(config.tools.claude).toEqual({ enabled: true, tags: [], type: 'builtin' });
    expect(config.tools.opencode).toEqual({ enabled: true, tags: [], type: 'builtin' });
  });

  it('contains exactly 5 builtin tools', () => {
    const tools = Object.keys(mod.DEFAULT_TOOLS_CONFIG.tools);
    expect(tools).toHaveLength(5);
    expect(tools).toEqual(['gemini', 'qwen', 'codex', 'claude', 'opencode']);
  });
});

// ── loadCliToolsConfig ──────────────────────────────────────────────────

describe('loadCliToolsConfig', () => {
  it('returns default config when file does not exist', () => {
    const config = mod.loadCliToolsConfig();
    expect(config.version).toBe('1.0.0');
    expect(config.tools.gemini.enabled).toBe(true);
  });

  it('loads config from file when it exists', () => {
    const configPath = mod.getConfigPath();
    mkdirSync(join(tmpVault, '.orion', 'ccw'), { recursive: true });

    const customConfig = {
      version: '1.0.0',
      tools: {
        gemini: { enabled: false, tags: ['fast'], type: 'builtin' },
        qwen: { enabled: true, tags: [], type: 'builtin' },
      },
    };
    writeFileSync(configPath, JSON.stringify(customConfig));

    const loaded = mod.loadCliToolsConfig();
    expect(loaded.tools.gemini.enabled).toBe(false);
    expect(loaded.tools.gemini.tags).toEqual(['fast']);
  });

  it('returns default config when file contains invalid JSON', () => {
    const configPath = mod.getConfigPath();
    mkdirSync(join(tmpVault, '.orion', 'ccw'), { recursive: true });
    writeFileSync(configPath, '{ not valid json !!!');

    const config = mod.loadCliToolsConfig();
    expect(config.version).toBe('1.0.0');
    expect(config.tools.gemini.enabled).toBe(true);
  });
});

// ── saveCliToolsConfig ──────────────────────────────────────────────────

describe('saveCliToolsConfig', () => {
  it('saves config to disk and returns true', () => {
    const config = {
      version: '1.0.0',
      tools: {
        gemini: { enabled: false, tags: [], type: 'builtin' as const },
      },
    };
    const result = mod.saveCliToolsConfig(config);
    expect(result).toBe(true);

    const configPath = mod.getConfigPath();
    expect(existsSync(configPath)).toBe(true);

    const raw = readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw);
    expect(parsed.tools.gemini.enabled).toBe(false);
  });

  it('creates parent directories if they do not exist', () => {
    const config = { version: '1.0.0', tools: {} };
    const result = mod.saveCliToolsConfig(config);
    expect(result).toBe(true);

    const dirPath = join(tmpVault, '.orion', 'ccw');
    expect(existsSync(dirPath)).toBe(true);
  });

  it('returns false when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    mod = await import('../../../../src-tauri/sidecar/ccw/cli/tool-registry.mjs');

    const config = { version: '1.0.0', tools: {} };
    const result = mod.saveCliToolsConfig(config);
    expect(result).toBe(false);
  });
});

// ── ensureCliToolsConfig ────────────────────────────────────────────────

describe('ensureCliToolsConfig', () => {
  it('creates default config file when none exists', () => {
    const config = mod.ensureCliToolsConfig();
    expect(config.version).toBe('1.0.0');
    expect(Object.keys(config.tools)).toHaveLength(5);

    const configPath = mod.getConfigPath();
    expect(existsSync(configPath)).toBe(true);
  });

  it('returns existing config if file already exists', () => {
    const configPath = mod.getConfigPath();
    mkdirSync(join(tmpVault, '.orion', 'ccw'), { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        version: '1.0.0',
        tools: { gemini: { enabled: false, tags: ['custom'], type: 'builtin' } },
      }),
    );

    const config = mod.ensureCliToolsConfig();
    expect(config.tools.gemini.enabled).toBe(false);
    expect(config.tools.gemini.tags).toEqual(['custom']);
  });

  it('returns default config (without writing) when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    mod = await import('../../../../src-tauri/sidecar/ccw/cli/tool-registry.mjs');

    const config = mod.ensureCliToolsConfig();
    expect(config.version).toBe('1.0.0');
    // Cannot verify file was written because no vault
  });
});

// ── getToolConfig ───────────────────────────────────────────────────────

describe('getToolConfig', () => {
  it('returns the tool entry for a known tool', () => {
    const entry = mod.getToolConfig('gemini');
    expect(entry).toEqual({ enabled: true, tags: [], type: 'builtin' });
  });

  it('returns null for an unknown tool', () => {
    const entry = mod.getToolConfig('nonexistent_tool');
    expect(entry).toBeNull();
  });

  it('returns null for empty or falsy input', () => {
    expect(mod.getToolConfig('')).toBeNull();
    expect(mod.getToolConfig(null)).toBeNull();
    expect(mod.getToolConfig(undefined)).toBeNull();
  });
});

// ── isToolEnabled ───────────────────────────────────────────────────────

describe('isToolEnabled', () => {
  it('returns true for a default-enabled tool', () => {
    expect(mod.isToolEnabled('gemini')).toBe(true);
  });

  it('returns false for an unknown tool', () => {
    expect(mod.isToolEnabled('nonexistent_tool')).toBe(false);
  });

  it('returns false for a disabled tool', () => {
    const configPath = mod.getConfigPath();
    mkdirSync(join(tmpVault, '.orion', 'ccw'), { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        version: '1.0.0',
        tools: {
          gemini: { enabled: false, tags: [], type: 'builtin' },
          qwen: { enabled: true, tags: [], type: 'builtin' },
        },
      }),
    );

    expect(mod.isToolEnabled('gemini')).toBe(false);
    expect(mod.isToolEnabled('qwen')).toBe(true);
  });
});

// ── enableTool / disableTool ────────────────────────────────────────────

describe('enableTool', () => {
  it('enables a previously disabled tool and persists', () => {
    // First disable it
    mod.disableTool('gemini');
    expect(mod.isToolEnabled('gemini')).toBe(false);

    // Then re-enable
    const result = mod.enableTool('gemini');
    expect(result).toBe(true);
    expect(mod.isToolEnabled('gemini')).toBe(true);

    // Verify persistence by re-reading
    const raw = readFileSync(mod.getConfigPath(), 'utf-8');
    const parsed = JSON.parse(raw);
    expect(parsed.tools.gemini.enabled).toBe(true);
  });

  it('returns false for unknown tool', () => {
    const result = mod.enableTool('nonexistent');
    expect(result).toBe(false);
  });

  it('returns false when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    mod = await import('../../../../src-tauri/sidecar/ccw/cli/tool-registry.mjs');
    expect(mod.enableTool('gemini')).toBe(false);
  });
});

describe('disableTool', () => {
  it('disables a tool and persists', () => {
    const result = mod.disableTool('gemini');
    expect(result).toBe(true);
    expect(mod.isToolEnabled('gemini')).toBe(false);

    // Verify persistence
    const raw = readFileSync(mod.getConfigPath(), 'utf-8');
    const parsed = JSON.parse(raw);
    expect(parsed.tools.gemini.enabled).toBe(false);
  });

  it('returns false for unknown tool', () => {
    expect(mod.disableTool('nonexistent')).toBe(false);
  });
});

// ── getPrimaryModel / getSecondaryModel ─────────────────────────────────

describe('getPrimaryModel', () => {
  it('returns undefined when no model is configured', () => {
    expect(mod.getPrimaryModel('gemini')).toBeUndefined();
  });

  it('returns the configured primary model', () => {
    const configPath = mod.getConfigPath();
    mkdirSync(join(tmpVault, '.orion', 'ccw'), { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        version: '1.0.0',
        tools: {
          gemini: { enabled: true, tags: [], type: 'builtin', primaryModel: 'gemini-2.5-pro' },
        },
      }),
    );

    expect(mod.getPrimaryModel('gemini')).toBe('gemini-2.5-pro');
  });

  it('returns undefined for unknown tool', () => {
    expect(mod.getPrimaryModel('nonexistent')).toBeUndefined();
  });
});

describe('getSecondaryModel', () => {
  it('returns undefined when no model is configured', () => {
    expect(mod.getSecondaryModel('gemini')).toBeUndefined();
  });

  it('returns the configured secondary model', () => {
    const configPath = mod.getConfigPath();
    mkdirSync(join(tmpVault, '.orion', 'ccw'), { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        version: '1.0.0',
        tools: {
          qwen: {
            enabled: true, tags: [], type: 'builtin',
            primaryModel: 'qwen-large', secondaryModel: 'qwen-small',
          },
        },
      }),
    );

    expect(mod.getSecondaryModel('qwen')).toBe('qwen-small');
  });
});

// ── getAllTools ──────────────────────────────────────────────────────────

describe('getAllTools', () => {
  it('returns a Map of all tools from default config', () => {
    const tools = mod.getAllTools();
    expect(tools).toBeInstanceOf(Map);
    expect(tools.size).toBe(5);
    expect(tools.has('gemini')).toBe(true);
    expect(tools.has('qwen')).toBe(true);
    expect(tools.has('codex')).toBe(true);
    expect(tools.has('claude')).toBe(true);
    expect(tools.has('opencode')).toBe(true);
  });

  it('reflects config from disk', () => {
    const configPath = mod.getConfigPath();
    mkdirSync(join(tmpVault, '.orion', 'ccw'), { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        version: '1.0.0',
        tools: {
          gemini: { enabled: false, tags: ['gpu'], type: 'builtin' },
          custom: { enabled: true, tags: [], type: 'custom' },
        },
      }),
    );

    const tools = mod.getAllTools();
    expect(tools.size).toBe(2);
    expect(tools.get('gemini').enabled).toBe(false);
    expect(tools.get('custom').type).toBe('custom');
  });
});

// ── getEnabledBuiltinTools ──────────────────────────────────────────────

describe('getEnabledBuiltinTools', () => {
  it('returns all 5 builtin tool names by default', () => {
    const names = mod.getEnabledBuiltinTools();
    expect(names).toEqual(['gemini', 'qwen', 'codex', 'claude', 'opencode']);
  });

  it('excludes disabled builtins', () => {
    mod.disableTool('codex');
    mod.disableTool('opencode');

    const names = mod.getEnabledBuiltinTools();
    expect(names).toEqual(['gemini', 'qwen', 'claude']);
    expect(names).not.toContain('codex');
    expect(names).not.toContain('opencode');
  });

  it('excludes non-builtin tools', () => {
    const configPath = mod.getConfigPath();
    mkdirSync(join(tmpVault, '.orion', 'ccw'), { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        version: '1.0.0',
        tools: {
          gemini: { enabled: true, tags: [], type: 'builtin' },
          custom_tool: { enabled: true, tags: [], type: 'custom' },
        },
      }),
    );

    const names = mod.getEnabledBuiltinTools();
    expect(names).toEqual(['gemini']);
    expect(names).not.toContain('custom_tool');
  });

  it('returns empty array when all builtins are disabled', () => {
    mod.disableTool('gemini');
    mod.disableTool('qwen');
    mod.disableTool('codex');
    mod.disableTool('claude');
    mod.disableTool('opencode');

    const names = mod.getEnabledBuiltinTools();
    expect(names).toEqual([]);
  });
});

// ── Edge cases ──────────────────────────────────────────────────────────

describe('edge cases', () => {
  it('handles config with missing tools object', () => {
    const configPath = mod.getConfigPath();
    mkdirSync(join(tmpVault, '.orion', 'ccw'), { recursive: true });
    writeFileSync(configPath, JSON.stringify({ version: '1.0.0' }));

    // Should fall back to default rather than crash
    const config = mod.loadCliToolsConfig();
    expect(config.version).toBe('1.0.0');
    expect(config.tools).toBeDefined();
  });

  it('handles config with missing version', () => {
    const configPath = mod.getConfigPath();
    mkdirSync(join(tmpVault, '.orion', 'ccw'), { recursive: true });
    writeFileSync(configPath, JSON.stringify({ tools: { gemini: { enabled: true, tags: [], type: 'builtin' } } }));

    const config = mod.loadCliToolsConfig();
    expect(config.tools.gemini.enabled).toBe(true);
  });

  it('saveCliToolsConfig writes formatted JSON (2-space indent)', () => {
    const config = { version: '1.0.0', tools: { gemini: { enabled: true, tags: [], type: 'builtin' } } };
    mod.saveCliToolsConfig(config);

    const raw = readFileSync(mod.getConfigPath(), 'utf-8');
    // Should be multi-line, not minified
    expect(raw).toContain('\n');
    // 2-space indent
    expect(raw).toMatch(/^ {2}"version"/m);
  });
});
