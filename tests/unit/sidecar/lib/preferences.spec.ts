/**
 * resolveFallbackPolicy Tests (IMPL-004 — M3 no-silent-fallbacks)
 *
 * Covers src-tauri/sidecar/lib/preferences.mjs::resolveFallbackPolicy:
 *   - Defaults preserve current behaviour (fallbackEnabled=true, fallbackModel=BACKGROUND_MODEL_FALLBACKS[stage])
 *   - Explicit *_fallback_enabled='false' returns fallbackEnabled=false
 *   - Explicit *_fallback_model override returns the chosen model
 *   - Invalid model overrides fall back to defaults + log warn
 *   - Unknown stage returns a safe fallback with a warn log
 *   - Robust to null DB / DB read errors
 *
 * Post WFS-remove-ambient-background-services-2026-05-27 the only surviving
 * stage is `cron_default` (the four ambient stages were deleted with their
 * services).
 */

import { describe, it, expect, vi } from 'vitest';

const { resolveFallbackPolicy } = await import(
  '../../../../src-tauri/sidecar/lib/preferences.mjs'
);

const {
  BACKGROUND_MODEL_FALLBACKS,
  BACKGROUND_MODEL_FALLBACK_ENABLED_DEFAULTS,
  BACKGROUND_MODEL_FALLBACK_ENABLED_KEYS,
  BACKGROUND_MODEL_FALLBACK_MODEL_DEFAULTS,
  BACKGROUND_MODEL_FALLBACK_MODEL_KEYS,
  BACKGROUND_MODEL_STAGE_KEYS,
  BACKGROUND_MODEL_STAGES,
} = await import('../../../../src-tauri/sidecar/config/constants.mjs');

// ---------------------------------------------------------------------------
// In-memory DB stub (mirrors better-sqlite3 / node:sqlite shape)
// ---------------------------------------------------------------------------

function makeDb(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    prepare: (sql: string) => {
      if (
        /^\s*SELECT\s+value\s+FROM\s+user_preferences\s+WHERE\s+key\s*=\s*\?/i.test(sql)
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

// ---------------------------------------------------------------------------
// constants — single surviving cron_default stage
// ---------------------------------------------------------------------------

describe('BACKGROUND_MODEL_FALLBACK_* constants (IMPL-004, post-ambient-removal)', () => {
  it('exports the single cron_default *_fallback_enabled key defaulting to "true"', () => {
    expect(BACKGROUND_MODEL_FALLBACK_ENABLED_KEYS).toEqual([
      'cron_default_fallback_enabled',
    ]);
    for (const k of BACKGROUND_MODEL_FALLBACK_ENABLED_KEYS as readonly string[]) {
      expect(
        (BACKGROUND_MODEL_FALLBACK_ENABLED_DEFAULTS as Record<string, string>)[k],
      ).toBe('true');
    }
  });

  it('exports the single cron_default *_fallback_model key defaulting to BACKGROUND_MODEL_FALLBACKS value', () => {
    expect(BACKGROUND_MODEL_FALLBACK_MODEL_KEYS).toEqual([
      'cron_default_fallback_model',
    ]);
    expect(
      BACKGROUND_MODEL_FALLBACK_MODEL_DEFAULTS.cron_default_fallback_model,
    ).toBe(BACKGROUND_MODEL_FALLBACKS.cron_default_model);
  });

  it('exports the single cron_default stage with a consistent key triple', () => {
    expect(BACKGROUND_MODEL_STAGES).toEqual(['cron_default']);
    for (const stage of BACKGROUND_MODEL_STAGES as readonly string[]) {
      const triple = (
        BACKGROUND_MODEL_STAGE_KEYS as Record<
          string,
          { model_key: string; enabled_key: string; fallback_model_key: string }
        >
      )[stage];
      expect(triple.model_key).toBe(`${stage}_model`);
      expect(triple.enabled_key).toBe(`${stage}_fallback_enabled`);
      expect(triple.fallback_model_key).toBe(`${stage}_fallback_model`);
    }
  });
});

// ---------------------------------------------------------------------------
// resolveFallbackPolicy — backwards-compat defaults
// ---------------------------------------------------------------------------

describe('resolveFallbackPolicy — defaults preserve current behaviour', () => {
  it('returns fallbackEnabled=true + fallbackModel=BACKGROUND_MODEL_FALLBACKS for every stage when no prefs are set', () => {
    const db = makeDb({});
    for (const stage of BACKGROUND_MODEL_STAGES as readonly string[]) {
      const policy = resolveFallbackPolicy(db, stage);
      expect(policy.fallbackEnabled).toBe(true);
      expect(policy.fallbackModel).toBe(
        (BACKGROUND_MODEL_FALLBACKS as Record<string, string>)[
          `${stage}_model`
        ],
      );
      expect(policy.enabledKey).toBe(`${stage}_fallback_enabled`);
      expect(policy.modelKey).toBe(`${stage}_fallback_model`);
    }
  });

  it('returns defaults when db is null/undefined', () => {
    expect(resolveFallbackPolicy(null, 'cron_default')).toEqual({
      fallbackEnabled: true,
      fallbackModel: BACKGROUND_MODEL_FALLBACKS.cron_default_model,
      enabledKey: 'cron_default_fallback_enabled',
      modelKey: 'cron_default_fallback_model',
    });
    expect(resolveFallbackPolicy(undefined, 'cron_default').fallbackEnabled).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------------------
// resolveFallbackPolicy — explicit opt-out
// ---------------------------------------------------------------------------

describe('resolveFallbackPolicy — explicit *_fallback_enabled=false', () => {
  it('returns fallbackEnabled=false for cron_default when pref is "false"', () => {
    const db = makeDb({ cron_default_fallback_enabled: 'false' });
    const policy = resolveFallbackPolicy(db, 'cron_default');
    expect(policy.fallbackEnabled).toBe(false);
    // fallbackModel still resolves to default (caller will ignore it because enabled=false)
    expect(policy.fallbackModel).toBe(
      BACKGROUND_MODEL_FALLBACKS.cron_default_model,
    );
  });

  it('case-insensitive interpretation: "TRUE" → true, anything else → false', () => {
    expect(
      resolveFallbackPolicy(
        makeDb({ cron_default_fallback_enabled: 'TRUE' }),
        'cron_default',
      ).fallbackEnabled,
    ).toBe(true);
    expect(
      resolveFallbackPolicy(
        makeDb({ cron_default_fallback_enabled: '  true  ' }),
        'cron_default',
      ).fallbackEnabled,
    ).toBe(true);
    expect(
      resolveFallbackPolicy(
        makeDb({ cron_default_fallback_enabled: 'no' }),
        'cron_default',
      ).fallbackEnabled,
    ).toBe(false);
    expect(
      resolveFallbackPolicy(
        makeDb({ cron_default_fallback_enabled: '0' }),
        'cron_default',
      ).fallbackEnabled,
    ).toBe(false);
  });

  it('empty / null pref values fall through to default ("true")', () => {
    expect(
      resolveFallbackPolicy(
        makeDb({ cron_default_fallback_enabled: '' }),
        'cron_default',
      ).fallbackEnabled,
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// resolveFallbackPolicy — custom *_fallback_model override
// ---------------------------------------------------------------------------

describe('resolveFallbackPolicy — explicit *_fallback_model override', () => {
  it('returns the user-chosen fallback model when set + valid', () => {
    const db = makeDb({ cron_default_fallback_model: 'openai/gpt-5-mini' });
    expect(resolveFallbackPolicy(db, 'cron_default').fallbackModel).toBe(
      'openai/gpt-5-mini',
    );
  });

  it('accepts an Ollama-style provider/model override (Ollama-only path)', () => {
    const db = makeDb({
      cron_default_fallback_enabled: 'true',
      cron_default_fallback_model: 'ollama/llama3.2',
    });
    const policy = resolveFallbackPolicy(db, 'cron_default');
    expect(policy.fallbackEnabled).toBe(true);
    expect(policy.fallbackModel).toBe('ollama/llama3.2');
  });

  it('falls back to constants default + logs warn when model override is garbage', () => {
    const log = vi.fn();
    const db = makeDb({ cron_default_fallback_model: 'garbage value with spaces' });
    const got = resolveFallbackPolicy(db, 'cron_default', { log });
    expect(got.fallbackModel).toBe(BACKGROUND_MODEL_FALLBACKS.cron_default_model);
    expect(log).toHaveBeenCalled();
    expect(log.mock.calls[0][0]).toMatch(/invalid value/i);
    expect(log.mock.calls[0][0]).toMatch(/cron_default_fallback_model/);
  });

  it('falls back to constants default when override is empty string', () => {
    const db = makeDb({ cron_default_fallback_model: '' });
    expect(resolveFallbackPolicy(db, 'cron_default').fallbackModel).toBe(
      BACKGROUND_MODEL_FALLBACKS.cron_default_model,
    );
  });

  it('combination: enabled=false + custom model → still returns enabled=false', () => {
    const db = makeDb({
      cron_default_fallback_enabled: 'false',
      cron_default_fallback_model: 'openai/gpt-5',
    });
    const policy = resolveFallbackPolicy(db, 'cron_default');
    expect(policy.fallbackEnabled).toBe(false);
    expect(policy.fallbackModel).toBe('openai/gpt-5');
  });
});

// ---------------------------------------------------------------------------
// resolveFallbackPolicy — error paths
// ---------------------------------------------------------------------------

describe('resolveFallbackPolicy — error paths', () => {
  it('returns safe sentinel + logs warn for unknown stage', () => {
    const log = vi.fn();
    const db = makeDb({});
    const policy = resolveFallbackPolicy(db, 'totally_unknown_stage', { log });
    expect(policy).toEqual({
      fallbackEnabled: false,
      fallbackModel: '',
      enabledKey: '',
      modelKey: '',
    });
    expect(log).toHaveBeenCalled();
    expect(log.mock.calls[0][0]).toMatch(/unknown stage/i);
  });

  it('removed ambient stages (heartbeat etc.) are now unknown stages', () => {
    const log = vi.fn();
    const db = makeDb({});
    for (const stage of ['heartbeat', 'enrichment', 'consolidation', 'dream']) {
      const policy = resolveFallbackPolicy(db, stage, { log });
      expect(policy.fallbackEnabled).toBe(false);
      expect(policy.fallbackModel).toBe('');
    }
  });

  it('falls through to defaults + logs when DB read throws', () => {
    const log = vi.fn();
    const brokenDb = {
      prepare: () => ({
        get: () => {
          throw new Error('database is locked');
        },
      }),
    };
    const policy = resolveFallbackPolicy(brokenDb, 'cron_default', { log });
    // DB error → defaults preserved
    expect(policy.fallbackEnabled).toBe(true);
    expect(policy.fallbackModel).toBe(
      BACKGROUND_MODEL_FALLBACKS.cron_default_model,
    );
    // Both reads (enabled + model) failed, so log fired at least once
    expect(log).toHaveBeenCalled();
    expect(log.mock.calls[0][0]).toMatch(/DB read failed/);
  });
});
