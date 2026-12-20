/**
 * Tests for PLAN-hook-sdk-alignment.md Phase 4
 *
 * Phase 4: Add missing try/catch to project-detect-hook.mjs.
 *
 * Phases 1, 3 and 7 were removed with their modules: Phase 1 with
 * query/message-processor.mjs (Spec 9 Task 12), Phases 3 and 7 with the
 * orphaned hooks/lifecycle-hooks.mjs (its behaviour lives in
 * engine/pi-hooks.mjs and engine/pi-session-host.mjs).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Phase 4: project-detect-hook try/catch
// ---------------------------------------------------------------------------

describe('Phase 4: project-detect-hook error handling', () => {
  let createProjectDetectHook: typeof import('../../../src-tauri/sidecar/hooks/project-detect-hook.mjs').createProjectDetectHook;

  beforeEach(async () => {
    vi.resetModules();

    // Mock the paths module
    vi.doMock('../../../src-tauri/sidecar/lib/paths.mjs', () => ({
      getOrionHome: () => '/mock/orion',
    }));

    vi.doMock('fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof import('fs/promises')>();
      return {
        ...actual,
        access: vi.fn().mockResolvedValue(undefined),
      };
    });

    const mod = await import('../../../src-tauri/sidecar/hooks/project-detect-hook.mjs');
    createProjectDetectHook = mod.createProjectDetectHook;
  });

  it('returns {} and logs error when emitFn throws', async () => {
    const throwingEmit = vi.fn().mockImplementation(() => {
      throw new Error('IPC channel closed');
    });
    const logFn = vi.fn();

    const hook = createProjectDetectHook(
      throwingEmit,
      logFn,
      () => 'req-1',
      () => 'conv-1',
    );

    const result = await hook.hooks[0](
      {
        tool_name: 'Write',
        tool_input: { file_path: '/mock/orion/Projects/my-project/_meta.yaml' },
      },
      { result: 'success' },
    );

    expect(result).toEqual({});
    expect(logFn).toHaveBeenCalledWith(
      expect.stringContaining('[PROJECT-DETECT]')
    );
    expect(logFn).toHaveBeenCalledWith(
      expect.stringContaining('IPC channel closed')
    );
  });

  it('returns {} normally when no error occurs and path does not match', async () => {
    const emitFn = vi.fn();
    const logFn = vi.fn();

    const hook = createProjectDetectHook(emitFn, logFn, () => 'req-1', () => 'conv-1');

    const result = await hook.hooks[0](
      {
        tool_name: 'Read',
        tool_input: { file_path: '/some/other/path.ts' },
      },
      { result: 'success' },
    );

    expect(result).toEqual({});
  });
});
