/**
 * Plugin Manager Enrichment Tests (Agent Marketplace - Phase 1)
 *
 * Tests for the enriched listPlugins() and new getPluginDetail()
 * in src/lib/plugins/plugin-manager.ts.
 *
 * Covers:
 * - readManifest() reading plugin.json
 * - readConnectors() parsing CONNECTORS.md
 * - parseConnectorsMd() markdown table parser
 * - listDirEntries() discovering .md files in subdirectories
 * - listSkillEntries() discovering skill directories
 * - Enriched listPlugins() returning capability counts
 * - getPluginDetail() returning full AgentPackDetail
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock Tauri APIs before importing the module under test
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  exists: vi.fn(),
  mkdir: vi.fn(),
  readDir: vi.fn(),
}));

vi.mock('@tauri-apps/api/path', () => ({
  homeDir: vi.fn().mockResolvedValue('/home/user'),
  join: vi.fn((...parts: string[]) => Promise.resolve(parts.join('/'))),
}));

import { readTextFile, exists, readDir } from '@tauri-apps/plugin-fs';
import { listPlugins, getPluginDetail } from '@/lib/plugins/plugin-manager';
import type { PluginInfo, AgentPackDetail, ConnectorEntry } from '@/lib/plugins/types';

// =============================================================================
// Test Fixtures
// =============================================================================

const samplePlugin = {
  name: 'productivity-pack',
  version: '1.0.0',
  installPath: '/home/user/Orion/.orion/plugins/productivity-pack',
  source: { type: 'local' as const, path: '/source/productivity-pack' },
  scope: 'user' as const,
  enabled: true,
  installedAt: '2026-02-19T00:00:00.000Z',
  updatedAt: '2026-02-19T00:00:00.000Z',
};

const sampleManifest = {
  name: 'productivity-pack',
  version: '1.0.0',
  description: 'Boost your productivity with email, calendar, and task integrations',
  author: 'Orion Team',
  keywords: ['productivity', 'email', 'calendar'],
  homepage: 'https://orion.dev/plugins/productivity-pack',
};

const sampleConnectorsMd = `# Connectors

| Category | Placeholder | Included | Type |
|----------|-------------|----------|------|
| Email | ~~email | GMAIL | mcp-http |
| Calendar | ~~calendar | GOOGLECALENDAR | mcp-http |
| Tasks | ~~tasks | TODOIST | mcp-http |
`;

const sampleRegistry = {
  version: 1,
  plugins: [samplePlugin],
};

// =============================================================================
// Test Setup
// =============================================================================

beforeEach(() => {
  vi.clearAllMocks();

  // Default: registry file exists with sample data
  vi.mocked(exists).mockResolvedValue(true);
  vi.mocked(readTextFile).mockResolvedValue(JSON.stringify(sampleRegistry));
  vi.mocked(readDir).mockResolvedValue([]);
});

// =============================================================================
// Enriched listPlugins()
// =============================================================================

describe('listPlugins (enriched)', () => {
  it('returns PluginInfo with capability counts from manifest', async () => {
    // Mock manifest read
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      if (typeof path === 'string' && path.includes('CONNECTORS.md')) {
        return sampleConnectorsMd;
      }
      return '';
    });

    // Mock exists for manifest and connectors
    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      if (typeof path === 'string' && path.includes('CONNECTORS.md')) return true;
      return false;
    });

    const result = await listPlugins();

    expect(result).toHaveLength(1);
    const info: PluginInfo = result[0];
    expect(info.name).toBe('productivity-pack');
    expect(info.description).toBe('Boost your productivity with email, calendar, and task integrations');
    expect(info.author).toBe('Orion Team');
    expect(info.keywords).toEqual(['productivity', 'email', 'calendar']);
    expect(info.connectorCount).toBe(3);
  });

  it('returns zero counts when plugin has no content directories', async () => {
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      return '';
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      return false;
    });

    const result = await listPlugins();

    expect(result[0].connectorCount).toBe(0);
    expect(result[0].skillCount).toBe(0);
    expect(result[0].agentCount).toBe(0);
  });

  it('includes skillCount from skills/ directory', async () => {
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      return '';
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      if (typeof path === 'string' && path.includes('skills')) return true;
      return false;
    });

    vi.mocked(readDir).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('skills')) {
        return [
          { name: 'email-triage', isDirectory: true, isFile: false, isSymlink: false },
          { name: 'calendar-sync', isDirectory: true, isFile: false, isSymlink: false },
        ];
      }
      return [];
    });

    const result = await listPlugins();
    expect(result[0].skillCount).toBe(2);
  });

  it('includes agentCount from agents/ directory', async () => {
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      return '';
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      if (typeof path === 'string' && path.includes('agents')) return true;
      return false;
    });

    vi.mocked(readDir).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('agents')) {
        return [
          { name: 'reviewer.md', isDirectory: false, isFile: true, isSymlink: false },
        ];
      }
      return [];
    });

    const result = await listPlugins();
    expect(result[0].agentCount).toBe(1);
  });

  it('falls back gracefully when manifest is missing', async () => {
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      throw new Error('File not found');
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      return false;
    });

    const result = await listPlugins();

    expect(result).toHaveLength(1);
    expect(result[0].description).toBe('');
    expect(result[0].connectorCount).toBe(0);
  });
});

// =============================================================================
// parseConnectorsMd (via readConnectors)
// =============================================================================

describe('CONNECTORS.md parsing (via listPlugins enrichment)', () => {
  it('parses valid markdown table rows into ConnectorEntry[]', async () => {
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      if (typeof path === 'string' && path.includes('CONNECTORS.md')) {
        return sampleConnectorsMd;
      }
      return '';
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      if (typeof path === 'string' && path.includes('CONNECTORS.md')) return true;
      return false;
    });

    const result = await listPlugins();
    expect(result[0].connectorCount).toBe(3);
  });

  it('ignores header/separator rows in CONNECTORS.md', async () => {
    const connectorsMdWithHeaders = `# Connectors

| Category | Placeholder | Included | Type |
|----------|-------------|----------|------|
| Email | ~~email | GMAIL | mcp-http |
`;

    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      if (typeof path === 'string' && path.includes('CONNECTORS.md')) {
        return connectorsMdWithHeaders;
      }
      return '';
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      if (typeof path === 'string' && path.includes('CONNECTORS.md')) return true;
      return false;
    });

    const result = await listPlugins();
    expect(result[0].connectorCount).toBe(1);
  });

  it('skips rows with invalid ConnectorType', async () => {
    const badTypeMd = `# Connectors

| Category | Placeholder | Included | Type |
|----------|-------------|----------|------|
| Email | ~~email | GMAIL | mcp-http |
| Bad | ~~bad | TOOL | invalid-type |
`;

    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      if (typeof path === 'string' && path.includes('CONNECTORS.md')) {
        return badTypeMd;
      }
      return '';
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      if (typeof path === 'string' && path.includes('CONNECTORS.md')) return true;
      return false;
    });

    const result = await listPlugins();
    // Only the valid "mcp-http" row should count
    expect(result[0].connectorCount).toBe(1);
  });

  it('returns empty array when CONNECTORS.md is missing', async () => {
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      throw new Error('File not found');
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      return false;
    });

    const result = await listPlugins();
    expect(result[0].connectorCount).toBe(0);
  });
});

// =============================================================================
// getPluginDetail()
// =============================================================================

describe('getPluginDetail', () => {
  it('returns null when plugin does not exist', async () => {
    const result = await getPluginDetail('nonexistent');
    expect(result).toBeNull();
  });

  it('returns full AgentPackDetail with all discovered content', async () => {
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      if (typeof path === 'string' && path.includes('CONNECTORS.md')) {
        return sampleConnectorsMd;
      }
      return '';
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      if (typeof path === 'string' && path.includes('CONNECTORS.md')) return true;
      if (typeof path === 'string' && path.includes('skills')) return true;
      if (typeof path === 'string' && path.includes('agents')) return true;
      return false;
    });

    vi.mocked(readDir).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('skills')) {
        return [
          { name: 'email-triage', isDirectory: true, isFile: false, isSymlink: false },
        ];
      }
      if (typeof path === 'string' && path.includes('agents')) {
        return [
          { name: 'reviewer.md', isDirectory: false, isFile: true, isSymlink: false },
        ];
      }
      return [];
    });

    const detail: AgentPackDetail | null = await getPluginDetail('productivity-pack');

    expect(detail).not.toBeNull();
    expect(detail!.name).toBe('productivity-pack');
    expect(detail!.description).toBe('Boost your productivity with email, calendar, and task integrations');
    expect(detail!.author).toBe('Orion Team');
    expect(detail!.keywords).toEqual(['productivity', 'email', 'calendar']);
    expect(detail!.homepage).toBe('https://orion.dev/plugins/productivity-pack');

    // Connectors
    expect(detail!.connectors).toHaveLength(3);
    expect(detail!.connectors[0].category).toBe('Email');
    expect(detail!.connectors[0].placeholder).toBe('~~email');
    expect(detail!.connectors[0].included).toBe('GMAIL');
    expect(detail!.connectors[0].includedType).toBe('mcp-http');

    // Skills
    expect(detail!.skills).toHaveLength(1);
    expect(detail!.skills[0].name).toBe('email-triage');
    expect(detail!.skills[0]).toHaveProperty('hasSkillMd');

    // Agents
    expect(detail!.agents).toHaveLength(1);
    expect(detail!.agents[0].name).toBe('reviewer');
  });

  it('extends InstalledPlugin fields (installPath, source, scope)', async () => {
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      return '';
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      return false;
    });

    const detail = await getPluginDetail('productivity-pack');

    expect(detail).not.toBeNull();
    // InstalledPlugin fields preserved
    expect(detail!.installPath).toBe('/home/user/Orion/.orion/plugins/productivity-pack');
    expect(detail!.source).toEqual({ type: 'local', path: '/source/productivity-pack' });
    expect(detail!.scope).toBe('user');
    expect(detail!.enabled).toBe(true);
    expect(detail!.installedAt).toBe('2026-02-19T00:00:00.000Z');
  });

  it('strips .md extension from agent names', async () => {
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      return '';
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      if (typeof path === 'string' && path.includes('agents')) return true;
      return false;
    });

    vi.mocked(readDir).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('agents')) {
        return [
          { name: 'reviewer.md', isDirectory: false, isFile: true, isSymlink: false },
        ];
      }
      return [];
    });

    const detail = await getPluginDetail('productivity-pack');

    expect(detail!.agents[0].name).toBe('reviewer');
  });

  it('handles missing manifest gracefully', async () => {
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      throw new Error('File not found');
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      return false;
    });

    const detail = await getPluginDetail('productivity-pack');

    expect(detail).not.toBeNull();
    expect(detail!.description).toBe('');
    expect(detail!.connectors).toEqual([]);
    expect(detail!.skills).toEqual([]);
    expect(detail!.agents).toEqual([]);
  });

  it('discovers skill directories and checks for SKILL.md', async () => {
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      return '';
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      if (typeof path === 'string' && path.includes('skills') && !path.toString().includes('SKILL.md')) return true;
      // email-triage has SKILL.md, calendar-sync does not
      if (typeof path === 'string' && path.includes('email-triage/SKILL.md')) return true;
      return false;
    });

    vi.mocked(readDir).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('skills')) {
        return [
          { name: 'email-triage', isDirectory: true, isFile: false, isSymlink: false },
          { name: 'calendar-sync', isDirectory: true, isFile: false, isSymlink: false },
        ];
      }
      return [];
    });

    const detail = await getPluginDetail('productivity-pack');

    expect(detail!.skills).toHaveLength(2);
    expect(detail!.skills[0]).toEqual({ name: 'email-triage', hasSkillMd: true });
    expect(detail!.skills[1]).toEqual({ name: 'calendar-sync', hasSkillMd: false });
  });

  it('filters non-.md files from agents directory', async () => {
    vi.mocked(readTextFile).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) {
        return JSON.stringify(sampleRegistry);
      }
      if (typeof path === 'string' && path.includes('plugin.json')) {
        return JSON.stringify(sampleManifest);
      }
      return '';
    });

    vi.mocked(exists).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('installed_plugins.json')) return true;
      if (typeof path === 'string' && path.includes('plugin.json')) return true;
      if (typeof path === 'string' && path.includes('agents')) return true;
      return false;
    });

    vi.mocked(readDir).mockImplementation(async (path: unknown) => {
      if (typeof path === 'string' && path.includes('agents')) {
        return [
          { name: 'reviewer.md', isDirectory: false, isFile: true, isSymlink: false },
          { name: '.DS_Store', isDirectory: false, isFile: true, isSymlink: false },
          { name: 'notes.txt', isDirectory: false, isFile: true, isSymlink: false },
          { name: 'subdir', isDirectory: true, isFile: false, isSymlink: false },
        ];
      }
      return [];
    });

    const detail = await getPluginDetail('productivity-pack');

    // Only .md files counted
    expect(detail!.agents).toHaveLength(1);
    expect(detail!.agents[0].name).toBe('reviewer');
  });
});

// =============================================================================
// Type-level tests
// =============================================================================

describe('types', () => {
  it('AgentPackDetail extends InstalledPlugin', () => {
    // Type-level assertion: AgentPackDetail should be assignable to InstalledPlugin
    const detail: AgentPackDetail = {
      name: 'test',
      version: '1.0.0',
      installPath: '/path',
      source: { type: 'local', path: '/src' },
      scope: 'user',
      enabled: true,
      installedAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      description: 'Test plugin',
      connectors: [],
      skills: [],
      agents: [],
    };

    // These fields should exist on AgentPackDetail
    expect(detail.description).toBe('Test plugin');
    expect(detail.connectors).toEqual([]);
    expect(detail.skills).toEqual([]);
    expect(detail.agents).toEqual([]);
  });

  it('PluginInfo has all capability count fields', () => {
    const info: PluginInfo = {
      name: 'test',
      description: 'Test',
      enabled: true,
      connectorCount: 5,
      skillCount: 2,
      agentCount: 1,
    };

    expect(info.connectorCount).toBe(5);
    expect(info.skillCount).toBe(2);
    expect(info.agentCount).toBe(1);
  });

  it('ConnectorEntry has correct shape', () => {
    const entry: ConnectorEntry = {
      category: 'Email',
      placeholder: '~~email',
      included: 'GMAIL',
      includedType: 'mcp-http',
    };

    expect(entry.category).toBe('Email');
    expect(entry.includedType).toBe('mcp-http');
  });
});
