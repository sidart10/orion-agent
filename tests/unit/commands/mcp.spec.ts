/**
 * MCP Commands Tests
 * IMPL-4: Rust commands for MCP servers (list + save + ensure)
 *
 * These tests verify the MCP server IPC commands:
 * - list_mcp_servers: Reads .mcp.json, returns McpServerInfo[]
 * - save_mcp_config: Writes mcpServers to .mcp.json atomically
 * - ensure_mcp_config: Creates .mcp.json if missing, returns path
 *
 * RED Phase TDD: These tests will FAIL until the IPC wrappers are created.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Mocks - Set up BEFORE any imports
// =============================================================================

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';

// =============================================================================
// Types
// =============================================================================

interface McpServerInfo {
  name: string;
  serverType: string;
  command: string | null;
  args: string[] | null;
  url: string | null;
  disabled: boolean;
}

// =============================================================================
// Tests: listMcpServers
// =============================================================================

describe('MCP Commands', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('listMcpServers', () => {
    it('M1: returns empty array when no .mcp.json exists', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce([]);

      const { listMcpServers } = await import('@/lib/ipc/mcp');
      const result = await listMcpServers();

      expect(mockedInvoke).toHaveBeenCalledWith('list_mcp_servers');
      expect(result).toEqual([]);
    });

    it('M2: returns stdio server info for command-based entries', async () => {
      const stdioDef: McpServerInfo = {
        name: 'shadcn',
        serverType: 'stdio',
        command: 'npx',
        args: ['shadcn@latest', 'mcp'],
        url: null,
        disabled: true,
      };
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce([stdioDef]);

      const { listMcpServers } = await import('@/lib/ipc/mcp');
      const result = await listMcpServers();

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('shadcn');
      expect(result[0].serverType).toBe('stdio');
      expect(result[0].command).toBe('npx');
      expect(result[0].args).toEqual(['shadcn@latest', 'mcp']);
      expect(result[0].disabled).toBe(true);
    });

    it('M3: returns sse server info for url-based entries', async () => {
      const sseDef: McpServerInfo = {
        name: 'remote-server',
        serverType: 'sse',
        command: null,
        args: null,
        url: 'http://localhost:3001/sse',
        disabled: false,
      };
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce([sseDef]);

      const { listMcpServers } = await import('@/lib/ipc/mcp');
      const result = await listMcpServers();

      expect(result).toHaveLength(1);
      expect(result[0].serverType).toBe('sse');
      expect(result[0].url).toBe('http://localhost:3001/sse');
    });

    it('M4: returns multiple servers', async () => {
      const servers: McpServerInfo[] = [
        {
          name: 'server-a',
          serverType: 'stdio',
          command: 'node',
          args: ['server.js'],
          url: null,
          disabled: false,
        },
        {
          name: 'server-b',
          serverType: 'sse',
          command: null,
          args: null,
          url: 'http://example.com/sse',
          disabled: true,
        },
      ];
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(servers);

      const { listMcpServers } = await import('@/lib/ipc/mcp');
      const result = await listMcpServers();

      expect(result).toHaveLength(2);
      expect(result[0].name).toBe('server-a');
      expect(result[1].name).toBe('server-b');
    });

    it('M5: propagates invoke errors', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockRejectedValueOnce(new Error('No active vault'));

      const { listMcpServers } = await import('@/lib/ipc/mcp');
      await expect(listMcpServers()).rejects.toThrow('No active vault');
    });
  });

  // ===========================================================================
  // Tests: saveMcpConfig
  // ===========================================================================

  describe('saveMcpConfig', () => {
    it('M6: calls invoke with correct command and servers object', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(undefined);

      const servers = {
        shadcn: {
          command: 'npx',
          args: ['shadcn@latest', 'mcp'],
          disabled: true,
        },
      };

      const { saveMcpConfig } = await import('@/lib/ipc/mcp');
      await saveMcpConfig(servers);

      expect(mockedInvoke).toHaveBeenCalledWith('save_mcp_config', { servers });
    });

    it('M7: handles empty servers object', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(undefined);

      const { saveMcpConfig } = await import('@/lib/ipc/mcp');
      await saveMcpConfig({});

      expect(mockedInvoke).toHaveBeenCalledWith('save_mcp_config', { servers: {} });
    });

    it('M8: propagates write errors', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockRejectedValueOnce(new Error('Permission denied'));

      const { saveMcpConfig } = await import('@/lib/ipc/mcp');
      await expect(saveMcpConfig({})).rejects.toThrow('Permission denied');
    });
  });

  // ===========================================================================
  // Tests: ensureMcpConfig
  // ===========================================================================

  describe('ensureMcpConfig', () => {
    it('M9: returns file path string', async () => {
      const expectedPath = '/Users/test/Orion/vaults/uid123/.mcp.json';
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(expectedPath);

      const { ensureMcpConfig } = await import('@/lib/ipc/mcp');
      const result = await ensureMcpConfig();

      expect(mockedInvoke).toHaveBeenCalledWith('ensure_mcp_config');
      expect(result).toBe(expectedPath);
    });

    it('M10: propagates errors when vault is inactive', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockRejectedValueOnce(new Error('No active vault'));

      const { ensureMcpConfig } = await import('@/lib/ipc/mcp');
      await expect(ensureMcpConfig()).rejects.toThrow('No active vault');
    });
  });

  describe('writeMcpConfigRaw', () => {
    it('returns raw-editor warning diagnostics from Rust', async () => {
      const mockedInvoke = vi.mocked(invoke);
      const result = {
        warnings: [
          {
            server: 'legacy',
            field: 'headers.Authorization',
            code: 'plaintext-secret',
            message: 'Secret-like values should be stored through the keychain.',
          },
        ],
      };
      mockedInvoke.mockResolvedValueOnce(result);

      const { writeMcpConfigRaw } = await import('@/lib/ipc/mcp');
      await expect(writeMcpConfigRaw('{"mcpServers":{}}')).resolves.toEqual(result);

      expect(mockedInvoke).toHaveBeenCalledWith('write_mcp_config_raw', {
        content: '{"mcpServers":{}}',
      });
    });
  });

  // ===========================================================================
  // Tests: McpServerInfo type shape
  // ===========================================================================

  describe('McpServerInfo type validation', () => {
    it('M11: McpServerInfo has all required fields', () => {
      const info: McpServerInfo = {
        name: 'test',
        serverType: 'stdio',
        command: 'node',
        args: ['index.js'],
        url: null,
        disabled: false,
      };
      expect(info).toHaveProperty('name');
      expect(info).toHaveProperty('serverType');
      expect(info).toHaveProperty('command');
      expect(info).toHaveProperty('args');
      expect(info).toHaveProperty('url');
      expect(info).toHaveProperty('disabled');
    });

    it('M12: http server type is supported', async () => {
      const httpDef: McpServerInfo = {
        name: 'http-server',
        serverType: 'http',
        command: null,
        args: null,
        url: 'http://localhost:8080/mcp',
        disabled: false,
      };
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce([httpDef]);

      const { listMcpServers } = await import('@/lib/ipc/mcp');
      const result = await listMcpServers();

      expect(result[0].serverType).toBe('http');
    });
  });

  // ===========================================================================
  // Tests: getToolPermissions (IMPL-8)
  // ===========================================================================

  describe('getToolPermissions', () => {
    it('TP1: returns empty array when no permissions exist', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce([]);

      const { getToolPermissions } = await import('@/lib/ipc/mcp');
      const result = await getToolPermissions('my-server');

      expect(mockedInvoke).toHaveBeenCalledWith('get_tool_permissions', {
        serverName: 'my-server',
      });
      expect(result).toEqual([]);
    });

    it('TP2: returns tool permissions for a server', async () => {
      const permissions = [
        {
          serverName: 'github',
          toolName: 'create_issue',
          permission: 'allow',
          projectPath: '__global__',
        },
        {
          serverName: 'github',
          toolName: 'delete_repo',
          permission: 'block',
          projectPath: '__global__',
        },
      ];
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(permissions);

      const { getToolPermissions } = await import('@/lib/ipc/mcp');
      const result = await getToolPermissions('github');

      expect(result).toHaveLength(2);
      expect(result[0].toolName).toBe('create_issue');
      expect(result[0].permission).toBe('allow');
      expect(result[1].toolName).toBe('delete_repo');
      expect(result[1].permission).toBe('block');
    });

    it('TP3: propagates errors', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockRejectedValueOnce(new Error('DB unavailable'));

      const { getToolPermissions } = await import('@/lib/ipc/mcp');
      await expect(getToolPermissions('test')).rejects.toThrow('DB unavailable');
    });
  });

  // ===========================================================================
  // Tests: setToolPermission (IMPL-8)
  // ===========================================================================

  describe('setToolPermission', () => {
    it('TP4: calls invoke with correct arguments', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(undefined);

      const { setToolPermission } = await import('@/lib/ipc/mcp');
      await setToolPermission('github', 'create_issue', 'allow');

      expect(mockedInvoke).toHaveBeenCalledWith('set_tool_permission', {
        serverName: 'github',
        toolName: 'create_issue',
        permission: 'allow',
      });
    });

    it('TP5: supports all permission levels', async () => {
      const mockedInvoke = vi.mocked(invoke);

      for (const perm of ['allow', 'ask', 'block'] as const) {
        mockedInvoke.mockResolvedValueOnce(undefined);

        const { setToolPermission } = await import('@/lib/ipc/mcp');
        await setToolPermission('server', 'tool', perm);

        expect(mockedInvoke).toHaveBeenCalledWith('set_tool_permission', {
          serverName: 'server',
          toolName: 'tool',
          permission: perm,
        });
      }
    });

    it('TP6: propagates validation errors', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockRejectedValueOnce(
        new Error("Invalid permission: invalid. Must be 'allow', 'ask', or 'block'.")
      );

      const { setToolPermission } = await import('@/lib/ipc/mcp');
      await expect(
        setToolPermission('server', 'tool', 'invalid' as 'allow')
      ).rejects.toThrow('Invalid permission');
    });
  });

  // ===========================================================================
  // Tests: setBulkToolPermissions (IMPL-8)
  // ===========================================================================

  describe('setBulkToolPermissions', () => {
    it('TP7: calls invoke with correct arguments', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(5);

      const { setBulkToolPermissions } = await import('@/lib/ipc/mcp');
      const count = await setBulkToolPermissions('github', 'block');

      expect(mockedInvoke).toHaveBeenCalledWith('set_bulk_tool_permissions', {
        serverName: 'github',
        permission: 'block',
      });
      expect(count).toBe(5);
    });

    it('TP8: returns 0 when no tools exist for server', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(0);

      const { setBulkToolPermissions } = await import('@/lib/ipc/mcp');
      const count = await setBulkToolPermissions('nonexistent', 'allow');

      expect(count).toBe(0);
    });

    it('TP9: propagates errors', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockRejectedValueOnce(new Error('Transaction failed'));

      const { setBulkToolPermissions } = await import('@/lib/ipc/mcp');
      await expect(setBulkToolPermissions('server', 'allow')).rejects.toThrow(
        'Transaction failed'
      );
    });
  });

  // ===========================================================================
  // Tests: ToolPermission type shape (IMPL-8)
  // ===========================================================================

  describe('ToolPermission type validation', () => {
    it('TP10: ToolPermission has all required fields', async () => {
      const perm = {
        serverName: 'test-server',
        toolName: 'read_file',
        permission: 'allow' as const,
        projectPath: '__global__',
      };

      expect(perm).toHaveProperty('serverName');
      expect(perm).toHaveProperty('toolName');
      expect(perm).toHaveProperty('permission');
      expect(perm).toHaveProperty('projectPath');
    });

    it('TP11: ToolPermission supports project-scoped permissions', async () => {
      const perm = {
        serverName: 'filesystem',
        toolName: 'write_file',
        permission: 'ask' as const,
        projectPath: '/home/user/my-project',
      };

      expect(perm.projectPath).toBe('/home/user/my-project');
      expect(perm.permission).toBe('ask');
    });
  });
});

  // ===========================================================================
  // Tests: toggleMcpServer (IMPL-3)
  // ===========================================================================

  describe('toggleMcpServer', () => {
    it('I3-1: calls invoke with correct command and args', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(undefined);

      const { toggleMcpServer } = await import('@/lib/ipc/mcp');
      await toggleMcpServer('my-server', true);

      expect(mockedInvoke).toHaveBeenCalledWith('toggle_mcp_server', {
        name: 'my-server',
        disabled: true,
      });
    });

    it('I3-2: enables a server (disabled=false)', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(undefined);

      const { toggleMcpServer } = await import('@/lib/ipc/mcp');
      await toggleMcpServer('shadcn', false);

      expect(mockedInvoke).toHaveBeenCalledWith('toggle_mcp_server', {
        name: 'shadcn',
        disabled: false,
      });
    });

    it('I3-3: propagates errors for unknown server', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockRejectedValueOnce(
        new Error("MCP server 'unknown' not found in config"),
      );

      const { toggleMcpServer } = await import('@/lib/ipc/mcp');
      await expect(toggleMcpServer('unknown', true)).rejects.toThrow(
        "MCP server 'unknown' not found in config",
      );
    });
  });

  // ===========================================================================
  // Tests: addMcpServerEntry (IMPL-3)
  // ===========================================================================

  describe('addMcpServerEntry', () => {
    it('I3-4: calls invoke with name and entry object', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(undefined);

      const entry = {
        url: 'https://example.com/sse',
        type: 'sse',
        headers: { 'x-oauth-client-id': 'abc123' },
      };

      const { addMcpServerEntry } = await import('@/lib/ipc/mcp');
      await addMcpServerEntry('my-new-server', entry);

      expect(mockedInvoke).toHaveBeenCalledWith('add_mcp_server_entry', {
        name: 'my-new-server',
        entry,
      });
    });

    it('I3-5: supports stdio entries with env and cwd', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(undefined);

      const entry = {
        command: 'node',
        args: ['server.js'],
        env: { NODE_ENV: 'production' },
        cwd: '/home/user/project',
      };

      const { addMcpServerEntry } = await import('@/lib/ipc/mcp');
      await addMcpServerEntry('local-server', entry);

      expect(mockedInvoke).toHaveBeenCalledWith('add_mcp_server_entry', {
        name: 'local-server',
        entry,
      });
    });

    it('I3-6: propagates validation errors', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockRejectedValueOnce(
        new Error("Server entry must have 'command' (stdio) or 'url' (sse/http)"),
      );

      const { addMcpServerEntry } = await import('@/lib/ipc/mcp');
      await expect(addMcpServerEntry('bad', {})).rejects.toThrow(
        "Server entry must have 'command'",
      );
    });
  });

  // ===========================================================================
  // Tests: removeMcpServer (IMPL-3)
  // ===========================================================================

  describe('removeMcpServer', () => {
    it('I3-7: calls invoke with correct command name', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(undefined);

      const { removeMcpServer } = await import('@/lib/ipc/mcp');
      await removeMcpServer('old-server');

      expect(mockedInvoke).toHaveBeenCalledWith('remove_mcp_server', {
        name: 'old-server',
      });
    });

    it('I3-8: succeeds silently for non-existent server', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockResolvedValueOnce(undefined);

      const { removeMcpServer } = await import('@/lib/ipc/mcp');
      await expect(removeMcpServer('nonexistent')).resolves.toBeUndefined();
    });

    it('I3-9: propagates errors', async () => {
      const mockedInvoke = vi.mocked(invoke);
      mockedInvoke.mockRejectedValueOnce(new Error('Vault root does not exist'));

      const { removeMcpServer } = await import('@/lib/ipc/mcp');
      await expect(removeMcpServer('test')).rejects.toThrow(
        'Vault root does not exist',
      );
    });
  });
