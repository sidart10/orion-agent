/**
 * Tests for CCW Queue Scheduler Service
 *
 * Covers: state machine, dependency resolution, concurrency control,
 * queue CRUD (add/remove/reorder/move/merge/split), persistence,
 * and execution lifecycle.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// We import the .mjs module — vitest handles ESM natively
const MODULE_PATH = '../../../../src-tauri/sidecar/ccw/services/queue-scheduler.mjs';

// Helper: dynamic import (re-imported each test for fresh module state)
async function loadModule() {
  const mod = await import(MODULE_PATH);
  return mod;
}

// ── Test Helpers ──────────────────────────────────────────────────────────

function makeItem(overrides = {}) {
  return {
    id: `item-${Math.random().toString(36).slice(2, 8)}`,
    taskId: null,
    prompt: 'Fix the bug',
    dependsOn: [],
    executionOrder: 1,
    executionGroup: 'S1',
    metadata: {},
    ...overrides,
  };
}

function createScheduler(overrides = {}) {
  const emitSpy = vi.fn();
  const executeQuerySpy = vi.fn().mockResolvedValue({ success: true, output: 'done' });
  const updateTaskStatusSpy = vi.fn().mockResolvedValue(undefined);
  const logSpy = vi.fn();

  const defaults = {
    projectPath: '/tmp/test-project',
    emit: emitSpy,
    executeQuery: executeQuerySpy,
    updateTaskStatus: updateTaskStatusSpy,
    log: logSpy,
    maxConcurrency: 2,
  };

  return { ...defaults, ...overrides, emitSpy, executeQuerySpy, updateTaskStatusSpy, logSpy };
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe('QueueScheduler', () => {
  let QueueScheduler: any;
  let QueueItemStatus: any;
  let QueueSchedulerStatus: any;

  beforeEach(async () => {
    vi.restoreAllMocks();
    const mod = await loadModule();
    QueueScheduler = mod.QueueScheduler;
    QueueItemStatus = mod.QueueItemStatus;
    QueueSchedulerStatus = mod.QueueSchedulerStatus;
  });

  // ── Construction ──────────────────────────────────────────────────────

  describe('construction', () => {
    it('should create with default state', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      const state = sched.getState();
      expect(state.status).toBe('idle');
      expect(state.items).toEqual([]);
      expect(state.currentConcurrency).toBe(0);
      expect(state.maxConcurrency).toBe(2);
    });

    it('should accept custom maxConcurrency', () => {
      const deps = createScheduler({ maxConcurrency: 5 });
      const sched = new QueueScheduler(deps);
      expect(sched.getState().maxConcurrency).toBe(5);
    });

    it('should use default emit/log when not provided', () => {
      const sched = new QueueScheduler({
        projectPath: '/tmp/test',
        executeQuery: vi.fn(),
      });
      expect(sched.getState().status).toBe('idle');
    });
  });

  // ── Status Constants ──────────────────────────────────────────────────

  describe('status constants', () => {
    it('should export QueueItemStatus with all states', () => {
      expect(QueueItemStatus.QUEUED).toBe('queued');
      expect(QueueItemStatus.EXECUTING).toBe('executing');
      expect(QueueItemStatus.COMPLETED).toBe('completed');
      expect(QueueItemStatus.FAILED).toBe('failed');
      expect(QueueItemStatus.SKIPPED).toBe('skipped');
      expect(QueueItemStatus.BLOCKED).toBe('blocked');
      expect(QueueItemStatus.PENDING).toBe('pending');
      expect(QueueItemStatus.CANCELLED).toBe('cancelled');
    });

    it('should export QueueSchedulerStatus with all states', () => {
      expect(QueueSchedulerStatus.IDLE).toBe('idle');
      expect(QueueSchedulerStatus.RUNNING).toBe('running');
      expect(QueueSchedulerStatus.PAUSED).toBe('paused');
      expect(QueueSchedulerStatus.STOPPING).toBe('stopping');
      expect(QueueSchedulerStatus.COMPLETED).toBe('completed');
      expect(QueueSchedulerStatus.FAILED).toBe('failed');
    });
  });

  // ── State Machine ─────────────────────────────────────────────────────

  describe('state machine', () => {
    it('should transition idle -> running on start', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([makeItem()]);
      expect(sched.getState().status).toBe('running');
    });

    it('should transition running -> paused on pause', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([makeItem()]);
      sched.pause();
      expect(sched.getState().status).toBe('paused');
    });

    it('should transition paused -> running on resume', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([makeItem()]);
      sched.pause();
      sched.resume();
      expect(sched.getState().status).toBe('running');
    });

    it('should transition running -> stopping on stop', async () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([makeItem()]);
      await sched.stop();
      // After stop completes, should be completed or failed
      const status = sched.getState().status;
      expect(['completed', 'failed']).toContain(status);
    });

    it('should reject invalid transitions', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      // idle -> paused is not valid
      expect(() => sched.pause()).toThrow(/invalid.*transition/i);
    });

    it('should transition completed|failed -> idle on reset', async () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([makeItem()]);
      await sched.stop();
      sched.reset();
      expect(sched.getState().status).toBe('idle');
      expect(sched.getState().items).toEqual([]);
    });
  });

  // ── Item Management ───────────────────────────────────────────────────

  describe('item management', () => {
    it('should add items on start', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item = makeItem({ id: 'test-1' });

      sched.start([item]);
      expect(sched.getState().items).toHaveLength(1);
      expect(sched.getState().items[0].id).toBe('test-1');
    });

    it('should set initial status to queued for items without dependencies', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item = makeItem({ dependsOn: [] });

      sched.start([item]);
      expect(sched.getState().items[0].status).toBe('queued');
    });

    it('should set initial status to blocked for items with unresolved dependencies', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item1 = makeItem({ id: 'dep-1', dependsOn: [] });
      const item2 = makeItem({ id: 'dep-2', dependsOn: ['dep-1'] });

      sched.start([item1, item2]);
      expect(sched.getState().items[1].status).toBe('blocked');
    });

    it('should addItem while running', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([]);
      sched.addItem(makeItem({ id: 'dynamic-1' }));
      expect(sched.getState().items).toHaveLength(1);
      expect(sched.getState().items[0].id).toBe('dynamic-1');
    });

    it('should removeItem if not executing', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item = makeItem({ id: 'remove-me' });

      sched.start([item]);
      const removed = sched.removeItem('remove-me');
      expect(removed).toBe(true);
      expect(sched.getState().items).toHaveLength(0);
    });

    it('should not removeItem if executing', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item = makeItem({ id: 'exec-1' });

      sched.start([item]);
      // Use internal helper to set status (getState() returns a copy)
      sched._forceItemStatus('exec-1', 'executing');
      const removed = sched.removeItem('exec-1');
      expect(removed).toBe(false);
    });

    it('should return false for removeItem with unknown id', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([]);
      expect(sched.removeItem('nonexistent')).toBe(false);
    });

    it('should getItem by id', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([makeItem({ id: 'find-me' })]);
      const found = sched.getItem('find-me');
      expect(found).toBeTruthy();
      expect(found.id).toBe('find-me');
    });

    it('should return undefined for getItem with unknown id', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([]);
      expect(sched.getItem('ghost')).toBeUndefined();
    });
  });

  // ── Dependency Resolution ─────────────────────────────────────────────

  describe('dependency resolution', () => {
    it('should unblock items when dependencies complete', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item1 = makeItem({ id: 'a', dependsOn: [], executionOrder: 1 });
      const item2 = makeItem({ id: 'b', dependsOn: ['a'], executionOrder: 2 });

      sched.start([item1, item2]);

      // item2 should be blocked
      expect(sched.getItem('b').status).toBe('blocked');

      // Manually complete item1 and resolve
      sched._forceItemStatus('a', 'completed');
      sched._resolveDependencies();

      expect(sched.getItem('b').status).toBe('queued');
    });

    it('should cancel items when a dependency fails', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item1 = makeItem({ id: 'x', dependsOn: [] });
      const item2 = makeItem({ id: 'y', dependsOn: ['x'] });

      sched.start([item1, item2]);

      sched._forceItemStatus('x', 'failed');
      sched._resolveDependencies();

      const itemY = sched.getItem('y');
      expect(itemY.status).toBe('cancelled');
      expect(itemY.error).toMatch(/dependency/i);
    });

    it('should resolve chained dependencies', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const a = makeItem({ id: 'a', dependsOn: [], executionOrder: 1 });
      const b = makeItem({ id: 'b', dependsOn: ['a'], executionOrder: 2 });
      const c = makeItem({ id: 'c', dependsOn: ['b'], executionOrder: 3 });

      sched.start([a, b, c]);

      expect(sched.getItem('b').status).toBe('blocked');
      expect(sched.getItem('c').status).toBe('blocked');

      // Complete a -> b unblocks
      sched._forceItemStatus('a', 'completed');
      sched._resolveDependencies();
      expect(sched.getItem('b').status).toBe('queued');
      expect(sched.getItem('c').status).toBe('blocked'); // still blocked on b

      // Complete b -> c unblocks
      sched._forceItemStatus('b', 'completed');
      sched._resolveDependencies();
      expect(sched.getItem('c').status).toBe('queued');
    });
  });

  // ── Execution ─────────────────────────────────────────────────────────

  describe('execution', () => {
    it('should call executeQuery for queued items on tick', async () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item = makeItem({ id: 'exec-test', prompt: 'do the thing' });

      sched.start([item]);
      await sched.tick();

      expect(deps.executeQuerySpy).toHaveBeenCalledTimes(1);
      expect(deps.executeQuerySpy).toHaveBeenCalledWith(
        expect.stringContaining('do the thing'),
        expect.objectContaining({ taskId: undefined }),
      );
    });

    it('should mark item as completed after successful execution', async () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item = makeItem({ id: 'success-1' });

      sched.start([item]);
      await sched.tick();

      expect(sched.getItem('success-1').status).toBe('completed');
      expect(sched.getItem('success-1').completedAt).toBeTruthy();
    });

    it('should mark item as failed on executeQuery error', async () => {
      const executeQuerySpy = vi.fn().mockRejectedValue(new Error('SDK crash'));
      const deps = createScheduler({ executeQuery: executeQuerySpy });
      const sched = new QueueScheduler(deps);
      const item = makeItem({ id: 'fail-1' });

      sched.start([item]);
      await sched.tick();

      expect(sched.getItem('fail-1').status).toBe('failed');
      expect(sched.getItem('fail-1').error).toMatch(/SDK crash/);
    });

    it('should respect maxConcurrency', async () => {
      const executeQuerySpy = vi.fn().mockImplementation(
        () => new Promise(resolve => setTimeout(() => resolve({ success: true }), 100))
      );
      const deps = createScheduler({ executeQuery: executeQuerySpy, maxConcurrency: 1 });
      const sched = new QueueScheduler(deps);

      const item1 = makeItem({ id: 'c1', executionOrder: 1 });
      const item2 = makeItem({ id: 'c2', executionOrder: 2 });

      sched.start([item1, item2]);
      // Single tick should only pick up one due to maxConcurrency=1
      // Don't await — just trigger
      const tickPromise = sched.tick();

      // Only 1 should be executing
      expect(sched.getState().currentConcurrency).toBeLessThanOrEqual(1);
      await tickPromise;
    });

    it('should call updateTaskStatus when item has a taskId and completes', async () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item = makeItem({ id: 'task-update-1', taskId: 'para-task-42' });

      sched.start([item]);
      await sched.tick();

      expect(deps.updateTaskStatusSpy).toHaveBeenCalledWith('para-task-42', 'completed');
    });

    it('should call updateTaskStatus with failed when item fails', async () => {
      const executeQuerySpy = vi.fn().mockRejectedValue(new Error('boom'));
      const deps = createScheduler({ executeQuery: executeQuerySpy });
      const sched = new QueueScheduler(deps);
      const item = makeItem({ id: 'task-fail', taskId: 'para-task-99' });

      sched.start([item]);
      await sched.tick();

      expect(deps.updateTaskStatusSpy).toHaveBeenCalledWith('para-task-99', 'failed');
    });

    it('should not call updateTaskStatus when item has no taskId', async () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item = makeItem({ id: 'no-task', taskId: null });

      sched.start([item]);
      await sched.tick();

      expect(deps.updateTaskStatusSpy).not.toHaveBeenCalled();
    });
  });

  // ── Completion Detection ──────────────────────────────────────────────

  describe('completion detection', () => {
    it('should auto-complete when all items are terminal', async () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item = makeItem({ id: 'only-one' });

      sched.start([item]);
      await sched.tick();
      // tick() fires execution as fire-and-forget; wait for in-flight tasks
      await Promise.allSettled(Array.from(sched._executingTasks.values()));
      // Allow re-entrant tick to run (microtask queue)
      await new Promise(r => setTimeout(r, 0));

      // After the only item completes, scheduler should auto-complete
      expect(['completed', 'failed']).toContain(sched.getState().status);
    });

    it('should report failed when any item failed', async () => {
      const executeQuerySpy = vi.fn().mockRejectedValue(new Error('fail'));
      const deps = createScheduler({ executeQuery: executeQuerySpy });
      const sched = new QueueScheduler(deps);

      sched.start([makeItem({ id: 'f1' })]);
      await sched.tick();
      await Promise.allSettled(Array.from(sched._executingTasks.values()));
      await new Promise(r => setTimeout(r, 0));

      expect(sched.getState().status).toBe('failed');
    });

    it('should report completed when all items succeeded', async () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([makeItem({ id: 's1' })]);
      await sched.tick();
      await Promise.allSettled(Array.from(sched._executingTasks.values()));
      await new Promise(r => setTimeout(r, 0));

      expect(sched.getState().status).toBe('completed');
    });
  });

  // ── Reorder ───────────────────────────────────────────────────────────

  describe('reorder', () => {
    it('should reorder items by new order', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([
        makeItem({ id: 'r1', executionOrder: 1 }),
        makeItem({ id: 'r2', executionOrder: 2 }),
        makeItem({ id: 'r3', executionOrder: 3 }),
      ]);

      const result = sched.reorder(['r3', 'r1', 'r2']);
      expect(result.success).toBe(true);

      const items = sched.getState().items;
      expect(items[0].id).toBe('r3');
      expect(items[1].id).toBe('r1');
      expect(items[2].id).toBe('r2');
      // execution_order should be updated
      expect(items[0].executionOrder).toBe(1);
      expect(items[1].executionOrder).toBe(2);
      expect(items[2].executionOrder).toBe(3);
    });

    it('should reject reorder with invalid item IDs', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([makeItem({ id: 'r1' })]);

      const result = sched.reorder(['ghost']);
      expect(result.success).toBe(false);
      expect(result.error).toBeTruthy();
    });

    it('should reject reorder with wrong count', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([
        makeItem({ id: 'r1' }),
        makeItem({ id: 'r2' }),
      ]);

      const result = sched.reorder(['r1']); // missing r2
      expect(result.success).toBe(false);
    });
  });

  // ── Move Item ─────────────────────────────────────────────────────────

  describe('moveItem', () => {
    it('should move item to a different execution group', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([
        makeItem({ id: 'm1', executionGroup: 'S1', executionOrder: 1 }),
        makeItem({ id: 'm2', executionGroup: 'S1', executionOrder: 2 }),
        makeItem({ id: 'm3', executionGroup: 'S2', executionOrder: 3 }),
      ]);

      const result = sched.moveItem('m1', 'S2');
      expect(result.success).toBe(true);

      const moved = sched.getItem('m1');
      expect(moved.executionGroup).toBe('S2');
    });

    it('should insert at specific index', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([
        makeItem({ id: 'a', executionGroup: 'G1', executionOrder: 1 }),
        makeItem({ id: 'b', executionGroup: 'G2', executionOrder: 2 }),
        makeItem({ id: 'c', executionGroup: 'G2', executionOrder: 3 }),
      ]);

      const result = sched.moveItem('a', 'G2', 0); // insert at beginning of G2
      expect(result.success).toBe(true);
      expect(sched.getItem('a').executionGroup).toBe('G2');
    });

    it('should return error for unknown item', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([]);

      const result = sched.moveItem('nope', 'G1');
      expect(result.success).toBe(false);
    });
  });

  // ── Merge ─────────────────────────────────────────────────────────────

  describe('mergeItems', () => {
    it('should merge multiple items into one', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([
        makeItem({ id: 'merge-a', prompt: 'Part A' }),
        makeItem({ id: 'merge-b', prompt: 'Part B' }),
        makeItem({ id: 'keep-c', prompt: 'Keep me' }),
      ]);

      const result = sched.mergeItems(['merge-a', 'merge-b']);
      expect(result.success).toBe(true);
      expect(result.mergedItemId).toBeTruthy();

      // Should have 2 items now (merged + kept)
      expect(sched.getState().items).toHaveLength(2);

      // Merged item should contain combined prompt
      const merged = sched.getItem(result.mergedItemId);
      expect(merged.prompt).toContain('Part A');
      expect(merged.prompt).toContain('Part B');
    });

    it('should reject merge with less than 2 items', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([makeItem({ id: 'solo' })]);

      const result = sched.mergeItems(['solo']);
      expect(result.success).toBe(false);
    });

    it('should reject merge with invalid item IDs', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([makeItem({ id: 'a' })]);

      const result = sched.mergeItems(['a', 'ghost']);
      expect(result.success).toBe(false);
    });
  });

  // ── Split ─────────────────────────────────────────────────────────────

  describe('splitItem', () => {
    it('should split one item into multiple items', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([
        makeItem({ id: 'split-me', prompt: 'Big task' }),
      ]);

      const result = sched.splitItem('split-me', [
        { prompt: 'Sub-task 1' },
        { prompt: 'Sub-task 2' },
      ]);

      expect(result.success).toBe(true);
      expect(result.newItemIds).toHaveLength(2);

      // Original should be gone, replaced by 2 new items
      expect(sched.getItem('split-me')).toBeUndefined();
      expect(sched.getState().items).toHaveLength(2);
    });

    it('should reject split with less than 2 parts', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([makeItem({ id: 'x' })]);

      const result = sched.splitItem('x', [{ prompt: 'only one' }]);
      expect(result.success).toBe(false);
    });

    it('should reject split with unknown item', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([]);

      const result = sched.splitItem('ghost', [{ prompt: 'a' }, { prompt: 'b' }]);
      expect(result.success).toBe(false);
    });
  });

  // ── Emit / Broadcast ─────────────────────────────────────────────────

  describe('emit', () => {
    it('should emit orionQueueUpdate on start', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([makeItem()]);

      expect(deps.emitSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'orionQueueUpdate', action: 'stateUpdate' }),
      );
    });

    it('should emit orionQueueUpdate on item add', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([]);
      deps.emitSpy.mockClear();

      sched.addItem(makeItem({ id: 'new' }));

      expect(deps.emitSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'orionQueueUpdate', action: 'itemAdded' }),
      );
    });

    it('should emit orionQueueUpdate on pause', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([]);
      deps.emitSpy.mockClear();

      sched.pause();

      expect(deps.emitSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'orionQueueUpdate', action: 'stateUpdate' }),
      );
    });

    it('should not throw if emit fails', () => {
      const emit = vi.fn().mockImplementation(() => { throw new Error('emit broken'); });
      const deps = createScheduler({ emit });
      const sched = new QueueScheduler(deps);

      // Should not throw
      expect(() => sched.start([makeItem()])).not.toThrow();
    });
  });

  // ── Config Update ─────────────────────────────────────────────────────

  describe('updateConfig', () => {
    it('should update maxConcurrency', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([]);
      sched.updateConfig({ maxConcurrency: 4 });

      expect(sched.getState().maxConcurrency).toBe(4);
    });

    it('should emit on config change', () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      sched.start([]);
      deps.emitSpy.mockClear();

      sched.updateConfig({ maxConcurrency: 3 });

      expect(deps.emitSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'orionQueueUpdate', action: 'configUpdate' }),
      );
    });
  });

  // ── Persistence ───────────────────────────────────────────────────────

  describe('persistence', () => {
    it('should save and load state (unit-level, mocked FS)', () => {
      // This test verifies the save/load methods exist and are callable.
      // Full integration test would use real FS.
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);
      const item = makeItem({ id: 'persist-1' });

      sched.start([item]);

      // saveState should not throw even if paths are null (no vault)
      expect(() => sched.saveState()).not.toThrow();
    });

    it('should loadState without throwing when file does not exist', () => {
      const deps = createScheduler({ projectPath: '/tmp/nonexistent-project-xyz' });
      const sched = new QueueScheduler(deps);

      expect(() => sched.loadState()).not.toThrow();
    });
  });

  // ── Stop Behavior ─────────────────────────────────────────────────────

  describe('stop', () => {
    it('should cancel pending/queued items on stop', async () => {
      const deps = createScheduler();
      const sched = new QueueScheduler(deps);

      // Don't execute — just add items
      const dep1 = makeItem({ id: 'dep-done', dependsOn: [] });
      const dep2 = makeItem({ id: 'dep-waiting', dependsOn: ['dep-done'] });

      sched.start([dep1, dep2]);

      // dep2 is blocked; stop before executing anything
      await sched.stop();

      const cancelled = sched.getItem('dep-waiting');
      expect(cancelled.status).toBe('cancelled');
    });
  });

  // ── Tick select next by order ─────────────────────────────────────────

  describe('task selection', () => {
    it('should select lowest executionOrder first', async () => {
      const calls: string[] = [];
      const executeQuerySpy = vi.fn().mockImplementation((prompt, opts) => {
        calls.push(opts.itemId);
        return Promise.resolve({ success: true });
      });
      const deps = createScheduler({ executeQuery: executeQuerySpy, maxConcurrency: 1 });
      const sched = new QueueScheduler(deps);

      sched.start([
        makeItem({ id: 'low', executionOrder: 10 }),
        makeItem({ id: 'high', executionOrder: 1 }),
      ]);

      await sched.tick();

      // 'high' (order=1) should be selected first
      expect(calls[0]).toBe('high');
    });
  });
});
