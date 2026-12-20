/**
 * resolveBackgroundModelLive Tests (IMPL-006 — D-4 live-refresh)
 *
 * Covers src-tauri/sidecar/lib/preferences.mjs::resolveBackgroundModelLive:
 *   - DB-row exists + valid → returns the DB value (live read, not cached)
 *   - DB-row absent → returns BACKGROUND_MODEL_DEFAULTS[stageKey]
 *   - DB throws → returns the constructor-cached opts.fallback (tier 3)
 *   - null DB → returns BACKGROUND_MODEL_DEFAULTS (tier 2)
 *   - invalid model value → returns BACKGROUND_MODEL_DEFAULTS (rejects garbage)
 *   - per-call freshness — a value change between calls is observed immediately
 *   - performance — single call is well under 1ms on the indexed lookup
 *
 * Post WFS-remove-ambient-background-services-2026-05-27 the only surviving
 * background-model key is `cron_default_model`.
 */

import { describe, it, expect, vi } from 'vitest';

const { resolveBackgroundModelLive } = await import(
  '../../../../src-tauri/sidecar/lib/preferences.mjs'
);

const { BACKGROUND_MODEL_DEFAULTS } = await import(
  '../../../../src-tauri/sidecar/config/constants.mjs'
);

// ---------------------------------------------------------------------------
// In-memory DB stub (mirrors better-sqlite3 / node:sqlite shape)
// ---------------------------------------------------------------------------

function makeDb(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    prepare: (sql: string) => {
      if (
        /^\s*SELECT\s+value\s+FROM\s+user_preferences\s+WHERE\s+key\s*=\s*\?/i.test(
          sql,
        )
      ) {
        return {
          get: (key: string) => {
            if (!store.has(key)) return undefined;
            return { value: store.get(key) };
          },
        };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
}

// DB whose prepare()/get() always throws — simulates a transient SQLite lock.
function makeThrowingDb() {
  return {
    prepare: () => {
      throw new Error('database is locked');
    },
  };
}

describe('resolveBackgroundModelLive (IMPL-006 — D-4)', () => {
  it('returns the DB value when the row exists and is valid', () => {
    const db = makeDb({ cron_default_model: 'openai/gpt-5-mini' });
    const result = resolveBackgroundModelLive(db, 'cron_default_model', {
      fallback: 'claude-haiku-4-5-20251001',
    });
    expect(result).toBe('openai/gpt-5-mini');
  });

  it('falls back to BACKGROUND_MODEL_DEFAULTS when the DB row is absent', () => {
    const db = makeDb({}); // empty store — no cron_default_model row
    const log = vi.fn();
    const result = resolveBackgroundModelLive(db, 'cron_default_model', {
      fallback: 'claude-sonnet-4-6',
      log,
    });
    expect(result).toBe(BACKGROUND_MODEL_DEFAULTS.cron_default_model);
  });

  it('falls back to the constructor-cached opts.fallback when the DB throws', () => {
    const db = makeThrowingDb();
    const log = vi.fn();
    const result = resolveBackgroundModelLive(db, 'cron_default_model', {
      fallback: 'claude-sonnet-4-6',
      log,
    });
    // Tier 3: DB error → opts.fallback (the constructor cache)
    expect(result).toBe('claude-sonnet-4-6');
    expect(log).toHaveBeenCalled();
  });

  it('falls back to BACKGROUND_MODEL_DEFAULTS when db is null', () => {
    const result = resolveBackgroundModelLive(null, 'cron_default_model', {
      fallback: 'claude-sonnet-4-6',
    });
    expect(result).toBe(BACKGROUND_MODEL_DEFAULTS.cron_default_model);
  });

  it('rejects an invalid model value and uses the default', () => {
    const db = makeDb({ cron_default_model: 'garbage model with spaces' });
    const log = vi.fn();
    const result = resolveBackgroundModelLive(db, 'cron_default_model', {
      fallback: 'claude-sonnet-4-6',
      log,
    });
    expect(result).toBe(BACKGROUND_MODEL_DEFAULTS.cron_default_model);
    expect(log).toHaveBeenCalled();
  });

  it('is a live read — a value change between calls is observed immediately', () => {
    const db = makeDb({ cron_default_model: 'google/gemini-2.5-flash' });
    const first = resolveBackgroundModelLive(db, 'cron_default_model', {
      fallback: 'claude-haiku-4-5-20251001',
    });
    expect(first).toBe('google/gemini-2.5-flash');

    // Simulate the user changing the per-job model preference mid-session.
    db.store.set('cron_default_model', 'openai/gpt-5');
    const second = resolveBackgroundModelLive(db, 'cron_default_model', {
      fallback: 'claude-haiku-4-5-20251001',
    });
    expect(second).toBe('openai/gpt-5'); // no caching — reflects the new value
  });

  it('single call resolves in well under 1ms (indexed keyed lookup)', () => {
    const db = makeDb({ cron_default_model: 'google/gemini-2.5-flash' });
    const iterations = 1000;
    const start = performance.now();
    for (let i = 0; i < iterations; i++) {
      resolveBackgroundModelLive(db, 'cron_default_model', {
        fallback: 'claude-haiku-4-5-20251001',
      });
    }
    const perCallMs = (performance.now() - start) / iterations;
    expect(perCallMs).toBeLessThan(1);
  });
});
