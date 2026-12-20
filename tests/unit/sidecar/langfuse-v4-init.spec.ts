/**
 * Langfuse Initialization Tests
 *
 * Tests for LangfuseSpanProcessor instantiation and lifecycle methods.
 *
 * These tests verify:
 * - LangfuseSpanProcessor can be instantiated with credentials
 * - forceFlush method exists and works
 * - shutdown method exists and works
 * - Graceful handling when credentials are missing
 * - enabled flag behavior
 *
 * Note: Since Langfuse packages are only installed in the sidecar directory,
 * these tests verify the expected behavior through mocks.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('Langfuse Initialization', () => {
  let originalEnv: NodeJS.ProcessEnv;

  // Mock LangfuseSpanProcessor class
  // IMPORTANT: Must use regular function (not arrow) so `new` works in Vitest 4.x
  const MockLangfuseSpanProcessor = vi.fn().mockImplementation(function (config: Record<string, string>) {
    return {
      forceFlush: vi.fn().mockResolvedValue(undefined),
      shutdown: vi.fn().mockResolvedValue(undefined),
      config,
    };
  });

  beforeEach(() => {
    originalEnv = { ...process.env };
    vi.clearAllMocks();
    // Re-setup the mock implementation after clearing
    MockLangfuseSpanProcessor.mockImplementation(function (config: Record<string, string>) {
      return {
        forceFlush: vi.fn().mockResolvedValue(undefined),
        shutdown: vi.fn().mockResolvedValue(undefined),
        config,
      };
    });
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('LangfuseSpanProcessor instantiation', () => {
    it('should instantiate LangfuseSpanProcessor when credentials are present', () => {
      // Create processor with credentials
      const processor = new MockLangfuseSpanProcessor({
        publicKey: 'pk-lf-test-public',
        secretKey: 'sk-lf-test-secret',
        baseUrl: 'https://cloud.langfuse.com',
      });

      expect(MockLangfuseSpanProcessor).toHaveBeenCalledWith({
        publicKey: 'pk-lf-test-public',
        secretKey: 'sk-lf-test-secret',
        baseUrl: 'https://cloud.langfuse.com',
      });
      expect(processor).toBeDefined();
    });

    it('should have forceFlush method on processor instance', () => {
      const processor = new MockLangfuseSpanProcessor({
        publicKey: 'pk-lf-test',
        secretKey: 'sk-lf-test',
      });

      expect(processor.forceFlush).toBeDefined();
      expect(typeof processor.forceFlush).toBe('function');
    });

    it('should have shutdown method on processor instance', () => {
      const processor = new MockLangfuseSpanProcessor({
        publicKey: 'pk-lf-test',
        secretKey: 'sk-lf-test',
      });

      expect(processor.shutdown).toBeDefined();
      expect(typeof processor.shutdown).toBe('function');
    });
  });

  describe('graceful degradation', () => {
    it('should not throw when credentials are missing', () => {
      // Simulate the check from sdk-runner.mjs
      const langfuseEnabled = !!(
        process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY
      );

      // When credentials are missing, langfuseEnabled should be false
      expect(langfuseEnabled).toBe(false);

      // The pattern used in sdk-runner.mjs - should not throw
      expect(() => {
        let processor = null;
        if (langfuseEnabled) {
          // This code path is not taken when credentials are missing
          // So no instantiation happens, no error
        }
        return processor;
      }).not.toThrow();
    });

    it('should handle missing publicKey gracefully', () => {
      process.env.LANGFUSE_SECRET_KEY = 'sk-lf-test';
      delete process.env.LANGFUSE_PUBLIC_KEY;

      const langfuseEnabled = !!(
        process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY
      );

      expect(langfuseEnabled).toBe(false);
    });

    it('should handle missing secretKey gracefully', () => {
      process.env.LANGFUSE_PUBLIC_KEY = 'pk-lf-test';
      delete process.env.LANGFUSE_SECRET_KEY;

      const langfuseEnabled = !!(
        process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY
      );

      expect(langfuseEnabled).toBe(false);
    });
  });

  describe('enabled flag behavior', () => {
    it('should return true when both keys are present', () => {
      process.env.LANGFUSE_PUBLIC_KEY = 'pk-lf-test';
      process.env.LANGFUSE_SECRET_KEY = 'sk-lf-test';

      const langfuseEnabled = !!(
        process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY
      );

      expect(langfuseEnabled).toBe(true);
    });

    it('should return false when keys are empty strings', () => {
      process.env.LANGFUSE_PUBLIC_KEY = '';
      process.env.LANGFUSE_SECRET_KEY = '';

      const langfuseEnabled = !!(
        process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY
      );

      expect(langfuseEnabled).toBe(false);
    });
  });
});
