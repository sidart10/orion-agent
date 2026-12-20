/**
 * Loop Manager Emit Tests (F-003b IMPL-003; legacy dual-emit removed 2026-06-11)
 *
 * Verifies the canonical emit contract in
 * `loop-manager.mjs::_emitLoopUpdate(payload)`:
 *
 *   1. Exactly ONE `orionLoopUpdate` event per helper call.
 *   2. ctx propagation — the event carries id + payload (verified across
 *      all 3 action values: LOOP_STATE_UPDATE, LOOP_COMPLETED,
 *      LOOP_STEP_COMPLETED).
 *
 * History: this file previously asserted the F-003b 30-day dual-emit window
 * (legacy ccw-tagged second emit gated on ORION_IPC_LEGACY_CCW_UPDATES).
 * That window closed and the legacy branch + constructor flag were deleted
 * (F-003b R3 cleanup) — only canonical-path coverage remains. The file name
 * is historical.
 */

import { describe, expect, it } from 'vitest';

interface IpcPayload {
  type: string;
  id?: string;
  [k: string]: unknown;
}

function captureEmits(): { emit: (p: IpcPayload) => void; emitted: IpcPayload[] } {
  const emitted: IpcPayload[] = [];
  return { emit: (p: IpcPayload) => emitted.push(p), emitted };
}

async function importLoopManager() {
  const mod = await import(
    '../../../../../src-tauri/sidecar/ccw/tools/loop-manager.mjs'
  );
  return mod.LoopManager as unknown as new (deps: Record<string, unknown>) => {
    _emitLoopUpdate(payload: Record<string, unknown>): void;
  };
}

describe('loop-manager emit (F-003b, canonical-only)', () => {
  describe('_emitLoopUpdate — canonical single emit', () => {
    it('emits one orionLoopUpdate for LOOP_STATE_UPDATE action', async () => {
      const LoopManager = await importLoopManager();
      const { emit, emitted } = captureEmits();
      const instance = new LoopManager({
        projectPath: '/tmp/proj',
        emit,
        executeQuery: async () => ({}),
        getRequestId: () => 'req-loop-1',
      });

      instance._emitLoopUpdate({
        action: 'LOOP_STATE_UPDATE',
        loopId: 'L1',
        status: 'running',
        currentIteration: 2,
        currentCliStep: 0,
        updatedAt: '2026-05-21T00:00:00Z',
      });

      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
        type: 'orionLoopUpdate',
        id: 'req-loop-1',
        action: 'LOOP_STATE_UPDATE',
        loopId: 'L1',
        status: 'running',
        currentIteration: 2,
      });
    });

    it('emits one orionLoopUpdate for LOOP_COMPLETED action', async () => {
      const LoopManager = await importLoopManager();
      const { emit, emitted } = captureEmits();
      const instance = new LoopManager({
        projectPath: '/tmp/proj',
        emit,
        executeQuery: async () => ({}),
        getRequestId: () => 'req-loop-2',
      });

      instance._emitLoopUpdate({
        action: 'LOOP_COMPLETED',
        loopId: 'L2',
        finalStatus: 'completed',
        totalIterations: 5,
        reason: undefined,
      });

      expect(emitted).toHaveLength(1);
      expect(emitted[0].type).toBe('orionLoopUpdate');
      expect(emitted[0].action).toBe('LOOP_COMPLETED');
    });

    it('emits one orionLoopUpdate for LOOP_STEP_COMPLETED action', async () => {
      const LoopManager = await importLoopManager();
      const { emit, emitted } = captureEmits();
      const instance = new LoopManager({
        projectPath: '/tmp/proj',
        emit,
        executeQuery: async () => ({}),
        getRequestId: () => 'req-loop-3',
      });

      instance._emitLoopUpdate({
        action: 'LOOP_STEP_COMPLETED',
        loopId: 'L3',
        iteration: 1,
        stepIndex: 0,
        exitCode: 0,
      });

      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
        type: 'orionLoopUpdate',
        id: 'req-loop-3',
        action: 'LOOP_STEP_COMPLETED',
        loopId: 'L3',
      });
    });
  });

  describe('single-fire invariant — one call → exactly 1 orion emit', () => {
    it('a single payload never produces 2 emits', async () => {
      const LoopManager = await importLoopManager();
      const { emit, emitted } = captureEmits();
      const instance = new LoopManager({
        projectPath: '/tmp/proj',
        emit,
        executeQuery: async () => ({}),
        getRequestId: () => 'req-r6',
      });

      instance._emitLoopUpdate({ action: 'LOOP_STATE_UPDATE', loopId: 'L-r6', status: 'running' });

      const orionCount = emitted.filter((e) => e.type === 'orionLoopUpdate').length;
      expect(orionCount).toBe(1);
      expect(emitted).toHaveLength(1);
    });
  });
});
