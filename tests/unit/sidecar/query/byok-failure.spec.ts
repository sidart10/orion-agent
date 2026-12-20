/**
 * BYOK credential-failure detection tests (VAL-031)
 *
 * Covers `query/byok-failure.mjs` — the shared classifier imported by BOTH the
 * orchestrator error path (`query/handle-engine-error.mjs`) and the Pi error
 * path (`engine/pi-query-lifecycle.mjs`).
 *
 * Spec 9 keeps TWO Claude transports (ADR-008) and they must not be collapsed:
 * `orion-anthropic` (internal — Credits or BYOK; the target of every bare
 * `claude-*` id) and `anthropic` (Pi built-in — subscription OAuth). The two
 * regression blocks below pin that split in both directions.
 *
 * The contract under test:
 *   - classifyCredentialFailure: 401/403/invalid-key -> 'auth';
 *     quota/rate-limit/429 -> 'quota'; everything else -> null.
 *   - isAnthropicByok: ANTHROPIC_API_KEY set AND ANTHROPIC_BASE_URL unset
 *     (the VAL-011 DirectApi signature).
 *   - detectByokCredentialFailure: emits a {provider, reason} ONLY when an
 *     auth/quota error meets a BYOK provider; a non-auth error OR a non-BYOK
 *     provider yields null.
 *   - maybeEmitByokCredentialFailure: emits the camelCase
 *     `byokCredentialFailure` event when (and only when) detection qualifies.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  classifyCredentialFailure,
  isAnthropicByok,
  detectByokCredentialFailure,
  maybeEmitByokCredentialFailure,
} from '../../../../src-tauri/sidecar/query/byok-failure.mjs';
// Drives the REAL Spec 9 routing so the id -> transport -> credential-slug
// chain is pinned end-to-end rather than assumed.
import { resolvePiModelRoute } from '../../../../src-tauri/sidecar/engine/pi-model-resolver.mjs';

describe('byok-failure — classifyCredentialFailure', () => {
  it('classifies a 401 as auth', () => {
    expect(classifyCredentialFailure(new Error('Request failed with status 401'))).toBe(
      'auth',
    );
    expect(classifyCredentialFailure('unauthorized', null)).toBe('auth');
    expect(classifyCredentialFailure({ status: 401 })).toBe('auth');
  });

  it('classifies a 403 / forbidden as auth', () => {
    expect(classifyCredentialFailure(new Error('status 403 forbidden'))).toBe('auth');
    expect(classifyCredentialFailure({ status: 403 })).toBe('auth');
  });

  it('classifies an invalid-API-key error as auth', () => {
    expect(classifyCredentialFailure('invalid x-api-key')).toBe('auth');
    expect(classifyCredentialFailure('Invalid API key provided')).toBe('auth');
    expect(classifyCredentialFailure('AUTH_ERROR')).toBe('auth');
  });

  it('classifies quota-exceeded / rate-limit / 429 as quota', () => {
    expect(classifyCredentialFailure('quota_exceeded')).toBe('quota');
    expect(classifyCredentialFailure('You have hit your rate limit')).toBe('quota');
    expect(classifyCredentialFailure({ status: 429 })).toBe('quota');
    expect(classifyCredentialFailure('insufficient_quota')).toBe('quota');
    expect(classifyCredentialFailure('RESOURCE_EXHAUSTED')).toBe('quota');
  });

  it('returns null for a non-auth, non-quota error', () => {
    expect(classifyCredentialFailure(new Error('ECONNRESET'))).toBeNull();
    expect(classifyCredentialFailure('the model produced no output')).toBeNull();
    expect(classifyCredentialFailure(null)).toBeNull();
    expect(classifyCredentialFailure({ status: 500 })).toBeNull();
  });

  it('reads sdkErrors[] and upstreamErrorMessage fields', () => {
    expect(
      classifyCredentialFailure({ sdkErrors: ['boom', 'status 401 here'] }),
    ).toBe('auth');
    expect(
      classifyCredentialFailure({ upstreamErrorMessage: 'API key invalid' }),
    ).toBe('auth');
  });
});

describe('byok-failure — isAnthropicByok', () => {
  it('is true when ANTHROPIC_API_KEY is set and ANTHROPIC_BASE_URL is unset', () => {
    expect(isAnthropicByok({ ANTHROPIC_API_KEY: 'sk-ant-xxx' })).toBe(true);
  });

  it('is false when ANTHROPIC_BASE_URL is also set (proxy / Orion Credits)', () => {
    expect(
      isAnthropicByok({
        ANTHROPIC_API_KEY: 'sk-ant-xxx',
        ANTHROPIC_BASE_URL: 'https://orion-api.workers.dev',
      }),
    ).toBe(false);
  });

  it('is false when ANTHROPIC_API_KEY is unset', () => {
    expect(isAnthropicByok({})).toBe(false);
    expect(isAnthropicByok({ ANTHROPIC_API_KEY: '' })).toBe(false);
  });
});

describe('byok-failure — detectByokCredentialFailure (claude)', () => {
  it('returns {anthropic, auth} for a 401 when Anthropic is BYOK', () => {
    expect(
      detectByokCredentialFailure({
        engine: 'claude',
        error: new Error('status 401'),
        env: { ANTHROPIC_API_KEY: 'sk-ant-xxx' },
      }),
    ).toEqual({ provider: 'anthropic', reason: 'auth' });
  });

  it('returns {anthropic, quota} for a quota error when Anthropic is BYOK', () => {
    expect(
      detectByokCredentialFailure({
        engine: 'claude',
        error: new Error('quota_exceeded'),
        env: { ANTHROPIC_API_KEY: 'sk-ant-xxx' },
      }),
    ).toEqual({ provider: 'anthropic', reason: 'quota' });
  });

  it('returns null for a 401 when Anthropic is NOT BYOK (proxy mode)', () => {
    expect(
      detectByokCredentialFailure({
        engine: 'claude',
        error: new Error('status 401'),
        env: {
          ANTHROPIC_API_KEY: 'sk-ant-xxx',
          ANTHROPIC_BASE_URL: 'https://orion-api.workers.dev',
        },
      }),
    ).toBeNull();
  });

  it('returns null for a non-auth error even when Anthropic is BYOK', () => {
    expect(
      detectByokCredentialFailure({
        engine: 'claude',
        error: new Error('network timeout'),
        env: { ANTHROPIC_API_KEY: 'sk-ant-xxx' },
      }),
    ).toBeNull();
  });
});

describe('byok-failure — detectByokCredentialFailure (pi)', () => {
  const originalByok = process.env.ORION_PI_BYOK;

  afterEach(() => {
    if (originalByok === undefined) delete process.env.ORION_PI_BYOK;
    else process.env.ORION_PI_BYOK = originalByok;
  });

  it('returns {provider, auth} for a 401 when the Pi provider is BYOK', () => {
    process.env.ORION_PI_BYOK = 'openai,google';
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider: 'openai',
        error: { errorMessage: 'invalid api key', errorCode: 'AUTH_ERROR' },
      }),
    ).toEqual({ provider: 'openai', reason: 'auth' });
  });

  it('returns {provider, quota} for a rate-limit error when the Pi provider is BYOK', () => {
    process.env.ORION_PI_BYOK = 'openrouter';
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider: 'openrouter',
        error: new Error('429 Too Many Requests'),
      }),
    ).toEqual({ provider: 'openrouter', reason: 'quota' });
  });

  it('returns null when the failing Pi provider is NOT in ORION_PI_BYOK', () => {
    process.env.ORION_PI_BYOK = 'google';
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider: 'openai',
        error: new Error('status 401'),
      }),
    ).toBeNull();
  });

  it('returns null when ORION_PI_BYOK is unset (no Pi provider is BYOK)', () => {
    delete process.env.ORION_PI_BYOK;
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider: 'openai',
        error: new Error('status 401'),
      }),
    ).toBeNull();
  });

  it('returns null for a non-auth Pi error even when the provider is BYOK', () => {
    process.env.ORION_PI_BYOK = 'openai';
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider: 'openai',
        error: new Error('safety filter blocked output'),
      }),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// REGRESSION (Spec 9 Task 16 adversarial review, 2026-07-27)
//
// Spec 9 rewrites every bare `claude-*` id to the INTERNAL 'orion-anthropic'
// transport. The pi branch used to test that provider against ORION_PI_BYOK —
// a list that holds Pi provider slugs only and excludes Anthropic BY
// CONSTRUCTION (config.rs::PI_PROVIDER_ENV + its guard test). The check was
// therefore unsatisfiable and the Anthropic-BYOK banner could never fire: a
// user whose own key 401'd got a bare error with no recovery affordance.
//
// These tests drive the REAL resolver so the coupling is pinned end-to-end —
// if `resolvePiModelRoute` ever renames the transport, this fails rather than
// silently going quiet again.
// ---------------------------------------------------------------------------
describe('byok-failure — orion-anthropic transport (Spec 9 regression)', () => {
  const originalByok = process.env.ORION_PI_BYOK;

  afterEach(() => {
    if (originalByok === undefined) delete process.env.ORION_PI_BYOK;
    else process.env.ORION_PI_BYOK = originalByok;
  });

  /** The BYOK/DirectApi env signature: own key, no Worker proxy. */
  const BYOK_ENV = { ANTHROPIC_API_KEY: 'sk-ant-xxx' };
  /** The Orion Credits signature: proxy pair staged, no user key. */
  const CREDITS_ENV = {
    ANTHROPIC_BASE_URL: 'https://orion-api.workers.dev',
    ANTHROPIC_AUTH_TOKEN: '11111111-2222-3333-4444-555555555555',
  };

  it('resolves a bare claude-* id to the orion-anthropic transport', () => {
    // Premise check — the rest of this block depends on it.
    expect(resolvePiModelRoute('claude-opus-4-6').provider).toBe(
      'orion-anthropic',
    );
    expect(resolvePiModelRoute('anthropic/claude-opus-4-6').provider).toBe(
      'anthropic',
    );
  });

  it('emits for a bare claude-* id whose BYOK key 401s', () => {
    // The exact regression: this returned null for every input.
    delete process.env.ORION_PI_BYOK; // orion-anthropic can never be listed here
    const { provider } = resolvePiModelRoute('claude-opus-4-6');
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider,
        error: new Error('status 401 invalid x-api-key'),
        env: BYOK_ENV,
      }),
      // Reported under the CREDENTIAL slug, not the transport name — the
      // banner's session-fallback validates against KNOWN_PROVIDERS.
    ).toEqual({ provider: 'anthropic', reason: 'auth' });
  });

  it('emits quota for a bare claude-* id whose BYOK key is rate-limited', () => {
    const { provider } = resolvePiModelRoute('claude-haiku-4-5-20251001');
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider,
        error: new Error('429 Too Many Requests'),
        env: BYOK_ENV,
      }),
    ).toEqual({ provider: 'anthropic', reason: 'quota' });
  });

  it('survives the [1m] suffix (resolver strips it, provider is unchanged)', () => {
    const { provider } = resolvePiModelRoute('claude-opus-4-6[1m]');
    expect(provider).toBe('orion-anthropic');
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider,
        error: new Error('status 403'),
        env: BYOK_ENV,
      }),
    ).toEqual({ provider: 'anthropic', reason: 'auth' });
  });

  it('never emits the raw transport name (would throw UnknownProvider)', () => {
    const result = detectByokCredentialFailure({
      engine: 'pi',
      provider: 'orion-anthropic',
      error: new Error('status 401'),
      env: BYOK_ENV,
    });
    expect(result?.provider).not.toBe('orion-anthropic');
  });

  it('stays silent on Orion Credits — there is no user key to blame', () => {
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider: 'orion-anthropic',
        error: new Error('status 401'),
        env: CREDITS_ENV,
      }),
    ).toBeNull();
  });

  it('stays silent when the transport is unconfigured', () => {
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider: 'orion-anthropic',
        error: new Error('status 401'),
        env: {},
      }),
    ).toBeNull();
  });

  it('stays silent on a non-auth error even in BYOK mode', () => {
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider: 'orion-anthropic',
        error: new Error('network timeout'),
        env: BYOK_ENV,
      }),
    ).toBeNull();
  });

  it('ignores ORION_PI_BYOK for orion-anthropic (env signature is authority)', () => {
    // Even if something wrongly listed it, the DirectApi signature decides.
    process.env.ORION_PI_BYOK = 'orion-anthropic,anthropic';
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider: 'orion-anthropic',
        error: new Error('status 401'),
        env: CREDITS_ENV,
      }),
    ).toBeNull();
  });
});

describe('byok-failure — anthropic OAuth transport stays distinct', () => {
  const originalByok = process.env.ORION_PI_BYOK;

  afterEach(() => {
    if (originalByok === undefined) delete process.env.ORION_PI_BYOK;
    else process.env.ORION_PI_BYOK = originalByok;
  });

  // ADR-008: `anthropic/<id>` is the Claude-subscription OAuth route — a
  // SEPARATE retained transport. It holds no Orion-managed key, and the
  // session-fallback the banner offers only un-stages the orion-anthropic BYOK
  // key, so an explicit `anthropic/<id>` request would still route to OAuth.
  // A banner there is a dead affordance. These tests keep the two transports
  // from being collapsed in either direction.
  it('does not emit for an explicit anthropic/<id> auth failure', () => {
    const { provider } = resolvePiModelRoute('anthropic/claude-opus-4-6');
    expect(provider).toBe('anthropic');
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider,
        error: new Error('status 401 unauthorized'),
        env: { ANTHROPIC_API_KEY: 'sk-ant-xxx' },
      }),
    ).toBeNull();
  });

  it('does not emit for an explicit anthropic/<id> quota failure', () => {
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider: 'anthropic',
        error: new Error('429 rate limit exceeded'),
        env: { ANTHROPIC_API_KEY: 'sk-ant-xxx' },
      }),
    ).toBeNull();
  });

  it('stays silent even if anthropic is wrongly listed in ORION_PI_BYOK', () => {
    // config.rs excludes it by construction; this pins the sidecar side too.
    process.env.ORION_PI_BYOK = 'anthropic';
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider: 'anthropic',
        error: new Error('status 401'),
        env: {},
      }),
    ).toBeNull();
  });

  it('leaves genuine Pi BYOK providers on the ORION_PI_BYOK path', () => {
    // Guard against the fix over-reaching into unrelated providers.
    process.env.ORION_PI_BYOK = 'google';
    expect(
      detectByokCredentialFailure({
        engine: 'pi',
        provider: 'google',
        error: new Error('status 401'),
        env: {},
      }),
    ).toEqual({ provider: 'google', reason: 'auth' });
  });
});

describe('byok-failure — maybeEmitByokCredentialFailure', () => {
  const originalByok = process.env.ORION_PI_BYOK;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (originalByok === undefined) delete process.env.ORION_PI_BYOK;
    else process.env.ORION_PI_BYOK = originalByok;
  });

  it('emits a camelCase byokCredentialFailure event on a qualifying failure', () => {
    const emit = vi.fn();
    const payload = maybeEmitByokCredentialFailure(emit, {
      engine: 'claude',
      error: new Error('status 403'),
      env: { ANTHROPIC_API_KEY: 'sk-ant-xxx' },
    });
    expect(payload).toEqual({ provider: 'anthropic', reason: 'auth' });
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({
      type: 'byokCredentialFailure',
      provider: 'anthropic',
      reason: 'auth',
    });
  });

  it('does NOT emit when the failure does not qualify', () => {
    const emit = vi.fn();
    const payload = maybeEmitByokCredentialFailure(emit, {
      engine: 'claude',
      error: new Error('network down'),
      env: { ANTHROPIC_API_KEY: 'sk-ant-xxx' },
    });
    expect(payload).toBeNull();
    expect(emit).not.toHaveBeenCalled();
  });

  it('does NOT emit when the provider is not BYOK', () => {
    const emit = vi.fn();
    const payload = maybeEmitByokCredentialFailure(emit, {
      engine: 'claude',
      error: new Error('status 401'),
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-xxx',
        ANTHROPIC_BASE_URL: 'https://orion-api.workers.dev',
      },
    });
    expect(payload).toBeNull();
    expect(emit).not.toHaveBeenCalled();
  });

  it('never throws into the caller even when emit throws', () => {
    const emit = vi.fn(() => {
      throw new Error('emit blew up');
    });
    expect(() =>
      maybeEmitByokCredentialFailure(emit, {
        engine: 'claude',
        error: new Error('status 401'),
        env: { ANTHROPIC_API_KEY: 'sk-ant-xxx' },
      }),
    ).not.toThrow();
  });
});
