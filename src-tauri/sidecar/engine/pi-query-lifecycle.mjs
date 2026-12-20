/**
 * Pi Query Lifecycle - Orchestrates a Pi agent query with Orion lifecycle features
 *
 * Wraps piAgentQuery() with the same lifecycle features that the Claude SDK
 * path gets from handler.mjs: title generation, balance warning, cancellation
 * via AbortController, and proper active query registration.
 *
 * This is the Pi runtime's turn loop — the successor to the deleted Claude
 * sequence in handler.mjs.
 *
 * @module engine/pi-query-lifecycle
 */

import { types as utilTypes } from "node:util";

import { log } from "../protocol/emit.mjs";
import { scheduleMemoryEnrichment } from "../query/memory-enrichment.mjs";
import { reportPiUsage } from "../usage-reporter.mjs";
import { getModel } from "@earendil-works/pi-ai/compat";
import { resolveExtraPiModel } from "./pi-extra-models.mjs";
// Spec 3: documented Claude window constants for the internal
// orion-anthropic transport — the gauge resolver below must agree with the
// pi-session descriptor clone.
import {
  ORION_ANTHROPIC_BASE_CONTEXT,
  ORION_ANTHROPIC_1M_CONTEXT,
} from "../config/constants.mjs";
// VAL-C1/C2 (pi-parity observability-granularity): per-query mutable tracker
// for Langfuse `api-turn-N` generation spans. Reuses the same helper Claude
// the pre-Spec-9 Claude path used (single source of truth for tracker shape).
import { createApiTurnTracker } from "../observability/langfuse-helpers.mjs";
// IMPL-008.5: task_run persistence on the Pi engine path. Mirrors handler.mjs
// (Claude SDK path) semantics: createRun on entry, updateStatus('running'),
// completeRun on terminal state. Backward-compatible when paraTaskId is absent.
import {
  createRun as _taskRunsCreate,
  updateStatus as _taskRunsUpdateStatus,
  setSessionId as _taskRunsSetSessionId,
  completeRun as _taskRunsCompleteRun,
} from "../tasks/runs.mjs";
// IMPL-008.5 PHASE 3 cleanup: flush any pending pi-events text/thinking buffer
// when the lifecycle exits — guards against leaks if the stream aborted before
// text_end / thinking_end fired.
import { clearTaskRunAccumulator as _clearPiEventAccumulator } from "./pi-events.mjs";
// Failed-turn rollback: when the assistant errors with empty content, prune
// the trailing [user, assistant:empty-error] pair from the on-disk JSONL so
// the next retry does not see two consecutive user messages (Gemini's chat
// API collapses them, e.g. "hey"+"hey" → "heyhey", corrupting input context).
import { rollbackLastFailedTurn } from "./pi-session-manager.mjs";
// VAL-031: BYOK credential-failure detection — shared with the Claude SDK path.
import { maybeEmitByokCredentialFailure } from "../query/byok-failure.mjs";
import { hasVisibleArtifactResult } from "../canvas/visible-artifact-result.mjs";
// Spec 7 (D1): credential-exclusion scrub guard.
import { scrubCredentialShapes, diagnosticForPiError } from "./pi-errors.mjs";
import { recordPiCompletedTurn } from "../query/conversation-context.mjs";

const NON_INTERACTIVE_PI_SESSION_TYPES = new Set([
  "subagent",
  "utility",
  "cron",
  "autopilot",
  "bot",
  "background",
]);

const MAX_TERMINAL_TOOL_RESULT_CHARS = 1_000;
const TERMINAL_TOOL_SCRUB_LOOKAHEAD_CHARS = 256;
const MAX_TERMINAL_TOOL_SCRUB_INPUT_CHARS =
  MAX_TERMINAL_TOOL_RESULT_CHARS + TERMINAL_TOOL_SCRUB_LOOKAHEAD_CHARS;
const MAX_TERMINAL_CONTENT_ENTRIES = 1_000;
const MAX_TERMINAL_TOOL_SUMMARIES = 100;
const MAX_TERMINAL_TOOL_GRAPH_NODES = 1_000;
const MAX_TERMINAL_TOOL_KEY_CHARS = 256;
const MAX_TERMINAL_TOOL_NAME_CHARS = 256;
const MAX_TERMINAL_TOOL_ID_CHARS = 256;
const MAX_TERMINAL_FILE_PATH_CHARS = 2_000;
const MAX_TERMINAL_FILE_SCRUB_INPUT_CHARS =
  MAX_TERMINAL_FILE_PATH_CHARS + TERMINAL_TOOL_SCRUB_LOOKAHEAD_CHARS;
const MAX_RUNTIME_SESSION_ID_BYTES = 256;
const FILE_TOOLS = new Set(["read", "edit", "write"]);
// JavaScript exposes no bounded iterator over an arbitrary object's own keys:
// Object.keys/Reflect.ownKeys materialize the full keyspace and for...in scans
// it before a loop can stop. Probe only this fixed set of common result fields
// through own data descriptors. Unknown object shapes degrade deterministically
// instead of turning terminal evidence into attacker-controlled enumeration.
const SUPPORTED_TERMINAL_TOOL_OBJECT_KEYS = Object.freeze([
  "body",
  "changes",
  "code",
  "content",
  "count",
  "data",
  "description",
  "details",
  "diff",
  "entries",
  "error",
  "exitCode",
  "exit_code",
  "file",
  "files",
  "headers",
  "id",
  "items",
  "message",
  "metadata",
  "name",
  "ok",
  "output",
  "path",
  "response",
  "result",
  "status",
  "stderr",
  "stdout",
  "success",
  "text",
  "title",
  "token",
  "total",
  "type",
  "url",
  "value",
]);

function ownDataBinding(value, key) {
  if (!value || typeof value !== "object" || utilTypes.isProxy(value)) {
    return { present: false, readable: false, value: undefined };
  }
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) return { present: false, readable: true, value: undefined };
    if (!Object.prototype.hasOwnProperty.call(descriptor, "value")) {
      return { present: true, readable: false, value: undefined };
    }
    return { present: true, readable: true, value: descriptor.value };
  } catch {
    return { present: true, readable: false, value: undefined };
  }
}

function ownDataValue(value, key) {
  const binding = ownDataBinding(value, key);
  return binding.readable ? binding.value : undefined;
}

function boundedArrayLength(value, maximum) {
  if (!value || typeof value !== "object" || utilTypes.isProxy(value)) return null;
  if (!Array.isArray(value)) return null;
  const length = ownDataBinding(value, "length");
  if (
    !length.present ||
    !length.readable ||
    !Number.isSafeInteger(length.value) ||
    length.value < 0
  ) {
    return null;
  }
  return Math.min(length.value, maximum);
}

function ownStringBinding(value, key) {
  if (!value || typeof value !== "object" || utilTypes.isProxy(value)) {
    return { present: false, valid: false, value: null };
  }
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) return { present: false, valid: true, value: null };
    if (!Object.prototype.hasOwnProperty.call(descriptor, "value")) {
      return { present: true, valid: false, value: null };
    }
    const raw = descriptor.value;
    if (raw == null) return { present: true, valid: true, value: null };
    if (
      typeof raw !== "string" ||
      raw.length === 0 ||
      raw.length > MAX_RUNTIME_SESSION_ID_BYTES ||
      Buffer.byteLength(raw, "utf8") > MAX_RUNTIME_SESSION_ID_BYTES
    ) {
      return { present: true, valid: false, value: null };
    }
    return { present: true, valid: true, value: raw };
  } catch {
    return { present: true, valid: false, value: null };
  }
}

function cachedAgentSessionBinding(existingSession) {
  const manager = ownDataValue(existingSession, "sessionManager");
  return ownStringBinding(manager, "sessionId");
}

function reconcileRuntimeSessionId(existingSession, options, agentResult) {
  const resultBinding = ownStringBinding(agentResult, "runtimeSessionId");
  if (!existingSession) {
    // Fresh legacy→Pi conversion ignores forensic options metadata; only the
    // newly created Pi runtime result can establish ownership.
    return resultBinding.valid ? resultBinding.value : null;
  }

  // The retained AgentSession is the live authority. Its public sessionId is
  // a prototype getter, so read the same pinned value through the two own data
  // fields (sessionManager.sessionId) without invoking arbitrary accessors.
  const actualBinding = cachedAgentSessionBinding(existingSession);
  const optionBinding = ownStringBinding(options, "runtimeSessionId");
  const conflict =
    !actualBinding.valid ||
    !actualBinding.value ||
    !optionBinding.valid ||
    !resultBinding.valid ||
    (optionBinding.value && optionBinding.value !== actualBinding.value) ||
    (resultBinding.value && resultBinding.value !== actualBinding.value);
  return conflict ? null : actualBinding.value;
}

function stableToolValue(value, seen, depth, budget) {
  if (budget.remaining <= 0) return "[Truncated]";
  budget.remaining -= 1;
  if (value === null) return null;
  if (typeof value === "string") {
    return value.slice(0, MAX_TERMINAL_TOOL_SCRUB_INPUT_CHARS);
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  // Even a comparison or decimal conversion is O(BigInt magnitude). Keep the
  // evidence path fixed-work by refusing all arbitrary-precision integers.
  if (typeof value === "bigint") return "[Unsupported bigint]";
  if (typeof value === "undefined") return "[undefined]";
  if (typeof value === "symbol") {
    const description = value.description;
    return `Symbol(${typeof description === "string"
      ? description.slice(0, MAX_TERMINAL_TOOL_SCRUB_INPUT_CHARS)
      : ""})`;
  }
  if (typeof value === "function") return "[Function]";
  if (typeof value !== "object") return String(value);
  // Proxy ownKeys/getOwnPropertyDescriptor traps can perform unbounded work
  // before JavaScript regains control. Never enumerate an untrusted Proxy.
  if (utilTypes.isProxy(value)) return "[Proxy]";
  if (seen.has(value)) return "[Circular]";
  if (depth >= 12) return "[MaxDepth]";
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const normalized = [];
      const rawLength = ownDataBinding(value, "length");
      if (
        !rawLength.present ||
        !rawLength.readable ||
        !Number.isSafeInteger(rawLength.value) ||
        rawLength.value < 0
      ) {
        return ["[Unreadable]"];
      }
      const visitedLength = Math.min(rawLength.value, budget.remaining);
      for (let index = 0; index < visitedLength; index += 1) {
        if (budget.remaining <= 0) {
          normalized.push("[Truncated]");
          break;
        }
        const entry = ownDataBinding(value, String(index));
        if (!entry.readable) {
          budget.remaining -= 1;
          normalized.push("[Unreadable]");
        } else {
          normalized.push(stableToolValue(entry.value, seen, depth + 1, budget));
        }
      }
      if (rawLength.value > visitedLength) normalized.push("[Truncated]");
      return normalized;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return "[Unsupported object]";
    }
    const normalized = Object.create(null);
    let supportedFields = 0;
    for (
      let index = 0;
      index < SUPPORTED_TERMINAL_TOOL_OBJECT_KEYS.length;
      index += 1
    ) {
      if (budget.remaining <= 0) {
        normalized["[Truncated]"] = true;
        break;
      }
      const key = SUPPORTED_TERMINAL_TOOL_OBJECT_KEYS[index];
      const binding = ownDataBinding(value, key);
      if (!binding.present) continue;
      supportedFields += 1;
      const boundedKey = key.slice(0, MAX_TERMINAL_TOOL_KEY_CHARS);
      if (!binding.readable) {
        budget.remaining -= 1;
        normalized[boundedKey] = "[Unreadable]";
      } else {
        normalized[boundedKey] = stableToolValue(
          binding.value,
          seen,
          depth + 1,
          budget,
        );
      }
    }
    return supportedFields > 0 ? normalized : "[Unsupported object]";
  } finally {
    seen.delete(value);
  }
}

function renderTerminalToolResult(value) {
  let rendered;
  try {
    let contentText = null;
    const inspectableObject =
      value !== null && typeof value === "object" && !utilTypes.isProxy(value);
    const content = inspectableObject ? ownDataValue(value, "content") : undefined;
    const type = inspectableObject ? ownDataValue(value, "type") : undefined;
    const text = inspectableObject ? ownDataValue(value, "text") : undefined;
    if (Array.isArray(content) && !utilTypes.isProxy(content)) {
      let collected = "";
      let hasText = false;
      const contentLength = ownDataValue(content, "length");
      const boundedLength = Number.isSafeInteger(contentLength) && contentLength >= 0
        ? Math.min(contentLength, MAX_TERMINAL_CONTENT_ENTRIES)
        : 0;
      for (let index = 0; index < boundedLength; index += 1) {
        const entry = ownDataValue(content, String(index));
        if (!entry || typeof entry !== "object" || utilTypes.isProxy(entry)) continue;
        if (ownDataValue(entry, "type") !== "text") continue;
        const entryText = ownDataValue(entry, "text");
        if (typeof entryText !== "string") continue;
        if (hasText && collected.length < MAX_TERMINAL_TOOL_SCRUB_INPUT_CHARS) {
          collected += "\n";
        }
        const remaining = MAX_TERMINAL_TOOL_SCRUB_INPUT_CHARS - collected.length;
        if (remaining <= 0) break;
        collected += entryText.slice(0, remaining);
        hasText = true;
      }
      if (hasText) contentText = collected;
    }
    if (typeof value === "string") {
      rendered = value.slice(0, MAX_TERMINAL_TOOL_SCRUB_INPUT_CHARS);
    } else if (type === "text" && typeof text === "string") {
      rendered = text.slice(0, MAX_TERMINAL_TOOL_SCRUB_INPUT_CHARS);
    } else if (contentText !== null) {
      rendered = contentText;
    } else if (value === undefined) {
      rendered = "";
    } else {
      rendered = JSON.stringify(
        stableToolValue(value, new WeakSet(), 0, {
          remaining: MAX_TERMINAL_TOOL_GRAPH_NODES,
        }),
      );
    }
  } catch {
    rendered = "[Unserializable tool result]";
  }
  return scrubCredentialShapes(
    String(rendered ?? "").slice(0, MAX_TERMINAL_TOOL_SCRUB_INPUT_CHARS),
  ).slice(
    0,
    MAX_TERMINAL_TOOL_RESULT_CHARS,
  );
}

function fileTouchedFromTool(tool) {
  if (!tool || typeof tool !== "object" || utilTypes.isProxy(tool)) return null;
  const rawName = ownDataValue(tool, "name");
  const name = typeof rawName === "string"
    ? rawName.slice(0, MAX_TERMINAL_TOOL_NAME_CHARS)
    : "";
  if (!FILE_TOOLS.has(name.toLowerCase())) return null;
  const input = ownDataValue(tool, "input");
  if (!input || typeof input !== "object" || utilTypes.isProxy(input)) return null;
  const path =
    ownDataValue(input, "file_path") ??
    ownDataValue(input, "filePath") ??
    ownDataValue(input, "path");
  if (typeof path !== "string" || path.length === 0) return null;
  return {
    path: scrubCredentialShapes(
      path.slice(0, MAX_TERMINAL_FILE_SCRUB_INPUT_CHARS),
    ).slice(0, MAX_TERMINAL_FILE_PATH_CHARS),
    tool: name,
  };
}

function normalizeTerminalToolEvidence(summaries) {
  const toolUses = [];
  const filesTouched = [];
  const summaryCount = boundedArrayLength(
    summaries,
    MAX_TERMINAL_TOOL_SUMMARIES,
  );
  if (summaryCount === null) return { toolUses, filesTouched };
  for (let index = 0; index < summaryCount; index += 1) {
    const summary = ownDataValue(summaries, String(index));
    const name = ownDataValue(summary, "name");
    if (
      !summary ||
      utilTypes.isProxy(summary) ||
      typeof name !== "string" ||
      name.length === 0 ||
      name.startsWith("__pi_")
    ) {
      continue;
    }
    toolUses.push({
      name: name.slice(0, MAX_TERMINAL_TOOL_NAME_CHARS),
      result: renderTerminalToolResult(ownDataValue(summary, "result")),
      isError: ownDataValue(summary, "isError") === true,
    });
    const file = fileTouchedFromTool(summary);
    if (file) filesTouched.push(file);
  }
  return { toolUses, filesTouched };
}

function createTerminalToolCollector(emit) {
  const activeTools = new Map();
  const completedTools = [];
  return {
    emit(event) {
      emit(event);
      if (!event || typeof event !== "object" || utilTypes.isProxy(event)) return;
      const type = ownDataValue(event, "type");
      const toolId = ownDataValue(event, "toolId");
      const name = ownDataValue(event, "name");
      if (
        type === "toolStart" &&
        typeof toolId === "string" &&
        toolId.length > 0 &&
        toolId.length <= MAX_TERMINAL_TOOL_ID_CHARS &&
        typeof name === "string" &&
        name.length > 0 &&
        name.length <= MAX_TERMINAL_TOOL_NAME_CHARS &&
        !name.startsWith("__pi_") &&
        activeTools.size < MAX_TERMINAL_TOOL_SUMMARIES &&
        completedTools.length < MAX_TERMINAL_TOOL_SUMMARIES
      ) {
        activeTools.set(toolId, {
          name,
          input: ownDataValue(event, "input"),
        });
        return;
      }
      if (
        type !== "toolComplete" ||
        typeof toolId !== "string" ||
        toolId.length === 0 ||
        toolId.length > MAX_TERMINAL_TOOL_ID_CHARS
      ) return;
      const active = activeTools.get(toolId);
      activeTools.delete(toolId);
      if (!active || completedTools.length >= MAX_TERMINAL_TOOL_SUMMARIES) return;
      completedTools.push({
        name: active.name,
        input: active.input,
        result: renderTerminalToolResult(ownDataValue(event, "result")),
        isError: ownDataValue(event, "isError") === true,
      });
    },
    completedTools,
  };
}

/**
 * Run a Pi AGENT query with full Orion lifecycle integration.
 *
 * Dispatches to piAgentQuery (tool-calling agent) with Orion's lifecycle
 * features: title generation, balance warning, cancellation via AbortController,
 * active query registration, and Langfuse tracing.
 *
 * @param {object} params
 * @param {Array} [params.customTools] - Orion custom tools in Pi ToolDefinition format
 * @param {string} [params.cwd] - Working directory for the agent
 * @param {string} [params.conversationId] - Conversation ID for session persistence
 * @param {boolean} [params.isContinue] - Resume previous turn
 * @param {Array} [params.conversationHistory] - Prior turns for cross-engine context
 * @param {object} [params.capabilities] - User capability preferences
 * @param {string} [params.orionSystemPrompt] - Complete Orion system prompt from buildOrionSystemPrompt()
 * @param {string[]} [params.skillsPaths] - Skill directories for ResourceLoader
 * @param {string} [params.vaultRoot] - Vault root for context file injection
 * @param {Array<function(Array): Array>} [params.toolMiddleware] - Middleware functions for Pi tools (IMPL-2)
 * @param {object} [params.existingSession] - Cached Pi AgentSession from pi-live-session-cache (IMPL-4: session reuse)
 * @returns {Promise<object|null>} Result data, or null on failure
 */
export async function runPiAgentQuery({
  route,
  prompt,
  // chat-attachment-robustness TASK-003 (F1): Pi multimodal image attachments.
  // Pure pass-through to piAgentQuery → session.prompt(text, { images }).
  // Empty/undefined → text-only (unchanged). Built in run-pi-engine.mjs from
  // command.content_blocks via normalizeContentBlocksForPi.
  images,
  orionSystemPrompt,
  skillsPaths,
  vaultRoot,
  emit,
  id,
  options,
  // PARA-sync parity: pure pass-through of the memory-invoke bridge to
  // piAgentQuery (run-pi-engine → here → pi-session). Null-safe end-to-end —
  // pi-session skips the embed-after-store branch when absent.
  memoryInvoke,
  memoryBridge = null,
  startTime,
  setActiveQuery,
  deleteActiveQuery,
  generateTitle,
  checkBalanceWarning,
  getTurnCount,
  getAndIncrementTurn,
  langfuseDeps,
  customTools,
  cwd,
  conversationId: explicitConvId,
  isContinue,
  conversationHistory,
  capabilities,
  toolMiddleware,
  sessionRef,
  // Pi Sandbox (docs/architecture/sdk-sandbox-and-permissions.md) — threaded from handler.mjs
  canUseTool,
  sessionType,
  sandboxPolicyOverride,
  sandboxEnabled,
  accessMode,
  securityProfileRevision,
  securityFingerprint,
  runPolicyContext,
  turnBinding,
  // P1.5/P5.4 (PLAN-mcp-dual-engine-alignment): first-token bash command
  // lists — pure pass-through to piAgentQuery → createSandboxedPiTools →
  // bash-wrapper (bypass = unsandboxed CLI parity; denied = Settings refusal).
  commandPrefixBypass,
  deniedCommandPrefixes,
  // IMPL-4: Session reuse — cached AgentSession from pi-live-session-cache
  existingSession,
  // Spec 5 (M14): host-owned cache callbacks — pure pass-through to
  // piAgentQuery (pi-session no longer imports the cache module).
  cacheHooks = null,
  // Spec 7 (A3/M2, M3): subagent-path pass-throughs to piAgentQuery —
  // 'memory' forces the in-memory session home; baseToolsOverride carries
  // the runner-built child wrappers (replaces inline sandbox construction);
  // thinkingLevelOverride preserves agent-level thinking overrides.
  sessionPersistence,
  baseToolsOverride,
  thinkingLevelOverride,
  // Spec 7 (D3/M16): host-recorded per-turn trace context (13 fields) —
  // merged into the Langfuse root span with runtime:"pi". Absent (flag-off
  // Claude traces, direct callers) keeps the legacy metadata byte-identical.
  traceContext = null,
  // Spec 6 (A5): the threaded @orion/pi-runtime package handle
  // ({loader, settingsManager, extensionToolDefs} — see pi-session.mjs).
  runtimePackage = null,
  runtimeSessionIdOverride = null,
  projectSwitchPreflightResult = null,
  projectSwitchPromptResolved = null,
  projectSwitchReleaseBeforeAcceptance = null,
  projectSwitchCanonicalTransition = null,
  // Spec 6 (B3, M20): per-entrypoint billing prefix — the lifecycle is the
  // SINGLE reporter per turn (chat: default 'pi'; cron: 'cron-pi';
  // autopilot: default 'pi', deliberately unchanged; ccw: `false` = the
  // SPEC6-GATE-1 structural suppress sentinel, zero reportPiUsage calls).
  usageReportPrefix = null,
  // IMPL-008.5: task_run persistence params. All optional; backward-compatible.
  // - paraTaskId: supplied by handler.mjs when a query targets a specific para_task.
  //   When set without preCreatedTaskRunId, this module calls createRun to provision
  //   the run row.
  // - agentId / runSource: metadata persisted into the run row. Default 'agent_general' / 'manual'.
  // - preCreatedTaskRunId: IMPL-008.6 hook — autopilot dispatcher creates the run
  //   row itself (inside its BEGIN/COMMIT transaction), then passes the id here.
  //   When set, this module SKIPS createRun and only manages state transitions.
  paraTaskId,
  agentId,
  runSource,
  preCreatedTaskRunId,
  // IMPL-007: optional structured-continuity resolver. When provided, Pi
  // compaction lifecycle events (compaction_start / compaction_end) are
  // persisted to the conversation's compactEvents[] via recordCompactEvent
  // in addition to the existing UI card emission. Production wiring lands
  // in IMPL-008. Null-safe — when missing or returning null, pi-session.mjs
  // takes the legacy UI-only path.
  getContinuityRoot,
}) {
  const { provider, modelId } = route;
  const controller = new AbortController();
  setActiveQuery(id, { close: () => controller.abort() });

  // TASK-004: resolve the real context window ONCE, via the SAME catalog
  // resolver getModel(provider, modelId) that pi-session.mjs:458 uses to RUN the
  // query, so the gauge tracks the engine's window. (The BYOK/auth path in
  // pi-session may re-pick a different upstream model whose window differs
  // slightly; the gauge is a denominator estimate and the frontend falls back to
  // getModelInfo(selectedModel) on null, so this stays a close, safe estimate.)
  // Optional + error-guarded: never let a resolution failure break the emit.
  //
  // Spec 3: the internal orion-anthropic transport is NOT a
  // pi-ai catalog provider (getModel has no entry) — its window is Orion's
  // documented Claude routing constant: base 200K, wants1M -> 1M. MUST agree
  // with the pi-session descriptor clone (applyOrionAnthropicContextVariant)
  // so descriptor, compaction, contextTokens, and BOTH complete emits below
  // report the same window.
  let piContextWindow = null;
  try {
    if (provider === 'orion-anthropic') {
      piContextWindow = route.wants1M
        ? ORION_ANTHROPIC_1M_CONTEXT
        : ORION_ANTHROPIC_BASE_CONTEXT;
    } else {
      piContextWindow =
        getModel(provider, modelId)?.contextWindow ??
        resolveExtraPiModel(provider, modelId)?.contextWindow ??
        null;
    }
  } catch {
    piContextWindow = null;
  }

  const conversationId = explicitConvId || options.conversationId || id;

  getAndIncrementTurn(conversationId);

  log(
    `[pi-agent-lifecycle] Starting: provider=${provider}, model=${modelId}, requestId=${id}`,
  );

  // VAL-B4 (pi-parity): emit userMessageTracked at query entry so the
  // frontend's message-tracking matches Claude SDK's behavior, where the SDK
  // echoes the user message back with a uuid (as the pre-Spec-9 Claude path did).
  // Pi has no echo, so we synthesize the uuid here and emit BEFORE any
  // downstream text/thinking/tool events. Emitted exactly once per
  // runPiAgentQuery invocation. Wrapped in try/catch so a downstream emit
  // failure can never abort the lifecycle.
  try {
    const userMessageId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `pi-msg-${id}-${Date.now()}`;
    emit({
      type: "userMessageTracked",
      id,
      userMessageId,
      timestamp: Date.now(),
    });
  } catch (umtErr) {
    log(
      `[pi-agent-lifecycle] userMessageTracked emit failed (non-fatal): ${umtErr?.message ?? umtErr}`,
    );
  }

  // IMPL-008.5: task_run persistence setup. Hoisted before the outer try so the
  // catch + finally paths can finalize a run even if setup fails mid-way (matches
  // handler.mjs:1353 `_taskRunIdForCleanup` pattern). Closure-scoped — no
  // globals — per sdk-sandbox-and-permissions Layer 2 invariant.
  let _taskRunIdForCleanup = null;
  try {
    if (preCreatedTaskRunId) {
      // IMPL-008.6 hook: caller owns createRun (e.g. autopilot dispatcher had to
      // insert the run row inside its own SQL transaction for atomicity).
      _taskRunIdForCleanup = preCreatedTaskRunId;
      _taskRunsUpdateStatus(preCreatedTaskRunId, "running");
      log(
        `[task-run] pi-path reusing preCreatedTaskRunId=${preCreatedTaskRunId}`,
      );
    } else if (paraTaskId) {
      const agentIdForRun = agentId
        ? String(agentId).startsWith("agent_")
          ? agentId
          : `agent_${agentId}`
        : "agent_general";
      _taskRunIdForCleanup = _taskRunsCreate({
        taskId: paraTaskId,
        agentId: agentIdForRun,
        source: runSource || "manual",
        conversationId,
        workDir: cwd,
      });
      try {
        _taskRunsUpdateStatus(_taskRunIdForCleanup, "running");
      } catch (statusErr) {
        log(
          `[task-run] pi-path failed to set running status for ${_taskRunIdForCleanup}: ${statusErr?.message ?? statusErr}`,
        );
      }
      log(
        `[task-run] pi-path created run=${_taskRunIdForCleanup} task=${paraTaskId} agent=${agentIdForRun}`,
      );
    }
  } catch (runErr) {
    log(
      `[task-run] pi-path createRun failed (non-fatal): ${runErr?.message ?? runErr}`,
    );
    _taskRunIdForCleanup = null;
  }

  // IMPL-3.5: session:start hooks are now handled by the Pi Extension's
  // before_agent_start handler (fires on first invocation automatically).

  // VAL-C1/C2: per-query api-turn tracker for Langfuse generation spans.
  // Threaded into piAgentQuery so the message_end subscriber can open/close
  // `api-turn-N` spans on each Pi inner-loop iteration. Closure-scoped per
  // query (GC-friendly) — never globally shared.
  const apiTurnTracker = createApiTurnTracker();
  const terminalToolCollector = createTerminalToolCollector(emit);
  let projectSwitchAccepted = false;
  const trackedProjectSwitchPreflightResult =
    typeof projectSwitchPreflightResult === 'function'
      ? (accepted) => {
          return projectSwitchPreflightResult(accepted);
        }
      : null;
  const trackedProjectSwitchPromptResolved =
    typeof projectSwitchPromptResolved === 'function'
      ? () => {
          projectSwitchAccepted = true;
          return projectSwitchPromptResolved();
        }
      : null;

  let resultData = null;
  let shouldScheduleEnrichment = false;
  try {
    const { piAgentQuery } = await import("./pi-session.mjs");
    const agentResult = await piAgentQuery({
      route,
      prompt,
      // TASK-003 (F1): forward image attachments to pi-session → session.prompt.
      images,
      orionSystemPrompt,
      customTools,
      emit: terminalToolCollector.emit,
      requestId: id,
      cwd,
      skillsPaths,
      vaultRoot,
      effort: options.effort,
      abortSignal: controller.signal,
      conversationId,
      isContinue,
      conversationHistory,
      capabilities,
      toolMiddleware,
      // Pi Sandbox
      canUseTool,
      sessionType: sessionType || options.sessionType,
      sandboxPolicyOverride,
      sandboxEnabled,
      accessMode,
      securityProfileRevision,
      securityFingerprint,
      runPolicyContext,
      turnBinding,
      // P1.5/P5.4: forward the per-query bash command lists.
      commandPrefixBypass,
      deniedCommandPrefixes,
      sessionRef,
      // IMPL-4: Session reuse
      existingSession,
      // Spec 5 (M14): host cache callbacks pass-through.
      cacheHooks,
      // Spec 7 (A3): subagent-path pass-throughs (in-memory session home +
      // runner-built child base tools + agent thinking override). Undefined
      // on every other path.
      sessionPersistence,
      baseToolsOverride,
      thinkingLevelOverride,
      // Spec 6 (A5): package handle pass-through (fresh constructions only —
      // reused sessions already carry the package on the live session).
      runtimePackage,
      runtimeSessionIdOverride,
      projectSwitchPreflightResult: trackedProjectSwitchPreflightResult,
      projectSwitchPromptResolved: trackedProjectSwitchPromptResolved,
      projectSwitchReleaseBeforeAcceptance,
      // Stage C (PLAN-agent-picker-selection-fix): agent binding recorded in
      // the session-cache metadata so runPiEngineCached can evict on change.
      agentSlug: options.agentSlug ?? null,
      // IMPL-008.5: thread run id into pi-session so tool_execution_start/end
      // handlers can call appendMessage (PHASE 4 wires this on the receiving
      // side; nullish when paraTaskId is absent so backward compat holds).
      taskRunId: _taskRunIdForCleanup,
      // PARA-sync parity: pass-through memory-invoke bridge for embed-after-
      // store backfill in pi-session's tool_execution_end. Null-safe.
      memoryInvoke,
      // VAL-C1/C2: Langfuse deps + per-query tracker for per-turn generation
      // spans. Null-safe inside pi-session.mjs — when langfuseDeps is missing
      // or disabled, the span-create branch is skipped entirely.
      langfuseDeps,
      apiTurnTracker,
      // IMPL-007: pass-through. pi-session.mjs persists compaction lifecycle
      // events via recordCompactEvent only when this resolver is set + returns
      // a non-null root.
      getContinuityRoot,
    });

    if (!agentResult) return null;

    // These boundaries emit their typed error themselves. Treat them as
    // already-terminal, pre-provider failures: do not relabel them
    // PROVIDER_ERROR, emit a synthetic `complete`, report model usage,
    // generate a title, or replay the prompt.
    const isPreProviderTerminalError =
      agentResult.errorCode === "CODEX_ROUTE_CONTAINED" ||
      (typeof agentResult.errorCode === "string" &&
        agentResult.errorCode.startsWith("PI_TOOL_REGISTRATION_")) ||
      agentResult.errorCode === "PI_TOOL_SURFACE_MISMATCH";
    if (isPreProviderTerminalError) {
      log(
        `[pi-agent-lifecycle] ${agentResult.errorCode} failed closed for ${provider}/${modelId}; provider execution was not started`,
      );
      if (_taskRunIdForCleanup) {
        try {
          _taskRunsCompleteRun(_taskRunIdForCleanup, {
            status: "failed",
            error: agentResult.errorCode,
          });
        } catch (compErr) {
          log(
            `[task-run] pi tool-surface failure completeRun threw (non-fatal): ${compErr?.message ?? compErr}`,
          );
        }
        _taskRunIdForCleanup = null;
      }
      return {
        responseText: "",
        thinking: "",
        engine: "pi-agent",
        provider,
        modelId,
        cancelled: false,
        errorCode: agentResult.errorCode,
        diagnostic: agentResult.diagnostic ?? null,
        usage: null,
        cost: null,
        visibleArtifactCount: 0,
        visibleArtifact: null,
      };
    }

    const reconciledRuntimeSessionId = reconcileRuntimeSessionId(
      existingSession,
      options,
      agentResult,
    );

    // Empty-result guard: when the provider returns
    // zero text despite a successful completion — common after Gemini safety-filter
    // hits or when a model produces only thinking with no final answer — surface a
    // clear error to the user instead of emitting a silent `complete` with empty
    // output that renders as "Processed" and nothing else in the UI.
    const emptyText =
      !agentResult.text || agentResult.text.trim().length === 0;
    const hasVisibleArtifact = hasVisibleArtifactResult(agentResult);
    const artifactOnlySuccess =
      hasVisibleArtifact &&
      agentResult.piStopReason !== "error" &&
      !agentResult.errorMessage &&
      !agentResult.errorCode;

    // WS-B.2: thinking-only escape (twin of artifactOnlySuccess). A reasoning
    // model (e.g. GLM `reasoning:true`) that ends a turn with substantial
    // thinking but no final text block has SUCCEEDED — the thinking is already
    // streamed to the UI. Trust pi-session's `thinkingOnly` flag, with a local
    // re-derivation as a fallback for older sessionResult shapes. Do NOT treat a
    // genuine provider error (piStopReason==='error' / errorMessage / errorCode)
    // as thinking-only success.
    const thinkingOnlySuccess =
      agentResult.thinkingOnly === true ||
      ((agentResult.thinking?.trim().length ?? 0) > 0 &&
        agentResult.piStopReason !== "error" &&
        !agentResult.errorMessage &&
        !agentResult.errorCode);

    if (
      !agentResult.cancelled &&
      emptyText &&
      !artifactOnlySuccess &&
      !thinkingOnlySuccess
    ) {
      // ISS-20260424-001 (Tier 1): when pi-session captured the upstream
      // provider's error string (from AssistantMessage.errorMessage), use it
      // as the user-facing message. Covers every Pi provider's error path —
      // google's tool-schema rejections, xai's auth failures, openai's
      // token-limit errors, etc. — because every provider writes to the
      // same `output.errorMessage` field on failure.
      // Spec 7 (D1): credential-exclusion scrub guard on the upstream
      // passthrough — sk-/Bearer-shaped substrings never enter emitted
      // error events or user-facing messages.
      const upstreamErr = scrubCredentialShapes(agentResult.errorMessage);
      const upstreamCode = agentResult.errorCode;
      const userMessage = upstreamErr
        ? `Provider error (${provider}/${modelId})${upstreamCode ? ` [${upstreamCode}]` : ""}: ${upstreamErr}`
        : "The model finished but produced no visible response. This often happens when a safety filter blocks the output or the model produces only thinking tokens. Try again or switch models.";
      log(
        `[pi-agent-lifecycle] Empty response from ${provider}/${modelId} (thinking=${agentResult.thinking?.length ?? 0} chars, ` +
          `errorMessage=${upstreamErr ? JSON.stringify(upstreamErr) : "(none)"}, errorCode=${upstreamCode ?? "(none)"}) — emitting EMPTY_QUERY_RESULT`,
      );
      // Roll back the [user, assistant:empty-error] pair from the on-disk
      // session log so the next retry doesn't replay the failed turn. Without
      // this, Pi's continueRecent() reloads the failed pair and Gemini
      // collapses two consecutive user messages into one ("hey"+"hey"="heyhey").
      // Safe here because pi-session.mjs has already disposed the in-memory
      // session in its finally block before piAgentQuery resolved.
      if (conversationId) {
        try {
          const rb = rollbackLastFailedTurn(conversationId, log);
          if (!rb.ok) {
            log(`[pi-agent-lifecycle] Rollback skipped: ${rb.reason}`);
          }
        } catch (rbErr) {
          log(`[pi-agent-lifecycle] Rollback error (non-fatal): ${rbErr?.message}`);
        }
      }
      emit({
        type: "error",
        id,
        // Use a more specific code when we have a real upstream error so
        // the frontend can render differently (e.g., show "Provider
        // configuration issue" for PROVIDER_ERROR vs the safety-filter
        // copy for the original EMPTY_QUERY_RESULT code).
        code: upstreamErr ? "PROVIDER_ERROR" : "EMPTY_QUERY_RESULT",
        message: userMessage,
        recoverable: true,
        // Keep raw fields so the UI/Langfuse can log them without re-parsing.
        provider,
        model: modelId,
        upstreamErrorMessage: upstreamErr ?? null,
        upstreamErrorCode: upstreamCode ?? null,
      });
      // VAL-031: a Pi BYOK provider returning 401/403/quota — emit a
      // byokCredentialFailure event so the frontend can offer the one-click
      // Orion-Credits fallback banner. Detection only — never auto-falls-back
      // (AI-WITH-YOU gate). No-op when this provider is not BYOK.
      maybeEmitByokCredentialFailure(
        emit,
        {
          engine: "pi",
          provider,
          error: { errorMessage: upstreamErr, errorCode: upstreamCode },
        },
        log,
      );
      // Still emit a terminal `complete` so the frontend XState machine unwinds;
      // marking stopReason='error' signals the UI to treat the turn as failed.
      const durationMsEmpty = Math.round(performance.now() - startTime);
      const inEmpty = agentResult.usage?.inputTokens || 0;
      const outEmpty = agentResult.usage?.outputTokens || 0;
      // Composer context gauge: send the absolute current-window occupancy
      // (contextTokens from pi-session.mjs, which reads contextUsage.tokens)
      // so Pi matches Claude. Display-only — never reuse for tokenCount or the
      // task_run finalOutput, which must reflect ACTUAL token usage. Falls back
      // to the actual uncached input when occupancy is unavailable.
      const contextOccupancyEmpty =
        typeof agentResult.contextTokens === "number" &&
        agentResult.contextTokens > 0
          ? agentResult.contextTokens
          : inEmpty;
      // VAL-B1 (pi-parity safety-net): final usageUpdate carries the canonical
      // total output token count before the terminal complete event. Some Pi
      // providers (Gemini single-turn, OpenAI single-turn) finish the query
      // with one message_end whose stats already match the final stats — this
      // duplicate emit is idempotent on the frontend (it just resets the
      // indicator to the same number). Skip when outEmpty is 0 to avoid noise.
      if (outEmpty > 0) {
        try {
          emit({ type: "usageUpdate", id, outputTokens: outEmpty });
        } catch (umuErr) {
          log(
            `[pi-agent-lifecycle] safety-net usageUpdate emit failed (non-fatal): ${umuErr?.message ?? umuErr}`,
          );
        }
      }
      emit({
        type: "complete",
        id,
        sessionId: conversationId,
        // Spec 7 (B3/M4): same runtime identity on the failed-turn complete.
        runtimeSessionId: reconciledRuntimeSessionId,
        runtimeKind: options.runtimeKind ?? null,
        legacySdkSessionId: options.legacySdkSessionId ?? null,
        costUsd: agentResult.cost?.totalUsd || 0,
        tokenCount: inEmpty + outEmpty,
        durationMs: durationMsEmpty,
        // Gauge value = occupancy; cache fields zeroed so the frontend sum
        // (uncached + cacheCreation + cacheRead) equals the occupancy.
        inputTokens: contextOccupancyEmpty,
        outputTokens: outEmpty,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        stopReason: "error",
        model: modelId,
        contextWindow: piContextWindow,
      });
      // IMPL-008.5: finalize the task_run row as failed on empty-result path.
      // Matches the UI's "treat as failed" semantics (stopReason='error' above).
      if (_taskRunIdForCleanup) {
        try {
          _taskRunsCompleteRun(_taskRunIdForCleanup, {
            status: "failed",
            error: "EMPTY_QUERY_RESULT",
          });
        } catch (compErr) {
          log(
            `[task-run] pi-path empty-result completeRun failed (non-fatal): ${compErr?.message ?? compErr}`,
          );
        }
        _taskRunIdForCleanup = null;
      }
      // Fall through so resultData is built, Langfuse span fires, usage reports.
    }
    if (!agentResult.cancelled && emptyText && artifactOnlySuccess) {
      log(
        `[pi-agent-lifecycle] Empty final text from ${provider}/${modelId}, ` +
          `but ${agentResult.visibleArtifactCount || 1} visible canvas artifact(s) rendered — treating turn as complete`,
      );
    }

    // Build canonical complete payload matching Rust SidecarEvent::Complete contract.
    // Required fields per events.rs:88-114: id, sessionId, costUsd, tokenCount, durationMs.
    // Cancelled queries use the dedicated `cancelled` variant (events.rs:116-118).
    const durationMs = Math.round(performance.now() - startTime);
    const inputTokens = agentResult.usage?.inputTokens || 0;
    const outputTokens = agentResult.usage?.outputTokens || 0;
    const costUsd = agentResult.cost?.totalUsd || 0;
    const tokenCount = inputTokens + outputTokens;
    // Composer context gauge: absolute current-window occupancy (from
    // pi-session.mjs contextUsage.tokens) so Pi matches Claude. DISTINCT from
    // inputTokens above — display-only, never reused for tokenCount or the
    // task_run finalOutput (those must stay ACTUAL usage). Falls back to actual
    // uncached input when occupancy is unavailable.
    const contextOccupancy =
      typeof agentResult.contextTokens === "number" &&
      agentResult.contextTokens > 0
        ? agentResult.contextTokens
        : inputTokens;

    // Only emit the normal complete event when we have content to report.
    // The empty-result branch above already emitted its own terminal complete.
    const hasVisibleText =
      !!agentResult.text && agentResult.text.trim().length > 0;

    // Map Pi's StopReason to Orion's IPC stopReason.
    // Pi: "stop"|"length"|"toolUse"|"error"|"aborted" → Orion: "endTurn"|"maxTokens"|"error"
    const piStop = agentResult.piStopReason ?? "stop";
    const orionStopReason =
      piStop === "length"
        ? "maxTokens"
        : piStop === "error"
          ? "error"
          : "endTurn";

    if (agentResult.cancelled) {
      emit({ type: "cancelled", id });
      // IMPL-008.5: finalize run as cancelled.
      if (_taskRunIdForCleanup) {
        try {
          _taskRunsCompleteRun(_taskRunIdForCleanup, { status: "cancelled" });
        } catch (compErr) {
          log(
            `[task-run] pi-path cancelled completeRun failed (non-fatal): ${compErr?.message ?? compErr}`,
          );
        }
        _taskRunIdForCleanup = null;
      }
    } else if (hasVisibleText || artifactOnlySuccess || thinkingOnlySuccess) {
      // WS-B.2: a thinking-only success has no visible text and no artifact, but
      // it MUST still emit a terminal `complete` (endTurn) so the frontend
      // XState machine unwinds — otherwise the turn hangs with neither error
      // nor completion.
      // When output was truncated by the model's token ceiling, emit a warning
      // so the UI can inform the user before the terminal complete event.
      if (hasVisibleText && orionStopReason === "maxTokens") {
        emit({
          type: "toolStarting",
          id,
          toolId: `pi-truncation-${id}`,
          name: "__pi_truncation__",
          input: {
            message: `Output truncated — ${modelId} hit its output token ceiling. Reply "continue" to extend.`,
          },
        });
        emit({
          type: "toolComplete",
          id,
          toolId: `pi-truncation-${id}`,
          name: "__pi_truncation__",
          result: { truncated: true, model: modelId, stopReason: "length" },
          isError: false,
        });
      }

      // VAL-B1 (pi-parity safety-net): final usageUpdate before the canonical
      // complete. Same rationale as the empty-result branch above — Pi
      // providers that finish in a single message_end leave the UI showing
      // mid-stream numbers; emit the final cumulative total so the cost
      // indicator settles on the correct value. Idempotent for providers
      // that already emitted the same number via message_end. Skip when 0.
      if (outputTokens > 0) {
        try {
          emit({ type: "usageUpdate", id, outputTokens });
        } catch (umuErr) {
          log(
            `[pi-agent-lifecycle] safety-net usageUpdate emit failed (non-fatal): ${umuErr?.message ?? umuErr}`,
          );
        }
      }
      const effectiveSessionType = sessionType || options.sessionType;
      const shouldMirrorPiTurn =
        traceContext?.entrypoint === "chat" &&
        runPolicyContext?.userAvailable === true &&
        !NON_INTERACTIVE_PI_SESSION_TYPES.has(effectiveSessionType) &&
        orionStopReason !== "error" &&
        !agentResult.error &&
        !agentResult.errorMessage &&
        !agentResult.errorCode;
      if (shouldMirrorPiTurn) {
        try {
          const finalizedSummaries = ownDataValue(
            agentResult,
            "terminalToolSummaries",
          );
          const finalizedSummaryCount = boundedArrayLength(
            finalizedSummaries,
            MAX_TERMINAL_TOOL_SUMMARIES,
          );
          const terminalSummaries = finalizedSummaryCount !== null &&
              finalizedSummaryCount > 0
            ? finalizedSummaries
            : terminalToolCollector.completedTools;
          const terminalEvidence = normalizeTerminalToolEvidence(terminalSummaries);
          recordPiCompletedTurn({
            conversationId,
            requestId: id,
            runtimeSessionId: reconciledRuntimeSessionId,
            userContent: prompt,
            assistantContent: agentResult.text || "",
            projectSwitchCanonicalTransition,
            toolUses: terminalEvidence.toolUses,
            ...(terminalEvidence.filesTouched.length > 0
              ? { filesTouched: terminalEvidence.filesTouched }
              : {}),
          });
        } catch (mirrorError) {
          if (projectSwitchCanonicalTransition) {
            throw mirrorError;
          }
          log(
            `[pi-agent-lifecycle] canonical context mirror refused (non-fatal): ${mirrorError?.message ?? mirrorError}`,
          );
        }
      }
      emit({
        type: "complete",
        id,
        sessionId: conversationId,
        // Spec 7 (B3/M4): the REAL Pi session id (JSONL header identity) —
        // the frontend stamps conversations.runtime_session_id from this.
        // `sessionId` stays the conversationId for compat. B4: the resume
        // classifier stamps runtimeKind/legacySdkSessionId onto the options
        // bag ('legacy' conversions) — ride them here for the frontend
        // persist; null = kind defaults to 'pi' at the stamper.
        runtimeSessionId: reconciledRuntimeSessionId,
        runtimeKind: options.runtimeKind ?? null,
        legacySdkSessionId: options.legacySdkSessionId ?? null,
        costUsd,
        tokenCount,
        durationMs,
        // Gauge value = occupancy; cache fields zeroed so the frontend sum
        // (uncached + cacheCreation + cacheRead) equals the occupancy.
        inputTokens: contextOccupancy,
        outputTokens,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        stopReason: orionStopReason,
        model: modelId,
        contextWindow: piContextWindow,
      });
      // IMPL-008.5: finalize run as completed. setSessionId before completeRun
      // so the run row carries the Pi conversation id for later resume lookups.
      if (_taskRunIdForCleanup) {
        try {
          _taskRunsSetSessionId(_taskRunIdForCleanup, conversationId);
          _taskRunsCompleteRun(_taskRunIdForCleanup, {
            status: "completed",
            finalOutput: {
              sessionId: conversationId,
              costUsd,
              inputTokens,
              outputTokens,
            },
          });
        } catch (compErr) {
          log(
            `[task-run] pi-path completed completeRun failed (non-fatal): ${compErr?.message ?? compErr}`,
          );
        }
        _taskRunIdForCleanup = null;
      }
      shouldScheduleEnrichment =
        orionStopReason !== "error" &&
        !agentResult.errorMessage &&
        !agentResult.errorCode;
    }

    resultData = {
      responseText: agentResult.text || "",
      thinking: agentResult.thinking || "",
      engine: "pi-agent",
      provider,
      modelId,
      cancelled: agentResult.cancelled || false,
      usage: agentResult.usage,
      cost: agentResult.cost,
      visibleArtifactCount: agentResult.visibleArtifactCount || 0,
      visibleArtifact: agentResult.visibleArtifact || null,
    };
  } catch (err) {
    try {
      if (!projectSwitchAccepted) {
        projectSwitchReleaseBeforeAcceptance?.('pi_lifecycle_error');
      }
    } catch {
      /* release is forbidden once preflight accepted */
    }
    log(`[pi-agent-lifecycle] Error: ${err?.message || err}`);
    // Task 9: for known typed codes (OAuth / orion-anthropic transport /
    // model-unresolved / permission), surface the provider-aware, scrubbed
    // diagnostic AS the user-facing `message`; otherwise fall back to the
    // scrubbed raw message. The `code` and recoverability are unchanged.
    //
    // CRITICAL wire contract: the `diagnostic` field is Option<ToolSurfaceDiagnostic>
    // (a STRUCT) in Rust (src-tauri/src/sidecar/events.rs). It must ONLY ever carry
    // the structured object from err.diagnostic (PI_TOOL_SURFACE_MISMATCH evidence) —
    // never a string, or serde fails to deserialize SidecarEvent::Error and
    // manager.rs drops the entire error event (the turn would hang with no error).
    const providerDiagnostic = diagnosticForPiError(err, { provider });
    emit({
      type: "error",
      id,
      code: err?.code || "PI_AGENT_ERROR",
      message:
        providerDiagnostic?.message ??
        scrubCredentialShapes(err?.message || String(err)),
      recoverable: false,
      ...(err?.diagnostic ? { diagnostic: err.diagnostic } : {}),
    });
    // VAL-031: an unhandled throw from a Pi BYOK provider that classifies as
    // auth/quota — emit a byokCredentialFailure event for the fallback banner.
    // Detection only (AI-WITH-YOU gate). No-op when this provider is not BYOK.
    maybeEmitByokCredentialFailure(
      emit,
      { engine: "pi", provider, error: err, statusCode: err?.status ?? null },
      log,
    );
    // IMPL-008.5: finalize run as failed on any unhandled throw from the
    // piAgentQuery call. Mirrors handler.mjs:3369 outer-catch pattern.
    if (_taskRunIdForCleanup) {
      try {
        _taskRunsCompleteRun(_taskRunIdForCleanup, {
          status: "failed",
          error: err?.message || String(err),
        });
      } catch (compErr) {
        log(
          `[task-run] pi-path failed-state completeRun threw (non-fatal): ${compErr?.message ?? compErr}`,
        );
      }
      _taskRunIdForCleanup = null;
    }
    return null;
  } finally {
    deleteActiveQuery(id);
    // IMPL-008.5 PHASE 3: defensive cleanup — drops any pending text/thinking
    // buffer that didn't get flushed via text_end/thinking_end (abort paths,
    // mid-stream errors). No-op when the buffer already flushed naturally.
    try {
      _clearPiEventAccumulator(id);
    } catch {
      /* non-fatal */
    }
    // VAL-C1 (pi-parity): belt-and-braces — close any api-turn span left
    // dangling. pi-session.mjs's own finally block already handles this,
    // but if the dynamic import of pi-session.mjs throws before the call
    // proceeds far enough to mutate the tracker, this stays a no-op.
    if (apiTurnTracker?.currentTurnSpan) {
      try {
        apiTurnTracker.currentTurnSpan.end();
      } catch {
        /* non-fatal */
      }
      apiTurnTracker.currentTurnSpan = null;
    }
  }

  // Usage reporting (fire-and-forget)
  if (resultData?.usage) {
    const durationMs = performance.now() - startTime;
    if (usageReportPrefix === false) {
      // SPEC6-GATE-1: `false` is the STRUCTURAL suppress sentinel — the
      // entrypoint (ccw today) is unbilled by contract, not by
      // provider-config accident. null/undefined keeps the interactive
      // default report; a string prefixes it (cron: 'cron-pi').
      log(
        `[pi-agent-lifecycle] usage report suppressed (usageReportPrefix:false — structurally unbilled entrypoint)`,
      );
    } else {
      reportPiUsage({
        model: modelId,
        provider,
        inputTokens: resultData.usage.inputTokens || 0,
        outputTokens: resultData.usage.outputTokens || 0,
        costUsd: resultData.cost?.totalUsd || 0,
        // Spec 6 (B3, M20): entrypoint-scoped request-id prefix (D1 unique
        // partial index — every billing path keeps a unique prefix).
        ...(usageReportPrefix ? { requestIdPrefix: usageReportPrefix } : {}),
      }).catch((err) =>
        log(`[pi-agent-lifecycle] Usage reporting failed: ${err?.message}`),
      );
    }

    resultData.inputTokens = resultData.usage.inputTokens || 0;
    resultData.outputTokens = resultData.usage.outputTokens || 0;
    resultData.costUsd = resultData.cost?.totalUsd || 0;
    resultData.durationMs = durationMs;
  }

  // Langfuse tracing (null-safe)
  if (langfuseDeps?.enabled && langfuseDeps?.startObservation && resultData) {
    try {
      const span = langfuseDeps.startObservation(
        `pi-agent-${provider}/${modelId}`,
        {
          input: { query: prompt?.slice(0, 2000) },
          output: { response: resultData.responseText?.slice(0, 5000) },
          metadata: {
            engine: "pi-agent",
            provider,
            modelId,
            ...(traceContext ? { runtime: "pi", ...traceContext } : {}),
          },
        },
      );
      span?.end?.();
    } catch (err) {
      log(`[pi-agent-lifecycle] Langfuse tracing failed: ${err?.message}`);
    }
  }

  // IMPL-3.5: turn:end (Stop) hooks are now handled by the Pi Extension's
  // agent_end handler (fires automatically when the agent finishes a turn).

  // Title generation on first turn
  const turnCount = getTurnCount(conversationId);
  if (turnCount === 1 && resultData && prompt) {
    generateTitle(id, prompt, resultData.responseText).catch((err) =>
      log(`[pi-agent-lifecycle] Title gen failed: ${err?.message}`),
    );
  }

  if (
    shouldScheduleEnrichment &&
    resultData &&
    !resultData.cancelled &&
    prompt &&
    conversationId &&
    (memoryBridge || typeof memoryInvoke === "function") &&
    sessionType !== "subagent" &&
    sessionType !== "utility"
  ) {
    scheduleMemoryEnrichment({
      prompt,
      conversationId,
      memoryBridge:
        memoryBridge && typeof memoryBridge.invoke === "function"
          ? memoryBridge
          : null,
      invoke: memoryInvoke,
      logFn: log,
    });
  }

  checkBalanceWarning(emit, id);
  return resultData;
}
