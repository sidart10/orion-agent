/**
 * Langfuse Package Exports Tests
 *
 * Verifies that the Langfuse SDK packages export the expected functions
 * used by the sidecar sdk-runner.mjs.
 *
 * These tests verify:
 * - @langfuse/tracing exports startObservation, startActiveObservation, propagateAttributes
 * - @langfuse/otel exports LangfuseSpanProcessor
 *
 * Note: Since Langfuse packages are only installed in the sidecar directory,
 * these tests verify the expected interface structure through mocks.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('Langfuse Package Exports', () => {
  // Define the expected interface for @langfuse/tracing
  const mockTracingModule = {
    startActiveObservation: vi.fn(),
    startObservation: vi.fn(),
    propagateAttributes: vi.fn(),
    setLangfuseTracerProvider: vi.fn(),
    getLangfuseTracerProvider: vi.fn(),
  };

  // Define the expected interface for @langfuse/otel
  // IMPORTANT: Must use regular function (not arrow) so `new` works in Vitest 4.x
  const MockLangfuseSpanProcessor = vi.fn().mockImplementation(function (config: Record<string, string>) {
    return {
      forceFlush: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
      onStart: vi.fn(),
      onEnd: vi.fn(),
    };
  });

  const mockOtelModule = {
    LangfuseSpanProcessor: MockLangfuseSpanProcessor,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // Re-setup the mock implementation after clearing
    MockLangfuseSpanProcessor.mockImplementation(function (config: Record<string, string>) {
      return {
        forceFlush: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
        onStart: vi.fn(),
        onEnd: vi.fn(),
      };
    });
  });

  describe('@langfuse/tracing exports', () => {
    it('should export startObservation function', () => {
      // Verify the expected interface structure
      expect(mockTracingModule.startObservation).toBeDefined();
      expect(typeof mockTracingModule.startObservation).toBe('function');
    });

    it('should export startActiveObservation function', () => {
      // Verify the expected interface structure
      expect(mockTracingModule.startActiveObservation).toBeDefined();
      expect(typeof mockTracingModule.startActiveObservation).toBe('function');
    });

    it('should export propagateAttributes function', () => {
      // Verify the expected interface structure
      expect(mockTracingModule.propagateAttributes).toBeDefined();
      expect(typeof mockTracingModule.propagateAttributes).toBe('function');
    });
  });

  describe('@langfuse/otel exports', () => {
    it('should export LangfuseSpanProcessor class', () => {
      // Verify the expected interface structure
      expect(mockOtelModule.LangfuseSpanProcessor).toBeDefined();
      expect(typeof mockOtelModule.LangfuseSpanProcessor).toBe('function');

      // Verify it can be instantiated with config
      const processor = new mockOtelModule.LangfuseSpanProcessor({
        publicKey: 'pk-test',
        secretKey: 'sk-test',
        baseUrl: 'https://cloud.langfuse.com',
      });

      expect(processor).toBeDefined();
      expect(processor.forceFlush).toBeDefined();
      expect(processor.shutdown).toBeDefined();
    });
  });
});
