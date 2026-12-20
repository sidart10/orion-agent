/**
 * Proxy Error Handling Tests
 * Epic A1 Story A1.5 - Error States
 *
 * TDD Phase: RED - Tests for parseProxyError() function
 *
 * Tests error parsing for proxy responses including:
 * - 401: DEVICE_INVALID (expired/invalid device ID)
 * - 429: RATE_LIMITED (with retryAfter)
 * - 500/502/503/504: PROXY_ERROR (recoverable)
 * - 4xx: ANTHROPIC_ERROR (forwarded from Claude API)
 *
 * The parseProxyError() function does NOT exist yet in src/lib/sdk/errors.ts.
 * These tests will FAIL until the implementation is added.
 */

import { describe, it, expect } from 'vitest';

// Import will work but parseProxyError doesn't exist yet
import { parseProxyError } from '@/lib/sdk/errors';

// =============================================================================
// Type Definitions (expected from implementation)
// =============================================================================

interface ProxyError {
  code: 'DEVICE_INVALID' | 'RATE_LIMITED' | 'PROXY_ERROR' | 'ANTHROPIC_ERROR';
  message: string;
  recoverable: boolean;
  retryAfter?: number;
}

// =============================================================================
// parseProxyError() Tests
// =============================================================================

describe('parseProxyError()', () => {
  // ===========================================================================
  // PE1: 401 Invalid device
  // ===========================================================================

  it('parses 401 as DEVICE_INVALID', () => {
    const error = parseProxyError(401, { error: 'Invalid device' });

    expect(error.code).toBe('DEVICE_INVALID');
    expect(error.message).toContain('expired');
    expect(error.recoverable).toBe(true);
  });

  // ===========================================================================
  // PE2: 429 Rate limited with retryAfter
  // ===========================================================================

  it('parses 429 as RATE_LIMITED with retryAfter', () => {
    const error = parseProxyError(429, { error: 'Rate limit', retryAfter: 30 });

    expect(error.code).toBe('RATE_LIMITED');
    expect(error.retryAfter).toBe(30);
    expect(error.message).toContain('30 seconds');
  });

  // ===========================================================================
  // PE3: 429 default retryAfter
  // ===========================================================================

  it('uses default 60s retryAfter if not provided', () => {
    const error = parseProxyError(429, { error: 'Rate limit' });

    expect(error.retryAfter).toBe(60);
  });

  // ===========================================================================
  // PE4: 500 Proxy error
  // ===========================================================================

  it('parses 500 as PROXY_ERROR', () => {
    const error = parseProxyError(500, { error: 'Internal error' });

    expect(error.code).toBe('PROXY_ERROR');
    expect(error.recoverable).toBe(true);
  });

  // ===========================================================================
  // PE5: 502 Proxy error
  // ===========================================================================

  it('parses 502 as PROXY_ERROR', () => {
    const error = parseProxyError(502, {});

    expect(error.code).toBe('PROXY_ERROR');
  });

  // ===========================================================================
  // PE6: 503 Proxy error (circuit breaker)
  // ===========================================================================

  it('parses 503 as PROXY_ERROR (circuit breaker open)', () => {
    const error = parseProxyError(503, { error: 'Service unavailable' });

    expect(error.code).toBe('PROXY_ERROR');
    expect(error.message).toContain('try again');
  });

  // ===========================================================================
  // PE7: 504 Timeout
  // ===========================================================================

  it('parses 504 as PROXY_ERROR (timeout)', () => {
    const error = parseProxyError(504, { error: 'Timeout' });

    expect(error.code).toBe('PROXY_ERROR');
    expect(error.recoverable).toBe(true);
  });

  // ===========================================================================
  // PE8: 4xx Anthropic errors
  // ===========================================================================

  it('parses 400 as ANTHROPIC_ERROR', () => {
    const error = parseProxyError(400, {
      error: { type: 'invalid_request_error', message: 'Bad request' },
    });

    expect(error.code).toBe('ANTHROPIC_ERROR');
    expect(error.message).toBe('Bad request');
    expect(error.recoverable).toBe(false); // invalid_request not recoverable
  });

  // ===========================================================================
  // PE9: Recoverable Anthropic errors
  // ===========================================================================

  it('marks overloaded_error as recoverable', () => {
    const error = parseProxyError(529, {
      error: { type: 'overloaded_error', message: 'API overloaded' },
    });

    expect(error.code).toBe('ANTHROPIC_ERROR');
    expect(error.recoverable).toBe(true);
  });

  // ===========================================================================
  // PE10: Handles malformed response
  // ===========================================================================

  it('handles missing error body gracefully', () => {
    const error = parseProxyError(500, null);

    expect(error.code).toBe('PROXY_ERROR');
    expect(error.message).toBeDefined();
  });

  // ===========================================================================
  // PE11: DEVICE_INVALID triggers reset
  // ===========================================================================

  describe('ProxyError recovery actions', () => {
    it('suggests device reset for DEVICE_INVALID', () => {
      const error = parseProxyError(401, {});

      expect(error.code).toBe('DEVICE_INVALID');
      // UI should auto-reset device ID when seeing this error
    });

    // =========================================================================
    // PE12: RATE_LIMITED shows countdown
    // =========================================================================

    it('provides retryAfter for countdown display', () => {
      const error = parseProxyError(429, { retryAfter: 45 });

      expect(error.retryAfter).toBe(45);
      // UI should show "Try again in 45 seconds"
    });
  });
});
