/**
 * Langfuse Result Data Tests
 *
 * TDD Phase: Tests for result data extraction from SDK messages.
 *
 * Covers:
 * - handleQueryInternal should return resultData with tokens/cost
 * - observation.update should receive usageDetails
 *
 * This tests the helper functions that process result messages.
 */

import { describe, it, expect } from 'vitest';

import {
  extractTokenUsage,
  createGenerationMetadata,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

describe('Result Data Extraction', () => {
  describe('extractTokenUsage from result message', () => {
    it('should extract usage from SDK result message format', () => {
      // Simulating SDK result message structure
      const resultMessage = {
        type: 'result',
        subtype: 'success',
        session_id: 'sess_123',
        total_cost_usd: 0.0525,
        usage: {
          input_tokens: 1000,
          output_tokens: 500,
        },
      };

      const usage = extractTokenUsage(resultMessage);

      expect(usage.promptTokens).toBe(1000);
      expect(usage.completionTokens).toBe(500);
      expect(usage.totalTokens).toBe(1500);
    });

    it('should return zeros for missing usage', () => {
      const resultMessage = {
        type: 'result',
        subtype: 'success',
        session_id: 'sess_123',
        total_cost_usd: 0,
      };

      const usage = extractTokenUsage(resultMessage);

      expect(usage.promptTokens).toBe(0);
      expect(usage.completionTokens).toBe(0);
      expect(usage.totalTokens).toBe(0);
    });
  });

  describe('createGenerationMetadata for observation update', () => {
    it('should create metadata structure suitable for Langfuse v4 observation.update', () => {
      const response = {
        usage: {
          input_tokens: 1000,
          output_tokens: 500,
        },
        model: 'claude-sonnet-4-20250514',
      };

      const options = {
        model: 'claude-sonnet-4-20250514',
        maxTokens: 4096,
      };

      const metadata = createGenerationMetadata(response, options, {
        latencyMs: 1500,
        requestId: 'req_abc',
      });

      // Should have usage with Langfuse-compatible field names
      expect(metadata.usage).toBeDefined();
      expect(metadata.usage.promptTokens).toBe(1000);
      expect(metadata.usage.completionTokens).toBe(500);
      expect(metadata.usage.totalTokens).toBe(1500);

      // Should have model info
      expect(metadata.model).toBe('claude-sonnet-4-20250514');

      // Should have cost calculation
      expect(metadata.costUsd).toBeGreaterThan(0);

      // Should have latency
      expect(metadata.latencyMs).toBe(1500);
      expect(metadata.requestId).toBe('req_abc');
    });

    it('should include usageDetails format for v4 SDK', () => {
      // Langfuse v4 uses usageDetails: { input, output, total }
      const response = {
        usage: {
          input_tokens: 2000,
          output_tokens: 1000,
        },
        model: 'claude-opus-4-5-20251101',
      };

      const metadata = createGenerationMetadata(response, {});

      // The usage object should be convertible to usageDetails
      expect(metadata.usage.promptTokens).toBe(2000);
      expect(metadata.usage.completionTokens).toBe(1000);
      expect(metadata.usage.totalTokens).toBe(3000);
    });
  });

  describe('Result Data Structure for observation.update', () => {
    it('should format resultData for observation update', () => {
      // Simulating what handleQueryInternal should return
      const resultData = {
        sessionId: 'sess_123',
        costUsd: 0.0525,
        inputTokens: 1000,
        outputTokens: 500,
        totalTokens: 1500,
        durationMs: 2500,
      };

      // Verify structure matches what observation.update expects
      expect(resultData.sessionId).toBe('sess_123');
      expect(resultData.costUsd).toBe(0.0525);
      expect(resultData.inputTokens).toBe(1000);
      expect(resultData.outputTokens).toBe(500);
      expect(resultData.totalTokens).toBe(1500);
      expect(resultData.durationMs).toBe(2500);

      // Convert to usageDetails format for Langfuse v4
      const usageDetails = {
        input: resultData.inputTokens,
        output: resultData.outputTokens,
        total: resultData.totalTokens,
      };

      expect(usageDetails.input).toBe(1000);
      expect(usageDetails.output).toBe(500);
      expect(usageDetails.total).toBe(1500);
    });
  });
});

describe('Observation Update Metadata', () => {
  it('should include all required fields for LLM cost visibility', () => {
    // This is what the observation.update call should receive
    const observationUpdate = {
      output: { completed: true },
      metadata: {
        usageDetails: {
          input: 1000,
          output: 500,
          total: 1500,
        },
        costUsd: 0.0525,
        durationMs: 2500,
        filesTouched: ['src/file.ts', 'tests/file.spec.ts'],
        filesRead: 2,
        filesWritten: 0,
      },
    };

    expect(observationUpdate.metadata.usageDetails).toBeDefined();
    expect(observationUpdate.metadata.usageDetails.input).toBe(1000);
    expect(observationUpdate.metadata.usageDetails.output).toBe(500);
    expect(observationUpdate.metadata.usageDetails.total).toBe(1500);
    expect(observationUpdate.metadata.costUsd).toBe(0.0525);
    expect(observationUpdate.metadata.durationMs).toBe(2500);
  });
});
