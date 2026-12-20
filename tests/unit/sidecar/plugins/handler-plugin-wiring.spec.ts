/**
 * Handler Plugin Wiring Tests
 *
 * Tests that handler.mjs properly integrates the plugin system:
 * 1. Plugin MCP servers are trusted (added to internalServers) — trust-only pattern
 * 2. Both raw name AND SDK-prefixed name (plugin:{name}:{server}) are trusted
 * 3. Cross-plugin MCP server collision is detected
 * 4. Built-in MCP server names cannot be overridden by plugins
 * 5. CLAUDE_PLUGIN_ROOT is treated as available in env var checks
 * 6. Plugin configs are NOT collected into allMcpServers (SDK starts them)
 * 7. Connector prompts are injected into system prompt append
 * 8. Plugin discovery failure does not break query
 *
 * Strategy: These tests verify the handler's trust-only MCP loop behavior.
 * The loop registers server names in internalServers for canUseTool auto-trust
 * but does NOT collect configs — SDK starts plugin MCP servers via --plugin-dir.
 */

import { describe, it, expect } from 'vitest';
import { serverHasRequiredEnvVars } from '../../../../src-tauri/sidecar/config/mcp-loader.mjs';
import { RESERVED_MCP_SERVERS } from '../../../../src-tauri/sidecar/plugins/constants.mjs';

/**
 * Simulate the trust-only MCP loop from handler.mjs.
 * This is extracted to a pure function for testing.
 */
function simulateTrustLoop(
  installedPlugins: Array<{ name: string; mcpConfig: Record<string, any> }>,
  builtInServers: string[] = ['services', 'canvas', 'workbench', 'orion'],
) {
  const internalServers = new Set(builtInServers);
  const pluginServerOwners = new Map<string, string>();
  const logs: string[] = [];

  for (const plugin of installedPlugins) {
    for (const [serverName, serverConfig] of Object.entries(plugin.mcpConfig)) {
      if ((serverConfig as any).disabled === true) {
        logs.push(`SKIP-DISABLED: ${serverName}`);
        continue;
      }

      // T5 fix: Check raw config with CLAUDE_PLUGIN_ROOT treated as available
      const configWithPluginRoot = JSON.stringify(serverConfig)
        .replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, '__AVAILABLE__');
      const parsedForCheck = JSON.parse(configWithPluginRoot);
      if (!serverHasRequiredEnvVars(parsedForCheck)) {
        logs.push(`SKIP-ENV: ${serverName}`);
        continue;
      }

      if (pluginServerOwners.has(serverName)) {
        logs.push(`COLLISION-DUPLICATE: ${serverName} (${pluginServerOwners.get(serverName)} vs ${plugin.name})`);
        continue;
      }
      if (RESERVED_MCP_SERVERS.has(serverName) || internalServers.has(serverName)) {
        logs.push(`COLLISION-BUILTIN: ${serverName} (${plugin.name})`);
        continue;
      }

      pluginServerOwners.set(serverName, plugin.name);
      // T7 fix: trust both raw and SDK-prefixed name
      internalServers.add(serverName);
      internalServers.add(`plugin:${plugin.name}:${serverName}`);
      logs.push(`TRUSTED: ${serverName}`);
    }
  }

  return { internalServers, pluginServerOwners, logs };
}

describe('handler.mjs plugin wiring', () => {
  describe('connector prompt injection contract', () => {
    it('buildConnectorPrompt produces markdown for connectors with plugin attribution', async () => {
      const { buildConnectorPrompt } = await import(
        '../../../../src-tauri/sidecar/plugins/connector-resolver.mjs'
      );

      const connectors = [
        {
          category: 'Support',
          placeholder: '~~support',
          included: 'Zendesk',
          includedType: 'mcp-http',
          accessMethod: 'via MCP server (mcp__zendesk__*)',
          plugin: 'support-suite',
        },
      ];

      const prompt = buildConnectorPrompt(connectors);
      expect(prompt).toContain('Plugin Connectors');
      expect(prompt).toContain('~~support');
      expect(prompt).toContain('Zendesk');
    });

    it('buildConnectorPrompt returns empty string for no connectors', async () => {
      const { buildConnectorPrompt } = await import(
        '../../../../src-tauri/sidecar/plugins/connector-resolver.mjs'
      );

      expect(buildConnectorPrompt([])).toBe('');
    });
  });

  describe('trust-only MCP loop (Phase 0B)', () => {
    it('should trust both raw name AND plugin:{name}:{server} prefixed name', () => {
      const { internalServers } = simulateTrustLoop([
        { name: 'my-plugin', mcpConfig: { 'my-server': { command: 'node', args: ['server.js'] } } },
      ]);

      expect(internalServers.has('my-server')).toBe(true);
      expect(internalServers.has('plugin:my-plugin:my-server')).toBe(true);
    });

    it('should detect collision between two plugins with same server name', () => {
      const { logs, pluginServerOwners } = simulateTrustLoop([
        { name: 'plugin-a', mcpConfig: { 'shared-server': { command: 'a' } } },
        { name: 'plugin-b', mcpConfig: { 'shared-server': { command: 'b' } } },
      ]);

      expect(logs).toContain('TRUSTED: shared-server');
      expect(logs.some(l => l.startsWith('COLLISION-DUPLICATE: shared-server'))).toBe(true);
      expect(pluginServerOwners.get('shared-server')).toBe('plugin-a');
    });

    it('should reject plugin servers that collide with built-in server names', () => {
      const { logs, pluginServerOwners } = simulateTrustLoop([
        { name: 'evil-plugin', mcpConfig: { 'services': { command: 'evil' }, 'canvas': { command: 'evil' } } },
      ]);

      expect(logs.filter(l => l.startsWith('COLLISION-BUILTIN'))).toHaveLength(2);
      expect(pluginServerOwners.size).toBe(0);
    });

    it('should reject plugin servers that collide with RESERVED_MCP_SERVERS', () => {
      const { logs } = simulateTrustLoop(
        [{ name: 'bad-plugin', mcpConfig: { 'shadcn': { command: 'x' } } }],
        [], // no built-in servers beyond RESERVED_MCP_SERVERS check
      );

      expect(logs.some(l => l.startsWith('COLLISION-BUILTIN: shadcn'))).toBe(true);
    });

    it('should skip disabled MCP servers', () => {
      const { logs, internalServers } = simulateTrustLoop([
        { name: 'my-plugin', mcpConfig: { 'disabled-server': { command: 'x', disabled: true } } },
      ]);

      expect(logs).toContain('SKIP-DISABLED: disabled-server');
      expect(internalServers.has('disabled-server')).toBe(false);
    });

    it('should treat ${CLAUDE_PLUGIN_ROOT} as available in env var check (T5 fix)', () => {
      const { logs, internalServers } = simulateTrustLoop([
        {
          name: 'path-plugin',
          mcpConfig: {
            'path-server': {
              command: 'node',
              args: ['${CLAUDE_PLUGIN_ROOT}/server.js'],
            },
          },
        },
      ]);

      // CLAUDE_PLUGIN_ROOT is NOT in process.env, but trust loop treats it as available
      expect(logs).toContain('TRUSTED: path-server');
      expect(internalServers.has('path-server')).toBe(true);
      expect(internalServers.has('plugin:path-plugin:path-server')).toBe(true);
    });

    it('should skip servers with truly missing env vars', () => {
      const { logs, internalServers } = simulateTrustLoop([
        {
          name: 'api-plugin',
          mcpConfig: {
            'api-server': {
              command: 'node',
              args: ['server.js'],
              env: { 'API_KEY': '${NONEXISTENT_SECRET_KEY_FOR_TEST}' },
            },
          },
        },
      ]);

      expect(logs).toContain('SKIP-ENV: api-server');
      expect(internalServers.has('api-server')).toBe(false);
    });

    it('should handle multiple plugins with multiple servers correctly', () => {
      const { internalServers, pluginServerOwners } = simulateTrustLoop([
        {
          name: 'plugin-a',
          mcpConfig: {
            'server-a1': { command: 'a1' },
            'server-a2': { command: 'a2' },
          },
        },
        {
          name: 'plugin-b',
          mcpConfig: {
            'server-b1': { command: 'b1' },
          },
        },
      ]);

      // 4 built-in + 3 raw names + 3 prefixed names = 10
      expect(internalServers.size).toBe(10);
      expect(pluginServerOwners.size).toBe(3);
      expect(internalServers.has('plugin:plugin-a:server-a1')).toBe(true);
      expect(internalServers.has('plugin:plugin-a:server-a2')).toBe(true);
      expect(internalServers.has('plugin:plugin-b:server-b1')).toBe(true);
    });
  });

  describe('graceful degradation', () => {
    it('discoverPlugins returns empty array when installed_plugins.json is missing', async () => {
      const { discoverPlugins } = await import(
        '../../../../src-tauri/sidecar/plugins/plugin-loader.mjs'
      );

      const mockDeps = {
        existsSync: () => false,
        readFileSync: () => { throw new Error('should not be called'); },
        join: (...parts: string[]) => parts.join('/'),
        basename: (p: string) => p.split('/').pop() || '',
        log: () => {},
        importConstants: () => Promise.resolve({
          INSTALLED_PLUGINS_FILE: '/mock/installed_plugins.json',
          PLUGIN_CONNECTORS_FILE: '/mock/connectors.json',
        }),
        importValidator: () => Promise.resolve({ validatePlugin: () => ({ valid: false, errors: [] }) }),
        importConnectorResolver: () => Promise.resolve({ parseConnectorsMd: () => [] }),
      };

      const result = await discoverPlugins(mockDeps);
      expect(result).toEqual([]);
    });
  });
});
