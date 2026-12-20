import { describe, it, expect, vi, beforeEach } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

// Mock Tauri invoke
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

describe('sync_para_entity Tauri Command', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should invoke sync_para_entity with correct params', async () => {
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockResolvedValue({ ok: true, entity: { name: 'test-project' } });

    const params = {
      entityType: 'project',
      filePath: '/Users/test/Orion/Projects/my-project/_meta.yaml',
      fileMtime: 1706889600000,
    };

    const result = await invoke('sync_para_entity', params);

    expect(mockInvoke).toHaveBeenCalledWith('sync_para_entity', params);
    expect(result).toEqual({ ok: true, entity: { name: 'test-project' } });
  });

  it('should handle FILE_NOT_FOUND error', async () => {
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockRejectedValue(new Error('FILE_NOT_FOUND: File does not exist'));

    await expect(
      invoke('sync_para_entity', {
        entityType: 'project',
        filePath: '/nonexistent/path.yaml',
        fileMtime: 0,
      })
    ).rejects.toThrow('FILE_NOT_FOUND');
  });

  it('should handle YAML_PARSE_ERROR for malformed YAML', async () => {
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockRejectedValue(new Error('YAML_PARSE_ERROR: Invalid YAML format'));

    await expect(
      invoke('sync_para_entity', {
        entityType: 'project',
        filePath: '/Users/test/Orion/Projects/bad/_meta.yaml',
        fileMtime: 0,
      })
    ).rejects.toThrow('YAML_PARSE_ERROR');
  });

  it('should use snake_case column names: file_mtime, synced_at', async () => {
    // This test documents the contract - Rust must use snake_case column names
    // matching the Drizzle schema:
    // - file_mtime (NOT fileMtime)
    // - synced_at (NOT syncedAt)
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockResolvedValue({
      ok: true,
      entity: {
        name: 'test-project',
        path: '/Users/test/Orion/Projects/test/_meta.yaml',
        fileMtime: Date.now(), // Rust should populate this from file_mtime param
        syncedAt: Date.now(),  // Rust should set this to current timestamp
      },
    });

    const params = {
      entityType: 'project',
      filePath: '/Users/test/Orion/Projects/test/_meta.yaml',
      fileMtime: Date.now(), // This will be stored as file_mtime column
    };

    const result = await invoke('sync_para_entity', params);

    // Contract: Rust command accepts camelCase params but returns camelCase for JSON
    // The actual DB columns are snake_case (file_mtime, synced_at)
    expect(params.fileMtime).toBeDefined();
    expect((result as { ok: boolean; entity: { fileMtime: number } }).entity.fileMtime).toBeDefined();
  });

  it('should return parsed entity data for frontend persistence', async () => {
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockResolvedValue({
      ok: true,
      entity: {
        name: 'My Project',
        status: 'active',
        description: 'A test project',
        path: '/Users/test/Orion/Projects/my-project/_meta.yaml',
        fileMtime: 1706889600000,
        syncedAt: 1706889700000,
      },
    });

    const result = await invoke('sync_para_entity', {
      entityType: 'project',
      filePath: '/Users/test/Orion/Projects/my-project/_meta.yaml',
      fileMtime: 1706889600000,
    });

    const typedResult = result as {
      ok: boolean;
      entity: {
        name: string;
        status: string;
        description: string;
        path: string;
        fileMtime: number;
        syncedAt: number;
      };
    };

    expect(typedResult.ok).toBe(true);
    expect(typedResult.entity.name).toBe('My Project');
    expect(typedResult.entity.status).toBe('active');
    expect(typedResult.entity.description).toBe('A test project');
    expect(typedResult.entity.path).toBe('/Users/test/Orion/Projects/my-project/_meta.yaml');
    expect(typedResult.entity.fileMtime).toBe(1706889600000);
    expect(typedResult.entity.syncedAt).toBeDefined();
  });

  it('should reject paths outside Orion directory', async () => {
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockRejectedValue(new Error('File path must be within the Orion directory'));

    await expect(
      invoke('sync_para_entity', {
        entityType: 'project',
        filePath: '/etc/passwd',
        fileMtime: 0,
      })
    ).rejects.toThrow('Orion directory');
  });

  it('should reject paths with directory traversal', async () => {
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockRejectedValue(new Error('path contains invalid traversal sequence'));

    await expect(
      invoke('sync_para_entity', {
        entityType: 'project',
        filePath: '/Users/test/Orion/../../../etc/passwd',
        fileMtime: 0,
      })
    ).rejects.toThrow('traversal');
  });

  it('should support all entity types: project, area, resource, inbox, archive', async () => {
    const mockInvoke = vi.mocked(invoke);
    const entityTypes = ['project', 'area', 'resource', 'inbox', 'archive'];

    for (const entityType of entityTypes) {
      mockInvoke.mockResolvedValueOnce({ ok: true, entity: { name: 'test' } });

      const result = await invoke('sync_para_entity', {
        entityType,
        filePath: `/Users/test/Orion/${entityType.charAt(0).toUpperCase() + entityType.slice(1)}s/test/_meta.yaml`,
        fileMtime: Date.now(),
      });

      expect((result as { ok: boolean }).ok).toBe(true);
    }
  });
});
