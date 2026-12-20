/**
 * model-catalog — which models are VISIBLE in the composer picker.
 *
 * Two layers decide visibility, both live here so the chat picker,
 * Settings → AI Models, and useAvailableModels agree:
 *
 * 1. Server catalog (Phase 2): the Worker `/config` response may carry a
 *    `modelCatalog` — `offered` (hard trim of the registry), `defaultEnabled`
 *    (replaces the built-in recommended set), `defaultModel`. Cached here by
 *    useAvailableModels after `check_app_config`. Absent/null fields fall back
 *    to the built-ins, so the app works offline and on older Workers.
 *
 * 2. Per-user overrides (Cursor-style checkboxes): explicit user choices from
 *    Settings → AI Models, persisted in chatSettingsStore. Override wins over
 *    the default; models without an override follow the default-enabled set.
 *
 * Subscription-OAuth groups (Claude Pro/Max, ChatGPT/Codex) and local Ollama
 * models are enabled-by-default the moment they become AVAILABLE (account
 * connected / daemon running) — users connected an account precisely to use it.
 *
 * This module is a pure leaf: it must not import from stores or hooks
 * (chatSettingsStore imports it).
 */

/** Group keys in MODEL_REGISTRY that bill to the user's own subscription. */
export const SUBSCRIPTION_GROUP_KEYS: ReadonlySet<string> = new Set([
  'anthropicOAuth',
  'openaiCodex',
]);

/**
 * Built-in recommended set — latest generation per provider plus a cheap tier.
 * Everything else in MODEL_REGISTRY stays offered but off-by-default; users
 * opt in via Settings → AI Models. Server catalog `defaultEnabled` overrides.
 */
export const BUILTIN_DEFAULT_ENABLED_MODELS: readonly string[] = [
  'claude-sonnet-4-6[1m]',
  'claude-opus-4-8[1m]',
  'google/gemini-3.1-pro-preview',
  'google/gemini-3.1-flash-lite-preview',
  'openai/gpt-5.5',
  'openai/gpt-5.4-mini',
  'openrouter/z-ai/glm-5.2',
];

export interface ServerModelCatalog {
  /**
   * Hard allowlist of model ids Orion offers. `null`/absent/empty = no
   * restriction (full client registry). Ids unknown to the client registry
   * are ignored — the catalog can only trim, never invent models.
   */
  offered?: string[] | null;
  /** Replaces BUILTIN_DEFAULT_ENABLED_MODELS when present and non-empty. */
  defaultEnabled?: string[] | null;
  /** Default model for FRESH installs only — never clobbers a user choice. */
  defaultModel?: string | null;
}

let serverCatalog: ServerModelCatalog | null = null;
let offeredSet: Set<string> | null = null;
let defaultEnabledSet: Set<string> = new Set(BUILTIN_DEFAULT_ENABLED_MODELS);

/** Cache the Worker-provided catalog (called by useAvailableModels). */
export function setServerModelCatalog(catalog: ServerModelCatalog | null | undefined): void {
  serverCatalog = catalog ?? null;
  offeredSet = catalog?.offered && catalog.offered.length > 0 ? new Set(catalog.offered) : null;
  defaultEnabledSet =
    catalog?.defaultEnabled && catalog.defaultEnabled.length > 0
      ? new Set(catalog.defaultEnabled)
      : new Set(BUILTIN_DEFAULT_ENABLED_MODELS);
}

export function getServerModelCatalog(): ServerModelCatalog | null {
  return serverCatalog;
}

/** True when the server catalog (if any) offers this model. */
export function isModelOffered(modelId: string): boolean {
  return offeredSet === null || offeredSet.has(modelId);
}

/** Enabled-by-default = recommended set, or any subscription/local model. */
export function isModelEnabledByDefault(modelId: string, providerKey: string): boolean {
  if (SUBSCRIPTION_GROUP_KEYS.has(providerKey)) return true;
  if (providerKey === 'ollama') return true;
  return defaultEnabledSet.has(modelId);
}

/**
 * Effective enabled state: explicit user override wins, otherwise the default.
 * `overrides` is chatSettingsStore.modelPickerOverrides.
 */
export function isModelEnabled(
  modelId: string,
  providerKey: string,
  overrides: Record<string, boolean> | null | undefined,
): boolean {
  const override = overrides?.[modelId];
  if (typeof override === 'boolean') return override;
  return isModelEnabledByDefault(modelId, providerKey);
}

/** Test hook — restore built-in defaults. */
export function __resetServerModelCatalogForTests(): void {
  setServerModelCatalog(null);
}
