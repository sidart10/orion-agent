/**
 * Flow Executor Emit Tests (F-003b IMPL-003; legacy dual-emit removed 2026-06-11)
 *
 * Verifies the canonical emit contract in
 * `flow-executor.mjs::_emitFlowUpdate(payload)`:
 *
 *   1. Exactly ONE `orionFlowUpdate` event per helper call.
 *   2. ctx propagation — the event carries the requestId (`id`) + all
 *      payload fields.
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

async function importFlowExecutor() {
  const mod = await import(
    '../../../../../src-tauri/sidecar/ccw/services/flow-executor.mjs'
  );
  return mod.FlowExecutor as new (deps: Record<string, unknown>) => {
    _emitFlowUpdate(payload: Record<string, unknown>): void;
  };
}

describe('flow-executor emit (F-003b, canonical-only)', () => {
  describe('_emitFlowUpdate — canonical single emit', () => {
    it('emits exactly one orionFlowUpdate with id + payload fields', async () => {
      const FlowExecutor = await importFlowExecutor();
      const { emit, emitted } = captureEmits();
      const instance = new FlowExecutor({
        projectPath: '/tmp/proj',
        emit,
        executeQuery: async () => ({}),
        getRequestId: () => 'req-flow-1',
      });

      instance._emitFlowUpdate({
        executionId: 'exec-1',
        flowId: 'flow-1',
        status: 'running',
        currentNodeId: 'n1',
        nodeStates: { n1: 'running' },
        timestamp: '2026-05-21T00:00:00Z',
      });

      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
        type: 'orionFlowUpdate',
        id: 'req-flow-1',
        executionId: 'exec-1',
        flowId: 'flow-1',
        status: 'running',
        currentNodeId: 'n1',
        nodeStates: { n1: 'running' },
        timestamp: '2026-05-21T00:00:00Z',
      });
    });

    it('carries the log-action payload shape (action: "log")', async () => {
      const FlowExecutor = await importFlowExecutor();
      const { emit, emitted } = captureEmits();
      const instance = new FlowExecutor({
        projectPath: '/tmp/proj',
        emit,
        executeQuery: async () => ({}),
        getRequestId: () => 'req-cross-check',
      });

      instance._emitFlowUpdate({
        action: 'log',
        executionId: 'e-x',
        log: { level: 'info', message: 'hi' },
      });

      expect(emitted).toHaveLength(1);
      expect(emitted[0].id).toBe('req-cross-check');
      expect(emitted[0].executionId).toBe('e-x');
      expect(emitted[0].action).toBe('log');
    });
  });

  describe('single-fire invariant — one call → exactly 1 orion emit', () => {
    it('a single payload never produces 2 emits', async () => {
      const FlowExecutor = await importFlowExecutor();
      const { emit, emitted } = captureEmits();
      const instance = new FlowExecutor({
        projectPath: '/tmp/proj',
        emit,
        executeQuery: async () => ({}),
        getRequestId: () => 'req-r6',
      });

      instance._emitFlowUpdate({ executionId: 'e-r6', flowId: 'f-r6', status: 'running' });

      const orionCount = emitted.filter((e) => e.type === 'orionFlowUpdate').length;
      expect(orionCount).toBe(1);
      expect(emitted).toHaveLength(1);
    });
  });
});
