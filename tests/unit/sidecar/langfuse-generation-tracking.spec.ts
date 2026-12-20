/**
 * Langfuse Generation Tracking Tests
 *
 * TDD RED Phase: Tests for LLM generation tracking including
 * token usage extraction and result data cleanup.
 *
 * These tests will FAIL because:
 * - The module 'src-tauri/sidecar/observability/langfuse-helpers.mjs' does not exist yet
 *
 * Generation tracking provides:
 * - Token usage extraction from API responses
 * - Cost calculation based on token counts
 * - Result data sanitization (remove PII, large blobs)
 * - Model parameter extraction
 */

import { describe, it, expect } from 'vitest';

// This import will FAIL - module doesn't exist yet
import {
  extractTokenUsage,
  calculateCost,
  sanitizeResultData,
  extractModelParams,
  createGenerationMetadata,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

describe('Generation Tracking', () => {
  describe('extractTokenUsage', () => {
    it('should extract token usage from Claude API response', () => {
      const response = {
        usage: {
          input_tokens: 100,
          output_tokens: 50,
        },
      };

      const usage = extractTokenUsage(response);

      expect(usage.promptTokens).toBe(100);
      expect(usage.completionTokens).toBe(50);
      expect(usage.totalTokens).toBe(150);
    });

    it('should handle camelCase token fields', () => {
      const response = {
        usage: {
          inputTokens: 200,
          outputTokens: 100,
        },
      };

      const usage = extractTokenUsage(response);

      expect(usage.promptTokens).toBe(200);
      expect(usage.completionTokens).toBe(100);
    });

    it('should handle missing usage field', () => {
      const response = {};

      const usage = extractTokenUsage(response);

      expect(usage.promptTokens).toBe(0);
      expect(usage.completionTokens).toBe(0);
      expect(usage.totalTokens).toBe(0);
    });

    it('should handle null response', () => {
      const usage = extractTokenUsage(null);

      expect(usage.promptTokens).toBe(0);
      expect(usage.completionTokens).toBe(0);
    });

    it('should extract cache tokens when present', () => {
      const response = {
        usage: {
          input_tokens: 1000,
          output_tokens: 200,
          cache_creation_input_tokens: 500,
          cache_read_input_tokens: 300,
        },
      };

      const usage = extractTokenUsage(response);

      expect(usage.cacheCreationTokens).toBe(500);
      expect(usage.cacheReadTokens).toBe(300);
    });
  });

  describe('calculateCost', () => {
    it('should calculate cost for Claude Sonnet 4', () => {
      const usage = {
        promptTokens: 1000,
        completionTokens: 500,
        totalTokens: 1500,
      };

      const cost = calculateCost('claude-sonnet-4-20250514', usage);

      // Sonnet 4: $3/M input, $15/M output
      // 1000 * 0.000003 + 500 * 0.000015 = 0.003 + 0.0075 = 0.0105
      expect(cost).toBeCloseTo(0.0105, 4);
    });

    it('should calculate cost for Claude Opus 4.5', () => {
      const usage = {
        promptTokens: 1000,
        completionTokens: 500,
        totalTokens: 1500,
      };

      const cost = calculateCost('claude-opus-4-5-20251101', usage);

      // Opus 4.5: $15/M input, $75/M output
      // 1000 * 0.000015 + 500 * 0.000075 = 0.015 + 0.0375 = 0.0525
      expect(cost).toBeCloseTo(0.0525, 4);
    });

    it('should calculate cost for Claude Haiku 3.5', () => {
      const usage = {
        promptTokens: 10000,
        completionTokens: 5000,
        totalTokens: 15000,
      };

      const cost = calculateCost('claude-3-5-haiku-20241022', usage);

      // Haiku 3.5: $0.80/M input, $4/M output
      // 10000 * 0.0000008 + 5000 * 0.000004 = 0.008 + 0.02 = 0.028
      expect(cost).toBeCloseTo(0.028, 4);
    });

    it('should return 0 for unknown model', () => {
      const usage = {
        promptTokens: 1000,
        completionTokens: 500,
        totalTokens: 1500,
      };

      const cost = calculateCost('unknown-model', usage);

      expect(cost).toBe(0);
    });

    it('should handle zero tokens', () => {
      const usage = {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      };

      const cost = calculateCost('claude-sonnet-4-20250514', usage);

      expect(cost).toBe(0);
    });

    it('should account for cache discount when provided', () => {
      const usage = {
        promptTokens: 1000,
        completionTokens: 500,
        totalTokens: 1500,
        cacheReadTokens: 800, // 80% cache hit
      };

      const cost = calculateCost('claude-sonnet-4-20250514', usage);

      // Cache read is 90% cheaper
      // Regular input: 200 * 0.000003 = 0.0006
      // Cache read: 800 * 0.0000003 = 0.00024
      // Output: 500 * 0.000015 = 0.0075
      // Total: 0.0006 + 0.00024 + 0.0075 = 0.00834
      expect(cost).toBeLessThan(0.0105); // Should be less than non-cached
    });
  });

  describe('sanitizeResultData', () => {
    it('should remove large base64 encoded data', () => {
      const data = {
        message: 'Hello',
        image: 'data:image/png;base64,' + 'A'.repeat(10000),
      };

      const sanitized = sanitizeResultData(data);

      expect(sanitized.message).toBe('Hello');
      expect(sanitized.image).toBe('[base64 data truncated]');
    });

    it('should truncate very long strings', () => {
      const data = {
        content: 'x'.repeat(50000),
      };

      const sanitized = sanitizeResultData(data);

      expect(sanitized.content.length).toBeLessThan(10000);
      expect(sanitized.content).toContain('...[truncated]');
    });

    it('should preserve short content unchanged', () => {
      const data = {
        message: 'Hello, world!',
        count: 42,
        active: true,
      };

      const sanitized = sanitizeResultData(data);

      expect(sanitized).toEqual(data);
    });

    it('should handle nested objects', () => {
      const data = {
        outer: {
          inner: {
            value: 'x'.repeat(50000),
          },
        },
      };

      const sanitized = sanitizeResultData(data);

      expect(sanitized.outer.inner.value).toContain('...[truncated]');
    });

    it('should handle arrays', () => {
      const data = {
        items: [
          { data: 'x'.repeat(50000) },
          { data: 'short' },
        ],
      };

      const sanitized = sanitizeResultData(data);

      expect(sanitized.items[0].data).toContain('...[truncated]');
      expect(sanitized.items[1].data).toBe('short');
    });

    it('should remove sensitive field names', () => {
      const data = {
        apiKey: 'sk-secret-key',
        password: 'supersecret',
        token: 'bearer-token',
        content: 'This is fine',
      };

      const sanitized = sanitizeResultData(data);

      expect(sanitized.apiKey).toBe('[redacted]');
      expect(sanitized.password).toBe('[redacted]');
      expect(sanitized.token).toBe('[redacted]');
      expect(sanitized.content).toBe('This is fine');
    });

    it('should handle null and undefined', () => {
      expect(sanitizeResultData(null)).toBeNull();
      expect(sanitizeResultData(undefined)).toBeUndefined();
    });

    it('should handle circular references gracefully', () => {
      const data: Record<string, unknown> = { a: 1 };
      data.self = data; // Circular reference

      expect(() => sanitizeResultData(data)).not.toThrow();
    });
  });

  describe('extractModelParams', () => {
    it('should extract model from options', () => {
      const options = {
        model: 'claude-sonnet-4-20250514',
        maxTokens: 4096,
      };

      const params = extractModelParams(options);

      expect(params.model).toBe('claude-sonnet-4-20250514');
    });

    it('should extract temperature', () => {
      const options = {
        temperature: 0.7,
      };

      const params = extractModelParams(options);

      expect(params.temperature).toBe(0.7);
    });

    it('should extract maxTokens', () => {
      const options = {
        max_tokens: 8192,
      };

      const params = extractModelParams(options);

      expect(params.maxTokens).toBe(8192);
    });

    it('should handle camelCase and snake_case', () => {
      const options1 = { maxTokens: 1000 };
      const options2 = { max_tokens: 1000 };

      expect(extractModelParams(options1).maxTokens).toBe(1000);
      expect(extractModelParams(options2).maxTokens).toBe(1000);
    });

    it('should extract top_p when present', () => {
      const options = {
        top_p: 0.9,
      };

      const params = extractModelParams(options);

      expect(params.topP).toBe(0.9);
    });

    it('should return empty object for missing options', () => {
      const params = extractModelParams(null);

      expect(params).toEqual({});
    });

    it('should extract thinking budget when present', () => {
      const options = {
        thinking: {
          type: 'enabled',
          budget_tokens: 10000,
        },
      };

      const params = extractModelParams(options);

      expect(params.thinkingEnabled).toBe(true);
      expect(params.thinkingBudget).toBe(10000);
    });
  });

  describe('createGenerationMetadata', () => {
    it('should combine all generation metadata', () => {
      const response = {
        usage: {
          input_tokens: 500,
          output_tokens: 200,
        },
        model: 'claude-sonnet-4-20250514',
      };

      const options = {
        maxTokens: 4096,
        temperature: 0.5,
      };

      const metadata = createGenerationMetadata(response, options);

      expect(metadata.usage.promptTokens).toBe(500);
      expect(metadata.usage.completionTokens).toBe(200);
      expect(metadata.model).toBe('claude-sonnet-4-20250514');
      expect(metadata.modelParams.maxTokens).toBe(4096);
      expect(metadata.modelParams.temperature).toBe(0.5);
      expect(metadata.costUsd).toBeGreaterThan(0);
    });

    it('should include latency when provided', () => {
      const response = {
        usage: { input_tokens: 100, output_tokens: 50 },
      };

      const metadata = createGenerationMetadata(response, {}, { latencyMs: 1500 });

      expect(metadata.latencyMs).toBe(1500);
    });

    it('should include request ID when provided', () => {
      const response = {
        usage: { input_tokens: 100, output_tokens: 50 },
      };

      const metadata = createGenerationMetadata(response, {}, { requestId: 'req_123' });

      expect(metadata.requestId).toBe('req_123');
    });
  });
});
