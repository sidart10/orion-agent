/**
 * Plugin Schemas Tests
 *
 * Tests for src-tauri/sidecar/plugins/schemas.mjs
 * Validates Zod v4 schemas for plugin manifests, connectors, and installed plugins.
 */

import { describe, it, expect } from 'vitest';

import {
  PluginManifestSchema,
  ConnectorEntrySchema,
  InstalledPluginSchema,
  InstalledPluginsRegistrySchema,
  CliDependencySchema,
} from '../../../../src-tauri/sidecar/plugins/schemas.mjs';

// =============================================================================
// Test Fixtures
// =============================================================================

/** Minimal valid plugin manifest */
const VALID_MANIFEST = {
  name: 'customer-support',
  version: '1.0.0',
  description: 'Customer support plugin for Orion',
};

/** Full plugin manifest with all optional fields */
const FULL_MANIFEST = {
  name: 'customer-support',
  version: '1.2.3',
  description: 'Customer support plugin for Orion',
  author: 'Orion Team',
  homepage: 'https://example.com/plugin',
  repository: 'https://github.com/orion/customer-support-plugin',
  license: 'MIT',
  keywords: ['support', 'crm', 'tickets'],
  commands: 'commands/',
  agents: 'agents/',
  skills: 'skills/',
  hooks: 'hooks/hooks.json',
  mcpServers: '.mcp.json',
  lspServers: '.lsp.json',
};

/** Valid connector entry */
const VALID_CONNECTOR = {
  category: 'Support',
  placeholder: '~~support platform',
  included: 'intercom',
  includedType: 'mcp-http',
  alternatives: [
    { name: 'zendesk', type: 'mcp-http' },
    { name: 'freshdesk', type: 'mcp-http', url: 'https://mcp.freshdesk.com' },
  ],
};

/** Valid installed plugin (local source) */
const VALID_INSTALLED_LOCAL = {
  name: 'customer-support',
  version: '1.0.0',
  installPath: '/Users/test/Orion/.orion/plugins/customer-support',
  source: { type: 'local', path: '/Users/test/plugins/customer-support' },
  scope: 'user',
  enabled: true,
  installedAt: '2026-02-19T10:00:00Z',
  updatedAt: '2026-02-19T10:00:00Z',
};

/** Valid installed plugin (github source) */
const VALID_INSTALLED_GITHUB = {
  name: 'research-analysis',
  version: '2.0.0',
  installPath: '/Users/test/Orion/.orion/plugins/research-analysis',
  source: { type: 'github', repo: 'anthropics/research-analysis-plugins', ref: 'main' },
  scope: 'user',
  enabled: true,
  installedAt: '2026-02-19T10:00:00Z',
  updatedAt: '2026-02-19T10:00:00Z',
  gitCommitSha: 'abc123def456',
};

/** Valid installed plugin (marketplace source) */
const VALID_INSTALLED_MARKETPLACE = {
  name: 'premium-analytics',
  version: '3.0.0',
  installPath: '/Users/test/Orion/.orion/plugins/premium-analytics',
  source: { type: 'marketplace', marketplace: 'sidart10/orion-marketplace', dirName: 'premium-analytics', licenseKey: 'key-123' },
  scope: 'user',
  enabled: false,
  installedAt: '2026-02-19T10:00:00Z',
  updatedAt: '2026-02-19T12:00:00Z',
  integrityHash: 'sha256:abc123',
};

// =============================================================================
// PluginManifestSchema
// =============================================================================

describe('PluginManifestSchema', () => {
  it('should accept a minimal valid manifest', () => {
    const result = PluginManifestSchema.safeParse(VALID_MANIFEST);
    expect(result.success).toBe(true);
  });

  it('should accept a full manifest with all optional fields', () => {
    const result = PluginManifestSchema.safeParse(FULL_MANIFEST);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.author).toBe('Orion Team');
      expect(result.data.keywords).toEqual(['support', 'crm', 'tickets']);
      expect(result.data.mcpServers).toBe('.mcp.json');
    }
  });

  it('should require name field', () => {
    const result = PluginManifestSchema.safeParse({
      version: '1.0.0',
      description: 'Missing name',
    });
    expect(result.success).toBe(false);
  });

  it('should require description field', () => {
    const result = PluginManifestSchema.safeParse({
      name: 'test-plugin',
      version: '1.0.0',
    });
    expect(result.success).toBe(false);
  });

  it('should enforce kebab-case names', () => {
    const result = PluginManifestSchema.safeParse({
      name: 'CustomerSupport',
      version: '1.0.0',
      description: 'Invalid name',
    });
    expect(result.success).toBe(false);
  });

  it('should accept names with numbers and hyphens', () => {
    const result = PluginManifestSchema.safeParse({
      name: 'my-plugin-v2',
      version: '1.0.0',
      description: 'Valid kebab name',
    });
    expect(result.success).toBe(true);
  });

  it('should reject names with underscores', () => {
    const result = PluginManifestSchema.safeParse({
      name: 'my_plugin',
      version: '1.0.0',
      description: 'Invalid name',
    });
    expect(result.success).toBe(false);
  });

  it('should reject empty name', () => {
    const result = PluginManifestSchema.safeParse({
      name: '',
      version: '1.0.0',
      description: 'Empty name',
    });
    expect(result.success).toBe(false);
  });

  it('should make version optional', () => {
    const result = PluginManifestSchema.safeParse({
      name: 'no-version',
      description: 'No version specified',
    });
    expect(result.success).toBe(true);
  });

  it('should make component paths optional', () => {
    const result = PluginManifestSchema.safeParse(VALID_MANIFEST);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.commands).toBeUndefined();
      expect(result.data.agents).toBeUndefined();
      expect(result.data.skills).toBeUndefined();
      expect(result.data.hooks).toBeUndefined();
      expect(result.data.mcpServers).toBeUndefined();
      expect(result.data.lspServers).toBeUndefined();
    }
  });
});

// =============================================================================
// ConnectorEntrySchema
// =============================================================================

describe('ConnectorEntrySchema', () => {
  it('should accept a valid connector entry', () => {
    const result = ConnectorEntrySchema.safeParse(VALID_CONNECTOR);
    expect(result.success).toBe(true);
  });

  it('should require category', () => {
    const { category, ...noCategory } = VALID_CONNECTOR;
    const result = ConnectorEntrySchema.safeParse(noCategory);
    expect(result.success).toBe(false);
  });

  it('should require placeholder with ~~ prefix', () => {
    const result = ConnectorEntrySchema.safeParse({
      ...VALID_CONNECTOR,
      placeholder: 'no-tilde-prefix',
    });
    expect(result.success).toBe(false);
  });

  it('should accept placeholder with ~~ prefix', () => {
    const result = ConnectorEntrySchema.safeParse({
      ...VALID_CONNECTOR,
      placeholder: '~~CRM',
    });
    expect(result.success).toBe(true);
  });

  it('should require includedType to be a valid connector type', () => {
    const result = ConnectorEntrySchema.safeParse({
      ...VALID_CONNECTOR,
      includedType: 'invalid-type',
    });
    expect(result.success).toBe(false);
  });

  it('should accept mcp-http type', () => {
    const result = ConnectorEntrySchema.safeParse({
      ...VALID_CONNECTOR,
      includedType: 'mcp-http',
    });
    expect(result.success).toBe(true);
  });

  it('should accept mcp-stdio type', () => {
    const result = ConnectorEntrySchema.safeParse({
      ...VALID_CONNECTOR,
      includedType: 'mcp-stdio',
    });
    expect(result.success).toBe(true);
  });

  it('should make alternatives optional', () => {
    const result = ConnectorEntrySchema.safeParse({
      category: 'Chat',
      placeholder: '~~chat',
      included: 'slack',
      includedType: 'mcp-http',
    });
    expect(result.success).toBe(true);
  });
});

// =============================================================================
// InstalledPluginSchema
// =============================================================================

describe('InstalledPluginSchema', () => {
  it('should accept a valid local-source installed plugin', () => {
    const result = InstalledPluginSchema.safeParse(VALID_INSTALLED_LOCAL);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.source.type).toBe('local');
    }
  });

  it('should accept a valid github-source installed plugin', () => {
    const result = InstalledPluginSchema.safeParse(VALID_INSTALLED_GITHUB);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.source.type).toBe('github');
      expect(result.data.gitCommitSha).toBe('abc123def456');
    }
  });

  it('should accept a valid marketplace-source installed plugin', () => {
    const result = InstalledPluginSchema.safeParse(VALID_INSTALLED_MARKETPLACE);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.source.type).toBe('marketplace');
      expect(result.data.integrityHash).toBe('sha256:abc123');
    }
  });

  it('should require name', () => {
    const { name, ...noName } = VALID_INSTALLED_LOCAL;
    const result = InstalledPluginSchema.safeParse(noName);
    expect(result.success).toBe(false);
  });

  it('should require installPath', () => {
    const { installPath, ...noPath } = VALID_INSTALLED_LOCAL;
    const result = InstalledPluginSchema.safeParse(noPath);
    expect(result.success).toBe(false);
  });

  it('should require source', () => {
    const { source, ...noSource } = VALID_INSTALLED_LOCAL;
    const result = InstalledPluginSchema.safeParse(noSource);
    expect(result.success).toBe(false);
  });

  it('should require scope to be user, project, or local', () => {
    const result = InstalledPluginSchema.safeParse({
      ...VALID_INSTALLED_LOCAL,
      scope: 'invalid',
    });
    expect(result.success).toBe(false);
  });

  it('should reject invalid source type', () => {
    const result = InstalledPluginSchema.safeParse({
      ...VALID_INSTALLED_LOCAL,
      source: { type: 'npm', package: 'foo' },
    });
    expect(result.success).toBe(false);
  });

  it('should require github source to have repo field', () => {
    const result = InstalledPluginSchema.safeParse({
      ...VALID_INSTALLED_LOCAL,
      source: { type: 'github' },
    });
    expect(result.success).toBe(false);
  });

  it('should require marketplace source to have pluginId', () => {
    const result = InstalledPluginSchema.safeParse({
      ...VALID_INSTALLED_LOCAL,
      source: { type: 'marketplace' },
    });
    expect(result.success).toBe(false);
  });

  it('should make gitCommitSha optional', () => {
    const result = InstalledPluginSchema.safeParse(VALID_INSTALLED_LOCAL);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.gitCommitSha).toBeUndefined();
    }
  });

  it('should make integrityHash optional', () => {
    const result = InstalledPluginSchema.safeParse(VALID_INSTALLED_LOCAL);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.integrityHash).toBeUndefined();
    }
  });
});

// =============================================================================
// InstalledPluginsRegistrySchema
// =============================================================================

describe('InstalledPluginsRegistrySchema', () => {
  it('should accept a valid registry with multiple plugins', () => {
    const registry = {
      version: 1,
      plugins: [VALID_INSTALLED_LOCAL, VALID_INSTALLED_GITHUB],
    };
    const result = InstalledPluginsRegistrySchema.safeParse(registry);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.plugins).toHaveLength(2);
    }
  });

  it('should accept an empty plugin list', () => {
    const registry = {
      version: 1,
      plugins: [],
    };
    const result = InstalledPluginsRegistrySchema.safeParse(registry);
    expect(result.success).toBe(true);
  });

  it('should require version field', () => {
    const result = InstalledPluginsRegistrySchema.safeParse({
      plugins: [],
    });
    expect(result.success).toBe(false);
  });

  it('should require plugins array', () => {
    const result = InstalledPluginsRegistrySchema.safeParse({
      version: 1,
    });
    expect(result.success).toBe(false);
  });
});

// =============================================================================
// CliDependencySchema (P2)
// =============================================================================

describe('CliDependencySchema (P2)', () => {
  it('accepts a catalog dependency', () => {
    const result = CliDependencySchema.safeParse({ source: 'catalog', ref: 'notion-cli' });
    expect(result.success).toBe(true);
  });

  it('accepts an optional versionPolicy', () => {
    const result = CliDependencySchema.safeParse({
      source: 'catalog',
      ref: 'notion-cli',
      versionPolicy: 'majorFloat',
    });
    expect(result.success).toBe(true);
  });

  it.each(['catalog', 'npm', 'github', 'pip'])('accepts source %s (forward-compat)', (source) => {
    const result = CliDependencySchema.safeParse({ source, ref: 'x' });
    expect(result.success).toBe(true);
  });

  it('rejects an unknown source', () => {
    const result = CliDependencySchema.safeParse({ source: 'brew', ref: 'x' });
    expect(result.success).toBe(false);
  });

  it('rejects an empty ref', () => {
    const result = CliDependencySchema.safeParse({ source: 'catalog', ref: '' });
    expect(result.success).toBe(false);
  });

  it('rejects an invalid versionPolicy', () => {
    const result = CliDependencySchema.safeParse({
      source: 'catalog',
      ref: 'x',
      versionPolicy: 'pinned',
    });
    expect(result.success).toBe(false);
  });

  it('PluginManifestSchema accepts a cliDependencies array', () => {
    const result = PluginManifestSchema.safeParse({
      name: 'notion-pack',
      description: 'Notion tools',
      cliDependencies: [
        { source: 'catalog', ref: 'notion-cli' },
        { source: 'npm', ref: '@scope/tool', versionPolicy: 'exact' },
      ],
    });
    expect(result.success).toBe(true);
    expect(result.data?.cliDependencies).toHaveLength(2);
  });

  it('PluginManifestSchema rejects a malformed cliDependencies entry', () => {
    const result = PluginManifestSchema.safeParse({
      name: 'notion-pack',
      description: 'Notion tools',
      cliDependencies: [{ source: 'catalog' }], // missing ref
    });
    expect(result.success).toBe(false);
  });

  it('InstalledPluginSchema accepts persisted cliDependencies', () => {
    const result = InstalledPluginSchema.safeParse({
      name: 'notion-pack',
      installPath: '/p/notion-pack',
      source: { type: 'local', path: '/src/notion-pack' },
      scope: 'user',
      enabled: true,
      installedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      cliDependencies: [{ source: 'catalog', ref: 'notion-cli' }],
    });
    expect(result.success).toBe(true);
  });
});
