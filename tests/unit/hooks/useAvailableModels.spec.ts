/**
 * Tests for useAvailableModels (IMPL-007)
 *
 * Verifies credential gating, OpenRouter-backed providers, tier classification,
 * and that background-task default models surface even though they're not in
 * the chat MODEL_REGISTRY.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

// =============================================================================
// Mocks (must declare before importing the hook)
// =============================================================================

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('@/lib/ipc/anthropic-oauth', () => ({
  anthropicOAuthStatus: vi.fn(async () => ({ connected: false })),
}));

vi.mock('@/lib/ipc/codex-oauth', () => ({
  codexOAuthStatus: vi.fn(async () => ({ connected: false })),
}));

import { invoke } from '@tauri-apps/api/core';
import { anthropicOAuthStatus } from '@/lib/ipc/anthropic-oauth';
import { codexOAuthStatus } from '@/lib/ipc/codex-oauth';
import {
  useAvailableModels,
  findAvailableModel,
  __resetAvailableModelsCacheForTests,
} from '@/hooks/useAvailableModels';

// =============================================================================
// Helpers
// =============================================================================

function mockConfig(configuredProviders: string[]) {
  vi.mocked(invoke).mockImplementation(async (cmd: string) => {
    if (cmd === 'check_app_config') {
      return { configuredProviders };
    }
    return undefined;
  });
}

// =============================================================================
// Tests
// =============================================================================

describe('useAvailableModels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The hook caches credentials at module level (30s TTL) — reset so each
    // test exercises a cold mount.
    __resetAvailableModelsCacheForTests();
    vi.mocked(anthropicOAuthStatus).mockResolvedValue({ connected: false });
    vi.mocked(codexOAuthStatus).mockResolvedValue({ connected: false });
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  it('marks Claude as available even when no providers come back from check_app_config', async () => {
    mockConfig([]);
    const { result } = renderHook(() => useAvailableModels());
    await waitFor(() => expect(result.current.loading).toBe(false));

    const claudeModels = result.current.models.filter((m) => m.providerKey === 'claude');
    expect(claudeModels.length).toBeGreaterThan(0);
    for (const m of claudeModels) {
      expect(m.available).toBe(true);
    }
  });

  it('marks unconfigured providers as unavailable with a missing-credential label', async () => {
    mockConfig([]); // only claude (auto-injected) is configured
    const { result } = renderHook(() => useAvailableModels());
    await waitFor(() => expect(result.current.loading).toBe(false));

    const openaiModels = result.current.models.filter((m) => m.providerKey === 'openai');
    expect(openaiModels.length).toBeGreaterThan(0);
    for (const m of openaiModels) {
      expect(m.available).toBe(false);
      expect(m.missingCredential).toBe('OpenAI');
    }
  });

  it('marks OpenRouter-backed providers (zai/qwen/meta) as available when openrouter key is present', async () => {
    mockConfig(['openrouter']);
    const { result } = renderHook(() => useAvailableModels());
    await waitFor(() => expect(result.current.loading).toBe(false));

    const zaiModels = result.current.models.filter((m) => m.providerKey === 'zai');
    const qwenModels = result.current.models.filter((m) => m.providerKey === 'qwen');
    const metaModels = result.current.models.filter((m) => m.providerKey === 'meta');

    expect(zaiModels.length).toBeGreaterThan(0);
    expect(qwenModels.length).toBeGreaterThan(0);
    expect(metaModels.length).toBeGreaterThan(0);

    for (const m of [...zaiModels, ...qwenModels, ...metaModels]) {
      expect(m.available).toBe(true);
    }
  });

  it('marks Claude Pro/Max subscription models available only after Anthropic OAuth is connected', async () => {
    mockConfig([]);
    const disconnected = renderHook(() => useAvailableModels());
    await waitFor(() => expect(disconnected.result.current.loading).toBe(false));

    const disconnectedModels = disconnected.result.current.models.filter(
      (m) => m.providerKey === 'anthropicOAuth',
    );
    expect(disconnectedModels.length).toBeGreaterThan(0);
    for (const m of disconnectedModels) {
      expect(m.available).toBe(false);
      expect(m.missingCredential).toBe('Claude Pro/Max account');
    }

    disconnected.unmount();
    __resetAvailableModelsCacheForTests();
    vi.mocked(anthropicOAuthStatus).mockResolvedValue({ connected: true });

    const connected = renderHook(() => useAvailableModels());
    await waitFor(() => expect(connected.result.current.loading).toBe(false));

    const connectedModels = connected.result.current.models.filter(
      (m) => m.providerKey === 'anthropicOAuth',
    );
    for (const m of connectedModels) {
      expect(m.available).toBe(true);
    }
  });

  it('marks Codex subscription models available only after ChatGPT OAuth is connected', async () => {
    mockConfig([]);
    const disconnected = renderHook(() => useAvailableModels());
    await waitFor(() => expect(disconnected.result.current.loading).toBe(false));

    const disconnectedModels = disconnected.result.current.models.filter(
      (m) => m.providerKey === 'openaiCodex',
    );
    expect(disconnectedModels.length).toBeGreaterThan(0);
    for (const m of disconnectedModels) {
      expect(m.available).toBe(false);
      expect(m.missingCredential).toBe('ChatGPT account');
    }

    disconnected.unmount();
    __resetAvailableModelsCacheForTests();
    vi.mocked(codexOAuthStatus).mockResolvedValue({ connected: true });

    const connected = renderHook(() => useAvailableModels());
    await waitFor(() => expect(connected.result.current.loading).toBe(false));

    const connectedModels = connected.result.current.models.filter(
      (m) => m.providerKey === 'openaiCodex',
    );
    for (const m of connectedModels) {
      expect(m.available).toBe(true);
    }
  });

  it('classifies models into cheap / balanced / premium tiers', async () => {
    mockConfig(['claude', 'google', 'openai']);
    const { result } = renderHook(() => useAvailableModels());
    await waitFor(() => expect(result.current.loading).toBe(false));

    const haiku = result.current.models.find((m) => m.id === 'claude-haiku-4-5-20251001');
    expect(haiku).toBeDefined();
    expect(haiku?.tier).toBe('cheap');

    const flash = result.current.models.find((m) => m.id === 'google/gemini-2.5-flash');
    expect(flash).toBeDefined();
    expect(flash?.tier).toBe('cheap');

    const opus = result.current.models.find((m) => m.id === 'claude-opus-4-6');
    expect(opus).toBeDefined();
    expect(opus?.tier).toBe('premium');
  });

  it('surfaces background-task default models that are not in the chat registry', async () => {
    mockConfig(['claude', 'google']);
    const { result } = renderHook(() => useAvailableModels());
    await waitFor(() => expect(result.current.loading).toBe(false));

    // gemini-2.5-flash is the BACKGROUND_TASK_DEFAULTS heartbeat model — not in chat registry
    const flash = result.current.models.find((m) => m.id === 'google/gemini-2.5-flash');
    expect(flash).toBeDefined();
    expect(flash?.providerKey).toBe('google');
    expect(flash?.available).toBe(true);

    // claude-haiku-4-5 default — should be available via Claude (proxy)
    const haiku = result.current.models.find((m) => m.id === 'claude-haiku-4-5-20251001');
    expect(haiku).toBeDefined();
    expect(haiku?.available).toBe(true);
  });

  it('hasMultipleProviders flips true when a non-Claude provider is configured', async () => {
    mockConfig([]);
    const { result, rerender } = renderHook(() => useAvailableModels());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.hasMultipleProviders).toBe(false);

    mockConfig(['google']);
    rerender();
    // refresh() is needed because mock changed mid-test, and the hook only refetches on tick change
    result.current.refresh();
    await waitFor(() => expect(result.current.hasMultipleProviders).toBe(true));
  });

  it('exposes a refresh() that re-invokes check_app_config', async () => {
    mockConfig(['claude']);
    const { result } = renderHook(() => useAvailableModels());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(invoke).toHaveBeenCalledWith('check_app_config');

    vi.mocked(invoke).mockClear();
    mockConfig(['claude', 'openai']);
    result.current.refresh();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('check_app_config'));
  });

  it('findAvailableModel returns the matching model or undefined', async () => {
    mockConfig(['claude']);
    const { result } = renderHook(() => useAvailableModels());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(findAvailableModel(result.current.models, 'claude-haiku-4-5-20251001')?.id).toBe(
      'claude-haiku-4-5-20251001',
    );
    expect(findAvailableModel(result.current.models, null)).toBeUndefined();
    expect(findAvailableModel(result.current.models, 'unknown-model-xyz')).toBeUndefined();
  });

  // ===========================================================================
  // Pricing attachment (H9)
  // ===========================================================================

  describe('pricing attachment', () => {
    it('attaches per-M-token pricing to a Pi-slash-prefixed model (google/gemini-2.5-flash)', async () => {
      mockConfig(['claude', 'google']);
      const { result } = renderHook(() => useAvailableModels());
      await waitFor(() => expect(result.current.loading).toBe(false));

      const flash = result.current.models.find((m) => m.id === 'google/gemini-2.5-flash');
      expect(flash).toBeDefined();
      // Values mirrored from orion-worker/src/credits.ts MODEL_REGISTRY
      expect(flash?.inputCostUsdPer1MToken).toBe(0.3);
      expect(flash?.outputCostUsdPer1MToken).toBe(2.5);
    });

    it('attaches pricing to a Claude dash-separated model after stripping [1m]/date suffixes', async () => {
      mockConfig(['claude']);
      const { result } = renderHook(() => useAvailableModels());
      await waitFor(() => expect(result.current.loading).toBe(false));

      // Plain form
      const sonnet = result.current.models.find((m) => m.id === 'claude-sonnet-4-6');
      expect(sonnet?.inputCostUsdPer1MToken).toBe(3);
      expect(sonnet?.outputCostUsdPer1MToken).toBe(15);

      // [1m] suffix form — same base pricing
      const sonnet1m = result.current.models.find((m) => m.id === 'claude-sonnet-4-6[1m]');
      expect(sonnet1m?.inputCostUsdPer1MToken).toBe(3);
      expect(sonnet1m?.outputCostUsdPer1MToken).toBe(15);

      // YYYYMMDD date suffix form — same base pricing
      const haiku = result.current.models.find((m) => m.id === 'claude-haiku-4-5-20251001');
      expect(haiku?.inputCostUsdPer1MToken).toBe(1);
      expect(haiku?.outputCostUsdPer1MToken).toBe(5);
    });

    it('leaves pricing undefined for unknown / multi-slash OpenRouter models', async () => {
      mockConfig(['claude', 'openrouter']);
      const { result } = renderHook(() => useAvailableModels());
      await waitFor(() => expect(result.current.loading).toBe(false));

      // OpenRouter multi-slash id: "openrouter/z-ai/glm-5.1" — not in registry
      const glm = result.current.models.find((m) => m.id === 'openrouter/z-ai/glm-5.1');
      expect(glm).toBeDefined();
      // Must be undefined, NOT NaN, NOT 0
      expect(glm?.inputCostUsdPer1MToken).toBeUndefined();
      expect(glm?.outputCostUsdPer1MToken).toBeUndefined();

      // Meta Llama (also multi-slash through openrouter) — not in registry
      const maverick = result.current.models.find(
        (m) => m.id === 'openrouter/meta-llama/llama-4-maverick',
      );
      expect(maverick).toBeDefined();
      expect(maverick?.inputCostUsdPer1MToken).toBeUndefined();
      expect(maverick?.outputCostUsdPer1MToken).toBeUndefined();
    });
  });
});
