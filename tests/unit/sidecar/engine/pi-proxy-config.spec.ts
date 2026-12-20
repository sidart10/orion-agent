/**
 * Phase 2 Worker Pi proxy — client-side wiring tests
 * (PLAN-billing-enforcement-hardening-2026-07-01 §7 2.2/2.3, E3/E4/E13)
 *
 * Covers `engine/pi-proxy-config.mjs` (proxied-provider signal + baseUrl
 * derivation), the Inv-1 client-report kill in `usage-reporter.mjs`, and the
 * per-provider Phase-1 gate deletion in `query/pi-billing-gate.mjs`.
 *
 * NOTE: vi.mock() does NOT reliably intercept ESM .mjs imports.
 * We mutate process.env and use vi.resetModules() + dynamic import.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';

const originalEnv = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  delete process.env.ORION_PI_BYOK;
  delete process.env.ORION_PI_PROXY_PROVIDERS;
  process.env.ORION_PROXY_URL = 'https://worker.test';
  process.env.ORION_DEVICE_ID = '550e8400-e29b-41d4-a716-446655440000';
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  process.env = { ...originalEnv };
  vi.restoreAllMocks();
});

async function importConfig() {
  return await import('../../../../src-tauri/sidecar/engine/pi-proxy-config.mjs') as unknown as {
    PROVIDER_PROXY_BASE_PATHS: Record<string, string>;
    parseProxiedPiProviders: (raw?: string) => Set<string>;
    getPiProxyIdentity: () => { proxyUrl: string; deviceId: string } | null;
    isPiProviderProxied: (provider?: string) => boolean;
    buildProxiedPiBaseUrl: (provider: string) => string | null;
  };
}

describe('pi-proxy-config — parseProxiedPiProviders', () => {
  it('returns an empty set when unset/empty', async () => {
    const { parseProxiedPiProviders } = await importConfig();
    expect(parseProxiedPiProviders(undefined).size).toBe(0);
    expect(parseProxiedPiProviders('').size).toBe(0);
    expect(parseProxiedPiProviders('   ').size).toBe(0);
  });

  it('parses a comma list with whitespace + case noise', async () => {
    const { parseProxiedPiProviders } = await importConfig();
    const set = parseProxiedPiProviders(' Google , OPENAI ,, groq ');
    expect([...set].sort()).toEqual(['google', 'groq', 'openai']);
  });
});

describe('pi-proxy-config — isPiProviderProxied', () => {
  it('is false when the provider is not in the rollout list', async () => {
    process.env.ORION_PI_PROXY_PROVIDERS = 'google';
    const { isPiProviderProxied } = await importConfig();
    expect(isPiProviderProxied('openai')).toBe(false);
    expect(isPiProviderProxied('google')).toBe(true);
  });

  it('is false for unknown / non-poolable providers even if listed', async () => {
    process.env.ORION_PI_PROXY_PROVIDERS = 'ollama,openai-codex,anthropic,vercel-ai-gateway';
    const { isPiProviderProxied } = await importConfig();
    for (const p of ['ollama', 'openai-codex', 'anthropic', 'vercel-ai-gateway']) {
      expect(isPiProviderProxied(p), p).toBe(false);
    }
  });

  it('E3: BYOK always wins — a BYOK provider is never proxied', async () => {
    process.env.ORION_PI_PROXY_PROVIDERS = 'google,openrouter';
    process.env.ORION_PI_BYOK = 'openrouter';
    const { isPiProviderProxied } = await importConfig();
    expect(isPiProviderProxied('openrouter')).toBe(false);
    expect(isPiProviderProxied('google')).toBe(true);
  });

  it('is false without a proxy URL or device identity (dev fallback)', async () => {
    process.env.ORION_PI_PROXY_PROVIDERS = 'google';
    delete process.env.ORION_DEVICE_ID;
    delete process.env.DEVICE_ID;
    const { isPiProviderProxied } = await importConfig();
    expect(isPiProviderProxied('google')).toBe(false);
  });

  it('E4: re-reads env per call (hot-swap safe)', async () => {
    const { isPiProviderProxied } = await importConfig();
    expect(isPiProviderProxied('google')).toBe(false);
    process.env.ORION_PI_PROXY_PROVIDERS = 'google';
    expect(isPiProviderProxied('google')).toBe(true);
    process.env.ORION_PI_BYOK = 'google';
    expect(isPiProviderProxied('google')).toBe(false);
  });
});

describe('pi-proxy-config — buildProxiedPiBaseUrl', () => {
  it('builds provider-shaped proxied baseUrls (E13: google embeds /v1beta)', async () => {
    const { buildProxiedPiBaseUrl } = await importConfig();
    expect(buildProxiedPiBaseUrl('google')).toBe('https://worker.test/pi/google/v1beta');
    expect(buildProxiedPiBaseUrl('groq')).toBe('https://worker.test/pi/groq/openai/v1');
    expect(buildProxiedPiBaseUrl('mistral')).toBe('https://worker.test/pi/mistral');
    expect(buildProxiedPiBaseUrl('openai')).toBe('https://worker.test/pi/openai/v1');
    expect(buildProxiedPiBaseUrl('minimax')).toBe('https://worker.test/pi/minimax/anthropic');
    expect(buildProxiedPiBaseUrl('zai')).toBe('https://worker.test/pi/zai/api/coding/paas/v4');
  });

  it('strips trailing slashes from the proxy URL', async () => {
    process.env.ORION_PROXY_URL = 'https://worker.test///';
    const { buildProxiedPiBaseUrl } = await importConfig();
    expect(buildProxiedPiBaseUrl('xai')).toBe('https://worker.test/pi/xai/v1');
  });

  it('matches the pi-ai catalog default baseUrl PATH per provider (drift guard)', async () => {
    const { PROVIDER_PROXY_BASE_PATHS } = await importConfig();
    // pi-ai is ESM-only (exports map has no require entry) — load its dist
    // entry from the sidecar's own node_modules directly.
    const piAiEntry = join(
      process.cwd(),
      'src-tauri/sidecar/node_modules/@earendil-works/pi-ai/dist/compat.js',
    );
    const piAi = await import(piAiEntry) as {
      getModels: (p: string) => Array<{ baseUrl: string }> | undefined;
    };
    for (const [provider, basePath] of Object.entries(PROVIDER_PROXY_BASE_PATHS)) {
      let models: Array<{ baseUrl: string }> | undefined;
      try { models = piAi.getModels(provider); } catch { models = undefined; }
      if (!models || models.length === 0) continue; // e.g. deepseek — no catalog models
      const catalogPath = new URL(models[0].baseUrl).pathname.replace(/\/$/, '');
      expect(catalogPath, `${provider} basePath drifted from pi-ai catalog`).toBe(basePath);
    }
  }, 15_000);
});

describe('usage-reporter — Inv 1: client report disabled for proxied providers', () => {
  it('skips reportPiUsage for a proxied provider and still reports a direct one', async () => {
    process.env.ORION_PI_PROXY_PROVIDERS = 'google';
    process.env.ANTHROPIC_BASE_URL = 'https://worker.test';
    process.env.DEVICE_ID = '550e8400-e29b-41d4-a716-446655440000';
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => '' });
    globalThis.fetch = mockFetch as unknown as typeof fetch;

    const { initUsageReporter, reportPiUsage } =
      await import('../../../../src-tauri/sidecar/usage-reporter.mjs') as any;
    initUsageReporter();

    await reportPiUsage({ model: 'gemini-3-pro-preview', provider: 'google', inputTokens: 10, outputTokens: 5 });
    expect(mockFetch).not.toHaveBeenCalled(); // proxied → Worker meters server-side

    await reportPiUsage({ model: 'gpt-5.4', provider: 'openai', inputTokens: 10, outputTokens: 5 });
    expect(mockFetch).toHaveBeenCalledTimes(1); // direct pooled → client report stays
  });
});

describe('pi-billing-gate — Phase-1 gate deleted per proxied provider', () => {
  it("classifies a proxied provider as 'proxied' and skips the pre-flight fetch", async () => {
    process.env.ORION_PI_PROXY_PROVIDERS = 'google';
    const { classifyPiProviderForGate, assertPiBillingGate } =
      await import('../../../../src-tauri/sidecar/query/pi-billing-gate.mjs') as any;

    expect(classifyPiProviderForGate('google')).toBe('proxied');
    expect(classifyPiProviderForGate('openai')).toBe('pooled'); // not yet rolled out

    const fetchImpl = vi.fn();
    const result = await assertPiBillingGate({ provider: 'google' }, { fetchImpl });
    expect(result).toEqual({ gated: false, reason: 'proxied' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
