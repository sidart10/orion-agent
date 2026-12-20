/**
 * Tests for CCW Loop Manager
 *
 * Covers: startLoop, pauseLoop, resumeLoop, cancelLoop, getLoopStatus,
 * listLoops, step execution, error handling, success conditions,
 * variable replacement, and emit/log integration.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock fs modules
vi.mock('fs', () => {
  const mod = {
    existsSync: vi.fn(() => true),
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

// Mock crypto
vi.mock('crypto', () => {
  const mod = {
    randomUUID: () => 'test-uuid-1234',
    randomBytes: () => ({ toString: () => 'abcd1234' }),
  };
  return { ...mod, default: mod };
});

// Mock types module
vi.mock('../../../../src-tauri/sidecar/ccw/types.mjs', () => ({
  LoopStatus: {
    CREATED: 'created',
    RUNNING: 'running',
    PAUSED: 'paused',
    COMPLETED: 'completed',
    FAILED: 'failed',
  },
  ErrorPolicy: {
    PAUSE: 'pause',
    RETRY: 'retry',
    FAIL_FAST: 'fail_fast',
  },
}));

const PROJECT_PATH = '/Users/test/my-project';
const LOOPS_DIR = '/vault/.orion/ccw/projects/test/loops';

describe('LoopManager', () => {
  let LoopManager: any;
  let mockEmit: ReturnType<typeof vi.fn>;
  let mockExecuteQuery: ReturnType<typeof vi.fn>;
  let mockLog: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });

    mockEmit = vi.fn();
    mockExecuteQuery = vi.fn().mockResolvedValue({
      output: 'step output',
      exitCode: 0,
      durationMs: 100,
    });
    mockLog = vi.fn();

    mockGetCcwProjectPaths.mockReturnValue({
      root: '/vault/.orion/ccw/projects/test',
      loops: LOOPS_DIR,
    });
    mockGetCcwProjectPathsForRead.mockReturnValue({
      root: '/orion/.orion/ccw/projects/test',
      loops: LOOPS_DIR,
    });

    const mod = await import('../../../../src-tauri/sidecar/ccw/tools/loop-manager.mjs');
    LoopManager = mod.LoopManager;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // ── Constructor ────────────────────────────────────────────────────────

  describe('constructor', () => {
    it('creates a LoopManager with required dependencies', () => {
      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });
      expect(mgr).toBeDefined();
    });
  });

  // ── startLoop ──────────────────────────────────────────────────────────

  describe('startLoop', () => {
    it('creates loop state and returns a loop ID', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');
      // existsSync: false on first call (no backup needed), true after state is created (readState succeeds)
      let callCount = 0;
      (fs.existsSync as any).mockImplementation(() => {
        callCount++;
        return callCount > 1; // first call = false (no backup), subsequent = true (state exists)
      });
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);
      // readFile returns valid state after createState has written it
      (fsp.readFile as any).mockImplementation(() => {
        // Return a state that looks like what createState produced
        return JSON.stringify({
          loopId: 'loop-task-1-mock',
          taskId: 'task-1',
          status: 'created',
          currentIteration: 1,
          maxIterations: 3,
          currentCliStep: 0,
          cliSequence: [{ stepId: 'analyze', tool: 'claude', mode: 'analysis', promptTemplate: 'Do analysis' }],
          sessionMapping: {},
          stateVariables: {},
          errorPolicy: { onFailure: 'fail_fast', retryCount: 0, maxRetries: 2 },
          executionHistory: [],
          createdAt: '2026-03-21T00:00:00.000Z',
          updatedAt: '2026-03-21T00:00:00.000Z',
        });
      });

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });

      const loopId = await mgr.startLoop({
        taskId: 'task-1',
        maxIterations: 3,
        cliSequence: [
          { stepId: 'analyze', tool: 'claude', mode: 'analysis', promptTemplate: 'Do analysis' },
        ],
        errorPolicy: { onFailure: 'fail_fast', maxRetries: 2 },
      });

      expect(loopId).toBeDefined();
      expect(typeof loopId).toBe('string');
      expect(loopId.length).toBeGreaterThan(0);
    });

    it('emits a orionLoopUpdate event on start', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');
      let callCount = 0;
      (fs.existsSync as any).mockImplementation(() => {
        callCount++;
        return callCount > 1;
      });
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);
      (fsp.readFile as any).mockImplementation(() => {
        return JSON.stringify({
          loopId: 'loop-task-1-mock',
          taskId: 'task-1',
          status: 'created',
          currentIteration: 1,
          maxIterations: 2,
          currentCliStep: 0,
          cliSequence: [{ stepId: 's1', tool: 'claude', mode: 'analysis', promptTemplate: '' }],
          sessionMapping: {},
          stateVariables: {},
          errorPolicy: { onFailure: 'fail_fast', retryCount: 0, maxRetries: 3 },
          executionHistory: [],
          createdAt: '2026-03-21T00:00:00.000Z',
          updatedAt: '2026-03-21T00:00:00.000Z',
        });
      });

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });

      await mgr.startLoop({
        taskId: 'task-1',
        maxIterations: 2,
        cliSequence: [
          { stepId: 's1', tool: 'claude', mode: 'analysis', promptTemplate: '' },
        ],
        errorPolicy: { onFailure: 'fail_fast' },
      });

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'orionLoopUpdate', action: 'LOOP_STATE_UPDATE' })
      );
    });

    it('returns null when no vault is active', async () => {
      mockGetCcwProjectPaths.mockReturnValue(null);

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });

      const loopId = await mgr.startLoop({
        taskId: 'task-1',
        maxIterations: 2,
        cliSequence: [],
        errorPolicy: { onFailure: 'fail_fast' },
      });

      expect(loopId).toBeNull();
    });
  });

  // ── pauseLoop ──────────────────────────────────────────────────────────

  describe('pauseLoop', () => {
    it('updates loop status to paused', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');
      const existingState = {
        loopId: 'loop-1',
        status: 'running',
        currentIteration: 2,
      };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(existingState));
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });

      await mgr.pauseLoop('loop-1');

      // Find the writeFile call containing the paused status
      expect(fsp.writeFile).toHaveBeenCalled();
      const writeCalls = (fsp.writeFile as any).mock.calls;
      const pausedCall = writeCalls.find((call: any[]) => {
        try {
          const content = JSON.parse(call[1]);
          return content.status === 'paused';
        } catch { return false; }
      });
      expect(pausedCall).toBeDefined();
      const writtenContent = JSON.parse(pausedCall[1]);
      expect(writtenContent.status).toBe('paused');
      expect(writtenContent.loopId).toBe('loop-1');
    });

    it('emits a orionLoopUpdate event', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify({ loopId: 'loop-1', status: 'running' }));
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });

      await mgr.pauseLoop('loop-1');

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'orionLoopUpdate', action: 'LOOP_STATE_UPDATE', status: 'paused' })
      );
    });
  });

  // ── resumeLoop ─────────────────────────────────────────────────────────

  describe('resumeLoop', () => {
    it('sets status to running and resets retry count', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');
      const pausedState = {
        loopId: 'loop-1',
        status: 'paused',
        currentIteration: 2,
        currentCliStep: 1,
        maxIterations: 5,
        cliSequence: [{ stepId: 's1', tool: 'claude', mode: 'analysis', promptTemplate: '' }],
        errorPolicy: { onFailure: 'retry', retryCount: 2, maxRetries: 3 },
        sessionMapping: {},
        stateVariables: {},
        executionHistory: [],
      };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(pausedState));
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });

      await mgr.resumeLoop('loop-1');

      const writeCalls = (fsp.writeFile as any).mock.calls;
      // The first write should set status to 'running' with retryCount reset
      const writtenState = JSON.parse(writeCalls[0][1]);
      expect(writtenState.status).toBe('running');
      expect(writtenState.errorPolicy.retryCount).toBe(0);
    });
  });

  // ── cancelLoop ─────────────────────────────────────────────────────────

  describe('cancelLoop', () => {
    it('marks loop as failed with cancellation reason', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify({ loopId: 'loop-1', status: 'running' }));
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });

      await mgr.cancelLoop('loop-1');

      const writtenState = JSON.parse((fsp.writeFile as any).mock.calls[0][1]);
      expect(writtenState.status).toBe('failed');
      expect(writtenState.failureReason).toContain('cancel');
    });
  });

  // ── getLoopStatus ──────────────────────────────────────────────────────

  describe('getLoopStatus', () => {
    it('returns the current loop state', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');
      const state = { loopId: 'loop-1', status: 'running', currentIteration: 3 };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(state));

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });

      const status = await mgr.getLoopStatus('loop-1');

      expect(status.loopId).toBe('loop-1');
      expect(status.status).toBe('running');
      expect(status.currentIteration).toBe(3);
    });
  });

  // ── listLoops ──────────────────────────────────────────────────────────

  describe('listLoops', () => {
    it('delegates to state manager listStates', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readdir as any).mockResolvedValue([
        { name: 'loop-1', isDirectory: () => true },
      ]);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify({ loopId: 'loop-1', status: 'completed' }));

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });

      const loops = await mgr.listLoops();

      expect(Array.isArray(loops)).toBe(true);
    });
  });

  // ── Variable replacement ───────────────────────────────────────────────

  describe('replaceVariables (via executeStep)', () => {
    it('replaces [variable_name] patterns in templates', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');

      // Setup state with variables
      const state = {
        loopId: 'loop-1',
        status: 'running',
        currentIteration: 1,
        currentCliStep: 0,
        maxIterations: 2,
        cliSequence: [
          {
            stepId: 'review',
            tool: 'claude',
            mode: 'review',
            promptTemplate: 'Review [analyze_stdout] and fix [analyze_stderr]',
          },
        ],
        sessionMapping: {},
        stateVariables: {
          analyze_stdout: 'file looks good',
          analyze_stderr: 'minor warning',
        },
        errorPolicy: { onFailure: 'fail_fast', retryCount: 0, maxRetries: 3 },
        executionHistory: [],
      };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(state));
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      let capturedPrompt = '';
      const trackingExecuteQuery = vi.fn().mockImplementation(async (prompt: string) => {
        capturedPrompt = prompt;
        return { output: 'done', exitCode: 0, durationMs: 50 };
      });

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: trackingExecuteQuery,
        log: mockLog,
      });

      // Execute a single step manually via the internal method
      await mgr.executeStep('loop-1', 0);

      expect(capturedPrompt).toContain('file looks good');
      expect(capturedPrompt).toContain('minor warning');
    });
  });

  // ── Success condition evaluation ───────────────────────────────────────

  describe('checkTermination', () => {
    it('terminates when max iterations exceeded', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');

      const state = {
        loopId: 'loop-1',
        status: 'running',
        currentIteration: 4,
        maxIterations: 3,
      };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(state));
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });

      const shouldStop = await mgr.checkTermination('loop-1');

      expect(shouldStop).toBe(true);
    });

    it('does not terminate when within iteration bounds', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');

      const state = {
        loopId: 'loop-1',
        status: 'running',
        currentIteration: 2,
        maxIterations: 5,
      };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(state));

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });

      const shouldStop = await mgr.checkTermination('loop-1');

      expect(shouldStop).toBe(false);
    });

    it('terminates when status is paused', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');

      const state = {
        loopId: 'loop-1',
        status: 'paused',
        currentIteration: 2,
        maxIterations: 5,
      };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(state));

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: mockExecuteQuery,
        log: mockLog,
      });

      const shouldStop = await mgr.checkTermination('loop-1');

      expect(shouldStop).toBe(true);
    });
  });

  // ── Error handling ─────────────────────────────────────────────────────

  describe('error handling', () => {
    it('pauses loop on error when policy is "pause"', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');

      const state = {
        loopId: 'loop-1',
        status: 'running',
        currentIteration: 1,
        currentCliStep: 0,
        maxIterations: 5,
        cliSequence: [
          { stepId: 's1', tool: 'claude', mode: 'analysis', promptTemplate: 'go' },
        ],
        sessionMapping: {},
        stateVariables: {},
        errorPolicy: { onFailure: 'pause', retryCount: 0, maxRetries: 3 },
        executionHistory: [],
      };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(state));
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const failingExecuteQuery = vi.fn().mockRejectedValue(new Error('step failed'));

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: failingExecuteQuery,
        log: mockLog,
      });

      await mgr.executeStep('loop-1', 0);

      // Check that state was updated to paused
      const writeCall = (fsp.writeFile as any).mock.calls.find((call: any[]) => {
        try {
          const content = JSON.parse(call[1]);
          return content.status === 'paused';
        } catch { return false; }
      });
      expect(writeCall).toBeDefined();
    });

    it('fails fast when policy is "fail_fast"', async () => {
      const fsp = await import('fs/promises');
      const fs = await import('fs');

      const state = {
        loopId: 'loop-1',
        status: 'running',
        currentIteration: 1,
        currentCliStep: 0,
        maxIterations: 5,
        cliSequence: [
          { stepId: 's1', tool: 'claude', mode: 'analysis', promptTemplate: 'go' },
        ],
        sessionMapping: {},
        stateVariables: {},
        errorPolicy: { onFailure: 'fail_fast', retryCount: 0, maxRetries: 3 },
        executionHistory: [],
      };
      (fs.existsSync as any).mockReturnValue(true);
      (fsp.readFile as any).mockResolvedValue(JSON.stringify(state));
      (fsp.writeFile as any).mockResolvedValue(undefined);
      (fsp.copyFile as any).mockResolvedValue(undefined);

      const failingExecuteQuery = vi.fn().mockRejectedValue(new Error('step failed'));

      const mgr = new LoopManager({
        projectPath: PROJECT_PATH,
        emit: mockEmit,
        executeQuery: failingExecuteQuery,
        log: mockLog,
      });

      await mgr.executeStep('loop-1', 0);

      const writeCall = (fsp.writeFile as any).mock.calls.find((call: any[]) => {
        try {
          const content = JSON.parse(call[1]);
          return content.status === 'failed';
        } catch { return false; }
      });
      expect(writeCall).toBeDefined();
    });
  });
});
