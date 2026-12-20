/**
 * Tests for src-tauri/sidecar/usage-reporter.mjs
 *
 * Usage Reporter POSTs token/media usage data to the Worker.
 * Fire-and-forget: never blocks query responses.
 * Retry once on 5xx/network error, then drop.
 *
 * NOTE: vi.mock() does NOT reliably intercept ESM .mjs imports.
 * We mock globalThis.fetch and use dynamic import with fresh process.env instead.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// We need to re-import the module fresh for each test group to pick up env changes.
// Use vi.resetModules() + dynamic import pattern.

describe('usage-reporter', () => {
  const originalEnv = { ...process.env };
  let mockFetch: any;

  beforeEach(() => {
    vi.resetModules();
    mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve(''),
    });
    globalThis.fetch = mockFetch;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  async function importFresh() {
    const mod = await import('../../../src-tauri/sidecar/usage-reporter.mjs');
    return mod as unknown as {
      initUsageReporter: () => void;
      reportAnthropicUsage: (data: Record<string, unknown>) => Promise<void>;
      reportMediaUsage: (data: Record<string, unknown>) => Promise<void>;
      reportPiUsage: (data: Record<string, unknown>) => Promise<void>;
    };
  }

  // ─── Initialization ───

  describe('initUsageReporter', () => {
    it('extracts workerBaseUrl and deviceId from env', async () => {
      process.env.ANTHROPIC_BASE_URL = 'https://test-worker.example.com/v1/messages';
      process.env.ANTHROPIC_AUTH_TOKEN = '550e8400-e29b-41d4-a716-446655440000';
      const { initUsageReporter, reportAnthropicUsage } = await importFresh();

      initUsageReporter();

      // Verify it works by making a report call
      await reportAnthropicUsage({ model: 'claude-sonnet-4-20250514', inputTokens: 100 });

      expect(mockFetch).toHaveBeenCalledOnce();
      const [url] = mockFetch.mock.calls[0];
      // Should strip /v1/messages from the URL
      expect(url).toBe('https://test-worker.example.com/usage/report');
    });

    it('is disabled when ANTHROPIC_BASE_URL is not set', async () => {
      delete process.env.ANTHROPIC_BASE_URL;
      process.env.ANTHROPIC_AUTH_TOKEN = '550e8400-e29b-41d4-a716-446655440000';
      const { initUsageReporter, reportAnthropicUsage } = await importFresh();

      initUsageReporter();
      await reportAnthropicUsage({ model: 'claude-sonnet-4-20250514', inputTokens: 100 });

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('is disabled when device ID is not set', async () => {
      process.env.ANTHROPIC_BASE_URL = 'https://test-worker.example.com/v1/messages';
      delete process.env.ANTHROPIC_AUTH_TOKEN;
      delete process.env.DEVICE_ID;
      const { initUsageReporter, reportAnthropicUsage } = await importFresh();

      initUsageReporter();
      await reportAnthropicUsage({ model: 'claude-sonnet-4-20250514', inputTokens: 100 });

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('is disabled when URL is api.anthropic.com (direct API mode)', async () => {
      process.env.ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
      process.env.ANTHROPIC_AUTH_TOKEN = '550e8400-e29b-41d4-a716-446655440000';
      const { initUsageReporter, reportAnthropicUsage } = await importFresh();

      initUsageReporter();
      await reportAnthropicUsage({ model: 'claude-sonnet-4-20250514', inputTokens: 100 });

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('strips /v1/messages from URL', async () => {
      process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com/v1/messages';
      process.env.ANTHROPIC_AUTH_TOKEN = 'device-123';
      const { initUsageReporter, reportAnthropicUsage } = await importFresh();

      initUsageReporter();
      await reportAnthropicUsage({ model: 'test' });

      expect(mockFetch).toHaveBeenCalledOnce();
      const [url] = mockFetch.mock.calls[0];
      expect(url).toBe('https://worker.example.com/usage/report');
    });

    it('strips trailing slash from URL', async () => {
      process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com/';
      process.env.ANTHROPIC_AUTH_TOKEN = 'device-123';
      const { initUsageReporter, reportAnthropicUsage } = await importFresh();

      initUsageReporter();
      await reportAnthropicUsage({ model: 'test' });

      expect(mockFetch).toHaveBeenCalledOnce();
      const [url] = mockFetch.mock.calls[0];
      expect(url).toBe('https://worker.example.com/usage/report');
    });

    it('falls back to DEVICE_ID when ANTHROPIC_AUTH_TOKEN not set', async () => {
      process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com';
      delete process.env.ANTHROPIC_AUTH_TOKEN;
      process.env.DEVICE_ID = 'fallback-device-id';
      const { initUsageReporter, reportAnthropicUsage } = await importFresh();

      initUsageReporter();
      await reportAnthropicUsage({ model: 'test' });

      expect(mockFetch).toHaveBeenCalledOnce();
      const [, options] = mockFetch.mock.calls[0];
      expect(options.headers.Authorization).toBe('Bearer fallback-device-id');
    });
  });

  // ─── Anthropic Usage Reporting ───

  describe('reportAnthropicUsage', () => {
    beforeEach(() => {
      process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com';
      process.env.ANTHROPIC_AUTH_TOKEN = 'test-device-id';
    });

    it('POSTs correct payload to /usage/report', async () => {
      const { initUsageReporter, reportAnthropicUsage } = await importFresh();
      initUsageReporter();

      await reportAnthropicUsage({
        model: 'claude-sonnet-4-20250514',
        inputTokens: 1500,
        outputTokens: 500,
        cacheCreationTokens: 200,
        cacheReadTokens: 300,
        costUsd: 0.0125,
        requestId: 'req-123',
      });

      expect(mockFetch).toHaveBeenCalledOnce();
      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe('https://worker.example.com/usage/report');
      expect(options.method).toBe('POST');
      expect(options.headers['Content-Type']).toBe('application/json');
      expect(options.headers.Authorization).toBe('Bearer test-device-id');

      const body = JSON.parse(options.body);
      expect(body).toEqual({
        deviceId: 'test-device-id',
        firebaseUid: null,
        model: 'claude-sonnet-4-20250514',
        provider: 'anthropic',
        inputTokens: 1500,
        outputTokens: 500,
        cacheCreationTokens: 200,
        cacheReadTokens: 300,
        costUsd: 0.0125,
        requestId: 'req-123',
      });
    });

    it('defaults missing fields to 0/null', async () => {
      const { initUsageReporter, reportAnthropicUsage } = await importFresh();
      initUsageReporter();

      await reportAnthropicUsage({ model: 'claude-opus-4-20250514' });

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.inputTokens).toBe(0);
      expect(body.outputTokens).toBe(0);
      expect(body.cacheCreationTokens).toBe(0);
      expect(body.cacheReadTokens).toBe(0);
      expect(body.costUsd).toBe(0);
      expect(body.requestId).toBeNull();
    });

    it('does nothing when not initialized', async () => {
      const { reportAnthropicUsage } = await importFresh();
      // Don't call initUsageReporter

      await reportAnthropicUsage({ model: 'test', inputTokens: 100 });

      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  // ─── Media Usage Reporting ───

  describe('reportMediaUsage', () => {
    beforeEach(() => {
      process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com';
      process.env.ANTHROPIC_AUTH_TOKEN = 'test-device-id';
    });

    it('POSTs correct media payload', async () => {
      const { initUsageReporter, reportMediaUsage } = await importFresh();
      initUsageReporter();

      await reportMediaUsage({ mediaType: 'image', model: 'imagen-3', count: 2 });

      expect(mockFetch).toHaveBeenCalledOnce();
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body).toEqual({
        deviceId: 'test-device-id',
        firebaseUid: null,
        model: 'imagen-3',
        // 'google' is the canonical provider slug — reportMediaUsage defaults
        // to it and the Worker MODEL_REGISTRY tags every Gemini model
        // provider: 'google' (orion-worker/src/credits.ts).
        provider: 'google',
        inputTokens: 0,
        outputTokens: 0,
        mediaType: 'image',
        mediaCount: 2,
        durationSeconds: null,
      });
    });

    it('includes durationSeconds for video reports', async () => {
      const { initUsageReporter, reportMediaUsage } = await importFresh();
      initUsageReporter();

      await reportMediaUsage({
        mediaType: 'video',
        model: 'veo-3.1-generate-preview',
        count: 1,
        durationSeconds: 8,
      });

      expect(mockFetch).toHaveBeenCalledOnce();
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.durationSeconds).toBe(8);
      expect(body.model).toBe('veo-3.1-generate-preview');
      expect(body.mediaType).toBe('video');
      expect(body.mediaCount).toBe(1);
    });

    it('defaults durationSeconds to null when not provided', async () => {
      const { initUsageReporter, reportMediaUsage } = await importFresh();
      initUsageReporter();

      await reportMediaUsage({ mediaType: 'image', model: 'gemini-3-pro-image-preview' });

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.durationSeconds).toBeNull();
    });

    it('defaults count to 1', async () => {
      const { initUsageReporter, reportMediaUsage } = await importFresh();
      initUsageReporter();

      await reportMediaUsage({ mediaType: 'video', model: 'veo-2' });

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.mediaCount).toBe(1);
    });

    it('does nothing when not initialized', async () => {
      const { reportMediaUsage } = await importFresh();

      await reportMediaUsage({ mediaType: 'image', model: 'imagen-3' });

      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  // ─── Pi Usage Reporting (IMPL-002) ───

  describe('reportPiUsage', () => {
    beforeEach(() => {
      process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com';
      process.env.ANTHROPIC_AUTH_TOKEN = 'test-device-id';
    });

    it('uses default "pi-" requestId prefix when requestIdPrefix is omitted', async () => {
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
      expect(body.model).toBe('gemini-2.5-flash');
      expect(body.provider).toBe('google');
      expect(body.inputTokens).toBe(100);
      expect(body.outputTokens).toBe(50);
      expect(body.costUsd).toBe(0.001);
      expect(typeof body.requestId).toBe('string');
      // Default prefix should be 'pi-' (NOT 'cron-pi-')
      expect(body.requestId).toMatch(/^pi-[0-9a-f-]{36}$/);
      expect(body.requestId.startsWith('cron-pi-')).toBe(false);
    });

    it('uses "cron-pi-" requestId prefix when requestIdPrefix="cron-pi"', async () => {
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({
        model: 'gemini-2.5-flash',
        provider: 'google',
        inputTokens: 200,
        outputTokens: 75,
        costUsd: 0.002,
        requestIdPrefix: 'cron-pi',
      });

      expect(mockFetch).toHaveBeenCalledOnce();
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.requestId).toMatch(/^cron-pi-[0-9a-f-]{36}$/);
    });

    it('defaults missing fields to 0/unknown', async () => {
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({});

      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.model).toBe('unknown');
      expect(body.provider).toBe('unknown');
      expect(body.inputTokens).toBe(0);
      expect(body.outputTokens).toBe(0);
      expect(body.costUsd).toBe(0);
      // Even with no input, default prefix still applies
      expect(body.requestId).toMatch(/^pi-/);
    });

    it('does nothing when not initialized', async () => {
      const { reportPiUsage } = await importFresh();

      await reportPiUsage({
        model: 'gemini-2.5-flash',
        provider: 'google',
        requestIdPrefix: 'cron-pi',
      });

      expect(mockFetch).not.toHaveBeenCalled();
    });

    // ── orion-anthropic client-billing skip ──
    // The internal bare-claude transport must NEVER client-report: Credits
    // traffic rides the Worker Anthropic text proxy whose server-side SSE
    // metering (proxy- prefix) is the SOLE text write path (Invariant 1) — a
    // client report would double-bill; BYOK is the user's own key, never
    // Orion-billed (Invariant 5). The skip is a property of the PROVIDER,
    // unconditional — never keyed off ORION_PI_BYOK / ORION_PI_PROXY_PROVIDERS.

    it('skips orion-anthropic unconditionally with an ENABLED reporter and no skip-list env', async () => {
      delete process.env.ORION_PI_BYOK;
      delete process.env.ORION_PI_PROXY_PROVIDERS;
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({
        model: 'claude-sonnet-4-6',
        provider: 'orion-anthropic',
        inputTokens: 100,
        outputTokens: 50,
        costUsd: 0.001,
      });

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('skips orion-anthropic regardless of proxy/BYOK list contents (not list-keyed)', async () => {
      // Lists deliberately name OTHER providers — proving the skip is not an
      // accidental hit in either list.
      process.env.ORION_PI_BYOK = 'openai,groq';
      process.env.ORION_PI_PROXY_PROVIDERS = 'google';
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({
        model: 'claude-opus-4-8',
        provider: 'orion-anthropic',
        inputTokens: 10,
        outputTokens: 5,
        costUsd: 0.0005,
      });

      expect(mockFetch).not.toHaveBeenCalled();
      delete process.env.ORION_PI_BYOK;
      delete process.env.ORION_PI_PROXY_PROVIDERS;
    });

    it('guard order preserved: VAL-004 subscription providers still skip, google still reports', async () => {
      const { initUsageReporter, reportPiUsage } = await importFresh();
      initUsageReporter();

      await reportPiUsage({ model: 'claude-sonnet-4-6', provider: 'anthropic' });
      await reportPiUsage({ model: 'gpt-5.4', provider: 'openai-codex' });
      expect(mockFetch).not.toHaveBeenCalled();

      await reportPiUsage({ model: 'gemini-2.5-flash', provider: 'google', inputTokens: 1 });
      expect(mockFetch).toHaveBeenCalledOnce();
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.provider).toBe('google');
      expect(body.requestId).toMatch(/^pi-/);
    });
  });

  // ─── Retry Behavior ───

  describe('retry behavior', () => {
    beforeEach(() => {
      process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com';
      process.env.ANTHROPIC_AUTH_TOKEN = 'test-device-id';
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('retries once on 500 error', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          text: () => Promise.resolve('Internal Server Error'),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: () => Promise.resolve(''),
        });

      const { initUsageReporter, reportAnthropicUsage } = await importFresh();
      initUsageReporter();

      const promise = reportAnthropicUsage({ model: 'test', inputTokens: 100 });

      // Advance timer to trigger retry delay
      await vi.advanceTimersByTimeAsync(1500);
      await promise;

      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('does not retry on 400 error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: () => Promise.resolve('Bad Request'),
      });

      const { initUsageReporter, reportAnthropicUsage } = await importFresh();
      initUsageReporter();

      await reportAnthropicUsage({ model: 'test' });

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('retries once on network error then gives up', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network error')).mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(''),
      });

      const { initUsageReporter, reportAnthropicUsage } = await importFresh();
      initUsageReporter();

      const promise = reportAnthropicUsage({ model: 'test' });

      await vi.advanceTimersByTimeAsync(1500);
      await promise;

      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('handles network error gracefully (no throw)', async () => {
      mockFetch
        .mockRejectedValueOnce(new Error('Network error'))
        .mockRejectedValueOnce(new Error('Still failing'));

      const { initUsageReporter, reportAnthropicUsage } = await importFresh();
      initUsageReporter();

      // Should not throw
      const promise = reportAnthropicUsage({ model: 'test' });

      await vi.advanceTimersByTimeAsync(1500);
      await expect(promise).resolves.toBeUndefined();
    });
  });

  // ─── Timeout ───

  describe('request timeout', () => {
    it('uses AbortSignal.timeout for 5 second timeout', async () => {
      process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com';
      process.env.ANTHROPIC_AUTH_TOKEN = 'test-device-id';

      const { initUsageReporter, reportAnthropicUsage } = await importFresh();
      initUsageReporter();

      await reportAnthropicUsage({ model: 'test' });

      expect(mockFetch).toHaveBeenCalledOnce();
      const [, options] = mockFetch.mock.calls[0];
      // Verify the signal is an AbortSignal
      expect(options.signal).toBeDefined();
      expect(options.signal).toBeInstanceOf(AbortSignal);
    });
  });
});
