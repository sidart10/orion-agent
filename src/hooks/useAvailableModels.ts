'use client';

/**
 * useAvailableModels — credential-aware model registry hook (IMPL-007)
 *
 * Returns the full list of models known to Orion (from `MODEL_REGISTRY` in
 * the chat-settings store, plus any background-task default models that
 * aren't in the chat picker), annotated with whether the user currently
 * has the required API credential configured.
 *
 * Credential check piggy-backs on `check_app_config` which already powers
 * `ModelProviderSettings`. Providers backed by OpenRouter (`zai`, `qwen`,
 * `meta`) count as available when the user has an OpenRouter key.
 *
 * Credentials are served from a module-scoped 30s TTL cache (with
 * inflight-promise dedup) so the hook doesn't re-run 3 IPC round-trips on
 * every ChatInput mount. Settings surfaces that must see a just-connected
 * credential pass `{ fresh: true }` to bypass the cache on mount; `refresh()`
 * invalidates the cache for everyone. (For instant updates we'd need an event
 * from Rust — deferred to v2; the "Takes effect next run" hint covers the gap.)
 */

import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  MODEL_REGISTRY,
  useChatSettingsStore,
  type ModelEngine,
  type ModelGroup,
  type ModelOption,
} from '@/stores/chatSettingsStore';
import {
  isModelEnabled,
  isModelOffered,
  setServerModelCatalog,
  type ServerModelCatalog,
} from '@/lib/model-catalog';
import { logger } from '@/lib/logger';
import { getModelPricing } from '@/lib/model-pricing';
import { anthropicOAuthStatus } from '@/lib/ipc/anthropic-oauth';
import { codexOAuthStatus } from '@/lib/ipc/codex-oauth';

// =============================================================================
// Types
// =============================================================================

/**
 * Friendly tier banding for the picker. We bucket models loosely by capability
 * so the dropdown can group "Cheap / Balanced / Premium" — primarily useful
 * for background tasks where users want to optimise cost.
 */
export type ModelTier = 'cheap' | 'balanced' | 'premium';

export interface AvailableModel extends ModelOption {
  /** Provider key in MODEL_REGISTRY (e.g. 'claude', 'google', 'openai'). */
  providerKey: string;
  /** Friendly provider name, e.g. 'Claude (Anthropic)'. */
  providerLabel: string;
  /** SDK vs Pi engine. */
  engine: ModelEngine;
  /** Tier banding for grouping. */
  tier: ModelTier;
  /** True when the user has the credential for this provider. */
  available: boolean;
  /**
   * True when the model is switched on for the composer picker — explicit
   * user override (Settings → AI Models checkboxes) or the default-enabled
   * set. The sleek chat dropdown shows only `enabled && available` models;
   * settings surfaces show everything with a toggle.
   */
  enabled: boolean;
  /**
   * If `available` is false, the human-readable name of the credential
   * that needs to be configured (e.g. 'OpenAI'). Frontend shows this in
   * the "Configure API key →" hint.
   */
  missingCredential?: string;
  /**
   * Cost in USD per 1 million input tokens (from MODEL_PRICING, sourced
   * from orion-worker/src/credits.ts MODEL_REGISTRY). `undefined` for
   * models whose pricing isn't mirrored in the frontend registry — UI
   * MUST treat `undefined` as "no price shown" and never substitute zero.
   */
  inputCostUsdPer1MToken?: number;
  /**
   * Cost in USD per 1 million output tokens. Same rules as
   * `inputCostUsdPer1MToken` — undefined means no price, never zero.
   */
  outputCostUsdPer1MToken?: number;
}

export interface UseAvailableModelsResult {
  models: AvailableModel[];
  /** Map of providerKey → friendly group object. */
  groups: Record<string, ModelGroup>;
  /** True until the first `check_app_config` round-trip resolves. */
  loading: boolean;
  /** True when at least one provider beyond Claude (default) is configured. */
  hasMultipleProviders: boolean;
  /** Force a re-fetch of credentials (invalidates the module cache). */
  refresh: () => void;
}

export interface UseAvailableModelsOptions {
  /**
   * Bypass the module-scoped credential cache on mount. Settings surfaces
   * that must reflect a just-connected credential (ModelProviderSettings)
   * pass true; everything else (ChatInput on every chat surface) serves the
   * cached result within the TTL.
   */
  fresh?: boolean;
}

interface AppConfigStatus {
  configuredProviders?: string[];
  /** Phase 2: Worker-driven model catalog (absent on older Workers). */
  modelCatalog?: ServerModelCatalog | null;
}

// =============================================================================
// Tier classification (best-effort, name-based)
// =============================================================================

/**
 * Classify a model into cheap/balanced/premium based on label keywords.
 * Heuristic — doesn't need to be perfect, just useful for grouping in the
 * picker (background-task users mostly want "cheap fast" or "premium").
 */
function classifyTier(model: ModelOption): ModelTier {
  const label = model.label.toLowerCase();
  const id = model.id.toLowerCase();
  // Cheap / fast tier
  if (
    label.includes('flash') ||
    label.includes('mini') ||
    label.includes('nano') ||
    label.includes('haiku') ||
    label.includes('lite') ||
    id.includes('flash') ||
    id.includes('haiku') ||
    id.includes('mini') ||
    id.includes('nano')
  ) {
    return 'cheap';
  }
  // Premium tier
  if (
    label.includes('opus') ||
    label.includes('pro') ||
    label.includes('max') ||
    label.includes('plus') ||
    id.includes('opus') ||
    id.includes('-pro') ||
    id.includes('max')
  ) {
    return 'premium';
  }
  return 'balanced';
}

/**
 * Provider-key → friendly credential name. Used in the "Configure {X} API key"
 * hint when the user picks an unavailable model.
 */
const CREDENTIAL_LABELS: Record<string, string> = {
  claude: 'Claude',
  anthropicOAuth: 'Claude Pro/Max account',
  openaiCodex: 'ChatGPT account',
  google: 'Google AI',
  openai: 'OpenAI',
  xai: 'xAI',
  zai: 'OpenRouter',
  qwen: 'OpenRouter',
  meta: 'OpenRouter',
  groq: 'Groq',
  mistral: 'Mistral',
};

/**
 * Providers whose models route through OpenRouter — they count as "available"
 * when the user has an OpenRouter key (mirrors `OPENROUTER_BACKED` in
 * ModelProviderSettings).
 */
const OPENROUTER_BACKED = new Set(['zai', 'qwen', 'meta']);

/**
 * Background-task default models (`google/gemini-2.5-flash`,
 * `claude-haiku-4-5-20251001`) live in the sidecar registry but aren't
 * surfaced in the chat-settings MODEL_REGISTRY (which only carries the latest
 * gen). We patch them in here so the picker can always show the active
 * background-task model — even when the user hasn't picked anything.
 */
const BACKGROUND_EXTRAS: Record<string, ModelOption[]> = {
  google: [
    {
      id: 'google/gemini-2.5-flash',
      label: 'Gemini 2.5 Flash',
      description: 'Cheapest Google model — recommended for background tasks',
    },
  ],
  claude: [
    {
      id: 'claude-haiku-4-5-20251001',
      label: 'Claude Haiku 4.5',
      description: 'Fast & cheap — recommended fallback',
    },
  ],
};

// =============================================================================
// Module-scoped credential cache (PERF)
// =============================================================================
// ChatInput mounts on every chat surface and previously ran 3 sequential IPC
// round-trips (`check_app_config` + codex/anthropic OAuth status) per mount.
// TTL cache + inflight-promise dedup, modeled on useAgents (useAgents.ts).

const PROVIDERS_CACHE_TTL_MS = 30_000;

interface ProvidersCacheEntry {
  providers: Set<string>;
  fetchedAt: number;
}

let providersCache: ProvidersCacheEntry | null = null;
let providersInflight: Promise<Set<string> | null> | null = null;

function isProvidersCacheFresh(): boolean {
  return providersCache !== null && Date.now() - providersCache.fetchedAt < PROVIDERS_CACHE_TTL_MS;
}

/** Test-only: clear the module-level providers cache. */
export function __resetAvailableModelsCacheForTests(): void {
  providersCache = null;
  providersInflight = null;
}

/**
 * Fetch configured providers — `check_app_config` + both OAuth statuses in
 * parallel. Returns null when `check_app_config` fails so callers keep their
 * previous provider state (mirrors the pre-cache behavior); only a successful
 * config round-trip populates the cache.
 */
function fetchProviders(): Promise<Set<string> | null> {
  if (providersInflight) return providersInflight;
  providersInflight = (async () => {
    try {
      let configFailed = false;
      const [config, codexStatus, anthropicStatus] = await Promise.all([
        invoke<AppConfigStatus>('check_app_config').catch((err) => {
          logger.warn('[useAvailableModels] check_app_config failed:', err);
          configFailed = true;
          return undefined;
        }),
        codexOAuthStatus().catch((err) => {
          logger.warn('[useAvailableModels] codex_oauth_status failed:', err);
          return null;
        }),
        anthropicOAuthStatus().catch((err) => {
          logger.warn('[useAvailableModels] anthropic_oauth_status failed:', err);
          return null;
        }),
      ]);
      if (configFailed) return null;
      // Phase 2: cache the Worker-driven catalog (no-op on older Workers).
      setServerModelCatalog(config?.modelCatalog);
      const nextProviders = new Set(['claude']);
      if (config?.configuredProviders) {
        for (const provider of config.configuredProviders) {
          nextProviders.add(provider);
        }
      }
      if (codexStatus?.connected) nextProviders.add('openaiCodex');
      if (anthropicStatus?.connected) nextProviders.add('anthropicOAuth');
      providersCache = { providers: nextProviders, fetchedAt: Date.now() };
      return nextProviders;
    } finally {
      providersInflight = null;
    }
  })();
  return providersInflight;
}

// =============================================================================
// Hook
// =============================================================================

export function useAvailableModels(options?: UseAvailableModelsOptions): UseAvailableModelsResult {
  const fresh = options?.fresh ?? false;
  const seedFromCache = !fresh && isProvidersCacheFresh();
  const [configuredProviders, setConfiguredProviders] = useState<Set<string>>(
    () => (seedFromCache ? new Set(providersCache!.providers) : new Set(['claude'])), // Claude is always available via subscription proxy
  );
  const [loading, setLoading] = useState(!seedFromCache);
  const [refreshTick, setRefreshTick] = useState(0);
  // Bumped after the server model catalog is cached so the memo below
  // recomputes offered/default-enabled sets with the fresh catalog.
  const [catalogTick, setCatalogTick] = useState(0);
  const modelPickerOverrides = useChatSettingsStore((s) => s.modelPickerOverrides);

  useEffect(() => {
    let cancelled = false;
    async function fetchConfig() {
      // Cache hit: state was seeded synchronously above and the server model
      // catalog was applied by the fetch that populated the cache — just bump
      // the tick so the memo recomputes against it. refresh() invalidates the
      // cache first, so an explicit refresh always reaches fetchProviders().
      if (!fresh && isProvidersCacheFresh()) {
        setConfiguredProviders(new Set(providersCache!.providers));
        setCatalogTick((n) => n + 1);
        setLoading(false);
        return;
      }
      const providers = await fetchProviders();
      if (cancelled) return;
      setCatalogTick((n) => n + 1);
      if (providers) setConfiguredProviders(new Set(providers));
      setLoading(false);
    }
    fetchConfig();
    return () => {
      cancelled = true;
    };
  }, [refreshTick, fresh]);

  const { models, groups } = useMemo(() => {
    const out: AvailableModel[] = [];
    const grpMap: Record<string, ModelGroup> = {};

    for (const [providerKey, group] of Object.entries(MODEL_REGISTRY)) {
      // Build a deduped list: registry models + background extras (skip dup
      // ids), trimmed to the server catalog's offered set when one is present.
      const seenIds = new Set<string>();
      const merged: ModelOption[] = [];
      for (const m of group.models) {
        if (!seenIds.has(m.id) && isModelOffered(m.id)) {
          merged.push(m);
          seenIds.add(m.id);
        }
      }
      for (const m of BACKGROUND_EXTRAS[providerKey] ?? []) {
        if (!seenIds.has(m.id) && isModelOffered(m.id)) {
          merged.push(m);
          seenIds.add(m.id);
        }
      }

      const enrichedGroup: ModelGroup = {
        label: group.label,
        engine: group.engine,
        models: merged,
      };
      grpMap[providerKey] = enrichedGroup;

      const isConfigured =
        configuredProviders.has(providerKey) ||
        (OPENROUTER_BACKED.has(providerKey) && configuredProviders.has('openrouter'));

      for (const model of merged) {
        // Look up per-M-token pricing (may be undefined for models not
        // mirrored in MODEL_PRICING — UI guards against that).
        const pricing = getModelPricing(model.id);
        out.push({
          ...model,
          providerKey,
          providerLabel: group.label,
          engine: group.engine,
          tier: classifyTier(model),
          available: isConfigured,
          enabled: isModelEnabled(model.id, providerKey, modelPickerOverrides),
          missingCredential: isConfigured
            ? undefined
            : (CREDENTIAL_LABELS[providerKey] ?? providerKey),
          inputCostUsdPer1MToken: pricing?.inputPerMTok,
          outputCostUsdPer1MToken: pricing?.outputPerMTok,
        });
      }
    }

    return { models: out, groups: grpMap };
    // catalogTick: setServerModelCatalog mutates module-level sets — the tick
    // forces recompute once the async /config round-trip lands.
  }, [configuredProviders, modelPickerOverrides, catalogTick]);

  const hasMultipleProviders = useMemo(() => {
    // 'claude' is always there; "multiple" means another provider is configured too
    let nonClaude = 0;
    for (const k of configuredProviders) {
      if (k !== 'claude') nonClaude += 1;
    }
    return nonClaude > 0;
  }, [configuredProviders]);

  return {
    models,
    groups,
    loading,
    hasMultipleProviders,
    refresh: () => {
      // Invalidate the module cache so the refetch hits the IPC for real.
      providersCache = null;
      setRefreshTick((n) => n + 1);
    },
  };
}

/**
 * Find an `AvailableModel` by id. Returns `undefined` if the id is unknown
 * (e.g. a stale preference pointing at a removed model).
 */
export function findAvailableModel(
  models: AvailableModel[],
  id: string | null | undefined,
): AvailableModel | undefined {
  if (!id) return undefined;
  return models.find((m) => m.id === id);
}
