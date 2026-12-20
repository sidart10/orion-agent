/**
 * Pi Model Registry Tests
 *
 * Tests for the singleton ModelRegistry bridge: getOrCreateModelRegistry(),
 * resetModelRegistry(), and getConfiguredProviderCount().
 *
 * Uses vi.hoisted() + vi.mock() to mock @earendil-works/pi-coding-agent
 * (same pattern as pi-session.spec.ts).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Hoisted mocks — must be declared before vi.mock calls
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const registeredProviders = new Map<string, any>();
  const mockModelRegistry = {
    registerProvider: vi.fn((provider: string, config: any) => {
      registeredProviders.set(provider, config);
    }),
    getAvailable: vi.fn(() => {
      // Return one entry per registered provider
      return Array.from(registeredProviders.keys()).map((p) => ({
        provider: p,
        id: `${p}-model`,
        name: `${p} Model`,
      }));
    }),
  };
  const mockAuthStorage = {
    get: vi.fn(() => undefined),
    set: vi.fn(),
    setRuntimeApiKey: vi.fn(),
  };

  return {
    registeredProviders,
    mockModelRegistry,
    mockAuthStorage,
    ModelRegistry: {
      inMemory: vi.fn(() => mockModelRegistry),
    },
    AuthStorage: {
      inMemory: vi.fn(() => mockAuthStorage),
      create: vi.fn(() => mockAuthStorage),
    },
  };
});

vi.mock('@earendil-works/pi-coding-agent', () => ({
  ModelRegistry: mocks.ModelRegistry,
  AuthStorage: mocks.AuthStorage,
}));

vi.mock('../../../../src-tauri/sidecar/engine/codex-cli-import.mjs', () => ({
  resolveCodexCliCredential: vi.fn(() => null),
}));

vi.mock('../../../../src-tauri/sidecar/lib/paths.mjs', () => ({
  getOrionHome: vi.fn(() => '/tmp/orion-pi-model-registry-test'),
}));

// Also mock the absolute path variant for vitest resolution compatibility
vi.mock('../../../../src-tauri/sidecar/node_modules/@earendil-works/pi-coding-agent', () => ({
  ModelRegistry: mocks.ModelRegistry,
  AuthStorage: mocks.AuthStorage,
}));

// ---------------------------------------------------------------------------
// Module under test (imported AFTER mocks)
// ---------------------------------------------------------------------------

import {
  getOrCreateModelRegistry,
  resetModelRegistry,
  getConfiguredProviderCount,
  registerOrionAnthropicProvider,
  applyCredentialHotswap,
  applyOrionAnthropicContextVariant,
  OrionAnthropicConfigurationError,
  ORION_ANTHROPIC_MODEL_IDS,
} from '../../../../src-tauri/sidecar/engine/pi-model-registry.mjs';
import {
  ORION_ANTHROPIC_BASE_CONTEXT,
  ORION_ANTHROPIC_1M_CONTEXT,
  ORION_ANTHROPIC_1M_BETA,
} from '../../../../src-tauri/sidecar/config/constants.mjs';

// ---------------------------------------------------------------------------
// Env var management
// ---------------------------------------------------------------------------

const ENV_VARS = [
  'CEREBRAS_API_KEY',
  'DEEPSEEK_API_KEY',
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'MINIMAX_API_KEY',
  'MISTRAL_API_KEY',
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
  'AI_GATEWAY_API_KEY',
  'XAI_API_KEY',
  // orion-anthropic transport env: a developer shell carrying ANTHROPIC_BASE_URL
  // without its counterpart is a "partial Credits pair", which makes
  // registerOrionAnthropicProvider throw ORION_ANTHROPIC_TRANSPORT_CONFLICT and
  // register zero providers. Clear the whole trio at the TOP level so every test
  // — not just the nested orion-anthropic block — starts from a neutral transport.
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
];

const savedEnv: Record<string, string | undefined> = {};

describe('pi-model-registry', () => {
  beforeEach(() => {
    // Save and clear env vars
    for (const key of ENV_VARS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    // Reset singleton between tests
    resetModelRegistry();
    // Reset mock state
    mocks.registeredProviders.clear();
    mocks.mockModelRegistry.registerProvider.mockClear();
    mocks.mockModelRegistry.getAvailable.mockClear();
    mocks.ModelRegistry.inMemory.mockClear();
    mocks.AuthStorage.inMemory.mockClear();
    mocks.AuthStorage.create.mockClear();
    mocks.mockAuthStorage.get.mockClear();
    mocks.mockAuthStorage.set.mockClear();
    mocks.mockAuthStorage.setRuntimeApiKey.mockClear();
  });

  afterEach(() => {
    // Restore env vars
    for (const key of ENV_VARS) {
      if (savedEnv[key] !== undefined) {
        process.env[key] = savedEnv[key];
      } else {
        delete process.env[key];
      }
    }
  });

  // ===========================================================================
  // Singleton behavior
  // ===========================================================================

  describe('singleton', () => {
    it('returns the same instance on repeated calls', () => {
      process.env.OPENAI_API_KEY = 'test-key-1';

      const first = getOrCreateModelRegistry();
      const second = getOrCreateModelRegistry();

      expect(first).toBe(second);
      // ModelRegistry.inMemory should only be called once
      expect(mocks.ModelRegistry.inMemory).toHaveBeenCalledTimes(1);
    });

    it('returns a new instance after resetModelRegistry()', () => {
      process.env.OPENAI_API_KEY = 'test-key-1';

      const first = getOrCreateModelRegistry();
      resetModelRegistry();

      // Clear registered providers for fresh instance
      mocks.registeredProviders.clear();
      const second = getOrCreateModelRegistry();

      expect(first).not.toBe(second);
      expect(mocks.ModelRegistry.inMemory).toHaveBeenCalledTimes(2);
    });
  });

  // ===========================================================================
  // registerProvider from env vars
  // ===========================================================================

  describe('registerProvider from env', () => {
    it('registers providers that have API keys in process.env', () => {
      process.env.OPENAI_API_KEY = 'sk-test-openai';
      process.env.GEMINI_API_KEY = 'test-gemini';

      getOrCreateModelRegistry();

      expect(mocks.mockModelRegistry.registerProvider).toHaveBeenCalledWith('openai', {
        apiKey: 'sk-test-openai',
      });
      expect(mocks.mockModelRegistry.registerProvider).toHaveBeenCalledWith('google', {
        apiKey: 'test-gemini',
      });
      expect(mocks.mockModelRegistry.registerProvider).toHaveBeenCalledTimes(2);
    });

    it('skips providers without API keys', () => {
      // Only set one key
      process.env.GROQ_API_KEY = 'test-groq';

      getOrCreateModelRegistry();

      expect(mocks.mockModelRegistry.registerProvider).toHaveBeenCalledTimes(1);
      expect(mocks.mockModelRegistry.registerProvider).toHaveBeenCalledWith('groq', {
        apiKey: 'test-groq',
      });
    });

    it('registers zero providers when no env vars are set', () => {
      getOrCreateModelRegistry();
      expect(mocks.mockModelRegistry.registerProvider).not.toHaveBeenCalled();
    });

    it('returns both modelRegistry and authStorage', () => {
      const result = getOrCreateModelRegistry();
      expect(result).toHaveProperty('modelRegistry');
      expect(result).toHaveProperty('authStorage');
    });
  });

  // ===========================================================================
  // getConfiguredProviderCount
  // ===========================================================================

  describe('getConfiguredProviderCount', () => {
    it('returns 0 when no registry has been created', () => {
      // resetModelRegistry() was called in beforeEach, so cached is null
      expect(getConfiguredProviderCount()).toBe(0);
    });

    it('returns count of available providers', () => {
      process.env.OPENAI_API_KEY = 'sk-test';
      process.env.GEMINI_API_KEY = 'test-gemini';
      process.env.DEEPSEEK_API_KEY = 'test-deepseek';

      getOrCreateModelRegistry();

      expect(getConfiguredProviderCount()).toBe(3);
    });

    it('returns updated count after reset and re-creation with different keys', () => {
      process.env.OPENAI_API_KEY = 'sk-test';
      getOrCreateModelRegistry();
      expect(getConfiguredProviderCount()).toBe(1);

      resetModelRegistry();
      mocks.registeredProviders.clear();

      process.env.GEMINI_API_KEY = 'test-gemini';
      getOrCreateModelRegistry();
      // Now 2 keys: OPENAI + GEMINI
      expect(getConfiguredProviderCount()).toBe(2);
    });
  });

  // ===========================================================================
  // Phase 2 proxied providers — device identity must WIN over the pooled env key
  // (AuthStorage resolves env vars BEFORE the registerProvider config, so the
  // proxied branch must pin the device id via setRuntimeApiKey — the
  // highest-priority source. Regression for the live 401 found 2026-07-02.)
  // ===========================================================================

  describe('proxied provider runtime key override', () => {
    const PROXY_ENV = [
      'ORION_PI_PROXY_PROVIDERS',
      'ORION_PROXY_URL',
      'ORION_DEVICE_ID',
      'DEVICE_ID',
    ] as const;
    const savedProxyEnv: Record<string, string | undefined> = {};

    beforeEach(() => {
      for (const key of PROXY_ENV) {
        savedProxyEnv[key] = process.env[key];
        delete process.env[key];
      }
    });

    afterEach(() => {
      for (const key of PROXY_ENV) {
        if (savedProxyEnv[key] !== undefined) {
          process.env[key] = savedProxyEnv[key];
        } else {
          delete process.env[key];
        }
      }
    });

    it('pins the device id as AuthStorage runtime override for a proxied provider', () => {
      process.env.GEMINI_API_KEY = 'pooled-gemini-key';
      process.env.ORION_PI_PROXY_PROVIDERS = 'google';
      process.env.ORION_PROXY_URL = 'https://worker.test';
      process.env.ORION_DEVICE_ID = '550e8400-e29b-41d4-a716-446655440000';

      getOrCreateModelRegistry();

      expect(mocks.mockModelRegistry.registerProvider).toHaveBeenCalledWith('google', {
        apiKey: '550e8400-e29b-41d4-a716-446655440000',
        baseUrl: 'https://worker.test/pi/google/v1beta',
      });
      expect(mocks.mockAuthStorage.setRuntimeApiKey).toHaveBeenCalledWith(
        'google',
        '550e8400-e29b-41d4-a716-446655440000',
      );
    });

    it('does NOT set a runtime override for direct (non-proxied) providers', () => {
      process.env.GROQ_API_KEY = 'pooled-groq-key';
      process.env.ORION_PI_PROXY_PROVIDERS = 'google';
      process.env.ORION_PROXY_URL = 'https://worker.test';
      process.env.ORION_DEVICE_ID = '550e8400-e29b-41d4-a716-446655440000';

      getOrCreateModelRegistry();

      expect(mocks.mockModelRegistry.registerProvider).toHaveBeenCalledWith('groq', {
        apiKey: 'pooled-groq-key',
      });
      expect(mocks.mockAuthStorage.setRuntimeApiKey).not.toHaveBeenCalledWith(
        'groq',
        expect.anything(),
      );
    });
  });

  // ===========================================================================
  // Spec 8 (M7) — internal orion-anthropic provider registration. The
  // registration ATTEMPT follows ANY staged transport material (baseUrl,
  // auth token, or BYOK key): Credits (Worker proxy + device bearer) or
  // BYOK (api.anthropic.com + x-api-key) registers; a bare env with nothing
  // staged attempts nothing; a PARTIAL pair attempts and hits the typed
  // partial-pair validation. Registration is unconditionally fail-closed —
  // a misconfigured transport throws the typed OrionAnthropicConfigurationError.
  // All env via injected objects — unit tests never mutate process.env for
  // the direct-call cases.
  // ===========================================================================

  describe('orion-anthropic registration', () => {
    const ORION_ENV = [
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_API_KEY',
      'ORION_PROXY_URL',
      'ORION_DEVICE_ID',
      'DEVICE_ID',
    ] as const;
    const savedOrionEnv: Record<string, string | undefined> = {};

    beforeEach(() => {
      for (const key of ORION_ENV) {
        savedOrionEnv[key] = process.env[key];
        delete process.env[key];
      }
    });

    afterEach(() => {
      for (const key of ORION_ENV) {
        if (savedOrionEnv[key] !== undefined) {
          process.env[key] = savedOrionEnv[key];
        } else {
          delete process.env[key];
        }
      }
    });

    const DEVICE = '550e8400-e29b-41d4-a716-446655440000';
    const PROXY = 'https://orion-api.example.com';

    function fakeRegistry() {
      return { registerProvider: vi.fn() };
    }

    // Spec 8 (M7 repair): the five utility callers (evaluators, title,
    // task-prompt, dream, distillation) resolve `orion-anthropic` routes
    // UNCONDITIONALLY (Spec 6 M19b). Leaving the provider unregistered let
    // pi-coding-agent's findInitialModel silently substitute the first authed
    // provider's default model (observed live on main: openai-codex/gpt-5.5
    // billed to subscription OAuth). Registration follows the STAGED TRANSPORT.
    // Any staged transport is validated with the same fail-closed strictness.
    it('staged Credits pair: registers orion-anthropic (M7 — utility routes must resolve)', () => {
      process.env.ANTHROPIC_BASE_URL = PROXY;
      process.env.ANTHROPIC_AUTH_TOKEN = DEVICE;

      getOrCreateModelRegistry();

      const config = mocks.registeredProviders.get('orion-anthropic');
      expect(config).toBeTruthy();
      expect(config.baseUrl).toBe(PROXY);
      expect(config.apiKey).toBe(DEVICE);
      expect(config.authHeader).toBe(true);
    });

    it('no transport env: skips orion-anthropic silently (registry untouched)', () => {
      getOrCreateModelRegistry();

      expect(mocks.registeredProviders.has('orion-anthropic')).toBe(false);
    });

    it('misconfigured staged transport (partial pair): fails closed with the typed configuration error', () => {
      process.env.ANTHROPIC_BASE_URL = PROXY; // no ANTHROPIC_AUTH_TOKEN

      expect(() => getOrCreateModelRegistry()).toThrow(OrionAnthropicConfigurationError);
      expect(mocks.registeredProviders.has('orion-anthropic')).toBe(false);
    });

    it('propagates a non-configuration registration fault', () => {
      process.env.ANTHROPIC_BASE_URL = PROXY;
      process.env.ANTHROPIC_AUTH_TOKEN = DEVICE;
      // A well-formed transport whose registry call blows up is a runtime bug,
      // not a configuration skip, so it must remain observable to the caller.
      mocks.mockModelRegistry.registerProvider.mockImplementationOnce(() => {
        throw new TypeError('registry exploded');
      });

      expect(() => getOrCreateModelRegistry()).toThrow('registry exploded');
      expect(mocks.registeredProviders.has('orion-anthropic')).toBe(false);
    });

    it('Credits: registers against the Worker proxy with device bearer (authHeader)', () => {
      process.env.ANTHROPIC_BASE_URL = PROXY;
      process.env.ANTHROPIC_AUTH_TOKEN = DEVICE;

      getOrCreateModelRegistry();

      const config = mocks.registeredProviders.get('orion-anthropic');
      expect(config).toBeTruthy();
      expect(config.baseUrl).toBe(PROXY);
      expect(config.apiKey).toBe(DEVICE);
      expect(config.authHeader).toBe(true);
      expect(Array.isArray(config.models)).toBe(true);
      expect(config.models.map((m: { id: string }) => m.id).sort()).toEqual(
        [...ORION_ANTHROPIC_MODEL_IDS].sort(),
      );
      for (const model of config.models) {
        expect(model.api, model.id).toBe('anthropic-messages');
        expect(model.contextWindow, model.id).toBe(ORION_ANTHROPIC_BASE_CONTEXT);
        expect(model.id.includes('[1m]'), model.id).toBe(false);
        // Per-model baseUrl must stay unset so the provider baseUrl (the
        // proxy) wins — cloning the bundled api.anthropic.com baseUrl here
        // would bypass the Worker.
        expect(model.baseUrl, model.id).toBeUndefined();
      }
    });

    it('BYOK: registers against api.anthropic.com with the user key (no authHeader)', () => {
      process.env.ANTHROPIC_API_KEY = 'sk-ant-api-user-key';

      getOrCreateModelRegistry();

      const config = mocks.registeredProviders.get('orion-anthropic');
      expect(config).toBeTruthy();
      expect(config.baseUrl).toBe('https://api.anthropic.com');
      expect(config.apiKey).toBe('sk-ant-api-user-key');
      expect(config.authHeader).toBeUndefined();
      expect(config.models.map((m: { id: string }) => m.id).sort()).toEqual(
        [...ORION_ANTHROPIC_MODEL_IDS].sort(),
      );
    });

    it('throws ORION_ANTHROPIC_NO_TRANSPORT when neither transport is configured', () => {
      const registry = fakeRegistry();
      let caught: unknown;
      try {
        registerOrionAnthropicProvider(registry as never, {});
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(OrionAnthropicConfigurationError);
      expect((caught as { code: string }).code).toBe('ORION_ANTHROPIC_NO_TRANSPORT');
      expect(registry.registerProvider).not.toHaveBeenCalled();
    });

    it.each([
      ['ANTHROPIC_BASE_URL only', { ANTHROPIC_BASE_URL: PROXY }],
      ['ANTHROPIC_AUTH_TOKEN only', { ANTHROPIC_AUTH_TOKEN: DEVICE }],
    ])(
      'throws ORION_ANTHROPIC_TRANSPORT_CONFLICT for a partial Credits pair (%s)',
      (_label, env) => {
        const registry = fakeRegistry();
        let caught: unknown;
        try {
          registerOrionAnthropicProvider(registry as never, env);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(OrionAnthropicConfigurationError);
        expect((caught as { code: string }).code).toBe('ORION_ANTHROPIC_TRANSPORT_CONFLICT');
        expect(registry.registerProvider).not.toHaveBeenCalled();
      },
    );

    it('throws ORION_ANTHROPIC_TRANSPORT_CONFLICT when BYOK key and Credits pair are both staged', () => {
      // Rust guarantees mutual exclusivity (H5/VAL-010 + DirectApi
      // env_remove); both present means a broken env — fail loud, never pick.
      const registry = fakeRegistry();
      let caught: unknown;
      try {
        registerOrionAnthropicProvider(registry as never, {
          ANTHROPIC_API_KEY: 'sk-ant-api-user-key',
          ANTHROPIC_BASE_URL: PROXY,
          ANTHROPIC_AUTH_TOKEN: DEVICE,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(OrionAnthropicConfigurationError);
      expect((caught as { code: string }).code).toBe('ORION_ANTHROPIC_TRANSPORT_CONFLICT');
    });

    it('throws ORION_ANTHROPIC_IDENTITY_MISMATCH when the device identity disagrees with ANTHROPIC_AUTH_TOKEN', () => {
      const registry = fakeRegistry();
      let caught: unknown;
      try {
        registerOrionAnthropicProvider(registry as never, {
          ANTHROPIC_BASE_URL: PROXY,
          ANTHROPIC_AUTH_TOKEN: 'device-A',
          ORION_PROXY_URL: PROXY,
          ORION_DEVICE_ID: 'device-B',
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(OrionAnthropicConfigurationError);
      expect((caught as { code: string }).code).toBe('ORION_ANTHROPIC_IDENTITY_MISMATCH');
      expect(registry.registerProvider).not.toHaveBeenCalled();
    });

    it('accepts an agreeing device identity (getPiProxyIdentity(env) == ANTHROPIC_AUTH_TOKEN)', () => {
      const registry = fakeRegistry();
      registerOrionAnthropicProvider(registry as never, {
        ANTHROPIC_BASE_URL: PROXY,
        ANTHROPIC_AUTH_TOKEN: DEVICE,
        ORION_PROXY_URL: PROXY,
        ORION_DEVICE_ID: DEVICE,
      });
      expect(registry.registerProvider).toHaveBeenCalledTimes(1);
    });

    it('survives resetModelRegistry(): the rebuilt registry re-registers orion-anthropic', () => {
      process.env.ANTHROPIC_BASE_URL = PROXY;
      process.env.ANTHROPIC_AUTH_TOKEN = DEVICE;

      getOrCreateModelRegistry();
      expect(mocks.registeredProviders.has('orion-anthropic')).toBe(true);

      resetModelRegistry();
      mocks.registeredProviders.clear();

      getOrCreateModelRegistry();
      expect(mocks.registeredProviders.has('orion-anthropic')).toBe(true);
    });

    it('the 1M allowlist is grounded in the pinned pi-ai catalog (capable ids only)', async () => {
      // Verify finding 2: every allowlisted id must be 1M-capable per the
      // INSTALLED pi-ai catalog (1M window + forceAdaptiveThinking, so the
      // model-owned anthropic-beta clone never clobbers a needed
      // interleaved-thinking beta); haiku is 200K without the compat flag
      // and must be excluded.
      const { getModel } = await import('@earendil-works/pi-ai/compat');
      const { ORION_ANTHROPIC_1M_CAPABLE_IDS } =
        await import('../../../../src-tauri/sidecar/config/constants.mjs');
      expect(ORION_ANTHROPIC_1M_CAPABLE_IDS.size).toBeGreaterThan(0);
      for (const id of ORION_ANTHROPIC_1M_CAPABLE_IDS) {
        const bundled = getModel('anthropic', id);
        expect(bundled, id).toBeTruthy();
        expect(bundled.contextWindow, id).toBeGreaterThanOrEqual(1_000_000);
        expect(bundled.compat?.forceAdaptiveThinking, id).toBe(true);
        // Every capable id is also a registered orion-anthropic id.
        expect(ORION_ANTHROPIC_MODEL_IDS, id).toContain(id);
      }
      expect(ORION_ANTHROPIC_1M_CAPABLE_IDS.has('claude-haiku-4-5-20251001')).toBe(false);
      expect(getModel('anthropic', 'claude-haiku-4-5-20251001')?.contextWindow).toBe(200_000);
    });

    it('applyOrionAnthropicContextVariant: wants1M clones with the 1M window + exact beta header', () => {
      const base = {
        id: 'claude-sonnet-4-6',
        provider: 'orion-anthropic',
        api: 'anthropic-messages',
        contextWindow: ORION_ANTHROPIC_BASE_CONTEXT,
        maxTokens: 128_000,
      };
      const route = {
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-sonnet-4-6',
        wants1M: true,
      };
      const clone = applyOrionAnthropicContextVariant(base as never, route as never);
      expect(clone).not.toBe(base);
      expect(clone.contextWindow).toBe(ORION_ANTHROPIC_1M_CONTEXT);
      expect(clone.headers).toEqual({ 'anthropic-beta': ORION_ANTHROPIC_1M_BETA });
      // Wire identity untouched — the [1m] suffix never reaches model.id.
      expect(clone.id).toBe('claude-sonnet-4-6');
      expect(clone.maxTokens).toBe(128_000);
      // The shared registry descriptor is never mutated.
      expect(base.contextWindow).toBe(ORION_ANTHROPIC_BASE_CONTEXT);
      expect('headers' in base).toBe(false);
    });

    it('applyOrionAnthropicContextVariant: bare routes and foreign providers return the model unchanged', () => {
      const base = {
        id: 'claude-sonnet-4-6',
        provider: 'orion-anthropic',
        contextWindow: ORION_ANTHROPIC_BASE_CONTEXT,
      };
      expect(
        applyOrionAnthropicContextVariant(
          base as never,
          {
            engine: 'pi',
            provider: 'orion-anthropic',
            modelId: 'claude-sonnet-4-6',
            wants1M: false,
          } as never,
        ),
      ).toBe(base);
      expect(
        applyOrionAnthropicContextVariant(
          base as never,
          {
            engine: 'pi',
            provider: 'google',
            modelId: 'gemini-3-pro-preview',
            wants1M: true,
          } as never,
        ),
      ).toBe(base);
      expect(applyOrionAnthropicContextVariant(base as never, undefined as never)).toBe(base);
    });

    it('survives applyCredentialHotswap(): the E4 rebuild re-registers orion-anthropic', () => {
      process.env.ANTHROPIC_BASE_URL = PROXY;
      process.env.ANTHROPIC_AUTH_TOKEN = DEVICE;

      getOrCreateModelRegistry();
      expect(mocks.registeredProviders.has('orion-anthropic')).toBe(true);

      mocks.registeredProviders.clear();
      applyCredentialHotswap({ envVar: 'GROQ_API_KEY', value: 'new-groq-key' });

      getOrCreateModelRegistry();
      expect(mocks.registeredProviders.has('orion-anthropic')).toBe(true);
    });
  });
});
