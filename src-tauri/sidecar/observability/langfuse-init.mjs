/**
 * Langfuse Initialization - OTEL TracerProvider + Client setup
 * Extracted from sdk-runner.mjs (TD-009)
 *
 * Tracing: the Pi runtime traces MANUALLY via pi-session.mjs /
 * pi-query-lifecycle.mjs. Spec 9 Task 13 removed the Claude Agent SDK
 * OpenInference auto-instrumentation along with the runtime it patched; this
 * module now only owns the OTEL provider, the Langfuse client, and masking.
 */

import {
  startActiveObservation,
  startObservation,
  propagateAttributes,
  setLangfuseTracerProvider,
  getLangfuseTracerProvider,
  getActiveTraceId,
} from '@langfuse/tracing';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { LangfuseClient } from '@langfuse/client';

import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';

import { log } from '../protocol/emit.mjs';
import { getSampleRate, getFlushConfig } from './langfuse-helpers.mjs';

// Initialize Langfuse before other code runs
let langfuseEnabled = !!(process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY);
let langfuseProcessor = null;
let langfuseTracerProvider = null;
let langfuseClient = null;

// ── Privacy Masking ──
// Three levels of masking:
//   'none' — full traces (dev/local .env keys)
//   'light' — operational data visible, conversation content redacted
//   'full'  — all content redacted (production default when keys come from Worker)
//
// Resolution order (first match wins):
//   1. LANGFUSE_MASK_LEVEL env var (explicit override)
//   2. LANGFUSE_MASK_CONTENT=false → 'none' (backward compat)
//   3. LANGFUSE_MASK_CONTENT=true  → 'full' (backward compat)
//   4. Default: 'none'
const MASK_LEVEL = process.env.LANGFUSE_MASK_LEVEL
  || (process.env.LANGFUSE_MASK_CONTENT === 'true' ? 'full' : 'none');

// ── P0-5 (IMPL-005): Always-scrub layer for OAuth secrets ──
// OAuth tokens, code verifiers, refresh tokens, and client secrets MUST be
// stripped from every trace at every mask level — including 'none' (dev
// traces). The existing maskProductionData function returns input unchanged
// at MASK_LEVEL='none' (line below: `if (MASK_LEVEL === 'none') return data`),
// so by itself it offers no protection for sensitive auth fields in dev mode.
//
// This pre-mask scrub layer runs BEFORE the level check and walks every
// object/array, redacting values whose key matches an entry in
// ALWAYS_SCRUB_KEYS (case-insensitive — HTTP headers may be 'Authorization'
// or 'authorization').
//
// Architecture note: this is a key-allowlist filter, NOT JSONPath. The
// existing masker uses key-allowlist semantics already (SAFE_METADATA_KEYS /
// LIGHT_SAFE_KEYS); ALWAYS_SCRUB_KEYS is the inverse — a key-blocklist that
// fires unconditionally regardless of mask level.
const ALWAYS_SCRUB_KEYS = Object.freeze(new Set([
  'authorization',          // HTTP Authorization header (Bearer ...)
  'access_token',           // OAuth access tokens
  'refresh_token',          // OAuth refresh tokens
  'id_token',               // OpenID Connect ID tokens
  'code',                   // OAuth authorization code (single-use, but still sensitive)
  'code_verifier',          // PKCE code_verifier (RFC 7636 §4.5)
  'client_secret',          // DCR-issued client_secret (when token endpoint not 'none')
]));

/**
 * Recursive walker that redacts any value whose key matches an
 * ALWAYS_SCRUB_KEYS entry, regardless of MASK_LEVEL.
 *
 * Runs BEFORE maskProductionData so that:
 *   - At MASK_LEVEL='none' (dev), OAuth secrets are still redacted even
 *     though the rest of the payload passes through unchanged.
 *   - At MASK_LEVEL='light'/'full', OAuth secrets are redacted before the
 *     level-based redaction runs (defense in depth — same key would be
 *     redacted there too, but this layer guarantees it independent of any
 *     future change to SAFE_METADATA_KEYS / content-key blocklist).
 *
 * Cycle protection: uses a WeakSet to break self-referential structures.
 * Returns input unchanged for primitives (string/number/bool/null/undefined).
 *
 * @param {any} data
 * @returns {any}
 */
function scrubAlwaysSensitive(data) {
  return scrubAlwaysSensitiveImpl(data, new WeakSet());
}

function scrubAlwaysSensitiveImpl(data, seen) {
  if (data === null || data === undefined) return data;
  if (typeof data !== 'object') return data;

  // Cycle guard
  if (seen.has(data)) return data;
  seen.add(data);

  if (Array.isArray(data)) {
    return data.map((item) => scrubAlwaysSensitiveImpl(item, seen));
  }

  const out = {};
  for (const [key, value] of Object.entries(data)) {
    if (ALWAYS_SCRUB_KEYS.has(String(key).toLowerCase())) {
      out[key] = '[REDACTED]';
    } else if (value !== null && typeof value === 'object') {
      out[key] = scrubAlwaysSensitiveImpl(value, seen);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Metadata keys that are safe to pass through unmasked in ALL modes.
 * Everything else gets redacted when masking is enabled.
 */
const SAFE_METADATA_KEYS = new Set([
  // Structural metadata
  'conversationId', 'sdkSessionId', 'model', 'intent', 'turnNumber',
  'environment', 'release', 'nodeVersion', 'platform', 'arch', 'sdkVersion',
  // Usage metrics
  'usage', 'usageDetails', 'costUsd', 'durationMs', 'latencyMs',
  'inputTokens', 'outputTokens', 'totalTokens', 'input', 'output', 'total',
  'promptTokens', 'completionTokens', 'cacheCreationTokens', 'cacheReadTokens',
  // File tracking (counts, not content)
  'filesRead', 'filesWritten', 'filesSummary',
  // Tool metadata
  'toolName', 'toolId', 'isError', 'errorCategory', 'errorCode',
  // Request metadata
  'requestId', 'modelParams', 'temperature', 'maxTokens', 'topP',
  'thinkingEnabled', 'thinkingBudget',
]);

/**
 * Extended safe keys for 'light' masking mode.
 * Adds operational/debugging data on top of SAFE_METADATA_KEYS.
 * Conversation text is still redacted; tool names and error messages are visible.
 */
const LIGHT_SAFE_KEYS = new Set([
  ...SAFE_METADATA_KEYS,
  'toolName', 'name', 'file_path', 'filePath', 'path',
  'errorMessage', 'error', 'isError', 'errorCategory',
  'turnIndex', 'subagentType', 'taskType', 'taskId',
  'description',
]);

/**
 * Mask function for production Langfuse traces.
 *
 * Two-layer pipeline:
 *   1. scrubAlwaysSensitive — strips OAuth tokens / verifiers / secrets at
 *      EVERY mask level (including 'none'). Runs first so that at 'none'
 *      we still redact OAuth fields even though the rest of the payload
 *      passes through.
 *   2. Level-based masker — redacts conversation content at 'light'/'full',
 *      passes through at 'none'.
 *
 * Replaces all conversation content (inputs, outputs, string values)
 * while preserving structural metadata (counts, model, cost, duration).
 *
 * @param {{ data: any }} params - The data to potentially mask
 * @returns {any} Masked data
 */
function maskProductionData({ data }) {
  // P0-5: scrub OAuth secrets at every level, including 'none'.
  const scrubbed = scrubAlwaysSensitive(data);

  if (MASK_LEVEL === 'none') return scrubbed;

  return maskByLevel(scrubbed);
}

/**
 * Internal: legacy level-based masker. Split out so scrubAlwaysSensitive
 * can run unconditionally upstream and still let this function operate
 * on the already-scrubbed payload.
 *
 * @param {any} data
 * @returns {any}
 */
function maskByLevel(data) {
  const safeKeys = MASK_LEVEL === 'light' ? LIGHT_SAFE_KEYS : SAFE_METADATA_KEYS;

  if (data === null || data === undefined) return data;
  if (typeof data === 'number' || typeof data === 'boolean') return data;

  if (typeof data === 'string') {
    // Short strings that look like IDs, model names, or enum values — pass through
    if (data.length <= 100 && /^[a-zA-Z0-9_.:/-]+$/.test(data)) return data;
    return '[REDACTED]';
  }

  if (Array.isArray(data)) {
    // Recurse via maskByLevel (data is already scrubbed once at the top
    // of maskProductionData; second pass would be redundant work).
    return data.map(item => maskByLevel(item));
  }

  if (typeof data === 'object') {
    const masked = {};
    for (const [key, value] of Object.entries(data)) {
      if (safeKeys.has(key)) {
        // Safe key — recurse but allow numeric/boolean leaf values through
        if (typeof value === 'number' || typeof value === 'boolean') {
          masked[key] = value;
        } else if (typeof value === 'object' && value !== null) {
          masked[key] = maskByLevel(value);
        } else if (typeof value === 'string' && value.length <= 100) {
          masked[key] = value; // Short metadata strings (model names, IDs)
        } else {
          masked[key] = '[REDACTED]';
        }
      } else if (key === 'query' || key === 'response' || key === 'prompt' || key === 'text' || key === 'content') {
        // Known content fields — always redact
        masked[key] = '[REDACTED]';
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        // Numeric and boolean values are safe everywhere (counts, flags)
        masked[key] = value;
      } else {
        masked[key] = '[REDACTED]';
      }
    }
    return masked;
  }

  return '[REDACTED]';
}

if (langfuseEnabled) {
  try {
    const processorConfig = {
      publicKey: process.env.LANGFUSE_PUBLIC_KEY,
      secretKey: process.env.LANGFUSE_SECRET_KEY,
      baseUrl: process.env.LANGFUSE_BASE_URL || 'https://us.cloud.langfuse.com',
    };

    // P0-5 (IMPL-005): always attach the mask function so the OAuth
    // scrub layer (scrubAlwaysSensitive) runs at every level — including
    // 'none'. The level-based redaction only fires when MASK_LEVEL is
    // 'light' or 'full' (see maskProductionData → maskByLevel split).
    processorConfig.mask = maskProductionData;
    if (MASK_LEVEL !== 'none') {
      log(`Langfuse content masking ENABLED (level: ${MASK_LEVEL})`);
    } else {
      log('Langfuse content masking at level=none (OAuth secrets still scrubbed)');
    }

    langfuseProcessor = new LangfuseSpanProcessor(processorConfig);

    langfuseTracerProvider = new NodeTracerProvider({
      resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]: 'orion-butler',
        [ATTR_SERVICE_VERSION]: process.env.ORION_VERSION || '0.1.0',
      }),
      spanProcessors: [langfuseProcessor],
    });

    // Register globally to enable AsyncLocalStorageContextManager.
    // Without this, the OTEL API uses NoopContextManager and getActiveSpan()
    // always returns null — propagateAttributes silently drops sessionId,
    // traceName, tags, and userId because it can't find the active span.
    langfuseTracerProvider.register();
    setLangfuseTracerProvider(langfuseTracerProvider);
    log('Langfuse tracing initialized with NodeTracerProvider (registered globally)');

    // Spec 9 Task 13: the Claude Agent SDK auto-instrumentation
    // (the removed @arizeai/openinference-instrumentation-claude-agent-sdk, patching the
    // SDK's query()) is gone with the runtime it wrapped. Pi tracing has
    // always been MANUAL — engine/pi-query-lifecycle.mjs + pi-session.mjs
    // open their own spans via startObservation — so nothing here changes for
    // the surviving engine. The OpenTelemetry/Langfuse provider above is
    // untouched.

    langfuseClient = new LangfuseClient({
      publicKey: process.env.LANGFUSE_PUBLIC_KEY,
      secretKey: process.env.LANGFUSE_SECRET_KEY,
      baseUrl: process.env.LANGFUSE_BASE_URL || 'https://us.cloud.langfuse.com',
    });
    log('Langfuse client initialized');
  } catch (initError) {
    log(`[LANGFUSE-DEGRADED] Initialization failed, tracing disabled: ${initError.message}`);
    langfuseProcessor = null;
    langfuseTracerProvider = null;
    langfuseClient = null;
    langfuseEnabled = false;
  }
} else {
  log('Langfuse tracing disabled (no API keys)');
}

// Sampling configuration
const LANGFUSE_SAMPLE_RATE = getSampleRate();
log(`Langfuse sample rate: ${LANGFUSE_SAMPLE_RATE * 100}%`);

// Batched flushing configuration
const flushConfig = getFlushConfig();

export function isLangfuseEnabled() { return langfuseEnabled; }
export function getLangfuseProcessor() { return langfuseProcessor; }
export function getLangfuseClient() { return langfuseClient; }
export function getLangfuseSampleRate() { return LANGFUSE_SAMPLE_RATE; }
export function getLangfuseFlushConfig() { return flushConfig; }

// Re-export Langfuse functions needed by other modules
export {
  startActiveObservation,
  startObservation,
  propagateAttributes,
  getActiveTraceId,
};

export { maskProductionData as _maskProductionData }; // Exported for testing only
export { scrubAlwaysSensitive as _scrubAlwaysSensitive }; // P0-5: exported for testing only
export { ALWAYS_SCRUB_KEYS as _ALWAYS_SCRUB_KEYS }; // P0-5: exported for testing only
export function getMaskLevel() { return MASK_LEVEL; } // Exported for testing only
