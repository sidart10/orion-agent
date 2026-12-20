/**
 * MessageQueue Unit Tests
 *
 * Per-user rate limiter + global concurrency control for bot message processing.
 * Tests: rate limiting, queue depth, concurrency slots, staleness detection, stats.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MessageQueue } from '../../../../src-tauri/sidecar/bot/message-queue.mjs';

describe('MessageQueue', () => {
  let mq: InstanceType<typeof MessageQueue>;

  beforeEach(() => {
    vi.useFakeTimers();
    mq = new MessageQueue();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ─── Constructor ───────────────────────────────────────────────

  describe('constructor', () => {
    it('creates with default empty state', () => {
      const stats = mq.getStats();
      expect(stats.activeQueries).toBe(0);
      expect(stats.queuedWaiters).toBe(0);
      expect(stats.trackedUsers).toBe(0);
    });
  });

  // ─── canAccept() ──────────────────────────────────────────────

  describe('canAccept()', () => {
    it('returns allowed true when under rate limit', () => {
      const result = mq.canAccept('user1');
      expect(result).toEqual({ allowed: true });
    });

    it('returns allowed false at exactly 10 messages per minute', () => {
      for (let i = 0; i < 10; i++) {
        mq.recordMessage('user1');
      }
      const result = mq.canAccept('user1');
      expect(result).toEqual({ allowed: false, reason: 'rate_limit' });
    });

    it('returns allowed true after the 60s rate window expires', () => {
      // Record 10 messages and mark them all as processed
      // so only the rate window blocks, not queue depth
      for (let i = 0; i < 10; i++) {
        mq.recordMessage('user1');
        mq.messageProcessed('user1');
      }
      expect(mq.canAccept('user1').allowed).toBe(false);
      expect(mq.canAccept('user1').reason).toBe('rate_limit');

      // Advance past the 60s window
      vi.advanceTimersByTime(61_000);

      expect(mq.canAccept('user1')).toEqual({ allowed: true });
    });

    it('per-user isolation: user A at limit does not block user B', () => {
      for (let i = 0; i < 10; i++) {
        mq.recordMessage('userA');
      }
      expect(mq.canAccept('userA').allowed).toBe(false);
      expect(mq.canAccept('userB')).toEqual({ allowed: true });
    });

    it('returns queue_full when user has 3 pending messages', () => {
      // Record 3 messages without calling messageProcessed
      mq.recordMessage('user1');
      mq.recordMessage('user1');
      mq.recordMessage('user1');

      const result = mq.canAccept('user1');
      expect(result).toEqual({ allowed: false, reason: 'queue_full' });
    });

    it('rate_limit is checked before queue_full', () => {
      // Fill both rate limit AND queue depth
      for (let i = 0; i < 10; i++) {
        mq.recordMessage('user1');
      }
      const result = mq.canAccept('user1');
      // rate_limit should be checked first
      expect(result.reason).toBe('rate_limit');
    });
  });

  // ─── recordMessage() / messageProcessed() ─────────────────────

  describe('recordMessage() and messageProcessed()', () => {
    it('recordMessage increments queue depth', () => {
      mq.recordMessage('user1');
      mq.recordMessage('user1');
      // 2 messages in flight, limit is 3, so still allowed
      expect(mq.canAccept('user1').allowed).toBe(true);

      mq.recordMessage('user1');
      // Now at 3 = MAX_QUEUE_DEPTH
      expect(mq.canAccept('user1')).toEqual({ allowed: false, reason: 'queue_full' });
    });

    it('messageProcessed decrements queue depth', () => {
      mq.recordMessage('user1');
      mq.recordMessage('user1');
      mq.recordMessage('user1');
      expect(mq.canAccept('user1').reason).toBe('queue_full');

      mq.messageProcessed('user1');
      expect(mq.canAccept('user1').allowed).toBe(true);
    });

    it('messageProcessed does not go below 0', () => {
      // Call messageProcessed without any prior recordMessage
      mq.messageProcessed('user1');
      mq.messageProcessed('user1');
      // Should not throw and queue depth stays at 0
      expect(mq.canAccept('user1')).toEqual({ allowed: true });
    });
  });

  // ─── acquireSlot() / releaseSlot() ────────────────────────────

  describe('acquireSlot() and releaseSlot()', () => {
    it('acquireSlot resolves immediately when under MAX_CONCURRENT_QUERIES', async () => {
      await mq.acquireSlot();
      expect(mq.getStats().activeQueries).toBe(1);
    });

    it('acquireSlot resolves for both slots when two are available', async () => {
      await mq.acquireSlot();
      await mq.acquireSlot();
      expect(mq.getStats().activeQueries).toBe(2);
    });

    it('acquireSlot queues when at capacity (2 concurrent)', async () => {
      await mq.acquireSlot();
      await mq.acquireSlot();
      expect(mq.getStats().activeQueries).toBe(2);

      // Third call should NOT resolve yet
      let thirdResolved = false;
      const thirdPromise = mq.acquireSlot().then(() => {
        thirdResolved = true;
      });

      // Flush microtasks
      await vi.advanceTimersByTimeAsync(0);
      expect(thirdResolved).toBe(false);
      expect(mq.getStats().queuedWaiters).toBe(1);

      // Release a slot — third should now resolve
      mq.releaseSlot();
      await thirdPromise;
      expect(thirdResolved).toBe(true);
      expect(mq.getStats().activeQueries).toBe(2); // one released, one re-acquired
    });

    it('releaseSlot wakes the next queued waiter in FIFO order', async () => {
      await mq.acquireSlot();
      await mq.acquireSlot();

      const order: number[] = [];
      const p1 = mq.acquireSlot().then(() => order.push(1));
      const p2 = mq.acquireSlot().then(() => order.push(2));

      expect(mq.getStats().queuedWaiters).toBe(2);

      mq.releaseSlot();
      await vi.advanceTimersByTimeAsync(0);
      mq.releaseSlot();
      await vi.advanceTimersByTimeAsync(0);

      await Promise.all([p1, p2]);
      expect(order).toEqual([1, 2]);
    });

    it('releaseSlot does not go below 0 on excess calls', () => {
      mq.releaseSlot();
      mq.releaseSlot();
      expect(mq.getStats().activeQueries).toBe(0);
    });
  });

  // ─── isStale() ────────────────────────────────────────────────

  describe('isStale()', () => {
    it('returns true for messages older than 60 seconds', () => {
      const oldTimestamp = Date.now() - 61_000;
      expect(mq.isStale(oldTimestamp)).toBe(true);
    });

    it('returns false for fresh messages', () => {
      const freshTimestamp = Date.now() - 1_000;
      expect(mq.isStale(freshTimestamp)).toBe(false);
    });

    it('returns false for messages exactly at the boundary', () => {
      // At exactly 60s, Date.now() - timestamp === 60000, NOT > 60000
      const boundaryTimestamp = Date.now() - 60_000;
      expect(mq.isStale(boundaryTimestamp)).toBe(false);
    });

    it('returns true right after the threshold', () => {
      const timestamp = Date.now();
      vi.advanceTimersByTime(60_001);
      expect(mq.isStale(timestamp)).toBe(true);
    });
  });

  // ─── getStats() ───────────────────────────────────────────────

  describe('getStats()', () => {
    it('returns correct counts after mixed operations', async () => {
      mq.recordMessage('user1');
      mq.recordMessage('user2');
      await mq.acquireSlot();

      const stats = mq.getStats();
      expect(stats.activeQueries).toBe(1);
      expect(stats.queuedWaiters).toBe(0);
      expect(stats.trackedUsers).toBe(2);
    });

    it('trackedUsers decreases after window expires and pruning occurs', () => {
      mq.recordMessage('user1');
      expect(mq.getStats().trackedUsers).toBe(1);

      vi.advanceTimersByTime(61_000);

      // Trigger pruning by calling canAccept
      mq.canAccept('user1');
      expect(mq.getStats().trackedUsers).toBe(0);
    });
  });
});
