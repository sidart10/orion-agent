/**
 * Queue Scheduler Emit Tests (F-003b IMPL-003; legacy dual-emit removed 2026-06-11)
 *
 * Verifies the canonical emit contract in
 * `queue-scheduler.mjs::_broadcast(payload)`:
 *
 *   1. Exactly ONE `orionQueueUpdate` event per helper call.
 *   2. ctx propagation — every event carries the requestId (`id`) + the
 *      payload fields (exercised both directly and via public addItem /
 *      removeItem call sites).
 *
 * History: this file previously asserted the F-003b 30-day dual-emit window
 * (legacy ccw-tagged second emit gated on ORION_IPC_LEGACY_CCW_UPDATES,
 * plus the F.L2 misuse warn). That window closed and the legacy branch +
 * constructor flag + type parameter were deleted (F-003b R3 cleanup) — only
 * canonical-path coverage remains. The file name is historical.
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

async function importQueueScheduler() {
  const mod = await import(
    '../../../../../src-tauri/sidecar/ccw/services/queue-scheduler.mjs'
  );
  return mod.QueueScheduler as unknown as new (deps: Record<string, unknown>) => {
    _broadcast(payload: Record<string, unknown>): void;
    addItem(item: Record<string, unknown>): Record<string, unknown>;
    removeItem(itemId: string): boolean;
  };
}

describe('queue-scheduler emit (F-003b, canonical-only)', () => {
  describe('_broadcast — canonical single emit', () => {
    it('emits exactly one orionQueueUpdate with id + payload fields', async () => {
      const QueueScheduler = await importQueueScheduler();
      const { emit, emitted } = captureEmits();
      const instance = new QueueScheduler({
        projectPath: '/tmp/proj',
        emit,
        executeQuery: async () => ({}),
        getRequestId: () => 'req-q-1',
      });

      instance._broadcast({
        action: 'itemAdded',
        item: { id: 'i1', status: 'queued' },
        timestamp: '2026-05-21T00:00:00Z',
      });

      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
        type: 'orionQueueUpdate',
        id: 'req-q-1',
        action: 'itemAdded',
      });
    });
  });

  describe('ctx propagation — public addItem() / removeItem() flow through _broadcast', () => {
    it('addItem and removeItem each produce one canonical event', async () => {
      const QueueScheduler = await importQueueScheduler();
      const { emit, emitted } = captureEmits();
      const instance = new QueueScheduler({
        projectPath: '/tmp/proj',
        emit,
        executeQuery: async () => ({}),
        getRequestId: () => 'req-public',
      });

      instance.addItem({ id: 'i1', taskId: 't1' });
      instance.removeItem('i1');

      // Each public call → one canonical emit. 2 calls = 2 events.
      expect(emitted).toHaveLength(2);
      expect(emitted[0]).toMatchObject({ type: 'orionQueueUpdate', action: 'itemAdded' });
      expect(emitted[1]).toMatchObject({ type: 'orionQueueUpdate', action: 'itemRemoved' });
      // Every event has the same id.
      expect(emitted.every((e) => e.id === 'req-public')).toBe(true);
    });
  });

  describe('single-fire invariant — one call → exactly 1 orion emit', () => {
    it('same payload never produces 2 orion emits', async () => {
      const QueueScheduler = await importQueueScheduler();
      const { emit, emitted } = captureEmits();
      const instance = new QueueScheduler({
        projectPath: '/tmp/proj',
        emit,
        executeQuery: async () => ({}),
        getRequestId: () => 'req-r6',
      });

      instance._broadcast({ action: 'itemAdded', item: { id: 'i-r6' } });

      const orionCount = emitted.filter((e) => e.type === 'orionQueueUpdate').length;
      expect(orionCount).toBe(1);
      expect(emitted).toHaveLength(1);
    });
  });
});
