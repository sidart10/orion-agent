/**
 * BYOK (Bring Your Own Key) tests for src-tauri/sidecar/usage-reporter.mjs
 *
 * VAL-014 (H2/H4): when a Pi provider is in BYOK mode (signalled by the
 * `ORION_PI_BYOK` env var), `reportPiUsage()` skips the Worker usage report —
 * the request bills the user's own provider account directly, so Orion never
 * sees that spend and must not report it.
 *
 * Also covers the `ORION_PI_BYOK` parser + the `isGeminiByok()` shared helper.
 *
 * NOTE: vi.mock() does NOT reliably intercept ESM .mjs imports.
 * We mock globalThis.fetch and use vi.resetModules() + dynamic import to pick
 * up fresh process.env per test.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('usage-reporter — BYOK (VAL-014)', () => {
  const originalEnv = { ...process.env };
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve(''),
    });
    globalThis.fetch = mockFetch as unknown as typeof fetch;
    // Silence the [usage-reporter] stderr logs during tests.
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  async function importFresh() {
    const mod = await import('../../../src-tauri/sidecar/usage-reporter.mjs');
    return mod as unknown as {
      initUsageReporter: () => void;
      reportPiUsage: (data: Record<string, unknown>) => Promise<void>;
      parsePiByokProviders: (raw?: string) => Set<string>;
      isPiProviderByok: (provider?: string) => boolean;
      isGeminiByok: () => boolean;
    };
  }

  // ─── parsePiByokProviders ───

  describe('parsePiByokProviders', () => {
    it('returns an empty set when ORION_PI_BYOK is unset', async () => {
      delete process.env.ORION_PI_BYOK;
      const { parsePiByokProviders } = await importFresh();
      expect(parsePiByokProviders()).toEqual(new Set());
    });

    it('returns an empty set when ORION_PI_BYOK is an empty string', async () => {
      process.env.ORION_PI_BYOK = '';
      const { parsePiByokProviders } = await importFresh();
      expect(parsePiByokProviders()).toEqual(new Set());
    });

    it('returns an empty set when ORION_PI_BYOK is whitespace only', async () => {
      process.env.ORION_PI_BYOK = '   ';
      const { parsePiByokProviders } = await importFresh();
      expect(parsePiByokProviders()).toEqual(new Set());
    });

    it('parses "a,b" into a set of both slugs', async () => {
      process.env.ORION_PI_BYOK = 'openrouter,google';
      const { parsePiByokProviders } = await importFresh();
      expect(parsePiByokProviders()).toEqual(new Set(['openrouter', 'google']));
    });

    it('tolerates surrounding whitespace and empty entries', async () => {
      process.env.ORION_PI_BYOK = ' openrouter , , google ,';
      const { parsePiByokProviders } = await importFresh();
      expect(parsePiByokProviders()).toEqual(new Set(['openrouter', 'google']));
    });

    it('lowercases provider slugs', async () => {
      process.env.ORION_PI_BYOK = 'Google,OpenRouter';
      const { parsePiByokProviders } = await importFresh();
      expect(parsePiByokProviders()).toEqual(new Set(['google', 'openrouter']));
    });

    it('accepts an explicit raw argument', async () => {
      delete process.env.ORION_PI_BYOK;
      const { parsePiByokProviders } = await importFresh();
      expect(parsePiByokProviders('openai')).toEqual(new Set(['openai']));
    });
  });

  // ─── isPiProviderByok ───

  describe('isPiProviderByok', () => {
    it('returns true when the provider is in the list', async () => {
      process.env.ORION_PI_BYOK = 'openrouter,google';
      const { isPiProviderByok } = await importFresh();
      expect(isPiProviderByok('google')).toBe(true);
    });

    it('returns false when the provider is not in the list', async () => {
      process.env.ORION_PI_BYOK = 'openrouter';
      const { isPiProviderByok } = await importFresh();
      expect(isPiProviderByok('google')).toBe(false);
    });

    it('returns false when the list is empty', async () => {
      delete process.env.ORION_PI_BYOK;
      const { isPiProviderByok } = await importFresh();
      expect(isPiProviderByok('google')).toBe(false);
    });

    it('returns false for undefined/empty provider', async () => {
      process.env.ORION_PI_BYOK = 'google';
      const { isPiProviderByok } = await importFresh();
      expect(isPiProviderByok(undefined)).toBe(false);
      expect(isPiProviderByok('')).toBe(false);
    });

    it('matches case-insensitively', async () => {
      process.env.ORION_PI_BYOK = 'google';
      const { isPiProviderByok } = await importFresh();
      expect(isPiProviderByok('Google')).toBe(true);
    });
  });

  // ─── isGeminiByok ───

  describe('isGeminiByok', () => {
    it('returns true when google is in ORION_PI_BYOK AND GEMINI_API_KEY is set', async () => {
      process.env.ORION_PI_BYOK = 'openrouter,google';
      process.env.GEMINI_API_KEY = 'user-byok-gemini-key';
      const { isGeminiByok } = await importFresh();
      expect(isGeminiByok()).toBe(true);
    });

    it('returns false when google is not in the BYOK list', async () => {
      process.env.ORION_PI_BYOK = 'openrouter';
      process.env.GEMINI_API_KEY = 'user-byok-gemini-key';
      const { isGeminiByok } = await importFresh();
      expect(isGeminiByok()).toBe(false);
    });

    it('returns false (defensive) when google is BYOK but GEMINI_API_KEY is missing', async () => {
      process.env.ORION_PI_BYOK = 'google';
      delete process.env.GEMINI_API_KEY;
      const { isGeminiByok } = await importFresh();
      expect(isGeminiByok()).toBe(false);
    });

    it('returns false (defensive) when GEMINI_API_KEY is an empty string', async () => {
      process.env.ORION_PI_BYOK = 'google';
      process.env.GEMINI_API_KEY = '';
      const { isGeminiByok } = await importFresh();
      expect(isGeminiByok()).toBe(false);
    });

    it('returns false when neither signal is present', async () => {
      delete process.env.ORION_PI_BYOK;
      delete process.env.GEMINI_API_KEY;
      const { isGeminiByok } = await importFresh();
      expect(isGeminiByok()).toBe(false);
    });
  });

  // ─── reportPiUsage BYOK skip ───

  describe('reportPiUsage — BYOK skip', () => {
    beforeEach(() => {
      process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com';
      process.env.ANTHROPIC_AUTH_TOKEN = 'test-device-id';
    });

    it('SKIPS the report (no fetch) when the provider is in ORION_PI_BYOK', async () => {
      process.env.ORION_PI_BYOK = 'google';
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({
        model: 'gemini-2.5-flash',
        provider: 'google',
        inputTokens: 100,
        outputTokens: 50,
        costUsd: 0.001,
      });

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('still REPORTS when the provider is NOT in ORION_PI_BYOK', async () => {
      process.env.ORION_PI_BYOK = 'openrouter';
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({
        model: 'gemini-2.5-flash',
        provider: 'google',
        inputTokens: 100,
        outputTokens: 50,
        costUsd: 0.001,
      });

      expect(mockFetch).toHaveBeenCalledOnce();
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.provider).toBe('google');
    });

    it('still REPORTS when ORION_PI_BYOK is unset', async () => {
      delete process.env.ORION_PI_BYOK;
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({
        model: 'gemini-2.5-flash',
        provider: 'google',
        inputTokens: 100,
        costUsd: 0.001,
      });

      expect(mockFetch).toHaveBeenCalledOnce();
    });

    it('skips only the BYOK provider — a non-BYOK provider on the same machine still reports', async () => {
      process.env.ORION_PI_BYOK = 'google';
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      // BYOK provider — skipped
      await reportPiUsage({ model: 'gemini-2.5-flash', provider: 'google', costUsd: 0.001 });
      expect(mockFetch).not.toHaveBeenCalled();

      // Non-BYOK provider — reported
      await reportPiUsage({ model: 'gpt-5-mini', provider: 'openai', costUsd: 0.002 });
      expect(mockFetch).toHaveBeenCalledOnce();
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.provider).toBe('openai');
    });

    it('logs a one-line skip notice when skipping (no key material)', async () => {
      process.env.ORION_PI_BYOK = 'google';
      const errSpy = console.error as ReturnType<typeof vi.fn>;
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({ model: 'gemini-2.5-flash', provider: 'google', costUsd: 0.001 });

      const skipLog = errSpy.mock.calls.find((c) =>
        String(c[1] ?? '').includes('Skipped usage report'),
      );
      expect(skipLog).toBeDefined();
      expect(String(skipLog?.[1])).toContain('google is BYOK');
    });
  });

  // ─── reportPiUsage subscription-auth skip (VAL-004 + Anthropic OAuth) ───
  //
  // `openai-codex` and Pi-routed `anthropic` are OAuth subscription auth. They
  // bill the user's ChatGPT / Claude account directly, so Orion must NEVER
  // write a Worker billing row for them. This skip is UNCONDITIONAL
  // (independent of ORION_PI_BYOK).

  describe('reportPiUsage — subscription-auth skip (VAL-004 + Anthropic OAuth)', () => {
    beforeEach(() => {
      process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com';
      process.env.ANTHROPIC_AUTH_TOKEN = 'test-device-id';
    });

    it('SKIPS the report (no fetch) for provider "openai-codex" even when ORION_PI_BYOK is unset', async () => {
      delete process.env.ORION_PI_BYOK;
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({
        provider: 'openai-codex',
        model: 'gpt-5.4',
        inputTokens: 1,
        outputTokens: 1,
        costUsd: 0.01,
      });

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('SKIPS the report for "openai-codex" regardless of the ORION_PI_BYOK list', async () => {
      // openai-codex is NOT in the BYOK list, yet must still be skipped.
      process.env.ORION_PI_BYOK = 'openrouter,google';
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({
        provider: 'openai-codex',
        model: 'gpt-5.4',
        costUsd: 0.01,
      });

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('SKIPS the report for Pi-routed provider "anthropic" regardless of the ORION_PI_BYOK list', async () => {
      process.env.ORION_PI_BYOK = 'openrouter,google';
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        costUsd: 0.03,
      });

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('still REPORTS for the regular "openai" provider (not openai-codex)', async () => {
      delete process.env.ORION_PI_BYOK;
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({
        provider: 'openai',
        model: 'gpt-5-mini',
        costUsd: 0.002,
      });

      expect(mockFetch).toHaveBeenCalledOnce();
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.provider).toBe('openai');
    });
  });
});
