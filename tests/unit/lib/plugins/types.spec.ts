/**
 * Plugin Types Tests (TypeScript Compilation)
 *
 * Tests for src/lib/plugins/types.ts
 * Verifies type definitions compile and work correctly at the type level.
 * Since these are pure types (no Zod), tests focus on structural correctness.
 */

import { describe, it, expect } from 'vitest';
import type {
  PluginManifest,
  ConnectorEntry,
  ConnectorType,
  InstalledPlugin,
  PluginSource,
  PluginInfo,
} from '../../../../src/lib/plugins/types';

describe('Plugin Types (compilation and structural)', () => {
  // =========================================================================
  // PluginManifest
  // =========================================================================

  describe('PluginManifest', () => {
    it('should allow minimal manifest shape', () => {
      const manifest: PluginManifest = {
        name: 'test-plugin',
        description: 'A test plugin',
      };
      expect(manifest.name).toBe('test-plugin');
      expect(manifest.version).toBeUndefined();
    });

    it('should allow full manifest with all optional fields', () => {
      const manifest: PluginManifest = {
        name: 'test-plugin',
        version: '1.0.0',
        description: 'A test plugin',
        author: 'Test Author',
        homepage: 'https://example.com',
        repository: 'https://github.com/test/plugin',
        license: 'MIT',
        keywords: ['test'],
        commands: 'commands/',
        agents: 'agents/',
        skills: 'skills/',
        hooks: 'hooks/hooks.json',
        mcpServers: '.mcp.json',
        lspServers: '.lsp.json',
      };
      expect(manifest.author).toBe('Test Author');
      expect(manifest.keywords).toEqual(['test']);
    });
  });

  // =========================================================================
  // ConnectorEntry
  // =========================================================================

  describe('ConnectorEntry', () => {
    it('should represent a connector with all fields', () => {
      const connector: ConnectorEntry = {
        category: 'Support',
        placeholder: '~~support platform',
        included: 'intercom',
        includedType: 'mcp-http',
        alternatives: [
          { name: 'zendesk', type: 'mcp-http' },
          { name: 'freshdesk', type: 'mcp-http', url: 'https://mcp.freshdesk.com' },
        ],
      };
      expect(connector.category).toBe('Support');
      expect(connector.alternatives).toHaveLength(2);
    });

    it('should allow connector without alternatives', () => {
      const connector: ConnectorEntry = {
        category: 'Chat',
        placeholder: '~~chat',
        included: 'slack',
        includedType: 'mcp-http',
      };
      expect(connector.alternatives).toBeUndefined();
    });
  });

  // =========================================================================
  // ConnectorType
  // =========================================================================

  describe('ConnectorType', () => {
    it('should accept valid connector types', () => {
      const types: ConnectorType[] = ['mcp-http', 'mcp-stdio'];
      expect(types).toHaveLength(2);
    });
  });

  // =========================================================================
  // PluginSource (discriminated union)
  // =========================================================================

  describe('PluginSource', () => {
    it('should represent local source', () => {
      const source: PluginSource = { type: 'local', path: '/path/to/plugin' };
      expect(source.type).toBe('local');
      if (source.type === 'local') {
        expect(source.path).toBe('/path/to/plugin');
      }
    });

    it('should represent github source', () => {
      const source: PluginSource = {
        type: 'github',
        repo: 'anthropics/research-analysis-plugins',
        ref: 'main',
      };
      expect(source.type).toBe('github');
      if (source.type === 'github') {
        expect(source.repo).toBe('anthropics/research-analysis-plugins');
        expect(source.ref).toBe('main');
      }
    });

    it('should represent marketplace source', () => {
      const source: PluginSource = {
        type: 'marketplace',
        pluginId: 'org.plugin.id',
        licenseKey: 'key-123',
      };
      expect(source.type).toBe('marketplace');
      if (source.type === 'marketplace') {
        expect(source.pluginId).toBe('org.plugin.id');
      }
    });
  });

  // =========================================================================
  // InstalledPlugin
  // =========================================================================

  describe('InstalledPlugin', () => {
    it('should represent a fully populated installed plugin', () => {
      const plugin: InstalledPlugin = {
        name: 'test-plugin',
        version: '1.0.0',
        installPath: '/Users/test/.orion/plugins/test-plugin',
        source: { type: 'github', repo: 'test/plugin', ref: 'v1.0.0' },
        scope: 'user',
        enabled: true,
        installedAt: '2026-02-19T10:00:00Z',
        updatedAt: '2026-02-19T10:00:00Z',
        gitCommitSha: 'abc123',
        integrityHash: 'sha256:def456',
      };
      expect(plugin.name).toBe('test-plugin');
      expect(plugin.enabled).toBe(true);
    });

    it('should allow optional fields to be undefined', () => {
      const plugin: InstalledPlugin = {
        name: 'minimal-plugin',
        version: '0.1.0',
        installPath: '/path/to/plugin',
        source: { type: 'local', path: '/source/path' },
        scope: 'local',
        enabled: true,
        installedAt: '2026-02-19T10:00:00Z',
        updatedAt: '2026-02-19T10:00:00Z',
      };
      expect(plugin.gitCommitSha).toBeUndefined();
      expect(plugin.integrityHash).toBeUndefined();
    });
  });

  // =========================================================================
  // PluginInfo (lightweight UI type)
  // =========================================================================

  describe('PluginInfo', () => {
    it('should represent lightweight plugin info for UI', () => {
      const info: PluginInfo = {
        name: 'customer-support',
        version: '1.0.0',
        description: 'Customer support plugin',
        enabled: true,
        connectorCount: 3,
        commandCount: 2,
        skillCount: 1,
        agentCount: 0,
      };
      expect(info.name).toBe('customer-support');
      expect(info.connectorCount).toBe(3);
    });
  });
});
