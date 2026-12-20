/**
 * Pi Agent Session - Tool-calling agent wrapper around pi-coding-agent
 *
 * Provides `piAgentQuery()` which creates a Pi agent session with tool
 * calling capabilities (Read, Bash, Edit, Write, Grep, Find, Ls) plus
 * any custom Orion tools (knowledge_search).
 *
 * Events from the Pi agent session are translated to Orion IPC format
 * (camelCase) and emitted via the provided emit function.
 *
 * Session persistence: When a `conversationId` is provided, the session
 * is persisted to disk via the Pi SessionManager. On subsequent turns
 * (same conversationId), the prior session is resumed for multi-turn
 * context continuity. Without a conversationId, falls back to in-memory
 * sessions (no persistence).
 *
 * @module engine/pi-session
 */

import { getModel } from "@earendil-works/pi-ai/compat";
import { resolveExtraPiModel } from "./pi-extra-models.mjs";
import {
  createAgentSession,
  // createCodingTools, createGrepTool, createFindTool, createLsTool —
  // removed: all Pi tools are now created via pi-sandbox/createSandboxedPiTools
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "fs";
import { join, sep, resolve } from "path";

import { log as defaultLog } from "../protocol/emit.mjs";
import { ACCESS_POLICY_REVISION } from "../permissions/access-policy-rollout.mjs";
// IMPL-008.5 PHASE 4: task_run message persistence. When piAgentQuery receives
// a taskRunId, the tool_execution_start / tool_execution_end handlers log
// tool_use / tool_result rows into task_run_messages. Redaction is handled
// inside appendMessage via redact.scrub / scrubToJson.
import { appendMessage as _taskRunMessageAppend } from "../tasks/message-log.mjs";
import {
  createOrResumeSession,
  disposeSession as disposeSessionManager,
} from "./pi-session-manager.mjs";
import {
  createOrionHookExtension,
  loadHooksConfig,
} from "./pi-hook-adapter.mjs";
import {
  getOrCreateModelRegistry,
  applyOrionAnthropicContextVariant,
  ORION_ANTHROPIC_PROVIDER,
} from "./pi-model-registry.mjs";
import { createSkillsBudgetFilter } from "./pi-skills-budget.mjs";
// VAL-033 — OpenRouter BYOK sharp-edge guard. When OpenRouter is BYOK, every
// upstream request body must carry `provider.allow_fallbacks:false` AND
// `provider.only:[<slug>]` so OpenRouter can never silently re-route to a
// pricier upstream and surprise-bill the user's credits.
import {
  applyOpenRouterGuard,
  readOpenRouterLockSlugs,
} from "./openrouter-guard.mjs";
// isPiProviderByok parses ORION_PI_BYOK — the comma-list of Pi provider slugs
// currently in BYOK mode. Reused here (do NOT reimplement the parse).
import { isPiProviderByok } from "../usage-reporter.mjs";
// Spec 5 (M14/M15): pi-session no longer imports pi-live-session-cache —
// caching is a HOST decision. The host (engine/pi-session-host.mjs, the
// SOLE cache caller) passes `cacheHooks` through runPiAgentQuery; without
// hooks (cron/autopilot/subagent/utility paths) nothing is cached and the
// session is disposed at query end.
import {
  assertPiToolRegistration,
  extendPreparedWithPackageTools,
  preparePiToolRegistration,
} from "./pi-tool-registration.mjs";
// PARA tool-complete side-effect parity with the Claude path
// (the pre-Spec-9 Claude tool_result path). The Pi engine's tool_execution_end
// must run the SAME three Claude-only side-effects, in the SAME order, all
// fail-safe. Extracted to a leaf module so tests can import it WITHOUT pulling
// pi-session's heavy pi-coding-agent import graph (same rationale as
// lib/para-command-detect.mjs). Re-exported for the production call site below.
import { runPiToolCompleteSideEffects } from "./pi-tool-complete-side-effects.mjs";
import { assertPiProviderAllowed } from "./pi-provider-containment.mjs";
import {
  createVisibleArtifactTracker,
  noteVisibleArtifactToolResult,
} from "../canvas/visible-artifact-result.mjs";

export { runPiToolCompleteSideEffects };

// Spec 7 (A2/M12): classifyErrorCode moved to the pi-errors leaf;
// mapEffortToThinking + ensureNullAgentDir moved to pi-session-utils.
// Re-exported here so existing pi-session consumers keep working; the
// subagent runner imports the NEW homes (that is the allowlist-shrink seam).
export { classifyErrorCode } from "./pi-errors.mjs";
import { PiModelUnresolvedError, PiSessionStaleError } from "./pi-errors.mjs";
export {
  mapEffortToThinking,
  ensureNullAgentDir,
} from "./pi-session-utils.mjs";
import { classifyErrorCode } from "./pi-errors.mjs";
import {
  mapEffortToThinking,
  ensureNullAgentDir,
} from "./pi-session-utils.mjs";

/**
 * Load context files for Pi's # Project Context section.
 * Explicit injection — no walk-up discovery.
 *
 * @param {string} effectiveCwd - Project dir or vault root
 * @param {string|null} vaultRoot - Vault root (for vault-level AGENTS.md)
 * @returns {Array<{path: string, content: string}>}
 */
function loadOrionContextFiles(effectiveCwd, vaultRoot) {
  const agentsFiles = [];
  const names = ["CLAUDE.md", "AGENTS.md"];

  for (const name of names) {
    const p = join(effectiveCwd, name);
    if (existsSync(p)) {
      agentsFiles.push({ path: p, content: readFileSync(p, "utf-8") });
      break;
    }
  }

  if (vaultRoot && vaultRoot !== effectiveCwd) {
    for (const name of ["AGENTS.md", "CLAUDE.md"]) {
      const p = join(vaultRoot, name);
      if (existsSync(p)) {
        agentsFiles.push({ path: p, content: readFileSync(p, "utf-8") });
        break;
      }
    }
  }

  return agentsFiles;
}

/**
 * Detect whether a Pi `read` tool call targets a SKILL.md file under a
 * configured skillsPaths root. Strict match — rogue SKILL.md files outside
 * configured skill roots are ignored.
 *
 * @param {string} toolName - The Pi tool name (we only synthesize for 'read')
 * @param {object} args - Tool args; we check args.filePath or args.path
 * @param {string[]} skillsPaths - Configured skill root directories
 * @returns {string|null} skillName if matched, else null
 */
export function detectSkillRead(toolName, args, skillsPaths) {
  if (toolName !== "read") return null;
  const filePath = args?.filePath ?? args?.path;
  if (typeof filePath !== "string" || !filePath.endsWith("/SKILL.md"))
    return null;
  if (!Array.isArray(skillsPaths) || skillsPaths.length === 0) return null;

  const normalized = resolve(filePath);
  const underConfiguredRoot = skillsPaths.some((root) => {
    if (!root || typeof root !== "string") return false;
    const normalizedRoot = resolve(root);
    return (
      normalized.startsWith(normalizedRoot + sep) ||
      normalized === normalizedRoot
    );
  });
  if (!underConfiguredRoot) return null;

  // Normalize to forward slashes for portable regex matching (Windows compatibility).
  // path.resolve() returns backslash-separated paths on Windows, so the regex
  // below would never match without this normalization.
  const forwardSlash = normalized.replace(/\\/g, "/");
  const m = forwardSlash.match(/\/skills\/([^/]+)\/SKILL\.md$/);
  return m ? m[1] : null;
}

/**
 * IMPL-007: Persist a Pi compaction lifecycle event to structured continuity
 * as fire-and-forget background work. Returns immediately so the synchronous
 * subscribe-callback path stays non-blocking.
 *
 * No-op (returns synchronously without scheduling work) when:
 *   - `getContinuityRoot` is missing / not a function, OR
 *   - the resolver returns a falsy value, OR
 *   - `conversationId` is empty.
 *
 * Persist failures are swallowed via .catch + log; never throw to the caller.
 *
 * @param {object} args
 * @param {(() => (string|null|undefined))|null|undefined} args.getContinuityRoot
 * @param {string|null|undefined} args.conversationId
 * @param {'start'|'end'} args.phase
 * @param {string|null|undefined} [args.trigger]
 * @param {(msg: string) => void} args.logFn
 */
// Cached module promise for the continuity store. Hoisted because (a) it
// keeps the module out of the hot-path require graph until first use, and
// (b) per-call dynamic imports under jsdom + vitest occasionally fail to
// resolve the second time (observed during IMPL-007 testing) — caching the
// promise once eliminates the race entirely.
let _continuityStoreModulePromise = null;
function _getContinuityStoreModule() {
  if (!_continuityStoreModulePromise) {
    _continuityStoreModulePromise = import("../continuity/store.mjs");
  }
  return _continuityStoreModulePromise;
}

function persistPiCompactEvent({ getContinuityRoot, conversationId, phase, trigger, logFn }) {
  try {
    if (typeof getContinuityRoot !== "function") return;
    const root = getContinuityRoot();
    if (!root || typeof root !== "string") return;
    if (!conversationId || typeof conversationId !== "string") return;

    _getContinuityStoreModule()
      .then(({ recordCompactEvent }) =>
        recordCompactEvent({
          root,
          conversationId,
          engine: "pi",
          phase,
          trigger: trigger || undefined,
        }),
      )
      .catch((err) => {
        logFn?.(
          `[pi-session] compactEvent(${phase}) persist failed: ${err?.message || err}`,
        );
      });
  } catch (err) {
    // Defensive: caller-supplied getContinuityRoot could throw synchronously.
    logFn?.(
      `[pi-session] compactEvent(${phase}) resolver failed: ${err?.message || err}`,
    );
  }
}

function persistPiCompactSummary({ getContinuityRoot, conversationId, summary, trigger, logFn }) {
  try {
    if (typeof getContinuityRoot !== "function") return;
    const root = getContinuityRoot();
    if (!root || typeof root !== "string") return;
    if (!conversationId || typeof conversationId !== "string") return;
    if (typeof summary !== "string") return;
    const normalizedSummary = summary.trim();
    if (normalizedSummary.length === 0) return;

    _getContinuityStoreModule()
      .then(({ recordCompactSummary }) =>
        recordCompactSummary({
          root,
          conversationId,
          engine: "pi",
          summary: normalizedSummary,
          trigger: trigger || undefined,
        }),
      )
      .catch((err) => {
        logFn?.(
          `[pi-session] compactSummary persist failed: ${err?.message || err}`,
        );
      });
  } catch (err) {
    logFn?.(
      `[pi-session] compactSummary resolver failed: ${err?.message || err}`,
    );
  }
}

/**
 * Run a Pi agent query with tool calling support.
 *
 * Creates a Pi AgentSession with a DefaultResourceLoader that uses Orion's
 * system prompt (via systemPromptOverride) and controlled context injection
 * (via agentsFilesOverride). Pi handles skill formatting, context section,
 * date/cwd, compaction, and retry natively.
 *
 * @param {object} params
 * @param {{ engine: 'pi', provider: string, modelId: string }} params.route - Routing result
 * @param {string} params.prompt - User's message text
 * @param {string} [params.orionSystemPrompt] - Complete Orion system prompt (assembled upstream by pi-system-prompt.mjs)
 * @param {Array} [params.customTools] - Orion custom tools in Pi ToolDefinition format
 * @param {function} params.emit - Function to emit Orion IPC events
 * @param {string} params.requestId - Orion request ID
 * @param {string} [params.cwd] - Working directory for the agent session
 * @param {string[]} [params.skillsPaths] - Skill directories for ResourceLoader
 * @param {string} [params.vaultRoot] - Vault root for context file injection
 * @param {string} [params.effort] - Effort level ('low', 'medium', 'high', 'max')
 * @param {AbortSignal} [params.abortSignal] - Abort signal for cancellation
 * @param {object} [params.capabilities] - User capability preferences
 * @param {string} [params.conversationId] - Orion conversation ID for session persistence
 * @param {boolean} [params.isContinue] - True when resuming a previous turn
 * @param {Array} [params.conversationHistory] - Prior turns for cross-engine context injection
 * @param {Array<function(Array): Array>} [params.toolMiddleware] - Middleware functions
 * @param {object} [params.existingSession] - Cached Pi AgentSession from pi-live-session-cache for session reuse
 * @param {string|null} [params.agentSlug] - Agent binding at session creation (recorded in cache metadata for agent-change eviction)
 * @param {() => (string|null)} [params.getContinuityRoot] - IMPL-007: optional resolver
 *   returning the structured continuity root. When set + non-null AND a
 *   conversationId is present, Pi compaction lifecycle events are persisted to
 *   continuity via `recordCompactEvent`. Best-effort; falls silent on any
 *   persist failure. Production wiring lands in IMPL-008; until then this is
 *   null and the UI emission path is unchanged.
 * @returns {Promise<object>} Result data with text, usage, cost, engine metadata
 */
export async function piAgentQuery({
  route,
  prompt,
  // chat-attachment-robustness TASK-003 (F1): Pi multimodal image attachments
  // (ImageContent[] = { type:'image', data, mimeType }). Passed as the second
  // arg of session.prompt(text, { images }). Undefined/empty → text-only
  // (unchanged). Built upstream in run-pi-engine.mjs from command.content_blocks.
  images,
  orionSystemPrompt,
  customTools,
  emit,
  requestId,
  cwd,
  skillsPaths,
  vaultRoot,
  effort,
  abortSignal,
  conversationId,
  isContinue,
  // Spec 7 (B2/M5d): deliberately inert here — the HOST renders history into
  // the system-prompt preamble (buildCrossEngineContext); pi-session never
  // consumes raw turns.
  conversationHistory: _conversationHistory,
  capabilities,
  toolMiddleware,
  sessionRef,
  // Pi Sandbox integration (docs/architecture/sdk-sandbox-and-permissions.md)
  canUseTool, // Bound canUseTool closure for permission prompts
  sessionType, // 'cron' → auto-deny sandbox prompts; else interactive
  // Spec 5 (PiSessionHost profiles, M8/M20): 'standard' = today's full
  // surface (default — every existing caller is untouched); 'none' = the
  // utility-completion surface (runPiCompletion): toolProfile 'none' skips
  // sandbox base-tool construction entirely (tools: []), hookProfile 'none'
  // skips the Orion hook extension (no hook can fire — evaluator-hook
  // recursion safety).
  toolProfile = "standard",
  hookProfile = "standard",
  // Spec 7 (A3/M2): 'memory' forces SessionManager.inMemory() even with a
  // conversationId (subagent children never persist to pi-sessions/).
  sessionPersistence,
  // Spec 7 (A3/M3): runner-built child base tools — when provided (subagent
  // path) they replace the inline createSandboxedPiTools construction.
  baseToolsOverride,
  // Spec 7 (A4): explicit thinking level (subagent agentDef.thinking
  // override — can name levels effort cannot express, e.g. 'off'/'xhigh').
  thinkingLevelOverride,
  // Spec 5 (M14/M15): host-owned cache callbacks. Shape:
  //   { noteFreshSession(session, metadata): boolean,  // true => cache took ownership
  //     touchReuse(): void,                            // reuse-turn lastUsed touch
  //     evictOnError(reason): void }                   // reused-turn error eviction
  // Null/absent => this query NEVER touches the live-session cache and any
  // fresh session is disposed in the finally below (uncached-conversationId
  // leak fix, M15).
  cacheHooks = null,
  // Spec 5 (shared-SettingsManager seam, Spec 4 M-obligation): when the host
  // threads the @orion/pi-runtime package it must pass the SAME
  // SettingsManager instance to the loader AND createAgentSession (the
  // package entry + tuned compaction/retry live on one object). Null/absent
  // keeps today's inline SettingsManager.inMemory (IMPL-004 values).
  settingsManager = null,
  // Spec 6 (A4 — brief M13/M9): the threaded @orion/pi-runtime package.
  // Shape: { loader, settingsManager, extensionToolDefs }. The HOST builds
  // the loader (buildOrionRuntimeLoader) and PRE-LOADS it via
  // loadOrionRuntimePackage(loader, frozenContext) — the ONLY sanctioned
  // reload call site (mutex + frozen-context binding); pi-session never
  // calls a bare loader.reload(). When present:
  //   - the inline DefaultResourceLoader construction is SKIPPED (the
  //     provided loader carries systemPromptOverride/agentsFilesOverride/
  //     skills wiring, host-built);
  //   - the inline Orion hook factory is SKIPPED (M9 — the package
  //     extension is the single hook home; hooksConfig rides the frozen
  //     context);
  //   - runtimePackage.settingsManager reaches createAgentSession (the ONE
  //     shared instance);
  //   - extensionToolDefs (the adapter-registry registeredToolSink — the
  //     guard-wrapped defs actually registered on the Pi API) extend the
  //     assert + cached-metadata surface via extendPreparedWithPackageTools.
  // Null keeps today's construction byte-identical.
  runtimePackage = null,
  runtimeSessionIdOverride = null,
  projectSwitchPreflightResult = null,
  projectSwitchPromptResolved = null,
  projectSwitchReleaseBeforeAcceptance = null,
  sandboxPolicyOverride, // User policy override from capability settings
  sandboxEnabled = true, // Master switch — set false to disable sandbox entirely
  accessMode = 'sandboxed',
  securityProfileRevision = ACCESS_POLICY_REVISION,
  securityFingerprint = null,
  runPolicyContext = null,
  turnBinding = null,
  // P1.5/P5.4 (PLAN-mcp-dual-engine-alignment): first-token bash command
  // lists, derived per query in run-pi-engine.mjs and forwarded into
  // createSandboxedPiTools → bash-wrapper. Bypass = enabled native CLI slugs
  // + built-in Orion CLIs (run unsandboxed, hardened env — Claude
  // excludedCommands parity); denied = Settings-disabled slugs (hard refusal).
  commandPrefixBypass = [],
  deniedCommandPrefixes = [],
  existingSession, // Cached AgentSession from pi-live-session-cache
  // Stage C (PLAN-agent-picker-selection-fix): agent binding at session
  // creation, recorded in cache metadata so runPiEngineCached can evict when
  // the binding changes (the system prompt is frozen per-session).
  agentSlug = null,
  // IMPL-008.5 PHASE 4: when set, tool_execution_start / tool_execution_end
  // emit appendMessage into task_run_messages (tool_use / tool_result rows).
  // Null/undefined → zero persistence side-effects (backward compat).
  taskRunId,
  // PARA-sync parity: optional memory-invoke bridge for post-knowledge-store
  // embedding backfill. Threaded from run-pi-engine → runPiAgentQuery →
  // piAgentQuery. Null-safe — when absent, the embed-after-store branch in
  // tool_execution_end is skipped (no throw).
  memoryInvoke = null,
  // VAL-C1/C2 (pi-parity observability-granularity): per-query Langfuse
  // dependencies + a mutable api-turn tracker. When provided, each message_end
  // creates a generation span named `api-turn-N` with `model` at the top
  // level (NOT in metadata) so the Langfuse model-filter and per-turn
  // breakdown work for Pi sessions. Null-safe: when langfuseDeps is missing
  // or langfuseDeps.enabled is false, span creation is silently skipped.
  // The wrapping `pi-agent-${provider}/${modelId}` span is still created by
  // pi-query-lifecycle.mjs AFTER the query — by design these per-turn spans
  // appear as siblings of that wrapping span, not children (D4 fallback;
  // see commit message + plan for rationale).
  langfuseDeps,
  apiTurnTracker,
  // IMPL-007: optional structured-continuity resolver. When provided AND
  // conversationId is non-empty, Pi compaction lifecycle events are persisted
  // to compactEvents[] in addition to the existing UI card emission. Null /
  // returning null = legacy UI-only behaviour (no persist).
  getContinuityRoot,
}) {
  const { provider, modelId } = route;
  const logFn = defaultLog;
  const isReusedSession = !!existingSession;
  // Spec 7 (F1/SPEC7-V1): FUNCTION-scoped — the sessionResult construction
  // reads getSessionId() outside the fresh-construction block; a block-scoped
  // declaration made the read a swallowed ReferenceError (runtimeSessionId
  // always null → the M4 stamping write path was dead).
  let sessionManager = null;
  let diagnosticApiFamily = route?.apiFamily ?? route?.api ?? null;

  let session = null;
  let unsubscribe = null;
  // Spec 5 (M15): true when the host's cacheHooks took ownership of the
  // session (or this is a reused, already-cached session). The finally
  // below disposes any session the cache does NOT own.
  let wasCached = false;
  let accumulatedText = "";
  let accumulatedThinking = "";
  let sessionResult = null;
  let latestAgentEndEvent = null;
  const terminalToolSummaries = [];
  const visibleArtifactTracker = createVisibleArtifactTracker();
  let projectSwitchAccepted = false;
  // VAL-B3 (pi-parity): per-toolId interval map for synthesized toolProgress
  // events. Pi tools are synchronous request/response and emit no streaming
  // progress signal; we synthesize a 1000ms tick between tool_execution_start
  // and tool_execution_end so tool cards animate the same as Claude SDK. The
  // first tick fires AFTER 1 second (setInterval semantics) — sub-second tools
  // never animate, matching the Claude SDK threshold (~1s). Declared at
  // function scope so both the subscribe-handler closure AND the outer
  // finally block can reach it for cleanup.
  // Map<toolId, NodeJS.Timeout>
  const _toolProgressIntervals = new Map();

  // VAL-C1 (pi-parity observability-granularity): query start timestamp used
  // as the lower bound for the first api-turn span's duration. After each
  // message_end the tracker advances currentTurnStartTime to that moment so
  // subsequent turns measure from message_end → message_end.
  const queryStartMs = Date.now();

  // Pi expands `/skill:name args...` into a SKILL.md read. We capture the
  // intent here (before prompt dispatch) so we can synthesize a canonical
  // Claude-SDK-shaped `Skill` toolStart when Pi's `read` tool fires on the
  // corresponding SKILL.md. Consumed on the first matching read.
  const pendingSkillArgs = new Map(); // skillName → argsText (≤70 chars)
  {
    const skillMatch =
      typeof prompt === "string"
        ? prompt.match(/^\/skill:([\w-]+)(?:\s+([\s\S]*))?$/)
        : null;
    if (skillMatch) {
      const skillName = skillMatch[1];
      const argsText = (skillMatch[2] || "").slice(0, 70);
      pendingSkillArgs.set(skillName, argsText);
    }
  }

  try {
    // Keep containment centralized so top-level, switch_model, and delegated
    // child routes cannot disagree about which providers are safe to enter.
    assertPiProviderAllowed(provider, { contextLabel: "pi-session:entry" });

    // ─── Session reuse: subsequent-turn path ───
    // When an existingSession is provided (from pi-live-session-cache), skip ALL
    // setup code (model resolution, tools, ResourceLoader, createAgentSession)
    // and reuse the live session directly. This preserves accumulated context,
    // enables implicit Gemini caching, and eliminates ~300ms of setup per turn.
    if (isReusedSession) {
      session = existingSession;
      wasCached = true; // the cache already owns this live session
      if (conversationId) cacheHooks?.touchReuse?.();
      logFn(
        `[pi-session] Reusing cached session for conversationId=${conversationId}, requestId=${requestId}`,
      );

      // IMPL-3.5: prompt:submit hooks (para-context, automation-intent) fire only on
      // first turn — they inject dynamic context into the system prompt which is
      // embedded in the session's _baseSystemPrompt. On subsequent turns, Pi SDK's
      // before_agent_start event (agent-session.js:750-773) rebuilds the system prompt
      // from _baseSystemPrompt each turn, so first-turn context persists.
      // This matches OpenClaw's pattern: skills/context are frozen at session creation.
      // If mid-conversation context refresh is needed in the future, we can fire
      // prompt hooks here and call applySystemPromptOverrideToSession().

      if (sessionRef) {
        sessionRef.current = session;
      }
    } else {
      // ─── First-turn path: full setup ───
      const { modelRegistry, authStorage } = getOrCreateModelRegistry();
      let model = modelRegistry.find(provider, modelId);

      // find() matches provider+id but does NOT check auth. A model can be "found"
      // in Pi's built-in list but unusable if the provider has no API key.
      // Check hasConfiguredAuth — if it fails, treat as not found and try fallback.
      if (model && !modelRegistry.hasConfiguredAuth(model)) {
        logFn(
          `[pi-session] Model ${provider}/${modelId} found but provider has no auth — trying fallback`,
        );
        model = null;
      }

      // Fallback chain: if native provider has no key, try OpenRouter.
      // OpenRouter model IDs use 'orPrefix/model' format where the prefix
      // may differ from the native provider name (e.g. xai→x-ai, mistral→mistralai).
      if (!model && provider !== "openrouter") {
        const OR_PREFIX = { xai: "x-ai", mistral: "mistralai", zai: "z-ai" };
        const orPrefix = OR_PREFIX[provider] || provider;
        const orModelId = `${orPrefix}/${modelId}`;
        const orFallback = modelRegistry.find("openrouter", orModelId);
        if (orFallback) {
          logFn(`[pi-session] Falling back to OpenRouter: ${orModelId}`);
          model = orFallback;
        }
      }

      if (!model) {
        logFn(
          `[pi-session] No model found for ${provider}/${modelId} (no auth, no fallback)`,
        );
        model = getModel(provider, modelId);
      }

      // Offered models released after the pinned pi-ai snapshot are absent from
      // its bundled catalog (getModel -> undefined). Resolve them from the shared
      // inline-descriptor map so they run instead of silently falling through.
      if (!model) {
        const extra = resolveExtraPiModel(provider, modelId);
        if (extra) {
          model = extra;
          logFn(
            `[pi-session] Resolved ${provider}/${modelId} from pi-extra-models (out-of-bundle descriptor)`,
          );
        }
      }

      // Ollama: local models are dynamic and exist in NO static catalog, so
      // find()/getModel() return undefined even though the `ollama` provider is
      // registered (dummy apiKey + baseUrl) in getOrCreateModelRegistry. Without
      // this, a selected local model silently resolves to undefined and never
      // runs. Construct the OpenAI-compatible model descriptor inline from the
      // registered provider config (baseUrl mirrors pi-model-registry.mjs).
      if (!model && provider === "ollama") {
        const ollamaBaseUrl =
          process.env.OLLAMA_BASE_URL || "http://localhost:11434/v1";
        model = {
          id: modelId,
          name: modelId,
          api: "openai-completions",
          provider: "ollama",
          baseUrl: ollamaBaseUrl,
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, // local = free
          contextWindow: 32768, // conservative default; local models vary
          maxTokens: 8192,
        };
        logFn(
          `[pi-session] Constructed local Ollama model descriptor for ollama/${modelId} (baseUrl=${ollamaBaseUrl})`,
        );
      }

      // F4 (Spec 8 fix round): the INTERNAL orion-anthropic provider must
      // NEVER fall through to createAgentSession(model: undefined) —
      // pi-coding-agent's findInitialModel would silently substitute another
      // authed provider's default model (wrong model AND wrong billing
      // channel; the exact class M7 repaired at the registration layer).
      // An unresolvable orion-anthropic route fails typed instead; utility
      // callers (evaluators, title, task-prompt, dream, distillation) catch
      // and fall open to their deterministic pre-network fallbacks.
      if (!model && provider === ORION_ANTHROPIC_PROVIDER) {
        throw new PiModelUnresolvedError(
          `orion-anthropic route ${provider}/${modelId} did not resolve from the model registry — ` +
            "refusing cross-provider substitution (transport unregistered, or id unknown to the pinned catalog)",
          { provider, modelId },
        );
      }

      // VAL-033 — OpenRouter BYOK sharp-edge guard.
      // Key on the RESOLVED model's provider (`model.provider`), NOT the route
      // provider: the native→OpenRouter fallback path above can reassign
      // `model` to an OpenRouter model while `provider` keeps the native name.
      // When OpenRouter is BYOK, clone the model and inject
      // `compat.openRouterRouting = { allow_fallbacks:false, only:[<slug>] }`
      // so the Pi SDK copies it into every upstream request body. The clone is
      // per-query and scoped — never mutate the shared registry model in place.
      // When OpenRouter is NOT BYOK (Orion's pooled-credits key), do nothing:
      // Orion's key, Orion's routing choice.
      if (model && model.provider === "openrouter" && isPiProviderByok("openrouter")) {
        const lockSlugs = await readOpenRouterLockSlugs(logFn);
        model = applyOpenRouterGuard(model, lockSlugs);
        logFn(
          `[pi-session] OpenRouter BYOK guard applied: ` +
            `allow_fallbacks=false only=[${(lockSlugs.length ? lockSlugs : ["<default>"]).join(",")}]`,
        );
      }

      // Spec 3: orion-anthropic [1m] variant — per-query clone
      // of the base descriptor (1M window + context-1m beta header) fed to
      // createAgentSession below. wants1M is read from the ROUTE exclusively
      // (the resolver sets it on raw ids; build-query-context rehydrates it
      // on the pre-stripped interactive path). The Pi SDK derives compaction
      // thresholds from this descriptor's contextWindow, so window agreement
      // is automatic. No-op for bare routes and every other provider.
      if (model && route.provider === ORION_ANTHROPIC_PROVIDER && route.wants1M) {
        model = applyOrionAnthropicContextVariant(model, route);
        logFn(
          `[pi-session] orion-anthropic 1M context variant applied for ${modelId} ` +
            `(contextWindow=${model.contextWindow})`,
        );
      }
      diagnosticApiFamily = model?.api ?? diagnosticApiFamily;

      const thinkingLevel = thinkingLevelOverride ?? mapEffortToThinking(effort);

      logFn(
        `[pi-session] Creating agent session: provider=${provider}, model=${modelId}, thinking=${thinkingLevel}`,
      );

      // Hoisted early: effectiveCwd is needed both by the session manager and by the
      // cwd-bound tool factories below. Duplicate declaration later in the function
      // has been removed to prevent the TDZ clash.
      const effectiveCwd = cwd || process.cwd();

      // Resolve session manager: persistent (disk) when conversationId is
      // available, in-memory fallback otherwise. Spec 7 (A3/M2):
      // sessionPersistence 'memory' forces the in-memory home even WITH a
      // conversationId — subagent children must never write
      // {appData}/pi-sessions/ (their transcripts would otherwise enter
      // probePiSession's classification domain).
      if (conversationId && sessionPersistence !== "memory") {
        try {
          sessionManager = createOrResumeSession(conversationId, {
            cwd: effectiveCwd,
            isContinue: isContinue || false,
            runtimeSessionId: runtimeSessionIdOverride,
          });
        } catch (resumeErr) {
          // Spec 7 (D1/M11): a resume over invalid/stale persistence fails
          // LOUD with the typed class (PI_SESSION_STALE), never a silent
          // fresh session over corrupted state.
          throw new PiSessionStaleError(
            `Pi session resume failed for "${conversationId}": ${resumeErr?.message ?? resumeErr}`,
            { conversationId, cause: resumeErr },
          );
        }
      } else {
        sessionManager = SessionManager.inMemory();
      }

      // Pi Sandbox (docs/architecture/sdk-sandbox-and-permissions.md): build the sandboxed tool set.
      // Replaces the previous raw Pi tool factories with a layer that:
      //   - Bash: OS sandbox (sandbox-exec/bwrap) on macOS/Linux;
      //           canUseTool prompt on Windows / when sandbox unavailable
      //   - Read/Write/Edit/Grep/Find/Ls: in-process path policy checks with
      //           canUseTool prompt on miss; denyWrite entries hard-block
      //   - Env hardening: LD_PRELOAD, DYLD_*, NODE_OPTIONS stripped from Bash env
      //
      // Cron context (noUserAvailable=true): prompts auto-deny; hard-blocks still apply.
      const noUserAvailable = sessionType === "cron" || !canUseTool;
      let sandboxResult;
      if (Array.isArray(baseToolsOverride)) {
        // Spec 7 (A3/M3): the subagent runner's child-owned wrappers (fresh
        // sandbox wrappers in the child cwd, capability-filtered,
        // agent-allowlisted) REPLACE the inline sandbox construction — the
        // host threads them through so the child surface is built exactly
        // once, by the runner.
        sandboxResult = { tools: baseToolsOverride, sandboxActive: true };
      } else if (toolProfile === "none") {
        // Spec 5 (M20): utility completions carry NO base tools at all —
        // no sandbox construction, no fs/bash surface.
        sandboxResult = { tools: [], sandboxActive: false };
      } else {
        const { createSandboxedPiTools } = await import("./pi-sandbox/index.mjs");
        sandboxResult = await createSandboxedPiTools({
          cwd: effectiveCwd,
          projectRoot: runPolicyContext?.sandboxProjectRoot ?? null,
          canUseTool,
          noUserAvailable,
          userPolicyOverride: sandboxPolicyOverride,
          enabled: sandboxEnabled,
          accessMode,
          commandPrefixBypass,
          deniedCommandPrefixes,
          // #587 Phase C2: saved file/folder grants from the trusted authority.
          pathGrants: runPolicyContext?.pathGrants ?? [],
          log: logFn,
        });
      }
      const baseTools = sandboxResult.tools;
      logFn(
        `[pi-session] Sandbox: active=${sandboxResult.sandboxActive} ` +
          `noUserAvailable=${noUserAvailable} tools=${baseTools.map((t) => t?.name ?? "<unnamed>").join(",")}`,
      );

      // C2 fix: Respect capability preferences — disable tools when user settings restrict them
      const caps = capabilities || {};
      const bashDisabled = caps.code_execution_mode === "disabled";
      const editDisabled = caps.file_edit_mode === "read_only";
      let tools = baseTools;
      if (bashDisabled || editDisabled) {
        tools = baseTools.filter((t) => {
          if (bashDisabled && t?.name === "bash") return false;
          if (editDisabled && ["write", "edit"].includes(t?.name)) return false;
          return true;
        });
        logFn(
          `[pi-session] Capability restrictions: bash=${bashDisabled ? "disabled" : "ok"}, edit=${editDisabled ? "readOnly" : "ok"}, tools=${tools.map((t) => t?.name ?? "<unnamed>").join(",")}`,
        );
      }

      // IMPL-2: Apply tool middleware (env isolation, permission checks)
      // Middleware wraps execute() functions on both coding tools and custom tools.
      let effectiveTools = tools;
      let effectiveCustomTools = customTools || [];
      if (toolMiddleware && toolMiddleware.length > 0) {
        const { applyMiddleware } = await import("./pi-hooks.mjs");
        effectiveTools = applyMiddleware(tools, toolMiddleware);
        effectiveCustomTools = applyMiddleware(
          effectiveCustomTools,
          toolMiddleware,
        );
        logFn(
          `[pi-session] Applied ${toolMiddleware.length} middleware to ${effectiveTools.length} coding + ${effectiveCustomTools.length} custom tools`,
        );
      }

      // Build the effective system prompt for the ResourceLoader override.
      // orionSystemPrompt is the complete Orion prompt assembled by
      // engine/pi-system-prompt.mjs (called from handler.mjs / cron/context.mjs
      // / autopilot/dispatcher.mjs) with personality, agent catalog, web search,
      // vault root, cross-engine context, and auto-memory directive already
      // included. This file does NOT call the builder directly — it only
      // forwards the assembled string. memoryDir wiring lives at the 3 builder
      // callsites (T2 of WFS-pi-auto-memory-parity-2026-05-03).
      // (effectiveCwd was hoisted earlier for tool factories.)
      const finalPrompt = orionSystemPrompt || "";

      // IMPL-3.5: Hook context injection is now handled by the Pi Extension's
      // before_agent_start handler — it modifies the system prompt per-turn
      // with PARA context, automation intent, etc. No manual triggerHook needed.

      // Spec 6 (A4 — M13/M9): with a threaded runtime package, the HOST's
      // pre-loaded loader replaces the inline construction entirely and the
      // package extension is the single hook home (no inline factory).
      let resourceLoader;
      if (runtimePackage?.loader) {
        resourceLoader = runtimePackage.loader;
        logFn(
          "[pi-session] runtimePackage threaded — using the host's pre-loaded package loader (inline loader + inline hook factory skipped)",
        );
      } else {
        // IMPL-0: Skills budget filter — caps raw skill chars at 12K (~18K formatted).
        // The filter sorts project-local skills first, then trims to fit the budget.
        const skillsBudgetFilter = createSkillsBudgetFilter(undefined, {
          cwd: effectiveCwd,
          vaultRoot: vaultRoot || undefined,
        });

        // IMPL-3.5: Create Orion hook extension factory.
        // Bridges all 7 Claude hook types + context pruning to Pi SDK Extensions.
        // Registered once at session creation, persists across reused sessions.
        // Pass logFn so loadHooksConfig() can warn loudly if settings.json is
        // missing or empty — silent failure here was the root cause of pi-hooks
        // not firing in dev mode (DBG-2026-04-28-pi-hooks-silent-fail).
        let hookExtensionFactories = [];
        if (hookProfile === "none") {
          // Spec 5 (M20): utility completions register NO Orion hook
          // extension — an evaluator-hook-triggered completion can never
          // recurse into the hook system.
          logFn(
            "[pi-session] hookProfile=none — skipping Orion hook extension (utility completion)",
          );
        } else {
          const hooksConfig = loadHooksConfig(undefined, { log: logFn });
          const hookGroupCount = Object.keys(hooksConfig).length;
          logFn(
            `[pi-session] Loaded ${hookGroupCount} hook event group(s) from prompts/settings.json` +
              (hookGroupCount === 0 ? " — Pi hooks will not fire (see WARNING above)" : ""),
          );
          hookExtensionFactories = [
            createOrionHookExtension(hooksConfig, {
              log: logFn,
              conversationId,
              requestId,
            }),
          ];
        }

        // Create ResourceLoader with full Orion override (Path B: public API)
        // noExtensions: true blocks filesystem extension discovery, but inline
        // extensionFactories still run (Pi SDK loads them separately).
        resourceLoader = new DefaultResourceLoader({
          cwd: effectiveCwd,
          agentDir: ensureNullAgentDir(),
          noExtensions: true,
          noThemes: true,
          noPromptTemplates: true,
          additionalSkillPaths: skillsPaths || [],
          extensionFactories: hookExtensionFactories,
          skillsOverride: skillsBudgetFilter,
          systemPromptOverride: () => finalPrompt || undefined,
          agentsFilesOverride: () => ({
            agentsFiles: loadOrionContextFiles(effectiveCwd, vaultRoot || null),
          }),
        });
        await resourceLoader.reload();
      }
      const skillsResult = resourceLoader.getSkills();
      logFn(
        `[pi-session] ResourceLoader: cwd=${effectiveCwd}, skills=${(skillsPaths || []).length} paths, loaded=${skillsResult.skills.length} skills, contextFiles=${resourceLoader.getAgentsFiles().agentsFiles.length}`,
      );

      // IMPL-004: Explicit SettingsManager.inMemory prevents Pi from falling back to
      // NULL_AGENT_DIR/settings.json (which doesn't exist), silently applying hardcoded
      // defaults. Main sessions get tuned compaction/retry; subagents (pi-subagent-runner.mjs)
      // disable compaction entirely since they're short-lived in-memory sessions.
      // Spec 5: a host-provided settingsManager (the ONE runtime-package
      // instance) takes precedence — same object into createAgentSession.
      // Spec 6 (A4): the threaded package carries ITS shared instance (the
      // same object the loader was built with — M13).
      const effectiveSettingsManager =
        runtimePackage?.settingsManager ??
        settingsManager ??
        SettingsManager.inMemory({
          compaction: {
            enabled: true,
            reserveTokens: 12000,
            keepRecentTokens: 30000,
          },
          retry: {
            enabled: true,
            maxRetries: 5,
            baseDelayMs: 1000,
            maxDelayMs: 30000,
          },
        });

      // IMPL-019: Pi session init payload audit (F-08 diagnosis instrumentation).
      // Emits breakdown of system prompt / tools / schema sizes before session creation
      // so we can measure the impact of IMPL-020/021/022 fixes quantitatively.
      try {
        const promptChars = (finalPrompt || "").length;
        const builtinCount = effectiveTools.length;
        const customCount = effectiveCustomTools.length;
        const allTools = [...effectiveTools, ...effectiveCustomTools];
        const toolNames = allTools.map((t) => t?.name || "<unnamed>").join(",");
        const schemaChars = allTools.reduce((sum, t) => {
          try {
            return (
              sum +
              JSON.stringify({
                name: t?.name,
                description: t?.description,
                parameters: t?.parameters,
                schema: t?.schema,
              }).length
            );
          } catch {
            return sum;
          }
        }, 0);
        // IMPL-0: Skills budget audit
        const loadedSkills = skillsResult.skills;
        const skillsRawChars = loadedSkills.reduce(
          (sum, s) =>
            sum +
            (s.name || "").length +
            (s.description || "").length +
            (s.filePath || "").length,
          0,
        );
        logFn(
          `[pi-ctx-audit] systemPrompt: ${promptChars} chars | tools: ${builtinCount} builtin + ${customCount} custom = ${allTools.length} total | toolsSchema: ${schemaChars} chars`,
        );
        logFn(
          `[pi-ctx-audit] skills: ${loadedSkills.length} loaded, ${skillsRawChars} raw chars`,
        );
        logFn(`[pi-ctx-audit] toolNames: ${toolNames}`);
      } catch (auditErr) {
        logFn(`[pi-ctx-audit] audit failed (non-fatal): ${auditErr?.message}`);
      }

      const preparedToolRegistration = preparePiToolRegistration({
        baseTools: effectiveTools,
        customTools: effectiveCustomTools,
        contextLabel: "pi-session:fresh",
        // Spec 5 (M20): a utility completion (toolProfile 'none') is the ONE
        // legitimate zero-tool surface — everything else stays fail-closed.
        // Spec 7 (A4): a deliberately tool-less SUBAGENT is also valid (an
        // agent whose tools allowlist matches nothing — runner behavior
        // preserved; the post-creation surface assertion remains mandatory).
        allowEmpty: toolProfile === "none" || sessionType === "subagent",
      });

      // Spec 6 (A4 — M4 legs 3-4): the EXPECTED surface additionally carries
      // the package extension tools (guard-wrapped sink defs). They never
      // enter tools/customTools — Pi registers them through the extension
      // channel during the package load.
      const expectedToolSurface = extendPreparedWithPackageTools(
        preparedToolRegistration,
        runtimePackage?.extensionToolDefs,
        { contextLabel: "pi-session:fresh" },
      );

      const { session: agentSession } = await createAgentSession({
        model,
        thinkingLevel,
        // Spec 6: the ALLOWLIST carries base+custom+package names — Pi
        // filters extension-registered tools against `tools`, so package
        // tools must be named here to activate (real-package spec row).
        tools: expectedToolSurface.tools,
        customTools: preparedToolRegistration.customTools,
        cwd: effectiveCwd,
        sessionManager,
        settingsManager: effectiveSettingsManager,
        modelRegistry,
        authStorage,
        resourceLoader,
      });

      try {
        assertPiToolRegistration(agentSession, expectedToolSurface, {
          contextLabel: "pi-session:fresh",
        });
      } catch (registrationError) {
        try {
          agentSession.dispose?.();
        } catch (_disposeError) {
          // The registration error remains authoritative.
        }
        throw registrationError;
      }

      session = agentSession;

      // Spec 5 (M15b): caching is a HOST decision. Offer the fresh session
      // to the host's cacheHooks; without hooks (cron/autopilot/subagent/
      // utility) nothing is cached and the finally below disposes it.
      if (conversationId && typeof cacheHooks?.noteFreshSession === "function") {
        wasCached = cacheHooks.noteFreshSession(session, {
          provider,
          modelId,
          runtimeSessionId:
            sessionManager?.getSessionId?.() ??
            runtimeSessionIdOverride ??
            null,
          // Spec 3: the context variant is frozen into this
          // session's descriptor — runPiEngineCached evicts on a bare<->[1m]
          // toggle (or claude model switch) via this field.
          wants1M: route.wants1M ?? false,
          createdAt: Date.now(),
          lastUsedAt: Date.now(),
          conversationId,
          agentSlug: agentSlug ?? null,
          accessMode,
          securityProfileRevision,
          securityFingerprint,
          runPolicyIdentity: runPolicyContext?.policyIdentity ?? null,
          turnBinding,
          toolRegistration: {
            contractVersion: expectedToolSurface.contractVersion,
            expectedActiveToolNames: [
              ...expectedToolSurface.expectedActiveToolNames,
            ],
            fingerprint: expectedToolSurface.fingerprint,
            definitionByName: expectedToolSurface.definitionByName,
          },
        }) === true;
        if (wasCached) {
          logFn(
            `[pi-session] Cached session for conversationId=${conversationId}`,
          );
        }
      }

      if (sessionRef) {
        sessionRef.current = session;
      }

      emit({
        type: "modelChange",
        id: requestId,
        provider,
        modelId,
        modelName: model?.name || modelId,
        source: "initial",
      });
    } // end first-turn path

    // ─── Per-turn event subscription ───
    // Must run EVERY turn: each turn needs its own completionPromise,
    // fresh toolCallCounter, and fresh activeToolCalls Map.
    // VAL-B1/B2 (pi-parity): hoisted out of its original post-subscribe slot so
    // the message_end handler below can read it for delta-against-pre token
    // accounting on REUSED sessions. session.getSessionStats() is CUMULATIVE —
    // first turn pre-stats are null (so we emit raw cumulative), reused turn
    // pre-stats let us emit only this turn's delta.
    const prePromptStats = isReusedSession ? session.getSessionStats() : null;

    const completionPromise = new Promise((resolve, reject) => {
      // Tool call ID correlation: Pi SDK types toolCallId as required (string),
      // but some providers may emit empty strings. Track active tool calls so
      // toolStart and toolComplete always emit matching toolId values.
      // Pattern source: OpenClaw handlers.tools.ts:79 (toolStartData Map)
      let toolCallCounter = 0;
      const activeToolCalls = new Map(); // toolCallId → stableId
      // IMPL-008.5 PHASE 4: correlate tool_use → tool_result for persistence.
      // We need toolName at tool_execution_end to build the task_run_messages
      // tool_result row. Sibling map keeps the existing activeToolCalls
      // contract untouched.
      const activeToolNames = new Map(); // mapKey → resolved tool name (Skill or raw)
      // PARA-sync parity: stash the raw tool input (event.args) at
      // tool_execution_start so tool_execution_end can run the Claude-path PARA
      // side-effects (paraSync / taskDataChanged / embed-after-store). Mirrors
      // the activeToolNames lifecycle exactly (set in both start branches,
      // get+delete at end — no map-key leak).
      const activeToolInputs = new Map(); // mapKey → raw tool input (event.args)

      // Subscribe to agent session events and translate to Orion IPC format.
      // Pi SDK subscribe() returns an unsubscribe function — store it so we
      // can clean up this turn's listener in the finally block.
      unsubscribe = session.subscribe((event) => {
        try {
          switch (event.type) {
            // Text streaming via message_update. Pi-AI 0.66.x (all providers) emits
            // `delta` on text_delta / thinking_delta — NOT `text`. Previously we
            // read piEvent.text which is always undefined, so accumulatedText stayed
            // empty and every Pi response appeared blank. The `?? piEvent.text`
            // fallback preserves compatibility with any older Pi version.
            //
            // `text_end` is a Gemini-specific codepath: some providers (documented
            // in OpenClaw as "KNOWN: Some providers resend full content on text_end")
            // emit their final text block via text_end.content rather than as
            // incremental deltas. Without handling it, thinking-capable Gemini
            // responses fail silently. Diff-against-accumulated so we only emit
            // the suffix actually added by text_end.
            case "message_update": {
              const piEvent = event.assistantMessageEvent;
              if (!piEvent) break;

              if (piEvent.type === "text_delta") {
                const chunk = piEvent.delta ?? piEvent.text ?? "";
                if (chunk) {
                  accumulatedText += chunk;
                  emit({
                    type: "text",
                    id: requestId,
                    content: chunk,
                    isPartial: true,
                  });
                }
              } else if (piEvent.type === "thinking_delta") {
                const chunk = piEvent.delta ?? piEvent.text ?? "";
                if (chunk) {
                  accumulatedThinking += chunk;
                  emit({
                    type: "thinking",
                    id: requestId,
                    content: chunk,
                    isPartial: true,
                  });
                }
              } else if (piEvent.type === "text_end") {
                // Gemini-style full-content resend on text_end. Diff against
                // accumulatedText so incremental providers don't double-emit.
                const full = piEvent.content ?? "";
                if (
                  full &&
                  full.length > accumulatedText.length &&
                  full.startsWith(accumulatedText)
                ) {
                  const suffix = full.slice(accumulatedText.length);
                  accumulatedText = full;
                  emit({
                    type: "text",
                    id: requestId,
                    content: suffix,
                    isPartial: true,
                  });
                } else if (full && !accumulatedText) {
                  accumulatedText = full;
                  emit({
                    type: "text",
                    id: requestId,
                    content: full,
                    isPartial: true,
                  });
                }
              } else if (piEvent.type === "thinking_end") {
                // Mirror of text_end for thinking blocks.
                const full = piEvent.content ?? "";
                if (
                  full &&
                  full.length > accumulatedThinking.length &&
                  full.startsWith(accumulatedThinking)
                ) {
                  const suffix = full.slice(accumulatedThinking.length);
                  accumulatedThinking = full;
                  emit({
                    type: "thinking",
                    id: requestId,
                    content: suffix,
                    isPartial: true,
                  });
                } else if (full && !accumulatedThinking) {
                  accumulatedThinking = full;
                  emit({
                    type: "thinking",
                    id: requestId,
                    content: full,
                    isPartial: true,
                  });
                }
              }
              break;
            }

            // Final safety net: some providers deliver complete text only on
            // message_end (via the full AgentMessage object) — bypassing deltas
            // and text_end entirely. Extract any text content we haven't already
            // captured. This mirrors OpenClaw's handleMessageEnd.
            case "message_end": {
              const msg = event.message;
              if (msg && msg.role === "assistant") {
                const content = msg.content;
                let msgText = "";
                if (typeof content === "string") {
                  msgText = content;
                } else if (Array.isArray(content)) {
                  for (const block of content) {
                    if (
                      block &&
                      block.type === "text" &&
                      typeof block.text === "string"
                    ) {
                      msgText += block.text;
                    }
                  }
                }
                if (msgText && msgText.length > accumulatedText.length) {
                  const suffix = msgText.startsWith(accumulatedText)
                    ? msgText.slice(accumulatedText.length)
                    : msgText;
                  accumulatedText = msgText;
                  if (suffix) {
                    emit({
                      type: "text",
                      id: requestId,
                      content: suffix,
                      isPartial: true,
                    });
                  }
                }
              }
              // VAL-B1/B2 (pi-parity): emit usageUpdate + contextTokens from
              // per-message stats so the UI's cost indicator and context
              // progress bar update DURING a multi-turn (tool-using) query
              // instead of jumping at the very end. Pi has no Claude-SDK-style
              // message_delta with mid-stream output_tokens; session.getSessionStats()
              // is cumulative, so we compute delta against prePromptStats
              // (already in closure scope for reused-session accounting).
              //
              // Granularity note: tool-using agents fire message_end multiple
              // times per turn (one per inner loop iteration). Single-turn
              // no-tool queries fire it once at end. This is coarser than
              // Claude SDK's per-token message_delta stream but matches Pi's
              // actual accounting capability — a known asymmetry, not a bug.
              //
              // VAL-C1/C2 (pi-parity observability-granularity): in the same
              // message_end pass, open + close a Langfuse generation span named
              // `api-turn-N` matching Claude SDK's pattern at
              // the pre-Spec-9 Claude emit. `model` is passed at the TOP LEVEL
              // of the opts object (VAL-C2) — not in metadata — so Langfuse
              // UI's model-filter and per-turn breakdown work. We open at
              // message_end (D1 lifecycle choice: open-at-end) and close
              // immediately with the computed token delta + duration. Each
              // message_end == one api turn (tool-using agents emit multiple
              // per query; single-turn queries emit one). Wrapped in
              // try/catch with [pi-langfuse-DEGRADED] logs so observability
              // failures never break the lifecycle.
              try {
                const stats = session.getSessionStats?.();
                if (stats?.tokens) {
                  const post = stats.tokens;
                  const pre = prePromptStats?.tokens ?? {};
                  const outputDelta = (post.output ?? 0) - (pre.output ?? 0);
                  // VAL-B1
                  if (outputDelta > 0) {
                    emit({
                      type: "usageUpdate",
                      id: requestId,
                      outputTokens: outputDelta,
                    });
                  }
                  // VAL-B2 — emit current context-window occupancy so the gauge
                  // matches Claude. `post.input` (from calculateContextTokens in
                  // pi-coding-agent) is only the UNCACHED, cumulative input slice;
                  // it omits the cached system prompt + skills + tool defs +
                  // history that live in cacheRead/cacheWrite. The library's
                  // contextUsage.tokens is the absolute current-window occupancy
                  // (what Pi's own UI shows) — prefer it, falling back to the
                  // uncached totalInput so the gauge still advances when
                  // contextUsage is unavailable.
                  //
                  // CRITICAL guard: getContextUsage() can return undefined (no
                  // model / contextWindow <= 0) OR { tokens: null } (immediately
                  // post-compaction). Optional chaining covers the first; the
                  // `typeof === 'number' && > 0` check rejects the second.
                  const totalInput = post.input ?? 0;
                  const occupancy = stats.contextUsage?.tokens;
                  const contextGaugeValue =
                    typeof occupancy === "number" && occupancy > 0
                      ? occupancy
                      : totalInput;
                  if (contextGaugeValue > 0) {
                    emit({
                      type: "contextTokens",
                      id: requestId,
                      inputTokens: contextGaugeValue,
                    });
                  }

                  // VAL-C1/C2: per-turn Langfuse generation span.
                  if (
                    langfuseDeps?.enabled &&
                    typeof langfuseDeps?.startObservation === "function" &&
                    apiTurnTracker
                  ) {
                    try {
                      // Increment turn index; bookend any previously-open span
                      // (defensive — should already be closed inline below).
                      if (apiTurnTracker.currentTurnSpan) {
                        try {
                          apiTurnTracker.currentTurnSpan.end();
                        } catch (_) {
                          /* non-fatal */
                        }
                        apiTurnTracker.currentTurnSpan = null;
                      }
                      apiTurnTracker.turnIndex++;
                      const turnStartTime =
                        apiTurnTracker.currentTurnStartTime ?? queryStartMs;
                      const nowMs = Date.now();
                      const durationMs = nowMs - turnStartTime;
                      const inputTokens = post.input ?? 0;
                      const outputTokens = post.output ?? 0;
                      // Compute the per-turn delta for usageDetails so the
                      // Langfuse breakdown shows this turn's spend, not the
                      // cumulative total (which would visually triple-count
                      // across tool loops).
                      const inputDelta =
                        inputTokens - (pre.input ?? 0) > 0
                          ? inputTokens - (pre.input ?? 0)
                          : inputTokens;
                      const outputDeltaForSpan =
                        outputDelta > 0 ? outputDelta : outputTokens;

                      apiTurnTracker.currentTurnSpan =
                        langfuseDeps.startObservation(
                          `api-turn-${apiTurnTracker.turnIndex}`,
                          {
                            // VAL-C2: model at TOP LEVEL (not in metadata)
                            model: modelId,
                            input: {
                              turnIndex: apiTurnTracker.turnIndex,
                            },
                            metadata: {
                              engine: "pi-agent",
                              provider,
                              // Pi doesn't expose cache-creation/cache-read
                              // accounting; emit 0 to match Claude SDK shape.
                              inputTokens: inputDelta,
                              cacheCreationTokens: 0,
                              cacheReadTokens: 0,
                            },
                          },
                          { asType: "generation" },
                        );

                      // Close immediately with the computed output + duration.
                      if (apiTurnTracker.currentTurnSpan) {
                        try {
                          apiTurnTracker.currentTurnSpan.update({
                            output: {
                              turnIndex: apiTurnTracker.turnIndex,
                            },
                            usageDetails: {
                              input: inputDelta,
                              output: outputDeltaForSpan,
                              total: inputDelta + outputDeltaForSpan,
                            },
                            metadata: {
                              durationMs,
                              cacheCreationTokens: 0,
                              cacheReadTokens: 0,
                            },
                          });
                          apiTurnTracker.currentTurnSpan.end();
                        } catch (closeErr) {
                          logFn(
                            `[pi-langfuse-DEGRADED] Failed to close api-turn span: ${closeErr?.message ?? closeErr}`,
                          );
                        } finally {
                          apiTurnTracker.currentTurnSpan = null;
                          // Move the turn-start cursor for the next turn so
                          // its duration starts from THIS message_end.
                          apiTurnTracker.currentTurnStartTime = nowMs;
                        }
                      }
                    } catch (spanErr) {
                      logFn(
                        `[pi-langfuse-DEGRADED] Failed to create api-turn span: ${spanErr?.message ?? spanErr}`,
                      );
                      if (apiTurnTracker) {
                        apiTurnTracker.currentTurnSpan = null;
                      }
                    }
                  }
                }
              } catch (statsErr) {
                logFn(
                  `[pi-session] usage/context emit at message_end failed (non-fatal): ${statsErr?.message ?? statsErr}`,
                );
              }
              break;
            }

            // Tool execution lifecycle — uses Map-based correlation to ensure
            // toolStart and toolComplete emit matching toolId values.
            // Pi SDK types toolCallId as required (string) and all providers
            // generate stable IDs, but we guard against empty/missing values.
            case "tool_execution_start": {
              // Generate stable toolId: use SDK-provided ID, or create a
              // deterministic fallback scoped to this query + sequence number.
              const toolId =
                event.toolCallId || `pi-tool-${requestId}-${++toolCallCounter}`;
              // Cache for correlation with tool_execution_end
              activeToolCalls.set(
                event.toolCallId || `fallback-${toolCallCounter}`,
                toolId,
              );

              // Skill parity: when Pi reads a SKILL.md under a configured skill
              // root, synthesize a Claude-SDK-shaped `Skill` toolStart so the
              // frontend renders a "Skill: X" card (ToolItemV3 matches `name
              // === 'Skill'` literally). REPLACE semantics — we emit either
              // the synthesized Skill event OR the raw `read` event, never both.
              const skillName = detectSkillRead(
                event.toolName,
                event.args,
                skillsPaths,
              );
              const _persistMapKey =
                event.toolCallId || `fallback-${toolCallCounter}`;
              if (skillName) {
                const args = pendingSkillArgs.get(skillName) ?? "";
                emit({
                  type: "toolStart",
                  id: requestId,
                  toolId,
                  name: "Skill",
                  input: { skill: skillName, args },
                });
                pendingSkillArgs.delete(skillName);
                activeToolNames.set(_persistMapKey, "Skill");
                activeToolInputs.set(_persistMapKey, event.args);
                // IMPL-008.5 PHASE 4: persist the synthesized Skill invocation
                // as a single tool_use row. Pi's REPLACE semantics guarantee
                // the raw `read` was NOT emitted, so one row is correct.
                if (taskRunId) {
                  try {
                    _taskRunMessageAppend({
                      taskRunId,
                      type: "tool_use",
                      tool: "Skill",
                      input: { skill: skillName, args },
                    });
                  } catch (persistErr) {
                    logFn(
                      `[task-run] pi tool_use persist failed (non-fatal): ${persistErr?.message ?? persistErr}`,
                    );
                  }
                }
              } else {
                // DF1 (chat-v3-subagent-streaming): the internal/external MCP
                // proxy tool is literally named "mcp" (createMcpProxyTool,
                // pi-tools.mjs:835) — the REAL tool the model invoked sits in
                // event.args.tool (+ optional event.args.server). Synthesize an
                // `mcp__<server>__<tool>` name so the frontend's
                // formatToolNameForDisplay renders the real name on Pi (parity
                // with the pre-Spec-9 Claude emit, which used block.name). Native
                // Pi tools (Read/Bash) already carry their real name and skip
                // this branch. GUARDS: (1) only synthesize when args.tool is a
                // non-empty string — the non-call proxy modes (search/describe/
                // connect/status, pi-tools.mjs:850-854) leave it undefined, so
                // fall back to a plain "MCP" label (never "mcp__x__undefined").
                // (2) Only prefix with a server when args.server is present —
                // NEVER default to "orion", which would mislabel an external
                // .mcp.json tool as internal (formatToolNameForDisplay strips
                // the orion/canvas prefix). No server → bare tool name.
                let piToolName;
                if (event.toolName === "mcp") {
                  const mcpTool = event.args?.tool;
                  if (typeof mcpTool === "string" && mcpTool.length > 0) {
                    const mcpServer = event.args?.server;
                    piToolName =
                      typeof mcpServer === "string" && mcpServer.length > 0
                        ? `mcp__${mcpServer}__${mcpTool}`
                        : mcpTool;
                  } else {
                    piToolName = "MCP";
                  }
                } else {
                  piToolName = event.toolName ?? "unknown";
                }
                emit({
                  type: "toolStart",
                  id: requestId,
                  toolId,
                  name: piToolName,
                  input: event.args ?? {},
                });
                activeToolNames.set(_persistMapKey, piToolName);
                activeToolInputs.set(_persistMapKey, event.args);
                // IMPL-008.5 PHASE 4: persist the raw tool_use row. Skip the
                // '__pi_*' synthetic namespace (compaction, truncation) — those
                // are lifecycle meta-events, not user-facing work.
                if (taskRunId && !piToolName.startsWith("__pi_")) {
                  try {
                    _taskRunMessageAppend({
                      taskRunId,
                      type: "tool_use",
                      tool: piToolName,
                      input: event.args ?? {},
                    });
                  } catch (persistErr) {
                    logFn(
                      `[task-run] pi tool_use persist failed (non-fatal): ${persistErr?.message ?? persistErr}`,
                    );
                  }
                }
              }

              // IMPL-3.5: tool:pre hooks are now handled by the Pi Extension's
              // tool_call handler (fires automatically via _installAgentToolHooks).

              // VAL-B3 (pi-parity): synthesize toolProgress ticks for
              // long-running Pi tools. Skip the __pi_* synthetic namespace
              // (compaction, retry, truncation) — those are lifecycle
              // meta-events, not user-facing work. First tick fires AFTER
              // 1s (setInterval semantics), so sub-second tools never animate.
              try {
                const _resolvedToolName = activeToolNames.get(_persistMapKey);
                if (
                  _resolvedToolName &&
                  !_resolvedToolName.startsWith("__pi_")
                ) {
                  const _startTime = performance.now();
                  const _interval = setInterval(() => {
                    try {
                      emit({
                        type: "toolProgress",
                        id: requestId,
                        toolId,
                        toolName: _resolvedToolName,
                        elapsedSeconds:
                          (performance.now() - _startTime) / 1000,
                        parentToolUseId: null,
                      });
                    } catch (_progressErr) {
                      /* non-fatal */
                    }
                  }, 1000);
                  // unref so this never holds the process open at exit
                  if (typeof _interval.unref === "function") {
                    _interval.unref();
                  }
                  _toolProgressIntervals.set(toolId, _interval);
                }
              } catch (_intervalErr) {
                logFn(
                  `[pi-session] toolProgress interval setup failed (non-fatal): ${_intervalErr?.message ?? _intervalErr}`,
                );
              }
              break;
            }

            case "tool_execution_end": {
              // Look up the stable toolId from the start event
              const mapKey = event.toolCallId || `fallback-${toolCallCounter}`;
              const toolId =
                activeToolCalls.get(mapKey) ||
                event.toolCallId ||
                `pi-tool-${requestId}-orphan-${++toolCallCounter}`;
              activeToolCalls.delete(mapKey);
              const persistedName = activeToolNames.get(mapKey);
              activeToolNames.delete(mapKey);
              const persistedInput = activeToolInputs.get(mapKey);
              activeToolInputs.delete(mapKey);
              emit({
                type: "toolComplete",
                id: requestId,
                toolId,
                result: event.result ?? {},
                isError: event.isError ?? false,
              });
              if (persistedName && !persistedName.startsWith("__pi_")) {
                terminalToolSummaries.push({
                  name: persistedName,
                  input: persistedInput,
                  result: event.result ?? {},
                  isError: event.isError ?? false,
                });
              }
              noteVisibleArtifactToolResult(visibleArtifactTracker, {
                toolName: persistedName,
                input: persistedInput,
                result: event.result ?? {},
                isError: event.isError ?? false,
              });

              // PARA tool-complete side-effect parity with the Claude path
              // (the pre-Spec-9 Claude tool_result path). All fail-safe inside the
              // helper: a para-sync bug must never crash the Pi query.
              runPiToolCompleteSideEffects({
                toolName: persistedName,
                input: persistedInput,
                isError: event.isError ?? false,
                requestId,
                emit,
                memoryInvoke,
                logFn,
              });
              // IMPL-008.5 PHASE 4: persist tool_result. Use the resolved
              // tool name from the start side (Skill synthesis or raw name).
              // Skip '__pi_*' synthetic namespace — those had no tool_use row
              // either, so no tool_result row for symmetry.
              if (
                taskRunId &&
                persistedName &&
                !persistedName.startsWith("__pi_")
              ) {
                try {
                  _taskRunMessageAppend({
                    taskRunId,
                    type: "tool_result",
                    tool: persistedName,
                    output: event.result ?? {},
                    isError: event.isError ?? false,
                  });
                } catch (persistErr) {
                  logFn(
                    `[task-run] pi tool_result persist failed (non-fatal): ${persistErr?.message ?? persistErr}`,
                  );
                }
              }
              // IMPL-3.5: tool:post/tool:error hooks are now handled by the Pi
              // Extension's tool_result handler (fires automatically via _installAgentToolHooks).

              // VAL-B3 (pi-parity): clear this toolId's progress interval.
              const _progressInterval = _toolProgressIntervals.get(toolId);
              if (_progressInterval) {
                clearInterval(_progressInterval);
                _toolProgressIntervals.delete(toolId);
              }
              break;
            }

            // Compaction events (Pi SDK auto-compaction).
            // Rust SidecarEvent::ToolStarting requires { id, toolId, name }; ToolComplete
            // requires { id, toolId, result, isError }. Using stable synthetic toolIds
            // lets the frontend correlate start↔end. The `__pi_*` name prefix signals
            // session-level lifecycle events rather than real tool invocations, so UI
            // can render them as status strips instead of tool cards.
            case "compaction_start": {
              const compactionToolId = `pi-compaction-${requestId}`;
              emit({
                type: "toolStarting",
                id: requestId,
                toolId: compactionToolId,
                name: "__pi_compaction__",
                message: `Compacting session history (${event.reason})...`,
              });
              logFn(`[pi-session] Compaction started: reason=${event.reason}`);
              // IMPL-007: persist lifecycle evidence to structured continuity.
              // Best-effort; falls silent on root-unwired / persist-fail. Fire-
              // and-forget so the synchronous subscribe callback doesn't await.
              persistPiCompactEvent({
                getContinuityRoot,
                conversationId,
                phase: "start",
                trigger: typeof event?.reason === "string" ? event.reason : undefined,
                logFn,
              });
              break;
            }

            case "compaction_end": {
              const compactSummary = typeof event?.result?.summary === "string"
                ? event.result.summary
                : undefined;
              const compactMsg = event.aborted
                ? `Compaction aborted${event.errorMessage ? `: ${event.errorMessage}` : ""}`
                : "Session compacted";
              emit({
                type: "toolComplete",
                id: requestId,
                toolId: `pi-compaction-${requestId}`,
                result: {
                  message: compactMsg,
                  aborted: event.aborted ?? false,
                  willRetry: event.willRetry ?? false,
                },
                isError: event.aborted ?? false,
              });
              logFn(
                `[pi-session] Compaction ended: aborted=${event.aborted}, willRetry=${event.willRetry}${event.errorMessage ? `, error=${event.errorMessage}` : ""}`,
              );
              // IMPL-007: persist phase=end. trigger carries the reason if any
              // (Pi SDK doesn't always emit one on end); aborted state is
              // already captured in the UI tool-card path above. Best-effort.
              persistPiCompactEvent({
                getContinuityRoot,
                conversationId,
                phase: "end",
                trigger: typeof event?.reason === "string" ? event.reason : undefined,
                logFn,
              });
              if (!event.aborted) {
                persistPiCompactSummary({
                  getContinuityRoot,
                  conversationId,
                  summary: compactSummary,
                  trigger: typeof event?.reason === "string" ? event.reason : undefined,
                  logFn,
                });
              }
              break;
            }

            // Auto-retry events (Pi SDK transient error retry).
            // Each attempt gets its own toolId so start/end pairs don't collide across
            // retries — attempt 3's "end" must not match attempt 4's "start".
            case "auto_retry_start": {
              const retryToolId = `pi-retry-${requestId}-attempt-${event.attempt}`;
              emit({
                type: "toolStarting",
                id: requestId,
                toolId: retryToolId,
                name: "__pi_retry__",
                message: `Retrying (attempt ${event.attempt}/${event.maxAttempts})...`,
              });
              logFn(
                `[pi-session] Auto-retry: attempt=${event.attempt}/${event.maxAttempts}, delay=${event.delayMs}ms`,
              );
              break;
            }

            case "auto_retry_end": {
              const retryMsg = event.success
                ? `Retry succeeded (attempt ${event.attempt})`
                : `Retry failed${event.finalError ? `: ${event.finalError}` : ""}`;
              emit({
                type: "toolComplete",
                id: requestId,
                toolId: `pi-retry-${requestId}-attempt-${event.attempt}`,
                result: {
                  message: retryMsg,
                  success: event.success ?? false,
                  attempt: event.attempt,
                  finalError: event.finalError ?? null,
                },
                isError: !event.success,
              });
              logFn(
                `[pi-session] Auto-retry ended: success=${event.success}, attempt=${event.attempt}${event.finalError ? `, error=${event.finalError}` : ""}`,
              );
              break;
            }

            // Agent lifecycle
            case "agent_end":
              // VAL-B3: clear any in-flight toolProgress intervals before
              // resolving the completion promise. Some providers (Gemini) emit
              // agent_end before the trailing tool_execution_end events
              // propagate; without this clear, the interval would keep firing
              // after the lifecycle has moved on.
              for (const _iv of _toolProgressIntervals.values()) {
                try {
                  clearInterval(_iv);
                } catch (_e) {
                  /* ignore */
                }
              }
              _toolProgressIntervals.clear();
              latestAgentEndEvent = event;
              resolve(event);
              break;

            default:
              break;
          }
        } catch (err) {
          logFn(`[pi-session] Event handler error: ${err?.message}`);
          reject(err);
        }
      });

      // Handle abort signal
      if (abortSignal) {
        // VAL-B3 (pi-parity): clear in-flight toolProgress intervals on abort
        // — both pre-aborted and listener paths — so a cancellation doesn't
        // leave timers firing.
        const _clearAllProgress = () => {
          for (const _iv of _toolProgressIntervals.values()) {
            try {
              clearInterval(_iv);
            } catch (_e) {
              /* ignore */
            }
          }
          _toolProgressIntervals.clear();
        };
        if (abortSignal.aborted) {
          _clearAllProgress();
          session
            .abort()
            .then(() => resolve({ type: "agent_end", messages: [] }));
          return;
        }
        abortSignal.addEventListener(
          "abort",
          () => {
            _clearAllProgress();
            session
              .abort()
              .then(() => resolve({ type: "agent_end", messages: [] }));
          },
          { once: true },
        );
      }
    });

    // IMPL-5: pre-prompt stats hoisted up to before session.subscribe so the
    // message_end handler can read it for VAL-B1/B2 delta accounting.

    // Send the prompt (hook context already included in systemPromptOverride above).
    // TASK-003 (F1): when image attachments are present, pass them via Pi's
    // PromptOptions.images channel. Omit the options object entirely when there
    // are no images so text-only dispatch is byte-for-byte unchanged.
    //
    // Reused live sessions may still be streaming if a follow-up user turn lands
    // before the prior turn has fully settled. In that case Pi requires an
    // explicit queueing policy instead of a bare prompt() call. Queue as a
    // follow-up so we never throw PI_SESSION_ERROR just because the cached
    // session is still finishing work.
    const promptOptions = {};
    if (Array.isArray(images) && images.length > 0) {
      promptOptions.images = images;
    }
    if (isReusedSession && session?.isStreaming) {
      promptOptions.streamingBehavior = "followUp";
      logFn(
        `[pi-session] Session still streaming for conversationId=${conversationId}; queueing prompt as follow-up`,
      );
    }

    if (typeof projectSwitchPreflightResult === 'function') {
      const accepted = projectSwitchPreflightResult(true);
      if (accepted !== true) {
        throw new PiSessionStaleError(
          `Pi project-switch preflight did not accept for "${conversationId}"`,
          { conversationId },
        );
      }
    }
    if (Object.keys(promptOptions).length > 0) {
      await session.prompt(prompt, promptOptions);
    } else {
      await session.prompt(prompt);
    }
    if (typeof projectSwitchPromptResolved === 'function') {
      projectSwitchAccepted = true;
      projectSwitchPromptResolved();
    }

    // agent_end can precede trailing tool_execution_end events. The pinned Pi
    // AgentSession contract resolves waitForIdle() only after retries,
    // compaction, queued continuations, and synchronous subscriber delivery
    // have fully settled, so terminal summaries are complete before return.
    const firstEndEvent = await completionPromise;
    await session.waitForIdle();
    const endEvent = latestAgentEndEvent ?? firstEndEvent;

    // Extract stop reason from the last assistant message in the agent_end event.
    // Pi SDK's StopReason: "stop" | "length" | "toolUse" | "error" | "aborted"
    const lastMsg = endEvent?.messages?.findLast?.(
      (m) => m?.role === "assistant",
    );
    const piStopReason = lastMsg?.stopReason ?? "stop";

    // ───────────────────────────────────────────────────────────────────────
    // Text recovery fallback — production-grade defense against the
    // EMPTY_QUERY_RESULT sentinel firing when text actually exists.
    //
    // Why this exists: accumulatedText is built from streaming text_delta /
    // text_end events in the session.subscribe callback (~line 596+). Three
    // ways that stream can miss text that IS present in the final
    // AssistantMessage.content array:
    //   1. Stream race: agent_end resolves before the last text_end event
    //      propagates through the subscriber.
    //   2. Provider-specific non-delta delivery: some providers send their
    //      full final text only in the final message, not as deltas. Covered
    //      partially by the text_end handler but not universal across
    //      providers.
    //   3. Pi SDK event schema drift: a new event type on a newer Pi
    //      version isn't yet handled by the subscriber's switch.
    //
    // If we find text in lastMsg.content that didn't make it through the
    // stream, recover it + emit a final text event so the UI renders it.
    // Also log diagnostics whether recovery succeeded or not — empty
    // responses are worth observing in production.
    if (
      !abortSignal?.aborted &&
      (!accumulatedText || accumulatedText.trim().length === 0) &&
      lastMsg?.content &&
      Array.isArray(lastMsg.content)
    ) {
      const textBlocks = lastMsg.content.filter(
        (b) =>
          b &&
          b.type === "text" &&
          typeof b.text === "string" &&
          b.text.length > 0,
      );
      if (textBlocks.length > 0) {
        const recoveredText = textBlocks.map((b) => b.text).join("");
        logFn(
          `[pi-session] recovered ${recoveredText.length} chars from final ` +
            `assistant message content (stream accumulator was empty). ` +
            `stopReason=${piStopReason} provider=${provider} model=${modelId}`,
        );
        accumulatedText = recoveredText;
        // Emit a text event so the UI renders the recovered content.
        // isPartial:true matches the convention used by text_delta / text_end
        // handlers elsewhere in this file — the stream completion is signaled
        // separately by the subsequent `complete` event from the caller.
        emit({
          type: "text",
          id: requestId,
          content: recoveredText,
          isPartial: true,
        });
      } else {
        // Genuinely empty — no text in final message either. Log the content
        // shape so future debugging can distinguish thinking-only / tool-only
        // / truly-empty cases without guesswork.
        //
        // ISS-20260424-001 (Tier 1): every Pi provider writes the actual
        // upstream API error to `output.errorMessage` on failure (see
        // pi-ai/dist/providers/<provider>.js). The final AssistantMessage on
        // stopReason='error' therefore carries the real error string. Surface
        // it here and forward on the error event below so the UI banner can
        // show a useful message instead of a generic "empty response" hint.
        const contentTypes = lastMsg.content
          .map((b) => b?.type ?? "unknown")
          .join(",");
        const thinkingChars = accumulatedThinking?.length ?? 0;
        const errMsg = lastMsg?.errorMessage ?? null;
        // ISS-20260424-001 (Tier 1, D1): Pi's AssistantMessage type has no
        // errorCode field — the previous `lastMsg?.errorCode ?? null` read
        // was always null. Classify the raw errorMessage string into a coarse
        // bucket (AUTH_ERROR / SAFETY_FILTER / RATE_LIMIT / PROVIDER_ERROR).
        const errCode = classifyErrorCode(errMsg);
        logFn(
          `[pi-session] genuinely empty response — no recoverable text. ` +
            `stopReason=${piStopReason} provider=${provider} model=${modelId} ` +
            `finalContentTypes=[${contentTypes}] thinking=${thinkingChars}chars ` +
            `errorCode=${errCode ?? "(none)"} ` +
            `errorMessage=${errMsg ? JSON.stringify(errMsg) : "(none — provider did not populate)"}`,
        );
      }
    }
    // ───────────────────────────────────────────────────────────────────────

    // Extract session stats for usage data — use delta for reused sessions
    const rawStats = session.getSessionStats();
    let usage, cost;
    if (prePromptStats) {
      // Delta: subtract pre-prompt from post-prompt
      const preTokens = prePromptStats?.tokens ?? {};
      const postTokens = rawStats?.tokens ?? {};
      usage = {
        input: (postTokens.input ?? 0) - (preTokens.input ?? 0),
        output: (postTokens.output ?? 0) - (preTokens.output ?? 0),
      };
      const preCost = prePromptStats?.cost ?? 0;
      const postCost = rawStats?.cost ?? 0;
      cost = postCost != null ? postCost - (preCost ?? 0) : null;
    } else {
      // First turn — full stats
      usage = rawStats?.tokens ?? null;
      cost = rawStats?.cost ?? null;
    }

    sessionResult = {
      engine: "pi-agent",
      provider,
      modelId,
      text: accumulatedText,
      thinking: accumulatedThinking,
      cancelled: abortSignal?.aborted ?? false,
      piStopReason,
      // ISS-20260424-001 (Tier 1, D1): propagate the upstream provider error
      // string + a locally-classified errorCode bucket from the final
      // AssistantMessage so pi-query-lifecycle can forward them on the error
      // event to the frontend banner. Pi's AssistantMessage type has no
      // structured errorCode, so classifyErrorCode() regex-buckets the raw
      // message. Null when the provider did not populate errorMessage
      // (normal happy-path turns).
      errorMessage: lastMsg?.errorMessage ?? null,
      errorCode: classifyErrorCode(lastMsg?.errorMessage ?? null),
      // Spec 7 (B3/M4): the REAL Pi session id (JSONL header identity) —
      // surfaces on the lifecycle's `complete` event so the frontend can
      // stamp conversations.runtime_session_id transactionally. Null on the
      // reuse path (sessionManager lives in the cache; the id was already
      // stamped by the fresh turn) and for shapes without getSessionId.
      runtimeSessionId: (() => {
        try {
          return sessionManager?.getSessionId?.() ?? null;
        } catch {
          return null;
        }
      })(),
      usage: usage
        ? {
            inputTokens: usage.input ?? 0,
            outputTokens: usage.output ?? 0,
          }
        : null,
      // Display-only context-window occupancy for the composer gauge. Unlike
      // `usage` (a DELTA for reused sessions, feeding billing/analytics), this
      // is the ABSOLUTE current-window occupancy from rawStats.contextUsage —
      // the only reliably-correct gauge value (cacheRead/cacheWrite are
      // cumulative-across-turns and would over-count multi-turn tool loops).
      // Null when contextUsage is unavailable (no model, or post-compaction);
      // pi-query-lifecycle falls back to actual input usage in that case.
      contextTokens:
        typeof rawStats?.contextUsage?.tokens === "number" &&
        rawStats.contextUsage.tokens > 0
          ? rawStats.contextUsage.tokens
          : null,
      cost:
        cost != null
          ? {
              totalUsd: cost,
            }
          : null,
      visibleArtifactCount: visibleArtifactTracker.count,
      visibleArtifact: visibleArtifactTracker.last,
      terminalToolSummaries: terminalToolSummaries.map((summary) => ({
        ...summary,
      })),
      // WS-B.1: reasoning models (e.g. GLM `reasoning:true`) sometimes end a
      // turn with substantial thinking but NO final text block. That is a
      // clean SUCCESS, not an empty/failed result — the empty-result guard in
      // pi-query-lifecycle keys on this flag to emit `complete` (the thinking is
      // already streamed to the UI as thinking blocks) instead of forcing
      // EMPTY_QUERY_RESULT. True only on a clean stop with thinking present and
      // no upstream provider error.
      thinkingOnly:
        (accumulatedThinking?.trim().length ?? 0) > 0 &&
        (!accumulatedText || accumulatedText.trim().length === 0) &&
        piStopReason !== "error" &&
        !lastMsg?.errorMessage,
    };

    return sessionResult;
  } catch (err) {
    try {
      if (!projectSwitchAccepted) {
        projectSwitchReleaseBeforeAcceptance?.('pi_session_error');
      }
    } catch {
      /* exact release is best-effort on the pre-acceptance error path */
    }
    logFn(`[pi-session] Error: ${err?.message || err}`);

    // If this was a reused session that errored, ask the host to evict it
    // so the next turn creates a fresh session instead of reusing bad state.
    if (isReusedSession && conversationId) {
      // The cache's removeSession disposes the live session itself; the
      // finally below still takes the isReusedSession branch (no dispose).
      cacheHooks?.evictOnError?.("error");
      logFn(
        `[pi-session] Removed errored reused session from cache: conversationId=${conversationId}`,
      );
    }

    // Emit error event matching Rust SidecarEvent::Error contract
    // (id, code, message, recoverable — all required, see events.rs:120-126).
    const errorCode =
      typeof err?.code === "string" && err.code ? err.code : "PI_SESSION_ERROR";
    const registrationDiagnostic =
      errorCode === "PI_TOOL_SURFACE_MISMATCH" && err?.diagnostic
        ? {
            registrationVersion: err.diagnostic.registrationVersion ?? null,
            stage: err.contextLabel ?? (isReusedSession ? "pi-session:cache" : "pi-session:fresh"),
            route: `${provider}/${modelId}`,
            apiFamily: diagnosticApiFamily,
            expectedToolCount: err.diagnostic.expectedToolCount ?? 0,
            registeredToolCount: err.diagnostic.registeredToolCount ?? 0,
            activeToolCount: err.diagnostic.activeToolCount ?? 0,
            sdkToolCount: err.diagnostic.sdkToolCount ?? 0,
            toolNameFingerprint: err.diagnostic.toolNameFingerprint ?? null,
            toolNames: Array.isArray(err.diagnostic.toolNames)
              ? err.diagnostic.toolNames
              : [],
            cacheReuse: isReusedSession,
          }
        : null;
    emit({
      type: "error",
      id: requestId,
      code: errorCode,
      message: err?.message ?? String(err),
      recoverable: false,
      ...(registrationDiagnostic ? { diagnostic: registrationDiagnostic } : {}),
    });

    return {
      engine: "pi-agent",
      provider,
      modelId,
      text: accumulatedText,
      thinking: accumulatedThinking,
      cancelled: false,
      error: err?.message ?? String(err),
      errorCode,
      diagnostic: registrationDiagnostic,
      usage: null,
      cost: null,
    };
  } finally {
    // Always clean up this turn's event listener to prevent subscription leaks.
    if (unsubscribe) {
      try {
        unsubscribe();
      } catch (_e) {
        /* ignore */
      }
    }

    // VAL-B3 (pi-parity): last-resort interval cleanup. Belt-and-braces
    // against any code path that leaves toolProgress intervals registered.
    // Safe to no-op when the map is already empty (cleared by tool_execution_end /
    // agent_end / abort handler).
    for (const _iv of _toolProgressIntervals.values()) {
      try {
        clearInterval(_iv);
      } catch (_e) {
        /* ignore */
      }
    }
    _toolProgressIntervals.clear();

    // VAL-C1 (pi-parity): close any still-open api-turn span. The inline
    // open-then-close path nulls the ref after success, so this only fires
    // on the abort/error paths where the span was opened but the close
    // branch didn't run. Wrapped to never throw out of finally.
    if (apiTurnTracker?.currentTurnSpan) {
      try {
        apiTurnTracker.currentTurnSpan.end();
      } catch (_e) {
        /* non-fatal */
      }
      apiTurnTracker.currentTurnSpan = null;
    }

    if (isReusedSession) {
      // Do NOT dispose — session stays alive in cache for next turn.
      // Do NOT call disposeSessionManager — the session manager is owned by the cache.
      logFn(
        `[pi-session] Reused session kept alive for conversationId=${conversationId}`,
      );
    } else {
      // First turn without reuse — dispose unless the HOST's cacheHooks took
      // ownership (Spec 5 M15: the old `!conversationId`-only check leaked
      // live sessions whenever a conversationId was set but nothing cached —
      // cron/autopilot/subagent paths). The cache's removeSession() handles
      // its own dispose for owned sessions.
      if (session && !wasCached) {
        try {
          session.dispose();
          logFn(`[pi-session] Session disposed for requestId=${requestId}`);
        } catch (disposeErr) {
          logFn(
            `[pi-session] Dispose error (non-fatal): ${disposeErr?.message}`,
          );
        }
      }
      // Release the session manager reference (keep files on disk)
      if (conversationId) {
        disposeSessionManager(conversationId);
      }
    }
  }
}
