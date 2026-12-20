/**
 * Constants - Shared configuration values
 * Extracted from tool-handler.mjs and sdk-runner.mjs (TD-009)
 */

// Baked-in trusted MCP servers (from tool-handler.mjs)
export const BAKED_IN_TRUSTED_SERVERS = [
  'shadcn',          // UI component library (read-only)
  'docs',            // Documentation search (read-only)
  'claude-code-docs', // Claude Code docs (read-only)
  'orion',           // Memory MCP server (renamed from 'para')
];

// Dangerous MCP tool patterns (from tool-handler.mjs)
export const MCP_DANGEROUS_PATTERNS = [
  /delete/i,
  /remove/i,
  /send/i, // Email, messages
  /create/i, // Calendar events, etc.
  /update/i,
  /modify/i,
  /write/i,
  /execute/i,
];

// File-based tools (from tool-handler.mjs)
export const FILE_TOOLS = ['Read', 'Write', 'Edit', 'Grep', 'Glob'];

// Completed permission TTL (from tool-handler.mjs)
export const COMPLETED_PERMISSION_TTL_MS = 2 * 60 * 1000;

// Default model for SDK queries and cron jobs.
// Update this when switching to a newer model release.
export const DEFAULT_MODEL = 'claude-sonnet-4-6';

// CCW_MCP_SERVER_NAME removed in Plan D — CCW tools migrated to `ccw` CLI.

// Span timeouts (from sdk-runner.mjs)
export const TOOL_SPAN_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

// Model engine type (Spec 9: all routing is Pi)
export const ENGINE_PI = 'pi';

// Orion's documented Claude context-window routing convention: base Claude
// window is 200K; the `[1m]` UI variant requests
// the 1M window via the `context-1m-2025-08-07` beta. This is an Orion
// ROUTING constant, not a models.dev/pi-ai catalog fact — it mirrors
// `CLAUDE_*` in src/lib/models.ts and the Claude-engine constants in
// the pre-Spec-9 Claude engine. Consumed by the orion-anthropic provider
// registration (base descriptors) and the pi-session/pi-query-lifecycle
// wants1M clone + gauge so descriptor, compaction, contextTokens, and
// complete.contextWindow all agree.
export const ORION_ANTHROPIC_BASE_CONTEXT = 200_000;
export const ORION_ANTHROPIC_1M_CONTEXT = 1_000_000;
export const ORION_ANTHROPIC_1M_BETA = 'context-1m-2025-08-07';

// Claude ids allowed to take the `[1m]` context variant. Grounded in the
// pinned pi-ai catalog (verified 2026-07-17): these four ship a 1M
// contextWindow AND compat.forceAdaptiveThinking (so the model-owned
// `anthropic-beta` header the 1M clone sets never clobbers a needed
// interleaved-thinking beta on pi-ai's API-key branch). claude-haiku-4-5-*
// is deliberately ABSENT: bundled 200K, no forceAdaptiveThinking — a [1m]
// request on it must fail closed in the resolver, never silently send
// context-1m to a 200K model. Locked against the installed catalog by
// tests/unit/sidecar/engine/pi-model-registry.spec.ts.
export const ORION_ANTHROPIC_1M_CAPABLE_IDS = Object.freeze(
  new Set([
    'claude-sonnet-4-6',
    'claude-opus-4-8',
    'claude-opus-4-7',
    'claude-opus-4-6',
  ]),
);

// Pi AI providers that are recognized for automatic routing.
// Model strings of the form 'provider/model' are routed to Pi when
// provider is in this set. Explicit 'pi:' prefix also works.
export const PI_PROVIDERS = new Set([
  'openai',
  // ChatGPT-subscription OAuth provider (OpenAI Codex / Responses API).
  'openai-codex',
  'google',
  'anthropic',
  'mistral',
  'groq',
  'cerebras',
  'xai',
  'openrouter',
  'deepseek',
  'minimax',
  'azure-openai-responses',
  'vercel-ai-gateway',
  'ollama',
]);

// =============================================================================
// Background Task Model Preferences (IMPL-006)
// =============================================================================
//
// Per-task model preferences are stored in the user_preferences table (key/value).
// The explicit cron dispatcher resolves cron_default_model PER-DISPATCH
// (executor.mjs executeIsolated → resolveBackgroundModel); if unset, it
// falls back to the default below. If the preferred model fails or its
// credentials are missing, the FALLBACK is used (Claude is the safe-harbor
// since the proxy always has Anthropic auth).
//
// A preference change applies from the next run — no sidecar restart needed.
//
// The ambient model preference keys were removed when the ambient background
// services were retired (WFS-remove-ambient-background-services-2026-05-27).
// Only the explicit-cron default survives.

export const BACKGROUND_MODEL_DEFAULTS = {
  cron_default_model: 'claude-haiku-4-5-20251001',
};

export const BACKGROUND_MODEL_FALLBACKS = {
  cron_default_model: 'claude-sonnet-4-6',
};

// Recognized background-model preference keys (used by resolveBackgroundModel
// for validation / logging).
export const BACKGROUND_MODEL_KEYS = Object.freeze(
  Object.keys(BACKGROUND_MODEL_DEFAULTS),
);

// =============================================================================
// Background Task Intervals (TD-012 / BATCH-E2)
// =============================================================================
//
// Tick intervals + startup delays + retry backoff for cron-service background
// timers. Centralized here so all interval tuning happens in one file. Each
// label maps to one specific call site in cron-service.mjs.

export const BACKGROUND_INTERVALS_MS = Object.freeze({
  // Default tick for setInterval-driven timers (the session-log poll checks
  // every 60s whether "now" matches its target condition).
  defaultTickMs: 60_000,
  // Retry backoff schedule for failed cron jobs (1st-5th consecutive failure
  // → 30s, 1m, 5m, 15m, 1h). Used by the consecutiveErrors backoff branch.
  backoffSchedule: Object.freeze([30_000, 60_000, 300_000, 900_000, 3_600_000]),
});
// Per-stage fallback policy (IMPL-004 — M3 no-silent-fallbacks)
// =============================================================================
//
// resolveBackgroundModel silently falls back to Claude when the primary
// Pi/Gemini path fails for auth or safety-filter reasons. The keys below make
// fallback behaviour EXPLICIT and disablable per stage. After the ambient
// background services were retired
// (WFS-remove-ambient-background-services-2026-05-27) only the explicit-cron
// stage (cron_default) remains.
//
// Two keys per stage:
//   - {stage}_fallback_enabled  ('true' | 'false', default 'true')
//       When 'false', a primary-path failure propagates to the caller instead
//       of being silently retried on Claude.
//   - {stage}_fallback_model    (a model id, default = BACKGROUND_MODEL_FALLBACKS[stage])
//       The model used WHEN fallback fires. An empty/unset value means "use
//       the BACKGROUND_MODEL_FALLBACKS default".
//
// Frontend mirror lives in src/lib/ipc/preferences.ts::PREFERENCE_KEYS.

/**
 * Per-stage *_fallback_enabled boolean preference defaults.
 * String-typed 'true' | 'false' to match the existing user_preferences
 * convention.
 */
export const BACKGROUND_MODEL_FALLBACK_ENABLED_DEFAULTS = Object.freeze({
  cron_default_fallback_enabled: 'true',
});

/**
 * Frozen list of the *_fallback_enabled keys. Iterate over this when wiring
 * a Settings UI row per stage.
 */
export const BACKGROUND_MODEL_FALLBACK_ENABLED_KEYS = Object.freeze(
  Object.keys(BACKGROUND_MODEL_FALLBACK_ENABLED_DEFAULTS),
);

/**
 * Per-stage *_fallback_model preference defaults. Empty/unset preference
 * means "use the BACKGROUND_MODEL_FALLBACKS value above" (preserves the
 * existing fallback target without storing it twice).
 */
export const BACKGROUND_MODEL_FALLBACK_MODEL_DEFAULTS = Object.freeze({
  cron_default_fallback_model: BACKGROUND_MODEL_FALLBACKS.cron_default_model,
});

/**
 * Frozen list of the *_fallback_model keys.
 */
export const BACKGROUND_MODEL_FALLBACK_MODEL_KEYS = Object.freeze(
  Object.keys(BACKGROUND_MODEL_FALLBACK_MODEL_DEFAULTS),
);

/**
 * Map stage prefix (cron_default) → its 3 preference keys. Lets
 * resolveFallbackPolicy and tests reference a single stable shape instead of
 * string-concatenating key names at every call site.
 */
export const BACKGROUND_MODEL_STAGE_KEYS = Object.freeze({
  cron_default: Object.freeze({
    model_key: 'cron_default_model',
    enabled_key: 'cron_default_fallback_enabled',
    fallback_model_key: 'cron_default_fallback_model',
  }),
});

/**
 * Frozen list of stage names (matches BACKGROUND_MODEL_STAGE_KEYS keys).
 */
export const BACKGROUND_MODEL_STAGES = Object.freeze(
  Object.keys(BACKGROUND_MODEL_STAGE_KEYS),
);
