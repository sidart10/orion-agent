/**
 * Tests for PARA Filesystem Helpers (vault-aware)
 *
 * These helpers take ABSOLUTE paths and do NOT use BaseDirectory.Home.
 * They are the shared foundation for all PARA directory/file operations.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock the Tauri FS plugin before importing the module under test
vi.mock('@tauri-apps/plugin-fs', () => ({
  mkdir: vi.fn(),
  exists: vi.fn(),
  writeTextFile: vi.fn(),
  rename: vi.fn(),
  copyFile: vi.fn(),
  remove: vi.fn(),
}));

// Import mocked modules
import { mkdir, exists, writeTextFile, rename, copyFile, remove } from '@tauri-apps/plugin-fs';

// Import module under test
import {
  ensureDirectory,
  ensureFile,
  atomicWriteFile,
  safeBackup,
  safeRemove,
} from '@/lib/para/fs-helpers';

describe('PARA Filesystem Helpers (fs-helpers.ts)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  // =========================================================================
  // ensureDirectory
  // =========================================================================
  describe('ensureDirectory', () => {
    it('should create a directory when it does not exist', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);

      const result = await ensureDirectory('/Users/test/Orion/vaults/uid123/Projects');

      expect(result).toBe(true);
      expect(mkdir).toHaveBeenCalledWith('/Users/test/Orion/vaults/uid123/Projects', {
        recursive: true,
      });
    });

    it('should return false when directory already exists', async () => {
      vi.mocked(exists).mockResolvedValue(true);

      const result = await ensureDirectory('/Users/test/Orion/vaults/uid123/Projects');

      expect(result).toBe(false);
      expect(mkdir).not.toHaveBeenCalled();
    });

    it('should check existence using the absolute path', async () => {
      vi.mocked(exists).mockResolvedValue(true);

      await ensureDirectory('/absolute/path/to/dir');

      expect(exists).toHaveBeenCalledWith('/absolute/path/to/dir');
    });

    it('should NOT pass BaseDirectory option to exists or mkdir', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);

      await ensureDirectory('/some/absolute/path');

      // exists should be called with just the path (no options object with baseDir)
      expect(exists).toHaveBeenCalledWith('/some/absolute/path');
      // mkdir should only have { recursive: true }, no baseDir
      expect(mkdir).toHaveBeenCalledWith('/some/absolute/path', { recursive: true });
    });

    it('should propagate filesystem errors to caller', async () => {
      vi.mocked(exists).mockRejectedValue(new Error('Permission denied'));

      await expect(ensureDirectory('/protected/path')).rejects.toThrow('Permission denied');
    });

    it('should use recursive: true for nested directory creation', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);

      await ensureDirectory('/deep/nested/path/to/dir');

      expect(mkdir).toHaveBeenCalledWith('/deep/nested/path/to/dir', { recursive: true });
    });
  });

  // =========================================================================
  // ensureFile
  // =========================================================================
  describe('ensureFile', () => {
    it('should create a file when it does not exist', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(writeTextFile).mockResolvedValue(undefined);

      const result = await ensureFile('/Users/test/Orion/vaults/uid/Projects/my-proj/_meta.yaml', 'title: My Project');

      expect(result).toBe(true);
      expect(writeTextFile).toHaveBeenCalledWith(
        '/Users/test/Orion/vaults/uid/Projects/my-proj/_meta.yaml',
        'title: My Project'
      );
    });

    it('should return false when file already exists', async () => {
      vi.mocked(exists).mockResolvedValue(true);

      const result = await ensureFile('/some/path/file.yaml', 'content');

      expect(result).toBe(false);
      expect(writeTextFile).not.toHaveBeenCalled();
    });

    it('should check existence using the absolute path', async () => {
      vi.mocked(exists).mockResolvedValue(true);

      await ensureFile('/absolute/path/to/file.txt', 'content');

      expect(exists).toHaveBeenCalledWith('/absolute/path/to/file.txt');
    });

    it('should NOT pass BaseDirectory option', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(writeTextFile).mockResolvedValue(undefined);

      await ensureFile('/some/file.txt', 'hello');

      expect(exists).toHaveBeenCalledWith('/some/file.txt');
      expect(writeTextFile).toHaveBeenCalledWith('/some/file.txt', 'hello');
    });

    it('should propagate filesystem errors to caller', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(writeTextFile).mockRejectedValue(new Error('Disk full'));

      await expect(ensureFile('/some/file.txt', 'content')).rejects.toThrow('Disk full');
    });

    it('should handle empty content', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(writeTextFile).mockResolvedValue(undefined);

      const result = await ensureFile('/some/file.txt', '');

      expect(result).toBe(true);
      expect(writeTextFile).toHaveBeenCalledWith('/some/file.txt', '');
    });
  });

  // =========================================================================
  // atomicWriteFile
  // =========================================================================
  describe('atomicWriteFile', () => {
    it('should write to a .tmp file then rename', async () => {
      vi.mocked(writeTextFile).mockResolvedValue(undefined);
      vi.mocked(rename).mockResolvedValue(undefined);

      await atomicWriteFile('/Users/test/data/config.yaml', 'key: value');

      expect(writeTextFile).toHaveBeenCalledWith('/Users/test/data/config.yaml.tmp', 'key: value');
      expect(rename).toHaveBeenCalledWith('/Users/test/data/config.yaml.tmp', '/Users/test/data/config.yaml');
    });

    it('should write before renaming (order matters)', async () => {
      const callOrder: string[] = [];
      vi.mocked(writeTextFile).mockImplementation(async () => { callOrder.push('write'); });
      vi.mocked(rename).mockImplementation(async () => { callOrder.push('rename'); });

      await atomicWriteFile('/some/file.txt', 'content');

      expect(callOrder).toEqual(['write', 'rename']);
    });

    it('should propagate write errors without renaming', async () => {
      vi.mocked(writeTextFile).mockRejectedValue(new Error('Write failed'));

      await expect(atomicWriteFile('/some/file.txt', 'content')).rejects.toThrow('Write failed');
      expect(rename).not.toHaveBeenCalled();
    });

    it('should propagate rename errors', async () => {
      vi.mocked(writeTextFile).mockResolvedValue(undefined);
      vi.mocked(rename).mockRejectedValue(new Error('Rename failed'));

      await expect(atomicWriteFile('/some/file.txt', 'content')).rejects.toThrow('Rename failed');
    });
  });

  // =========================================================================
  // safeBackup
  // =========================================================================
  describe('safeBackup', () => {
    it('should copy the file to a .bak path', async () => {
      vi.mocked(copyFile).mockResolvedValue(undefined);

      await safeBackup('/Users/test/data/config.yaml');

      expect(copyFile).toHaveBeenCalledWith(
        '/Users/test/data/config.yaml',
        '/Users/test/data/config.yaml.bak'
      );
    });

    it('should propagate copy errors to caller', async () => {
      vi.mocked(copyFile).mockRejectedValue(new Error('File not found'));

      await expect(safeBackup('/missing/file.txt')).rejects.toThrow('File not found');
    });
  });

  // =========================================================================
  // safeRemove
  // =========================================================================
  describe('safeRemove', () => {
    it('should remove the file at the given path', async () => {
      vi.mocked(remove).mockResolvedValue(undefined);

      await safeRemove('/Users/test/data/old-file.txt');

      expect(remove).toHaveBeenCalledWith('/Users/test/data/old-file.txt');
    });

    it('should propagate remove errors to caller', async () => {
      vi.mocked(remove).mockRejectedValue(new Error('Permission denied'));

      await expect(safeRemove('/protected/file.txt')).rejects.toThrow('Permission denied');
    });
  });

  // =========================================================================
  // Integration-style: no BaseDirectory usage at all
  // =========================================================================
  describe('absolute path contract', () => {
    it('ensureDirectory should not import or reference BaseDirectory', async () => {
      // This test verifies the contract at the API level:
      // exists() and mkdir() should be called with only the path (and options without baseDir)
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);

      await ensureDirectory('/vault/path');

      const existsCall = vi.mocked(exists).mock.calls[0];
      expect(existsCall).toHaveLength(1); // Only path, no options object
      expect(existsCall[0]).toBe('/vault/path');

      const mkdirCall = vi.mocked(mkdir).mock.calls[0];
      expect(mkdirCall[0]).toBe('/vault/path');
      const mkdirOptions = mkdirCall[1] as Record<string, unknown>;
      expect(mkdirOptions).not.toHaveProperty('baseDir');
    });

    it('ensureFile should not pass BaseDirectory options', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(writeTextFile).mockResolvedValue(undefined);

      await ensureFile('/vault/path/file.txt', 'data');

      const existsCall = vi.mocked(exists).mock.calls[0];
      expect(existsCall).toHaveLength(1);

      const writeCall = vi.mocked(writeTextFile).mock.calls[0];
      expect(writeCall).toHaveLength(2); // path + content, no options
    });
  });
});
