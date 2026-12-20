/**
 * Tests for Inbox Directory Initialization
 * Story 4.6: Create Inbox Directory
 *
 * TDD Phase: RED - Write failing tests first
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock the Tauri FS plugin before importing the module under test
vi.mock('@tauri-apps/plugin-fs', () => ({
  mkdir: vi.fn(),
  writeTextFile: vi.fn(),
  readTextFile: vi.fn(),
  exists: vi.fn(),
}));

// Import after mocking
import { mkdir, exists } from '@tauri-apps/plugin-fs';
import {
  initInboxDirectory,
  INBOX_ITEMS_DIR,
  type InboxInitResult,
  type InboxInitError,
} from '@/lib/para/inbox';

const MOCK_ROOT = '/mock/home/Orion';

describe('Inbox Directory Initialization (Story 4.6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: directories/files don't exist yet
    vi.mocked(exists).mockResolvedValue(false);
    vi.mocked(mkdir).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe('Constants', () => {
    it('should export INBOX_ITEMS_DIR as "items"', () => {
      expect(INBOX_ITEMS_DIR).toBe('items');
    });

    it('should NOT export INBOX_QUEUE_FILENAME', async () => {
      const mod = await import('@/lib/para/inbox');
      expect('INBOX_QUEUE_FILENAME' in mod).toBe(false);
    });
  });

  describe('initInboxDirectory', () => {
    it('should return a Result type', async () => {
      const result = await initInboxDirectory();

      expect(typeof result.isOk).toBe('function');
      expect(typeof result.isErr).toBe('function');
    });

    it('should create Inbox directory when it does not exist', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const result = await initInboxDirectory();

      expect(result.isOk()).toBe(true);
      expect(mkdir).toHaveBeenCalledWith(
        `${MOCK_ROOT}/Inbox`,
        expect.objectContaining({ recursive: true })
      );
    });

    it('should create Inbox/items subdirectory', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const result = await initInboxDirectory();

      expect(result.isOk()).toBe(true);
      expect(mkdir).toHaveBeenCalledWith(
        `${MOCK_ROOT}/Inbox/items`,
        expect.objectContaining({ recursive: true })
      );
    });

    it('should NOT create _queue.yaml file', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      const { writeTextFile } = await import('@tauri-apps/plugin-fs');

      await initInboxDirectory();

      // No queue file should be written
      expect(writeTextFile).not.toHaveBeenCalled();
    });

    it('should be idempotent - not error when directories already exist', async () => {
      vi.mocked(exists).mockResolvedValue(true);

      const result1 = await initInboxDirectory();
      const result2 = await initInboxDirectory();

      expect(result1.isOk()).toBe(true);
      expect(result2.isOk()).toBe(true);
    });

    it('should skip directory creation if directories already exist', async () => {
      vi.mocked(exists).mockResolvedValue(true);

      await initInboxDirectory();

      expect(mkdir).not.toHaveBeenCalled();
    });

    it('should return InboxInitResult with created directories info', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const result = await initInboxDirectory();

      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        const value: InboxInitResult = result.value;
        expect(value.created).toBeDefined();
        expect(Array.isArray(value.created)).toBe(true);
        expect(value.skipped).toBeDefined();
        expect(Array.isArray(value.skipped)).toBe(true);
      }
    });

    it('should return created list with Inbox directory and items subdirectory', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const result = await initInboxDirectory();

      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value.created).toContain(`${MOCK_ROOT}/Inbox`);
        expect(result.value.created).toContain(`${MOCK_ROOT}/Inbox/items`);
      }
    });

    it('should NOT include queuePath in result', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const result = await initInboxDirectory();

      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect('queuePath' in result.value).toBe(false);
      }
    });

    it('should return error Result when mkdir fails', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(mkdir).mockRejectedValue(new Error('Permission denied'));

      const result = await initInboxDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        const error: InboxInitError = result.error;
        expect(error.code).toBe('FS_ERROR');
        expect(error.message).toContain('Permission denied');
      }
    });

    it('should return error Result when exists check fails', async () => {
      vi.mocked(exists).mockRejectedValue(new Error('Network error'));

      const result = await initInboxDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('FS_ERROR');
      }
    });

    it('should log creation events', async () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.mocked(exists).mockResolvedValue(false);

      await initInboxDirectory();

      expect(consoleSpy).toHaveBeenCalled();
      const logCalls = consoleSpy.mock.calls.flat().join(' ');
      expect(logCalls).toMatch(/inbox|orion|creat/i);

      consoleSpy.mockRestore();
    });

    it('should create directories in correct order', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      const operations: string[] = [];
      vi.mocked(mkdir).mockImplementation(async (path: string | URL) => {
        operations.push(`mkdir:${String(path)}`);
      });

      await initInboxDirectory();

      const inboxDirIdx = operations.findIndex((op) =>
        op.includes(`mkdir:${MOCK_ROOT}/Inbox`)
      );
      const itemsDirIdx = operations.findIndex((op) =>
        op.includes(`mkdir:${MOCK_ROOT}/Inbox/items`)
      );

      // Inbox dir should be created before items dir
      expect(inboxDirIdx).toBeLessThan(itemsDirIdx);
    });

    it('should handle partial existence (Inbox exists, items does not)', async () => {
      vi.mocked(exists)
        .mockResolvedValueOnce(true) // Inbox exists
        .mockResolvedValueOnce(false); // items does not exist

      const result = await initInboxDirectory();

      expect(result.isOk()).toBe(true);
      // Should only create items dir, not inbox dir
      expect(mkdir).toHaveBeenCalledTimes(1);
      expect(mkdir).toHaveBeenCalledWith(
        `${MOCK_ROOT}/Inbox/items`,
        expect.objectContaining({ recursive: true })
      );
    });

    it('should use absolute paths (no BaseDirectory)', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      await initInboxDirectory();

      for (const call of vi.mocked(mkdir).mock.calls) {
        expect(String(call[0])).toMatch(/^\//);
        expect(call[1]).not.toHaveProperty('baseDir');
      }
    });
  });

  describe('Error handling', () => {
    it('should wrap unknown errors in InboxInitError', async () => {
      vi.mocked(exists).mockRejectedValue('unknown string error');

      const result = await initInboxDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('FS_ERROR');
        expect(result.error.message).toBeDefined();
      }
    });

    it('should preserve original error in InboxInitError', async () => {
      const originalError = new Error('Original error message');
      vi.mocked(exists).mockRejectedValue(originalError);

      const result = await initInboxDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.cause).toBe(originalError);
      }
    });
  });
});
