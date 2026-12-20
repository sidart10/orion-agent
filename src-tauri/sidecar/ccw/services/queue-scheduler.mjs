/**
 * CCW Queue Scheduler Service
 *
 * Task queue with dependency resolution, concurrency control, state machine,
 * and queue management CRUD (add/remove/reorder/move/merge/split).
 *
 * Ported from CCW:
 *   - ccw/src/core/services/queue-scheduler-service.ts (691 LOC)
 *   - ccw/src/core/routes/issue-routes.ts (queue CRUD ~400 LOC)
 *
 * Key adaptations:
 *   - PTY session pool replaced with injected executeQuery callback
 *   - WebSocket broadcasts replaced with emit() callback
 *   - chalk replaced with plain log()
 *   - File persistence via vault-aware getCcwProjectPaths
 *   - Issue -> ParaTask mapping via updateTaskStatus callback
 */

import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { getCcwProjectPaths, getCcwProjectPathsForRead, ensureCcwDir } from '../config/paths.mjs';

// ── Queue Item Status ────────────────────────────────────────────────────

/**
 * Status lifecycle for a single queue item.
 *
 * Transitions:
 *   pending -> queued (no deps or all deps resolved at start)
 *   pending -> blocked (has unresolved depends_on)
 *   blocked -> queued (all depends_on completed)
 *   blocked -> cancelled (a dependency failed)
 *   queued -> executing (selected by scheduler tick)
 *   executing -> completed (executeQuery success)
 *   executing -> failed (executeQuery error)
 *   any -> cancelled (stop or dependency failure)
 *   any -> skipped (user skip)
 */
export const QueueItemStatus = {
  PENDING: 'pending',
  QUEUED: 'queued',
  EXECUTING: 'executing',
  COMPLETED: 'completed',
  FAILED: 'failed',
  SKIPPED: 'skipped',
  BLOCKED: 'blocked',
  CANCELLED: 'cancelled',
};

// ── Scheduler Status ─────────────────────────────────────────────────────

/**
 * Status of the scheduler state machine.
 *
 * Transitions:
 *   idle -> running (start)
 *   running -> paused (pause)
 *   running -> stopping (stop requested)
 *   paused -> running (resume)
 *   paused -> stopping (stop from paused)
 *   stopping -> completed (all done, no failures)
 *   stopping -> failed (at least one failure)
 *   completed -> idle (reset)
 *   failed -> idle (reset)
 */
export const QueueSchedulerStatus = {
  IDLE: 'idle',
  RUNNING: 'running',
  PAUSED: 'paused',
  STOPPING: 'stopping',
  COMPLETED: 'completed',
  FAILED: 'failed',
};

// ── Valid state transitions ──────────────────────────────────────────────

const VALID_TRANSITIONS = {
  idle:      new Set(['running']),
  running:   new Set(['paused', 'stopping']),
  paused:    new Set(['running', 'stopping']),
  stopping:  new Set(['completed', 'failed']),
  completed: new Set(['idle']),
  failed:    new Set(['idle']),
};

// ── Terminal statuses (for completion checks) ────────────────────────────

const TERMINAL_STATUSES = new Set([
  QueueItemStatus.COMPLETED,
  QueueItemStatus.FAILED,
  QueueItemStatus.CANCELLED,
  QueueItemStatus.SKIPPED,
]);

// ── ID generation ────────────────────────────────────────────────────────

let _idCounter = 0;

/**
 * Generate a unique queue item ID.
 * @returns {string}
 */
function generateItemId() {
  _idCounter++;
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return `qi-${ts}-${rand}-${_idCounter}`;
}

// ── QueueScheduler ───────────────────────────────────────────────────────

export class QueueScheduler {
  /**
   * @param {object} deps
   * @param {string} deps.projectPath - Absolute path to the user's project
   * @param {Function} [deps.emit] - (eventObject) => void
   * @param {Function} deps.executeQuery - async (prompt, options) => result
   * @param {Function} [deps.updateTaskStatus] - async (taskId, status) => void
   * @param {Function} [deps.log] - (...args) => void
   * @param {number} [deps.maxConcurrency=2]
   */
  constructor({
    projectPath,
    emit,
    executeQuery,
    updateTaskStatus,
    log,
    maxConcurrency,
    getRequestId,
  }) {
    this.projectPath = projectPath;
    this._emit = emit || (() => {});
    this.executeQuery = executeQuery;
    this.updateTaskStatus = updateTaskStatus || (() => Promise.resolve());
    this.log = log || console.log;
    this._getRequestId = getRequestId || (() => 'unknown');

    /** @type {{ status: string, items: Array, maxConcurrency: number, currentConcurrency: number, lastActivityAt: string, error?: string }} */
    this.state = {
      status: QueueSchedulerStatus.IDLE,
      items: [],
      maxConcurrency: maxConcurrency || 2,
      currentConcurrency: 0,
      lastActivityAt: new Date().toISOString(),
      error: undefined,
    };

    /** @type {Map<string, Promise<void>>} In-flight execution promises by item id */
    this._executingTasks = new Map();

    /** @type {boolean} Guard against re-entrant tick calls */
    this._processingLock = false;
  }

  // ════════════════════════════════════════════════════════════════════════
  // Public API — State Machine
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Start the scheduler with an initial set of items.
   * Transitions: idle -> running.
   *
   * @param {Array<object>} items - Initial queue items
   */
  start(items) {
    this._validateTransition('running');
    this.state.status = QueueSchedulerStatus.RUNNING;
    this.state.error = undefined;
    this._touchActivity();

    for (const item of items) {
      const status = this._resolveInitialStatus(item, items);
      this.state.items.push({
        ...item,
        status,
        createdAt: item.createdAt || new Date().toISOString(),
      });
    }

    this._broadcastStateUpdate();
  }

  /**
   * Pause the scheduler. Running tasks continue but no new tasks start.
   * Transitions: running -> paused.
   */
  pause() {
    this._validateTransition('paused');
    this.state.status = QueueSchedulerStatus.PAUSED;
    this._touchActivity();
    this._broadcastStateUpdate();
  }

  /**
   * Resume from paused state.
   * Transitions: paused -> running.
   */
  resume() {
    this._validateTransition('running');
    this.state.status = QueueSchedulerStatus.RUNNING;
    this._touchActivity();
    this._broadcastStateUpdate();
  }

  /**
   * Stop the scheduler gracefully. Waits for executing tasks, then transitions
   * to completed or failed. Cancels any remaining queued/blocked/pending items.
   * Transitions: running|paused -> stopping -> completed|failed.
   */
  async stop() {
    this._validateTransition('stopping');
    this.state.status = QueueSchedulerStatus.STOPPING;
    this._touchActivity();
    this._broadcastStateUpdate();

    // Wait for in-flight executions
    if (this._executingTasks.size > 0) {
      await Promise.allSettled(Array.from(this._executingTasks.values()));
    }

    // Cancel remaining non-terminal items
    for (const item of this.state.items) {
      if (!TERMINAL_STATUSES.has(item.status)) {
        item.status = QueueItemStatus.CANCELLED;
        item.completedAt = new Date().toISOString();
      }
    }

    // Determine final status
    const hasFailures = this.state.items.some(i => i.status === QueueItemStatus.FAILED);
    this.state.status = hasFailures ? QueueSchedulerStatus.FAILED : QueueSchedulerStatus.COMPLETED;
    this._touchActivity();
    this._broadcastStateUpdate();
  }

  /**
   * Reset the scheduler back to idle, clearing all items.
   * Transitions: completed|failed -> idle.
   */
  reset() {
    this._validateTransition('idle');
    this.state.status = QueueSchedulerStatus.IDLE;
    this.state.items = [];
    this.state.currentConcurrency = 0;
    this.state.error = undefined;
    this._executingTasks.clear();
    this._touchActivity();
    this._broadcastStateUpdate();
  }

  // ════════════════════════════════════════════════════════════════════════
  // Public API — Item Management
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Add a single item to the queue.
   *
   * @param {object} item
   */
  addItem(item) {
    const status = this._resolveInitialStatus(item, this.state.items);
    const newItem = {
      ...item,
      status,
      createdAt: item.createdAt || new Date().toISOString(),
    };
    this.state.items.push(newItem);
    this._touchActivity();

    this._broadcast({
      action: 'itemAdded',
      item: { ...newItem },
      timestamp: new Date().toISOString(),
    });

    return { ...newItem };
  }

  /**
   * Remove an item from the queue. Cannot remove executing items.
   *
   * @param {string} itemId
   * @returns {boolean} true if removed
   */
  removeItem(itemId) {
    const idx = this.state.items.findIndex(i => i.id === itemId);
    if (idx === -1) return false;

    const item = this.state.items[idx];
    if (item.status === QueueItemStatus.EXECUTING) return false;

    this.state.items.splice(idx, 1);
    this._touchActivity();

    this._broadcast({
      action: 'itemRemoved',
      itemId,
      timestamp: new Date().toISOString(),
    });

    return true;
  }

  /**
   * Get a specific item by id.
   *
   * @param {string} itemId
   * @returns {object|undefined}
   */
  getItem(itemId) {
    return this.state.items.find(i => i.id === itemId);
  }

  /**
   * Get a snapshot of the current scheduler state.
   *
   * @returns {object}
   */
  getState() {
    return {
      status: this.state.status,
      items: this.state.items.map(i => ({ ...i })),
      maxConcurrency: this.state.maxConcurrency,
      currentConcurrency: this.state.currentConcurrency,
      lastActivityAt: this.state.lastActivityAt,
      error: this.state.error,
    };
  }

  /**
   * Update scheduler configuration at runtime.
   *
   * @param {object} partial - { maxConcurrency?: number }
   */
  updateConfig(partial) {
    if (partial.maxConcurrency !== undefined) {
      this.state.maxConcurrency = partial.maxConcurrency;
    }
    this._touchActivity();

    this._broadcast({
      action: 'configUpdate',
      config: { maxConcurrency: this.state.maxConcurrency },
      timestamp: new Date().toISOString(),
    });
  }

  // ════════════════════════════════════════════════════════════════════════
  // Public API — Queue CRUD (from issue-routes.ts)
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Reorder all items by a new ordered list of IDs.
   * Items get sequential executionOrder values (1, 2, 3, ...).
   *
   * @param {string[]} newOrder - Array of item IDs in desired order
   * @returns {{ success: boolean, error?: string }}
   */
  reorder(newOrder) {
    if (!Array.isArray(newOrder)) {
      return { success: false, error: 'newOrder must be an array' };
    }

    const currentIds = new Set(this.state.items.map(i => i.id));

    // Validate: newOrder must have same count as current items
    if (newOrder.length !== this.state.items.length) {
      return { success: false, error: `newOrder has ${newOrder.length} items, expected ${this.state.items.length}` };
    }

    // Validate: all IDs must exist
    for (const id of newOrder) {
      if (!currentIds.has(id)) {
        return { success: false, error: `Unknown item ID: ${id}` };
      }
    }

    // Validate: no duplicates
    if (new Set(newOrder).size !== newOrder.length) {
      return { success: false, error: 'newOrder contains duplicate IDs' };
    }

    // Build lookup and reorder
    const itemMap = new Map(this.state.items.map(i => [i.id, i]));
    this.state.items = newOrder.map((id, idx) => {
      const item = itemMap.get(id);
      item.executionOrder = idx + 1;
      return item;
    });

    this._touchActivity();
    this._broadcastStateUpdate();

    return { success: true };
  }

  /**
   * Move an item to a different execution group, optionally inserting at a specific index.
   *
   * @param {string} itemId
   * @param {string} toGroupId - Target execution group
   * @param {number} [toIndex] - Optional insertion index within the target group
   * @returns {{ success: boolean, error?: string }}
   */
  moveItem(itemId, toGroupId, toIndex) {
    const item = this.state.items.find(i => i.id === itemId);
    if (!item) {
      return { success: false, error: `Item ${itemId} not found` };
    }

    const fromGroupId = item.executionGroup || 'ungrouped';

    // Build per-group ordered lists
    const groupToIds = new Map();
    const sorted = [...this.state.items].sort(
      (a, b) => (a.executionOrder || 0) - (b.executionOrder || 0)
    );

    for (const it of sorted) {
      const gid = it.executionGroup || 'ungrouped';
      if (!groupToIds.has(gid)) groupToIds.set(gid, []);
      groupToIds.get(gid).push(it.id);
    }

    // Remove from old group
    const fromList = groupToIds.get(fromGroupId) || [];
    groupToIds.set(fromGroupId, fromList.filter(id => id !== itemId));

    // Insert into target group
    const targetList = groupToIds.get(toGroupId) || [];
    const insertAt = typeof toIndex === 'number'
      ? Math.max(0, Math.min(targetList.length, toIndex))
      : targetList.length;
    const nextTarget = [...targetList];
    nextTarget.splice(insertAt, 0, itemId);
    groupToIds.set(toGroupId, nextTarget);

    // Update the item's group
    item.executionGroup = toGroupId;

    // Rebuild items array in group order
    const itemMap = new Map(this.state.items.map(i => [i.id, i]));
    const groupIds = Array.from(groupToIds.keys()).sort((a, b) => {
      const aNum = parseInt((a.match(/\d+/) || ['999'])[0]);
      const bNum = parseInt((b.match(/\d+/) || ['999'])[0]);
      if (aNum !== bNum) return aNum - bNum;
      return a.localeCompare(b);
    });

    const nextItems = [];
    const seen = new Set();
    for (const gid of groupIds) {
      const ids = groupToIds.get(gid) || [];
      for (const id of ids) {
        const it = itemMap.get(id);
        if (!it || seen.has(id)) continue;
        seen.add(id);
        nextItems.push(it);
      }
    }

    // Append any orphaned items
    for (const it of this.state.items) {
      if (!seen.has(it.id)) {
        nextItems.push(it);
      }
    }

    // Re-index execution orders
    nextItems.forEach((it, idx) => { it.executionOrder = idx + 1; });
    this.state.items = nextItems;

    this._touchActivity();
    this._broadcastStateUpdate();

    return { success: true, fromGroupId, toGroupId };
  }

  /**
   * Merge multiple items into a single item. The merged item gets a combined
   * prompt and inherits the first item's metadata.
   *
   * @param {string[]} itemIds - IDs of items to merge (minimum 2)
   * @returns {{ success: boolean, mergedItemId?: string, error?: string }}
   */
  mergeItems(itemIds) {
    if (!Array.isArray(itemIds) || itemIds.length < 2) {
      return { success: false, error: 'At least 2 item IDs required for merge' };
    }

    // Validate all IDs exist
    const items = [];
    for (const id of itemIds) {
      const item = this.state.items.find(i => i.id === id);
      if (!item) {
        return { success: false, error: `Item ${id} not found` };
      }
      items.push(item);
    }

    // Build merged item from the first item as base
    const base = items[0];
    const mergedId = generateItemId();
    const mergedPrompt = items.map(i => i.prompt).join('\n\n---\n\n');

    const mergedItem = {
      ...base,
      id: mergedId,
      prompt: mergedPrompt,
      status: QueueItemStatus.QUEUED,
      executionOrder: base.executionOrder,
      createdAt: new Date().toISOString(),
      startedAt: undefined,
      completedAt: undefined,
      error: undefined,
      output: undefined,
      // Merge dependencies from all source items (deduplicated, excluding merged items themselves)
      dependsOn: [...new Set(
        items.flatMap(i => i.dependsOn || []).filter(depId => !itemIds.includes(depId))
      )],
      metadata: {
        ...base.metadata,
        mergedFrom: itemIds,
      },
    };

    // Remove source items
    const idsToRemove = new Set(itemIds);
    this.state.items = this.state.items.filter(i => !idsToRemove.has(i.id));

    // Insert merged item at the position of the first source item
    const insertIdx = Math.min(
      base.executionOrder - 1,
      this.state.items.length
    );
    this.state.items.splice(Math.max(0, insertIdx), 0, mergedItem);

    // Re-index execution orders
    this.state.items.forEach((it, idx) => { it.executionOrder = idx + 1; });

    // Update dependencies in other items pointing to merged items
    for (const item of this.state.items) {
      if (item.dependsOn && item.dependsOn.length > 0) {
        item.dependsOn = item.dependsOn.map(depId =>
          idsToRemove.has(depId) ? mergedId : depId
        );
        // Deduplicate
        item.dependsOn = [...new Set(item.dependsOn)];
      }
    }

    this._touchActivity();
    this._broadcastStateUpdate();

    return { success: true, mergedItemId: mergedId };
  }

  /**
   * Split a single item into multiple new items.
   *
   * @param {string} itemId - ID of the item to split
   * @param {Array<{ prompt: string, metadata?: object }>} parts - New sub-items
   * @returns {{ success: boolean, newItemIds?: string[], error?: string }}
   */
  splitItem(itemId, parts) {
    if (!Array.isArray(parts) || parts.length < 2) {
      return { success: false, error: 'At least 2 parts required for split' };
    }

    const itemIdx = this.state.items.findIndex(i => i.id === itemId);
    if (itemIdx === -1) {
      return { success: false, error: `Item ${itemId} not found` };
    }

    const original = this.state.items[itemIdx];
    const newItemIds = [];

    // Create new items from parts
    const newItems = parts.map((part, idx) => {
      const newId = generateItemId();
      newItemIds.push(newId);

      return {
        ...original,
        id: newId,
        prompt: part.prompt,
        status: QueueItemStatus.QUEUED,
        executionOrder: original.executionOrder + idx,
        createdAt: new Date().toISOString(),
        startedAt: undefined,
        completedAt: undefined,
        error: undefined,
        output: undefined,
        metadata: {
          ...original.metadata,
          ...part.metadata,
          splitFrom: itemId,
          splitIndex: idx,
        },
        // First part inherits original dependencies; subsequent parts depend on previous
        dependsOn: idx === 0
          ? [...(original.dependsOn || [])]
          : [newItemIds[idx - 1]],
      };
    });

    // Replace original with new items
    this.state.items.splice(itemIdx, 1, ...newItems);

    // Update dependencies in other items pointing to the original
    for (const item of this.state.items) {
      if (item.dependsOn && item.dependsOn.includes(itemId)) {
        // Replace with last new item (all parts must complete)
        item.dependsOn = item.dependsOn.map(depId =>
          depId === itemId ? newItemIds[newItemIds.length - 1] : depId
        );
      }
    }

    // Re-index execution orders
    this.state.items.forEach((it, idx) => { it.executionOrder = idx + 1; });

    this._touchActivity();
    this._broadcastStateUpdate();

    return { success: true, newItemIds };
  }

  // ════════════════════════════════════════════════════════════════════════
  // Core Scheduling Loop
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Main scheduler tick. Resolves dependencies, selects ready tasks,
   * and triggers execution up to maxConcurrency.
   *
   * The selection phase is synchronous to prevent race conditions.
   * Only execution is async.
   */
  async tick() {
    if (this._processingLock) return;
    if (this.state.status !== QueueSchedulerStatus.RUNNING) return;
    this._processingLock = true;

    try {
      while (this.state.status === QueueSchedulerStatus.RUNNING) {
        // Check concurrency limit
        if (this.state.currentConcurrency >= this.state.maxConcurrency) {
          break;
        }

        // Resolve blocked items whose dependencies completed
        this._resolveDependencies();

        // Select next task
        const candidate = this._selectNextTask();
        if (!candidate) {
          this._checkCompletion();
          break;
        }

        // Mark as executing
        candidate.status = QueueItemStatus.EXECUTING;
        candidate.startedAt = new Date().toISOString();
        this.state.currentConcurrency++;
        this._touchActivity();

        this._broadcastItemUpdate(candidate);

        // Execute — fire-and-forget with continuation
        const execPromise = this._executeItem(candidate)
          .finally(() => {
            this._executingTasks.delete(candidate.id);
            // Re-enter scheduler when a slot frees up
            // Do NOT reset _processingLock here — outer finally handles it.
            // Setting it here would race with the while loop filling other slots.
            this.tick();
          });
        this._executingTasks.set(candidate.id, execPromise);
        // DO NOT await — continue loop to fill remaining concurrency slots
      }
    } finally {
      this._processingLock = false;
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Dependency Resolution
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Resolve blocked items whose dependencies are all completed.
   * Cancel items whose dependencies have failed.
   * Public-facing for testing as _resolveDependencies.
   */
  _resolveDependencies() {
    const completedIds = new Set(
      this.state.items
        .filter(i => i.status === QueueItemStatus.COMPLETED)
        .map(i => i.id)
    );

    for (const item of this.state.items) {
      if (item.status !== QueueItemStatus.BLOCKED && item.status !== QueueItemStatus.PENDING) {
        continue;
      }

      const deps = item.dependsOn || [];

      if (deps.length === 0) {
        if (item.status === QueueItemStatus.PENDING) {
          item.status = QueueItemStatus.QUEUED;
          this._broadcastItemUpdate(item);
        }
        continue;
      }

      // Check if any dependency failed or cancelled
      const anyDepFailed = deps.some(depId => {
        const dep = this.state.items.find(i => i.id === depId);
        return dep && (dep.status === QueueItemStatus.FAILED || dep.status === QueueItemStatus.CANCELLED);
      });
      if (anyDepFailed) {
        item.status = QueueItemStatus.CANCELLED;
        item.completedAt = new Date().toISOString();
        item.error = 'Dependency failed or was cancelled';
        this._broadcastItemUpdate(item);
        continue;
      }

      const allDepsComplete = deps.every(depId => completedIds.has(depId));
      if (allDepsComplete) {
        item.status = QueueItemStatus.QUEUED;
        this._broadcastItemUpdate(item);
      } else if (item.status === QueueItemStatus.PENDING) {
        item.status = QueueItemStatus.BLOCKED;
        this._broadcastItemUpdate(item);
      }
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Task Selection
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Select the next queued task by executionOrder, then createdAt.
   *
   * @returns {object|undefined}
   */
  _selectNextTask() {
    const queued = this.state.items.filter(i => i.status === QueueItemStatus.QUEUED);
    if (queued.length === 0) return undefined;

    queued.sort((a, b) => {
      const orderDiff = (a.executionOrder || 0) - (b.executionOrder || 0);
      if (orderDiff !== 0) return orderDiff;
      return (a.createdAt || '').localeCompare(b.createdAt || '');
    });

    return queued[0];
  }

  // ════════════════════════════════════════════════════════════════════════
  // Task Execution
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Execute a single queue item via the injected executeQuery callback.
   *
   * @param {object} item
   */
  async _executeItem(item) {
    try {
      const result = await this.executeQuery(item.prompt, {
        taskId: item.taskId || undefined,
        itemId: item.id,
        projectPath: this.projectPath,
        executionGroup: item.executionGroup,
        metadata: item.metadata,
      });

      item.status = QueueItemStatus.COMPLETED;
      item.completedAt = new Date().toISOString();
      item.output = result?.output || undefined;

      // Update ParaTask status if this item is linked to a task
      if (item.taskId) {
        try {
          await this.updateTaskStatus(item.taskId, 'completed');
        } catch (err) {
          this.log('[QueueScheduler] Failed to update task status:', err?.message || err);
        }
      }
    } catch (err) {
      item.status = QueueItemStatus.FAILED;
      item.completedAt = new Date().toISOString();
      item.error = err?.message || String(err);

      // Update ParaTask status on failure
      if (item.taskId) {
        try {
          await this.updateTaskStatus(item.taskId, 'failed');
        } catch (updateErr) {
          this.log('[QueueScheduler] Failed to update task status:', updateErr?.message || updateErr);
        }
      }
    }

    // Release concurrency slot
    this.state.currentConcurrency = Math.max(0, this.state.currentConcurrency - 1);
    this._touchActivity();
    this._broadcastItemUpdate(item);
  }

  // ════════════════════════════════════════════════════════════════════════
  // State Machine Helpers
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Validate that a state transition is allowed.
   *
   * @param {string} target
   * @throws {Error} if transition is invalid
   */
  _validateTransition(target) {
    const allowed = VALID_TRANSITIONS[this.state.status];
    if (!allowed || !allowed.has(target)) {
      const allowedList = allowed ? Array.from(allowed).join(', ') : 'none';
      throw new Error(
        `Invalid state transition: ${this.state.status} -> ${target}. ` +
        `Allowed from '${this.state.status}': [${allowedList}]`
      );
    }
  }

  /**
   * Determine initial status for an item based on its dependencies.
   *
   * @param {object} item
   * @param {Array<object>} allItems
   * @returns {string} QueueItemStatus value
   */
  _resolveInitialStatus(item, allItems) {
    const deps = item.dependsOn || [];
    if (deps.length === 0) {
      return QueueItemStatus.QUEUED;
    }

    const completedIds = new Set(
      allItems
        .filter(i => i.status === QueueItemStatus.COMPLETED)
        .map(i => i.id)
    );

    const allResolved = deps.every(id => completedIds.has(id));
    return allResolved ? QueueItemStatus.QUEUED : QueueItemStatus.BLOCKED;
  }

  /**
   * Check if all items are in terminal state and auto-transition the scheduler.
   */
  _checkCompletion() {
    if (this.state.status !== QueueSchedulerStatus.RUNNING) return;
    if (this._executingTasks.size > 0) return;

    const allTerminal = this.state.items.every(i => TERMINAL_STATUSES.has(i.status));
    if (!allTerminal) return;

    const hasFailures = this.state.items.some(i => i.status === QueueItemStatus.FAILED);
    this.state.status = hasFailures ? QueueSchedulerStatus.FAILED : QueueSchedulerStatus.COMPLETED;
    this._touchActivity();
    this._broadcastStateUpdate();
  }

  // ════════════════════════════════════════════════════════════════════════
  // Testing Helpers (prefixed with _ to indicate internal)
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Force an item's status (for testing dependency resolution).
   *
   * @param {string} itemId
   * @param {string} status
   */
  _forceItemStatus(itemId, status) {
    const item = this.state.items.find(i => i.id === itemId);
    if (item) {
      item.status = status;
      if (TERMINAL_STATUSES.has(status)) {
        item.completedAt = item.completedAt || new Date().toISOString();
      }
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // State Persistence
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Persist the current queue state to disk.
   * Uses vault-aware paths. No-op if no vault is active.
   */
  saveState() {
    try {
      const paths = getCcwProjectPaths(this.projectPath);
      if (!paths) {
        this.log('[QueueScheduler] No vault active, skipping state save');
        return;
      }

      const queueDir = join(paths.root, 'queues');
      ensureCcwDir(queueDir);

      const statePath = join(queueDir, 'scheduler-state.json');
      const snapshot = {
        ...this.getState(),
        savedAt: new Date().toISOString(),
      };

      writeFileSync(statePath, JSON.stringify(snapshot, null, 2), 'utf-8');
    } catch (err) {
      this.log('[QueueScheduler] Failed to save state:', err?.message || err);
    }
  }

  /**
   * Load queue state from disk.
   * Uses vault-aware read paths (with fallback).
   */
  loadState() {
    try {
      const paths = getCcwProjectPathsForRead(this.projectPath);
      if (!paths) return;

      const statePath = join(paths.root, 'queues', 'scheduler-state.json');
      if (!existsSync(statePath)) return;

      const content = readFileSync(statePath, 'utf-8');
      const snapshot = JSON.parse(content);

      // Restore state from snapshot
      if (snapshot.items && Array.isArray(snapshot.items)) {
        this.state.items = snapshot.items;
      }
      if (snapshot.status) {
        this.state.status = snapshot.status;
      }
      if (snapshot.maxConcurrency !== undefined) {
        this.state.maxConcurrency = snapshot.maxConcurrency;
      }
      if (snapshot.lastActivityAt) {
        this.state.lastActivityAt = snapshot.lastActivityAt;
      }

      this.log('[QueueScheduler] State loaded from', statePath);
    } catch (err) {
      this.log('[QueueScheduler] Failed to load state:', err?.message || err);
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Broadcasting
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Emit a queue-update event via the injected callback. Swallows errors.
   *
   * Emits the canonical `orionQueueUpdate` variant on the
   * `orion://ccw/queue-update` Tauri channel.
   *
   * @param {object} payload - Event fields (excluding `type` + `id`)
   */
  _broadcast(payload) {
    try {
      this._emit({
        type: 'orionQueueUpdate',
        id: this._getRequestId(),
        ...payload,
      });
    } catch {
      // Swallow broadcast errors — never crash the scheduler
    }
  }

  /**
   * Broadcast a full state update.
   */
  _broadcastStateUpdate() {
    this._broadcast({
      action: 'stateUpdate',
      state: this.getState(),
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Broadcast a single item update.
   *
   * @param {object} item
   */
  _broadcastItemUpdate(item) {
    this._broadcast({
      action: 'itemUpdate',
      item: { ...item },
      timestamp: new Date().toISOString(),
    });
  }

  // ════════════════════════════════════════════════════════════════════════
  // Utilities
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Touch the lastActivityAt timestamp.
   */
  _touchActivity() {
    this.state.lastActivityAt = new Date().toISOString();
  }
}
