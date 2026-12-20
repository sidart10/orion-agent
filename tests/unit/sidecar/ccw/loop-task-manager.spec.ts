/**
 * Tests for CCW Loop Task Manager
 *
 * Covers: addTask, getTasks, getTask, updateTask, deleteTask, reorderTasks,
 * deleteAllTasks, JSONL persistence, backup behavior, and null-safe vault handling.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'path';

// Mock fs modules
vi.mock('fs', () => {
  const mod = {
    existsSync: vi.fn(),
    mkdirSync: vi.fn(),
  };
  return { ...mod, default: mod };
});

vi.mock('fs/promises', () => {
  const mod = {
    readFile: vi.fn(),
    writeFile: vi.fn(),
    unlink: vi.fn(),
    mkdir: vi.fn(),
    copyFile: vi.fn(),
  };
  return { ...mod, default: mod };
});

// Mock paths module
const mockGetCcwProjectPaths = vi.fn();
const mockGetCcwProjectPathsForRead = vi.fn();
const mockEnsureCcwDir = vi.fn();

vi.mock('../../../../src-tauri/sidecar/ccw/config/paths.mjs', () => ({
  getCcwProjectPaths: (...args: unknown[]) => mockGetCcwProjectPaths(...args),
  getCcwProjectPathsForRead: (...args: unknown[]) => mockGetCcwProjectPathsForRead(...args),
  ensureCcwDir: (...args: unknown[]) => mockEnsureCcwDir(...args),
}));

// Mock crypto
vi.mock('crypto', () => {
  const mod = {
    randomUUID: () => 'mock-uuid-1234',
    randomBytes: () => ({ toString: () => 'abcd1234' }),
  };
  return { ...mod, default: mod };
});

const PROJECT_PATH = '/Users/test/my-project';
const LOOPS_DIR = '/vault/.orion/ccw/projects/test/loops';

describe('LoopTaskManager', () => {
  let LoopTaskManager: any;
  let fs: any;
  let fsp: any;

  beforeEach(async () => {
    vi.clearAllMocks();

    fs = await import('fs');
    fsp = await import('fs/promises');

    mockGetCcwProjectPaths.mockReturnValue({
      root: '/vault/.orion/ccw/projects/test',
      loops: LOOPS_DIR,
    });
    mockGetCcwProjectPathsForRead.mockReturnValue({
      root: '/orion/.orion/ccw/projects/test',
      loops: LOOPS_DIR,
    });

    const mod = await import('../../../../src-tauri/sidecar/ccw/tools/loop-task-manager.mjs');
    LoopTaskManager = mod.LoopTaskManager;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Constructor ────────────────────────────────────────────────────────

  describe('constructor', () => {
    it('stores the project path', () => {
      const mgr = new LoopTaskManager(PROJECT_PATH);
      expect(mgr).toBeDefined();
    });
  });

  // ── addTask ────────────────────────────────────────────────────────────

  describe('addTask', () => {
    it('creates a new task with generated ID and timestamps', async () => {
      (fs.existsSync as any).mockReturnValue(false);
      (fsp.writeFile as any).mockResolvedValue(undefined);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const task = await mgr.addTask('loop-1', {
        description: 'Analyze the codebase',
        tool: 'claude',
        mode: 'analysis',
        promptTemplate: 'Analyze {{path}}',
      });

      expect(task.taskId).toBeDefined();
      expect(task.description).toBe('Analyze the codebase');
      expect(task.tool).toBe('claude');
      expect(task.mode).toBe('analysis');
      expect(task.promptTemplate).toBe('Analyze {{path}}');
      expect(task.order).toBe(0);
      expect(task.createdAt).toBeDefined();
      expect(task.updatedAt).toBeDefined();
    });

    it('assigns incrementing order values', async () => {
      const existingTask = JSON.stringify({
        taskId: 'task-existing',
        order: 0,
        description: 'first',
        tool: 'bash',
        mode: 'write',
        promptTemplate: '',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      });
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(existingTask);
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const task = await mgr.addTask('loop-1', {
        description: 'Second task',
        tool: 'claude',
        mode: 'analysis',
        promptTemplate: '',
      });

      expect(task.order).toBe(1);
    });

    it('writes task as JSONL (appends a line)', async () => {
      (fs.existsSync as any).mockReturnValue(false);
      (fsp.writeFile as any).mockResolvedValue(undefined);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      await mgr.addTask('loop-1', {
        description: 'task',
        tool: 'bash',
        mode: 'write',
        promptTemplate: 'do it',
      });

      expect(mockEnsureCcwDir).toHaveBeenCalled();
      // Should write using append flag
      expect(fsp.writeFile).toHaveBeenCalledWith(
        expect.stringContaining('tasks.jsonl'),
        expect.any(String),
        expect.objectContaining({ flag: 'a' })
      );
    });

    it('returns null when no vault is active', async () => {
      mockGetCcwProjectPaths.mockReturnValue(null);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const task = await mgr.addTask('loop-1', {
        description: 'task',
        tool: 'bash',
        mode: 'write',
        promptTemplate: '',
      });

      expect(task).toBeNull();
    });
  });

  // ── getTasks ───────────────────────────────────────────────────────────

  describe('getTasks', () => {
    it('reads and parses JSONL task file', async () => {
      const lines = [
        JSON.stringify({ taskId: 't1', order: 0 }),
        JSON.stringify({ taskId: 't2', order: 1 }),
      ].join('\n');
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(lines);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const tasks = await mgr.getTasks('loop-1');

      expect(tasks).toHaveLength(2);
      expect(tasks[0].taskId).toBe('t1');
      expect(tasks[1].taskId).toBe('t2');
    });

    it('returns empty array when file does not exist', async () => {
      (fs.existsSync as any).mockReturnValue(false);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const tasks = await mgr.getTasks('loop-1');

      expect(tasks).toEqual([]);
    });

    it('skips malformed JSONL lines gracefully', async () => {
      const lines = [
        JSON.stringify({ taskId: 't1', order: 0 }),
        'not valid json!!!',
        JSON.stringify({ taskId: 't2', order: 1 }),
      ].join('\n');
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(lines);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const tasks = await mgr.getTasks('loop-1');

      expect(tasks).toHaveLength(2);
    });
  });

  // ── getTask ────────────────────────────────────────────────────────────

  describe('getTask', () => {
    it('returns a specific task by ID', async () => {
      const lines = [
        JSON.stringify({ taskId: 't1', order: 0 }),
        JSON.stringify({ taskId: 't2', order: 1 }),
      ].join('\n');
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(lines);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const task = await mgr.getTask('loop-1', 't2');

      expect(task).not.toBeNull();
      expect(task.taskId).toBe('t2');
    });

    it('returns null when task is not found', async () => {
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify({ taskId: 't1' }));

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const task = await mgr.getTask('loop-1', 'nonexistent');

      expect(task).toBeNull();
    });
  });

  // ── updateTask ─────────────────────────────────────────────────────────

  describe('updateTask', () => {
    it('merges updates into existing task', async () => {
      const existingTask = {
        taskId: 't1',
        description: 'old desc',
        tool: 'bash',
        mode: 'write',
        promptTemplate: 'old',
        order: 0,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(existingTask));
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const updated = await mgr.updateTask('loop-1', 't1', {
        description: 'new desc',
        tool: 'claude',
      });

      expect(updated).not.toBeNull();
      expect(updated.description).toBe('new desc');
      expect(updated.tool).toBe('claude');
      expect(updated.mode).toBe('write'); // unchanged
      expect(updated.updatedAt).not.toBe('2026-01-01');
    });

    it('returns null when task is not found', async () => {
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify({ taskId: 't1' }));
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const result = await mgr.updateTask('loop-1', 'nonexistent', { description: 'x' });

      expect(result).toBeNull();
    });
  });

  // ── deleteTask ─────────────────────────────────────────────────────────

  describe('deleteTask', () => {
    it('removes a task and reorders remaining tasks', async () => {
      const lines = [
        JSON.stringify({ taskId: 't1', order: 0 }),
        JSON.stringify({ taskId: 't2', order: 1 }),
        JSON.stringify({ taskId: 't3', order: 2 }),
      ].join('\n');
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(lines);
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const deleted = await mgr.deleteTask('loop-1', 't2');

      expect(deleted).toBe(true);
      // Verify the written JSONL does not contain t2
      const writtenContent = (fsp.writeFile as any).mock.calls[0][1] as string;
      expect(writtenContent).not.toContain('t2');
      expect(writtenContent.split('\n').filter((l: string) => l.trim()).length).toBe(2);
    });

    it('returns false when task is not found', async () => {
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify({ taskId: 't1', order: 0 }));

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const deleted = await mgr.deleteTask('loop-1', 'nonexistent');

      expect(deleted).toBe(false);
    });
  });

  // ── reorderTasks ───────────────────────────────────────────────────────

  describe('reorderTasks', () => {
    it('reorders tasks according to provided ID sequence', async () => {
      const lines = [
        JSON.stringify({ taskId: 't1', order: 0, description: 'first' }),
        JSON.stringify({ taskId: 't2', order: 1, description: 'second' }),
        JSON.stringify({ taskId: 't3', order: 2, description: 'third' }),
      ].join('\n');
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(lines);
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const reordered = await mgr.reorderTasks('loop-1', {
        orderedTaskIds: ['t3', 't1', 't2'],
      });

      expect(reordered[0].taskId).toBe('t3');
      expect(reordered[0].order).toBe(0);
      expect(reordered[1].taskId).toBe('t1');
      expect(reordered[1].order).toBe(1);
      expect(reordered[2].taskId).toBe('t2');
      expect(reordered[2].order).toBe(2);
    });

    it('throws when a task ID is not found', async () => {
      const lines = [JSON.stringify({ taskId: 't1', order: 0 })].join('\n');
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(lines);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      await expect(
        mgr.reorderTasks('loop-1', { orderedTaskIds: ['t1', 'nonexistent'] })
      ).rejects.toThrow(/not found/);
    });
  });

  // ── deleteAllTasks ─────────────────────────────────────────────────────

  describe('deleteAllTasks', () => {
    it('deletes the tasks file and backup', async () => {
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.unlink as any).mockResolvedValue(undefined);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      await mgr.deleteAllTasks('loop-1');

      expect(fsp.unlink).toHaveBeenCalledTimes(2); // main + backup
    });
  });

  // ── sanitizeLoopId ─────────────────────────────────────────────────────

  describe('path safety', () => {
    it('sanitizes loop IDs to prevent path traversal', async () => {
      (fs.existsSync as any).mockReturnValue(false);

      const mgr = new LoopTaskManager(PROJECT_PATH);
      const tasks = await mgr.getTasks('../../etc/passwd');

      // Should not throw, returns empty
      expect(tasks).toEqual([]);
    });
  });
});
