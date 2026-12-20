/**
 * Langfuse Privacy Masking Tests
 *
 * Tests for the maskProductionData function in langfuse-init.mjs.
 * Verifies that production traces strip conversation content while
 * preserving structural metadata (counts, model names, costs, durations).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The mask function reads shouldMaskContent from module scope (process.env.LANGFUSE_MASK_CONTENT).
// We need to re-import the module with the env var set to test both modes.
// Since the module caches the value at import time, we use dynamic imports.

describe('maskProductionData', () => {
  let maskProductionData: (params: { data: unknown }) => unknown;

  describe('when masking is ENABLED (production)', () => {
    beforeEach(async () => {
      vi.resetModules();
      // Set env before importing so the module reads it at load time
      process.env.LANGFUSE_MASK_CONTENT = 'true';
      // Stub out the Langfuse/OTEL imports that would fail without real packages
      vi.doMock('@langfuse/tracing', () => ({
        startActiveObservation: vi.fn(),
        startObservation: vi.fn(),
        propagateAttributes: vi.fn(),
        setLangfuseTracerProvider: vi.fn(),
        getLangfuseTracerProvider: vi.fn(),
        getActiveTraceId: vi.fn(),
      }));
      vi.doMock('@langfuse/otel', () => ({
        LangfuseSpanProcessor: vi.fn().mockImplementation(() => ({})),
      }));
      vi.doMock('@opentelemetry/sdk-trace-node', () => ({
        NodeTracerProvider: vi.fn().mockImplementation(() => ({
          register: vi.fn(),
        })),
      }));
      vi.doMock('@langfuse/client', () => ({
        LangfuseClient: vi.fn().mockImplementation(() => ({})),
      }));
      vi.doMock('@opentelemetry/resources', () => ({
        resourceFromAttributes: vi.fn(),
      }));
      vi.doMock('@opentelemetry/semantic-conventions', () => ({
        ATTR_SERVICE_NAME: 'service.name',
        ATTR_SERVICE_VERSION: 'service.version',
      }));

      const mod = await import(
        '../../../src-tauri/sidecar/observability/langfuse-init.mjs'
      );
      maskProductionData = mod._maskProductionData;
    });

    afterEach(() => {
      delete process.env.LANGFUSE_MASK_CONTENT;
      vi.restoreAllMocks();
    });

    // --- Primitives ---

    it('passes through numbers', () => {
      expect(maskProductionData({ data: 42 })).toBe(42);
      expect(maskProductionData({ data: 3.14 })).toBe(3.14);
      expect(maskProductionData({ data: 0 })).toBe(0);
    });

    it('passes through booleans', () => {
      expect(maskProductionData({ data: true })).toBe(true);
      expect(maskProductionData({ data: false })).toBe(false);
    });

    it('passes through null and undefined', () => {
      expect(maskProductionData({ data: null })).toBeNull();
      expect(maskProductionData({ data: undefined })).toBeUndefined();
    });

    // --- Strings ---

    it('passes through short ID-like strings', () => {
      expect(maskProductionData({ data: 'claude-3-opus' })).toBe('claude-3-opus');
      expect(maskProductionData({ data: 'req_abc123' })).toBe('req_abc123');
      expect(maskProductionData({ data: 'tool_start' })).toBe('tool_start');
      expect(maskProductionData({ data: 'v0.2.42' })).toBe('v0.2.42');
    });

    it('redacts long strings (likely conversation content)', () => {
      const longText = 'This is a user message that is longer than 100 characters and contains spaces which means it looks like conversation content rather than an ID';
      expect(maskProductionData({ data: longText })).toBe('[REDACTED]');
    });

    it('redacts strings with spaces (even if short)', () => {
      // Strings with spaces don't match the ID regex
      expect(maskProductionData({ data: 'hello world' })).toBe('[REDACTED]');
    });

    // --- Known content fields ---

    it('redacts known content fields regardless of value', () => {
      const obj = {
        query: 'What is the weather?',
        response: 'The weather is sunny.',
        prompt: 'You are a helpful assistant',
        text: 'Some text content',
        content: 'Message content',
      };
      const result = maskProductionData({ data: obj }) as Record<string, unknown>;
      expect(result.query).toBe('[REDACTED]');
      expect(result.response).toBe('[REDACTED]');
      expect(result.prompt).toBe('[REDACTED]');
      expect(result.text).toBe('[REDACTED]');
      expect(result.content).toBe('[REDACTED]');
    });

    // --- Safe metadata keys ---

    it('preserves safe metadata keys with numeric values', () => {
      const obj = {
        inputTokens: 150,
        outputTokens: 300,
        totalTokens: 450,
        costUsd: 0.0045,
        durationMs: 1200,
        turnNumber: 3,
      };
      const result = maskProductionData({ data: obj }) as Record<string, unknown>;
      expect(result.inputTokens).toBe(150);
      expect(result.outputTokens).toBe(300);
      expect(result.totalTokens).toBe(450);
      expect(result.costUsd).toBe(0.0045);
      expect(result.durationMs).toBe(1200);
      expect(result.turnNumber).toBe(3);
    });

    it('preserves model name (short string in safe key)', () => {
      const obj = {
        model: 'claude-3-opus-20240229',
        sdkVersion: '0.2.42',
        environment: 'production',
      };
      const result = maskProductionData({ data: obj }) as Record<string, unknown>;
      expect(result.model).toBe('claude-3-opus-20240229');
      expect(result.sdkVersion).toBe('0.2.42');
      expect(result.environment).toBe('production');
    });

    it('preserves boolean values in safe keys', () => {
      const obj = {
        isError: true,
        thinkingEnabled: false,
      };
      const result = maskProductionData({ data: obj }) as Record<string, unknown>;
      expect(result.isError).toBe(true);
      expect(result.thinkingEnabled).toBe(false);
    });

    it('preserves numeric values in non-safe keys', () => {
      // Numbers are safe everywhere (counts, flags)
      const obj = {
        someCustomCounter: 42,
        retryCount: 3,
      };
      const result = maskProductionData({ data: obj }) as Record<string, unknown>;
      expect(result.someCustomCounter).toBe(42);
      expect(result.retryCount).toBe(3);
    });

    // --- Nested objects ---

    it('handles nested objects with mixed content', () => {
      const obj = {
        usage: {
          input: 150,
          output: 300,
          total: 450,
        },
        conversationId: 'conv_abc123',
        query: 'Tell me about quantum physics',
      };
      const result = maskProductionData({ data: obj }) as Record<string, unknown>;
      const usage = result.usage as Record<string, unknown>;
      expect(usage.input).toBe(150);
      expect(usage.output).toBe(300);
      expect(usage.total).toBe(450);
      expect(result.conversationId).toBe('conv_abc123');
      expect(result.query).toBe('[REDACTED]');
    });

    // --- Arrays ---

    it('handles arrays by masking each element', () => {
      const arr = ['short-id', 'This is a long conversation message that should be redacted because it looks like user content', 42];
      const result = maskProductionData({ data: arr }) as unknown[];
      expect(result[0]).toBe('short-id');
      expect(result[1]).toBe('[REDACTED]');
      expect(result[2]).toBe(42);
    });

    // --- Redacts unknown string fields ---

    it('redacts string values in non-safe keys', () => {
      const obj = {
        userMessage: 'What is the meaning of life?',
        assistantReply: 'The meaning of life is...',
      };
      const result = maskProductionData({ data: obj }) as Record<string, unknown>;
      expect(result.userMessage).toBe('[REDACTED]');
      expect(result.assistantReply).toBe('[REDACTED]');
    });
  });

  describe('when masking is DISABLED (development)', () => {
    beforeEach(async () => {
      vi.resetModules();
      // No LANGFUSE_MASK_CONTENT set — development mode
      delete process.env.LANGFUSE_MASK_CONTENT;

      vi.doMock('@langfuse/tracing', () => ({
        startActiveObservation: vi.fn(),
        startObservation: vi.fn(),
        propagateAttributes: vi.fn(),
        setLangfuseTracerProvider: vi.fn(),
        getLangfuseTracerProvider: vi.fn(),
        getActiveTraceId: vi.fn(),
      }));
      vi.doMock('@langfuse/otel', () => ({
        LangfuseSpanProcessor: vi.fn().mockImplementation(() => ({})),
      }));
      vi.doMock('@opentelemetry/sdk-trace-node', () => ({
        NodeTracerProvider: vi.fn().mockImplementation(() => ({
          register: vi.fn(),
        })),
      }));
      vi.doMock('@langfuse/client', () => ({
        LangfuseClient: vi.fn().mockImplementation(() => ({})),
      }));
      vi.doMock('@opentelemetry/resources', () => ({
        resourceFromAttributes: vi.fn(),
      }));
      vi.doMock('@opentelemetry/semantic-conventions', () => ({
        ATTR_SERVICE_NAME: 'service.name',
        ATTR_SERVICE_VERSION: 'service.version',
      }));

      const mod = await import(
        '../../../src-tauri/sidecar/observability/langfuse-init.mjs'
      );
      maskProductionData = mod._maskProductionData;
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('returns data unchanged when masking is disabled', () => {
      const data = {
        query: 'What is the weather?',
        response: 'The weather is sunny today in San Francisco.',
        usage: { input: 150, output: 300 },
        model: 'claude-3-opus',
      };
      expect(maskProductionData({ data })).toEqual(data);
    });

    it('returns long strings unchanged when masking is disabled', () => {
      const longText = 'This is a very long user message that would be redacted in production but should pass through in development mode for debugging purposes.';
      expect(maskProductionData({ data: longText })).toBe(longText);
    });
  });
});
