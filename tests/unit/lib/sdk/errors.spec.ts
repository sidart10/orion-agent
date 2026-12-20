/**
 * Tests for SDK error handling utilities
 *
 * Covers:
 * - classifySidecarError(): all keyword branches + default fallthrough
 * - getUserFriendlyMessage(): plain Error + OrionError inputs
 * - isSidecarError(): true/false classification
 * - overloaded/529 pattern in ERROR_PATTERNS via wrapSdkError()
 */

import { describe, it, expect } from 'vitest';
import { OrionError, ErrorCodeMap } from '@/lib/sdk/types';
import {
  getUserFriendlyMessage,
  classifySidecarError,
  isSidecarError,
  wrapSdkError,
} from '@/lib/sdk/errors';

// =============================================================================
// classifySidecarError()
// =============================================================================

describe('classifySidecarError', () => {
  it('returns Node.js install message for "node.js not found"', () => {
    const result = classifySidecarError('Node.js not found on this system');
    expect(result).toContain('Node.js 20+');
    expect(result).toContain('nodejs.org');
  });

  it('returns Node.js install message for node ENOENT', () => {
    const result = classifySidecarError('spawn node ENOENT');
    expect(result).toContain('Node.js 20+');
    expect(result).toContain('nodejs.org');
  });

  it('returns reinstall message for "sidecar script not found"', () => {
    const result = classifySidecarError('Sidecar script not found at expected path');
    expect(result).toContain('missing');
    expect(result).toContain('reinstall');
  });

  it('returns reinstall message for sdk-runner references', () => {
    const result = classifySidecarError('Error loading sdk-runner.mjs');
    expect(result).toContain('missing');
    expect(result).toContain('reinstall');
  });

  it('returns spawn failure message', () => {
    const result = classifySidecarError('Failed to spawn sidecar process');
    expect(result).toContain('AI engine');
    expect(result).toContain('Node.js');
  });

  it('returns version upgrade message for Node.js 20+', () => {
    const result = classifySidecarError('Node.js 20+ required but found v18.0.0');
    expect(result).toContain('too old');
    expect(result).toContain('Node.js 20+');
  });

  it('returns proxy unavailable message', () => {
    const result = classifySidecarError('proxy service unavailable');
    expect(result).toContain('temporarily unavailable');
  });

  it('returns proxy unavailable message for proxy_error', () => {
    const result = classifySidecarError('Got proxy_error from backend');
    expect(result).toContain('temporarily unavailable');
  });

  it('passes through unrecognized messages as-is', () => {
    const rawMessage = 'Something completely unexpected happened';
    const result = classifySidecarError(rawMessage);
    expect(result).toBe(rawMessage);
  });

  it('is case-insensitive', () => {
    const result = classifySidecarError('NODE.JS NOT FOUND');
    expect(result).toContain('Node.js 20+');
  });

  it('returns setup message for "device not linked"', () => {
    const result = classifySidecarError('Device not linked to any account');
    expect(result).toContain('still setting up');
  });

  it('returns setup message for DEVICE_NOT_LINKED', () => {
    const result = classifySidecarError('Error: DEVICE_NOT_LINKED');
    expect(result).toContain('still setting up');
  });

  it('returns setup message for "subscription required"', () => {
    const result = classifySidecarError('Subscription required for this operation');
    expect(result).toContain('Setting up your account');
  });

  it('returns setup message for SUBSCRIPTION_REQUIRED', () => {
    const result = classifySidecarError('SUBSCRIPTION_REQUIRED');
    expect(result).toContain('Setting up your account');
  });

  it('returns neutral credits message for "credits exhausted"', () => {
    const result = classifySidecarError('credits exhausted');
    expect(result).toContain('No credits available');
    expect(result).toContain('Billing Settings');
  });
});

// =============================================================================
// getUserFriendlyMessage()
// =============================================================================

describe('getUserFriendlyMessage', () => {
  describe('with OrionError inputs', () => {
    it('returns network error message', () => {
      const error = new OrionError(ErrorCodeMap.NETWORK_ERROR, 'ECONNREFUSED');
      expect(getUserFriendlyMessage(error)).toBe(
        'Unable to reach Claude. Check your internet connection.'
      );
    });

    it('returns auth error message', () => {
      const error = new OrionError(ErrorCodeMap.AUTH_REQUIRED, 'bad key');
      expect(getUserFriendlyMessage(error)).toBe(
        'Invalid API key. Please check your settings.'
      );
    });

    it('returns rate limit message', () => {
      const error = new OrionError(ErrorCodeMap.RATE_LIMITED, '429');
      expect(getUserFriendlyMessage(error)).toBe(
        'Rate limited. Retrying automatically...'
      );
    });

    it('returns timeout message', () => {
      const error = new OrionError(ErrorCodeMap.TIMEOUT_ERROR, 'timed out');
      expect(getUserFriendlyMessage(error)).toBe(
        'Request timed out. Please try again.'
      );
    });

    it('returns budget message', () => {
      const error = new OrionError(ErrorCodeMap.BUDGET_EXCEEDED, 'over budget');
      expect(getUserFriendlyMessage(error)).toBe(
        'Budget limit reached. Check your spending settings.'
      );
    });

    it('returns CLI not found message', () => {
      const error = new OrionError(ErrorCodeMap.CLI_NOT_FOUND, 'missing');
      expect(getUserFriendlyMessage(error)).toBe(
        'Claude CLI not found. Please install it first.'
      );
    });

    it('falls through to classifySidecarError for unknown OrionError codes', () => {
      const error = new OrionError(ErrorCodeMap.SDK_ERROR, 'some sdk error');
      const result = getUserFriendlyMessage(error);
      // SDK_ERROR is not in the switch, so it falls through to classifySidecarError
      // which won't match any keyword, so returns the raw message
      expect(result).toBe('some sdk error');
    });
  });

  describe('with plain Error inputs', () => {
    it('classifies sidecar node.js error', () => {
      const error = new Error('Node.js not found');
      const result = getUserFriendlyMessage(error);
      expect(result).toContain('Node.js 20+');
      expect(result).toContain('nodejs.org');
    });

    it('classifies sidecar spawn error', () => {
      const error = new Error('Failed to spawn sidecar');
      const result = getUserFriendlyMessage(error);
      expect(result).toContain('AI engine');
    });

    it('passes through unrecognized plain Error messages', () => {
      const error = new Error('Random failure');
      const result = getUserFriendlyMessage(error);
      expect(result).toBe('Random failure');
    });

    it('returns default message when error.message is empty', () => {
      const error = new Error('');
      const result = getUserFriendlyMessage(error);
      expect(result).toBe('An unexpected error occurred. Please try again.');
    });
  });
});

// =============================================================================
// isSidecarError()
// =============================================================================

describe('isSidecarError', () => {
  it('returns true for "node.js not found"', () => {
    expect(isSidecarError(new Error('Node.js not found'))).toBe(true);
  });

  it('returns true for "sidecar script not found"', () => {
    expect(isSidecarError(new Error('Sidecar script not found'))).toBe(true);
  });

  it('returns true for sdk-runner references', () => {
    expect(isSidecarError(new Error('Cannot load sdk-runner.mjs'))).toBe(true);
  });

  it('returns true for spawn failures', () => {
    expect(isSidecarError(new Error('Failed to spawn sidecar'))).toBe(true);
  });

  it('returns true for version requirement errors', () => {
    expect(isSidecarError(new Error('Node.js 20+ required'))).toBe(true);
  });

  it('returns true for node ENOENT', () => {
    expect(isSidecarError(new Error('spawn node ENOENT'))).toBe(true);
  });

  it('returns false for generic errors', () => {
    expect(isSidecarError(new Error('Something else broke'))).toBe(false);
  });

  it('returns false for rate limit errors', () => {
    expect(isSidecarError(new Error('Rate limited 429'))).toBe(false);
  });

  it('returns false for empty message', () => {
    expect(isSidecarError(new Error(''))).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(isSidecarError(new Error('FAILED TO SPAWN SIDECAR'))).toBe(true);
  });

  it('returns false for "device not linked" (account setup, not sidecar)', () => {
    expect(isSidecarError(new Error('Device not linked'))).toBe(false);
  });

  it('returns false for "subscription required" (account setup, not sidecar)', () => {
    expect(isSidecarError(new Error('Subscription required'))).toBe(false);
  });
});

// =============================================================================
// overloaded/529 pattern in ERROR_PATTERNS (via wrapSdkError)
// =============================================================================

describe('wrapSdkError overloaded/529 pattern', () => {
  it('classifies "overloaded" as RATE_LIMITED and recoverable', () => {
    const error = new Error('The API is overloaded right now');
    const wrapped = wrapSdkError(error);
    expect(wrapped).toBeInstanceOf(OrionError);
    expect(wrapped.code).toBe(ErrorCodeMap.RATE_LIMITED);
    expect(wrapped.recoverable).toBe(true);
  });

  it('classifies "529" as RATE_LIMITED and recoverable', () => {
    const error = new Error('HTTP 529 Service Unavailable');
    const wrapped = wrapSdkError(error);
    expect(wrapped.code).toBe(ErrorCodeMap.RATE_LIMITED);
    expect(wrapped.recoverable).toBe(true);
  });

  it('classifies "overloaded_error" as RATE_LIMITED and recoverable', () => {
    const error = new Error('Error type: overloaded_error');
    const wrapped = wrapSdkError(error);
    expect(wrapped.code).toBe(ErrorCodeMap.RATE_LIMITED);
    expect(wrapped.recoverable).toBe(true);
  });

  it('overloaded pattern matches BEFORE cli_not_found for "not found" collisions', () => {
    // "overloaded" should match the overloaded pattern, not fall through
    const error = new Error('API overloaded, servers not found');
    const wrapped = wrapSdkError(error);
    // Should match overloaded, NOT cli_not_found (which also has "not found")
    expect(wrapped.code).toBe(ErrorCodeMap.RATE_LIMITED);
  });
});
