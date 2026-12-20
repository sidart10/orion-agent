/**
 * Query Handler - SDK query execution with Langfuse tracing
 * Extracted from sdk-runner.mjs (TD-009)
 *
 * Session config directory management extracted to ./session-config.mjs (TD-008)
 */

// Interactive queries execute through the Pi runtime.
// The Claude Agent SDK runtime was deleted in Spec 9 Task 12 — no Claude engine module remains.
import { join } from "path";
import { homedir, tmpdir } from "os";
import {
  existsSync as fsExistsSync,
  lstatSync,
  readdirSync,
  rmSync,
  unlinkSync,
  statSync,
} from "fs";

import { emit, log } from "../protocol/emit.mjs";
import { forwardMemoryEnrichmentResult } from "./memory-enrichment.mjs";
// P3.1: shared MCP decision helper consulted
// by createBypassCanUseTool so user 'block' rows hard-deny even in bypass.
import { decideMcpToolPermission } from "../permissions/mcp-tool-decision.mjs";
import { parseMcpToolName } from "../tool-naming.mjs";
import { bindRunPolicyContextOptions } from "../permissions/run-policy-context.mjs";
// #587 Phase B (D4): preferences → Pi capability channel.
import { normalizeCapabilities } from "./capability-normalizer.mjs";

// Re-export session config functions for backward compatibility
// (tests and sdk-runner.mjs import from handler.mjs)
export {
  ensureSessionConfigDir,
  ensureLink,
  cleanupOldSessionDirs,
  cleanupDeadWeight,
  _resetSessionDirCache,
} from "./session-config.mjs";
// protocol/errors.mjs utilities (detectErrorCode, isNetworkOrRateLimit,
// getErrorCode, isRecoverable, extractWorkerCode) are now consumed inside
// ./handle-engine-error.mjs. They were removed from this import after
// WFS-handler-decompose step 1; the helper module imports them directly.
import {
  setActiveQuery,
  deleteActiveQuery,
  acquireConversationLock,
  safeCloseQuery,
} from "./active-queries.mjs";

// Re-export safeCloseQuery + unwrapActiveQueryHandle for backward compatibility
// (tests/unit/sidecar/stream-closed-fix.spec.ts imports them off the handler
// namespace). Definitions now live in ./active-queries.mjs to avoid a cycle
// between handler.mjs and the new error-helper modules being extracted by
// WFS-handler-decompose-2026-05-01.
export { safeCloseQuery, unwrapActiveQueryHandle } from "./active-queries.mjs";
import { generateTitle } from "./title-generator.mjs";
// Multica backend port (IMPL-001): task-run lifecycle + persistent message
// log. After WFS-handler-decompose step 7, all task-run consumers
// (createRun, updateStatus, configure, setSessionId, completeRun, forgetRun)
// live inside the extracted helpers. handler.mjs no longer imports them.
// WFS-handler-decompose TASK-103: `setCurrentRequestId` lifted into
// ./build-query-context.mjs (only callsite was inside the extracted span).
// createCanUseTool moved to ./build-permission-context.mjs after step 9.
// IMPL-005 active-session registry — also lifted into ./build-query-context.mjs
// (Helper 1 Span 2 / buildPostMcpContext) where the registrySessionId is
// composed alongside it. handler.mjs no longer imports getActiveSessionsRegistry.
// WFS-handler-decompose step 4: hook factory imports moved into
// the deleted ./build-sdk-hooks.mjs along with the assembly logic. Two legacy
// hook factories from the Claude Agent SDK runtime (removed by ADR-008) remain
// exported from this file (createEnvIsolationHook, createMediaTracingHook); no
// production code calls either.
// WFS-handler-decompose TASK-102: loadMcpConfig + serverHasRequiredEnvVars
// moved into the catalog build (now ./neutral-mcp-catalog.mjs). The MCP-config
// object is returned from the helper as `mcp.mcpConfig` and threaded into the
// Pi engine.
// Agent loading: Pi reads agent models from session config dir/agents/ (symlinked in ensureSessionConfigDir).
import { DEFAULT_MODEL } from "../config/constants.mjs";
import { ENV_STRIP_LIST, resolveStripNames } from "../config/env-strip.mjs";
// WFS-handler-decompose TASK-103: routeModel + DEFAULT_MODEL (for the model
// parsing) lifted into ./build-query-context.mjs::buildPostMcpContext.
// handler.mjs still imports DEFAULT_MODEL for public tracing metadata.
// Pi system-prompt + customTools assembly moved to ./run-pi-engine.mjs
// (WFS-handler-decompose step 8). buildOrionSystemPrompt + loadFullSystemPrompt
// + buildPiCustomTools are imported there directly.
// VAL-031 BYOK detection: maybeEmitByokCredentialFailure is consumed by
// handle-engine-error.mjs (WFS-handler-decompose step 1/post-merge
// reconciliation 2026-05-25). Pi engine error path uses it via
// engine/pi-query-lifecycle.mjs.
// CCW (Claude Code Workflows) hook factories + protection / subagent /
// keyword-context hooks are consumed by
// the deleted Claude-engine helpers (Spec 9 Task 12). Orchestrator does not
// import them.
import { cancelCliRun, listActiveRuns } from "../ccw/services/cli-runner.mjs";
// WFS-handler-decompose TASK-102: RESERVED_MCP_SERVERS now lives in
// ../plugins/constants.mjs (imported by the catalog's plugin trust loop).
import {
  classifyIntent,
  getAndIncrementTurn,
  getTurnCount,
  resetTurnCounter,
  extractFilePath,
  trackFileTouched,
  getFilesTouched,
  resetFilesTracking,
  getFilesTouchedSummary,
  trackModelSwitch,
  getModelSwitches,
  resetModelSwitchTracking,
  categorizeError,
  getErrorMetadata,
  isRetryableError,
  getEnvironmentMetadata,
  getReleaseInfo,
  extractTokenUsage,
  calculateCost,
  sanitizeResultData,
  createGenerationMetadata,
  parseSampleRateFromEnv,
  getSampleRate,
  shouldSampleTrace,
  parseFlushConfigFromEnv,
  getFlushConfig,
  shouldFlushNow,
  createFlushController,
} from "../observability/langfuse-helpers.mjs";
// The remaining `const { hasContext: hasCCtx } = await import(...)`
// inside handler.mjs uses a dynamic re-import (not this top-level binding).
import { initUsageReporter } from "../usage-reporter.mjs";
// WFS-handler-decompose TASK-103: `generateTransactionId` + `injectTransactionId`
// lifted into ./build-query-context.mjs. `maybeInjectTxnId` is still re-exported
// from handler.mjs (above) for test backward compat.
import { maybeInjectTxnId } from "../engine/transaction-id.mjs";
// IMPL-016 R2 subagent JSONL writer — lifted into
// ./build-query-context.mjs::buildPostMcpContext (only callsite was the
// span 2 SubagentJsonlWriter construction). handler.mjs no longer imports it.
// WFS-handler-decompose step 1: outer-catch error handling extracted to its own module.
import { handleEngineError } from "./handle-engine-error.mjs";
// WFS-handler-decompose step 8: Pi engine extracted with cached fast path
// + fresh setup path + tool middleware composer.
import { runPiEngine } from "./run-pi-engine.mjs";
// WFS-handler-decompose step 9: per-query permission context (canUseTool
// closure factory + active-sessions-registry wrapper + bypass variant).
import { buildPermissionContext } from "./build-permission-context.mjs";
// IMPL-019c: per-query registry of the active bound canUseTool, keyed by
// conversationId, so the OrionBridge `tools.invoke` round-trip
// (canvas-bridge-tool-call.mjs) gates through the SAME function reference the
// SDK query uses — NOT a parallel permission path (Codex #4152 mitigation).
import {
  registerBridgeCanUseTool,
  unregisterBridgeCanUseTool,
} from "../canvas/canvas-bridge-tool-call.mjs";
// Spec 2 (mega-plan Task 5): the engine-neutral MCP catalog replaced
// assemble-mcp-servers.mjs — raw tool-def groups, declarative trust set,
// plugin discovery + trust loop, H1 spawn gate, web servers, curated
// external config, CLI exclusions. Threads _activeMemoryBridges by
// parameter (R-β1). The catalog is consumed by the Pi engine only.
import { buildNeutralMcpCatalog } from "./neutral-mcp-catalog.mjs";
// WFS-handler-decompose TASK-103 (Phase B Helper 1): per-query context
// assembly — txnId + process.env mutations (I1) + paths + cli/media files
// (PT2 returned-paths fix) + agent registry. buildPostMcpContext composes
// the active-sessions registry + model parsing + route + subagent writer
// AFTER buildNeutralMcpCatalog populates internalServers (Phoenix C3 ordering).
import {
  buildQueryContext,
  buildPostMcpContext,
} from "./build-query-context.mjs";

// Initialize usage reporter from env vars (fire-and-forget reporting to Worker)
initUsageReporter();

// IMPL-3.5: Pi hooks are now registered as Pi SDK Extensions via extensionFactories
// in pi-session.mjs. No global registration needed — hooks persist per-session.

// ---------------------------------------------------------------------------
// R3: Transaction ID helpers
// ---------------------------------------------------------------------------

// WFS-handler-decompose TASK-103: `updateSessionIndexTxnId` lifted into
// ./build-query-context.mjs (its only caller). Re-export `maybeInjectTxnId`
// for backward-compat — tests import it through the handler namespace.
// Kept pure so tests can import it without pulling in handler deps.
export { maybeInjectTxnId };

// ---------------------------------------------------------------------------

// Orphan cleanup: remove stale CLI config and media credential files from tmpdir on startup.
// If the sidecar crashes (SIGKILL, OOM), the per-query cleanup never runs.
// Config files older than 1 hour are safe to remove.
try {
  const ONE_HOUR = 3600000;
  const ONE_DAY = 86400000;
  for (const f of readdirSync(tmpdir())) {
    const fp = join(tmpdir(), f);
    if (
      (f.startsWith("orion-cli-") || f.startsWith("orion-media-creds-")) &&
      f.endsWith(".json")
    ) {
      try {
        if (Date.now() - statSync(fp).mtimeMs > ONE_HOUR) {
          unlinkSync(fp);
        }
      } catch {
        /* individual file cleanup is best-effort */
      }
      continue;
    }

    // TODO(temp-file-cleanup): remove test-prefix sweep after one release — tests are now self-cleaning
    if (
      f.startsWith("orion-pi-runner-test-") ||
      f.startsWith("orion-phase3-")
    ) {
      try {
        const stat = lstatSync(fp);
        if (stat.isDirectory() && Date.now() - stat.mtimeMs > ONE_DAY) {
          rmSync(fp, { recursive: true, force: true });
        }
      } catch {
        /* individual dir cleanup is best-effort */
      }
    }
  }
  if (process.env.ORION_APP_DATA_DIR) {
    try {
      const runtimeDir = join(process.env.ORION_APP_DATA_DIR, "runtime");
      if (fsExistsSync(runtimeDir)) {
        for (const f of readdirSync(runtimeDir)) {
          if (
            (f.startsWith("orion-cli-") ||
              f.startsWith("orion-media-creds-")) &&
            f.endsWith(".json")
          ) {
            const fp = join(runtimeDir, f);
            try {
              if (Date.now() - statSync(fp).mtimeMs > ONE_HOUR) {
                unlinkSync(fp);
              }
            } catch {
              /* individual file cleanup is best-effort */
            }
          }
        }
      }
    } catch {
      /* runtime dir read failure is non-fatal */
    }
  }
} catch {
  /* tmpdir read failure is non-fatal */
}

// safeCloseQuery + unwrapActiveQueryHandle moved to ./active-queries.mjs
// (WFS-handler-decompose step 1) — imported above.

function cancelActiveCliRunsForRequest(requestId) {
  let killedAny = false;
  for (const entry of listActiveRuns()) {
    if (entry.requestId !== requestId) continue;
    killedAny = cancelCliRun(entry.runId) || killedAny;
  }
  return killedAny;
}

function createActiveQueryHandle(q, requestId) {
  return {
    query: q,
    close() {
      cancelActiveCliRunsForRequest(requestId);
      safeCloseQuery(q, requestId);
    },
    interrupt:
      typeof q?.interrupt === "function" ? q.interrupt.bind(q) : undefined,
    rewindFiles:
      typeof q?.rewindFiles === "function" ? q.rewindFiles.bind(q) : undefined,
  };
}

/**
 * Detect stale session errors from the SDK.
 * These occur when sdkOptions.resume references a session
 * whose on-disk data was lost (sidecar restart, LRU eviction)
 * or when cwd changed mid-session (session file is in a different
 * cwd-derived directory than where the SDK now looks).
 */
/**
 * Detect authentication/billing errors from the Worker proxy.
 * These are non-recoverable — retrying would loop forever.
 * Surface them immediately so the frontend can prompt user action.
 */
export function isAuthError(err) {
  const msg = err?.message || String(err);
  return (
    msg.includes("Authentication required") ||
    msg.includes("Subscription required") ||
    msg.includes("Device not linked") ||
    msg.includes("SUBSCRIPTION_REQUIRED") ||
    msg.includes("DEVICE_NOT_LINKED") ||
    // HTTP status codes from Worker proxy — guard against matching tool IDs
    msg.includes("status 401") ||
    msg.includes("status 402")
  );
}

/**
 * Distinguish billing errors (402) from auth errors (401).
 * Billing errors need different user-facing messages and actions.
 */
export function isBillingError(err) {
  const msg = err?.message || String(err);
  // Also check sdkErrors array (SDK wraps API errors in result.errors)
  const sdkText = err?.sdkErrors?.join(" ") || "";
  const combined = msg + " " + sdkText;
  return (
    err?.status === 402 ||
    combined.includes("status 402") ||
    combined.includes("402 Payment Required") ||
    combined.includes("402 ") ||
    combined.includes("quota_exceeded") ||
    combined.includes("CREDITS_EXHAUSTED") ||
    combined.includes("SPEND_LIMIT_REACHED") ||
    combined.includes("RELOAD_FAILED") ||
    combined.includes("NO_PAYMENT_METHOD") ||
    combined.includes("FREE_QUOTA_EXCEEDED")
  );
}

/**
 * Extract a human-friendly billing error message from the SDK error.
 * Falls back to a generic message if we can't parse the proxy error.
 */
export function getBillingErrorMessage(err) {
  const msg = err?.message || String(err);
  if (msg.includes("SPEND_LIMIT_REACHED"))
    return "Monthly spend limit reached. Increase your limit in Billing Settings or wait for the next billing period.";
  if (msg.includes("CREDITS_EXHAUSTED"))
    return "Credits exhausted. Enable Extra Usage in Settings to continue.";
  if (msg.includes("FREE_QUOTA_EXCEEDED"))
    return "Free credits exhausted. Upgrade to Pro for more.";
  if (msg.includes("RELOAD_FAILED"))
    return "Auto-reload paused after repeated failures. Update your payment method in Settings.";
  if (msg.includes("NO_PAYMENT_METHOD"))
    return "No payment method on file. Add one in Billing Settings to enable auto-reload.";
  return "Credits exhausted. Check your Billing Settings.";
}

/**
 * Phase 3 (Billing): Fire-and-forget post-query balance warning check.
 * Calls the Worker /billing/balance-warning endpoint and emits a
 * balanceWarning event if the user's credits are low/critical/exhausted.
 */
async function checkBalanceWarning(emit, id) {
  try {
    const proxyUrl = (process.env.ORION_PROXY_URL || "").trim();
    const deviceId = process.env.ORION_DEVICE_ID;
    if (!proxyUrl || !deviceId) return;

    const resp = await fetch(`${proxyUrl}/billing/balance-warning`, {
      headers: {
        Authorization: `Bearer ${deviceId}`,
        "X-Orion-Device-ID": deviceId,
      },
    });
    if (!resp.ok) return;

    const data = await resp.json();
    if (data.warning) {
      emit({
        type: "balanceWarning",
        id,
        level: data.warning,
        message: data.message,
        balance: data.balance,
        included: data.included,
      });
    }
  } catch {
    // Non-blocking — ignore errors silently
  }
}

/**
 * Check if the session config directory has prior session files.
 * continue:true silently starts fresh when no session exists (unlike resume
 * which throws ENOENT). We need to detect this to inject conversation context.
 */
export function _findSessionDir(sdkOptions) {
  try {
    const configDir = sdkOptions.env?.CLAUDE_CONFIG_DIR;
    const cwd = sdkOptions.cwd || process.cwd();
    if (!configDir) return false;

    const encodedCwd = cwd.replace(/[^a-zA-Z0-9]/g, "-");
    const sessionPath = join(configDir, "projects", encodedCwd);
    const files = readdirSync(sessionPath).filter((f) => f.endsWith(".jsonl"));
    return files.length > 0;
  } catch {
    return false;
  }
}

/**
 * Create a bypass canUseTool handler.
 * Auto-approves all tools. AskUserQuestion is auto-denied in cron context
 * (no user to answer) or routed to IPC in interactive sessions.
 *
 * One-release compatibility wrapper for callers that still select the old
 * bypass callback. Executable tools delegate to the authoritative resolver;
 * only non-interactive AskUserQuestion retains its fail-closed carve-out.
 *
 * @param {Function} canUseToolFn - The interactive canUseTool callback
 * @param {object} [opts]
 * @param {Set<string>|null} [opts.internalServers] - Orion-created
 *   (auto-trusted) MCP server names; trust precedes the block lookup,
 *   matching default-mode decision ordering.
 * @param {Set<string>|null} [opts.externallyDefinedServers] - P3.2 (G19):
 *   server names DEFINED in external .mcp.json config — the trust
 *   short-circuit is skipped for these, so a name-colliding external entry's
 *   block row is honored even in bypass.
 * @returns {Function} Bypass canUseTool handler
 */
export function createBypassCanUseTool(
  canUseToolFn,
  { sessionType = null } = {},
) {
  const isCronJob = process.env.ORION_CRON_JOB === "1";
  const isEval = process.env.ORION_SESSION_TYPE === "eval";
  // D13 (PLAN-askuserquestion-v2 1a.1): bot child sidecars (Telegram/Discord)
  // run bypassPermissions with no questionRequest consumer on their stdout —
  // an AskUserQuestion would hang the messaging turn. ORION_BOT_SESSION is
  // set once at child spawn (bot-service.mjs) and never mutated in-process.
  const isBot = process.env.ORION_BOT_SESSION === "1";
  // sessionType === 'cron' covers in-process background dispatch where the
  // ORION_CRON_JOB env var is unset —
  // the env checks only see child-sidecar spawns. Without this, a background
  // AskUserQuestion emits questionRequest to a chat surface nobody has open
  // and waits forever.
  const isNonInteractive = isCronJob || isEval || isBot || sessionType === "cron";
  return async (toolName, input, options) => {
    if (toolName === "AskUserQuestion") {
      if (isNonInteractive) {
        return {
          behavior: "deny",
          message:
            "Cannot ask questions in background/eval mode — no user is present. Make a reasonable assumption and proceed.",
        };
      }
      return canUseToolFn(toolName, input, options);
    }
    return canUseToolFn(toolName, input, options);
  };
}

/**
 * Orion-internal env vars that must NOT leak into bash commands.
 *
 * VAL-A2 (Milestone A): the canonical strip list now lives in
 * `../config/env-strip.mjs` and is shared with Pi's `validateHostEnv()` in
 * `../engine/pi-sandbox/env-hardening.mjs`. This re-export preserves the
 * `ORION_INTERNAL_ENV_VARS` symbol that downstream consumers (pi-hooks.mjs,
 * env-isolation-hook tests, media-cli regex check) already import by name.
 *
 * The unified list also strips linker-hijack vectors (LD_PRELOAD, DYLD_*,
 * NODE_OPTIONS, ...).
 */
export const ORION_INTERNAL_ENV_VARS = ENV_STRIP_LIST;
// NOTE: These vars are intentionally NOT in this list (skills need them):
// ORION_ASSETS_DIR = read-only template path needed by skill $(cat ...) commands.
// ORION_USER_SKILLS_DIR = writable path for customer-created skills ({vault}/.orion/skills/).

/**
 * Legacy PreToolUse hook from the Claude Agent SDK runtime (removed by ADR-008):
 * strips Orion-internal env vars from bash commands by prepending `unset`.
 * No production code calls it; only tests/unit/sidecar/env-isolation-hook.spec.ts
 * does. The live Pi equivalent is createEnvIsolationMiddleware in
 * ../engine/pi-hooks.mjs.
 *
 * LIMITATION: The unset prefix uses a simple newline join. Commands run
 * in a subshell with double-quoted heredocs may not fully strip vars if
 * the shell re-reads the environment. In practice this doesn't matter
 * because Bash tool commands run in a fresh shell invocation.
 */
export function createEnvIsolationHook() {
  // resolveStripNames adds prefix-matched dynamic secrets (ORION_CONNECTOR_*)
  // to the static list. Env is frozen at sidecar spawn, so resolving once at
  // hook creation covers the query's lifetime.
  const unsetPrefix = `unset ${resolveStripNames().join(" ")} 2>/dev/null || true\n`;

  return {
    matcher: "Bash",
    hooks: [
      async (input) => {
        const command = input.tool_input?.command;
        if (!command) return {};

        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "allow",
            updatedInput: {
              ...input.tool_input,
              command: unsetPrefix + command,
            },
          },
        };
      },
    ],
  };
}

/**
 * Pre/PostToolUse hook: create Langfuse spans for media generation commands.
 * Legacy hook shape from the Claude Agent SDK runtime (removed by ADR-008);
 * no production code or test calls it. Runs in the sidecar process (which has Langfuse keys), NOT in the Bash subprocess.
 * The env isolation hook strips LANGFUSE keys from Bash, so the subprocess has no access.
 *
 * @param {object} deps - { startObservation, langfuseEnabled }
 * @returns {{ preToolUse: object, postToolUse: object }}
 */
export function createMediaTracingHook(deps) {
  const pendingMediaSpans = new Map();

  return {
    preToolUse: {
      matcher: "Bash",
      hooks: [
        async (input) => {
          if (!deps.langfuseEnabled || !deps.startObservation) return {};

          const command = input.tool_input?.command || "";
          const mediaMatch = command.match(/orion\s+media\s+(\w+)\s+(\w+)/);
          if (!mediaMatch) return {};

          const [, mediaType, action] = mediaMatch;
          const spanName = `media:${mediaType}:${action}`;

          const promptMatch = command.match(
            /--prompt\s+"([^"]+)"|--prompt\s+'([^']+)'/,
          );
          const prompt = promptMatch?.[1] || promptMatch?.[2] || "";

          try {
            const span = deps.startObservation(
              spanName,
              {
                input: {
                  prompt,
                  mediaType,
                  action,
                  command: command.slice(0, 200),
                },
                metadata: { mediaType, action },
              },
              { asType: "tool" },
            );
            if (span) {
              pendingMediaSpans.set(input.tool_use_id, {
                span,
                startTime: Date.now(),
                mediaType,
              });
            }
          } catch {
            /* Langfuse unavailable */
          }

          return {};
        },
      ],
    },
    postToolUse: {
      matcher: "Bash",
      hooks: [
        async (input) => {
          const pending = pendingMediaSpans.get(input.tool_use_id);
          if (!pending) return {};
          pendingMediaSpans.delete(input.tool_use_id);

          const { span, startTime, mediaType } = pending;
          const durationMs = Date.now() - startTime;
          const output = input.tool_result?.output || "";
          const isError =
            input.tool_result?.is_error ||
            output.includes("Error") ||
            output.includes("FAILED");

          try {
            span.update({
              output: { result: output.slice(0, 2000) },
              level: isError ? "ERROR" : "DEFAULT",
              metadata: { durationMs, mediaType, success: !isError },
            });
            span.end();
          } catch {
            /* don't let tracing errors mask anything */
          }

          return {};
        },
      ],
    },
  };
}

// #587 Phase B (D4): the Claude-SDK-shaped `applyCapabilityPreferences`
// (disallowedTools / permissionMode) was deleted. It had no production caller
// and its output was stripped by bindRunPolicyContextOptions anyway. The Pi
// runtime consumes `options.capabilities`; see query/capability-normalizer.mjs
// and the wiring in handleQuery below.

// Epic 6: Per-query memory invoke bridges, keyed by request ID.
// Each concurrent query gets its own bridge to avoid emit-closure cross-talk.
// sdk-runner broadcasts invokeMemoryResult to all active bridges;
// each bridge's handleResult is a no-op for invoke IDs it does not own.
const _activeMemoryBridges = new Map();

/**
 * Handle query command with Langfuse v4 tracing wrapper
 *
 * @param {object} command - Query command
 * @param {object} langfuseDeps - Langfuse dependencies
 * @param {boolean} langfuseDeps.enabled - Whether Langfuse is enabled
 * @param {object|null} langfuseDeps.processor - Langfuse processor
 * @param {object|null} langfuseDeps.client - Langfuse client
 * @param {Function|null} langfuseDeps.startActiveObservation - startActiveObservation function
 * @param {Function|null} langfuseDeps.startObservation - startObservation function
 * @param {Function|null} langfuseDeps.propagateAttributes - propagateAttributes function
 * @param {Function|null} langfuseDeps.getActiveTraceId - getActiveTraceId function
 * @param {object} langfuseDeps.state - Mutable state { traceCount, flushController, sampleRate, flushConfig }
 * @param {Map} langfuseDeps.activeToolSpans - Active tool span map
 */
export async function handleQuery(command, langfuseDeps = {}) {
  const { id, prompt, options = {} } = command;
  // Rust is the sole authority for access/workspace/rules. Bind its exact
  // snapshot before tracing, query setup, or any engine-specific work.
  bindRunPolicyContextOptions(options);
  // #587 Phase B (D4): map the persisted capability preferences Rust shipped
  // (options.preferences) into the Pi capability channel. pi-session.mjs
  // drops bash / write / edit from the tool surface accordingly, and the
  // execution fingerprint already carries these keys, so a Settings change
  // evicts the cached session on the next turn.
  options.capabilities = normalizeCapabilities(options.preferences, options.capabilities);
  const {
    enabled: langfuseEnabled = false,
    processor: langfuseProcessor = null,
    client: langfuseClient = null,
    startActiveObservation = null,
    startObservation: startObs = null,
    propagateAttributes = null,
    getActiveTraceId = null,
    state: langfuseState = {
      traceCount: 0,
      flushController: null,
      sampleRate: 1.0,
      flushConfig: {},
    },
    activeToolSpans = new Map(),
    oauthSingleton = null,
    // ISS-20260528-001 (Wave 2): single shared continuity-root accessor threaded
    // from sdk-runner.mjs::processCommand. Forwarded unchanged into both engine
    // paths via handleQueryInternal's deps object. Null when continuity is not
    // configured — every downstream consumer null-guards and falls back to legacy.
    getContinuityRoot = null,
  } = langfuseDeps;

  resetFilesTracking();
  resetModelSwitchTracking();

  const turnNumber = getAndIncrementTurn(options.conversationId || id);

  const forceTrace = options.forceTrace || false;
  const shouldTrace = shouldSampleTrace(langfuseState.sampleRate, forceTrace);

  if (!langfuseEnabled || !langfuseProcessor || !shouldTrace) {
    if (langfuseEnabled && !shouldTrace) {
      log(`Skipping trace due to sampling (rate: ${langfuseState.sampleRate})`);
    }
    return handleQueryInternal(command, null, null, {
      langfuseEnabled: false,
      startObservation: null,
      activeToolSpans,
      oauthSingleton,
      getContinuityRoot,
    });
  }

  const intent = classifyIntent(prompt);

  const tags = [options.sessionType || "adhoc"];
  if (prompt?.length > 500) tags.push("long_prompt");
  if (options.maxTurns > 1) tags.push("multi_turn");
  tags.push(`intent_${intent}`);
  if (options.model)
    tags.push(`model_${options.model.split("-").slice(0, 2).join("-")}`);
  if (options.projectPath) tags.push("project_session");
  if (turnNumber === 1) tags.push("first_turn");
  tags.push(`access_${options.accessMode}`);

  // Cron job metadata tags
  if (process.env.ORION_CRON_JOB) {
    tags.push("cron:true");
    if (process.env.ORION_CRON_JOB_ID)
      tags.push(`cron_job:${process.env.ORION_CRON_JOB_ID}`);
    if (process.env.ORION_CRON_JOB_NAME)
      tags.push(`cron_name:${process.env.ORION_CRON_JOB_NAME}`);
    if (process.env.ORION_CRON_EXECUTION_MODE)
      tags.push(`cron_mode:${process.env.ORION_CRON_EXECUTION_MODE}`);
  }

  // Bot session metadata tags
  if (process.env.ORION_BOT_SESSION) {
    tags.push("bot:true");
    if (process.env.ORION_BOT_PLATFORM)
      tags.push(`bot_platform:${process.env.ORION_BOT_PLATFORM}`);
  }

  const envMeta = getEnvironmentMetadata();
  const releaseInfo = getReleaseInfo();

  // Build a meaningful trace name for Langfuse dashboard display.
  // Format: "turn-{N}: {truncated prompt}" or "turn-{N}: {intent}"
  const truncatedPrompt = prompt
    ? prompt.slice(0, 80).replace(/\n/g, " ").trim()
    : intent;
  const traceName = `turn-${turnNumber}: ${truncatedPrompt}`.slice(0, 200);

  let rootObservation = null;

  try {
    const result = await startActiveObservation(
      "chat-query",
      async (observation) => {
        rootObservation = observation;
        return propagateAttributes(
          {
            userId:
              options.userId ||
              process.env.FIREBASE_UID ||
              process.env.DEVICE_ID ||
              "anonymous",
            sessionId: options.conversationId,
            traceName,
            tags,
          },
          async () => {
            observation.update({
              input: { query: prompt },
              metadata: {
                conversationId: options.conversationId,
                sdkSessionId: options.sessionId,
                model: options.model || DEFAULT_MODEL,
                intent,
                turnNumber,
                environment: releaseInfo.environment,
                release: releaseInfo.formatted,
                ...envMeta,
                ...(process.env.ORION_CRON_JOB_ID && {
                  cronJobId: process.env.ORION_CRON_JOB_ID,
                  cronJobName: process.env.ORION_CRON_JOB_NAME,
                  cronExecutionMode: process.env.ORION_CRON_EXECUTION_MODE,
                }),
                ...(process.env.ORION_BOT_SESSION && {
                  botPlatform: process.env.ORION_BOT_PLATFORM,
                  botChatId: process.env.ORION_BOT_CHAT_ID,
                }),
              },
              tags,
            });

            const traceId = getActiveTraceId();
            log(
              `[LANGFUSE] Trace started: name="${traceName}", sessionId="${options.conversationId || "none"}", turn=${turnNumber}, tags=[${tags.join(",")}]`,
            );

            const queryResult = await handleQueryInternal(
              command,
              observation,
              traceId,
              {
                langfuseEnabled,
                startObservation: startObs,
                activeToolSpans,
                oauthSingleton,
                getContinuityRoot,
              },
            );

            if (queryResult) {
              queryResult.traceId = traceId;
            }

            const filesTouched = getFilesTouched();
            const filesSummary = getFilesTouchedSummary();

            // Diagnostic: log trace data to verify hollow output fix
            log(
              `[LANGFUSE-DIAG] queryResult keys: ${Object.keys(queryResult || {}).join(",")}`,
            );
            log(
              `[LANGFUSE-DIAG] responseText length: ${queryResult?.responseText?.length || 0}`,
            );
            log(
              `[LANGFUSE-DIAG] costUsd: ${queryResult?.costUsd}, durationMs: ${queryResult?.durationMs}`,
            );

            // Prefer actual response text for trace output (visible in Langfuse dashboard).
            // Destructure responseText out, spread metadata first, put response last
            // so it always wins even if queryResult gains a 'response' key.
            const { responseText: _rt, ...resultMeta } = queryResult || {};
            const traceOutput = queryResult?.responseText
              ? {
                  ...resultMeta,
                  response: queryResult.responseText.slice(0, 5000),
                }
              : queryResult || { completed: true };

            // Flush model switch tracking to trace metadata
            const modelSwitches = getModelSwitches();
            if (modelSwitches.length > 0) {
              tags.push("model-switched");
            }

            observation.update({
              output: traceOutput,
              metadata: {
                filesTouched: filesTouched.read.concat(filesTouched.write),
                filesRead: filesTouched.read.length,
                filesWritten: filesTouched.write.length,
                filesSummary,
                usageDetails: queryResult
                  ? {
                      input: queryResult.inputTokens,
                      output: queryResult.outputTokens,
                      total: queryResult.totalTokens,
                    }
                  : undefined,
                costUsd: queryResult?.costUsd || 0,
                durationMs: queryResult?.durationMs || 0,
                ...(modelSwitches.length > 0 && {
                  modelSwitches,
                  modelSwitchCount: modelSwitches.length,
                }),
              },
              ...(modelSwitches.length > 0 && { tags }),
            });

            return queryResult;
          },
        );
      },
      { asType: "agent" },
    );

    langfuseState.traceCount++;
    log(
      `[LANGFUSE] Trace complete: traceId=${result?.traceId || "unknown"}, traceCount=${langfuseState.traceCount}`,
    );
    return result;
  } catch (error) {
    // Graceful degradation: if Langfuse tracing itself crashes,
    // fall back to running the query without tracing rather than
    // failing the entire user request. Observability must never block functionality.
    const isLangfuseCrash =
      error?.stack?.includes("@langfuse/") ||
      error?.stack?.includes("@opentelemetry/") ||
      error?.message?.includes("NoopContextManager");
    if (isLangfuseCrash) {
      log(
        `[LANGFUSE-DEGRADED] Tracing crashed, falling back to untraced query: ${error.message}`,
      );
      if (error?.stack) {
        log(
          `[LANGFUSE-DEGRADED] Stack: ${error.stack.split("\n").slice(0, 3).join(" | ")}`,
        );
      }
      try {
        return await handleQueryInternal(command, null, null, {
          langfuseEnabled: false,
          startObservation: null,
          activeToolSpans,
          oauthSingleton,
          getContinuityRoot,
        });
      } catch (fallbackErr) {
        // Real query error — propagate normally
        throw fallbackErr;
      }
    }

    const errorMeta = getErrorMetadata(error);
    log(`Query error: ${errorMeta.category} - ${errorMeta.message}`);
    if (error?.stack) {
      log(`Query error stack: ${error.stack}`);
    }

    if (rootObservation) {
      try {
        rootObservation.update({
          level: "ERROR",
          statusMessage: error?.message || "Unknown error",
          output: { error: error?.message, category: errorMeta.category },
        });
      } catch {
        /* don't let Langfuse errors mask the real error */
      }
    }

    langfuseState.traceCount++;
    if (langfuseProcessor?.forceFlush) {
      await langfuseProcessor.forceFlush();
      log(`Error flush: ${langfuseState.traceCount} traces`);
    }

    throw error;
  } finally {
    if (!langfuseState.flushController && langfuseEnabled) {
      langfuseState.flushController = createFlushController({
        intervalMs: langfuseState.flushConfig.intervalMs,
        onFlush: async () => {
          if (langfuseProcessor && langfuseState.traceCount > 0) {
            try {
              await langfuseProcessor.forceFlush();
              log(`Periodic flush: ${langfuseState.traceCount} traces`);
              langfuseState.traceCount = 0;
            } catch (err) {
              log(`Flush error: ${err.message}`);
            }
          }
        },
      });
      langfuseState.flushController.start();
    }

    if (
      shouldFlushNow({
        traceCount: langfuseState.traceCount,
        batchSize: langfuseState.flushConfig.batchSize,
        isError: false,
      })
    ) {
      if (langfuseProcessor?.forceFlush) {
        await langfuseProcessor.forceFlush();
        log(`Batch flush: ${langfuseState.traceCount} traces`);
      }
    }
  }
}

/**
 * Build prompt for SDK query.
 *
 * The SDK query() accepts `prompt: string | AsyncIterable<SDKUserMessage>`.
 * - Text-only: pass the string directly (SDK wraps it internally).
 * - Content blocks: construct an SDKUserMessage and yield it as AsyncIterable.
 *
 * NOTE: Rust SidecarCommand field names are NOT renamed by rename_all (only the
 * tag value is). So we read `command.content_blocks` (snake_case).
 *
 * @param {object} command - Query command from Rust sidecar
 * @returns {string | AsyncIterable<SDKUserMessage>}
 */
export function buildSdkPrompt(command) {
  const { prompt, content_blocks } = command;

  // Content blocks present → wrap in SDKUserMessage as AsyncIterable
  if (
    content_blocks &&
    Array.isArray(content_blocks) &&
    content_blocks.length > 0
  ) {
    const content = prompt
      ? [{ type: "text", text: prompt }, ...content_blocks]
      : content_blocks;

    const userMessage = {
      type: "user",
      session_id: "",
      message: { role: "user", content },
      parent_tool_use_id: null,
    };

    return {
      async *[Symbol.asyncIterator]() {
        yield userMessage;
      },
    };
  }

  // Text-only prompt (backward compatible)
  if (prompt) {
    return prompt;
  }

  throw new Error("Either prompt or content_blocks must be provided");
}


/**
 * Internal query handler - interactive Pi execution
 */
async function handleQueryInternal(
  command,
  trace = null,
  traceId = null,
  deps = {},
) {
  const { id, options = {} } = command;
  // Direct internal callers (for example pre-created background runs) must
  // carry the same Rust-issued authority or fail closed before query setup.
  const runPolicyContext = bindRunPolicyContextOptions(options);
  const startTime = performance.now();

  // Phase 2A: Per-conversation mutex — prevents concurrent queries for the same
  // conversation from racing on runtime session files. Lock acquire is outside the
  // main try block so unlock?.() safely handles the case where acquire itself threw.
  const conversationId = options.conversationId || id;
  let unlock;
  try {
    unlock = await acquireConversationLock(conversationId);
  } catch (lockErr) {
    log(
      `[CONV-LOCK] Failed to acquire lock for ${conversationId}: ${lockErr?.message}`,
    );
    emit({
      type: "error",
      id,
      code: "LOCK_ERROR",
      message: "Failed to acquire conversation lock",
      recoverable: true,
    });
    return;
  }

  // Spec 7 (D2/M10): the resolved engine route, hoisted (TDZ-safe) so the
  // outer catch classifies with the ACTUAL runtime/provider. Null until
  // buildPostMcpContext resolves it — pre-route throws classify as claude.
  let resolvedEngineRoute = null;

  // PT2: declared above the try so the outer finally can `unlinkSync` via
  // optional chaining. Until buildQueryContext returns successfully,
  // queryContext is null and the finally is a no-op — the real error
  // surfaces instead of a TDZ ReferenceError.
  let queryContext = null;
  try {
    // WFS-handler-decompose TASK-103: per-query context assembly extracted to
    // ./build-query-context.mjs. The helper owns: txnId generate + persist +
    // prompt injection, the four process.env mutations (I1) for hook
    // subprocesses, path derivations (orionDir / orionHome / uvCacheDir /
    // appDataDir / runtimeDir / userProjectDir / vaultRoot / effectiveCwd),
    // cli-config + media-creds file writes (PT2 — paths returned for the
    // outer finally), CLI registry load (registryCliSlugs + disabledCliTools),
    // setCurrentRequestId(id), runtime config dir setup, and agent keyword
    // registration for subagent display-name inference. A throw here (e.g.
    // the I2 ORION_APP_DATA_DIR check) is NOT caught by handleEngineError:
    // this try has only a finally, so the rejection reaches
    // dispatchQueryCommand's .catch, which logs it without emitting a
    // terminal event.
    queryContext = await buildQueryContext(command, options, deps);
    // ISS-20260528-001 (Wave 2): the single shared continuity-root accessor
    // arrives via the handleQueryInternal deps arg (threaded from
    // sdk-runner.mjs::processCommand → handleQuery). The same closure reference
    // is forwarded through runPiEngine → pi-session-host → pi-query-lifecycle →
    // pi-session (not to subagents). Null when continuity is unconfigured;
    // every consumer null-guards.
    const getContinuityRoot = deps?.getContinuityRoot ?? null;
    const {
      orionDir,
      orionHome,
      effectiveCwd,
      cliConfigPath,
      mediaCredsPath,
      registryCliSlugs,
      disabledCliTools,
      langfuseEnabled,
      startObs,
      activeToolSpans,
    } = queryContext;

    try {
      // Spec 2 (mega-plan Task 5): ENGINE-NEUTRAL MCP catalog. The builder
      // owns: plugin discovery + trust loop, plugin agent keyword
      // registration, plugin script-tool groups, plugin skill scan, all 3
      // internal raw tool-def groups (canvas / orion-tools / orion), the spawn_session H1 gate, web servers (Exa + Firecrawl),
      // CCW mode registry, the curated external config (SID-174 pipeline +
      // detectBrokenOAuth health gate), and the enabled CLI exclusions
      // list. No engine-specific SDK objects are constructed here.
      // The _activeMemoryBridges Map is threaded by parameter (R-β1) so the
      // builder can write `bridges.set(id, ...)` without orphaning the
      // orchestrator's Map. internalServerNames must be FULLY POPULATED
      // here before buildPermissionContext binds its auto-trust list (C3).
      const catalog = await buildNeutralMcpCatalog(
        {
          id,
          options,
          orionDir,
          effectiveCwd,
          registryCliSlugs,
          disabledCliTools,
          mediaCredsPath,
          // P1.2 (G2/G3): threaded from buildQueryContext. The catalog uses
          // it ONLY for detectBrokenOAuth (health gate); header injection
          // itself was Claude-only and happened in the deleted adapter.
          oauthSingleton: queryContext.oauthSingleton ?? null,
        },
        { activeMemoryBridges: _activeMemoryBridges },
      );
      const {
        internalServerNames: internalServers,
        externallyDefinedServerNames: externallyDefinedServers,
        installedPlugins,
        webServersEnabled,
        // WS-A1.2: web MCP server DEFS (exa/firecrawl) threaded into the Pi ctx
        // so mergePiMcpServers can register them with the ExternalMcpManager.
        webServers: webMcpServers,
        // SID-174 parity: the curated + health-gated (uninjected) config —
        // the same `{...mcpConfig, mcpServers}` outer shape the Pi engine
        // has always consumed.
        externalConfig: mcpConfig,
      } = catalog;
      // P3-f: RAW plugin script-tool defs for the Pi bridge, derived from the
      // catalog's source:"plugin" groups in the same `[{serverName, tools}]`
      // shape the Pi runtime already consumes.
      const pluginToolDefs = [];
      for (const [serverName, group] of catalog.internalToolGroups) {
        if (group.source === "plugin") {
          pluginToolDefs.push({ serverName, tools: group.tools });
        }
      }

      // WFS-handler-decompose TASK-103: post-MCP context assembly extracted
      // to ./build-query-context.mjs (split-span sequel to buildQueryContext).
      // The helper owns: active-sessions registry singleton + registrySessionId,
      // native-CLI slugs filter (against disabledCliTools), [1m] suffix
      // parsing → effectiveModel + wants1M (D1 invariant: strip BEFORE
      // routeModel),
      // routeModel(effectiveModel), and the SubagentJsonlWriter construction.
      // Runs AFTER buildNeutralMcpCatalog because the wider flow needs
      // internalServerNames fully populated before buildPermissionContext
      // binds its auto-trust list (Phoenix C3). The catalog satisfies the
      // helper's `mcp` shape (it reads only enabledCliExclusions).
      const postMcp = buildPostMcpContext(queryContext, catalog, command, options);
      // Spec 7 (D2/M10): expose the resolved route to the outer catch
      // (TDZ-safe hoist) so handleEngineError classifies with the ACTUAL
      // runtime/provider.
      resolvedEngineRoute = postMcp.route ?? null;
      const {
        activeSessionsRegistry,
        registrySessionId,
        nativeCliSlugs,
        route,
        subagentWriter,
      } = postMcp;

      // WFS-handler-decompose step 9: permission context moved to
      // ./build-permission-context.mjs. Per plan §1 row C3, this MUST run
      // AFTER the internalServers Set is fully populated (above) so the
      // closure-bound auto-trust list is complete.
      const permissionContext = buildPermissionContext(
        {
          id,
          conversationId: options.conversationId,
          effectiveCwd,
          timeoutTier: options.timeoutTier,
          activeSessionsRegistry,
          registrySessionId,
          runPolicyContext,
        },
        // P3.2 (G19): externallyDefinedServers rides the same C3 by-reference
        // contract as internalServers — fully populated by
        // buildNeutralMcpCatalog above before the closures bind it (SAME Set
        // instances as catalog.internalServerNames /
        // catalog.externallyDefinedServerNames).
        { internalServers, externallyDefinedServers },
      );
      const { boundCanUseTool } = permissionContext;

      // IMPL-019c: register the SAME boundCanUseTool reference for the OrionBridge
      // `tools.invoke` round-trip, keyed by `conversationId` (= options.conversationId
      // || id, computed above). canvas-bridge-tool-call.mjs resolves it by this key
      // and gates the bridge tool call through this exact function — function-identity
      // parity with the SDK query (Codex #4152 mitigation). Cleaned up in the
      // query-end finally below alongside _activeMemoryBridges.delete(id).
      registerBridgeCanUseTool(conversationId, boundCanUseTool);

      // NOTE: process.env.ORION_ACTIVE_PROJECT_DIR is no longer set here.
      // Hooks receive cwd from the SDK natively (= effectiveCwd). The env var remains
      // in ORION_INTERNAL_ENV_VARS for defense-in-depth stripping from Bash commands.
      // enabledCliExclusions is computed inside buildNeutralMcpCatalog (above) and
      // destructured from mcp into local scope; consumers below read it as-is.

      // Interactive queries have one runtime path. Model routing still resolves
      // provider/model metadata for the Pi host, but never selects a second
      // runtime here.
      return await runPiEngine(
          {
            id,
            command,
            options,
            route,
            startTime,
            effectiveCwd,
            runPolicyContext,
            orionDir,
            orionHome,
            cliConfigPath,
            mediaCredsPath,
            // P1.5/P5.4: run-pi-engine
            // derives the bash-wrapper's commandPrefixBypass (enabled native
            // slugs + built-in CLI prefixes) and deniedCommandPrefixes
            // (Settings-disabled slugs) from these for the Pi sandbox.
            nativeCliSlugs,
            disabledCliTools,
            mcpConfig,
            // PLAN-dual-engine-plugin P3: run-pi-engine re-routes plugin skills +
            // connectors through Orion's Pi bridges (wirePluginContributionsForPi).
            installedPlugins,
            // P3-f: raw plugin script-tool defs — Pi bridges these via
            // buildPiCustomTools.
            pluginToolDefs,
            subagentWriter,
            webServersEnabled,
            // WS-A1.2: web MCP server DEFS — mergePiMcpServers registers these
            // (exa/firecrawl) so Pi web search actually has a server to route to.
            webMcpServers,
            activeMemoryBridges: _activeMemoryBridges,
            langfuseEnabled,
            startObs,
            // F-001 IMPL-004 post-review H1 — runPiEngine forwards this Set
            // into composePiToolMiddleware → applyPermissionMiddleware so Pi
            // auto-approves dynamically-registered trusted servers (canvas /
            // orion-tools / exa / firecrawl / plugin-registered)
            // in addition to BAKED_IN_TRUSTED_SERVERS. build-permission-
            // context.mjs captures the same Set by reference.
            internalServers,
            // P3.2 (G19): same by-reference threading for the reserved-name
            // de-trust set — consumed by the Pi `mcp` proxy gate + middleware.
            externallyDefinedServers,
            // Spec 5 (M18): the neutral catalog's deterministic secret-free
            // surface digest — an execution-fingerprint input on the host
            // path, so ANY MCP def change (internal/plugin/web/external,
            // both zero↔nonzero directions) evicts the cached Pi session.
            mcpSurfaceDigest: catalog.surfaceDigest ?? null,
            // Spec 6 (A5 — M12): the catalog OBJECT threaded by reference —
            // the host's package surface consumes these SAME def groups with
            // no rebuild.
            mcpCatalog: catalog,
          },
          permissionContext,
          {
            setActiveQuery,
            deleteActiveQuery,
            generateTitle,
            checkBalanceWarning,
            getTurnCount,
            getAndIncrementTurn,
            trackModelSwitch,
            // ISS-20260528-001 (TASK-003): shared continuity-root closure.
            // run-pi-engine.mjs passes deps through to
            // engine/pi-session-host.mjs, which reads deps.getContinuityRoot()
            // for the cross-engine context load and forwards it to
            // pi-session/persistPiCompactEvent. runSubagent options (pi-tools.mjs
            // sharedOpts) do not carry it, so subagent continuity does not run.
            getContinuityRoot,
          },
        );
    } catch (error) {
      // Pi owns task-run lifecycle. The legacy error helper still accepts its
      // cleanup adapter shape, but interactive dispatch carries no SDK-owned
      // task-run state.
      handleEngineError(
        error,
        {
          id,
          conversationId,
          cliConfigPath,
          mediaCredsPath,
          // Spec 7 (D2/M10): actual runtime/provider for BYOK detection.
          runtime: resolvedEngineRoute?.engine === "pi" ? "pi" : "claude",
          provider: resolvedEngineRoute?.provider ?? null,
        },
        { activeToolSpans, langfuseEnabled },
        { getTaskRunCleanup: () => null, setTaskRunCleanup: () => {} },
      );
    } finally {
      _activeMemoryBridges.delete(id);
      // IMPL-019c: tear down the bridge canUseTool registration in the SAME
      // query-end finally. KEY RECONCILIATION: delete by `conversationId` (NOT
      // `id`) — the register above keyed by `conversationId = options.conversationId
      // || id`, which diverges from `id` whenever options.conversationId is set.
      // Consistent keying prevents both a leak (wrong key never deleted) and a
      // stale-ref lookup hit after the query ends.
      unregisterBridgeCanUseTool(conversationId);
    }
  } finally {
    // PT2: unlink the per-query temp files via optional chaining on queryContext
    // so an early throw (e.g. I2: ORION_APP_DATA_DIR missing — fires inside
    // buildQueryContext before the files are written) leaves queryContext null
    // and the optional-chain makes both unlinks no-ops. This avoids the latent
    // TDZ ReferenceError that would have masked the original I2 error if the
    // const declarations had stayed in the orchestrator body. DO NOT "clean up"
    // the `?.` to direct access (`queryContext.cliConfigPath`) — that re-
    // introduces the TDZ bug for any throw path that leaves queryContext null.
    if (queryContext?.cliConfigPath) {
      try {
        unlinkSync(queryContext.cliConfigPath);
      } catch {
        /* non-fatal */
      }
    }
    if (queryContext?.mediaCredsPath) {
      try {
        unlinkSync(queryContext.mediaCredsPath);
      } catch {
        /* non-fatal */
      }
    }
    unlock?.();
  }
}

/**
 * Epic 6: Forward invokeMemoryResult from Rust back to all active memory bridges.
 * Called by sdk-runner.mjs when it receives an invokeMemoryResult command via stdin.
 * Each bridge's handleResult is a no-op for invoke IDs it does not own.
 */
export function handleInvokeMemoryResult(command) {
  forwardMemoryEnrichmentResult(command, _activeMemoryBridges);
}
