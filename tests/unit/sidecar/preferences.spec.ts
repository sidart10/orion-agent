/**
 * Preferences Helper Tests (IMPL-006)
 *
 * Covers src-tauri/sidecar/lib/preferences.mjs:
 *   - isKnownModel: tolerant validator for provider/model + Claude ids
 *   - resolveBackgroundModel: prefs lookup with safe defaults + warn-on-garbage
 *   - setBackgroundModel: convenience setter with key whitelisting
 *
 * Post WFS-remove-ambient-background-services-2026-05-27 the four ambient
 * keys (heartbeat/enrichment/consolidation/dream) are GONE — the only
 * surviving background-model key is `cron_default_model`.
 */

import { describe, it, expect, vi } from 'vitest';

const {
  resolveBackgroundModel,
  setBackgroundModel,
  isKnownModel,
} = await import('../../../src-tauri/sidecar/lib/preferences.mjs');

const {
  BACKGROUND_MODEL_DEFAULTS,
  BACKGROUND_MODEL_FALLBACKS,
  BACKGROUND_MODEL_KEYS,
} = await import('../../../src-tauri/sidecar/config/constants.mjs');

// ---------------------------------------------------------------------------
// In-memory DB stub (mirrors better-sqlite3 / node:sqlite shape)
// ---------------------------------------------------------------------------

function makeDb(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    prepare: (sql: string) => {
      // Read
      if (/^\s*SELECT\s+value\s+FROM\s+user_preferences\s+WHERE\s+key\s*=\s*\?/i.test(sql)) {
        return {
          get: (key: string) => {
            if (!store.has(key)) return undefined;
            return { value: store.get(key) };
          },
        };
      }
      // Upsert (used by setBackgroundModel)
      if (/^\s*INSERT\s+INTO\s+user_preferences/i.test(sql)) {
        return {
          run: (key: string, value: string) => {
            store.set(key, value);
            return { changes: 1 };
          },
        };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
}

// ---------------------------------------------------------------------------
// constants
// ---------------------------------------------------------------------------

describe('BACKGROUND_MODEL_* constants', () => {
  it('exports only the surviving cron_default_model key (ambient keys removed 2026-05-27)', () => {
    expect(BACKGROUND_MODEL_KEYS).toEqual(['cron_default_model']);
  });

  it('cron_default_model defaults to claude-haiku-4-5 (quality for user-facing cron)', () => {
    expect(BACKGROUND_MODEL_DEFAULTS.cron_default_model).toBe('claude-haiku-4-5-20251001');
  });

  it('cron_default_model fallback steps up to Claude Sonnet', () => {
    expect(BACKGROUND_MODEL_FALLBACKS.cron_default_model).toBe('claude-sonnet-4-6');
  });
});

// ---------------------------------------------------------------------------
// isKnownModel
// ---------------------------------------------------------------------------

describe('isKnownModel', () => {
  it('accepts canonical Pi-style ids', () => {
    expect(isKnownModel('google/gemini-2.5-flash')).toBe(true);
    expect(isKnownModel('openai/gpt-5-mini')).toBe(true);
    expect(isKnownModel('openrouter/anthropic/claude-3.5-sonnet')).toBe(false); // 3 segments
    expect(isKnownModel('groq/llama-3.1-70b-versatile')).toBe(true);
  });

  it('accepts pi: explicit prefix', () => {
    expect(isKnownModel('pi:openai/gpt-5')).toBe(true);
    expect(isKnownModel('pi:google/gemini-2.5-flash')).toBe(true);
  });

  it('accepts Claude model ids', () => {
    expect(isKnownModel('claude-sonnet-4-6')).toBe(true);
    expect(isKnownModel('claude-haiku-4-5-20251001')).toBe(true);
    expect(isKnownModel('claude-opus-4-5-20251001')).toBe(true);
  });

  it('rejects garbage / malformed', () => {
    expect(isKnownModel('')).toBe(false);
    expect(isKnownModel('   ')).toBe(false);
    expect(isKnownModel('garbage')).toBe(false);
    expect(isKnownModel('foo bar')).toBe(false);
    expect(isKnownModel('foo/bar baz')).toBe(false);
    expect(isKnownModel('FOO/BAR')).toBe(false); // uppercase provider
    expect(isKnownModel(null as any)).toBe(false);
    expect(isKnownModel(undefined as any)).toBe(false);
    expect(isKnownModel(42 as any)).toBe(false);
    expect(isKnownModel('a'.repeat(250))).toBe(false);
  });

  it('rejects internal control characters and whitespace injection', () => {
    // Trailing whitespace is trimmed (tolerant) but internal control chars must reject
    expect(isKnownModel('google/gem\tini')).toBe(false);
    expect(isKnownModel('google/gem\nini')).toBe(false);
    expect(isKnownModel('google/ gemini')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// resolveBackgroundModel
// ---------------------------------------------------------------------------

describe('resolveBackgroundModel', () => {
  it('returns the preference when set and valid', () => {
    const db = makeDb({ cron_default_model: 'openai/gpt-5-mini' });
    expect(resolveBackgroundModel(db, 'cron_default_model')).toBe('openai/gpt-5-mini');
  });

  it('returns BACKGROUND_MODEL_DEFAULTS when key is unset', () => {
    const db = makeDb({});
    expect(resolveBackgroundModel(db, 'cron_default_model')).toBe('claude-haiku-4-5-20251001');
  });

  it('falls back to default + logs warn when value is garbage', () => {
    const db = makeDb({ cron_default_model: 'garbage value with spaces' });
    const log = vi.fn();
    const got = resolveBackgroundModel(db, 'cron_default_model', { log });
    expect(got).toBe('claude-haiku-4-5-20251001');
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/invalid value/i);
    expect(log.mock.calls[0][0]).toMatch(/cron_default_model/);
  });

  it('falls back to default when value is empty string', () => {
    const db = makeDb({ cron_default_model: '' });
    expect(resolveBackgroundModel(db, 'cron_default_model')).toBe('claude-haiku-4-5-20251001');
  });

  it('returns default when db is null/undefined (no prepare)', () => {
    expect(resolveBackgroundModel(null, 'cron_default_model')).toBe('claude-haiku-4-5-20251001');
    expect(resolveBackgroundModel(undefined, 'cron_default_model')).toBe('claude-haiku-4-5-20251001');
    expect(resolveBackgroundModel({} as any, 'cron_default_model')).toBe('claude-haiku-4-5-20251001');
  });

  it('falls back to default + logs when DB read throws', () => {
    const log = vi.fn();
    const brokenDb = {
      prepare: () => ({
        get: () => { throw new Error('database is locked'); },
      }),
    };
    const got = resolveBackgroundModel(brokenDb, 'cron_default_model', { log });
    expect(got).toBe('claude-haiku-4-5-20251001');
    expect(log.mock.calls[0][0]).toMatch(/DB read failed/);
  });

  it('returns empty string for an unknown key', () => {
    const db = makeDb({});
    const log = vi.fn();
    const got = resolveBackgroundModel(db, 'totally_unknown_key', { log });
    expect(got).toBe('');
    expect(log).toHaveBeenCalled();
  });

  it('removed ambient keys (heartbeat/enrichment/consolidation/dream) are unknown', () => {
    const db = makeDb({});
    for (const key of ['heartbeat_model', 'enrichment_model', 'consolidation_model', 'dream_model']) {
      expect(resolveBackgroundModel(db, key, { log: vi.fn() })).toBe('');
    }
  });

  it('resolves every known key to a non-empty default', () => {
    const db = makeDb({});
    for (const key of BACKGROUND_MODEL_KEYS) {
      expect(resolveBackgroundModel(db, key)).toMatch(/.+/);
    }
  });
});

// ---------------------------------------------------------------------------
// setBackgroundModel
// ---------------------------------------------------------------------------

describe('setBackgroundModel', () => {
  it('upserts a preference value into the in-memory store', () => {
    const db = makeDb();
    setBackgroundModel(db, 'cron_default_model', 'openai/gpt-5-mini');
    expect(db.store.get('cron_default_model')).toBe('openai/gpt-5-mini');
    // Round-trip via resolveBackgroundModel
    expect(resolveBackgroundModel(db, 'cron_default_model')).toBe('openai/gpt-5-mini');
  });

  it('rejects unknown keys (including the removed ambient keys)', () => {
    const db = makeDb();
    expect(() => setBackgroundModel(db, 'random_key', 'foo')).toThrow(/unknown key/);
    expect(() => setBackgroundModel(db, 'heartbeat_model', 'foo')).toThrow(/unknown key/);
  });
});
