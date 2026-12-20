/**
 * Langfuse Error Categorization Tests
 *
 * TDD RED Phase: Tests for categorizeError() function that maps
 * error codes to Langfuse-compatible error categories.
 *
 * These tests will FAIL because:
 * - The module 'src-tauri/sidecar/observability/langfuse-helpers.mjs' does not exist yet
 *
 * Error categories for Langfuse metadata:
 * - api_error: Anthropic API failures
 * - rate_limit: Rate limiting errors
 * - auth_error: Authentication/authorization failures
 * - timeout: Request timeouts
 * - validation_error: Input validation failures
 * - tool_error: Tool execution failures
 * - network_error: Network connectivity issues
 * - internal_error: Internal SDK/sidecar errors
 * - unknown: Uncategorized errors
 */

import { describe, it, expect } from 'vitest';

// This import will FAIL - module doesn't exist yet
import {
  categorizeError,
  getErrorMetadata,
  isRetryableError,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

describe('Error Categorization', () => {
  describe('categorizeError - API errors', () => {
    it('should categorize API_ERROR as api_error', () => {
      const result = categorizeError('API_ERROR');
      expect(result).toBe('api_error');
    });

    it('should categorize ANTHROPIC_ERROR as api_error', () => {
      const result = categorizeError('ANTHROPIC_ERROR');
      expect(result).toBe('api_error');
    });

    it('should categorize INVALID_REQUEST as api_error', () => {
      const result = categorizeError('INVALID_REQUEST');
      expect(result).toBe('api_error');
    });

    it('should categorize OVERLOADED as api_error', () => {
      const result = categorizeError('OVERLOADED');
      expect(result).toBe('api_error');
    });
  });

  describe('categorizeError - Rate limit errors', () => {
    it('should categorize RATE_LIMIT as rate_limit', () => {
      const result = categorizeError('RATE_LIMIT');
      expect(result).toBe('rate_limit');
    });

    it('should categorize RATE_LIMITED as rate_limit', () => {
      const result = categorizeError('RATE_LIMITED');
      expect(result).toBe('rate_limit');
    });

    it('should categorize TOO_MANY_REQUESTS as rate_limit', () => {
      const result = categorizeError('TOO_MANY_REQUESTS');
      expect(result).toBe('rate_limit');
    });

    it('should categorize 429 status code as rate_limit', () => {
      const result = categorizeError('HTTP_429');
      expect(result).toBe('rate_limit');
    });
  });

  describe('categorizeError - Auth errors', () => {
    it('should categorize AUTH_ERROR as auth_error', () => {
      const result = categorizeError('AUTH_ERROR');
      expect(result).toBe('auth_error');
    });

    it('should categorize INVALID_API_KEY as auth_error', () => {
      const result = categorizeError('INVALID_API_KEY');
      expect(result).toBe('auth_error');
    });

    it('should categorize UNAUTHORIZED as auth_error', () => {
      const result = categorizeError('UNAUTHORIZED');
      expect(result).toBe('auth_error');
    });

    it('should categorize PERMISSION_DENIED as auth_error', () => {
      const result = categorizeError('PERMISSION_DENIED');
      expect(result).toBe('auth_error');
    });

    it('should categorize HTTP_401 as auth_error', () => {
      const result = categorizeError('HTTP_401');
      expect(result).toBe('auth_error');
    });

    it('should categorize HTTP_403 as auth_error', () => {
      const result = categorizeError('HTTP_403');
      expect(result).toBe('auth_error');
    });
  });

  describe('categorizeError - Timeout errors', () => {
    it('should categorize TIMEOUT as timeout', () => {
      const result = categorizeError('TIMEOUT');
      expect(result).toBe('timeout');
    });

    it('should categorize REQUEST_TIMEOUT as timeout', () => {
      const result = categorizeError('REQUEST_TIMEOUT');
      expect(result).toBe('timeout');
    });

    it('should categorize ETIMEDOUT as timeout', () => {
      const result = categorizeError('ETIMEDOUT');
      expect(result).toBe('timeout');
    });

    it('should categorize DEADLINE_EXCEEDED as timeout', () => {
      const result = categorizeError('DEADLINE_EXCEEDED');
      expect(result).toBe('timeout');
    });
  });

  describe('categorizeError - Validation errors', () => {
    it('should categorize VALIDATION_ERROR as validation_error', () => {
      const result = categorizeError('VALIDATION_ERROR');
      expect(result).toBe('validation_error');
    });

    it('should categorize INVALID_INPUT as validation_error', () => {
      const result = categorizeError('INVALID_INPUT');
      expect(result).toBe('validation_error');
    });

    it('should categorize SCHEMA_ERROR as validation_error', () => {
      const result = categorizeError('SCHEMA_ERROR');
      expect(result).toBe('validation_error');
    });

    it('should categorize HTTP_400 as validation_error', () => {
      const result = categorizeError('HTTP_400');
      expect(result).toBe('validation_error');
    });
  });

  describe('categorizeError - Tool errors', () => {
    it('should categorize TOOL_ERROR as tool_error', () => {
      const result = categorizeError('TOOL_ERROR');
      expect(result).toBe('tool_error');
    });

    it('should categorize TOOL_EXECUTION_ERROR as tool_error', () => {
      const result = categorizeError('TOOL_EXECUTION_ERROR');
      expect(result).toBe('tool_error');
    });

    it('should categorize TOOL_NOT_FOUND as tool_error', () => {
      const result = categorizeError('TOOL_NOT_FOUND');
      expect(result).toBe('tool_error');
    });

    it('should categorize ENOENT as tool_error', () => {
      // File not found during tool execution
      const result = categorizeError('ENOENT');
      expect(result).toBe('tool_error');
    });

    it('should categorize EACCES as tool_error', () => {
      // Permission denied during file access
      const result = categorizeError('EACCES');
      expect(result).toBe('tool_error');
    });
  });

  describe('categorizeError - Network errors', () => {
    it('should categorize NETWORK_ERROR as network_error', () => {
      const result = categorizeError('NETWORK_ERROR');
      expect(result).toBe('network_error');
    });

    it('should categorize ECONNREFUSED as network_error', () => {
      const result = categorizeError('ECONNREFUSED');
      expect(result).toBe('network_error');
    });

    it('should categorize ENOTFOUND as network_error', () => {
      const result = categorizeError('ENOTFOUND');
      expect(result).toBe('network_error');
    });

    it('should categorize ECONNRESET as network_error', () => {
      const result = categorizeError('ECONNRESET');
      expect(result).toBe('network_error');
    });

    it('should categorize CONNECTION_CLOSED as network_error', () => {
      const result = categorizeError('CONNECTION_CLOSED');
      expect(result).toBe('network_error');
    });
  });

  describe('categorizeError - Internal errors', () => {
    it('should categorize INTERNAL_ERROR as internal_error', () => {
      const result = categorizeError('INTERNAL_ERROR');
      expect(result).toBe('internal_error');
    });

    it('should categorize SDK_ERROR as internal_error', () => {
      const result = categorizeError('SDK_ERROR');
      expect(result).toBe('internal_error');
    });

    it('should categorize HTTP_500 as internal_error', () => {
      const result = categorizeError('HTTP_500');
      expect(result).toBe('internal_error');
    });

    it('should categorize HTTP_502 as internal_error', () => {
      const result = categorizeError('HTTP_502');
      expect(result).toBe('internal_error');
    });

    it('should categorize HTTP_503 as internal_error', () => {
      const result = categorizeError('HTTP_503');
      expect(result).toBe('internal_error');
    });
  });

  describe('categorizeError - Unknown errors', () => {
    it('should categorize unknown codes as unknown', () => {
      const result = categorizeError('SOME_RANDOM_ERROR');
      expect(result).toBe('unknown');
    });

    it('should categorize empty string as unknown', () => {
      const result = categorizeError('');
      expect(result).toBe('unknown');
    });

    it('should categorize null as unknown', () => {
      const result = categorizeError(null);
      expect(result).toBe('unknown');
    });

    it('should categorize undefined as unknown', () => {
      const result = categorizeError(undefined);
      expect(result).toBe('unknown');
    });
  });

  describe('getErrorMetadata', () => {
    it('should return full error metadata object', () => {
      const error = new Error('Something went wrong');
      error.name = 'APIError';
      // @ts-expect-error - Adding custom property
      error.code = 'API_ERROR';

      const metadata = getErrorMetadata(error);

      expect(metadata.category).toBe('api_error');
      expect(metadata.code).toBe('API_ERROR');
      expect(metadata.message).toBe('Something went wrong');
      expect(metadata.name).toBe('APIError');
    });

    it('should extract status code from error', () => {
      const error = new Error('Rate limited');
      // @ts-expect-error - Adding custom property
      error.status = 429;
      // @ts-expect-error - Adding custom property
      error.code = 'RATE_LIMIT';

      const metadata = getErrorMetadata(error);

      expect(metadata.status).toBe(429);
      expect(metadata.category).toBe('rate_limit');
    });

    it('should include stack trace in metadata', () => {
      const error = new Error('Test error');

      const metadata = getErrorMetadata(error);

      expect(metadata.stack).toBeDefined();
      expect(metadata.stack).toContain('Error: Test error');
    });

    it('should handle errors without code', () => {
      const error = new Error('Generic error');

      const metadata = getErrorMetadata(error);

      expect(metadata.category).toBe('unknown');
      expect(metadata.code).toBeUndefined();
    });

    it('should handle non-Error objects', () => {
      const metadata = getErrorMetadata('string error');

      expect(metadata.message).toBe('string error');
      expect(metadata.category).toBe('unknown');
    });
  });

  describe('isRetryableError', () => {
    it('should return true for rate_limit errors', () => {
      expect(isRetryableError('RATE_LIMIT')).toBe(true);
    });

    it('should return true for timeout errors', () => {
      expect(isRetryableError('TIMEOUT')).toBe(true);
    });

    it('should return true for network errors', () => {
      expect(isRetryableError('ECONNRESET')).toBe(true);
    });

    it('should return true for overloaded errors', () => {
      expect(isRetryableError('OVERLOADED')).toBe(true);
    });

    it('should return true for 5xx errors', () => {
      expect(isRetryableError('HTTP_502')).toBe(true);
      expect(isRetryableError('HTTP_503')).toBe(true);
    });

    it('should return false for auth errors', () => {
      expect(isRetryableError('AUTH_ERROR')).toBe(false);
    });

    it('should return false for validation errors', () => {
      expect(isRetryableError('VALIDATION_ERROR')).toBe(false);
    });

    it('should return false for tool errors', () => {
      expect(isRetryableError('TOOL_ERROR')).toBe(false);
    });

    it('should return false for unknown errors', () => {
      expect(isRetryableError('UNKNOWN_ERROR')).toBe(false);
    });
  });
});
