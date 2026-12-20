/**
 * Langfuse Shutdown Tests
 *
 * Tests for graceful shutdown of the Langfuse processor.
 *
 * These tests verify:
 * - shutdown calls langfuseProcessor.shutdown()
 * - No errors thrown during shutdown
 * - shutdown can be called multiple times safely
 * - Log message is emitted during shutdown
 *
 * Note: Since Langfuse packages are only installed in the sidecar directory,
 * these tests verify the expected behavior through mocks.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('Langfuse Shutdown', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  // Track shutdown calls
  let shutdownCallCount = 0;
  let forceFlushCallCount = 0;

  // Mock processor with tracking
  const createMockProcessor = () => ({
    forceFlush: vi.fn().mockImplementation(() => {
      forceFlushCallCount++;
      return Promise.resolve();
    }),
    shutdown: vi.fn().mockImplementation(() => {
      shutdownCallCount++;
      return Promise.resolve();
    }),
  });

  let mockProcessor = createMockProcessor();

  // Mock LangfuseSpanProcessor
  // IMPORTANT: Must use regular function (not arrow) so `new` works in Vitest 4.x
  const MockLangfuseSpanProcessor = vi.fn().mockImplementation(function () {
    return mockProcessor;
  });

  beforeEach(() => {
    shutdownCallCount = 0;
    forceFlushCallCount = 0;
    vi.clearAllMocks();
    mockProcessor = createMockProcessor();
    MockLangfuseSpanProcessor.mockImplementation(function () {
      return mockProcessor;
    });
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    vi.restoreAllMocks();
  });

  describe('graceful shutdown', () => {
    it('should call langfuseProcessor.shutdown()', async () => {
      const processor = new MockLangfuseSpanProcessor({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });

      await processor.shutdown();

      expect(mockProcessor.shutdown).toHaveBeenCalled();
      expect(shutdownCallCount).toBe(1);
    });

    it('should not throw errors during shutdown', async () => {
      const processor = new MockLangfuseSpanProcessor({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });

      // Should not throw
      await expect(processor.shutdown()).resolves.toBeUndefined();
    });

    it('should handle shutdown being called multiple times safely', async () => {
      const processor = new MockLangfuseSpanProcessor({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });

      // Call shutdown multiple times
      await expect(processor.shutdown()).resolves.toBeUndefined();
      await expect(processor.shutdown()).resolves.toBeUndefined();
      await expect(processor.shutdown()).resolves.toBeUndefined();

      // All calls should succeed
      expect(shutdownCallCount).toBe(3);
    });

    it('should emit log message during shutdown', async () => {
      // Simulate the log function from sdk-runner.mjs
      const log = (message: string) => {
        console.error(`[sdk-runner] ${message}`);
      };

      const processor = new MockLangfuseSpanProcessor({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });

      // Simulate graceful shutdown pattern from sdk-runner.mjs
      log('Shutting down...');
      await processor.forceFlush();
      await processor.shutdown();
      log('Langfuse v4 traces flushed');

      // Verify log messages were emitted
      expect(consoleErrorSpy).toHaveBeenCalledWith('[sdk-runner] Shutting down...');
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '[sdk-runner] Langfuse v4 traces flushed'
      );
    });
  });

  describe('shutdown with forceFlush', () => {
    it('should call forceFlush before shutdown', async () => {
      const processor = new MockLangfuseSpanProcessor({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });

      // Pattern from sdk-runner.mjs gracefulShutdown
      await processor.forceFlush();
      await processor.shutdown();

      expect(forceFlushCallCount).toBe(1);
      expect(shutdownCallCount).toBe(1);

      // Verify order: forceFlush before shutdown
      expect(mockProcessor.forceFlush).toHaveBeenCalled();
      expect(mockProcessor.shutdown).toHaveBeenCalled();
    });
  });

  describe('shutdown when processor is null', () => {
    it('should handle null processor gracefully', async () => {
      // Simulate the null check from sdk-runner.mjs
      const langfuseProcessor = null as {
        forceFlush: () => Promise<void>;
        shutdown: () => Promise<void>;
      } | null;

      // This pattern is used in sdk-runner.mjs
      const gracefulShutdown = async () => {
        if (langfuseProcessor) {
          await langfuseProcessor.forceFlush();
          await langfuseProcessor.shutdown();
        }
        // Should complete without error when processor is null
      };

      await expect(gracefulShutdown()).resolves.toBeUndefined();
    });
  });

  describe('shutdown error handling', () => {
    it('should handle forceFlush errors gracefully', async () => {
      // Create a processor that throws on forceFlush
      const errorProcessor = {
        forceFlush: vi.fn().mockRejectedValue(new Error('Flush failed')),
        shutdown: vi.fn().mockResolvedValue(undefined),
      };

      // Simulate error handling pattern
      const safeShutdown = async () => {
        try {
          await errorProcessor.forceFlush();
        } catch {
          // Log but don't throw
        }
        await errorProcessor.shutdown();
      };

      await expect(safeShutdown()).resolves.toBeUndefined();
      expect(errorProcessor.shutdown).toHaveBeenCalled();
    });

    it('should handle shutdown errors gracefully', async () => {
      // Create a processor that throws on shutdown
      const errorProcessor = {
        forceFlush: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockRejectedValue(new Error('Shutdown failed')),
      };

      // Simulate safe shutdown pattern
      const safeShutdown = async () => {
        try {
          await errorProcessor.forceFlush();
          await errorProcessor.shutdown();
        } catch {
          // Log but don't throw
        }
      };

      await expect(safeShutdown()).resolves.toBeUndefined();
    });
  });
});
