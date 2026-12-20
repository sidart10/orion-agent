/**
 * model-catalog — visibility policy for the composer model picker.
 *
 * Covers the three layers: built-in default-enabled set, per-user overrides
 * (Settings → AI Models checkboxes), and the Worker-driven server catalog
 * (offered trim + defaultEnabled replacement + fail-open fallbacks).
 */

import { describe, it, expect, afterEach } from 'vitest';
import {
  BUILTIN_DEFAULT_ENABLED_MODELS,
  SUBSCRIPTION_GROUP_KEYS,
  isModelEnabled,
  isModelEnabledByDefault,
  isModelOffered,
  setServerModelCatalog,
  getServerModelCatalog,
  __resetServerModelCatalogForTests,
} from '@/lib/model-catalog';
import { MODEL_REGISTRY } from '@/stores/chatSettingsStore';

afterEach(() => {
  __resetServerModelCatalogForTests();
});

describe('built-in defaults', () => {
  it('every built-in default-enabled id exists in MODEL_REGISTRY (no ghost defaults)', () => {
    const allIds = new Set(Object.values(MODEL_REGISTRY).flatMap((g) => g.models.map((m) => m.id)));
    for (const id of BUILTIN_DEFAULT_ENABLED_MODELS) {
      expect(allIds.has(id), `default-enabled id not in registry: ${id}`).toBe(true);
    }
  });

  it('default-enabled models are on, everything else off', () => {
    expect(isModelEnabledByDefault('openai/gpt-5.5', 'openai')).toBe(true);
    expect(isModelEnabledByDefault('openai/gpt-5.6-sol', 'openai')).toBe(false);
    expect(isModelEnabledByDefault('claude-fable-5', 'claude')).toBe(false);
    expect(isModelEnabledByDefault('openrouter/z-ai/glm-5.2', 'zai')).toBe(true);
    // Old generations stay offered but OFF by default (the sleek-picker point)
    expect(isModelEnabledByDefault('claude-opus-4-6', 'claude')).toBe(false);
    expect(isModelEnabledByDefault('mistral/codestral-latest', 'mistral')).toBe(false);
  });

  it('subscription-group and local models are enabled by default once available', () => {
    for (const key of SUBSCRIPTION_GROUP_KEYS) {
      expect(isModelEnabledByDefault('anthropic/claude-opus-4-8', key)).toBe(true);
    }
    expect(isModelEnabledByDefault('ollama/llama3', 'ollama')).toBe(true);
  });
});

describe('per-user overrides', () => {
  it('explicit override wins over the default in both directions', () => {
    expect(isModelEnabled('claude-opus-4-6', 'claude', { 'claude-opus-4-6': true })).toBe(true);
    expect(isModelEnabled('openai/gpt-5.5', 'openai', { 'openai/gpt-5.5': false })).toBe(false);
  });

  it('missing/undefined overrides fall back to the default (mocked-store safety)', () => {
    expect(isModelEnabled('openai/gpt-5.5', 'openai', {})).toBe(true);
    expect(isModelEnabled('openai/gpt-5.5', 'openai', undefined)).toBe(true);
    expect(isModelEnabled('claude-opus-4-6', 'claude', null)).toBe(false);
  });
});

describe('server catalog', () => {
  it('no catalog → everything offered, built-in defaults apply', () => {
    expect(isModelOffered('anything/at-all')).toBe(true);
    expect(getServerModelCatalog()).toBeNull();
  });

  it('offered list trims; defaultEnabled replaces the built-in set', () => {
    setServerModelCatalog({
      offered: ['claude-opus-4-8[1m]', 'openai/gpt-5.5'],
      defaultEnabled: ['openai/gpt-5.5'],
      defaultModel: null,
    });
    expect(isModelOffered('claude-opus-4-8[1m]')).toBe(true);
    expect(isModelOffered('claude-sonnet-4-6[1m]')).toBe(false);
    expect(isModelEnabledByDefault('openai/gpt-5.5', 'openai')).toBe(true);
    // The server set replaces built-in defaults that are absent from it.
    expect(isModelEnabledByDefault('claude-sonnet-4-6[1m]', 'claude')).toBe(false);
    // Subscription auto-enable is orthogonal to the server set
    expect(isModelEnabledByDefault('anthropic/claude-opus-4-8', 'anthropicOAuth')).toBe(true);
  });

  it('empty/null catalog fields fail open to built-ins', () => {
    setServerModelCatalog({ offered: [], defaultEnabled: null, defaultModel: null });
    expect(isModelOffered('claude-sonnet-4-6[1m]')).toBe(true);
    expect(isModelEnabledByDefault('openai/gpt-5.5', 'openai')).toBe(true);
    setServerModelCatalog(null);
    expect(isModelEnabledByDefault('openai/gpt-5.5', 'openai')).toBe(true);
  });
});
