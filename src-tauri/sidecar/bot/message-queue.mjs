/**
 * Message Queue
 *
 * Per-user rate limiter + global concurrency control for bot message processing.
 * Prevents abuse and ensures fair resource allocation across bot users.
 */

const MAX_MESSAGES_PER_MINUTE = 10;
const MAX_QUEUE_DEPTH = 3;
const MAX_CONCURRENT_QUERIES = 2;
const STALE_MESSAGE_AGE_MS = 60_000;
const RATE_WINDOW_MS = 60_000;

export class MessageQueue {
  constructor() {
    /** @type {Map<string, number[]>} userId -> timestamps of recent messages */
    this._userWindows = new Map();
    /** @type {Map<string, number>} userId -> number of queued/in-flight messages */
    this._userDepth = new Map();
    /** Current number of concurrent SDK queries */
    this._activeQueries = 0;
    /** @type {Array<{ resolve: () => void }>} FIFO queue of waiters for a concurrency slot */
    this._globalQueue = [];
  }

  /**
   * Check if a message from this user can be accepted.
   * @param {string} userId
   * @returns {{ allowed: boolean, reason?: string }}
   */
  canAccept(userId) {
    // Check per-user rate limit
    this._pruneWindow(userId);
    const window = this._userWindows.get(userId) || [];
    if (window.length >= MAX_MESSAGES_PER_MINUTE) {
      return { allowed: false, reason: 'rate_limit' };
    }

    // Check per-user queue depth
    const depth = this._userDepth.get(userId) || 0;
    if (depth >= MAX_QUEUE_DEPTH) {
      return { allowed: false, reason: 'queue_full' };
    }

    return { allowed: true };
  }

  /**
   * Record that a message from this user is being processed.
   * @param {string} userId
   */
  recordMessage(userId) {
    // Add to sliding window
    const window = this._userWindows.get(userId) || [];
    window.push(Date.now());
    this._userWindows.set(userId, window);

    // Increment queue depth
    const depth = this._userDepth.get(userId) || 0;
    this._userDepth.set(userId, depth + 1);
  }

  /**
   * Mark that a message from this user has finished processing.
   * @param {string} userId
   */
  messageProcessed(userId) {
    const depth = this._userDepth.get(userId) || 0;
    if (depth > 0) {
      this._userDepth.set(userId, depth - 1);
    }
  }

  /**
   * Check if a message timestamp is too old to process.
   * @param {number} timestamp - Message timestamp in ms
   * @returns {boolean}
   */
  isStale(timestamp) {
    return Date.now() - timestamp > STALE_MESSAGE_AGE_MS;
  }

  /**
   * Acquire a global concurrency slot. Resolves immediately if slots are
   * available, otherwise waits in a FIFO queue until a slot is released.
   * @returns {Promise<void>}
   */
  async acquireSlot() {
    if (this._activeQueries < MAX_CONCURRENT_QUERIES) {
      this._activeQueries++;
      return;
    }

    // Wait in FIFO queue — increment happens in the resolve closure
    return new Promise((resolve) => {
      this._globalQueue.push({
        resolve: () => {
          this._activeQueries++;
          resolve();
        },
      });
    });
  }

  /**
   * Release a global concurrency slot and wake the next waiter if any.
   */
  releaseSlot() {
    this._activeQueries = Math.max(0, this._activeQueries - 1);
    if (this._globalQueue.length > 0) {
      const next = this._globalQueue.shift();
      next.resolve();
    }
  }

  /**
   * Get queue statistics for monitoring.
   * @returns {{ activeQueries: number, queuedWaiters: number, trackedUsers: number }}
   */
  getStats() {
    return {
      activeQueries: this._activeQueries,
      queuedWaiters: this._globalQueue.length,
      trackedUsers: this._userWindows.size,
    };
  }

  /**
   * Remove expired timestamps from a user's sliding window.
   * @param {string} userId
   */
  _pruneWindow(userId) {
    const window = this._userWindows.get(userId);
    if (!window) return;

    const cutoff = Date.now() - RATE_WINDOW_MS;
    const pruned = window.filter((ts) => ts > cutoff);

    if (pruned.length === 0) {
      this._userWindows.delete(userId);
    } else {
      this._userWindows.set(userId, pruned);
    }
  }
}
