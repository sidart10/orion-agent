/**
 * OpenRouter BYOK sharp-edge guard tests (VAL-033).
 *
 * The assertion: when BYOK OpenRouter is configured, EVERY upstream OpenRouter
 * request body MUST include `provider.allow_fallbacks:false` AND
 * `provider.only:[<slug>]` — BOTH parameters, always — so OpenRouter can never
 * silently re-route a request to a different (often pricier) upstream and
 * surprise-bill the user's OpenRouter credits.
 *
 * Reference: docs/architecture/billing-pipeline-invariants.md ("OpenRouter BYOK:
 * the `allow_fallbacks:false` sharp-edge guard") — both params are required.
 *
 * The integration assertion (`describe('integration ...')` below) builds the
 * EXACT `provider` field the Pi SDK puts on the wire — via
 * `buildOpenRouterRequestProvider()`, which faithfully mirrors the SDK's
 * `openai-completions.js` request-build rule — and asserts BOTH params appear
 * for a BYOK OpenRouter request and NO `provider` field appears for a
 * non-BYOK / non-OpenRouter request.
 */

import { describe, it, expect } from 'vitest';

// The guard is an untyped `.mjs` module — declare the shapes locally so the
// test asserts against typed values instead of the inferred `object`.
import * as guardModule from '../../../../src-tauri/sidecar/engine/openrouter-guard.mjs';

/** The OpenRouter `provider` routing object — what lands in the request body. */
interface OpenRouterProviderField {
  allow_fallbacks: boolean;
  only: string[];
  [k: string]: unknown;
}

/** Minimal Pi model shape for these tests. */
interface PiModel {
  id: string;
  provider: string;
  baseUrl: string;
  compat?: { openRouterRouting?: OpenRouterProviderField; [k: string]: unknown };
  [k: string]: unknown;
}

const guard = guardModule as unknown as {
  parseOpenRouterLockSlugs: (raw: unknown) => string[];
  buildOpenRouterProviderField: (slugs: unknown) => OpenRouterProviderField;
  applyOpenRouterGuard: (model: PiModel | null | undefined, slugs: unknown) => PiModel;
  buildOpenRouterRequestProvider: (
    model: PiModel | null | undefined,
  ) => OpenRouterProviderField | undefined;
  OPENROUTER_PROVIDER_LOCK_KEY: string;
  DEFAULT_OPENROUTER_LOCK_SLUG: string;
};

const {
  parseOpenRouterLockSlugs,
  buildOpenRouterProviderField,
  applyOpenRouterGuard,
  buildOpenRouterRequestProvider,
  OPENROUTER_PROVIDER_LOCK_KEY,
  DEFAULT_OPENROUTER_LOCK_SLUG,
} = guard;

// A faithful stand-in for a real Pi OpenRouter model object — the shape the
// registry / getModel() returns. `baseUrl` carries `openrouter.ai` exactly as
// the built-in OpenRouter models do (verified against
// node_modules/@earendil-works/pi-ai/dist/models.generated.js).
function makeOpenRouterModel(overrides: Partial<PiModel> = {}): PiModel {
  return {
    id: 'anthropic/claude-sonnet-4.5',
    name: 'Anthropic: Claude Sonnet 4.5',
    api: 'openai-completions',
    provider: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    reasoning: true,
    input: ['text'],
    cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200000,
    maxTokens: 8192,
    ...overrides,
  };
}

// A native (non-OpenRouter) model — its baseUrl does NOT contain openrouter.ai,
// so the SDK never injects a `provider` field for it.
function makeNativeModel(overrides: Partial<PiModel> = {}): PiModel {
  return {
    id: 'gpt-5',
    name: 'OpenAI: GPT-5',
    api: 'openai-completions',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    reasoning: true,
    input: ['text'],
    cost: { input: 1, output: 4, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 400000,
    maxTokens: 16384,
    ...overrides,
  };
}

// ─── parseOpenRouterLockSlugs ───────────────────────────────────────────────

describe('parseOpenRouterLockSlugs', () => {
  it('parses a single slug', () => {
    expect(parseOpenRouterLockSlugs('anthropic')).toEqual(['anthropic']);
  });

  it('parses a comma-separated list, trimming + lowercasing', () => {
    expect(parseOpenRouterLockSlugs(' Anthropic , OpenAI ,google-vertex')).toEqual([
      'anthropic',
      'openai',
      'google-vertex',
    ]);
  });

  it('de-duplicates repeated slugs', () => {
    expect(parseOpenRouterLockSlugs('anthropic,anthropic,Anthropic')).toEqual([
      'anthropic',
    ]);
  });

  it('drops empty entries', () => {
    expect(parseOpenRouterLockSlugs('anthropic,,  ,openai')).toEqual([
      'anthropic',
      'openai',
    ]);
  });

  it('returns [] for null / undefined / blank / non-string', () => {
    expect(parseOpenRouterLockSlugs(null)).toEqual([]);
    expect(parseOpenRouterLockSlugs(undefined)).toEqual([]);
    expect(parseOpenRouterLockSlugs('')).toEqual([]);
    expect(parseOpenRouterLockSlugs('   ')).toEqual([]);
    expect(parseOpenRouterLockSlugs(123)).toEqual([]);
  });
});

// ─── buildOpenRouterProviderField ───────────────────────────────────────────

describe('buildOpenRouterProviderField', () => {
  it('ALWAYS sets allow_fallbacks:false (the non-negotiable guard)', () => {
    expect(buildOpenRouterProviderField(['anthropic']).allow_fallbacks).toBe(false);
    expect(buildOpenRouterProviderField([]).allow_fallbacks).toBe(false);
    expect(buildOpenRouterProviderField(null).allow_fallbacks).toBe(false);
  });

  it('sets only to the supplied slugs', () => {
    expect(buildOpenRouterProviderField(['anthropic', 'openai']).only).toEqual([
      'anthropic',
      'openai',
    ]);
  });

  it('falls back to the default slug so only is NEVER empty', () => {
    // VAL-033 requires BOTH params — an empty `only` would defeat the guard
    // and be rejected by OpenRouter.
    expect(buildOpenRouterProviderField([]).only).toEqual([
      DEFAULT_OPENROUTER_LOCK_SLUG,
    ]);
    expect(buildOpenRouterProviderField(null).only).toEqual([
      DEFAULT_OPENROUTER_LOCK_SLUG,
    ]);
    expect(buildOpenRouterProviderField(undefined).only).toEqual([
      DEFAULT_OPENROUTER_LOCK_SLUG,
    ]);
  });

  it('filters out blank slugs before deciding only', () => {
    expect(buildOpenRouterProviderField(['', '  ']).only).toEqual([
      DEFAULT_OPENROUTER_LOCK_SLUG,
    ]);
    expect(buildOpenRouterProviderField(['anthropic', '', '  ']).only).toEqual([
      'anthropic',
    ]);
  });
});

// ─── applyOpenRouterGuard ───────────────────────────────────────────────────

describe('applyOpenRouterGuard', () => {
  it('injects compat.openRouterRouting with BOTH params', () => {
    const model = makeOpenRouterModel();
    const guarded = applyOpenRouterGuard(model, ['anthropic']);
    expect(guarded.compat?.openRouterRouting?.allow_fallbacks).toBe(false);
    expect(guarded.compat?.openRouterRouting?.only).toEqual(['anthropic']);
  });

  it('does NOT mutate the input model (clone semantics)', () => {
    // The Pi registry hands out shared model references; an in-place write
    // would leak the guard into unrelated non-BYOK queries.
    const model = makeOpenRouterModel();
    const guarded = applyOpenRouterGuard(model, ['anthropic']);
    expect(model.compat).toBeUndefined();
    expect(guarded).not.toBe(model);
  });

  it('preserves existing compat fields', () => {
    const model = makeOpenRouterModel({
      compat: { thinkingFormat: 'openrouter' },
    });
    const guarded = applyOpenRouterGuard(model, ['anthropic']);
    expect(guarded.compat?.thinkingFormat).toBe('openrouter');
    expect(guarded.compat?.openRouterRouting?.allow_fallbacks).toBe(false);
  });

  it('merges into a pre-existing openRouterRouting (guard wins, hints survive)', () => {
    const model = makeOpenRouterModel({
      compat: {
        openRouterRouting: {
          sort: 'price',
          allow_fallbacks: true,
          only: [],
        },
      },
    });
    const guarded = applyOpenRouterGuard(model, ['anthropic']);
    expect(guarded.compat?.openRouterRouting?.sort).toBe('price');
    // The guard overrides the dangerous allow_fallbacks:true.
    expect(guarded.compat?.openRouterRouting?.allow_fallbacks).toBe(false);
    expect(guarded.compat?.openRouterRouting?.only).toEqual(['anthropic']);
  });

  it('falls back to the default slug when no lock slugs are supplied', () => {
    const guarded = applyOpenRouterGuard(makeOpenRouterModel(), []);
    expect(guarded.compat?.openRouterRouting?.only).toEqual([
      DEFAULT_OPENROUTER_LOCK_SLUG,
    ]);
  });

  it('returns null/undefined input unchanged (defensive)', () => {
    expect(applyOpenRouterGuard(null, ['anthropic'])).toBeNull();
    expect(applyOpenRouterGuard(undefined, ['anthropic'])).toBeUndefined();
  });
});

// ─── INTEGRATION: the request body the SDK puts on the wire (VAL-033) ────────

describe('integration — OpenRouter request body (VAL-033)', () => {
  it('a BYOK OpenRouter request body carries BOTH provider params', () => {
    // Simulate the full BYOK path: registry hands us an OpenRouter model, the
    // guard clones + injects, and the Pi SDK copies compat.openRouterRouting
    // into the request body's `provider` field.
    const registryModel = makeOpenRouterModel();
    const guardedModel = applyOpenRouterGuard(registryModel, ['anthropic']);

    // buildOpenRouterRequestProvider mirrors the SDK's openai-completions.js
    // request-build rule EXACTLY — this IS the `provider` field on the wire.
    const requestProvider = buildOpenRouterRequestProvider(guardedModel);

    expect(requestProvider).toBeDefined();
    // VAL-033 hard core — BOTH params, always:
    expect(requestProvider?.allow_fallbacks).toBe(false);
    expect(requestProvider?.only).toBeDefined();
    expect(Array.isArray(requestProvider?.only)).toBe(true);
    expect((requestProvider?.only ?? []).length).toBeGreaterThan(0);
    expect(requestProvider?.only).toEqual(['anthropic']);
  });

  it('a BYOK OpenRouter request with NO user slug still carries BOTH params', () => {
    // Even when the user never picked a slug, the guard must still ship a
    // non-empty `only` (default slug) + allow_fallbacks:false.
    const guardedModel = applyOpenRouterGuard(makeOpenRouterModel(), []);
    const requestProvider = buildOpenRouterRequestProvider(guardedModel);

    expect(requestProvider).toBeDefined();
    expect(requestProvider?.allow_fallbacks).toBe(false);
    expect((requestProvider?.only ?? []).length).toBeGreaterThan(0);
  });

  it('a non-BYOK OpenRouter request has NO injected provider field', () => {
    // When OpenRouter routes through Orion's pooled-credits key, the guard is
    // NOT applied — Orion owns the routing choice. The registry model is used
    // unmodified, so the SDK injects nothing.
    const registryModel = makeOpenRouterModel(); // no guard applied
    const requestProvider = buildOpenRouterRequestProvider(registryModel);
    expect(requestProvider).toBeUndefined();
  });

  it('a native (non-OpenRouter) BYOK request has NO injected provider field', () => {
    // Even if the guard were mistakenly applied to a native model, the SDK
    // only injects for openrouter.ai baseUrls — a native model gets nothing.
    const nativeModel = makeNativeModel();
    expect(buildOpenRouterRequestProvider(nativeModel)).toBeUndefined();

    // And applying the guard to a native model still yields no request
    // provider field, because the SDK gates on the openrouter.ai baseUrl.
    const guardedNative = applyOpenRouterGuard(nativeModel, ['anthropic']);
    expect(buildOpenRouterRequestProvider(guardedNative)).toBeUndefined();
  });

  it('multi-slug lock: only carries every user-chosen upstream', () => {
    const guarded = applyOpenRouterGuard(makeOpenRouterModel(), [
      'anthropic',
      'openai',
      'google-vertex',
    ]);
    const requestProvider = buildOpenRouterRequestProvider(guarded);
    expect(requestProvider?.allow_fallbacks).toBe(false);
    expect(requestProvider?.only).toEqual([
      'anthropic',
      'openai',
      'google-vertex',
    ]);
  });
});

// ─── constants ──────────────────────────────────────────────────────────────

describe('constants', () => {
  it('exposes the user_preferences key for the provider lock', () => {
    expect(OPENROUTER_PROVIDER_LOCK_KEY).toBe('openrouter_provider_lock');
  });

  it('exposes a non-empty default lock slug', () => {
    expect(typeof DEFAULT_OPENROUTER_LOCK_SLUG).toBe('string');
    expect(DEFAULT_OPENROUTER_LOCK_SLUG.length).toBeGreaterThan(0);
  });
});
