/**
 * preferences.mjs — Helpers for reading user_preferences (IMPL-006)
 *
 * The user_preferences table is a simple key/value store maintained by Rust
 * (commands/permission.rs: get_preference / set_preference). Background
 * services read their model preference at constructor time; if unset, they
 * fall back to BACKGROUND_MODEL_DEFAULTS.
 *
 * Live refresh is v2 — changing a preference requires sidecar restart in v1.
 */

import {
  BACKGROUND_MODEL_DEFAULTS,
  BACKGROUND_MODEL_FALLBACK_ENABLED_DEFAULTS,
  BACKGROUND_MODEL_FALLBACK_MODEL_DEFAULTS,
  BACKGROUND_MODEL_KEYS,
  BACKGROUND_MODEL_STAGE_KEYS,
} from '../config/constants.mjs';

/**
 * Tolerant model-id validator. Accepts:
 *   - Pi-style provider/model         (e.g. "google/gemini-2.5-flash", "openai/gpt-5")
 *   - Pi-explicit prefix              (e.g. "pi:openai/gpt-5")
 *   - Anthropic Claude ids            (e.g. "claude-sonnet-4-6", "claude-haiku-4-5-20251001")
 *
 * Rejects garbage strings (whitespace-only, control chars, obviously malformed
 * tokens) so a typo doesn't silently route to a non-existent model.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isKnownModel(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.length > 200) return false;
  // Disallow whitespace and control chars within the id
  if (/[\s\u0000-\u001F\u007F]/.test(trimmed)) return false;

  // Pi explicit prefix
  if (trimmed.startsWith('pi:')) {
    const rest = trimmed.slice(3);
    return /^[a-z0-9._-]+\/[A-Za-z0-9._:-]+$/.test(rest);
  }
  // Anthropic Claude ids (e.g. claude-sonnet-4-6, claude-haiku-4-5-20251001)
  if (trimmed.startsWith('claude-')) {
    return /^claude-[A-Za-z0-9._-]+$/.test(trimmed);
  }
  // Generic provider/model
  return /^[a-z0-9._-]+\/[A-Za-z0-9._:-]+$/.test(trimmed);
}

/**
 * Resolve a background-task model from user_preferences with safe defaults.
 *
 * Read order:
 *   1. user_preferences[key] if set AND passes isKnownModel
 *   2. BACKGROUND_MODEL_DEFAULTS[key]
 *
 * If the row exists but the value is invalid (e.g. 'garbage/model' typed
 * directly into the DB), a warn is logged and the default is used.
 *
 * @param {object|null|undefined} db   - DatabaseSync instance (or null in tests)
 * @param {string} key                  - One of BACKGROUND_MODEL_KEYS
 * @param {object} [opts]
 * @param {function} [opts.log]         - Optional logger; defaults to console.warn
 * @returns {string} A model id (never null/undefined)
 */
export function resolveBackgroundModel(db, key, opts = {}) {
  const log = opts.log || ((msg) => {
    try { process.stderr.write(`[preferences] ${msg}\n`); } catch { /* ignore */ }
  });

  const fallback = BACKGROUND_MODEL_DEFAULTS[key];
  if (fallback === undefined) {
    log(`resolveBackgroundModel: unknown key "${key}" — returning empty string`);
    return '';
  }

  if (!db || typeof db.prepare !== 'function') {
    return fallback;
  }

  let row = null;
  try {
    row = db
      .prepare('SELECT value FROM user_preferences WHERE key = ?')
      .get(key);
  } catch (err) {
    log(`resolveBackgroundModel: DB read failed for "${key}": ${String(err)}; using default`);
    return fallback;
  }

  const value = row?.value;
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  if (!isKnownModel(value)) {
    log(`resolveBackgroundModel: invalid value "${String(value).slice(0, 80)}" for "${key}"; using default ${fallback}`);
    return fallback;
  }
  return value;
}

/**
 * Live-refresh counter-pattern to resolveBackgroundModel (IMPL-006, D-4).
 *
 * resolveBackgroundModel is read ONCE at constructor time — changing a model
 * preference requires a sidecar restart. resolveBackgroundModelLive performs a
 * fresh DB SELECT on every call so a Settings → Background Tasks ModelPicker
 * change takes effect on the next cycle/run with no restart. The SELECT is a
 * single keyed lookup on the unique-indexed user_preferences.key column —
 * sub-millisecond, negligible against an LLM-driven cycle.
 *
 * Three-tier fallback:
 *   1. user_preferences[stageKey] if set AND passes isKnownModel
 *   2. BACKGROUND_MODEL_DEFAULTS[stageKey]
 *   3. opts.fallback (the caller's constructor-cached value) — used when the
 *      DB is null or the SELECT throws (transient SQLite lock); preserves
 *      robustness so a DB hiccup can't strand a consumer with no model.
 *   4. null — only if all three above are unavailable.
 *
 * @param {object|null|undefined} db   - DatabaseSync instance (or null in tests)
 * @param {string} stageKey            - One of BACKGROUND_MODEL_KEYS
 * @param {object} [opts]
 * @param {string} [opts.fallback]     - Constructor-cached value (tier 3)
 * @param {function} [opts.log]        - Optional logger; defaults to stderr
 * @returns {string|null} A model id, or null if no tier resolved
 */
export function resolveBackgroundModelLive(db, stageKey, opts = {}) {
  const log = opts.log || ((msg) => {
    try { process.stderr.write(`[preferences] ${msg}\n`); } catch { /* ignore */ }
  });

  const defaultModel = BACKGROUND_MODEL_DEFAULTS[stageKey];
  const ctorFallback = opts.fallback;

  if (!db || typeof db.prepare !== 'function') {
    return defaultModel ?? ctorFallback ?? null;
  }

  let row = null;
  try {
    row = db
      .prepare('SELECT value FROM user_preferences WHERE key = ?')
      .get(stageKey);
  } catch (err) {
    log(`resolveBackgroundModelLive: DB read failed for "${stageKey}": ${String(err)}; using fallback`);
    return ctorFallback ?? defaultModel ?? null;
  }

  const value = row?.value;
  if (value === undefined || value === null || value === '') {
    return defaultModel ?? ctorFallback ?? null;
  }
  if (!isKnownModel(value)) {
    log(`resolveBackgroundModelLive: invalid value "${String(value).slice(0, 80)}" for "${stageKey}"; using default`);
    return defaultModel ?? ctorFallback ?? null;
  }
  return value;
}

/**
 * Convenience setter (intended for tests / migration scripts).
 * Production code should use the Rust set_preference command.
 *
 * @param {object} db
 * @param {string} key
 * @param {string} value
 */
export function setBackgroundModel(db, key, value) {
  if (!BACKGROUND_MODEL_KEYS.includes(key)) {
    throw new Error(`setBackgroundModel: unknown key "${key}"`);
  }
  db.prepare(
    `INSERT INTO user_preferences (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
  ).run(key, value);
}

// =============================================================================
// Per-stage fallback policy (IMPL-004 — M3 no-silent-fallbacks)
// =============================================================================
//
// resolveFallbackPolicy(db, stage) is the canonical reader for the 10 keys
// added in IMPL-004. Each ambient/cron stage (heartbeat / enrichment /
// consolidation / dream / cron_default) gets a pair of preferences:
//
//   {stage}_fallback_enabled   ('true' | 'false', default 'true')
//   {stage}_fallback_model     (a model id, default = BACKGROUND_MODEL_FALLBACKS[stage_model])
//
// Callers use the returned `fallbackEnabled` to decide whether to retry on
// failure, and `fallbackModel` to select which model to retry with. When
// `fallbackEnabled === false`, the caller MUST propagate the original error
// instead of silently retrying — that's the entire point of M3.

/**
 * Read a single fallback-enabled boolean preference. Mirrors
 * resolveFeatureFlag's interpretation: 'true' (case-insensitive trim) → true,
 * everything else → false.
 *
 * @param {object|null|undefined} db
 * @param {string} key   - one of BACKGROUND_MODEL_FALLBACK_ENABLED_KEYS
 * @param {string} defaultValue   - 'true' | 'false'
 * @param {(msg: string) => void} log
 * @returns {boolean}
 */
function readBooleanPref(db, key, defaultValue, log) {
  const interpret = (raw) =>
    typeof raw === 'string' && raw.trim().toLowerCase() === 'true';

  if (!db || typeof db.prepare !== 'function') {
    return interpret(defaultValue);
  }

  let row = null;
  try {
    row = db
      .prepare('SELECT value FROM user_preferences WHERE key = ?')
      .get(key);
  } catch (err) {
    log(
      `resolveFallbackPolicy: DB read failed for "${key}": ${String(err)}; using default ${defaultValue}`,
    );
    return interpret(defaultValue);
  }

  const value = row?.value;
  if (value === undefined || value === null || value === '') {
    return interpret(defaultValue);
  }
  return interpret(value);
}

/**
 * Read a single fallback-model string preference. Returns the validated
 * preference value, the provided defaultModel, or '' if both are invalid.
 *
 * @param {object|null|undefined} db
 * @param {string} key   - one of BACKGROUND_MODEL_FALLBACK_MODEL_KEYS
 * @param {string} defaultModel
 * @param {(msg: string) => void} log
 * @returns {string}
 */
function readModelPref(db, key, defaultModel, log) {
  if (!db || typeof db.prepare !== 'function') {
    return defaultModel;
  }
  let row = null;
  try {
    row = db
      .prepare('SELECT value FROM user_preferences WHERE key = ?')
      .get(key);
  } catch (err) {
    log(
      `resolveFallbackPolicy: DB read failed for "${key}": ${String(err)}; using default ${defaultModel}`,
    );
    return defaultModel;
  }
  const value = row?.value;
  if (value === undefined || value === null || value === '') {
    return defaultModel;
  }
  if (!isKnownModel(value)) {
    log(
      `resolveFallbackPolicy: invalid value "${String(value).slice(0, 80)}" for "${key}"; using default ${defaultModel}`,
    );
    return defaultModel;
  }
  return value;
}

/**
 * Resolve the fallback policy for a single stage.
 *
 * Reads two preferences:
 *   - {stage}_fallback_enabled (default 'true')   → fallbackEnabled boolean
 *   - {stage}_fallback_model   (default = BACKGROUND_MODEL_FALLBACKS[stage_model])
 *                                                → fallbackModel string
 *
 * The defaults preserve current behaviour (backwards-compat per C3): existing
 * users who never set these keys get fallback enabled with the same fallback
 * model they had before IMPL-004.
 *
 * Callers (e.g. heartbeat.mjs::runHeartbeatWithFallback) MUST honor the
 * `fallbackEnabled === false` path by propagating the original primary-path
 * error. That is the M3 contract — no silent fallbacks.
 *
 * @param {object|null|undefined} db   - DatabaseSync instance (or null in tests)
 * @param {string} stage   - One of BACKGROUND_MODEL_STAGES (e.g. 'heartbeat')
 * @param {object} [opts]
 * @param {function} [opts.log]   - Optional logger; defaults to stderr
 * @returns {{fallbackEnabled: boolean, fallbackModel: string, enabledKey: string, modelKey: string}}
 */
export function resolveFallbackPolicy(db, stage, opts = {}) {
  const log = opts.log || ((msg) => {
    try { process.stderr.write(`[preferences] ${msg}\n`); } catch { /* ignore */ }
  });

  const stageKeys = BACKGROUND_MODEL_STAGE_KEYS[stage];
  if (!stageKeys) {
    log(`resolveFallbackPolicy: unknown stage "${stage}" — returning {fallbackEnabled:false, fallbackModel:''}`);
    return {
      fallbackEnabled: false,
      fallbackModel: '',
      enabledKey: '',
      modelKey: '',
    };
  }

  const enabledKey = stageKeys.enabled_key;
  const modelKey = stageKeys.fallback_model_key;
  const enabledDefault = BACKGROUND_MODEL_FALLBACK_ENABLED_DEFAULTS[enabledKey];
  const modelDefault = BACKGROUND_MODEL_FALLBACK_MODEL_DEFAULTS[modelKey];

  const fallbackEnabled = readBooleanPref(db, enabledKey, enabledDefault, log);
  const fallbackModel = readModelPref(db, modelKey, modelDefault, log);

  return { fallbackEnabled, fallbackModel, enabledKey, modelKey };
}

// =============================================================================
// Feature flags
//
// Boolean preferences stored as the literal strings 'true' / 'false' in
// user_preferences.value (matches the existing string-typed convention).
//
// The ambient-service feature flags (feature_vault_observer_enabled,
// feature_enrichment_pipeline_enabled, feature_consolidation_engine_enabled,
// feature_dream_telemetry_enabled, feature_graph_backfill_telemetry_enabled)
// were removed by WFS-remove-ambient-background-services-2026-05-27 (IMPL-007):
// the modules they gated (vault-observer / enrichment-pipeline /
// consolidation-engine / dream-consolidator / graph-backfill) were deleted in
// IMPL-002/IMPL-005, leaving the flags as dangling references with zero runtime
// consumers. The `resolveFeatureFlag` helper + `FEATURE_FLAG_KEYS` machinery is
// retained (generic infra) so future feature flags can register here.
// =============================================================================

/**
 * Known feature-flag preference keys + their default values (string-typed
 * 'true' | 'false' to match the existing convention).
 *
 * Add a new entry here whenever introducing a feature flag that the sidecar
 * needs to read. Frontend callers should mirror the key into
 * `src/lib/ipc/preferences.ts::PREFERENCE_KEYS`.
 */
export const FEATURE_FLAG_DEFAULTS = Object.freeze({
  // No feature flags currently registered. The ambient-service flags were
  // removed with their gated modules (WFS-remove-ambient-background-services-
  // 2026-05-27, IMPL-007). Add new boolean feature flags here as
  // `<key>: 'true' | 'false'` and mirror them into
  // src/lib/ipc/preferences.ts::PREFERENCE_KEYS.
});

export const FEATURE_FLAG_KEYS = Object.freeze(
  Object.keys(FEATURE_FLAG_DEFAULTS),
);

/**
 * Resolve a boolean feature flag from user_preferences with a safe default.
 *
 * Read order:
 *   1. user_preferences[key] if set — interpreted as 'true' → true,
 *      anything else → false (matches existing dream_enabled / heartbeat
 *      string-bool convention).
 *   2. FEATURE_FLAG_DEFAULTS[key] interpreted the same way.
 *
 * The DB read failure path returns the default — fail-soft so a transient
 * SQLite lock can't prevent the sidecar from booting.
 *
 * @param {object|null|undefined} db   - DatabaseSync instance (or null in tests)
 * @param {string} key                  - One of FEATURE_FLAG_KEYS
 * @param {object} [opts]
 * @param {function} [opts.log]         - Optional logger; defaults to stderr
 * @returns {boolean}
 */
export function resolveFeatureFlag(db, key, opts = {}) {
  const log = opts.log || ((msg) => {
    try { process.stderr.write(`[preferences] ${msg}\n`); } catch { /* ignore */ }
  });

  const defaultValue = FEATURE_FLAG_DEFAULTS[key];
  if (defaultValue === undefined) {
    log(`resolveFeatureFlag: unknown key "${key}" — returning false`);
    return false;
  }

  const interpret = (raw) =>
    typeof raw === 'string' && raw.trim().toLowerCase() === 'true';

  if (!db || typeof db.prepare !== 'function') {
    return interpret(defaultValue);
  }

  let row = null;
  try {
    row = db
      .prepare('SELECT value FROM user_preferences WHERE key = ?')
      .get(key);
  } catch (err) {
    log(
      `resolveFeatureFlag: DB read failed for "${key}": ${String(err)}; using default ${defaultValue}`,
    );
    return interpret(defaultValue);
  }

  const value = row?.value;
  if (value === undefined || value === null || value === '') {
    return interpret(defaultValue);
  }
  return interpret(value);
}

/**
 * Validate an IANA timezone name (e.g. "America/Chicago").
 *
 * Intl.DateTimeFormat throws a RangeError for unknown zone names, which makes
 * it a zero-dependency validator — the same Intl machinery croner uses to
 * evaluate cron expressions in a zone.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidTimezone(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 100) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the user's timezone preference (Settings → Account).
 *
 * Live read (resolveBackgroundModelLive pattern): a fresh single-key SELECT on
 * every call, so a Settings change takes effect on the next schedule
 * computation with no sidecar restart. Rows persisted BEFORE the change
 * refresh at each job's next run, on job edit, or at boot recompute
 * (cron-service start()).
 *
 * Returns null when the preference is unset or invalid — callers keep their
 * existing fallback (computeNextRunAt falls back to UTC, preserving the
 * pre-preference behavior for users who never set a timezone).
 *
 * @param {object|null|undefined} db - DatabaseSync instance (or null in tests)
 * @param {object} [opts]
 * @param {function} [opts.log]       - Optional logger; defaults to stderr
 * @returns {string|null} An IANA timezone name, or null
 */
export function resolveUserTimezone(db, opts = {}) {
  const log = opts.log || ((msg) => {
    try { process.stderr.write(`[preferences] ${msg}\n`); } catch { /* ignore */ }
  });

  if (!db || typeof db.prepare !== 'function') {
    return null;
  }

  let row = null;
  try {
    row = db
      .prepare('SELECT value FROM user_preferences WHERE key = ?')
      .get('timezone');
  } catch (err) {
    log(`resolveUserTimezone: DB read failed: ${String(err)}; using null`);
    return null;
  }

  const value = row?.value;
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (!isValidTimezone(value)) {
    log(`resolveUserTimezone: invalid timezone "${String(value).slice(0, 80)}"; using null`);
    return null;
  }
  return value.trim();
}
