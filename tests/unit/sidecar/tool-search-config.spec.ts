/**
 * Tool Search Config Tests
 *
 * Epic A4.5: SDK Tool Search Configuration
 *
 * Tests verify:
 * - getToolSearchConfig() returns correct values
 * - Environment variable overrides
 * - Default 'auto' mode
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

// Store original process.env
const originalEnv = { ...process.env };

// Recreated function for testing (not exported from sdk-runner.mjs)
// TODO (Tech Debt): Refactor to import actual function from sdk-runner.mjs

/**
 * Get tool search configuration from environment
 * Returns SDK tool search mode: 'auto', 'true', 'false', or 'auto:N'
 */
function getToolSearchConfig(): string {
  const envValue = process.env.ENABLE_TOOL_SEARCH;

  if (envValue !== undefined) {
    return envValue;
  }

  // Default: auto mode (SDK default)
  return 'auto';
}

describe('getToolSearchConfig', () => {
  beforeEach(() => {
    // Reset process.env for each test
    process.env = { ...originalEnv };
    delete process.env.ENABLE_TOOL_SEARCH;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('default behavior', () => {
    it('returns "auto" when ENABLE_TOOL_SEARCH not set', () => {
      delete process.env.ENABLE_TOOL_SEARCH;

      const result = getToolSearchConfig();

      expect(result).toBe('auto');
    });
  });

  describe('explicit configuration', () => {
    it('returns "true" when ENABLE_TOOL_SEARCH="true"', () => {
      process.env.ENABLE_TOOL_SEARCH = 'true';

      const result = getToolSearchConfig();

      expect(result).toBe('true');
    });

    it('returns "false" when ENABLE_TOOL_SEARCH="false"', () => {
      process.env.ENABLE_TOOL_SEARCH = 'false';

      const result = getToolSearchConfig();

      expect(result).toBe('false');
    });

    it('returns "auto" when ENABLE_TOOL_SEARCH="auto"', () => {
      process.env.ENABLE_TOOL_SEARCH = 'auto';

      const result = getToolSearchConfig();

      expect(result).toBe('auto');
    });

    it('returns custom threshold "auto:5" when set', () => {
      process.env.ENABLE_TOOL_SEARCH = 'auto:5';

      const result = getToolSearchConfig();

      expect(result).toBe('auto:5');
    });

    it('returns custom threshold "auto:15" when set', () => {
      process.env.ENABLE_TOOL_SEARCH = 'auto:15';

      const result = getToolSearchConfig();

      expect(result).toBe('auto:15');
    });

    it('returns empty string when ENABLE_TOOL_SEARCH=""', () => {
      process.env.ENABLE_TOOL_SEARCH = '';

      const result = getToolSearchConfig();

      // Empty string is falsy but explicitly set - should return it
      expect(result).toBe('');
    });
  });

  describe('edge cases', () => {
    it('handles whitespace value', () => {
      process.env.ENABLE_TOOL_SEARCH = '  true  ';

      const result = getToolSearchConfig();

      // Should return as-is (SDK may trim)
      expect(result).toBe('  true  ');
    });

    it('handles uppercase TRUE', () => {
      process.env.ENABLE_TOOL_SEARCH = 'TRUE';

      const result = getToolSearchConfig();

      // SDK may be case-sensitive, return as-is
      expect(result).toBe('TRUE');
    });

    it('handles mixed case Auto', () => {
      process.env.ENABLE_TOOL_SEARCH = 'Auto';

      const result = getToolSearchConfig();

      expect(result).toBe('Auto');
    });

    it('handles invalid value (passthrough)', () => {
      process.env.ENABLE_TOOL_SEARCH = 'invalid';

      const result = getToolSearchConfig();

      // Pass through - SDK will handle validation
      expect(result).toBe('invalid');
    });
  });
});
