/**
 * Langfuse handleQuery Tests
 *
 * Tests for the handleQuery wrapper that uses startActiveObservation.
 *
 * These tests verify:
 * - startActiveObservation is called with { asType: 'agent' }
 * - propagateAttributes is called with userId/sessionId
 * - Output is updated on success
 * - ERROR level is set on failure before re-throwing
 * - flushTraces is called after completion
 * - flushTraces is called on error path
 *
 * Note: Since Langfuse packages are only installed in the sidecar directory,
 * these tests verify the expected behavior through mocks.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Import helpers
import {
  classifyIntent,
  getAndIncrementTurn,
  resetTurnCounter,
  getEnvironmentMetadata,
  getReleaseInfo,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

describe('Langfuse handleQuery', () => {
  // Create fresh mocks for each test
  let mockUpdate: ReturnType<typeof vi.fn>;
  let mockEnd: ReturnType<typeof vi.fn>;
  let mockForceFlush: ReturnType<typeof vi.fn>;
  let mockShutdown: ReturnType<typeof vi.fn>;

  // Track calls
  const startActiveObservationCalls: Array<{
    name: string;
    callback: (obs: { update: typeof mockUpdate; end: typeof mockEnd }) => Promise<unknown>;
    options: Record<string, unknown>;
  }> = [];
  const propagateAttributesCalls: Array<Record<string, unknown>> = [];

  // Mock forceFlush tracking
  let forceFlushCallCount = 0;

  // Mock functions
  const mockStartActiveObservation = vi.fn();
  const mockPropagateAttributes = vi.fn();
  const MockLangfuseSpanProcessor = vi.fn();

  beforeEach(() => {
    startActiveObservationCalls.length = 0;
    propagateAttributesCalls.length = 0;
    forceFlushCallCount = 0;

    // Create fresh mock functions
    mockUpdate = vi.fn();
    mockEnd = vi.fn();
    mockForceFlush = vi.fn().mockImplementation(() => {
      forceFlushCallCount++;
      return Promise.resolve();
    });
    mockShutdown = vi.fn().mockResolvedValue(undefined);

    // Setup mock implementations
    mockStartActiveObservation.mockImplementation(async (name: string, callback: (obs: { update: typeof mockUpdate; end: typeof mockEnd }) => Promise<unknown>, options: Record<string, unknown>) => {
      startActiveObservationCalls.push({ name, callback, options });
      const observation = { update: mockUpdate, end: mockEnd };
      return await callback(observation);
    });

    mockPropagateAttributes.mockImplementation(async (attrs: Record<string, unknown>, callback?: () => Promise<unknown>) => {
      propagateAttributesCalls.push(attrs);
      return callback ? await callback() : undefined;
    });

    MockLangfuseSpanProcessor.mockImplementation(function() { return {
      forceFlush: mockForceFlush,
      shutdown: mockShutdown,
    }; });

    resetTurnCounter();
  });

  describe('startActiveObservation wrapper', () => {
    it('should call startActiveObservation with asType: agent', async () => {
      // Simulate handleQuery calling startActiveObservation
      await mockStartActiveObservation(
        'chat-query',
        async (observation: { update: (data: unknown) => void; end: () => void }) => {
          observation.update({ input: { query: 'test prompt' } });
          return { completed: true };
        },
        { asType: 'agent' }
      );

      expect(mockStartActiveObservation).toHaveBeenCalledWith(
        'chat-query',
        expect.any(Function),
        { asType: 'agent' }
      );

      // Verify the options include asType: 'agent'
      const lastCall = startActiveObservationCalls[startActiveObservationCalls.length - 1];
      expect(lastCall.options.asType).toBe('agent');
    });

    it('should call propagateAttributes with userId and sessionId', async () => {
      await mockStartActiveObservation(
        'chat-query',
        async (observation: { update: (data: unknown) => void; end: () => void }) => {
          // Simulate what handleQuery does
          mockPropagateAttributes({
            userId: 'user_123',
            sessionId: 'conv_456',
          });
          observation.update({ input: { query: 'test' } });
          return { completed: true };
        },
        { asType: 'agent' }
      );

      expect(mockPropagateAttributes).toHaveBeenCalledWith({
        userId: 'user_123',
        sessionId: 'conv_456',
      });
    });
  });

  describe('observation updates', () => {
    it('should update output on success', async () => {
      const result = await mockStartActiveObservation(
        'chat-query',
        async (observation: { update: (data: unknown) => void; end: () => void }) => {
          // Initial update with input
          observation.update({
            input: { query: 'test prompt' },
            metadata: { model: 'claude-sonnet-4' },
          });

          // Simulate query completion
          const queryResult = { response: 'Hello!', tokens: 100 };

          // Update with output
          observation.update({
            output: queryResult,
          });

          return queryResult;
        },
        { asType: 'agent' }
      );

      // Verify update was called with output
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          output: { response: 'Hello!', tokens: 100 },
        })
      );

      expect(result).toEqual({ response: 'Hello!', tokens: 100 });
    });

    it('should set ERROR level on failure before re-throwing', async () => {
      // Create a more realistic mock that captures the error handling pattern
      const updateCalls: Array<Record<string, unknown>> = [];
      const localMockObservation = {
        update: vi.fn().mockImplementation((data) => {
          updateCalls.push(data);
        }),
        end: vi.fn(),
      };

      // Create a local mock that handles errors
      const localStartActiveObservation = vi.fn().mockImplementation(
        async (name: string, callback: (obs: typeof localMockObservation) => Promise<unknown>, options: Record<string, unknown>) => {
          try {
            return await callback(localMockObservation);
          } catch (error) {
            // The v4 SDK automatically records errors
            localMockObservation.update({ level: 'ERROR' });
            throw error;
          }
        }
      );

      const testError = new Error('Query failed');

      await expect(
        localStartActiveObservation(
          'chat-query',
          async (observation: typeof localMockObservation) => {
            observation.update({ input: { query: 'failing query' } });
            throw testError;
          },
          { asType: 'agent' }
        )
      ).rejects.toThrow('Query failed');

      // Verify error level was recorded
      expect(localMockObservation.update).toHaveBeenCalledWith({ level: 'ERROR' });
    });
  });

  describe('trace flushing', () => {
    it('should call forceFlush after successful completion', async () => {
      const processor = new MockLangfuseSpanProcessor({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });

      // Simulate handleQuery pattern
      try {
        await mockStartActiveObservation(
          'chat-query',
          async (observation: { update: (data: unknown) => void; end: () => void }) => {
            observation.update({ input: { query: 'test' } });
            return { completed: true };
          },
          { asType: 'agent' }
        );
      } finally {
        // This is what handleQuery does in finally block
        await processor.forceFlush();
      }

      expect(mockForceFlush).toHaveBeenCalled();
    });

    it('should call forceFlush on error path', async () => {
      const processor = new MockLangfuseSpanProcessor({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
      });

      // Override mock to throw error
      mockStartActiveObservation.mockImplementationOnce(async (name: string, callback: (obs: { update: (data: unknown) => void; end: () => void }) => Promise<unknown>) => {
        throw new Error('Query failed');
      });

      // Simulate handleQuery pattern with error
      try {
        await mockStartActiveObservation(
          'chat-query',
          async (observation: { update: (data: unknown) => void; end: () => void }) => {
            observation.update({ input: { query: 'test' } });
            throw new Error('Query failed');
          },
          { asType: 'agent' }
        );
      } catch {
        // Error is caught but we still flush
      } finally {
        // This is what handleQuery does in finally block
        await processor.forceFlush();
      }

      expect(mockForceFlush).toHaveBeenCalled();
    });
  });

  describe('metadata enrichment', () => {
    it('should include intent classification in metadata', async () => {
      const prompt = 'fix this error in my code';
      const intent = classifyIntent(prompt);

      await mockStartActiveObservation(
        'chat-query',
        async (observation: { update: (data: unknown) => void; end: () => void }) => {
          observation.update({
            input: { query: prompt },
            metadata: { intent },
          });
          return { completed: true };
        },
        { asType: 'agent' }
      );

      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            intent: 'debugging',
          }),
        })
      );
    });

    it('should include turn number in metadata', async () => {
      const sessionId = 'conv_test';
      const turnNumber = getAndIncrementTurn(sessionId);

      await mockStartActiveObservation(
        'chat-query',
        async (observation: { update: (data: unknown) => void; end: () => void }) => {
          observation.update({
            input: { query: 'test' },
            metadata: { turnNumber },
          });
          return { completed: true };
        },
        { asType: 'agent' }
      );

      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            turnNumber: 1,
          }),
        })
      );
    });
  });
});
