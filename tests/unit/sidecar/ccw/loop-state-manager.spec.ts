/**
 * Tests for CCW Loop State Manager
 *
 * Covers: createState, readState, updateState, deleteState, listStates,
 * readStateWithRecovery, backup behavior, and null-safe vault handling.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'path';

// Mock fs modules before importing the module under test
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
    readdir: vi.fn(),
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

const PROJECT_PATH = '/Users/test/my-project';
const LOOPS_DIR = '/vault/.orion/ccw/projects/test/loops';
const LOOPS_DIR_READ = '/orion/.orion/ccw/projects/test/loops';

describe('LoopStateManager', () => {
  let LoopStateManager: any;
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
      loops: LOOPS_DIR_READ,
    });

    const mod = await import('../../../../src-tauri/sidecar/ccw/tools/loop-state-manager.mjs');
    LoopStateManager = mod.LoopStateManager;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Constructor ────────────────────────────────────────────────────────

  describe('constructor', () => {
    it('stores the project path', () => {
      const mgr = new LoopStateManager(PROJECT_PATH);
      expect(mgr).toBeDefined();
    });
  });

  // ── createState ────────────────────────────────────────────────────────

  describe('createState', () => {
    it('creates a new loop state with correct defaults', async () => {
      (fsp.writeFile as any).mockResolvedValue(undefined);

      const mgr = new LoopStateManager(PROJECT_PATH);
      const config = {
        maxIterations: 5,
        cliSequence: [
          { stepId: 'analyze', tool: 'claude', mode: 'analysis', promptTemplate: 'Analyze the code' },
        ],
        successCondition: 'state_variables.done === true',
        errorPolicy: { onFailure: 'pause', maxRetries: 3 },
      };

      const state = await mgr.createState('loop-123', 'task-abc', config);

      expect(state.loopId).toBe('loop-123');
      expect(state.taskId).toBe('task-abc');
      expect(state.status).toBe('created');
      expect(state.currentIteration).toBe(1);
      expect(state.maxIterations).toBe(5);
      expect(state.currentCliStep).toBe(0);
      expect(state.cliSequence).toEqual(config.cliSequence);
      expect(state.sessionMapping).toEqual({});
      expect(state.stateVariables).toEqual({});
      expect(state.successCondition).toBe('state_variables.done === true');
      expect(state.errorPolicy.onFailure).toBe('pause');
      expect(state.errorPolicy.retryCount).toBe(0);
      expect(state.errorPolicy.maxRetries).toBe(3);
      expect(state.executionHistory).toEqual([]);
      expect(state.createdAt).toBeDefined();
      expect(state.updatedAt).toBeDefined();
    });

    it('persists state to the vault loops directory', async () => {
      (fsp.writeFile as any).mockResolvedValue(undefined);

      const mgr = new LoopStateManager(PROJECT_PATH);
      await mgr.createState('loop-123', 'task-abc', {
        maxIterations: 3,
        cliSequence: [],
        errorPolicy: { onFailure: 'fail_fast' },
      });

      expect(mockEnsureCcwDir).toHaveBeenCalled();
      expect(fsp.writeFile).toHaveBeenCalledWith(
        join(LOOPS_DIR, 'loop-123', 'state.json'),
        expect.any(String),
        'utf-8'
      );
    });

    it('returns null when no vault is active', async () => {
      mockGetCcwProjectPaths.mockReturnValue(null);

      const mgr = new LoopStateManager(PROJECT_PATH);
      const state = await mgr.createState('loop-x', 'task-y', {
        maxIterations: 1,
        cliSequence: [],
        errorPolicy: { onFailure: 'fail_fast' },
      });

      expect(state).toBeNull();
      expect(fsp.writeFile).not.toHaveBeenCalled();
    });
  });

  // ── readState ──────────────────────────────────────────────────────────

  describe('readState', () => {
    it('reads and parses a loop state file', async () => {
      const mockState = {
        loopId: 'loop-123',
        status: 'running',
        currentIteration: 2,
      };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(mockState));

      const mgr = new LoopStateManager(PROJECT_PATH);
      const state = await mgr.readState('loop-123');

      expect(state).toEqual(mockState);
    });

    it('throws when state file does not exist', async () => {
      (fs.existsSync as any).mockReturnValue(false);

      const mgr = new LoopStateManager(PROJECT_PATH);
      await expect(mgr.readState('loop-missing')).rejects.toThrow(/not found/);
    });
  });

  // ── updateState ────────────────────────────────────────────────────────

  describe('updateState', () => {
    it('merges updates into existing state and sets updatedAt', async () => {
      const existingState = {
        loopId: 'loop-123',
        status: 'running',
        currentIteration: 2,
        updatedAt: '2026-01-01T00:00:00.000Z',
      };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(existingState));
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopStateManager(PROJECT_PATH);
      const updated = await mgr.updateState('loop-123', { status: 'paused' });

      expect(updated.status).toBe('paused');
      expect(updated.loopId).toBe('loop-123');
      expect(updated.currentIteration).toBe(2);
      expect(updated.updatedAt).not.toBe('2026-01-01T00:00:00.000Z');
    });

    it('creates a backup before overwriting', async () => {
      const existingState = { loopId: 'loop-123', status: 'running' };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(existingState));
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopStateManager(PROJECT_PATH);
      await mgr.updateState('loop-123', { status: 'completed' });

      expect(fsp.copyFile).toHaveBeenCalledWith(
        join(LOOPS_DIR, 'loop-123', 'state.json'),
        join(LOOPS_DIR, 'loop-123', 'state.json.backup')
      );
    });

    it('returns null when no vault is active', async () => {
      mockGetCcwProjectPaths.mockReturnValue(null);
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify({ loopId: 'x' }));

      const mgr = new LoopStateManager(PROJECT_PATH);
      const result = await mgr.updateState('x', { status: 'paused' });

      expect(result).toBeNull();
    });
  });

  // ── deleteState ────────────────────────────────────────────────────────

  describe('deleteState', () => {
    it('deletes the state file when it exists', async () => {
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.unlink as any).mockResolvedValue(undefined);

      const mgr = new LoopStateManager(PROJECT_PATH);
      await mgr.deleteState('loop-123');

      expect(fsp.unlink).toHaveBeenCalledWith(
        join(LOOPS_DIR, 'loop-123', 'state.json')
      );
    });

    it('is a no-op when file does not exist', async () => {
      (fs.existsSync as any).mockReturnValue(false);

      const mgr = new LoopStateManager(PROJECT_PATH);
      await mgr.deleteState('loop-missing');

      expect(fsp.unlink).not.toHaveBeenCalled();
    });
  });

  // ── listStates ─────────────────────────────────────────────────────────

  describe('listStates', () => {
    it('returns all loop states from directory', async () => {
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readdir as any).mockResolvedValue([
        { name: 'loop-1', isDirectory: () => true },
        { name: 'loop-2', isDirectory: () => true },
        { name: 'not-a-dir.txt', isDirectory: () => false },
      ]);
      (fsp.readFile as any).mockImplementation((path: string) => {
        if (path.includes('loop-1')) return JSON.stringify({ loopId: 'loop-1', status: 'completed' });
        if (path.includes('loop-2')) return JSON.stringify({ loopId: 'loop-2', status: 'running' });
        throw new Error('not found');
      });

      const mgr = new LoopStateManager(PROJECT_PATH);
      const states = await mgr.listStates();

      expect(states).toHaveLength(2);
      expect(states[0].loopId).toBe('loop-1');
      expect(states[1].loopId).toBe('loop-2');
    });

    it('returns empty array when loops dir does not exist', async () => {
      (fs.existsSync as any).mockReturnValue(false);

      const mgr = new LoopStateManager(PROJECT_PATH);
      const states = await mgr.listStates();

      expect(states).toEqual([]);
    });
  });

  // ── readStateWithRecovery ──────────────────────────────────────────────

  describe('readStateWithRecovery', () => {
    it('returns normal state when primary file is valid', async () => {
      const mockState = { loopId: 'loop-123', status: 'running' };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(mockState));

      const mgr = new LoopStateManager(PROJECT_PATH);
      const state = await mgr.readStateWithRecovery('loop-123');

      expect(state).toEqual(mockState);
    });

    it('recovers from backup when primary is corrupted', async () => {
      const backupState = { loopId: 'loop-123', status: 'paused' };
      (fs.existsSync as any).mockImplementation((path: string) => {
        if (path.endsWith('.backup')) return true;
        return true; // primary exists but will fail parse
      });
      (fsp.readFile as any).mockImplementation((path: string) => {
        if (path.endsWith('.backup')) return JSON.stringify(backupState);
        return 'not valid json{{{';
      });
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopStateManager(PROJECT_PATH);
      const state = await mgr.readStateWithRecovery('loop-123');

      expect(state.status).toBe('paused');
    });
  });
});
