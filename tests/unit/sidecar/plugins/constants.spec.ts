/**
 * Plugin Constants Tests
 *
 * Tests for src-tauri/sidecar/plugins/constants.mjs
 * Verifies all exported constants have correct values and types.
 */

import { describe, it, expect } from 'vitest';
import { join } from 'path';
import { homedir } from 'os';

import {
  ORION_PLUGINS_DIR,
  INSTALLED_PLUGINS_FILE,
  PLUGIN_MANIFEST_DIR,
  PLUGIN_MANIFEST_FILE,
  PLUGIN_CONNECTORS_FILE,
  RESERVED_MCP_SERVERS,
} from '../../../../src-tauri/sidecar/plugins/constants.mjs';

describe('Plugin Constants', () => {
  // =========================================================================
  // Path Constants
  // =========================================================================

  describe('ORION_PLUGINS_DIR', () => {
    it('should be a string', () => {
      expect(typeof ORION_PLUGINS_DIR).toBe('string');
    });

    it('should point to ~/Orion/.orion/plugins/', () => {
      const expected = join(homedir(), 'Orion', '.orion', 'plugins');
      expect(ORION_PLUGINS_DIR).toBe(expected);
    });
  });

  describe('INSTALLED_PLUGINS_FILE', () => {
    it('should be a string', () => {
      expect(typeof INSTALLED_PLUGINS_FILE).toBe('string');
    });

    it('should point to installed_plugins.json inside ORION_PLUGINS_DIR', () => {
      const expected = join(homedir(), 'Orion', '.orion', 'plugins', 'installed_plugins.json');
      expect(INSTALLED_PLUGINS_FILE).toBe(expected);
    });
  });

  // =========================================================================
  // Manifest Constants
  // =========================================================================

  describe('PLUGIN_MANIFEST_DIR', () => {
    it('should be .claude-plugin', () => {
      expect(PLUGIN_MANIFEST_DIR).toBe('.claude-plugin');
    });
  });

  describe('PLUGIN_MANIFEST_FILE', () => {
    it('should be plugin.json', () => {
      expect(PLUGIN_MANIFEST_FILE).toBe('plugin.json');
    });
  });

  describe('PLUGIN_CONNECTORS_FILE', () => {
    it('should be CONNECTORS.md', () => {
      expect(PLUGIN_CONNECTORS_FILE).toBe('CONNECTORS.md');
    });
  });

  // =========================================================================
  // Reserved MCP Servers
  // =========================================================================

  describe('RESERVED_MCP_SERVERS', () => {
    it('should be a Set', () => {
      expect(RESERVED_MCP_SERVERS).toBeInstanceOf(Set);
    });

    it('should contain all built-in Orion MCP server names', () => {
      expect(RESERVED_MCP_SERVERS.has('services')).toBe(true);
      expect(RESERVED_MCP_SERVERS.has('canvas')).toBe(true);
      // cron-management and workbench removed in Phase 6 (migrated to CLI)
      expect(RESERVED_MCP_SERVERS.has('cron-management')).toBe(false);
      expect(RESERVED_MCP_SERVERS.has('workbench')).toBe(false);
      expect(RESERVED_MCP_SERVERS.has('orion')).toBe(true);
    });

    it('should contain externally-trusted server names (prevent plugin shadowing)', () => {
      expect(RESERVED_MCP_SERVERS.has('shadcn')).toBe(true);
      expect(RESERVED_MCP_SERVERS.has('docs')).toBe(true);
      expect(RESERVED_MCP_SERVERS.has('claude-code-docs')).toBe(true);
    });

    it('should have exactly 6 entries (3 built-in + 3 externally-trusted)', () => {
      expect(RESERVED_MCP_SERVERS.size).toBe(6);
    });

    it('should not contain arbitrary names', () => {
      expect(RESERVED_MCP_SERVERS.has('my-custom-plugin')).toBe(false);
      expect(RESERVED_MCP_SERVERS.has('')).toBe(false);
    });
  });
});
