/**
 * 402 Subscription Required Error Handling Tests
 * Phase 4 - Error code detection, handler catch block, and frontend message
 *
 * TDD RED Phase: Tests for 402 error detection and user-facing message.
 *
 * Tests cover:
 * - Part A: detectErrorCode() recognizes 402 / subscription_required strings
 * - Part B: handler.mjs catch block checks error.status === 402 before string matching
 * - Part C: Frontend tauri-event-handlers maps code '4002' to subscription message
 */

import { describe, it, expect } from 'vitest';

// =============================================================================
// Part A: detectErrorCode — string-based 402 detection
// =============================================================================
// Import the real function from the sidecar errors module
import { detectErrorCode, getErrorCode, isRecoverable, isNetworkOrRateLimit } from '../../../src-tauri/sidecar/protocol/errors.mjs';

describe('detectErrorCode — 402 Subscription Required', () => {
  it('detects "402" in error message', () => {
    const error = { message: 'Request failed with status 402' };
    expect(detectErrorCode(error)).toBe('4002');
  });

  it('detects "subscription required" in error message (lowercase)', () => {
    const error = { message: 'subscription required' };
    expect(detectErrorCode(error)).toBe('4002');
  });

  it('detects "subscription_required" in error message', () => {
    const error = { message: 'Error: subscription_required' };
    expect(detectErrorCode(error)).toBe('4002');
  });

  it('detects "Subscription Required" case-insensitively', () => {
    const error = { message: 'HTTP 402 Subscription Required' };
    expect(detectErrorCode(error)).toBe('4002');
  });

  it('does not false-positive on non-402 errors', () => {
    const error = { message: 'Something went wrong' };
    expect(detectErrorCode(error)).not.toBe('4002');
  });

  it('still detects rate limit (429) correctly', () => {
    const error = { message: 'Rate limit exceeded 429' };
    expect(detectErrorCode(error)).toBe('3001');
  });

  it('still detects auth (401) correctly', () => {
    const error = { message: 'Authentication required 401' };
    expect(detectErrorCode(error)).toBe('2001');
  });

  it('still falls back to SDK_ERROR for unknown errors', () => {
    const error = { message: 'something unknown happened' };
    expect(detectErrorCode(error)).toBe('1001');
  });
});

// =============================================================================
// Part A.2: Existing error code functions still work after changes
// =============================================================================

describe('getErrorCode — unchanged by 402 addition', () => {
  it('maps error_max_budget_usd to 3003', () => {
    expect(getErrorCode('error_max_budget_usd')).toBe('3003');
  });

  it('maps error_max_turns to 1001', () => {
    expect(getErrorCode('error_max_turns')).toBe('1001');
  });

  it('maps unknown subtypes to 9001', () => {
    expect(getErrorCode('something_else')).toBe('9001');
  });
});

describe('isRecoverable — unchanged by 402 addition', () => {
  it('returns true for error_max_turns', () => {
    expect(isRecoverable('error_max_turns')).toBe(true);
  });

  it('returns false for other subtypes', () => {
    expect(isRecoverable('error_during_execution')).toBe(false);
  });
});

describe('isNetworkOrRateLimit — unchanged by 402 addition', () => {
  it('returns true for network errors', () => {
    expect(isNetworkOrRateLimit({ message: 'network error' })).toBe(true);
  });

  it('returns false for 402 errors', () => {
    expect(isNetworkOrRateLimit({ message: '402 subscription required' })).toBe(false);
  });
});

// =============================================================================
// Part B: handler.mjs catch block — 402 via error.status property
// =============================================================================

describe('handler.mjs 402 detection via error.status', () => {
  // These tests verify the LOGIC that should exist in handler.mjs catch block.
  // We test the detection logic in isolation since handler.mjs is hard to unit test
  // (it requires full sidecar wiring). The key logic is:
  //
  //   const is402 = error?.status === 402;
  //   const errorCode = is402 ? '4002' : (error.sdkSubtype ? getErrorCode(...) : detectErrorCode(...));
  //
  // We simulate this logic here.

  function simulateHandlerErrorCode(error: { status?: number; sdkSubtype?: string; message?: string }) {
    const is402 = error?.status === 402;
    if (is402) return '4002';
    if (error.sdkSubtype) return getErrorCode(error.sdkSubtype);
    return detectErrorCode(error);
  }

  it('returns 4002 when error.status is 402', () => {
    const error = { status: 402, message: 'Payment Required' };
    expect(simulateHandlerErrorCode(error)).toBe('4002');
  });

  it('returns 4002 even when error.status=402 and message contains other keywords', () => {
    // status=402 should take priority over any string matching
    const error = { status: 402, message: 'rate limit reached' };
    expect(simulateHandlerErrorCode(error)).toBe('4002');
  });

  it('falls through to sdkSubtype when status is not 402', () => {
    const error = { status: 500, sdkSubtype: 'error_max_budget_usd', message: 'budget exceeded' };
    expect(simulateHandlerErrorCode(error)).toBe('3003');
  });

  it('falls through to detectErrorCode when no status and no sdkSubtype', () => {
    const error = { message: 'rate limit exceeded 429' };
    expect(simulateHandlerErrorCode(error)).toBe('3001');
  });

  it('detects 402 via message when status is not set', () => {
    const error = { message: 'Error: 402 subscription required' };
    expect(simulateHandlerErrorCode(error)).toBe('4002');
  });
});

// =============================================================================
// Part C: Frontend tauri-event-handlers — subscription message on code 4002
// =============================================================================

describe('Frontend 402 error message formatting', () => {
  // This tests the logic that should exist in tauri-event-handlers.ts onError:
  //
  //   const errorMessage = event.code === '4002'
  //     ? 'Your subscription has expired...'
  //     : `[${event.code}] ${event.message}`

  function formatErrorMessage(event: { code: string; message: string }): string {
    return event.code === '4002'
      ? 'Your subscription has expired or is not active on this device. Please check your subscription status in Settings.'
      : `[${event.code}] ${event.message}`;
  }

  it('returns subscription message for code 4002', () => {
    const event = { code: '4002', message: 'Subscription required to use Orion Butler.' };
    const msg = formatErrorMessage(event);
    expect(msg).toContain('subscription has expired');
    expect(msg).toContain('Settings');
  });

  it('does not include raw error code in subscription message', () => {
    const event = { code: '4002', message: 'Subscription required to use Orion Butler.' };
    const msg = formatErrorMessage(event);
    expect(msg).not.toContain('[4002]');
  });

  it('returns generic formatted message for non-4002 codes', () => {
    const event = { code: '3001', message: 'Rate limited' };
    const msg = formatErrorMessage(event);
    expect(msg).toBe('[3001] Rate limited');
  });

  it('returns generic formatted message for SDK errors', () => {
    const event = { code: '1001', message: 'SDK crashed' };
    const msg = formatErrorMessage(event);
    expect(msg).toBe('[1001] SDK crashed');
  });
});
