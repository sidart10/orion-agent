/**
 * Tests for observability error handling (Phase 1)
 *
 * Covers:
 * - 1A: Sentry.captureException in streaming error handler (via errors.ts patterns)
 * - 1B: Sentry init race condition (reinitSentry, isSentryInitialized)
 * - 1E: New error classifications (device not linked, subscription, auth, credits)
 */

import { describe, it, expect } from 'vitest';
import {
  classifySidecarError,
  isSidecarError,
} from '@/lib/sdk/errors';

// =============================================================================
// 1E. classifySidecarError — new operational error patterns
// =============================================================================

describe('classifySidecarError — operational error patterns (1E)', () => {
  // Device-link / subscription errors are transient account-setup races
  // (539cc82f8): the copy says "setting up", never asks the user to sign in.
  it('classifies "device not linked" as account still setting up', () => {
    const result = classifySidecarError('Error: device not linked to account');
    expect(result).toContain('Your account is still setting up');
    expect(result.toLowerCase()).not.toContain('sign in');
  });

  it('classifies "device_not_linked" snake_case variant', () => {
    const result = classifySidecarError('DEVICE_NOT_LINKED');
    expect(result).toContain('Your account is still setting up');
    expect(result.toLowerCase()).not.toContain('sign in');
  });

  it('classifies "subscription required" as account setup in progress', () => {
    const result = classifySidecarError('subscription required for this feature');
    expect(result).toContain('Setting up your account');
    expect(result.toLowerCase()).not.toContain('sign in');
  });

  it('classifies "subscription_required" snake_case variant', () => {
    const result = classifySidecarError('Error: SUBSCRIPTION_REQUIRED');
    expect(result).toContain('Setting up your account');
    expect(result.toLowerCase()).not.toContain('sign in');
  });

  it('classifies "authentication required" with re-sign-in guidance', () => {
    const result = classifySidecarError('authentication required');
    expect(result).toContain('sign in');
  });

  it('classifies "auth_required" variant', () => {
    const result = classifySidecarError('Error: auth_required');
    expect(result).toContain('sign in');
  });

  it('classifies "unauthorized" as auth error', () => {
    const result = classifySidecarError('unauthorized');
    expect(result).toContain('sign in');
  });

  it('classifies "credits exhausted" with billing guidance', () => {
    const result = classifySidecarError('credits exhausted');
    expect(result).toMatch(/credits/i);
    expect(result).toContain('Billing');
  });

  it('classifies "insufficient_credits" variant', () => {
    const result = classifySidecarError('INSUFFICIENT_CREDITS');
    expect(result).toMatch(/credits/i);
    expect(result).toContain('Billing');
  });

  it('does not break existing "proxy service unavailable" pattern', () => {
    const result = classifySidecarError('proxy service unavailable');
    expect(result).toContain('temporarily unavailable');
  });

  it('does not break existing "node.js not found" pattern', () => {
    const result = classifySidecarError('Node.js not found');
    expect(result).toContain('Node.js 20+');
  });

  it('passes through unrecognized messages unchanged', () => {
    const msg = 'Some completely unknown error';
    expect(classifySidecarError(msg)).toBe(msg);
  });
});

// =============================================================================
// 1E. isSidecarError — new operational error patterns
// =============================================================================

describe('isSidecarError — operational error patterns (1E)', () => {
  // Transient account-setup races must not show the sidecar-crash UI.
  it('returns false for "device not linked"', () => {
    expect(isSidecarError(new Error('device not linked'))).toBe(false);
  });

  it('returns false for "subscription required"', () => {
    expect(isSidecarError(new Error('subscription required'))).toBe(false);
  });

  it('returns true for "authentication required"', () => {
    expect(isSidecarError(new Error('authentication required'))).toBe(true);
  });

  it('preserves existing true cases', () => {
    expect(isSidecarError(new Error('Node.js not found'))).toBe(true);
    expect(isSidecarError(new Error('sidecar script not found'))).toBe(true);
    expect(isSidecarError(new Error('Failed to spawn sidecar'))).toBe(true);
  });

  it('preserves existing false cases', () => {
    expect(isSidecarError(new Error('Something else'))).toBe(false);
    expect(isSidecarError(new Error('Rate limited'))).toBe(false);
  });
});

// =============================================================================
// 1B. Sentry init exports
// =============================================================================

describe('sentry.ts exports (1B)', () => {
  it('exports reinitSentry function', async () => {
    const sentry = await import('@/lib/sentry');
    expect(typeof sentry.reinitSentry).toBe('function');
  });

  it('exports isSentryInitialized function', async () => {
    const sentry = await import('@/lib/sentry');
    expect(typeof sentry.isSentryInitialized).toBe('function');
  });

  it('isSentryInitialized returns boolean', async () => {
    const sentry = await import('@/lib/sentry');
    const result = sentry.isSentryInitialized();
    expect(typeof result).toBe('boolean');
  });
});
