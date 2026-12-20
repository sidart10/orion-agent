/**
 * Tests for `orion para plan-task` and `orion para plan-tasks` commands.
 *
 * These commands analyze PARA tasks via multi-CLI LLM analysis and write
 * structured solutions as activity entries. Tests cover:
 *   - Input validation (missing taskId, missing --project)
 *   - Pipeline stage guards (already planned, --force override)
 *   - Solution parsing and validation (valid/invalid JSON)
 *   - Activity entry writes (solution, review, failed)
 *   - Failure-aware replanning (prompt includes prior failures)
 *   - Review approval/rejection flows
 *   - Batch mode (plan-tasks plans multiple sequentially)
 *
 * Mocking strategy: Dynamic import with vi.mock() for all .mjs dependencies.
 * The source module (para-plan.mjs) is tested via its exported handlers:
 *   - handlePlanTask(positional, flags, jsonMode)
 *   - handlePlanTasks(flags, jsonMode)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Mock tracking ──────────────────────────────────────────────────────

const mockDbClose = vi.fn();
const mockDbPrepare = vi.fn(() => ({ get: vi.fn(), all: vi.fn(), run: vi.fn() }));
const mockDbExec = vi.fn();
const mockDb = { close: mockDbClose, prepare: mockDbPrepare, exec: mockDbExec };

const mockOpenDb = vi.fn(() => mockDb);
const mockOutput = vi.fn();
const mockExitWithError = vi.fn(() => { throw new Error('EXIT_ERROR'); });
const mockExitWithUsage = vi.fn(() => { throw new Error('EXIT_USAGE'); });
const mockAddActivity = vi.fn(() => ({ id: 'task_1', title: 'Test', action: 'solution', by: 'orion', at: '2026-03-22T00:00:00Z' }));
const mockAddSolution = vi.fn(() => ({ taskId: 'task_1', solutionId: 'sol_test123456', title: 'Test', at: '2026-03-22T00:00:00Z' }));
const mockBindSolution = vi.fn(() => ({ taskId: 'task_1', solutionId: 'sol_test123456', status: 'queued', title: 'Test' }));
const mockUpdateTask = vi.fn(() => ({ id: 'task_1', status: 'in_progress' }));
const mockGetTaskStatus = vi.fn();
const mockListTasks = vi.fn();
const mockExecute = vi.fn();
const mockParseLlmJson = vi.fn();

// ── vi.mock declarations ───────────────────────────────────────────────

vi.mock('../../../../../src-tauri/sidecar/cli/db.mjs', () => ({
  openDb: mockOpenDb,
}));

vi.mock('../../../../../src-tauri/sidecar/cli/output.mjs', () => ({
  output: mockOutput,
}));

vi.mock('../../../../../src-tauri/sidecar/cli/errors.mjs', () => ({
  exitWithError: mockExitWithError,
  exitWithUsage: mockExitWithUsage,
}));

vi.mock('../../../../../src-tauri/sidecar/cli/lib/para-write.mjs', () => ({
  addActivity: mockAddActivity,
  addSolution: mockAddSolution,
  bindSolution: mockBindSolution,
  updateTask: mockUpdateTask,
  getTaskStatus: mockGetTaskStatus,
}));

vi.mock('../../../../../src-tauri/sidecar/cli/lib/para-db.mjs', () => ({
  listTasks: mockListTasks,
}));

vi.mock('../../../../../src-tauri/sidecar/cli/lib/parse-llm-json.mjs', () => ({
  parseLlmJson: mockParseLlmJson,
}));

vi.mock('../../../../../src-tauri/sidecar/ccw/cli/executor.mjs', () => ({
  execute: mockExecute,
}));

// Mock node:child_process execFileSync (used by runCcwTool)
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    execFileSync: vi.fn(() => JSON.stringify({ specs: [] })),
  };
});

// Mock node:fs for readEntityClaudeMd
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    existsSync: vi.fn(() => false),
    readFileSync: vi.fn(() => ''),
  };
});

// ── Module under test ──────────────────────────────────────────────────

let handlePlanTask: (positional: string[], flags: Record<string, string | boolean>, jsonMode: boolean) => Promise<void>;
let handlePlanTasks: (flags: Record<string, string | boolean>, jsonMode: boolean) => Promise<void>;

// ── Test helpers ───────────────────────────────────────────────────────

/** Canonical mock solution returned by parseLlmJson */
function makeSolution(overrides: Record<string, unknown> = {}) {
  return {
    approach: 'Refactor the auth module to use JWT tokens',
    subtasks: [
      { title: 'Update auth middleware', files: [{ path: 'src/auth.ts', action: 'modify' }] },
    ],
    files: [
      { path: 'src/auth.ts', action: 'modify' },
      { path: 'src/types.ts', action: 'modify' },
    ],
    estimated_minutes: 60,
    commit_spec: { type: 'refactor', scope: 'auth', message: 'Refactor auth to use JWT' },
    test_spec: { unit: ['auth.test.ts'], commands: ['npm test'] },
    ...overrides,
  };
}

/** Canonical mock task envelope returned by getTaskStatus */
function makeEnvelope(overrides: Record<string, unknown> = {}) {
  return {
    task: {
      id: 'task_1',
      title: 'Fix auth bug',
      status: 'todo',
      priority: 2,
      notes: null,
      tags: [],
      sourcePath: '/test/project',
      activity: [],
    },
    context: { problem: 'Auth tokens expire too soon', affected_files: ['src/auth.ts'] },
    solution: null,
    progress: [],
    review: null,
    subtasks: [],
    pipeline_stage: 'todo',
    ...overrides,
  };
}

/** Canonical mock executor result */
function makeExecResult(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    status: 'done',
    exitCode: 0,
    stdout: '```json\n{"approach":"test"}\n```',
    stderr: '',
    agentOutput: null,
    parsedOutput: null,
    executionId: 'exec-001',
    durationMs: 1234,
    ...overrides,
  };
}

// ── Setup & teardown ───────────────────────────────────────────────────

beforeEach(async () => {
  vi.clearAllMocks();

  // Suppress process.stderr.write / process.stdout.write in tests
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

  // Default: executor returns success, parseLlmJson returns valid solution
  mockExecute.mockResolvedValue(makeExecResult());
  mockParseLlmJson.mockReturnValue(makeSolution());
  mockGetTaskStatus.mockReturnValue(makeEnvelope());

  // Import module fresh (after mocks are set up)
  const mod = await import('../../../../../src-tauri/sidecar/cli/commands/para-plan.mjs');
  handlePlanTask = mod.handlePlanTask;
  handlePlanTasks = mod.handlePlanTasks;
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ═══════════════════════════════════════════════════════════════════════
// handlePlanTask
// ═══════════════════════════════════════════════════════════════════════

describe('handlePlanTask', () => {
  // ── Input validation ───────────────────────────────────────────────

  describe('input validation', () => {
    it('exits with usage error when no taskId is provided', async () => {
      await expect(handlePlanTask([], {}, true)).rejects.toThrow('EXIT_USAGE');
      expect(mockExitWithUsage).toHaveBeenCalledWith(
        'para plan-task',
        expect.stringContaining('orion para plan-task'),
        true,
      );
    });

    it('exits with usage error for empty positional array', async () => {
      await expect(handlePlanTask([], { tool: 'gemini' }, false)).rejects.toThrow('EXIT_USAGE');
      expect(mockExitWithUsage).toHaveBeenCalled();
    });
  });

  // ── Pipeline stage guards ──────────────────────────────────────────

  describe('pipeline stage guards', () => {
    it('throws when task is already planned (stage="queued") without --force', async () => {
      mockGetTaskStatus.mockReturnValue(makeEnvelope({ pipeline_stage: 'queued' }));

      // planSingleTask throws, which propagates up
      await expect(handlePlanTask(['task_1'], {}, true)).rejects.toThrow(
        /not plannable/,
      );
    });

    it('allows replanning with --force even if already planned', async () => {
      mockGetTaskStatus.mockReturnValue(makeEnvelope({ pipeline_stage: 'queued' }));

      await handlePlanTask(['task_1'], { force: true }, true);

      expect(mockAddSolution).toHaveBeenCalledWith(
        mockDb, 'task_1', expect.any(Object), 'orion',
      );
    });

    it('throws for executing stage without --force', async () => {
      mockGetTaskStatus.mockReturnValue(makeEnvelope({ pipeline_stage: 'in_progress' }));

      await expect(handlePlanTask(['task_1'], {}, true)).rejects.toThrow(
        /not plannable/,
      );
    });

    it('allows planning from "todo" stage (default)', async () => {
      mockGetTaskStatus.mockReturnValue(makeEnvelope({ pipeline_stage: 'todo' }));

      await handlePlanTask(['task_1'], {}, true);

      expect(mockAddSolution).toHaveBeenCalled();
      expect(mockBindSolution).toHaveBeenCalled();
    });

    it('throws for "analyzed" stage without --force', async () => {
      mockGetTaskStatus.mockReturnValue(makeEnvelope({ pipeline_stage: 'analyzed' }));

      await expect(handlePlanTask(['task_1'], {}, true)).rejects.toThrow(
        /not plannable/,
      );
    });
  });

  // ── Successful planning ────────────────────────────────────────────

  describe('successful planning', () => {
    it('writes solution via addSolution on success', async () => {
      const solution = makeSolution();
      mockParseLlmJson.mockReturnValue(solution);

      await handlePlanTask(['task_1'], {}, true);

      expect(mockAddSolution).toHaveBeenCalledWith(
        mockDb, 'task_1', expect.objectContaining({
          approach: solution.approach,
          files: solution.files,
          subtasks: solution.subtasks,
          estimated_minutes: 60,
        }), 'orion',
      );
    });

    it('auto-binds solution after planning', async () => {
      await handlePlanTask(['task_1'], {}, true);

      expect(mockBindSolution).toHaveBeenCalledWith(
        mockDb, 'task_1', 'sol_test123456',
      );
    });

    it('passes selected tool to executor', async () => {
      await handlePlanTask(['task_1'], { tool: 'codex' }, true);

      expect(mockExecute).toHaveBeenCalledWith(
        expect.objectContaining({ tool: 'codex', mode: 'analysis' }),
        expect.any(Object),
      );
    });

    it('defaults to gemini tool when --tool not specified', async () => {
      await handlePlanTask(['task_1'], {}, true);

      expect(mockExecute).toHaveBeenCalledWith(
        expect.objectContaining({ tool: 'gemini' }),
        expect.any(Object),
      );
    });

    it('outputs JSON result in json mode with solutionId', async () => {
      await handlePlanTask(['task_1'], {}, true);

      expect(mockOutput).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: 'task_1',
          planned: true,
          attempt: 1,
          solutionId: 'sol_test123456',
          solution: expect.any(Object),
        }),
        true,
      );
    });

    it('closes db connection in finally block', async () => {
      await handlePlanTask(['task_1'], {}, true);
      expect(mockDbClose).toHaveBeenCalled();
    });

    it('closes db even when planning throws', async () => {
      mockGetTaskStatus.mockReturnValue(makeEnvelope({ pipeline_stage: 'done' }));

      await expect(handlePlanTask(['task_1'], {}, true)).rejects.toThrow();
      expect(mockDbClose).toHaveBeenCalled();
    });
  });

  // ── Solution validation ────────────────────────────────────────────

  describe('solution validation', () => {
    it('throws when LLM returns unparseable output', async () => {
      mockParseLlmJson.mockReturnValue(null);

      await expect(handlePlanTask(['task_1'], {}, true)).rejects.toThrow(
        /Failed to parse solution/,
      );
    });

    it('throws when LLM returns object without "approach" field', async () => {
      mockParseLlmJson.mockReturnValue({ files: [], subtasks: [] });

      await expect(handlePlanTask(['task_1'], {}, true)).rejects.toThrow(
        /Failed to parse solution/,
      );
    });

    it('normalizes invalid file actions to "modify"', async () => {
      const rawSolution = makeSolution({
        files: [{ path: 'src/test.ts', action: 'invalidAction' }],
      });
      mockParseLlmJson.mockReturnValue(rawSolution);

      await handlePlanTask(['task_1'], {}, true);

      // validateSolution normalizes invalid actions to 'modify'
      expect(mockAddSolution).toHaveBeenCalledWith(
        mockDb, 'task_1',
        expect.objectContaining({
          files: [{ path: 'src/test.ts', action: 'modify' }],
        }), 'orion',
      );
    });

    it('clamps estimated_minutes to 480 max', async () => {
      mockParseLlmJson.mockReturnValue(makeSolution({ estimated_minutes: 9999 }));

      await handlePlanTask(['task_1'], {}, true);

      expect(mockAddSolution).toHaveBeenCalledWith(
        mockDb, 'task_1',
        expect.objectContaining({ estimated_minutes: 480 }), 'orion',
      );
    });

    it('defaults estimated_minutes to 30 when missing', async () => {
      mockParseLlmJson.mockReturnValue(makeSolution({ estimated_minutes: undefined }));

      await handlePlanTask(['task_1'], {}, true);

      expect(mockAddSolution).toHaveBeenCalledWith(
        mockDb, 'task_1',
        expect.objectContaining({ estimated_minutes: 30 }), 'orion',
      );
    });
  });

  // ── Executor failure ───────────────────────────────────────────────

  describe('executor failure', () => {
    it('throws when executor returns success=false', async () => {
      mockExecute.mockResolvedValue(makeExecResult({
        success: false,
        status: 'error',
        exitCode: 1,
        stderr: 'Connection timed out',
      }));

      await expect(handlePlanTask(['task_1'], {}, true)).rejects.toThrow(
        /Planning failed/,
      );
    });

    it('includes tool name and exit code in error message', async () => {
      mockExecute.mockResolvedValue(makeExecResult({
        success: false,
        status: 'error',
        exitCode: 127,
        stderr: 'command not found',
      }));

      await expect(handlePlanTask(['task_1'], { tool: 'codex' }, true)).rejects.toThrow(
        /exit code 127/,
      );
    });
  });

  // ── Failure-aware replanning ───────────────────────────────────────

  describe('failure-aware replanning', () => {
    it('includes prior failed entries in the planning prompt context', async () => {
      const failedActivity = [
        { at: '2026-03-21T00:00:00Z', action: 'failed', by: 'orion', detail: { reason: 'Approach was wrong' } },
      ];
      mockGetTaskStatus.mockReturnValue(makeEnvelope({
        task: {
          id: 'task_1',
          title: 'Fix auth bug',
          status: 'todo',
          priority: 2,
          notes: null,
          tags: [],
          sourcePath: '/test/project',
          activity: failedActivity,
        },
      }));

      await handlePlanTask(['task_1'], {}, true);

      // The execute call should include failure context in its prompt
      const executeCall = mockExecute.mock.calls[0];
      const prompt = executeCall[0].prompt;
      expect(prompt).toContain('Prior Failed Approaches');
      expect(prompt).toContain('Approach was wrong');
    });
  });

  // ── Review flow ────────────────────────────────────────────────────

  describe('review flow', () => {
    it('runs review when --review flag is set', async () => {
      // First call = planning, second call = review
      mockExecute
        .mockResolvedValueOnce(makeExecResult()) // planning
        .mockResolvedValueOnce(makeExecResult()); // review

      const reviewResult = { score: 85, verdict: 'approved', findings: ['Looks good'] };
      mockParseLlmJson
        .mockReturnValueOnce(makeSolution()) // planning solution
        .mockReturnValueOnce(reviewResult);  // review result

      await handlePlanTask(['task_1'], { review: true }, true);

      // Should have called execute twice (plan + review)
      expect(mockExecute).toHaveBeenCalledTimes(2);

      // Should have written solution via addSolution and review via addActivity
      expect(mockAddSolution).toHaveBeenCalledWith(
        mockDb, 'task_1', expect.any(Object), 'orion',
      );
      expect(mockAddActivity).toHaveBeenCalledWith(
        mockDb, 'task_1', 'review', 'orion', expect.objectContaining({
          score: 85,
          verdict: 'approved',
        }),
      );
    });

    it('replans on review rejection (verdict="rejected", attempt < max)', async () => {
      // First plan attempt: succeeds but review rejects
      // Second plan attempt: succeeds with approval
      mockExecute
        .mockResolvedValueOnce(makeExecResult()) // plan attempt 1
        .mockResolvedValueOnce(makeExecResult()) // review attempt 1 (rejects)
        .mockResolvedValueOnce(makeExecResult()) // plan attempt 2
        .mockResolvedValueOnce(makeExecResult()); // review attempt 2 (approves)

      mockParseLlmJson
        .mockReturnValueOnce(makeSolution()) // plan 1 solution
        .mockReturnValueOnce({ score: 30, verdict: 'rejected', findings: ['Missing edge cases'] }) // review 1
        .mockReturnValueOnce(makeSolution({ approach: 'Better approach' })) // plan 2 solution
        .mockReturnValueOnce({ score: 90, verdict: 'approved', findings: ['Much better'] }); // review 2

      await handlePlanTask(['task_1'], { review: true }, true);

      // Should record failure for rejected review
      expect(mockAddActivity).toHaveBeenCalledWith(
        mockDb, 'task_1', 'failed', 'orion',
        expect.objectContaining({ retryable: true }),
      );

      // Should reset status to todo for replanning
      expect(mockUpdateTask).toHaveBeenCalledWith(
        mockDb, 'task_1', { status: 'todo' },
      );

      // The final output should have the second attempt's result
      expect(mockOutput).toHaveBeenCalledWith(
        expect.objectContaining({ attempt: 2 }),
        true,
      );
    });

    it('does not replan when review is approved', async () => {
      mockExecute
        .mockResolvedValueOnce(makeExecResult())
        .mockResolvedValueOnce(makeExecResult());

      mockParseLlmJson
        .mockReturnValueOnce(makeSolution())
        .mockReturnValueOnce({ score: 80, verdict: 'approved', findings: [] });

      await handlePlanTask(['task_1'], { review: true }, true);

      // Only one planning execution (no replan)
      expect(mockExecute).toHaveBeenCalledTimes(2); // plan + review only
    });

    it('defaults review to "concerns" when review parsing fails', async () => {
      mockExecute
        .mockResolvedValueOnce(makeExecResult())
        .mockResolvedValueOnce(makeExecResult({ success: false }));

      mockParseLlmJson.mockReturnValueOnce(makeSolution());

      await handlePlanTask(['task_1'], { review: true }, true);

      expect(mockAddActivity).toHaveBeenCalledWith(
        mockDb, 'task_1', 'review', 'orion',
        expect.objectContaining({
          verdict: 'concerns',
          score: 65,
        }),
      );
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════
// handlePlanTasks (batch mode)
// ═══════════════════════════════════════════════════════════════════════

describe('handlePlanTasks', () => {
  // ── Input validation ───────────────────────────────────────────────

  describe('input validation', () => {
    it('exits with usage error when --project is missing', async () => {
      await expect(handlePlanTasks({}, true)).rejects.toThrow('EXIT_USAGE');
      expect(mockExitWithUsage).toHaveBeenCalledWith(
        'para plan-tasks',
        expect.stringContaining('orion para plan-tasks'),
        true,
      );
    });
  });

  // ── No matching tasks ──────────────────────────────────────────────

  describe('no matching tasks', () => {
    it('outputs message when no tasks match project path', async () => {
      mockListTasks.mockReturnValue({ tasks: [], total: 0 });

      await handlePlanTasks({ project: '/test/project' }, true);

      expect(mockOutput).toHaveBeenCalledWith(
        expect.objectContaining({ planned: 0, message: expect.stringContaining('No matching') }),
        true,
      );
    });

    it('filters tasks by sourcePath prefix', async () => {
      mockListTasks.mockReturnValue({
        tasks: [
          { id: 'task_1', title: 'Task A', sourcePath: '/other/project', projectId: null },
        ],
        total: 1,
      });

      await handlePlanTasks({ project: '/test/project' }, true);

      expect(mockOutput).toHaveBeenCalledWith(
        expect.objectContaining({ planned: 0 }),
        true,
      );
    });
  });

  // ── Batch planning ─────────────────────────────────────────────────

  describe('batch planning', () => {
    it('plans multiple tasks sequentially', async () => {
      mockListTasks.mockReturnValue({
        tasks: [
          { id: 'task_1', title: 'Task A', sourcePath: '/test/project/a', projectId: null },
          { id: 'task_2', title: 'Task B', sourcePath: '/test/project/b', projectId: null },
        ],
        total: 2,
      });

      // Each task gets its own getTaskStatus call
      mockGetTaskStatus
        .mockReturnValueOnce(makeEnvelope({ task: { ...makeEnvelope().task, id: 'task_1', title: 'Task A' } }))
        .mockReturnValueOnce(makeEnvelope({ task: { ...makeEnvelope().task, id: 'task_2', title: 'Task B' } }));

      await handlePlanTasks({ project: '/test/project' }, true);

      // Should call addSolution for each task
      expect(mockAddSolution).toHaveBeenCalledTimes(2);

      // Output should reflect both planned
      expect(mockOutput).toHaveBeenCalledWith(
        expect.objectContaining({ planned: 2, total: 2, failed: 0 }),
        true,
      );
    });

    it('continues on partial failure (records errors)', async () => {
      mockListTasks.mockReturnValue({
        tasks: [
          { id: 'task_1', title: 'Task A', sourcePath: '/test/project/a', projectId: null },
          { id: 'task_2', title: 'Task B', sourcePath: '/test/project/b', projectId: null },
        ],
        total: 2,
      });

      // First task succeeds, second fails
      mockGetTaskStatus
        .mockReturnValueOnce(makeEnvelope())
        .mockReturnValueOnce(makeEnvelope({ pipeline_stage: 'done' })); // Not plannable

      await handlePlanTasks({ project: '/test/project' }, true);

      expect(mockOutput).toHaveBeenCalledWith(
        expect.objectContaining({
          planned: 1,
          failed: 1,
          total: 2,
          errors: expect.arrayContaining([
            expect.objectContaining({ taskId: 'task_2' }),
          ]),
        }),
        true,
      );
    });

    it('matches tasks by projectId when sourcePath does not match', async () => {
      mockListTasks.mockReturnValue({
        tasks: [
          { id: 'task_1', title: 'Task A', sourcePath: '/other/path', projectId: '/test/project' },
        ],
        total: 1,
      });

      await handlePlanTasks({ project: '/test/project' }, true);

      expect(mockAddSolution).toHaveBeenCalledTimes(1);
    });

    it('respects --limit flag', async () => {
      await handlePlanTasks({ project: '/test/project', limit: '5' }, true);

      expect(mockListTasks).toHaveBeenCalledWith(
        mockDb,
        expect.objectContaining({ limit: 5 }),
      );
    });

    it('respects --status flag', async () => {
      mockListTasks.mockReturnValue({ tasks: [], total: 0 });

      await handlePlanTasks({ project: '/test/project', status: 'in_progress' }, true);

      expect(mockListTasks).toHaveBeenCalledWith(
        mockDb,
        expect.objectContaining({ status: 'in_progress' }),
      );
    });
  });
});
