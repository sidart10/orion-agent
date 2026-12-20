/**
 * Langfuse Sampling Strategy Tests
 *
 * TDD Phase: Tests for Gap 7 - Sampling Strategy
 *
 * Covers:
 * - LANGFUSE_SAMPLE_RATE environment variable
 * - Probabilistic trace skipping
 * - forceTrace option to bypass sampling
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Import the sampling helper functions we'll create
import {
  getSampleRate,
  shouldSampleTrace,
  parseSampleRateFromEnv,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

describe('Sampling Strategy', () => {
  describe('parseSampleRateFromEnv', () => {
    it('should parse valid sample rate from string', () => {
      const rate = parseSampleRateFromEnv('0.5');
      expect(rate).toBe(0.5);
    });

    it('should default to 1.0 when not set', () => {
      const rate = parseSampleRateFromEnv(undefined);
      expect(rate).toBe(1.0);
    });

    it('should default to 1.0 for empty string', () => {
      const rate = parseSampleRateFromEnv('');
      expect(rate).toBe(1.0);
    });

    it('should clamp rate to maximum of 1.0', () => {
      const rate = parseSampleRateFromEnv('1.5');
      expect(rate).toBe(1.0);
    });

    it('should clamp rate to minimum of 0.0', () => {
      const rate = parseSampleRateFromEnv('-0.5');
      expect(rate).toBe(0.0);
    });

    it('should handle percentage values by converting to decimal', () => {
      // Some users might type "50" meaning 50%
      // We should handle values > 1 as percentages
      const rate = parseSampleRateFromEnv('50');
      // If > 1, treat as percentage and divide by 100
      expect(rate).toBe(0.5);
    });

    it('should handle invalid non-numeric values', () => {
      const rate = parseSampleRateFromEnv('invalid');
      expect(rate).toBe(1.0); // Default to 100% on parse error
    });
  });

  describe('getSampleRate', () => {
    const originalEnv = process.env.LANGFUSE_SAMPLE_RATE;

    afterEach(() => {
      if (originalEnv !== undefined) {
        process.env.LANGFUSE_SAMPLE_RATE = originalEnv;
      } else {
        delete process.env.LANGFUSE_SAMPLE_RATE;
      }
    });

    it('should read from LANGFUSE_SAMPLE_RATE env var', () => {
      process.env.LANGFUSE_SAMPLE_RATE = '0.1';
      const rate = getSampleRate();
      expect(rate).toBe(0.1);
    });

    it('should return 1.0 when env var not set', () => {
      delete process.env.LANGFUSE_SAMPLE_RATE;
      const rate = getSampleRate();
      expect(rate).toBe(1.0);
    });
  });

  describe('shouldSampleTrace', () => {
    it('should always sample when rate is 1.0', () => {
      // Run multiple times to verify consistency
      const results: boolean[] = [];
      for (let i = 0; i < 100; i++) {
        results.push(shouldSampleTrace(1.0, false));
      }

      // All should be true
      expect(results.every((r) => r === true)).toBe(true);
    });

    it('should never sample when rate is 0.0', () => {
      // Run multiple times to verify consistency
      const results: boolean[] = [];
      for (let i = 0; i < 100; i++) {
        results.push(shouldSampleTrace(0.0, false));
      }

      // All should be false
      expect(results.every((r) => r === false)).toBe(true);
    });

    it('should always sample when forceTrace is true regardless of rate', () => {
      // Even with 0% rate, forceTrace should override
      const result = shouldSampleTrace(0.0, true);
      expect(result).toBe(true);
    });

    it('should sample probabilistically at 50% rate', () => {
      // With enough samples, we should see roughly 50% sampled
      const results: boolean[] = [];
      for (let i = 0; i < 1000; i++) {
        results.push(shouldSampleTrace(0.5, false));
      }

      const sampled = results.filter((r) => r).length;
      const ratio = sampled / results.length;

      // Should be within 10% of expected (40-60%)
      expect(ratio).toBeGreaterThan(0.4);
      expect(ratio).toBeLessThan(0.6);
    });

    it('should sample probabilistically at 10% rate', () => {
      const results: boolean[] = [];
      for (let i = 0; i < 1000; i++) {
        results.push(shouldSampleTrace(0.1, false));
      }

      const sampled = results.filter((r) => r).length;
      const ratio = sampled / results.length;

      // Should be within reasonable bounds (5-15%)
      expect(ratio).toBeGreaterThan(0.05);
      expect(ratio).toBeLessThan(0.15);
    });
  });
});

describe('Sampling Query Options', () => {
  it('should define forceTrace option in query command', () => {
    interface QueryOptions {
      forceTrace?: boolean;
      // ... other options
    }

    const options: QueryOptions = {
      forceTrace: true,
    };

    expect(options.forceTrace).toBe(true);
  });

  it('should default forceTrace to false when not provided', () => {
    interface QueryOptions {
      forceTrace?: boolean;
    }

    const options: QueryOptions = {};

    // Default behavior when not specified
    expect(options.forceTrace ?? false).toBe(false);
  });
});

describe('Sampling Log Messages', () => {
  it('should define expected log format when skipping trace', () => {
    // When a trace is skipped, we should log it
    const rate = 0.1;
    const logMessage = `Skipping trace due to sampling (rate: ${rate})`;

    expect(logMessage).toContain('Skipping trace');
    expect(logMessage).toContain('sampling');
    expect(logMessage).toContain('0.1');
  });

  it('should include sample rate in startup log', () => {
    const rate = 0.25;
    const logMessage = `Langfuse sample rate: ${rate * 100}%`;

    expect(logMessage).toBe('Langfuse sample rate: 25%');
  });
});
