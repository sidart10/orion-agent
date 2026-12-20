/**
 * User Preferences IPC
 *
 * Frontend wrappers for user preference Tauri commands.
 * Smart Permission System - Phase 1: Global Settings
 */

import { invoke } from '@tauri-apps/api/core';

// =============================================================================
// Types
// =============================================================================

export interface UserPreferenceResult {
  key: string;
  value: string;
  updatedAt: string | null;
}

// Preference key constants (must match Rust/DB)
export const PREFERENCE_KEYS = {
  WEB_SEARCH_ENABLED: 'web_search_enabled',
  TOOL_PERMISSION_MODE: 'tool_permission_mode',
  FILE_EDIT_MODE: 'file_edit_mode',
  CODE_EXECUTION_MODE: 'code_execution_mode',
  TELEMETRY_OPT_OUT: 'telemetry_opt_out',
  OUTPUT_STYLE: 'output_style',
  // The user's name (Settings → Account). UI consumers: the sidebar profile
  // bar (fallback when the Google account has no name — SidebarProfileBar)
  // and the Account page profile card. Engine consumer: read LIVE per query
  // by BOTH engines into the system prompt as a "## User" section
  // (src-tauri/sidecar/lib/user-identity-section.mjs — Claude via
  // the top-level builder via buildOrionSystemPrompt), so Orion
  // addresses the user by this name; changes apply on the next message, no
  // restart. Onboarding writes it one-way (onboardingTourStore).
  DISPLAY_NAME: 'display_name',
  // IANA timezone name (e.g. "America/Chicago") for cron expressions that
  // don't carry a per-job tz (Settings → Account). Read LIVE by the sidecar
  // (`resolveUserTimezone` in src-tauri/sidecar/lib/preferences.mjs) at every
  // next-run computation — no restart; rows persisted before a change refresh
  // at each job's next run, on job edit, or at boot recompute. Unset = UTC
  // (the pre-preference behavior).
  TIMEZONE: 'timezone',
  DEFAULT_MODEL: 'default_model',
  OLLAMA_ENABLED: 'ollama_enabled',
  OLLAMA_BASE_URL: 'ollama_base_url',
  // Default model for explicit cron jobs that omit payload.model (must match
  // BACKGROUND_MODEL_KEYS in src-tauri/sidecar/config/constants.mjs).
  CRON_DEFAULT_MODEL: 'cron_default_model',
  // Dream scheduler toggles (ISS-20260418-002). Non-model keys, read live
  // by the cron-service dream timer every tick — no sidecar restart required
  // when the user flips the toggle or changes the nightly run time.
  DREAM_ENABLED: 'dream_enabled',
  DREAM_RUN_TIME: 'dream_run_time',
  // Enrichment edge-type classifier toggle (ISS-20260419-023 T6). Default
  // false. Settings → Memory writes it; no sidecar or Rust code reads it
  // (see getEdgeClassifierEnabled below).
  ENRICHMENT_EDGE_CLASSIFIER_ENABLED: 'enrichment_edge_classifier_enabled',
  // ModelPicker preset feature flag (IMPL-009 — bg-services consolidation
  // Phase A). When 'true', a settings surface offered a global
  // preset selector ('all-ollama' | 'all-gemini' | 'all-claude' |
  // 'all-openai' | 'mixed') that constrains every per-stage ModelPicker
  // to a single provider family. Default 'false' so existing behaviour is
  // preserved until the parent surface (IMPL-010) is wired and tested.
  FEATURE_MODELPICKER_PRESETS_ENABLED: 'feature_modelpicker_presets_enabled',
  // Explicit-cron fallback policy. When `cron_default_fallback_enabled` is
  // 'false', a primary-path failure on an explicit cron job propagates to the
  // caller instead of being silently retried on the fallback model. The
  // fallback model id is `cron_default_fallback_model`.
  //
  // The per-stage ambient fallback keys (heartbeat / enrichment /
  // consolidation / dream / memory_extractor) and the ambient feature flags
  // (vault_observer / enrichment_pipeline / consolidation_engine /
  // dream_telemetry / graph_backfill) were removed with their gated services
  // by WFS-remove-ambient-background-services-2026-05-27 (IMPL-007). Only the
  // explicit cron_default fallback survives.
  //
  // Mirrors src-tauri/sidecar/config/constants.mjs::BACKGROUND_MODEL_FALLBACK_*.
  CRON_DEFAULT_FALLBACK_ENABLED: 'cron_default_fallback_enabled',
  CRON_DEFAULT_FALLBACK_MODEL: 'cron_default_fallback_model',
  // OpenRouter BYOK provider lock (VAL-033). A comma-separated list of
  // OpenRouter upstream-provider slugs the user's BYOK OpenRouter requests are
  // locked to. The sidecar OpenRouter guard injects
  // `provider.only:[<slug>...]` + `provider.allow_fallbacks:false` into every
  // upstream request body so OpenRouter cannot silently re-route to a pricier
  // provider and surprise-bill the user's credits. Read by the sidecar
  // `openrouter-guard.mjs` — key MUST match `OPENROUTER_PROVIDER_LOCK_KEY` there.
  OPENROUTER_PROVIDER_LOCK: 'openrouter_provider_lock',
  NOTIFICATIONS_ENABLED: 'notifications_enabled',
} as const;

export type PreferenceKey = (typeof PREFERENCE_KEYS)[keyof typeof PREFERENCE_KEYS];

/**
 * Background-task preference keys.
 *
 * After the ambient background services were removed
 * (WFS-remove-ambient-background-services-2026-05-27) the only surviving
 * background-model preference is the default model for explicit cron jobs that
 * omit `payload.model`. It maps to the sole BACKGROUND_MODEL_KEYS entry in
 * `src-tauri/sidecar/config/constants.mjs`:
 *
 * - cron_default_model   — fallback for explicit cron jobs without payload.model
 *
 * Defaults / fallbacks live in the sidecar. The cron executor resolves this
 * key LIVE on every dispatch (`resolveBackgroundModel` does a fresh
 * user_preferences SELECT — executor.mjs `executeIsolated`), so a change
 * applies from the next scheduled run, no sidecar restart needed.
 */
export const BACKGROUND_TASK_PREFERENCE_KEYS = [PREFERENCE_KEYS.CRON_DEFAULT_MODEL] as const;

export type BackgroundTaskPreferenceKey = (typeof BACKGROUND_TASK_PREFERENCE_KEYS)[number];

/**
 * Keys the Models-page role cards may bind a ModelPicker to: the background
 * cron default plus the workspace chat default (Settings V3 Phase 2 — the
 * 2-role grid confirmed by Sid 2026-07-03).
 */
export type ModelRolePreferenceKey =
  BackgroundTaskPreferenceKey | typeof PREFERENCE_KEYS.DEFAULT_MODEL;

/**
 * Hardcoded default — must mirror BACKGROUND_MODEL_DEFAULTS in
 * `src-tauri/sidecar/config/constants.mjs`.
 */
export const BACKGROUND_TASK_DEFAULTS: Record<BackgroundTaskPreferenceKey, string> = {
  cron_default_model: 'claude-haiku-4-5-20251001',
};

/**
 * Hardcoded fallback (used by the sidecar when the chosen model fails or
 * lacks credentials). Mirrors BACKGROUND_MODEL_FALLBACKS in constants.mjs.
 */
export const BACKGROUND_TASK_FALLBACKS: Record<BackgroundTaskPreferenceKey, string> = {
  cron_default_model: 'claude-sonnet-4-6',
};

// Value types
export type WebSearchEnabled = 'enabled' | 'disabled';
export type ToolPermissionMode = 'default' | 'paranoid' | 'trusting';
export type FileEditMode = 'prompt' | 'auto_accept' | 'read_only';
export type CodeExecutionMode = 'sandboxed' | 'disabled';
export type OutputStyle = 'default' | 'learning' | 'concise';

// =============================================================================
// IPC Functions
// =============================================================================

/**
 * Get a single user preference by key
 *
 * @param key - The preference key to look up
 * @returns The preference value, or null if not found
 */
export async function getPreference(key: string): Promise<string | null> {
  return invoke<string | null>('get_preference', { key });
}

/**
 * Set a user preference (creates or updates)
 *
 * @param key - The preference key
 * @param value - The preference value
 */
export async function setPreference(key: string, value: string): Promise<void> {
  return invoke('set_preference', { key, value });
}

/**
 * Get all user preferences
 *
 * @returns Array of all preferences with their values
 */
export async function getAllPreferences(): Promise<UserPreferenceResult[]> {
  return invoke<UserPreferenceResult[]>('get_all_preferences');
}

/**
 * Settings → Advanced "Reset preferences". Clears ONLY the `user_preferences`
 * table — theme (localStorage), permission tables, .mcp.json, and keychain
 * credentials are deliberately untouched.
 *
 * @returns The number of preference rows deleted
 */
export async function resetAllPreferences(): Promise<number> {
  return invoke<number>('reset_all_preferences');
}

// =============================================================================
// Typed Helpers (for specific preferences)
// =============================================================================

/**
 * Get web search enabled preference
 *
 * @returns Current web search setting, or 'enabled' if not set
 */
export async function getWebSearchEnabled(): Promise<WebSearchEnabled> {
  const value = await getPreference(PREFERENCE_KEYS.WEB_SEARCH_ENABLED);
  if (value === 'disabled') return 'disabled';
  return 'enabled';
}

/**
 * Set web search enabled preference
 *
 * @param value - 'enabled' | 'disabled' | 'prompt'
 */
export async function setWebSearchEnabled(value: WebSearchEnabled): Promise<void> {
  return setPreference(PREFERENCE_KEYS.WEB_SEARCH_ENABLED, value);
}

/**
 * Get tool permission mode preference
 *
 * @returns Current permission mode, or 'default' if not set
 */
export async function getToolPermissionMode(): Promise<ToolPermissionMode> {
  const value = await getPreference(PREFERENCE_KEYS.TOOL_PERMISSION_MODE);
  return (value as ToolPermissionMode) || 'default';
}

/**
 * Set tool permission mode preference
 *
 * @param value - 'default' | 'paranoid' | 'trusting'
 */
export async function setToolPermissionMode(value: ToolPermissionMode): Promise<void> {
  return setPreference(PREFERENCE_KEYS.TOOL_PERMISSION_MODE, value);
}

/**
 * Get file edit mode preference
 *
 * @returns Current file edit mode, or 'prompt' if not set
 */
export async function getFileEditMode(): Promise<FileEditMode> {
  const value = await getPreference(PREFERENCE_KEYS.FILE_EDIT_MODE);
  if (value === 'auto_accept' || value === 'read_only') return value;
  return 'prompt';
}

/**
 * Set file edit mode preference
 */
export async function setFileEditMode(value: FileEditMode): Promise<void> {
  return setPreference(PREFERENCE_KEYS.FILE_EDIT_MODE, value);
}

/**
 * Get code execution mode preference
 *
 * @returns Current code execution mode, or 'sandboxed' if not set
 */
export async function getCodeExecutionMode(): Promise<CodeExecutionMode> {
  const value = await getPreference(PREFERENCE_KEYS.CODE_EXECUTION_MODE);
  if (value === 'disabled') return 'disabled';
  return 'sandboxed';
}

/**
 * Set code execution mode preference
 */
export async function setCodeExecutionMode(value: CodeExecutionMode): Promise<void> {
  return setPreference(PREFERENCE_KEYS.CODE_EXECUTION_MODE, value);
}

/**
 * Get output style preference
 *
 * @returns Current output style, or 'default' if not set
 */
export async function getOutputStyle(): Promise<OutputStyle> {
  const value = await getPreference(PREFERENCE_KEYS.OUTPUT_STYLE);
  return (value as OutputStyle) || 'default';
}

/**
 * Set output style preference
 */
export async function setOutputStyle(style: OutputStyle): Promise<void> {
  return setPreference(PREFERENCE_KEYS.OUTPUT_STYLE, style);
}

export type TelemetryOptOut = 'true' | 'false';

/**
 * Get the raw telemetry opt-out row.
 *
 * NOTE (decision #6, opt-IN): telemetry is ON only for an explicit 'false'
 * row. This helper returns true only for an explicit 'true' row — an UNSET
 * row also means opted out at runtime (the backends default to no
 * telemetry), so do not treat `false` from this helper as "opted in".
 * The Privacy & Data page reads the raw value instead.
 */
export async function getTelemetryOptOut(): Promise<boolean> {
  const value = await getPreference(PREFERENCE_KEYS.TELEMETRY_OPT_OUT);
  return value === 'true';
}

/**
 * Set telemetry opt-out preference
 */
export async function setTelemetryOptOut(optOut: boolean): Promise<void> {
  return setPreference(PREFERENCE_KEYS.TELEMETRY_OPT_OUT, optOut ? 'true' : 'false');
}

/**
 * Get default model preference
 *
 * @returns The persisted default model ID, or null if not set
 */
export async function getDefaultModel(): Promise<string | null> {
  return getPreference(PREFERENCE_KEYS.DEFAULT_MODEL);
}

/**
 * Set default model preference
 *
 * @param modelId - The model ID to persist (e.g. 'claude-sonnet-4-6[1m]', 'google/gemini-2.5-pro')
 */
export async function setDefaultModel(modelId: string): Promise<void> {
  return setPreference(PREFERENCE_KEYS.DEFAULT_MODEL, modelId);
}

// =============================================================================
// OpenRouter BYOK provider lock (VAL-033)
// =============================================================================

/**
 * Get the OpenRouter BYOK provider lock.
 *
 * The value is a comma-separated list of OpenRouter upstream-provider slugs
 * (e.g. `"openai"` or `"anthropic,openai"`). When OpenRouter is in BYOK mode,
 * the sidecar guard locks every upstream request to these slugs and disables
 * silent fallbacks — preventing OpenRouter from surprise-routing the request
 * to a pricier provider and billing the user's OpenRouter credits.
 *
 * @returns The stored slug list, or null when the user has not chosen one.
 */
export async function getOpenRouterProviderLock(): Promise<string | null> {
  return getPreference(PREFERENCE_KEYS.OPENROUTER_PROVIDER_LOCK);
}

/**
 * Set the OpenRouter BYOK provider lock.
 *
 * The sidecar `openrouter-guard.mjs` reads this preference at query time
 * (no restart needed) and injects `provider.only` + `provider.allow_fallbacks`
 * into every BYOK OpenRouter request body.
 *
 * @param slugs - A comma-separated list of OpenRouter upstream-provider slugs.
 */
export async function setOpenRouterProviderLock(slugs: string): Promise<void> {
  return setPreference(PREFERENCE_KEYS.OPENROUTER_PROVIDER_LOCK, slugs);
}

// =============================================================================
// Memory · Edge Classifier (IMPL-W1-E — AI-WITH-YOU gate)
// =============================================================================

/**
 * Get the memory-graph edge-classifier toggle.
 *
 * The preference records the user's opt-in to background edge classification.
 * No sidecar or Rust code reads the key, so the value changes no behaviour.
 *
 * Default is `false` per the AI-WITH-YOU gate: a background classifier that
 * mutates the knowledge graph is a silent-capture-or-edit violation unless
 * the user explicitly opts in.
 *
 * @returns `true` only when the preference value is exactly the string "true";
 *          `false` for any other value, null, or unset.
 */
export async function getEdgeClassifierEnabled(): Promise<boolean> {
  const value = await getPreference(PREFERENCE_KEYS.ENRICHMENT_EDGE_CLASSIFIER_ENABLED);
  return value === 'true';
}

/**
 * Set the memory-graph edge-classifier toggle.
 *
 * Persists `'true'` / `'false'` under `enrichment_edge_classifier_enabled`.
 * `getEdgeClassifierEnabled()` above is the only reader: no sidecar or Rust
 * code consumes the key.
 */
export async function setEdgeClassifierEnabled(enabled: boolean): Promise<void> {
  return setPreference(
    PREFERENCE_KEYS.ENRICHMENT_EDGE_CLASSIFIER_ENABLED,
    enabled ? 'true' : 'false',
  );
}

// =============================================================================
// Sidecar Communication (Smart Permission System - Phase 1)
// =============================================================================

/**
 * Send preference response to sidecar
 *
 * Called by frontend after looking up user_preferences table.
 * Sends the preference value (if any) to the sidecar.
 *
 * @param conversationId - The conversation ID for routing to correct sidecar
 * @param queryId - The query ID from the preferenceQuery event
 * @param value - The preference value (null if not found)
 */
export async function sendPreferenceResponse(
  conversationId: string,
  queryId: string,
  value: string | null,
): Promise<void> {
  return invoke('send_preference_response', { conversationId, queryId, value });
}
