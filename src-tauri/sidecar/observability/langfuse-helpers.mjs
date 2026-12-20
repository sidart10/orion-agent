/**
 * Langfuse Helper Functions
 *
 * Minimal implementation to pass TDD tests.
 */

import os from "os";
import { readFileSync } from "fs";
import { join, dirname, basename } from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { loadFullSystemPrompt, loadToolsDoc } from "../prompts/loader.mjs";

// Resolve prompts directory relative to this file's location
// langfuse-helpers.mjs is at src-tauri/sidecar/observability/langfuse-helpers.mjs
// prompts/ is at prompts/ (project root)
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROMPTS_DIR = join(__dirname, "..", "..", "..", "prompts");

// ============================================================================
// Intent Classification
// ============================================================================

const INTENT_PATTERNS = {
  debugging: [
    /\bfix\b/i,
    /\berror\b/i,
    /\bfailing\b/i,
    /\bdebug\b/i,
    /\btroubleshoot\b/i,
    /\bwent wrong\b/i,
    /\bcrash\b/i,
  ],
  code_generation: [
    /\bcreate\b/i,
    /\bwrite\b/i,
    /\bimplement\b/i,
    /\badd\b.*\b(new|endpoint|feature)\b/i,
    /\bgenerate\b/i,
  ],
  question_answering: [
    /\bwhat is\b/i,
    /\bhow does\b/i,
    /\bexplain\b/i,
    /\bwhy should\b/i,
    /\bcan you tell me\b/i,
  ],
  refactoring: [
    /\brefactor\b/i,
    /\bimprove\b/i,
    /\boptimize\b/i,
    /\bclean up\b/i,
    /\bsimplify\b/i,
  ],
};

export function classifyIntent(prompt) {
  if (!prompt) return "general";

  const lower = prompt.toLowerCase();

  // Check each intent in priority order
  for (const [intent, patterns] of Object.entries(INTENT_PATTERNS)) {
    for (const pattern of patterns) {
      if (pattern.test(lower)) {
        return intent;
      }
    }
  }

  return "general";
}

// ============================================================================
// Turn Tracking
// ============================================================================

const turnCounters = new Map();

export function getAndIncrementTurn(sessionId) {
  const key = String(sessionId ?? "");
  const current = turnCounters.get(key) || 0;
  const next = current + 1;
  turnCounters.set(key, next);
  return next;
}

export function getTurnCount(sessionId) {
  const key = String(sessionId ?? "");
  return turnCounters.get(key) || 0;
}

export function resetTurnCounter(sessionId) {
  if (sessionId === undefined) {
    turnCounters.clear();
  } else {
    turnCounters.delete(String(sessionId));
  }
}

// ============================================================================
// Files Touched Tracking
// ============================================================================

let filesRead = new Set();
let filesWritten = new Set();

export function extractFilePath(toolName, input) {
  if (!input || typeof input !== "object") return null;

  // file_path for Read, Write, Edit
  if ("file_path" in input) {
    return input.file_path;
  }

  // path for Glob, Grep
  if (toolName === "Glob" || toolName === "Grep") {
    if ("path" in input) {
      return input.path;
    }
  }

  return null;
}

export function trackFileTouched(path, mode) {
  if (mode === "read") {
    filesRead.add(path);
  } else if (mode === "write") {
    filesWritten.add(path);
  }
}

export function getFilesTouched() {
  return {
    read: [...filesRead],
    write: [...filesWritten],
  };
}

export function resetFilesTracking() {
  filesRead = new Set();
  filesWritten = new Set();
}

// ============================================================================
// Model Switch Tracking
// ============================================================================

let modelSwitches = [];

/**
 * Record a model switch event for Langfuse trace metadata.
 * @param {{ fromProvider: string|null, fromModel: string|null, toProvider: string, toModel: string, source: string }} entry
 */
export function trackModelSwitch({
  fromProvider,
  fromModel,
  toProvider,
  toModel,
  source,
}) {
  modelSwitches.push({
    timestamp: new Date().toISOString(),
    fromProvider: fromProvider || null,
    fromModel: fromModel || null,
    toProvider,
    toModel,
    source,
  });
}

/**
 * Get all model switches accumulated during the current query.
 * @returns {Array<{ timestamp: string, fromProvider: string|null, fromModel: string|null, toProvider: string, toModel: string, source: string }>}
 */
export function getModelSwitches() {
  return modelSwitches;
}

/**
 * Reset model switch tracking. Call at query start to prevent cross-query leaks.
 */
export function resetModelSwitchTracking() {
  modelSwitches = [];
}

export function getFilesTouchedSummary() {
  const readCount = filesRead.size;
  const writeCount = filesWritten.size;

  if (readCount === 0 && writeCount === 0) {
    return "0 files touched";
  }

  const parts = [];

  if (readCount > 0) {
    const fileWord = readCount === 1 ? "file" : "files";
    parts.push(`${readCount} ${fileWord} read`);
  }

  if (writeCount > 0) {
    const fileWord = writeCount === 1 ? "file" : "files";
    parts.push(`${writeCount} ${fileWord} written`);
  }

  let summary = parts.join(", ");

  // Full mask mode: only counts, no filenames (production privacy)
  const maskLevel = process.env.LANGFUSE_MASK_LEVEL || "none";
  if (maskLevel === "full") {
    return summary;
  }

  // Light/none mask: include basenames for small counts
  const totalCount = readCount + writeCount;
  if (totalCount <= 5) {
    const allFiles = [
      ...[...filesRead].map((f) => basename(f)),
      ...[...filesWritten].map((f) => basename(f)),
    ];
    summary += ": " + allFiles.join(", ");
  } else if (totalCount > 10) {
    summary += " ...";
  }

  return summary;
}

// ============================================================================
// Error Categorization
// ============================================================================

const ERROR_CATEGORIES = {
  api_error: ["API_ERROR", "ANTHROPIC_ERROR", "INVALID_REQUEST", "OVERLOADED"],
  rate_limit: ["RATE_LIMIT", "RATE_LIMITED", "TOO_MANY_REQUESTS", "HTTP_429"],
  auth_error: [
    "AUTH_ERROR",
    "INVALID_API_KEY",
    "UNAUTHORIZED",
    "PERMISSION_DENIED",
    "HTTP_401",
    "HTTP_403",
  ],
  timeout: ["TIMEOUT", "REQUEST_TIMEOUT", "ETIMEDOUT", "DEADLINE_EXCEEDED"],
  validation_error: [
    "VALIDATION_ERROR",
    "INVALID_INPUT",
    "SCHEMA_ERROR",
    "HTTP_400",
  ],
  tool_error: [
    "TOOL_ERROR",
    "TOOL_EXECUTION_ERROR",
    "TOOL_NOT_FOUND",
    "ENOENT",
    "EACCES",
  ],
  network_error: [
    "NETWORK_ERROR",
    "ECONNREFUSED",
    "ENOTFOUND",
    "ECONNRESET",
    "CONNECTION_CLOSED",
  ],
  internal_error: [
    "INTERNAL_ERROR",
    "SDK_ERROR",
    "HTTP_500",
    "HTTP_502",
    "HTTP_503",
  ],
};

export function categorizeError(code) {
  if (!code) return "unknown";

  for (const [category, codes] of Object.entries(ERROR_CATEGORIES)) {
    if (codes.includes(code)) {
      return category;
    }
  }

  return "unknown";
}

export function getErrorMetadata(error) {
  if (typeof error === "string") {
    return {
      message: error,
      category: "unknown",
    };
  }

  if (!error || typeof error !== "object") {
    return {
      message: String(error),
      category: "unknown",
    };
  }

  const code = error.code;
  const category = categorizeError(code);

  return {
    category,
    code,
    message: error.message,
    name: error.name,
    status: error.status,
    stack: error.stack,
  };
}

const RETRYABLE_CATEGORIES = [
  "rate_limit",
  "timeout",
  "network_error",
  "internal_error",
];
const RETRYABLE_CODES = ["OVERLOADED"];

export function isRetryableError(code) {
  if (RETRYABLE_CODES.includes(code)) return true;

  const category = categorizeError(code);
  return RETRYABLE_CATEGORIES.includes(category);
}

// ============================================================================
// Environment Tracking
// ============================================================================

let cachedEnvironmentMetadata = null;

export function getNodeVersion() {
  return process.version;
}

// IMPL-4: Returns Pi SDK version instead of Claude SDK version.
export function getSDKVersion() {
  try {
    const esmRequire = createRequire(import.meta.url);
    const pkgPath = esmRequire.resolve(
      "@earendil-works/pi-coding-agent/package.json",
    );
    const piPkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
    return `pi-${piPkg.version}`;
  } catch {
    return null;
  }
}

export function getPlatformInfo() {
  const platform = process.platform;
  let osName;

  if (platform === "darwin") {
    osName = "macOS";
  } else if (platform === "win32") {
    osName = "Windows";
  } else if (platform === "linux") {
    osName = "Linux";
  } else {
    osName = platform;
  }

  return {
    platform,
    arch: process.arch,
    release: os.release(),
    osName,
    pid: process.pid,
  };
}

export function getEnvironmentMetadata() {
  if (cachedEnvironmentMetadata) {
    return cachedEnvironmentMetadata;
  }

  cachedEnvironmentMetadata = {
    nodeVersion: getNodeVersion(),
    platform: process.platform,
    arch: process.arch,
    sdkVersion: getSDKVersion(),
  };

  return cachedEnvironmentMetadata;
}

export function getReleaseInfo() {
  const version =
    process.env.ORION_VERSION || process.env.npm_package_version || "unknown";
  const commit = process.env.ORION_COMMIT;
  const environment = process.env.NODE_ENV || "development";

  let formatted = `orion-butler@${version}`;
  if (commit) {
    formatted += `+${commit}`;
  }

  return {
    version,
    commit,
    environment,
    formatted,
  };
}

// ============================================================================
// API Turn Tracking
// ============================================================================

/**
 * Create a per-query tracker for API turn generation spans.
 * Each SDK query can have multiple API turns (tool use → response cycles).
 * This tracker creates Langfuse generation spans for each turn.
 *
 * @returns {object} Mutable tracker state (scoped per query for GC)
 */
export function createApiTurnTracker() {
  return {
    turnIndex: 0,
    currentTurnSpan: null,
    currentTurnStartTime: null,
    currentTurnInputTokens: 0,
    currentTurnCacheCreation: 0,
    currentTurnCacheRead: 0,
  };
}

// ============================================================================
// IMPL-010: Delegation Span (spawn_session tracing)
// ============================================================================

/**
 * Wrap a session-spawn function in a Langfuse `span` observation tagged with
 * `delegation: true`. Used by both the MCP `spawn_session` tool handler and
 * the `orion session spawn` CLI subcommand so every spawn — agent-initiated
 * or human-initiated — shows up in Langfuse with the same shape.
 *
 * Span name: `spawn-session`
 * Type:      `span` (NOT `agent`; that type is reserved for chat-query roots).
 *
 * Span attributes:
 *   input.parentSessionId — caller session ID (or null/`'cli:<id>'` for CLI)
 *   input.agentId         — which agent will run in the spawned session
 *   input.prompt          — first user message, truncated to first 200 chars
 *   metadata.delegation   — always true (this is the search-key in Langfuse)
 *   metadata.spawnedSessionId — populated on success, post-execution
 *
 * The helper is best-effort: if `startObservation` is missing or throws,
 * `fn()` still runs and its return value (or thrown error) propagates to
 * the caller untouched. Tracing failures must not break the spawn flow.
 *
 * @param {object} args
 * @param {string|null} args.parentSessionId  Caller session ID (null for CLI without one)
 * @param {string} args.agentId               Agent to spawn (e.g. 'email-drafter')
 * @param {string} args.prompt                First user message (truncated for trace input)
 * @param {Function|null} [args.startObservation]  startObservation factory; falls back
 *                                                  to the lazy import from langfuse-init.mjs
 * @param {boolean} [args.langfuseEnabled]    Skip span creation when false. Defaults to
 *                                            checking the LANGFUSE keys directly so the
 *                                            CLI path (no deps wiring) still gets traces.
 * @param {Function} fn                       Async function that performs the spawn.
 *                                            Must return `{ sessionId, conversationId, ... }`
 *                                            or throw.
 * @returns {Promise<any>}                    Whatever fn() returned.
 */
export async function withDelegationSpan(args, fn) {
  if (typeof fn !== "function") {
    throw new TypeError("withDelegationSpan: fn must be a function");
  }

  const {
    parentSessionId = null,
    agentId = null,
    prompt = "",
    startObservation = null,
    langfuseEnabled,
  } = args || {};

  // Resolve enabled state once. If caller didn't pass it, fall back to env keys.
  const enabled =
    typeof langfuseEnabled === "boolean"
      ? langfuseEnabled
      : !!(process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY);

  // Resolve startObservation. Prefer caller-provided (DI / test seam).
  let startObs =
    typeof startObservation === "function" ? startObservation : null;
  if (!startObs && enabled) {
    try {
      const mod = await import("./langfuse-init.mjs");
      startObs = mod.startObservation;
    } catch {
      startObs = null;
    }
  }

  // Bail-out path: no tracer, just run the fn.
  if (!enabled || typeof startObs !== "function") {
    return fn();
  }

  // Truncate prompt input to keep span payload bounded (PLAN §3.4 + rule).
  const truncatedPrompt =
    typeof prompt === "string"
      ? prompt.slice(0, 200)
      : String(prompt ?? "").slice(0, 200);

  let span = null;
  try {
    span = startObs(
      "spawn-session",
      {
        input: {
          parentSessionId,
          agentId,
          prompt: truncatedPrompt,
        },
        metadata: {
          delegation: true,
          parentSessionId,
          agentId,
          // spawnedSessionId is filled in post-fn (we don't have it yet)
        },
      },
      { asType: "span" },
    );
  } catch {
    // Span creation failed — proceed without a span rather than failing spawn.
    span = null;
  }

  const startedAt = Date.now();
  try {
    const result = await fn();

    // Best-effort: attach the spawned session id to the span output.
    if (span) {
      try {
        const spawnedSessionId = result?.sessionId ?? null;
        const conversationId = result?.conversationId ?? null;
        span.update({
          output: { spawnedSessionId, conversationId },
          metadata: {
            delegation: true,
            parentSessionId,
            agentId,
            spawnedSessionId,
            durationMs: Date.now() - startedAt,
          },
        });
      } catch {
        /* ignore tracing errors */
      }
    }
    return result;
  } catch (err) {
    if (span) {
      try {
        span.update({
          level: "ERROR",
          output: { error: err?.message || String(err) },
          metadata: {
            delegation: true,
            parentSessionId,
            agentId,
            durationMs: Date.now() - startedAt,
            errorMessage: err?.message || String(err),
          },
        });
      } catch {
        /* ignore tracing errors */
      }
    }
    throw err;
  } finally {
    if (span) {
      try {
        span.end();
      } catch {
        /* ignore tracing errors */
      }
    }
  }
}

// ============================================================================
// Generation Tracking
// ============================================================================

export function extractTokenUsage(response) {
  if (!response || !response.usage) {
    return {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    };
  }

  const usage = response.usage;

  const promptTokens = usage.input_tokens || usage.inputTokens || 0;
  const completionTokens = usage.output_tokens || usage.outputTokens || 0;
  const cacheCreationTokens = usage.cache_creation_input_tokens || 0;
  const cacheReadTokens = usage.cache_read_input_tokens || 0;

  const result = {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
  };

  if (cacheCreationTokens) {
    result.cacheCreationTokens = cacheCreationTokens;
  }
  if (cacheReadTokens) {
    result.cacheReadTokens = cacheReadTokens;
  }

  return result;
}

// Pricing per million tokens (as of 2026)
const MODEL_PRICING = {
  "claude-sonnet-4-20250514": { input: 3, output: 15 },
  "claude-opus-4-5-20251101": { input: 15, output: 75 },
  "claude-opus-4-6-20250514": { input: 15, output: 75 },
  "claude-3-5-haiku-20241022": { input: 0.8, output: 4 },
  "claude-haiku-4-5-20251001": { input: 0.8, output: 4 },
};

export function calculateCost(model, usage) {
  const pricing = MODEL_PRICING[model];
  if (!pricing) {
    if (model)
      console.warn(`[LANGFUSE] Unknown model for cost calculation: ${model}`);
    return 0;
  }

  const {
    promptTokens = 0,
    completionTokens = 0,
    cacheReadTokens = 0,
    cacheCreationTokens = 0,
  } = usage;

  // Calculate non-cached, non-creation input tokens
  const regularInputTokens = Math.max(
    0,
    promptTokens - cacheReadTokens - cacheCreationTokens,
  );

  // Cache read is 90% cheaper (10% of input price)
  const cacheReadDiscount = 0.1;
  // Cache creation is 25% MORE expensive (125% of input price)
  const cacheCreationMultiplier = 1.25;

  const inputCost = (regularInputTokens * pricing.input) / 1_000_000;
  const cachedReadCost =
    (cacheReadTokens * pricing.input * cacheReadDiscount) / 1_000_000;
  const cachedCreationCost =
    (cacheCreationTokens * pricing.input * cacheCreationMultiplier) / 1_000_000;
  const outputCost = (completionTokens * pricing.output) / 1_000_000;

  return inputCost + cachedReadCost + cachedCreationCost + outputCost;
}

const SENSITIVE_FIELDS = [
  "apiKey",
  "password",
  "token",
  "secret",
  "authorization",
];
const MAX_STRING_LENGTH = 5000;

export function sanitizeResultData(data, seen = new WeakSet()) {
  if (data === null || data === undefined) {
    return data;
  }

  if (typeof data === "string") {
    // Check for base64 data
    if (
      data.startsWith("data:") &&
      data.includes(";base64,") &&
      data.length > 1000
    ) {
      return "[base64 data truncated]";
    }

    // Truncate very long strings
    if (data.length > MAX_STRING_LENGTH) {
      return data.slice(0, MAX_STRING_LENGTH) + "...[truncated]";
    }

    return data;
  }

  if (typeof data !== "object") {
    return data;
  }

  // Handle circular references
  if (seen.has(data)) {
    return "[circular reference]";
  }
  seen.add(data);

  if (Array.isArray(data)) {
    return data.map((item) => sanitizeResultData(item, seen));
  }

  const result = {};
  for (const [key, value] of Object.entries(data)) {
    // Redact sensitive fields
    if (
      SENSITIVE_FIELDS.some((f) => key.toLowerCase().includes(f.toLowerCase()))
    ) {
      result[key] = "[redacted]";
    } else {
      result[key] = sanitizeResultData(value, seen);
    }
  }

  return result;
}

export function extractModelParams(options) {
  if (!options || typeof options !== "object") {
    return {};
  }

  const params = {};

  if (options.model) {
    params.model = options.model;
  }

  if (options.temperature !== undefined) {
    params.temperature = options.temperature;
  }

  const maxTokens = options.maxTokens || options.max_tokens;
  if (maxTokens !== undefined) {
    params.maxTokens = maxTokens;
  }

  const topP = options.topP || options.top_p;
  if (topP !== undefined) {
    params.topP = topP;
  }

  if (options.thinking) {
    params.thinkingEnabled = options.thinking.type === "enabled";
    if (options.thinking.budget_tokens) {
      params.thinkingBudget = options.thinking.budget_tokens;
    }
  }

  return params;
}

export function createGenerationMetadata(response, options, extra = {}) {
  const usage = extractTokenUsage(response);
  const model = response?.model || options?.model;
  const modelParams = extractModelParams(options);
  const costUsd = calculateCost(model, usage);

  const metadata = {
    usage,
    model,
    modelParams,
    costUsd,
  };

  if (extra.latencyMs !== undefined) {
    metadata.latencyMs = extra.latencyMs;
  }

  if (extra.requestId !== undefined) {
    metadata.requestId = extra.requestId;
  }

  return metadata;
}

// ============================================================================
// Gap 3: Prompt Management
// ============================================================================

/**
 * Get default system prompt for Orion Agent.
 * Loads all prompt files from prompts/system/*.md and prompts/tools/*.md,
 * concatenates them alphabetically, and returns as the SDK preset append.
 *
 * @param {string} [promptsDir] - Override prompts directory (for testing)
 * @returns {object} Default prompt configuration
 */
export function getDefaultSystemPrompt(promptsDir) {
  const dir = promptsDir || PROMPTS_DIR;
  // Spec 9 Task 15: dropped the `{ engine }` arg — with one runtime it selected
  // exactly the same set (every prompts/system/*.md is `claude,pi` except
  // 08-tools.md; there are no pi-only files). The live Pi system prompt is
  // built by engine/pi-session-host.mjs via pi-system-prompt.mjs, not here.
  const append = loadFullSystemPrompt(dir);

  return {
    type: "preset",
    preset: "claude_code",
    append,
  };
}

/**
 * VAL-008: Get the TOOLS-ONLY system prompt for Orion Agent.
 *
 * Identical SHAPE to getDefaultSystemPrompt — `{ type:'preset',
 * preset:'claude_code', append }` — but the `append` contains ONLY the
 * Claude-SDK tool-inventory doc (08-tools.md body), NOT the Orion identity
 * parts. The `claude_code` preset is the always-present base (tool-use
 * machinery / Claude Code behavior); this helper varies ONLY the `append`.
 *
 * Used as the base prompt when the user binds the conversation to a specific
 * agent: the top-level builder then concatenates the agent body onto this
 * `.append`, yielding `toolsDoc + agentBody` (Orion identity dropped, replaced
 * by the selected agent). When no agent is selected, the caller uses
 * getDefaultSystemPrompt (identity + tools) UNCHANGED.
 *
 * NEVER returns a bare string — the preset object is preserved so the SDK
 * keeps its tool-use machinery in both branches.
 *
 * @param {string} [promptsDir] - Override prompts directory (for testing)
 * @returns {object} Tools-only prompt configuration
 */
export function getToolsOnlySystemPrompt(promptsDir) {
  const dir = promptsDir || PROMPTS_DIR;
  // Spec 9 Task 15: engine-scoping arg dropped — see getDefaultSystemPrompt.
  const append = loadToolsDoc(dir);

  return {
    type: "preset",
    preset: "claude_code",
    append,
  };
}

// ============================================================================
// Gap 7: Sampling Strategy
// ============================================================================

/**
 * Parse sample rate from environment variable string
 *
 * @param {string|undefined} value - Environment variable value
 * @returns {number} Sample rate between 0.0 and 1.0
 */
export function parseSampleRateFromEnv(value) {
  if (!value || value === "") {
    return 1.0;
  }

  const parsed = parseFloat(value);

  if (isNaN(parsed)) {
    return 1.0;
  }

  // If value >= 2, treat as percentage and convert to decimal
  // (e.g., "50" means 50%, but "1.5" just gets clamped to 1.0)
  let rate = parsed;
  if (rate >= 2) {
    rate = rate / 100;
  }

  // Clamp to 0.0 - 1.0 range
  return Math.max(0.0, Math.min(1.0, rate));
}

/**
 * Get sample rate from LANGFUSE_SAMPLE_RATE environment variable
 * @returns {number} Sample rate between 0.0 and 1.0
 */
export function getSampleRate() {
  return parseSampleRateFromEnv(process.env.LANGFUSE_SAMPLE_RATE);
}

/**
 * Determine if a trace should be sampled based on rate and forceTrace flag
 *
 * @param {number} rate - Sample rate (0.0 to 1.0)
 * @param {boolean} forceTrace - If true, always sample regardless of rate
 * @returns {boolean} Whether to sample this trace
 */
export function shouldSampleTrace(rate, forceTrace) {
  if (forceTrace) {
    return true;
  }

  if (rate >= 1.0) {
    return true;
  }

  if (rate <= 0.0) {
    return false;
  }

  return Math.random() < rate;
}

// ============================================================================
// Gap 8: Optimized Flush Frequency
// ============================================================================

const DEFAULT_FLUSH_BATCH_SIZE = 10;
const DEFAULT_FLUSH_INTERVAL_MS = 30000;
const MIN_FLUSH_BATCH_SIZE = 1;
const MIN_FLUSH_INTERVAL_MS = 1000;

/**
 * Parse flush configuration from environment variables
 *
 * @param {object} env - Environment variables object
 * @returns {object} Flush configuration with batchSize and intervalMs
 */
export function parseFlushConfigFromEnv(env = {}) {
  let batchSize = DEFAULT_FLUSH_BATCH_SIZE;
  let intervalMs = DEFAULT_FLUSH_INTERVAL_MS;

  if (env.LANGFUSE_FLUSH_BATCH_SIZE) {
    const parsed = parseInt(env.LANGFUSE_FLUSH_BATCH_SIZE, 10);
    if (!isNaN(parsed)) {
      batchSize = Math.max(MIN_FLUSH_BATCH_SIZE, parsed);
    }
  }

  if (env.LANGFUSE_FLUSH_INTERVAL_MS) {
    const parsed = parseInt(env.LANGFUSE_FLUSH_INTERVAL_MS, 10);
    if (!isNaN(parsed)) {
      intervalMs = Math.max(MIN_FLUSH_INTERVAL_MS, parsed);
    }
  }

  return { batchSize, intervalMs };
}

/**
 * Get flush configuration from process.env
 * @returns {object} Flush configuration
 */
export function getFlushConfig() {
  return parseFlushConfigFromEnv(process.env);
}

/**
 * Determine if traces should be flushed now
 *
 * @param {object} params - Parameters
 * @param {number} params.traceCount - Current number of traces since last flush
 * @param {number} params.batchSize - Batch size threshold
 * @param {boolean} params.isError - Whether an error occurred (always flush on error)
 * @returns {boolean} Whether to flush now
 */
export function shouldFlushNow({ traceCount, batchSize, isError }) {
  // Always flush on error
  if (isError) {
    return true;
  }

  // Don't flush on 0 traces
  if (traceCount === 0) {
    return false;
  }

  // Flush when trace count is a multiple of batch size
  return traceCount % batchSize === 0;
}

/**
 * Create a flush controller with timer management
 *
 * @param {object} config - Configuration
 * @param {number} config.intervalMs - Flush interval in milliseconds
 * @param {function} config.onFlush - Async function to call on flush
 * @returns {object} Controller with start, stop, and isRunning methods
 */
export function createFlushController({ intervalMs, onFlush }) {
  let timer = null;
  let running = false;

  function start() {
    if (running) {
      return; // Already running, don't start another timer
    }

    running = true;
    timer = setInterval(async () => {
      try {
        await onFlush();
      } catch (error) {
        // Log but don't throw - timer should keep running
        process.stderr.write(`[langfuse-flush] Error: ${error.message}\n`);
      }
    }, intervalMs);
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    running = false;
  }

  function isRunning() {
    return running;
  }

  return {
    start,
    stop,
    isRunning,
  };
}
