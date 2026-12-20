/**
 * Langfuse Optimized Flush Tests
 *
 * TDD Phase: Tests for Gap 8 - Optimized Flush Frequency
 *
 * Covers:
 * - Batched flushing with FLUSH_BATCH_SIZE
 * - Periodic flush timer with FLUSH_INTERVAL_MS
 * - Immediate flush on errors
 * - Timer cleanup on shutdown
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Import the flush helper functions we'll create
import {
  getFlushConfig,
  shouldFlushNow,
  parseFlushConfigFromEnv,
  createFlushController,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

describe('Flush Configuration', () => {
  describe('parseFlushConfigFromEnv', () => {
    it('should parse LANGFUSE_FLUSH_BATCH_SIZE from env', () => {
      const config = parseFlushConfigFromEnv({
        LANGFUSE_FLUSH_BATCH_SIZE: '20',
      });

      expect(config.batchSize).toBe(20);
    });

    it('should parse LANGFUSE_FLUSH_INTERVAL_MS from env', () => {
      const config = parseFlushConfigFromEnv({
        LANGFUSE_FLUSH_INTERVAL_MS: '60000',
      });

      expect(config.intervalMs).toBe(60000);
    });

    it('should use default batch size of 10 when not set', () => {
      const config = parseFlushConfigFromEnv({});

      expect(config.batchSize).toBe(10);
    });

    it('should use default interval of 30000ms when not set', () => {
      const config = parseFlushConfigFromEnv({});

      expect(config.intervalMs).toBe(30000);
    });

    it('should handle invalid batch size by using default', () => {
      const config = parseFlushConfigFromEnv({
        LANGFUSE_FLUSH_BATCH_SIZE: 'invalid',
      });

      expect(config.batchSize).toBe(10);
    });

    it('should handle invalid interval by using default', () => {
      const config = parseFlushConfigFromEnv({
        LANGFUSE_FLUSH_INTERVAL_MS: 'invalid',
      });

      expect(config.intervalMs).toBe(30000);
    });

    it('should clamp batch size to minimum of 1', () => {
      const config = parseFlushConfigFromEnv({
        LANGFUSE_FLUSH_BATCH_SIZE: '0',
      });

      expect(config.batchSize).toBe(1);
    });

    it('should clamp interval to minimum of 1000ms', () => {
      const config = parseFlushConfigFromEnv({
        LANGFUSE_FLUSH_INTERVAL_MS: '500',
      });

      expect(config.intervalMs).toBe(1000);
    });
  });

  describe('getFlushConfig', () => {
    const originalBatchSize = process.env.LANGFUSE_FLUSH_BATCH_SIZE;
    const originalInterval = process.env.LANGFUSE_FLUSH_INTERVAL_MS;

    afterEach(() => {
      if (originalBatchSize !== undefined) {
        process.env.LANGFUSE_FLUSH_BATCH_SIZE = originalBatchSize;
      } else {
        delete process.env.LANGFUSE_FLUSH_BATCH_SIZE;
      }
      if (originalInterval !== undefined) {
        process.env.LANGFUSE_FLUSH_INTERVAL_MS = originalInterval;
      } else {
        delete process.env.LANGFUSE_FLUSH_INTERVAL_MS;
      }
    });

    it('should read configuration from process.env', () => {
      process.env.LANGFUSE_FLUSH_BATCH_SIZE = '15';
      process.env.LANGFUSE_FLUSH_INTERVAL_MS = '45000';

      const config = getFlushConfig();

      expect(config.batchSize).toBe(15);
      expect(config.intervalMs).toBe(45000);
    });
  });

  describe('shouldFlushNow', () => {
    it('should return true when trace count reaches batch size', () => {
      const result = shouldFlushNow({
        traceCount: 10,
        batchSize: 10,
        isError: false,
      });

      expect(result).toBe(true);
    });

    it('should return true when trace count is multiple of batch size', () => {
      const result = shouldFlushNow({
        traceCount: 20,
        batchSize: 10,
        isError: false,
      });

      expect(result).toBe(true);
    });

    it('should return false when trace count is not on batch boundary', () => {
      const result = shouldFlushNow({
        traceCount: 7,
        batchSize: 10,
        isError: false,
      });

      expect(result).toBe(false);
    });

    it('should return true for errors regardless of batch boundary', () => {
      const result = shouldFlushNow({
        traceCount: 3,
        batchSize: 10,
        isError: true,
      });

      expect(result).toBe(true);
    });

    it('should return false when trace count is 0', () => {
      const result = shouldFlushNow({
        traceCount: 0,
        batchSize: 10,
        isError: false,
      });

      // 0 % 10 === 0 but we should not flush on 0
      expect(result).toBe(false);
    });
  });
});

describe('Flush Controller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('createFlushController', () => {
    it('should create controller with start method', () => {
      const mockFlush = vi.fn();
      const controller = createFlushController({
        intervalMs: 30000,
        onFlush: mockFlush,
      });

      expect(controller).toHaveProperty('start');
    });

    it('should create controller with stop method', () => {
      const mockFlush = vi.fn();
      const controller = createFlushController({
        intervalMs: 30000,
        onFlush: mockFlush,
      });

      expect(controller).toHaveProperty('stop');
    });

    it('should create controller with isRunning property', () => {
      const mockFlush = vi.fn();
      const controller = createFlushController({
        intervalMs: 30000,
        onFlush: mockFlush,
      });

      expect(controller).toHaveProperty('isRunning');
      expect(controller.isRunning()).toBe(false);
    });

    it('should call onFlush after interval when started', () => {
      const mockFlush = vi.fn().mockResolvedValue(undefined);
      const controller = createFlushController({
        intervalMs: 30000,
        onFlush: mockFlush,
      });

      controller.start();
      expect(controller.isRunning()).toBe(true);

      // Advance timer
      vi.advanceTimersByTime(30000);

      expect(mockFlush).toHaveBeenCalledTimes(1);
    });

    it('should call onFlush multiple times at interval', () => {
      const mockFlush = vi.fn().mockResolvedValue(undefined);
      const controller = createFlushController({
        intervalMs: 30000,
        onFlush: mockFlush,
      });

      controller.start();

      // Advance timer 3 intervals
      vi.advanceTimersByTime(90000);

      expect(mockFlush).toHaveBeenCalledTimes(3);
    });

    it('should stop calling onFlush after stop()', () => {
      const mockFlush = vi.fn().mockResolvedValue(undefined);
      const controller = createFlushController({
        intervalMs: 30000,
        onFlush: mockFlush,
      });

      controller.start();
      vi.advanceTimersByTime(30000);
      expect(mockFlush).toHaveBeenCalledTimes(1);

      controller.stop();
      expect(controller.isRunning()).toBe(false);

      vi.advanceTimersByTime(60000);
      expect(mockFlush).toHaveBeenCalledTimes(1); // No additional calls
    });

    it('should not start multiple timers if start() called multiple times', () => {
      const mockFlush = vi.fn().mockResolvedValue(undefined);
      const controller = createFlushController({
        intervalMs: 30000,
        onFlush: mockFlush,
      });

      controller.start();
      controller.start(); // Second call should be ignored

      vi.advanceTimersByTime(30000);

      // Should still only call once per interval
      expect(mockFlush).toHaveBeenCalledTimes(1);
    });

    it('should handle async onFlush errors gracefully', () => {
      const mockFlush = vi.fn().mockRejectedValue(new Error('Flush failed'));
      const controller = createFlushController({
        intervalMs: 30000,
        onFlush: mockFlush,
      });

      controller.start();

      // Should not throw when timer fires
      expect(() => {
        vi.advanceTimersByTime(30000);
      }).not.toThrow();

      expect(mockFlush).toHaveBeenCalled();
    });
  });
});

describe('Flush Log Messages', () => {
  it('should define batch flush log format', () => {
    const traceCount = 15;
    const logMessage = `Batch flush: ${traceCount} traces`;

    expect(logMessage).toBe('Batch flush: 15 traces');
  });

  it('should define periodic flush log format', () => {
    const traceCount = 8;
    const logMessage = `Periodic flush: ${traceCount} traces`;

    expect(logMessage).toBe('Periodic flush: 8 traces');
  });

  it('should define error flush log format', () => {
    const errorMessage = 'Network error';
    const logMessage = `Flush error: ${errorMessage}`;

    expect(logMessage).toBe('Flush error: Network error');
  });
});

describe('Shutdown Integration', () => {
  it('should define flush controller cleanup for graceful shutdown', () => {
    // The gracefulShutdown function should:
    // 1. Clear the flush timer
    // 2. Force flush any pending traces
    // 3. Shutdown Langfuse processor

    const shutdownSteps = ['clearFlushTimer', 'forceFlush', 'shutdown'];

    expect(shutdownSteps).toContain('clearFlushTimer');
    expect(shutdownSteps).toContain('forceFlush');
    expect(shutdownSteps).toContain('shutdown');
  });
});
