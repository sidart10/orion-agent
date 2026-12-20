/**
 * Timezone fallback for cron next-run computation (Settings V3 Phase 1 — Account).
 *
 * Covers the user-timezone preference chain added for the Account page:
 *   - schedule-helpers.mjs::computeNextRunAt gains an optional `defaultTz`
 *     param: `config.tz || defaultTz || "UTC"` (per-job tz always wins; the
 *     no-preference behavior stays UTC, byte-identical to before).
 *   - lib/preferences.mjs::resolveUserTimezone — live per-call read of
 *     user_preferences['timezone'], IANA-validated, null when unset/invalid.
 *   - lib/preferences.mjs::isValidTimezone — Intl-based IANA validator.
 */

import { describe, it, expect, vi } from 'vitest';

const { computeNextRunAt } =
  await import('../../../../src-tauri/sidecar/cron/schedule-helpers.mjs');
const { resolveUserTimezone, isValidTimezone } =
  await import('../../../../src-tauri/sidecar/lib/preferences.mjs');

/** Hour-of-day of an ISO instant when rendered in a given IANA zone. */
function hourIn(iso: string, timeZone: string): number {
  return Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      hour12: false,
    }).format(new Date(iso)),
  );
}

function fakeDb(rowValue: string | null | undefined) {
  return {
    prepare: (_sql: string) => ({
      get: (_key: string) => (rowValue === undefined ? undefined : { value: rowValue }),
    }),
  };
}

describe('computeNextRunAt — defaultTz fallback', () => {
  const config = JSON.stringify({ expr: '0 5 * * *' });

  it('keeps the UTC fallback when no defaultTz is given (pre-preference behavior)', () => {
    const next = computeNextRunAt('cron', config, null);
    expect(next).toBeTruthy();
    expect(hourIn(next!, 'UTC')).toBe(5);
  });

  it('evaluates the expression in defaultTz when the job has no config.tz', () => {
    const next = computeNextRunAt('cron', config, null, 'America/Chicago');
    expect(next).toBeTruthy();
    expect(hourIn(next!, 'America/Chicago')).toBe(5);
  });

  it('per-job config.tz always wins over defaultTz', () => {
    const withTz = JSON.stringify({ expr: '0 5 * * *', tz: 'Asia/Tokyo' });
    const next = computeNextRunAt('cron', withTz, null, 'America/Chicago');
    expect(next).toBeTruthy();
    expect(hourIn(next!, 'Asia/Tokyo')).toBe(5);
  });

  it('does not affect non-cron schedule kinds', () => {
    const next = computeNextRunAt(
      'every',
      JSON.stringify({ everyMs: 600_000 }),
      null,
      'America/Chicago',
    );
    expect(next).toBeTruthy();
  });
});

describe('isValidTimezone', () => {
  it('accepts real IANA names', () => {
    expect(isValidTimezone('America/Chicago')).toBe(true);
    expect(isValidTimezone('UTC')).toBe(true);
    expect(isValidTimezone('Asia/Kolkata')).toBe(true);
  });

  it('rejects garbage', () => {
    expect(isValidTimezone('Not/AZone')).toBe(false);
    expect(isValidTimezone('')).toBe(false);
    expect(isValidTimezone('   ')).toBe(false);
    expect(isValidTimezone(null)).toBe(false);
    expect(isValidTimezone(42)).toBe(false);
  });
});

describe('resolveUserTimezone', () => {
  it('returns the stored IANA name when valid', () => {
    expect(resolveUserTimezone(fakeDb('America/Chicago'))).toBe('America/Chicago');
  });

  it('returns null when the preference is unset', () => {
    expect(resolveUserTimezone(fakeDb(undefined))).toBeNull();
    expect(resolveUserTimezone(fakeDb(''))).toBeNull();
  });

  it('returns null (with a warn) for an invalid stored value', () => {
    const log = vi.fn();
    expect(resolveUserTimezone(fakeDb('Not/AZone'), { log })).toBeNull();
    expect(log).toHaveBeenCalledOnce();
  });

  it('returns null for a missing or broken db handle', () => {
    expect(resolveUserTimezone(null)).toBeNull();
    const throwing = {
      prepare: () => {
        throw new Error('locked');
      },
    };
    const log = vi.fn();
    expect(resolveUserTimezone(throwing, { log })).toBeNull();
    expect(log).toHaveBeenCalledOnce();
  });
});
