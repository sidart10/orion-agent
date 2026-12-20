/**
 * Pi Subagent Runner - Core execution primitive for named agent invocation
 *
 * Replaces pi-subagents' CLI-spawn `runSync()` mechanism with Orion's
 * in-process `createAgentSession()`. Provides model fallback (retryable
 * error -> next model from fallbackModels) and recursion depth guard
 * (concurrent-safe Map<callId, depth>).
 *
 * Used by chain and parallel executors as the foundation execution primitive.
 *
 * @module engine/pi-subagent-runner
 */

import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
// Spec 7 (A2/M12): helper imports moved OFF pi-session.mjs so the runner
// carries no pi-session dependency — the Task 11 transport-ownership
// allowlist shrink (gate a). Spec 7 (A4): session construction moved into
// the PiSessionHost — the runner no longer touches createAgentSession,
// DefaultResourceLoader, SettingsManager, SessionManager, or the model
// registry; model resolution + registration assertion live in pi-session
// behind runPiSession.
import { classifyErrorCode } from "./pi-errors.mjs";
import { mapEffortToThinking } from "./pi-session-utils.mjs";
import { getAgentDefForSubagent } from "./pi-agent-loader.mjs";
import { loadGuardrails } from "../prompts/loader.mjs";
import { stripClaudePatterns } from "./pi-prompt-adapter.mjs";
import { resolveAgentTools } from "./resolve-agent-tools.mjs";
import { isArchived as isAgentArchived, AgentArchivedError } from "../agents/archive-cache.mjs";
import { isDispatchable, resolveVisibility } from "../agents/visibility.mjs";
import { filterChildSafeTools } from "./pi-child-tool-policy.mjs";
import { assertPiProviderAllowed } from "./pi-provider-containment.mjs";
import { PI_PROVIDER_CONTAINMENT_ERROR_CODE } from "./pi-provider-containment.mjs";
import {
  PI_SECURITY_PROFILE_REVISION,
  buildPiAccessProfile,
} from "./pi-access-profile.mjs";
import { assertTrustedRunPolicyContext } from "../permissions/run-policy-context.mjs";

/**
 * VAL-006: Error thrown / surfaced when a spawn is requested for an agent
 * whose effective visibility is NOT dispatchable (i.e. explicit
 * `visibility: chat`). Mirrors AgentArchivedError's shape: carries
 * `code = 'AGENT_NOT_DISPATCHABLE'` + the offending slug so callers can
 * distinguish it from generic errors and render actionable UX.
 */
export class AgentNotDispatchableError extends Error {
  /**
   * @param {string} message
   * @param {string} [slug]
   */
  constructor(message, slug) {
    super(message);
    this.name = "AgentNotDispatchableError";
    this.code = "AGENT_NOT_DISPATCHABLE";
    if (slug) this.slug = slug;
  }
}

/**
 * Deterministic task id for the synthesized task-progress IPC events. The
 * frontend correlates the subagent activity item by `toolUseId === toolId`
 * (see src/machines/streaming/actions/subagents.ts); `taskId` is the stable
 * `pi-task-${toolId}` companion so all three task events of a run share it.
 *
 * @param {string} toolId - The run's RESOLVED subagent toolId
 * @returns {string}
 */
function subagentTaskId(toolId) {
  return `pi-task-${toolId}`;
}

// ---------------------------------------------------------------------------
// JSDoc typedefs
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} SubagentResult
 * @property {string} agent - Agent name that was executed
 * @property {string} task - Task prompt that was sent
 * @property {string} text - Accumulated text output from the agent
 * @property {number} exitCode - 0 = success, non-zero = failure
 * @property {{ input: number, output: number }} usage - Token usage
 * @property {string|null} model - Model that produced the final result
 * @property {string[]} attemptedModels - All models attempted (in order)
 * @property {Array<{ model: string, success: boolean, error?: string }>} modelAttempts - Per-attempt details
 * @property {string|null} error - Error message if failed
 * @property {boolean} cancelled - Whether execution was aborted
 */

/**
 * @typedef {Object} SubagentOptions
 * @property {string} [modelOverride] - Force a specific provider/modelId (bypasses agent default)
 * @property {string} [systemPrompt] - Override system prompt (takes precedence over agent body)
 * @property {string} [cwd] - Working directory for the child session
 * @property {string} [effort] - Orion effort level (low/medium/high/max)
 * @property {string} [agentsDir] - Path to agents directory
 * @property {string} [callId] - Unique ID for depth tracking (auto-generated if omitted)
 * @property {AbortSignal} [signal] - Abort signal for cancellation
 * @property {number} [timeoutMs] - Per-attempt timeout in ms (default: 30000)
 * @property {number} [maxAttempts] - Maximum total fallback attempts (default: 3)
 * @property {{ engine: 'pi', provider: string, modelId: string }} [route] - Model routing info
 * @property {Array} [customTools] - Additional custom tools for child session
 * @property {function} [canUseTool] - Parent-bound permission bridge for child
 *   sandbox policy misses. Never reconstructed inside the child.
 * @property {boolean} [noUserAvailable] - Auto-deny promptable operations.
 * @property {object} [capabilities] - Parent capability restrictions.
 * @property {object} [sandboxPolicyOverride] - Pi sandbox user policy override.
 * @property {boolean} [sandboxEnabled] - Pi sandbox master switch.
 * @property {'sandboxed'|'unrestricted'} [accessMode] - Exact parent access mode.
 * @property {number} [securityProfileRevision] - Exact parent policy revision.
 * @property {string[]} [commandPrefixBypass] - Explicit first-token CLI bypasses.
 * @property {string[]} [deniedCommandPrefixes] - Explicit first-token CLI denies.
 * @property {boolean} [isBackground] - Whether this subagent runs in a background
 *   (cron/autopilot) Pi session. Derived from the parent session's
 *   `sessionType === 'cron'` and threaded down through the tool-builder chain.
 *   Forwarded verbatim onto the `subagentStart` IPC event's `isBackground` field
 *   (parity with the pre-Spec-9 Claude emit). Defaults to false.
 * @property {string[]} [skillsPaths] - Skill discovery roots forwarded to createAgentSession
 *   so the child's ResourceLoader exposes the same SKILL.md set as the parent session.
 *   ISS-20260420-005 fix — prior to 2026-04-23 this was dropped silently.
 * @property {function} [log] - Logging function
 * @property {function} [emit] - IPC emit function for subagentStart/subagentComplete events
 * @property {string} [requestId] - Parent request ID (used in IPC event `id` field)
 * @property {string} [conversationId] - Conversation ID (used in subagentComplete sessionId field)
 *   AND, when both this AND `toolId` are non-empty, persisted as the parent
 *   conversationId on the durable subagent continuity child record (IMPL-007).
 * @property {string} [toolId] - Tool use ID for matching start/complete pairs.
 *   When non-empty AND `conversationId` is non-empty, used as the
 *   `subagentRunId` for the durable child continuity record (IMPL-007).
 * @property {() => (string|null)} [getContinuityRoot] - IMPL-007: optional
 *   resolver returning the structured continuity root. When set + non-null
 *   AND BOTH parent identity fields (conversationId + toolId) are present,
 *   the subagent's outcome is persisted to
 *   `{root}/subagents/{conversationId}/{toolId}.json` AND a distilled summary
 *   is appended to the parent record's decisions. Missing parent identity
 *   = NO durable write; UI events still emit. Production wiring lands in
 *   IMPL-008.
 */

// ---------------------------------------------------------------------------
// Retryable error patterns (ported from pi-subagents/model-fallback.ts)
// ---------------------------------------------------------------------------

/** @type {RegExp[]} */
const RETRYABLE_MODEL_FAILURE_PATTERNS = [
  /rate\s*limit/i,
  /too many requests/i,
  /\b429\b/,
  /quota/i,
  /billing/i,
  /credit/i,
  /auth(?:entication)?/i,
  /unauthori[sz]ed/i,
  /forbidden/i,
  /api key/i,
  /token expired/i,
  /invalid key/i,
  /provider.*unavailable/i,
  /model.*unavailable/i,
  /model.*disabled/i,
  /model.*not found/i,
  /unknown model/i,
  /overloaded/i,
  /service unavailable/i,
  /temporar(?:ily)? unavailable/i,
  /connection refused/i,
  /fetch failed/i,
  /network error/i,
  /socket hang up/i,
  /upstream/i,
  /timed? out/i,
  /timeout/i,
  /\b502\b/,
  /\b503\b/,
  /\b504\b/,
];

/**
 * Check whether an error string indicates a retryable model/provider failure.
 * These are transient or provider-specific errors where trying a different
 * model may succeed.
 *
 * @param {string|undefined} error - Error message to check
 * @returns {boolean}
 */
export function isRetryableModelFailure(error) {
  if (!error) return false;
  return RETRYABLE_MODEL_FAILURE_PATTERNS.some((pattern) =>
    pattern.test(error),
  );
}

// ---------------------------------------------------------------------------
// Depth guard (concurrent-safe via Map<callId, depth>)
// ---------------------------------------------------------------------------

/**
 * Module-level depth counter.
 * Maps callId -> current recursion depth for that call tree.
 * Each top-level invocation gets a unique callId; nested calls inherit it.
 * @type {Map<string, number>}
 */
const _depthMap = new Map();

/** Default maximum subagent nesting depth */
const DEFAULT_MAX_SUBAGENT_DEPTH = 2;

/**
 * Check whether the current call tree has exceeded the depth limit.
 *
 * @param {string} callId - Unique ID for this call tree
 * @param {number} [maxDepth] - Maximum allowed depth (default: 2)
 * @returns {{ blocked: boolean, depth: number, maxDepth: number }}
 */
export function checkSubagentDepth(callId, maxDepth) {
  const effectiveMax =
    typeof maxDepth === "number" && maxDepth >= 0
      ? maxDepth
      : DEFAULT_MAX_SUBAGENT_DEPTH;
  const depth = _depthMap.get(callId) || 0;
  return { blocked: depth >= effectiveMax, depth, maxDepth: effectiveMax };
}

/**
 * Increment depth for a call tree. Must be paired with decrementDepth in finally.
 * @param {string} callId
 */
function incrementDepth(callId) {
  const current = _depthMap.get(callId) || 0;
  _depthMap.set(callId, current + 1);
}

/**
 * Decrement depth for a call tree. Cleans up entry when depth reaches 0.
 * @param {string} callId
 */
function decrementDepth(callId) {
  const current = _depthMap.get(callId) || 0;
  if (current <= 1) {
    _depthMap.delete(callId);
  } else {
    _depthMap.set(callId, current - 1);
  }
}

// ---------------------------------------------------------------------------
// Model candidate builder
// ---------------------------------------------------------------------------

/**
 * Build an ordered list of model candidates from primary + fallback models.
 * Deduplicates while preserving order.
 *
 * @param {string|undefined} primaryModel - Primary model (provider/id or bare id)
 * @param {string[]|null|undefined} fallbackModels - Ordered fallback list from agent frontmatter
 * @returns {string[]}
 */
export function buildModelCandidates(primaryModel, fallbackModels) {
  const seen = new Set();
  const candidates = [];

  for (const raw of [primaryModel, ...(fallbackModels || [])]) {
    if (!raw) continue;
    const normalized = raw.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    candidates.push(normalized);
  }

  return candidates;
}

// ---------------------------------------------------------------------------
// Tool filtering
// ---------------------------------------------------------------------------

/**
 * Filter coding tools based on agent definition's tools field.
 * null tools = all tools (agent doesn't restrict), explicit list = filtered.
 *
 * @param {import('./pi-agent-loader.mjs').AgentDef|null} agentDef
 * @param {Array} allCodingTools - Full codingTools from pi-coding-agent
 * @param {{ log?: (message: string) => void }} [context]
 * @returns {Array}
 */
function filterToolsForAgent(agentDef, allCodingTools, context = {}) {
  return resolveAgentTools(agentDef, "pi", allCodingTools, {
    log: context.log,
    logLabel: "[pi-subagent-runner]",
    toolKind: "base coding tools",
  }).tools;
}

/**
 * Filter custom tools based on agent definition's tools field.
 * null tools = all tools (agent doesn't restrict), explicit list = filtered.
 * Unlike base coding tools, an empty filtered result stays empty.
 *
 * @param {import('./pi-agent-loader.mjs').AgentDef|null} agentDef
 * @param {Array} customTools - Full customTools array from parent session
 * @returns {Array}
 */
function filterCustomToolsForAgent(agentDef, customTools) {
  return resolveAgentTools(agentDef, "pi", customTools, {
    toolKind: "custom tools",
  }).tools;
}

// ---------------------------------------------------------------------------
// Effort -> thinking level mapping
// ---------------------------------------------------------------------------

/**
 * Map Orion effort level to Pi thinking level.
 * Also considers agent-level thinking override.
 * Delegates to mapEffortToThinking (imported from pi-session-utils.mjs) for base mapping.
 *
 * @param {string|undefined} effort - Orion effort
 * @param {string|null|undefined} agentThinking - Agent frontmatter thinking field
 * @returns {string} Pi thinking level
 */
function resolveThinkingLevel(effort, agentThinking) {
  // Agent-level override takes precedence if set
  if (agentThinking) return agentThinking;
  return mapEffortToThinking(effort);
}

// ---------------------------------------------------------------------------
// Parse model string into provider/modelId
// ---------------------------------------------------------------------------

/**
 * Parse a model string into { provider, modelId }.
 * Supports "provider/modelId" format or falls back to route info.
 *
 * @param {string} modelStr - Model string (e.g. "openrouter/google/gemini-2.0-flash")
 * @param {{ provider: string, modelId: string }|undefined} route - Route fallback
 * @returns {{ provider: string, modelId: string }}
 */
function parseModelString(modelStr, route) {
  if (modelStr.includes("/")) {
    const slashIdx = modelStr.indexOf("/");
    return {
      provider: modelStr.slice(0, slashIdx),
      modelId: modelStr.slice(slashIdx + 1),
    };
  }
  // Bare model ID: use route's provider
  return {
    provider: route?.provider || "openrouter",
    modelId: modelStr,
  };
}

// ---------------------------------------------------------------------------
// Single attempt execution
// ---------------------------------------------------------------------------

/**
 * Execute a single attempt with a specific model.
 * Creates an in-process Pi agent session, sends the prompt, collects result.
 *
 * @param {object} params
 * @param {string} params.modelStr - Model string (provider/modelId)
 * @param {string} params.task - Task prompt
 * @param {import('./pi-agent-loader.mjs').AgentDef|null} params.agentDef
 * @param {SubagentOptions} params.options
 * @returns {Promise<{ text: string, usage: { input: number, output: number }, error: string|null, model: string }>}
 */
async function runSingleAttempt({ modelStr, task, agentDef, options }) {
  const log = options.log || (() => {});
  const runPolicyContext = assertTrustedRunPolicyContext(options.runPolicyContext);
  const cwd = options.cwd || runPolicyContext.executionCwd;
  if (cwd !== runPolicyContext.executionCwd) {
    throw new TypeError("Pi subagent cwd diverges from RunPolicyContext");
  }
  const timeoutMs = options.timeoutMs || 120000;
  // IMPL-1: Parent toolId threaded from runSubagent. This is the outer
  // `spawn_subagent` tool call's toolId — every inner tool event must carry
  // it as parentToolUseId so activityFeedStore nests the tool card under the
  // subagent entry (matching Claude SDK's parent_tool_use_id).
  const parentToolUseId = options.toolId || null;
  const emit = options.emit || null;
  const requestId = options.requestId || "";
  // IMPL-016: R2 writer — fire-and-forget; only called when parentToolUseId is non-null.
  const subagentWriter = options.subagentWriter || null;

  const { provider, modelId } = parseModelString(modelStr, options.route);
  // Validate every primary/fallback/override candidate before host dispatch.
  // This covers single, chain, and parallel dispatch.
  assertPiProviderAllowed(provider, {
    contextLabel: `pi-subagent:${agentDef?.slug || "unknown"}`,
  });

  const thinkingLevel = resolveThinkingLevel(
    options.effort,
    agentDef?.thinking,
  );

  // Build fresh child-owned Orion wrappers. Passing Pi's raw coding factories
  // here would bypass the parent sandbox/canUseTool boundary and would also let
  // Pi silently reactivate same-named vendor built-ins during registration.
  // (Task 11 / M3: the runner KEEPS this pipeline — child tool instances are
  // runner-owned; only session construction moved into the host.)
  const { createSandboxedPiTools } = await import("./pi-sandbox/index.mjs");
  if (typeof options.canUseTool !== "function") {
    throw new TypeError("Pi subagent requires a bound canUseTool callback");
  }
  const noUserAvailable = !runPolicyContext.userAvailable;
  const accessProfile = buildPiAccessProfile({
    accessMode: runPolicyContext.accessMode,
    userAvailable: runPolicyContext.userAvailable,
    securityProfileRevision: runPolicyContext.securityRevision,
  });
  if (accessProfile.securityProfileRevision !== PI_SECURITY_PROFILE_REVISION) {
    throw new Error(
      `Pi child security profile revision mismatch: expected ${PI_SECURITY_PROFILE_REVISION}, received ${accessProfile.securityProfileRevision}`,
    );
  }
  const sandboxResult = await createSandboxedPiTools({
    cwd,
    projectRoot: runPolicyContext.sandboxProjectRoot ?? null,
    canUseTool: options.canUseTool,
    noUserAvailable,
    userPolicyOverride: options.sandboxPolicyOverride,
    enabled: options.sandboxEnabled !== false,
    accessMode: accessProfile.accessMode,
    commandPrefixBypass: options.commandPrefixBypass || [],
    deniedCommandPrefixes: options.deniedCommandPrefixes || [],
    // #587 Phase C2: children retain the parent's grants (never widen).
    pathGrants: runPolicyContext.pathGrants ?? [],
    log,
  });

  // Capability filtering happens AFTER wrapper creation so every surviving
  // definition is still the exact Orion-wrapped object registered with Pi.
  const caps = options.capabilities || {};
  const bashDisabled = caps.code_execution_mode === "disabled";
  const editDisabled = caps.file_edit_mode === "read_only";
  const capabilityFilteredBaseTools = sandboxResult.tools.filter((tool) => {
    if (bashDisabled && tool?.name === "bash") return false;
    if (editDisabled && ["write", "edit"].includes(tool?.name)) return false;
    return true;
  });
  const tools = filterToolsForAgent(agentDef, capabilityFilteredBaseTools, { log });

  // Parent refs are already filtered, but enforce the shared denylist again at
  // the child registration boundary. Then apply the agent allowlist and remove
  // duplicates, preferring the fresh cwd-bound child wrapper over inherited
  // parent definitions with the same name.
  const agentFilteredCustomTools = filterCustomToolsForAgent(
    agentDef,
    filterChildSafeTools(options.customTools),
  );
  const baseNames = new Set(tools.map((tool) => tool.name));
  const customTools = agentFilteredCustomTools.filter((tool) => {
    if (!baseNames.has(tool?.name)) return true;
    log(
      `[pi-subagent-runner] Dropping inherited duplicate tool "${tool.name}"; child wrapper wins`,
    );
    return false;
  });

  // 5.1e: prepend the security FLOOR (white-label / anti-leak guardrails) to the
  // delegated subagent's operative body — its output is user-visible
  // (SubAgentPanel), so the anti-leak protection must hold here too. Mirrors the
  // pre-Spec-9 Claude subagent path. D9 still governs the BODY
  // (AGENTS.md only, no SOUL/MEMORY); the floor is the harness security minimum,
  // not identity. promptsDir = dirname(options.agentsDir) — agentsDir is always
  // the bundled `<orionRoot>/prompts/agents` on every dispatch path (interactive
  // / cron / autopilot), so dirname is the bundled promptsDir where
  // 00-guardrails.md lives. Non-fatal: a missing floor never blocks dispatch.
  const rawBody = agentDef?.body || null;
  const cleanBody = rawBody ? stripClaudePatterns(rawBody) : null;
  let subagentFloor = "";
  try {
    if (options.agentsDir) {
      subagentFloor = loadGuardrails(dirname(options.agentsDir), {
        engine: "pi",
      }).trim();
    }
  } catch {
    // best-effort — dispatch proceeds without the floor rather than failing
  }
  const operativeBody = options.systemPrompt || cleanBody;
  const effectiveSystemPrompt =
    subagentFloor && operativeBody
      ? `${subagentFloor}\n\n${operativeBody}`
      : operativeBody;

  // Task-progress tracking — drives the synthesized `taskProgress` IPC events
  // (one per inner tool completion). `attemptStart` is the fallback duration
  // anchor when the caller does not pass `options.taskStartTime`.
  let toolUseCount = 0;
  let lastToolName = null;
  let harvestedOutputTokens = 0;
  const attemptStart = Date.now();

  // Terminal error capture: the lifecycle communicates provider failures via
  // the emitted `error` event (its resultData deliberately carries no raw
  // errorMessage). The wrapper harvests it; query-level events are swallowed
  // (children never emit complete/userMessageTracked/cancelled upward).
  let capturedError = null;

  // Emit wrapper (Task 11): every session event the child produces flows
  // through here. Streaming/tool events are forwarded with the parent
  // association (parentToolUseId) + R2-persisted; query-level lifecycle
  // events are swallowed — the parent turn owns the outer envelope.
  // M17: children own the `subagent_` conversation-id namespace — unique per
  // child toolId (deterministic `-chain-${i}` / `-parallel-${index}` ids give
  // per-child ids in multi-dispatch), never colliding with chat/cron ids.
  // Hoisted above the emit wrapper: it also namespaces the synthetic
  // status-strip toolIds (F8).
  const childConversationId = `subagent_${
    options.resolvedToolId || options.toolId || randomUUID()
  }`;

  // Spec 7 (F8/SPEC7-V-4): pi-session's synthetic retry/compaction ids are
  // request-scoped (`pi-retry-${requestId}-attempt-N`) — identical for the
  // parent session and up to 4 concurrent siblings sharing the requestId.
  // Child-namespace them before forwarding so start/complete pairs stay
  // collision-free in the activity feed.
  const rewriteChildStatusStripId = (toolId) =>
    typeof toolId === "string" &&
    (toolId.startsWith("pi-retry-") || toolId.startsWith("pi-compaction-"))
      ? `${childConversationId}-${toolId}`
      : toolId;

  const childEmit = (event) => {
    try {
      if (!event || typeof event !== "object") return;
      switch (event.type) {
        case "text": {
          const forwarded = { ...event, id: requestId, parentToolUseId };
          if (emit) {
            try {
              emit(forwarded);
            } catch {
              // IPC emit errors are non-fatal
            }
          }
          // IMPL-016: R2 — persist subagent text deltas.
          if (parentToolUseId && subagentWriter) {
            subagentWriter.append({
              ...forwarded,
              subagentSessionId: parentToolUseId,
              spawnedBy: "spawn_subagent",
            });
          }
          break;
        }
        case "thinking": {
          if (emit) {
            try {
              emit({ ...event, id: requestId, parentToolUseId });
            } catch {
              // IPC emit errors are non-fatal
            }
          }
          break;
        }
        case "toolStarting": {
          // Synthetic status strips (__pi_retry__ / __pi_compaction__) nest
          // under the outer spawn_subagent card like every other child event;
          // their toolIds are child-namespaced (F8).
          if (emit) {
            try {
              emit({
                ...event,
                id: requestId,
                toolId: rewriteChildStatusStripId(event.toolId),
                parentToolUseId,
              });
            } catch {
              // IPC emit errors are non-fatal
            }
          }
          break;
        }
        case "toolStart": {
          toolUseCount++;
          lastToolName = event.name ?? lastToolName;
          const forwarded = { ...event, id: requestId, parentToolUseId };
          if (emit) {
            try {
              emit(forwarded);
            } catch {
              // IPC emit errors are non-fatal
            }
          }
          if (parentToolUseId && subagentWriter) {
            subagentWriter.append({
              ...forwarded,
              subagentSessionId: parentToolUseId,
              spawnedBy: "spawn_subagent",
            });
          }
          break;
        }
        case "toolComplete": {
          const forwarded = {
            ...event,
            id: requestId,
            // F8: real tool ids pass through; synthetic status-strip ids
            // gain the child namespace (matching their toolStarting pair).
            toolId: rewriteChildStatusStripId(event.toolId),
            parentToolUseId,
          };
          if (emit) {
            try {
              emit(forwarded);
            } catch {
              // IPC emit errors are non-fatal
            }
          }
          if (parentToolUseId && subagentWriter) {
            subagentWriter.append({
              ...forwarded,
              subagentSessionId: parentToolUseId,
              spawnedBy: "spawn_subagent",
            });
          }
          // Synthesized `taskProgress` IPC event — one per inner tool
          // completion. `options.resolvedToolId` is preferred so parallel /
          // chain dispatch (which never set `options.toolId`, leaving
          // `parentToolUseId = null`) still correlate to the runSubagent-
          // generated toolId. `options.taskStartTime` (the runSubagent
          // startTime) is preferred so durationMs spans the whole run, with
          // `attemptStart` as a per-attempt fallback. totalTokens is
          // best-effort mid-run (final counts ride the attempt result).
          emitTaskProgress(options.emit, {
            requestId: options.requestId,
            toolId: options.resolvedToolId || parentToolUseId,
            toolUses: toolUseCount,
            lastToolName,
            totalTokens: harvestedOutputTokens,
            durationMs: Date.now() - (options.taskStartTime || attemptStart),
          });
          break;
        }
        case "usageUpdate": {
          // Harvested for taskProgress.totalTokens; never forwarded — the
          // parent turn owns the top-level usage indicator.
          if (typeof event.outputTokens === "number") {
            harvestedOutputTokens = event.outputTokens;
          }
          break;
        }
        case "error": {
          // Terminal classification harvest (EMPTY_QUERY_RESULT / provider
          // errors / host construction failures). Swallowed — the runner's
          // SubagentResult envelope is the child's error surface.
          capturedError = event;
          break;
        }
        default:
          // complete / userMessageTracked / contextTokens / cancelled /
          // modelChange / agentBindResult / byokCredentialFailure … —
          // query-level events never escape the child boundary.
          break;
      }
    } catch {
      // The wrapper must never throw into the session event loop.
    }
  };

  // Per-attempt timeout + parent-abort chaining. The host observes ONE
  // signal; the runner owns the 120s per-attempt guard (preserved behavior)
  // and distinguishes its own timeout from a caller cancellation.
  const attemptController = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    attemptController.abort();
  }, timeoutMs);
  const onParentAbort = () => attemptController.abort();
  if (options.signal?.aborted) {
    attemptController.abort();
  } else if (options.signal) {
    options.signal.addEventListener("abort", onParentAbort, { once: true });
  }

  // Task 11 Step 2: the child enters the SINGLE Pi session construction path.
  // The host (engine/pi-session-host.mjs) owns authority assertion, the
  // in-memory session home (M2), cache exclusion (M1), the package load
  // (M3 — no second ambient resource loader), and lifecycle dispatch.
  const childCtx = {
    id: requestId,
    command: { prompt: task },
    route: { engine: "pi", provider, modelId },
    startTime: options.taskStartTime || attemptStart,
    effectiveCwd: cwd,
    runPolicyContext,
    orionDir: options.agentsDir ? dirname(dirname(options.agentsDir)) : null,
    orionHome: process.env.ORION_VAULT_ROOT || null,
    systemPromptOverride: effectiveSystemPrompt || "",
    // Children are structurally unbilled (SPEC6-GATE-1 sentinel): their
    // usage rides the parent envelope (SubagentResult.usage), never a
    // second reportPiUsage row.
    usageReportPrefix: false,
    activeMemoryBridges: new Map(),
    langfuseEnabled: false,
    startObs: null,
    mcpSurfaceDigest: null,
    subagentWriter: null,
    options: {
      conversationId: childConversationId,
      sessionType: "subagent",
      childBaseTools: tools,
      childCustomTools: customTools,
      skillsPaths: options.skillsPaths || [],
      effort: options.effort,
      thinkingLevelOverride: thinkingLevel,
      capabilities: options.capabilities,
      agentsDir: options.agentsDir,
      additionalAgentsDirs: options.additionalAgentsDirs || [],
    },
  };

  let result = null;
  let dispatchError = null;
  try {
    const { runPiSession } = await import("./pi-session-host.mjs");
    result = await runPiSession({
      entrypoint: "subagent",
      command: childCtx.command,
      route: childCtx.route,
      runPolicyContext,
      cwd,
      sessionType: "subagent",
      userAvailable: false,
      abortSignal: attemptController.signal,
      deps: {
        ctx: childCtx,
        perms: { boundCanUseTool: options.canUseTool, runPolicyContext },
        engine: {},
        piEmit: childEmit,
      },
    });
  } catch (err) {
    if (err?.code === PI_PROVIDER_CONTAINMENT_ERROR_CODE) throw err;
    dispatchError = err;
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      try {
        options.signal.removeEventListener("abort", onParentAbort);
      } catch {
        // listener already consumed
      }
    }
  }

  // ── Map the host/lifecycle result back onto the attempt envelope ──
  let resultText = result?.responseText ?? result?.text ?? "";
  const inputTokens =
    result?.inputTokens ?? result?.usage?.inputTokens ?? 0;
  const outputTokens =
    result?.outputTokens ?? result?.usage?.outputTokens ?? 0;

  let error = null;
  let errorCode = result?.errorCode ?? null;
  if (dispatchError) {
    // Host construction / authority / namespace failures — non-provider
    // errors surface intact so the fallback loop can classify them.
    error = dispatchError?.message || String(dispatchError);
    errorCode = dispatchError?.code ?? errorCode ?? null;
  } else if (result?.cancelled) {
    if (timedOut && !options.signal?.aborted) {
      error = `Subagent timed out after ${timeoutMs}ms`;
    }
    // Caller cancellation: leave error null — runSubagent's signal check
    // owns the makeCancelledResult classification (pre-A4 parity: abort
    // resolved with the accumulated text and no synthesized error).
  } else if (errorCode) {
    // Pre-provider terminal errors (containment inside the host,
    // registration failures): the lifecycle already emitted the typed error
    // event; keep the code and prefer the harvested message.
    error =
      capturedError?.upstreamErrorMessage ??
      capturedError?.message ??
      errorCode;
  } else if (capturedError) {
    // Provider failures: prefer the RAW upstream errorMessage (pre-A4
    // parity — the assistant message's errorMessage string) over the
    // lifecycle's wrapped user-facing message. A no-upstream empty result
    // keeps the stable EMPTY_QUERY_RESULT envelope string (VAL-001).
    error =
      capturedError.upstreamErrorMessage ??
      (capturedError.code === "EMPTY_QUERY_RESULT"
        ? "EMPTY_QUERY_RESULT"
        : capturedError.message);
    errorCode = capturedError.upstreamErrorCode ?? capturedError.code ?? null;
  }

  // VAL-001 (2026-05-05): empty-text guard — preserved verbatim. The
  // lifecycle's own EMPTY_QUERY_RESULT branch is harvested above via the
  // error event; this local guard additionally covers a null lifecycle
  // return and keeps the classification contract stable.
  if (
    !error &&
    !options.signal?.aborted &&
    !timedOut &&
    resultText.trim().length === 0
  ) {
    error = classifyErrorCode(error) || "EMPTY_QUERY_RESULT";
  }

  return {
    text: resultText,
    usage: { input: inputTokens, output: outputTokens },
    error,
    ...(errorCode ? { errorCode } : {}),
    model: `${provider}/${modelId}`,
    // Task-progress accumulator inputs — consumed by runSubagent to thread
    // aggregate stats into the synthesized `taskNotification` event.
    toolUses: toolUseCount,
    lastToolName,
  };
}


// ---------------------------------------------------------------------------
// Main: runSubagent()
// ---------------------------------------------------------------------------

/**
 * Run a named subagent with model fallback and depth guard.
 *
 * 1. Resolves agent definition from prompts/agents/{agentName}.md
 * 2. Checks recursion depth (blocks if at maxSubagentDepth)
 * 3. Builds model candidate list: [primary, ...fallbackModels]
 * 4. Loops through candidates; on retryable failure, tries next model
 * 5. Returns SubagentResult with accumulated text, usage, and error info
 *
 * @param {string} agentName - Agent name (e.g. "architect", "scribe")
 * @param {string} task - Task prompt to send
 * @param {SubagentOptions} [options] - Execution options. NOTE: `options.toolId`
 *   MUST be the outer `spawn_subagent` tool-call id when called from a tool
 *   handler — it is forwarded as `parentToolUseId` on every inner event
 *   (tool_execution, text, thinking, compaction, retry). Omitting it causes
 *   inner events to lose their parent association and render unnested in the
 *   activity feed. Direct (non-tool) callers may omit it.
 * @returns {Promise<SubagentResult>}
 */
export async function runSubagent(agentName, task, options = {}) {
  const runPolicyContext = assertTrustedRunPolicyContext(options.runPolicyContext);
  const cwd = options.cwd || runPolicyContext.executionCwd;
  if (cwd !== runPolicyContext.executionCwd) {
    throw new TypeError("Pi subagent cwd diverges from RunPolicyContext");
  }
  if (typeof options.canUseTool !== "function") {
    throw new TypeError("Pi subagent requires a bound canUseTool callback");
  }
  options = { ...options, cwd, runPolicyContext };
  const log = options.log || (() => {});
  const emit = options.emit || null;
  const callId = options.callId || randomUUID();
  const toolId = options.toolId || randomUUID();
  const maxAttempts = options.maxAttempts || 3;
  const startTime = Date.now();

  // --- 1. Resolve agent definition ---
  // D9: subagent dispatch uses the filtered loader variant — body is
  // AGENTS.md only (SOUL+MEMORY dropped). For legacy single-file agents
  // the variant is a no-op (no SOUL/MEMORY exists upstream).
  // The threaded `additionalAgentsDirs` (plugin staging + vault) is searched
  // directly so plugin/vault subagents resolve deterministically — NOT via the
  // clobberable module-global cache (see getAgentDefForSubagent docstring).
  const agentDef = getAgentDefForSubagent(
    agentName,
    options.agentsDir,
    options.additionalAgentsDirs,
  );
  if (!agentDef) {
    log(`[pi-subagent-runner] Agent "${agentName}" not found`);
    const errResult = makeErrorResult(
      agentName,
      task,
      `Unknown agent: ${agentName}`,
    );
    // Emit start + immediate complete for depth-guard / not-found errors.
    // agentDef is undefined here — fall back to the sanitized canonical slug
    // (agentName already passed getAgentDefForSubagent → sanitizeAgentName).
    emitSubagentStart(emit, options, toolId, agentName, task);
    emitSubagentComplete(
      emit,
      options,
      toolId,
      errResult.text,
      true,
      startTime,
      false,
      undefined,
      `agent_${agentName}`,
    );
    return errResult;
  }

  // Resolved first-class agent DB id (`agent_<slug>`, mirror initLoader.mjs:90).
  // Used for the subagentComplete `agentId` field at every remaining call site.
  const resolvedAgentId = `agent_${agentDef.slug}`;

  // --- 1b. Archive check (IMPL-007) ---
  // Built-in and vault archived agents both flagged via the runtime
  // `agents.is_archived` DB column (set by `archive_agent` IPC). The
  // 5s in-memory cache short-circuits repeated DB hits within a single
  // chat session; sub-second invalidation comes from the
  // `agents_reload` stdin command broadcast on every CRUD mutation.
  // `agentName` is already sanitized to the canonical slug at this
  // point (getAgentDefForSubagent → sanitizeAgentName above succeeded).
  if (isAgentArchived(agentName)) {
    // Merge-gate fix #3 (REVIEW-FINAL action-items GAP-3): instantiate the
    // real AgentArchivedError class so the integration test's
    // `expect(err).toBeInstanceOf(AgentArchivedError)` claim is structurally
    // verified end-to-end. The previous shape duck-typed `code` on a plain
    // error result, which made AC6 ("spawn fails with AgentArchivedError")
    // a literal-but-unverifiable contract. AgentArchivedError signature is
    // `(message, slug)` — we build a useful message that includes the slug
    // and the actionable next step, then surface as a regular tool-result
    // envelope so the activity stream still renders the message
    // (consistent with the not-found and depth-guard paths).
    const archiveError = new AgentArchivedError(
      `Agent '${agentName}' is archived. Restore via Settings → Agents.`,
      agentName,
    );
    log(
      `[pi-subagent-runner] Refusing to spawn archived agent '${agentName}': ${archiveError.message}`,
    );
    const errResult = makeErrorResult(agentName, task, archiveError.message);
    errResult.code = archiveError.code;
    errResult.errorClass = archiveError.constructor.name; // for telemetry / test introspection
    emitSubagentStart(emit, options, toolId, agentName, task);
    emitSubagentComplete(
      emit,
      options,
      toolId,
      errResult.text,
      true,
      startTime,
      false,
      undefined,
      resolvedAgentId,
    );
    return errResult;
  }

  // --- 1c. Dispatchability (visibility) check (VAL-006) ---
  // An agent with effective visibility 'chat' is pickable in the chat
  // agent-prefix picker but MUST NOT be dispatchable as a subagent. The
  // catalog / compact-list / agents_list surfaces already hide chat-only
  // helpers, but a model could still pass a chat-only slug verbatim — this is
  // the authoritative server-side reject. resolveVisibility applies the
  // default policy (built-in CHAT_ALLOWLIST → 'both', other built-ins →
  // 'subagent', vault → 'both'); only an explicit `visibility: chat` is
  // rejected here. agentDef.slug/visibility/sourceLayer are stamped by the
  // loader (getAgentDefForSubagent). We mirror the archive-guard rejection
  // shape: a real AgentNotDispatchableError instance whose code/message flow
  // onto a makeErrorResult envelope so the activity stream still renders it.
  {
    const visSlug = agentDef.slug || agentName;
    const effectiveVisibility = resolveVisibility(
      visSlug,
      agentDef.visibility ?? null,
      { isBuiltin: agentDef.sourceLayer === "builtin" },
    );
    if (!isDispatchable(effectiveVisibility)) {
      const dispatchError = new AgentNotDispatchableError(
        `Agent '${agentName}' is not dispatchable as a subagent (visibility: chat-only). It is available in chat only.`,
        agentName,
      );
      log(
        `[pi-subagent-runner] Refusing to spawn chat-only agent '${agentName}': ${dispatchError.message}`,
      );
      const errResult = makeErrorResult(agentName, task, dispatchError.message);
      errResult.code = dispatchError.code;
      errResult.errorClass = dispatchError.constructor.name;
      emitSubagentStart(emit, options, toolId, agentName, task);
      emitSubagentComplete(
        emit,
        options,
        toolId,
        errResult.text,
        true,
        startTime,
        false,
        undefined,
        resolvedAgentId,
      );
      return errResult;
    }
  }

  // D9 telemetry: confirm subagent body is filtered. For folder-layout agents
  // this body length differs from the top-level body (which appends Voice +
  // Memory sections). For legacy single-file agents, lengths are identical.
  log(
    `[pi-subagent-runner] Spawning '${agentName}' with subagent-filtered body (${(agentDef.body || "").length} chars)`,
  );

  // --- 2. Depth guard ---
  const maxDepth = agentDef.maxSubagentDepth ?? DEFAULT_MAX_SUBAGENT_DEPTH;
  const depthCheck = checkSubagentDepth(callId, maxDepth);
  if (depthCheck.blocked) {
    log(
      `[pi-subagent-runner] Depth guard: blocked at depth ${depthCheck.depth}/${depthCheck.maxDepth} (callId: ${callId})`,
    );
    const errResult = makeErrorResult(
      agentName,
      task,
      `Subagent depth limit reached (${depthCheck.depth}/${depthCheck.maxDepth})`,
    );
    emitSubagentStart(emit, options, toolId, agentName, task);
    emitSubagentComplete(
      emit,
      options,
      toolId,
      errResult.text,
      true,
      startTime,
      false,
      undefined,
      resolvedAgentId,
    );
    return errResult;
  }

  // --- 3. Build model candidates ---
  // Precedence: explicit per-call override -> agent's configured model -> parent route -> fallbacks.
  const primaryModel =
    options.modelOverride ||
    agentDef.model ||
    (options.route
      ? `${options.route.provider}/${options.route.modelId}`
      : null) ||
    null;
  const candidates = buildModelCandidates(
    primaryModel,
    agentDef.fallbackModels,
  );

  if (candidates.length === 0) {
    log(`[pi-subagent-runner] No model candidates for agent "${agentName}"`);
    const errResult = makeErrorResult(
      agentName,
      task,
      "No model available for subagent execution",
    );
    emitSubagentStart(emit, options, toolId, agentName, task);
    emitSubagentComplete(
      emit,
      options,
      toolId,
      errResult.text,
      true,
      startTime,
      false,
      undefined,
      resolvedAgentId,
    );
    return errResult;
  }

  // --- 4. Emit subagentStart IPC event ---
  emitSubagentStart(emit, options, toolId, agentName, task);

  // --- 5. Model fallback loop ---
  incrementDepth(callId);
  let finalResult = null;
  // Task-progress aggregates across model-fallback attempts. Declared at the
  // function scope (NOT inside try) so the finally-block emitSubagentComplete
  // can thread `totalToolUses` into the synthesized `taskNotification` stats.
  let totalToolUses = 0;
  try {
    const attemptedModels = [];
    const modelAttempts = [];
    let lastResult = null;
    let lastToolName = null;
    const attemptsToTry = Math.min(candidates.length, maxAttempts);

    for (let i = 0; i < attemptsToTry; i++) {
      const modelStr = candidates[i];
      attemptedModels.push(modelStr);

      if (options.signal?.aborted) {
        finalResult = makeCancelledResult(
          agentName,
          task,
          attemptedModels,
          modelAttempts,
        );
        return finalResult;
      }

      log(
        `[pi-subagent-runner] Attempt ${i + 1}/${attemptsToTry}: ${agentName} with ${modelStr}`,
      );

      let attemptResult;
      try {
        attemptResult = await runSingleAttempt({
          modelStr,
          task,
          agentDef,
          // `resolvedToolId` is the RESOLVED toolId (options.toolId || randomUUID),
          // passed as a dedicated option so the synthesized taskProgress events
          // correlate even when the caller omitted options.toolId (parallel /
          // chain). It must NOT overwrite options.toolId — that drives the inner
          // toolStart/toolComplete parentToolUseId nesting. `taskStartTime` is the
          // run's startTime so taskProgress durationMs spans the whole run.
          options: {
            ...options,
            callId,
            resolvedToolId: toolId,
            taskStartTime: startTime,
          },
        });
      } catch (error) {
        if (error?.code !== PI_PROVIDER_CONTAINMENT_ERROR_CODE) throw error;
        attemptResult = {
          text: "",
          usage: { input: 0, output: 0 },
          error: error.message,
          errorCode: error.code,
          model: modelStr,
          toolUses: 0,
          lastToolName: null,
        };
      }

      lastResult = attemptResult;
      // Task-progress accumulation across attempts — threaded into the
      // taskNotification stats at the finally-block emitSubagentComplete.
      totalToolUses += attemptResult.toolUses ?? 0;
      lastToolName = attemptResult.lastToolName ?? lastToolName;
      const success = !attemptResult.error;

      modelAttempts.push({
        model: attemptResult.model,
        success,
        error: attemptResult.error || undefined,
        errorCode: attemptResult.errorCode || undefined,
      });

      if (success) {
        // Success: return result
        finalResult = {
          agent: agentName,
          task,
          text: attemptResult.text,
          exitCode: 0,
          usage: attemptResult.usage,
          model: attemptResult.model,
          attemptedModels,
          modelAttempts,
          error: null,
          cancelled: false,
        };
        return finalResult;
      }

      // Check if error is retryable and there are more candidates
      if (
        attemptResult.errorCode === PI_PROVIDER_CONTAINMENT_ERROR_CODE ||
        !isRetryableModelFailure(attemptResult.error) ||
        i === attemptsToTry - 1
      ) {
        // Non-retryable error or last attempt: return failure
        break;
      }

      log(
        `[pi-subagent-runner] Retryable failure: ${attemptResult.error} -> trying next model`,
      );
    }

    // All attempts failed
    finalResult = {
      agent: agentName,
      task,
      text: lastResult?.text || "",
      exitCode: 1,
      usage: lastResult?.usage || { input: 0, output: 0 },
      model: lastResult?.model || null,
      attemptedModels,
      modelAttempts,
      error: lastResult?.error || "All model candidates exhausted",
      errorCode: lastResult?.errorCode || null,
      cancelled: false,
    };
    return finalResult;
  } finally {
    decrementDepth(callId);
    // --- 6. Emit subagentComplete IPC event ---
    emitSubagentComplete(
      emit,
      options,
      toolId,
      finalResult?.text || "",
      finalResult ? finalResult.exitCode !== 0 : true,
      startTime,
      finalResult?.cancelled ?? false,
      {
        toolUses: totalToolUses,
        totalTokens:
          (finalResult?.usage?.input || 0) + (finalResult?.usage?.output || 0),
      },
      resolvedAgentId,
    );
    // --- 7. IMPL-007: persist durable subagent continuity child record +
    //        distill summary into parent. Best-effort, fire-and-forget on
    //        promise (await would block the synchronous caller). NO durable
    //        write when parent identity is missing (conversationId or toolId
    //        absent) — UI events above still emit normally.
    persistSubagentContinuity({
      options,
      agentName,
      task,
      toolId,
      finalResult,
      log,
    });
  }
}

// ---------------------------------------------------------------------------
// Result constructors
// ---------------------------------------------------------------------------

/**
 * Create an error SubagentResult.
 * @param {string} agent
 * @param {string} task
 * @param {string} error
 * @returns {SubagentResult}
 */
function makeErrorResult(agent, task, error, errorCode = null) {
  return {
    agent,
    task,
    text: "",
    exitCode: 1,
    usage: { input: 0, output: 0 },
    model: null,
    attemptedModels: [],
    modelAttempts: [],
    error,
    errorCode,
    cancelled: false,
  };
}

/**
 * Create a cancelled SubagentResult.
 * @param {string} agent
 * @param {string} task
 * @param {string[]} attemptedModels
 * @param {Array} modelAttempts
 * @returns {SubagentResult}
 */
function makeCancelledResult(agent, task, attemptedModels, modelAttempts) {
  return {
    agent,
    task,
    text: "",
    exitCode: 1,
    usage: { input: 0, output: 0 },
    model: null,
    attemptedModels,
    modelAttempts,
    error: "Execution cancelled",
    cancelled: true,
  };
}

// ---------------------------------------------------------------------------
// IPC event helpers (match Claude SDK subagent event shapes)
// ---------------------------------------------------------------------------

/**
 * Emit a subagentStart IPC event.
 * Preserves the wire shape the frontend reducer expects for the Agent tool.
 *
 * @param {function|null} emit - IPC emit function
 * @param {SubagentOptions} options - Runner options (requestId, etc.)
 * @param {string} toolId - Tool use ID for matching start/complete pairs
 * @param {string} agentName - Agent name (maps to agentType field)
 * @param {string} task - Task prompt (truncated for description field)
 */
function emitSubagentStart(emit, options, toolId, agentName, task) {
  if (!emit) return;
  try {
    emit({
      type: "subagentStart",
      id: options.requestId || "",
      toolId,
      agentType: agentName,
      description: task.length > 100 ? task.slice(0, 100) + "..." : task,
      isBackground: options.isBackground ?? false,
    });
  } catch {
    // IPC emit errors are non-fatal
  }
  // Synthesized `taskStarted` IPC event — mirrors the Claude path
  // (the pre-Spec-9 `task_started` branch). The frontend reducer
  // correlates the subagent activity item by `toolUseId === toolId`
  // (subagents.ts). Kept in a separate guarded emit so a failure here can
  // never affect the byte-identical subagentStart payload above.
  try {
    emit({
      type: "taskStarted",
      id: options.requestId || "",
      taskId: subagentTaskId(toolId),
      toolUseId: toolId,
      description: task.length > 100 ? task.slice(0, 100) + "..." : task,
      taskType: null,
    });
  } catch {
    // IPC emit errors are non-fatal
  }
}

/**
 * Emit a synthesized `taskProgress` IPC event (one per inner tool completion).
 * Preserves the `task_progress` wire shape the frontend expects
 * field-for-field. Wrapped in a non-fatal try/catch so IPC emit errors never
 * propagate into the subagent's tool-event handler.
 *
 * @param {function|null} emit - IPC emit function
 * @param {object} args
 * @param {string} [args.requestId] - Outer request id (`id` field)
 * @param {string} args.toolId - The run's RESOLVED subagent toolId
 * @param {number} args.toolUses - Cumulative inner tool-call count
 * @param {string|null} args.lastToolName - Name of the most recent inner tool
 * @param {number} args.totalTokens - Cumulative input+output tokens
 * @param {number} args.durationMs - Elapsed ms since the run's start anchor
 */
function emitTaskProgress(
  emit,
  { requestId, toolId, toolUses, lastToolName, totalTokens, durationMs },
) {
  if (!emit) return;
  try {
    emit({
      type: "taskProgress",
      id: requestId || "",
      taskId: subagentTaskId(toolId),
      toolUseId: toolId,
      description: "",
      totalTokens,
      toolUses,
      durationMs,
      lastToolName,
      summary: null,
    });
  } catch {
    // IPC emit errors are non-fatal
  }
}

/**
 * Emit a subagentComplete IPC event.
 * Preserves the wire shape the frontend reducer expects for the Agent tool.
 *
 * @param {function|null} emit - IPC emit function
 * @param {SubagentOptions} options - Runner options (conversationId, etc.)
 * @param {string} toolId - Tool use ID for matching start/complete pairs
 * @param {string} resultText - Agent output text
 * @param {boolean} isError - Whether execution failed
 * @param {number} startTime - Date.now() at execution start
 * @param {boolean} [cancelled] - Whether execution was cancelled (not failed)
 * @param {{ toolUses: number, totalTokens: number }} [stats] - Aggregate run
 *   metrics for the synthesized `taskNotification` event. Defaulted so the
 *   early-return call sites (not-found / archive / visibility / depth-guard /
 *   no-candidates) can omit it without throwing.
 * @param {string|null} [agentId] - Resolved first-class agent DB id
 *   (`agent_<slug>`, mirroring agents/initLoader.mjs). Replaces the prior
 *   hardcoded null so the subagentComplete event carries the canonical id used
 *   for `lastAgentId` resumption. Defaulted to null so any caller that cannot
 *   resolve a slug stays backward-compatible.
 */
function emitSubagentComplete(
  emit,
  options,
  toolId,
  resultText,
  isError,
  startTime,
  cancelled = false,
  stats = { toolUses: 0, totalTokens: 0 },
  agentId = null,
) {
  if (!emit) return;
  try {
    emit({
      type: "subagentComplete",
      id: options.requestId || "",
      toolId,
      agentId,
      sessionId: options.conversationId || null,
      result: resultText || "",
      isError,
      cancelled,
      durationMs: Date.now() - startTime,
    });
  } catch {
    // IPC emit errors are non-fatal
  }
  // Synthesized `taskNotification` IPC event — mirrors the Claude path
  // (the pre-Spec-9 `task_notification` branch) field-for-field.
  // Status mapping: cancelled → 'stopped', error → 'failed', else 'completed'
  // (matches the Rust + frontend variants). Separate guarded emit keeps the
  // subagentComplete payload above byte-identical.
  const status = cancelled ? "stopped" : isError ? "failed" : "completed";
  try {
    emit({
      type: "taskNotification",
      id: options.requestId || "",
      taskId: subagentTaskId(toolId),
      toolUseId: toolId,
      status,
      summary: (resultText || "").slice(0, 2000),
      outputFile: null,
      sessionId: options.conversationId || null,
      totalTokens: stats.totalTokens,
      toolUses: stats.toolUses,
      durationMs: Date.now() - startTime,
    });
  } catch {
    // IPC emit errors are non-fatal
  }
}

// ---------------------------------------------------------------------------
// IMPL-007: Subagent continuity persistence + parent distillation
// ---------------------------------------------------------------------------

// Cached module promise for the continuity store. Per-call dynamic imports
// under jsdom + vitest occasionally fail to resolve the second time when
// fired in quick succession (parallel subagents under pi-parallel-executor
// can trigger this); caching the promise once eliminates the race.
let _continuityStoreModulePromiseForSubagent = null;
function _getContinuityStoreModuleForSubagent() {
  if (!_continuityStoreModulePromiseForSubagent) {
    _continuityStoreModulePromiseForSubagent = import("../continuity/store.mjs");
  }
  return _continuityStoreModulePromiseForSubagent;
}

/**
 * Persist a durable child continuity record for the subagent run AND append
 * a distilled summary to the parent conversation's continuity.
 *
 * Skipped silently when:
 *   - `options.getContinuityRoot` is missing / not a function, OR
 *   - the resolver returns a falsy value, OR
 *   - `options.conversationId` is empty (no parent identity), OR
 *   - `toolId` is empty (no subagent identity).
 *
 * In all skip cases the function returns without writing anything; UI events
 * remain the only side-effect of the subagent run.
 *
 * Distillation contract (IMPL-007):
 *   - Child record stores: currentObjective (task), decisions[] (result as
 *     a single 'system' source decision capped to CAP_BODY).
 *   - Parent record gains: one decisions[] entry of the form
 *     "Subagent {agent} completed: {task}" with source='system', so the
 *     parent transcript records the spawn happened without absorbing the
 *     full child response. Bounded by CAP_DECISIONS via normalize().
 *
 * Errors are non-fatal — logged at warn level and swallowed. Returning early
 * means the parent flow continues regardless of disk state.
 *
 * @param {object} args
 * @param {SubagentOptions} args.options
 * @param {string} args.agentName
 * @param {string} args.task
 * @param {string} args.toolId
 * @param {SubagentResult|null} args.finalResult
 * @param {function} args.log
 */
function persistSubagentContinuity({ options, agentName, task, toolId, finalResult, log }) {
  try {
    if (typeof options?.getContinuityRoot !== "function") return;
    const root = options.getContinuityRoot();
    if (!root || typeof root !== "string") return;

    const parentConversationId = options.conversationId;
    const subagentRunId = toolId;

    // AC: NO durable write when parent identity is missing — UI events stay
    // emitted upstream (already fired before this helper runs). The dual
    // guard here is a defense-in-depth check; recordSubagentContinuity itself
    // also returns null in this case, but bailing here avoids one dynamic
    // import on the no-op path.
    if (
      !parentConversationId ||
      typeof parentConversationId !== "string" ||
      !subagentRunId ||
      typeof subagentRunId !== "string"
    ) {
      return;
    }

    // Capture distilled fields BEFORE the async boundary so the underlying
    // SubagentResult reference can be GC'd if needed.
    const text = typeof finalResult?.text === "string" ? finalResult.text : "";
    const errorMsg =
      typeof finalResult?.error === "string" ? finalResult.error : null;
    const exitCode = typeof finalResult?.exitCode === "number" ? finalResult.exitCode : 1;
    const cancelled = !!finalResult?.cancelled;
    const ts = new Date().toISOString();

    _getContinuityStoreModuleForSubagent()
      .then(async ({ recordSubagentContinuity, updateContinuity }) => {
        // --- 1. Write the bounded child record ---
        await recordSubagentContinuity({
          root,
          parentConversationId,
          subagentRunId,
          mutator: () => ({
            currentObjective: `Subagent ${agentName}: ${task}`,
            decisions: [
              {
                id: `subagent-${subagentRunId}-result`,
                text: cancelled
                  ? `Subagent ${agentName} cancelled.`
                  : errorMsg
                    ? `Subagent ${agentName} failed: ${errorMsg}`
                    : text || `Subagent ${agentName} completed with no text.`,
                source: "system",
                ts,
              },
            ],
          }),
        });

        // --- 2. Distill into parent continuity (one bounded decision) ---
        // Use a stable id so concurrent retries of the same toolId don't
        // produce duplicate entries (mergeByIdNewest dedup by id).
        const parentDecisionId = `subagent-${subagentRunId}`;
        const parentDecisionText = cancelled
          ? `Subagent ${agentName} cancelled: ${task}`
          : exitCode === 0
            ? `Subagent ${agentName} completed: ${task}`
            : `Subagent ${agentName} failed: ${task}`;
        await updateContinuity(root, parentConversationId, () => ({
          decisions: [
            {
              id: parentDecisionId,
              text: parentDecisionText,
              source: "system",
              ts,
            },
          ],
        }));
      })
      .catch((err) => {
        log?.(
          `[pi-subagent-runner] continuity persist failed (non-fatal): ${err?.message || err}`,
        );
      });
  } catch (err) {
    log?.(
      `[pi-subagent-runner] continuity resolver failed (non-fatal): ${err?.message || err}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Exports for testing / internal use
// ---------------------------------------------------------------------------

/**
 * Get current depth map size (for testing/diagnostics).
 * @returns {number}
 */
export function getActiveDepthCount() {
  return _depthMap.size;
}
