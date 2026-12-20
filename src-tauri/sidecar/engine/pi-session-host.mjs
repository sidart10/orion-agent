/**
 * PiSessionHost — the SINGLE construction path for Pi sessions
 * (Spec 5 / mega-plan Task 7).
 *
 * Absorbs the Pi-engine orchestration that previously lived in
 * query/run-pi-engine.mjs (WFS-handler-decompose step 8): the cached
 * fast path (`runPiEngineCached`) and the full-setup fresh path
 * (`runPiEngineFresh`) moved here VERBATIM (behavior-preserving delegation —
 * pi-session.mjs / pi-query-lifecycle.mjs internals still do the work).
 * query/run-pi-engine.mjs is now a thin adapter: billing gate + piEmit +
 * QueryContext → `runPiSession()` translation, re-exporting this module's
 * helpers for its existing consumers.
 *
 * Two public session entrypoints (mega-plan L806-838):
 *
 *   runPiSession(input)    Interactive/agent turn. Authority-first:
 *                          `assertTrustedRunPolicyContext` runs BEFORE model
 *                          resolution, tool creation, or any cache read.
 *                          Owns cached-vs-fresh orchestration and (Step 3+)
 *                          every pi-live-session-cache call.
 *
 *   runPiCompletion(input) Utility completion (M20 — ships consumer-less;
 *                          Spec 6 migrates callers). Derives
 *                          command:'complete', sessionType:'utility',
 *                          userAvailable:false, all profiles 'none'. Calls
 *                          piAgentQuery DIRECTLY (never the
 *                          pi-query-lifecycle wrapper) so a completion fired
 *                          from an evaluator hook can never recurse into
 *                          lifecycle/task-run machinery. No agent tools, no
 *                          hook extension, no package load, never cached.
 *
 * Profiles (M8): `toolProfile` / `packageProfile` / `hookProfile` ∈
 * {'standard','none'} — 'standard' is today's full surface; 'none' is the
 * utility-completion surface. Richer profiles arrive with the Spec 6
 * entrypoint migration. Profiles are fingerprint inputs from day one.
 *
 * Load-bearing branches preserved:
 *   D2 — Two-tier shape: cached path returns BEFORE customTools/system-prompt
 *        setup. Inlining setup unconditionally would regress follow-up turn
 *        latency from ~50ms to ~3s.
 *   D3 — `subagentWriter` is created ONCE per request by the orchestrator
 *        (handler.mjs) and threaded through both engines.
 *   D4 — Pi path retains a stable turn delegate over `boundCanUseTool` so
 *        cached tools always consult the current immutable authority.
 *   D5 — FRESH turns keep the per-turn `mcpManager.closeAll()` in `finally`
 *        (transport-only) and hand the manager OBJECT to
 *        pi-live-session-cache via attachManager. CACHED turns build NO
 *        manager.
 *
 * State-leak hazard note (brief §3.6.3): per-query `process.env` mutations
 * (I1, build-query-context.mjs) are NOT restructured in Spec 5 — the host
 * adds no new env mutation; the hazard is documented here for Spec 6+.
 *
 * @module engine/pi-session-host
 */

import { join, dirname } from "node:path";
import { existsSync as fsExistsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { emit, log } from "../protocol/emit.mjs";
import { buildPiCustomTools } from "./mcp-bridge.mjs";
import { buildMcpRuntimeParitySnapshot } from "./mcp-runtime-exposure-snapshot.mjs";
import { populateChildToolset } from "./pi-child-tool-policy.mjs";
import { buildPolicy as buildPiSandboxPolicy } from "./pi-sandbox/policy-loader.mjs";
import { buildPiAccessProfile } from "./pi-access-profile.mjs";
import { assertTrustedRunPolicyContext } from "../permissions/run-policy-context.mjs";
// Spec 7 (D1/M11): typed fail-closed construction errors — message text
// preserved verbatim at every swap site; extends TypeError so existing
// instanceof checks hold.
import { PiPackageContextError } from "./pi-errors.mjs";
import {
  activatePiTurnBinding,
  assertPiTurnBinding,
  createPiTurnBinding,
  refreshPiTurnBinding,
} from "./pi-turn-binding.mjs";
import { buildOrionSystemPrompt } from "./pi-system-prompt.mjs";
import { resolveDesignSystemSectionForQuery } from "../design-systems/inject.mjs";
import { resolveDesignTemplateSectionForQuery } from "../design-templates/loader.mjs";
import {
  wirePluginContributionsForPi,
  pluginAgentsStagingDir,
  collectPluginMcpServers,
} from "../plugins/pi-contributions.mjs";
import { RESERVED_MCP_SERVERS } from "../plugins/constants.mjs";
import { loadFullSystemPrompt, loadToolsDoc } from "../prompts/loader.mjs";
import { composePiToolMiddleware } from "../query/compose-pi-tool-middleware.mjs";
import {
  registerTurnMediaCredsGetter,
  unregisterTurnMediaCredsGetter,
} from "../query/live-turn-media-creds.mjs";
import { isOpenAiResponsesModel } from "./model-router.mjs";
import { resolveTopLevelAgentBody } from "../agents/loader.mjs";
import {
  classifyLegacyHistoryIdentity,
  consumeDurableLegacyHistoryResolution,
  isDurableLegacyHistoryResolution,
  isLegacyHistoryError,
  resolveLegacyConversationHistory,
} from "../sessions/legacy-history-resolver.mjs";

import { buildAgentMemorySection } from "../agents/agent-memory.mjs";
import {
  buildUserIdentitySection,
  readDisplayNameLive,
} from "../lib/user-identity-section.mjs";
import { getOAuthSingleton } from "./mcp-oauth/index.mjs";
import { skillDiscoveryRootsFor } from "../lib/paths.mjs";
// Spec 6 (B1 — M23): the cross-entrypoint per-conversation turn lock rides
// the EXISTING active-queries lock registry under a host-namespaced key.
import { acquireConversationLock } from "../query/active-queries.mjs";
// Spec 5 (M14): THE sole production import of the live-session cache —
// enforced by tests/unit/sidecar/engine/pi-live-session-cache-ownership.spec.ts.
import {
  getSession,
  removeSession,
  disposeCachedSessionForArchive,
  cacheSession,
  updateLastUsed,
  attachManager,
  removeAll,
  markSessionCreating,
  getOrWaitForSession,
  clearPendingCreation,
} from "./pi-live-session-cache.mjs";
// Spec 5 fingerprints (Contract 5): the pure identity leaf.
import {
  buildAuthorityFingerprint,
  buildExecutionFingerprint,
  diffFingerprintComponents,
  mapEffortToReasoningLevel,
} from "./pi-session-fingerprint.mjs";
// M9 transport detection — the SAME detection the registry runs (mode only;
// raw key material never enters identity).
import { getPiProxyIdentity, isPiProviderProxied } from "./pi-proxy-config.mjs";
import { isPiProviderByok } from "../usage-reporter.mjs";
// Spec 6 (A5) — the production host services surface + lifecycle registry.
import {
  buildPiHostServices,
  releasePiHostLifecycleHandlers,
  releaseAllPiHostLifecycleHandlers,
} from "./pi-host-services.mjs";
import { PI_TOOL_REGISTRATION_CONTRACT_VERSION } from "./pi-tool-registration.mjs";
import {
  consumePiProjectSwitchPreparedReceipt,
} from "./pi-project-switch-state.mjs";

// Entrypoint provenance is supplied only by in-process callers of the host.
// Serialized query fields and conversation-id prefixes never select this
// policy. `runPiEngine` is the sole interactive adapter and always uses chat;
// the remaining values are hardcoded at their direct Pi-only call sites.
const PI_SESSION_ENTRYPOINTS = new Set([
  "chat",
  "cron",
  "autopilot",
  "subagent",
  "ccw",
]);

// ─── Dual-fingerprint identity (Step 4 — M9-M13, M17-M19) ────────────────────

/**
 * M9 — derive the non-secret transport descriptor for a Pi provider.
 * Mode comes from the SAME env detection the model registry runs
 * (registerOrionAnthropicProvider / isPiProviderProxied / isPiProviderByok);
 * `accountIdentity` is the device id (a non-secret UUID) for credits/pooled
 * modes and null for BYOK (key rotation is covered by the hot-swap
 * removeAllPiSessions eviction). NEVER key/token-derived — the fingerprint
 * module additionally hard-rejects credential-shaped strings.
 *
 * @param {string} provider
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ mode: string, accountIdentity: string|null }}
 */
export function derivePiTransportDescriptor(provider, env = process.env) {
  const deviceId = env.ORION_DEVICE_ID || env.DEVICE_ID || null;
  if (provider === "orion-anthropic") {
    const hasCreditsPair = Boolean(env.ANTHROPIC_BASE_URL && env.ANTHROPIC_AUTH_TOKEN);
    if (hasCreditsPair) return { mode: "credits", accountIdentity: deviceId };
    if (env.ANTHROPIC_API_KEY) return { mode: "byok", accountIdentity: null };
    return { mode: "unconfigured", accountIdentity: null };
  }
  if (provider === "anthropic" || provider === "openai-codex") {
    // Explicit subscription-OAuth routes (D2 stays open — no OAuth code here).
    return { mode: "oauth-subscription", accountIdentity: null };
  }
  // BYOK always wins over the pooled proxy (E3 — pi-proxy-config contract).
  if (isPiProviderByok(provider)) return { mode: "byok", accountIdentity: null };
  if (isPiProviderProxied(provider)) {
    const identity = getPiProxyIdentity(env);
    return { mode: "pooled-proxy", accountIdentity: identity?.deviceId ?? deviceId };
  }
  return { mode: "env-key", accountIdentity: null };
}

/**
 * Contract 7: `packageManifestDigest` is sourced from the DETACHED
 * generated/manifest.sha256 (never a self-hash of manifest.json). Read once
 * per process; `_resetPiHostFingerprintCaches()` forces a re-read after a
 * restage (tests + future hot-restage hooks).
 */
let _packageManifestDigestCache;

export function _resetPiHostFingerprintCaches() {
  _packageManifestDigestCache = undefined;
}

function getPackageManifestDigest() {
  if (_packageManifestDigestCache !== undefined) return _packageManifestDigestCache;
  try {
    const manifestShaPath = join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "generated",
      "manifest.sha256",
    );
    const raw = readFileSync(manifestShaPath, "utf8");
    _packageManifestDigestCache =
      typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
  } catch {
    _packageManifestDigestCache = null;
  }
  return _packageManifestDigestCache;
}

/**
 * Mirror of pi-session.mjs::loadOrionContextFiles (local duplicate — a
 * static pi-session import here would drag the pi-coding-agent graph into
 * the host; same precedent as orion-runtime-package.mjs::resolveHermeticAgentDir).
 * Covers the CLAUDE.md/AGENTS.md prompt dimension of the M17 digest.
 */
function loadContextFilesForDigest(effectiveCwd, vaultRoot) {
  const files = [];
  for (const name of ["CLAUDE.md", "AGENTS.md"]) {
    const p = join(effectiveCwd, name);
    if (fsExistsSync(p)) {
      try {
        files.push({ path: p, content: readFileSync(p, "utf-8") });
      } catch {
        files.push({ path: p, content: null });
      }
      break;
    }
  }
  if (vaultRoot && vaultRoot !== effectiveCwd) {
    for (const name of ["AGENTS.md", "CLAUDE.md"]) {
      const p = join(vaultRoot, name);
      if (fsExistsSync(p)) {
        try {
          files.push({ path: p, content: readFileSync(p, "utf-8") });
        } catch {
          files.push({ path: p, content: null });
        }
        break;
      }
    }
  }
  return files;
}

/**
 * M17 — canonical assembled-system-prompt digest.
 *
 * Runs the SAME prompt assembly as the fresh path with two canonical
 * substitutions, then hashes the result (the fingerprint input is the hex
 * DIGEST — raw prompt text never enters the fingerprint payload):
 *
 *   - `customToolDocs: []` / `internalToolCatalog: undefined` — the custom
 *     tool surface requires the full ~3s tool construction, which a cache-hit
 *     turn must not pay; its determinants (capabilities, mcpSurfaceDigest,
 *     agentSlug, profiles) are separate fingerprint inputs, and the retained
 *     live registration recheck guards the built surface itself.
 *   - `crossEngineContext: null` — cross-engine context legitimately exists
 *     only on the creation turn (hasSessionFiles flips after it); including
 *     it would evict every cached turn after a cross-engine start.
 *
 * Everything else — design SYSTEM section, design template (from THIS
 *  turn's prompt), user display-name, memoryDir + agent memory section,
 * plugin connectorPrompt, webServers list, agent SOUL/MEMORY body, and the
 * CLAUDE.md/AGENTS.md context files — enters the digest, closing every
 * uncovered prompt dimension at once (subsumes the legacy `agent_change` +
 * `design_template_change` ad-hoc checks; agentSlug stays a separate
 * component for exact-reason diagnostics).
 *
 * Agent-body resolution here is SILENT (no agentBindResult emission —
 * Stage D events remain fresh-path-only).
 *
 * @param {object} ctx
 * @returns {string} sha256 hex
 */
function computePiSystemPromptDigest(ctx) {
  // Spec 6 (B3/B4): background entrypoints own their assembled prompt — the
  // digest is the override output itself (deterministic per turn; these
  // sessions are never cached anyway, M15). The function form receives the
  // SAME canonical customToolDocs:[] substitution the chat digest uses.
  if (typeof ctx.systemPromptOverride === "string" && ctx.systemPromptOverride.length > 0) {
    return createHash("sha256").update(ctx.systemPromptOverride).digest("hex");
  }
  if (typeof ctx.systemPromptOverride === "function") {
    try {
      const rendered = ctx.systemPromptOverride({ customToolDocs: [], mcpToolDefs: [] });
      return createHash("sha256").update(String(rendered ?? "")).digest("hex");
    } catch {
      return createHash("sha256").update("override-function-error").digest("hex");
    }
  }
  const promptsDir = join(ctx.orionDir, "prompts");
  const proxyInternalMcp = isOpenAiResponsesModel(ctx.route);

  let personality = "";
  try {
    personality = loadFullSystemPrompt(promptsDir, { engine: "pi" }) ?? "";
  } catch {
    personality = "";
  }
  if (proxyInternalMcp) {
    try {
      const reminderBody = readFileSync(
        join(promptsDir, "system-reminders", "pi-mcp-proxy-translation.md"),
        "utf8",
      );
      personality = `${personality}\n\n${reminderBody}`;
    } catch {
      /* reminder unavailable — same non-fatal behavior as the fresh path */
    }
  }

  let pluginConnectorPrompt = "";
  try {
    pluginConnectorPrompt = wirePluginContributionsForPi(ctx.installedPlugins || [], {
      mcpConfig: ctx.mcpConfig,
      log: () => {},
    }).connectorPrompt;
  } catch {
    pluginConnectorPrompt = "";
  }

  let agentBody = null;
  if (ctx.options?.agentSlug) {
    try {
      const piVaultAgentsDir = process.env.ORION_VAULT_ROOT
        ? join(process.env.ORION_VAULT_ROOT, "agents")
        : null;
      const piVaultDir =
        piVaultAgentsDir && fsExistsSync(piVaultAgentsDir) ? piVaultAgentsDir : null;
      const piPluginDir = pluginAgentsStagingDir(process.env.ORION_APP_DATA_DIR);
      const resolved = resolveTopLevelAgentBody(ctx.options.agentSlug, {
        builtinDir: join(ctx.orionDir, "prompts", "agents"),
        pluginDir: piPluginDir && fsExistsSync(piPluginDir) ? piPluginDir : null,
        vaultDir: piVaultDir,
      });
      agentBody = resolved?.body || null;
    } catch {
      agentBody = null;
    }
  }

  const _userProjectDirForMemory = ctx.options?.projectPath || null;
  const _vaultRootForMemory = process.env.ORION_VAULT_ROOT || null;
  const memoryDir = _userProjectDirForMemory
    ? join(_userProjectDirForMemory, ".orion", "memory")
    : _vaultRootForMemory
      ? join(_vaultRootForMemory, ".orion", "memory")
      : null;

  const prompt = buildOrionSystemPrompt({
    personality,
    systemToolsProse: loadToolsDoc(promptsDir, { engine: "pi" }),
    agentCatalog: null,
    webServers: ctx.webServersEnabled,
    agentBody,
    hasInternalProxy: proxyInternalMcp,
    internalToolCatalog: undefined,
    mcpProxyEnvelope: proxyInternalMcp,
    vaultRoot: ctx.orionHome,
    customToolDocs: [],
    crossEngineContext: null,
    memoryDir,
    connectorPrompt: pluginConnectorPrompt,
    agentMemorySection: buildAgentMemorySection({
      vaultRoot: _vaultRootForMemory,
      agentSlug: ctx.options?.agentSlug || null,
    }),
    designSystemSection: resolveDesignSystemSectionForQuery({
      vaultRoot: ctx.orionHome,
      projectPath: ctx.options?.projectPath || null,
    }),
    designTemplateSection: resolveDesignTemplateSectionForQuery({
      prompt: ctx.command?.prompt || "",
    }),
    userIdentitySection: buildUserIdentitySection(readDisplayNameLive()),
  });

  const contextFiles = loadContextFilesForDigest(ctx.effectiveCwd, ctx.orionHome);
  return createHash("sha256")
    .update(JSON.stringify({ v: 1, prompt, contextFiles }))
    .digest("hex");
}

/**
 * F4 — normalize a raw capability payload (user-settings-shaped JSON) into
 * canonicalizer-safe form BEFORE fingerprinting: set-like arrays are
 * deduped (by canonical serialization) + sorted, `undefined` members are
 * stripped, functions/symbols dropped, non-finite numbers nulled. The
 * canonicalizer itself stays STRICT (duplicates/undefined remain caller
 * bugs elsewhere) — this seam exists because a future capability producer
 * emitting a duplicated path must degrade to a normalized identity, never
 * hard-fail every Pi query for that user on both cached and fresh paths.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function normalizeCapabilityValue(value) {
  if (value === null) return null;
  if (Array.isArray(value)) {
    const byCanonicalKey = new Map();
    for (const entry of value) {
      const normalized = normalizeCapabilityValue(entry);
      if (normalized === undefined) continue;
      byCanonicalKey.set(JSON.stringify(normalized) ?? String(normalized), normalized);
    }
    return [...byCanonicalKey.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, entry]) => entry);
  }
  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const normalized = normalizeCapabilityValue(value[key]);
      if (normalized !== undefined) out[key] = normalized;
    }
    return out;
  }
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  return value;
}

/**
 * Execution-compatibility components for the incoming turn (§3.2).
 * `toolSurfaceDigest` and `outputLimit` are reserved-null on the host path:
 * no Pi output-limit override exists yet, and the built tool surface cannot
 * be prospectively fingerprinted without paying the full tool construction
 * on every cache hit — the retained live registration recheck
 * (validateCachedSessionRegistration inside getSession) is the tool-surface
 * guard; the surface's cheap DETERMINANTS are all individual components.
 */
// Spec 6 (A5 — M4 leg 6): the reserved slot goes LIVE. The digest is a
// deterministic function of the surface-determining EPOCH (the package
// cutover), the registration contract version, and the profiles — cheap to
// compute on cached turns (no tool build), identical fresh-vs-cached, and
// it deterministically evicts any session cached under a different epoch
// (pre-cutover metadata carries null here → mismatch → fresh build) instead
// of tripping PI_TOOL_SURFACE_MISMATCH. The exact NAME-set equality remains
// enforced by assertPiToolRegistration at construction and on cached reuse
// (pi-live-session-cache::validateCachedSessionRegistration).
// DEVIATION (documented): the brief's literal "= prepared.fingerprint" is
// not computable on the cached fast path (it requires the full ~3s tool
// build); this epoch digest carries the same eviction semantics.
const PI_TOOL_SURFACE_EPOCH = "spec6-package-cutover";
export function computePiToolSurfaceDigest(profiles = {}) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        contractVersion: PI_TOOL_REGISTRATION_CONTRACT_VERSION,
        epoch: PI_TOOL_SURFACE_EPOCH,
        toolProfile: profiles.toolProfile ?? "standard",
        packageProfile: profiles.packageProfile ?? "standard",
      }),
    )
    .digest("hex");
}

function computePiExecutionComponents(ctx) {
  const caps = ctx.options?.capabilities || {};
  const memoryInvoke = ctx.activeMemoryBridges?.get?.(ctx.id)?.invoke ?? null;
  const transport = derivePiTransportDescriptor(ctx.route.provider, process.env);
  const profiles = ctx.hostProfiles || {};
  return {
    provider: ctx.route.provider,
    modelId: ctx.route.modelId,
    orionModelId:
      ctx.options?.model ?? `${ctx.route.provider}/${ctx.route.modelId}`,
    wants1M: ctx.route.wants1M ?? false,
    transportMode: transport.mode,
    accountIdentity: transport.accountIdentity,
    reasoning: mapEffortToReasoningLevel(ctx.options?.effort),
    outputLimit: null, // reserved (M11 — no Pi-path output-limit override today)
    agentSlug: ctx.options?.agentSlug ?? null,
    systemPromptDigest: computePiSystemPromptDigest(ctx),
    packageManifestDigest: getPackageManifestDigest(),
    toolProfile: profiles.toolProfile ?? "standard",
    packageProfile: profiles.packageProfile ?? "standard",
    hookProfile: profiles.hookProfile ?? "standard",
    toolSurfaceDigest: computePiToolSurfaceDigest(profiles),
    mcpSurfaceDigest: ctx.mcpSurfaceDigest ?? null,
    capabilityProfile: {
      codeExecutionMode: caps.code_execution_mode ?? null,
      fileEditMode: caps.file_edit_mode ?? null,
      modelSwitchMode: caps.model_switch_mode ?? null,
      piSandbox: normalizeCapabilityValue(caps.pi_sandbox ?? null) ?? null,
      commandPrefixBypass: [...new Set(ctx.nativeCliSlugs || [])].sort(),
      deniedCommandPrefixes: [
        ...new Set(deriveCliCommandLists(ctx).deniedCommandPrefixes),
      ].sort(),
      memoryBridgeAvailable: typeof memoryInvoke === "function",
    },
  };
}

/**
 * Compute BOTH session fingerprints for the incoming turn (Contract 5).
 * Exported so specs can fabricate matching cached metadata with the exact
 * production derivation.
 *
 * @param {object} ctx
 * @param {object} perms
 * @returns {{ authority: {fingerprint: string, components: object},
 *             execution: {fingerprint: string, components: object},
 *             accessProfile: object }}
 */
export function computePiSessionFingerprints(ctx, perms) {
  const runPolicyContext = requirePiRunPolicyContext(ctx, perms);
  const accessProfile = buildPiAccessProfile({
    accessMode: runPolicyContext.accessMode,
    userAvailable: runPolicyContext.userAvailable,
    securityProfileRevision: runPolicyContext.securityRevision,
    projectPath: runPolicyContext.projectPath,
    effectiveCwd: runPolicyContext.executionCwd,
    activeRules: runPolicyContext.activeRules,
  });
  return {
    authority: buildAuthorityFingerprint(runPolicyContext, accessProfile),
    execution: buildExecutionFingerprint(computePiExecutionComponents(ctx)),
    accessProfile,
  };
}

/**
 * F1 (SPEC5-BEH-1) — switch_model hook: the tool mutates the LIVE session's
 * model, but the frontend NEVER follows the switch — `modelChange` only
 * feeds the display-only modelStore, while the send path
 * (chatSettingsStore → useSessionIPC → options.model → build-query-context)
 * keeps carrying the composer's PRE-switch model on every subsequent turn.
 *
 * The stored fingerprint components therefore stay at the CREATION/incoming
 * route (never rewritten): the next same-composer turn matches → REUSE →
 * the live session keeps the switched model for its whole cached lifetime
 * (legacy provider-only-comparison parity, cross-provider included). A
 * composer-DRIVEN model change still differs from the stored route and
 * evicts (the M10 bug fix). The switched model is recorded ONLY as a
 * diagnostic field (`metadata.liveModel`) that the fingerprint match never
 * reads — for telemetry/log truth about what the session is actually
 * running.
 *
 * @param {string} conversationId
 * @param {string} provider
 * @param {string} modelId
 * @returns {boolean} true when a cached entry was annotated
 */
export function noteModelSwitch(conversationId, provider, modelId) {
  const entry = getSession(conversationId);
  if (!entry?.metadata) return false;
  entry.metadata.liveModel = { provider, modelId, switchedAt: Date.now() };
  return true;
}

/**
 * §3.4 MISS: the OLD turn binding must not be able to execute after its
 * session is evicted. Poison it by activating it permanently — every later
 * refresh/activate attempt throws (uses the existing binding contract; no
 * new mechanism).
 */
function poisonPiTurnBinding(turnBinding) {
  try {
    activatePiTurnBinding(turnBinding); // never released
  } catch {
    /* already active/poisoned — the goal state */
  }
}

// ─── Cache ownership (M14/M15) ───────────────────────────────────────────────

/**
 * Write a session into the live cache, disposing any EXISTING entry first
 * (M15a — `cacheSession` alone does a bare Map.set and would orphan the old
 * live AgentSession + its retained manager on overwrite; `removeSession`
 * no-ops when the id is absent and is dispose-error-tolerant).
 *
 * @param {string} conversationId
 * @param {object} session
 * @param {object} metadata
 */
export function setCachedSession(conversationId, session, metadata) {
  removeSession(conversationId, "replaced");
  cacheSession(conversationId, session, metadata);
}

/**
 * External invalidation entrypoint (conversation delete, session-manager
 * invalidation). Disposes the live session + retained manager exactly once.
 *
 * @param {string} conversationId
 * @param {string} reason
 */
export function evictPiSession(conversationId, reason) {
  removeSession(conversationId, reason || "evicted");
  // Spec 6 (M11b): a dead session must leave zero lifecycle handlers.
  releasePiHostLifecycleHandlers(conversationId);
}

export class PiArchiveEvictionError extends Error {
  constructor(message, options = {}) {
    super(message, options);
    this.name = "PiArchiveEvictionError";
    this.code = "PI_ARCHIVE_EVICTION_FAILED";
  }
}

export const PI_ARCHIVE_EVICTION_ERROR_MESSAGE =
  "Pi archive eviction did not complete";

/**
 * Strong project-switch eviction boundary. Cache visibility is removed
 * immediately by the cache owner, but session and transport disposal are
 * awaited and retryable. Lifecycle handlers are released even when a
 * component fails so the archived runtime cannot remain observable.
 *
 * @param {string} conversationId
 * @param {string} [reason]
 * @returns {Promise<void>}
 */
export async function evictPiSessionForProjectSwitchArchive(
  conversationId,
  reason = "project_switch_archive",
) {
  void reason;
  // Poison event visibility before awaiting either potentially hung disposer.
  releasePiHostLifecycleHandlers(conversationId);
  try {
    await disposeCachedSessionForArchive(conversationId);
  } catch (error) {
    throw new PiArchiveEvictionError(
      PI_ARCHIVE_EVICTION_ERROR_MESSAGE,
      { cause: error },
    );
  }
}

/**
 * Run an operation while holding the same namespaced conversation locks used
 * by live Pi turns. Multiple ids are acquired in sorted order and released in
 * reverse order so lineage source/target operations cannot deadlock.
 *
 * @template T
 * @param {string[]} conversationIds
 * @param {() => Promise<T>} operation
 * @returns {Promise<T>}
 */
export async function withPiConversationLocks(conversationIds, operation) {
  if (typeof operation !== "function") {
    throw new TypeError("withPiConversationLocks requires an operation callback");
  }
  const ids = [...new Set(conversationIds)]
    .filter((id) => typeof id === "string" && id.length > 0)
    .sort();
  const releases = [];
  try {
    for (const conversationId of ids) {
      releases.push(await acquireConversationLock(`pi:${conversationId}`));
    }
    return await operation();
  } finally {
    for (const release of releases.reverse()) release();
  }
}

/**
 * Dispose ALL cached Pi sessions (sdk-runner shutdown, credential hot-swap
 * M9 — a live session created under the old transport must die at swap
 * time, not lazily).
 *
 * @param {string} reason
 */
export function removeAllPiSessions(reason) {
  log(`[pi-session-host] Removing all cached Pi sessions (${reason || "unspecified"})`);
  removeAll();
  // Spec 6 (M11b): drop every per-session lifecycle handler with them.
  releaseAllPiHostLifecycleHandlers();
}

/**
 * M15b/SPEC6-V2 — the single host cacheability gate: cron/autopilot/utility
 * sessions are fresh-through-host, never cached (null cacheHooks). The
 * settle-release leg in runPiSession consumes the same predicate.
 *
 * @param {object} ctx
 * @returns {boolean}
 */
function isHostCacheableSession(ctx) {
  const sessionType = ctx?.options?.sessionType;
  // Spec 7 (A3/M1): subagent children are OUTSIDE the cache entirely —
  // fresh-through-host, never stored, disposed at query end. Contract 5:
  // parent cache state is provably unmutated by children.
  return (
    sessionType !== "cron" &&
    sessionType !== "utility" &&
    sessionType !== "subagent"
  );
}

/**
 * Host cacheHooks for pi-session (M15b — caching is a HOST decision).
 * Only cacheable entrypoints get hooks: interactive chat in Spec 5.
 * Cron/autopilot/utility get null → pi-session disposes at query end.
 *
 * @param {string} piConversationId
 * @param {object} ctx
 * @returns {object|null}
 */
function buildHostCacheHooks(piConversationId, ctx, fingerprints = null) {
  if (!isHostCacheableSession(ctx)) return null;
  return {
    noteFreshSession: (session, metadata) => {
      setCachedSession(piConversationId, session, {
        ...metadata,
        // Step 4 (Contract 5): both fingerprints + the secret-free
        // component map ride the metadata so the next turn can name the
        // exact invalidation reason (and Task 13 telemetry can consume
        // cacheDisposition/cacheInvalidationReason later).
        ...(fingerprints
          ? {
              authorityFingerprint: fingerprints.authority.fingerprint,
              executionFingerprint: fingerprints.execution.fingerprint,
              fingerprintComponents: {
                authority: fingerprints.authority.components,
                execution: fingerprints.execution.components,
              },
            }
          : {}),
      });
      return true;
    },
    touchReuse: () => updateLastUsed(piConversationId),
    evictOnError: (reason) => {
      removeSession(piConversationId, reason || "error");
      // Spec 6 (M11b): error-evicted sessions release their handlers too.
      releasePiHostLifecycleHandlers(piConversationId);
    },
  };
}

/**
 * Build the piEmit wrapper. Intercepts modelChange events for Langfuse trace
 * enrichment (forwards to trackModelSwitch). All other events pass through
 * unchanged.
 *
 * @param {Function} trackModelSwitch
 * @returns {(event: object) => void}
 */
export function createPiEmit(trackModelSwitch) {
  return (event) => {
    if (event?.type === "modelChange" && event.source !== "initial") {
      trackModelSwitch({
        fromProvider: event.previousProvider || null,
        fromModel: event.previousModelId || null,
        toProvider: event.provider,
        toModel: event.modelId,
        source: event.source || "unknown",
      });
    }
    emit(event);
  };
}

/**
 * Normalize the Rust `content_blocks` array into the Pi engine's multimodal
 * channel (chat-attachment-robustness TASK-003 / F1). See the original
 * doc-block in query/run-pi-engine.mjs history — moved verbatim (Spec 5).
 *
 * @param {Array<object>|null|undefined} content_blocks - Raw blocks from Rust
 * @returns {{
 *   images: Array<{ type: "image", data: string, mimeType: string }>,
 *   undeliverable: Array<{ type: string, reason: string }>,
 *   hasBlocks: boolean,
 * }}
 */
export function normalizeContentBlocksForPi(content_blocks) {
  const images = [];
  const undeliverable = [];

  if (!Array.isArray(content_blocks) || content_blocks.length === 0) {
    return { images, undeliverable, hasBlocks: false };
  }

  for (const block of content_blocks) {
    const type = block?.type;
    if (type === "text") {
      // Text is carried by the prompt string itself — never an attachment.
      continue;
    }
    if (type === "image") {
      const source = block?.source;
      if (source?.type === "base64" && source.data && source.media_type) {
        // Claude `media_type` (snake_case) → Pi `mimeType` (camelCase).
        images.push({
          type: "image",
          data: source.data,
          mimeType: source.media_type,
        });
      } else {
        undeliverable.push({
          type: "image",
          reason: "url-source images are not supported on this model",
        });
      }
      continue;
    }
    if (type === "document") {
      undeliverable.push({
        type: "document",
        reason: "PDF/document attachments are not supported on this model",
      });
      continue;
    }
    undeliverable.push({
      type: typeof type === "string" ? type : "unknown",
      reason: "attachment type is not supported on this model",
    });
  }

  return { images, undeliverable, hasBlocks: true };
}

/**
 * Resolve multimodal attachments for the Pi engine (TASK-003 / F1). Moved
 * verbatim from query/run-pi-engine.mjs (Spec 5).
 *
 * @param {object} ctx
 * @param {(event: object) => void} piEmit
 * @returns {{ proceed: boolean, images: Array<object> }}
 */
export function resolvePiAttachments(ctx, piEmit) {
  const { images, undeliverable, hasBlocks } = normalizeContentBlocksForPi(
    ctx.command?.content_blocks,
  );

  if (!hasBlocks) {
    // Text-only — unchanged behaviour.
    return { proceed: true, images: [] };
  }

  if (undeliverable.length > 0) {
    const types = [...new Set(undeliverable.map((u) => u.type))].join(", ");
    log(
      `[pi-agent] Fail-loud backstop: ${undeliverable.length} undeliverable attachment(s) (${types}) for ${ctx.route?.provider}/${ctx.route?.modelId}`,
    );
    piEmit({
      type: "error",
      id: ctx.id,
      code: "ATTACHMENT_UNSUPPORTED",
      message: `This model can't read ${types} attachments — switch models or remove the file.`,
      recoverable: true,
      provider: ctx.route?.provider,
      model: ctx.route?.modelId,
    });
    return { proceed: false, images: [] };
  }

  return { proceed: true, images };
}

/**
 * P1.5 + P5.4 (PLAN-mcp-dual-engine-alignment): derive the first-token bash
 * command lists for the Pi bash-wrapper. Moved verbatim (Spec 5).
 *
 * @param {object} ctx
 * @returns {{ deniedCommandPrefixes: string[] }}
 */
export function deriveCliCommandLists(ctx) {
  const disabled =
    ctx.disabledCliTools instanceof Set
      ? ctx.disabledCliTools
      : new Set(ctx.disabledCliTools || []);
  return {
    deniedCommandPrefixes: [...disabled],
  };
}

/**
 * P3-g (dual-engine plugins): merge enabled-plugin `.mcp.json` servers into a
 * NEW object the Pi ExternalMcpManager reads. Moved verbatim (Spec 5).
 *
 * @param {object} ctx
 * @returns {Record<string, object>}
 */
function mergePiMcpServers(ctx) {
  const configServers = ctx.mcpConfig?.mcpServers || {};
  // Spec 6 (B4 — M16): entrypoint-aware — autopilot runs under sessionType
  // 'cron' but owns a PRE-FILTERED external config (filterCronUnsafeServers
  // in the dispatcher); plain cron stays external-free (G9).
  if (ctx.options.sessionType === "cron" && ctx.hostEntrypoint !== "autopilot") {
    return {};
  }
  const webServers = ctx.webMcpServers || {};
  let pluginMcp = {};
  try {
    pluginMcp = collectPluginMcpServers(ctx.installedPlugins || [], {
      reserved: RESERVED_MCP_SERVERS,
    });
  } catch (e) {
    log(`[pi-plugins] plugin MCP merge failed (non-fatal): ${e?.message ?? e}`);
    return { ...webServers, ...configServers };
  }
  if (Object.keys(pluginMcp).length === 0) {
    return { ...webServers, ...configServers };
  }
  log(
    `[pi-plugins] merged ${Object.keys(pluginMcp).length} plugin MCP server(s) into Pi external defs`,
  );
  // Web first, then plugin, config last → user config wins on a name collision.
  return { ...webServers, ...pluginMcp, ...configServers };
}

function requirePiRunPolicyContext(ctx, perms) {
  const runPolicyContext = assertTrustedRunPolicyContext(ctx.runPolicyContext);
  const permissionPolicyContext = assertTrustedRunPolicyContext(perms.runPolicyContext);
  if (permissionPolicyContext !== runPolicyContext) {
    throw new PiPackageContextError("runPiEngine permission context does not match query context");
  }
  if (typeof perms.boundCanUseTool !== "function") {
    throw new PiPackageContextError("runPiEngine requires a boundCanUseTool callback");
  }
  if (ctx.effectiveCwd !== runPolicyContext.executionCwd) {
    throw new PiPackageContextError("runPiEngine execution cwd diverges from RunPolicyContext");
  }
  return runPolicyContext;
}

function piTurnSnapshot(ctx, perms, piEmit, runPolicyContext, memoryInvoke) {
  return {
    requestId: ctx.id,
    conversationId: ctx.options.conversationId || ctx.id,
    emit: piEmit,
    canUseTool: perms.boundCanUseTool,
    runPolicyContext,
    memoryInvoke,
    subagentWriter: ctx.subagentWriter ?? null,
    // Spec 5 (M16): the CURRENT turn's CLI-config temp file — refreshed per
    // turn so cached bash closures (which hold binding.getCliConfigPath)
    // never export a prior turn's unlinked file.
    cliConfigPath: ctx.cliConfigPath ?? null,
    mediaCredsPath: ctx.mediaCredsPath ?? null,
  };
}

/**
 * Cached fast path. Returns { result } on a cache hit, null otherwise.
 * Moved verbatim from query/run-pi-engine.mjs (Spec 5 Step 2 — the ad-hoc
 * eviction chain is replaced by the dual fingerprints in Step 4).
 *
 * @param {object} ctx
 * @param {object} perms
 * @param {object} deps
 * @param {(event: object) => void} piEmit
 * @returns {Promise<{ result: unknown } | null>}
 */
export async function runPiEngineCached(ctx, perms, deps, piEmit) {
  const runPolicyContext = requirePiRunPolicyContext(ctx, perms);

  const piConversationId = ctx.options.conversationId || ctx.id;
  const cached = getSession(piConversationId);
  if (!cached) return null;

  // Turn-binding integrity (RETAINED alongside the fingerprints — §3.4 HIT):
  // the branded delegate set must exist and its captured policy identity
  // must match the metadata it was cached with.
  let turnBinding;
  try {
    turnBinding = assertPiTurnBinding(cached.metadata.turnBinding);
    const cachedBindingPolicy = assertTrustedRunPolicyContext(
      turnBinding.getRunPolicyContext(),
    );
    if (cachedBindingPolicy.policyIdentity !== cached.metadata.runPolicyIdentity) {
      throw new PiPackageContextError("cached Pi turn binding policy identity mismatch");
    }
  } catch (error) {
    log(`[pi-agent] Cached turn binding is unavailable: ${error?.message || error}`);
    ctx.hostCacheInvalidation = "turn_binding_missing";
    removeSession(piConversationId, "turn_binding_missing");
    return null;
  }

  // ─── Contract 5: dual-fingerprint exact match (Step 4) ───
  // The ~10 legacy ad-hoc eviction checks (run_policy_context_change,
  // design_template_change, provider_change, context_variant_change,
  // security_profile_change, agent_change, external_servers_added,
  // memory_bridge_change, + the M10/M11 gaps they never covered) are
  // SUBSUMED by the authority + execution-compatibility fingerprints; each
  // has a matrix row in pi-session-host.spec.ts proving its replacement
  // fires (Contract 8). The invalidation reason names the FIRST differing
  // component from the secret-free diagnostic map.
  const fingerprints = computePiSessionFingerprints(ctx, perms);
  const accessProfile = fingerprints.accessProfile;
  const storedAuthority = cached.metadata.authorityFingerprint;
  const storedExecution = cached.metadata.executionFingerprint;
  if (!storedAuthority || !storedExecution) {
    log("[pi-agent] Cached session carries no fingerprints, invalidating");
    poisonPiTurnBinding(turnBinding);
    ctx.hostCacheInvalidation = "fingerprint_missing";
    removeSession(piConversationId, "fingerprint_missing");
    return null;
  }
  if (
    storedAuthority !== fingerprints.authority.fingerprint ||
    storedExecution !== fingerprints.execution.fingerprint
  ) {
    const reason =
      diffFingerprintComponents(
        "authority",
        cached.metadata.fingerprintComponents?.authority,
        fingerprints.authority.components,
      ) ??
      diffFingerprintComponents(
        "execution",
        cached.metadata.fingerprintComponents?.execution,
        fingerprints.execution.components,
      ) ??
      "fingerprint_mismatch";
    log(
      `[pi-agent] Session identity drift (${reason}), invalidating cached session for ${piConversationId}`,
    );
    // The old turn binding must never execute again (§3.4 MISS).
    poisonPiTurnBinding(turnBinding);
    // Old session + retained external manager disposed EXACTLY ONCE by the
    // cache (closeEntryResources — transport-only, never the OAuth
    // singleton; dispose-error-tolerant).
    ctx.hostCacheInvalidation = reason;
    removeSession(piConversationId, reason);
    return null;
  }

  const requiredRuntimeSessionId =
    ctx.hostProjectSwitchAdoptedRuntimeSessionId ?? null;
  if (requiredRuntimeSessionId !== null) {
    const cachedRuntimeSessionId = cached.metadata?.runtimeSessionId ?? null;
    if (cachedRuntimeSessionId !== requiredRuntimeSessionId) {
      const reason =
        cachedRuntimeSessionId === null
          ? "runtime_session_id_missing"
          : "runtime_session_id_mismatch";
      log(
        `[pi-agent] Cached session runtime mismatch (${cachedRuntimeSessionId ?? "missing"} != ${requiredRuntimeSessionId}), invalidating cached session for ${piConversationId}`,
      );
      poisonPiTurnBinding(turnBinding);
      ctx.hostCacheInvalidation = reason;
      removeSession(piConversationId, reason);
      return null;
    }
  }

  log(
    `[pi-agent] Reusing cached session for ${piConversationId} (provider=${cached.metadata.provider}, model=${cached.metadata.modelId})`,
  );

  // M18/F3 split: the `hadExternalServers` zero→nonzero check is RETIRED —
  // `mcpSurfaceDigest` is an execution-fingerprint input, so ANY def SHAPE
  // change (internal/plugin/web/external, both zero↔nonzero directions)
  // already forced the fresh path above. The per-turn `updateServerDefs`
  // re-sync below is KEPT: the digest is deliberately SECRET-FREE (headers
  // dropped, env VALUES reduced to sorted key names, url query stripped —
  // never hash secrets), so a rotated credential moves nothing in the
  // fingerprint and must reach the live session-scoped manager here.

  // TASK-003 (F1): resolve multimodal attachments before dispatch.
  const cachedAttachments = resolvePiAttachments(ctx, piEmit);
  if (!cachedAttachments.proceed) {
    return { result: null };
  }

  // PARA-sync parity: resolve the memory bridge on the cached fast path
  // (availability drift is a capabilityProfile fingerprint input).
  const memoryBridge = ctx.activeMemoryBridges.get(ctx.id) ?? null;
  const memoryInvoke = memoryBridge?.invoke ?? null;
  const { runPiAgentQuery } = await import("./pi-query-lifecycle.mjs");
  refreshPiTurnBinding(
    turnBinding,
    piTurnSnapshot(ctx, perms, piEmit, runPolicyContext, memoryInvoke),
  );
  const releaseTurnBinding = activatePiTurnBinding(turnBinding);

  // P2.2 (G5): no try/finally closeAll here — the session-scoped manager is
  // owned by pi-live-session-cache and closed on eviction, not per turn.
  try {
    // F3 (SPEC5-BEH-2): secret-material re-sync — refresh the session-scoped
    // manager's defs only after this turn exclusively owns the retained tool
    // closures (binding activated above). With the digest guaranteeing
    // non-secret SHAPE parity on a hit, this is purely a secret/value
    // re-sync (rotated env values, headers, url query). {} for cron (G9).
    const freshServerDefs = mergePiMcpServers(ctx);
    if (cached.manager && typeof cached.manager.updateServerDefs === "function") {
      cached.manager.updateServerDefs(freshServerDefs);
    }
    const result = await runPiAgentQuery({
      // Spec 7 (D3/M16): reuse-turn trace context.
      traceContext: buildPiTraceContext(ctx, fingerprints, "reuse"),
      route: ctx.route,
      prompt: ctx.command.prompt || "",
      images: cachedAttachments.images,
      emit: turnBinding.emit,
      id: ctx.id,
      options: ctx.options,
      startTime: ctx.startTime,
      setActiveQuery: deps.setActiveQuery,
      deleteActiveQuery: deps.deleteActiveQuery,
      generateTitle: deps.generateTitle,
      checkBalanceWarning: deps.checkBalanceWarning,
      getTurnCount: deps.getTurnCount,
      getAndIncrementTurn: deps.getAndIncrementTurn,
      langfuseDeps: {
        enabled: ctx.langfuseEnabled,
        startObservation: ctx.startObs,
      },
      existingSession: cached.session,
      cwd: ctx.effectiveCwd,
      runPolicyContext,
      conversationId: piConversationId,
      isContinue: true,
      // Spec 5 (M14): host-owned cache callbacks (touchReuse/evictOnError).
      cacheHooks: buildHostCacheHooks(piConversationId, ctx),
      runtimeSessionIdOverride:
        ctx.hostProjectSwitchAdoptedRuntimeSessionId ?? null,
      projectSwitchPreflightResult:
        ctx.hostProjectSwitchPreflightResult ?? null,
      projectSwitchPromptResolved:
        ctx.hostProjectSwitchPromptResolved ?? null,
      projectSwitchReleaseBeforeAcceptance:
        ctx.hostProjectSwitchReleaseBeforeAcceptance ?? null,
      projectSwitchCanonicalTransition:
        ctx.hostProjectSwitchCanonicalTransition ?? null,
      capabilities: ctx.options.capabilities,
      memoryBridge,
      memoryInvoke: memoryInvoke ? turnBinding.invokeMemory : null,
      canUseTool: turnBinding.canUseTool,
      turnBinding,
      sessionType: ctx.options.sessionType,
      sandboxPolicyOverride: ctx.options.capabilities?.pi_sandbox,
      sandboxEnabled:
        ctx.options.capabilities?.pi_sandbox?.enabled !== false,
      accessMode: accessProfile.accessMode,
      securityProfileRevision: accessProfile.securityProfileRevision,
      securityFingerprint: accessProfile.securityFingerprint,
      ...deriveCliCommandLists(ctx),
      paraTaskId: ctx.options.paraTaskId,
      agentId: ctx.options.agentId,
      runSource: ctx.options.runSource,
      preCreatedTaskRunId: ctx.options.preCreatedTaskRunId,
      usageReportPrefix: ctx.usageReportPrefix ?? null,
      getContinuityRoot: deps.getContinuityRoot,
    });
    return { result };
  } finally {
    releaseTurnBinding();
  }
}

/**
 * Spec 7 (A3/M3) — subagent child construction path.
 *
 * Children arrive with a RUNNER-BUILT tool surface (fresh sandbox wrappers
 * in the child cwd + capability filter + agent allowlist + child-safe
 * custom filter + child-wrapper-wins dedup — pi-subagent-runner.mjs owns
 * that pipeline unchanged). The host therefore:
 *   - SKIPS its own residual custom-tool build (no buildPiCustomTools, no
 *     plugin wiring, no external MCP manager, no prompt assembly) — no
 *     double-build, and per plan L1130-1132 the runner "must not create a
 *     second ambient resource loader": the child's resource layer is THE
 *     package loader below;
 *   - loads THE package via the host's single loader path
 *     (packageProfile 'standard') with `hookProfile 'none'` semantics
 *     (no evaluator hooks in helpers) and a child-shaped services surface
 *     (empty packageSurface + null delegates: spawn_subagent /
 *     ask_user_question stay typed-unavailable — children never had them,
 *     brief §NON-GOALS OQ3);
 *   - dispatches the lifecycle with the runner-supplied tools
 *     (`baseToolsOverride` + `customTools`), an in-memory session home
 *     (M2 — children never write pi-sessions/), and NULL cacheHooks
 *     (M1 — children are outside the cache entirely).
 *
 * @param {object} ctx
 * @param {object} perms
 * @param {object} deps
 * @param {(event: object) => void} piEmit
 * @returns {Promise<unknown>}                Whatever runPiAgentQuery returns
 */
async function runPiSubagentFresh(ctx, perms, deps, piEmit) {
  const runPolicyContext = requirePiRunPolicyContext(ctx, perms);
  const piConversationId = ctx.options.conversationId || ctx.id;
  const fingerprints = computePiSessionFingerprints(ctx, perms);
  const accessProfile = fingerprints.accessProfile;

  const childBaseTools = Array.isArray(ctx.options.childBaseTools)
    ? ctx.options.childBaseTools
    : null;
  const childCustomTools = Array.isArray(ctx.options.childCustomTools)
    ? ctx.options.childCustomTools
    : [];
  if (!childBaseTools) {
    throw new PiPackageContextError(
      "runPiSession: subagent construction requires runner-built child tools (options.childBaseTools)",
    );
  }

  const childPrompt =
    typeof ctx.systemPromptOverride === "string" ? ctx.systemPromptOverride : "";
  const skillsPaths = Array.isArray(ctx.options.skillsPaths)
    ? ctx.options.skillsPaths
    : [];
  const childAgentsDir =
    ctx.options.agentsDir ??
    (ctx.orionDir ? join(ctx.orionDir, "prompts", "agents") : null);

  const hostPackageMode =
    (ctx.hostProfiles?.packageProfile ?? "standard") === "standard" &&
    (ctx.hostProfiles?.toolProfile ?? "standard") !== "none";

  let runtimePackage = null;
  if (hostPackageMode) {
    const { services } = buildPiHostServices({
      entrypoint: "subagent",
      conversationId: piConversationId,
      // Child-shaped surface: no package MCP groups (the inherited
      // parent-registered package defs already ride childCustomTools —
      // today's child name set, zero surface delta) and no delegates
      // (spawn_subagent / ask_user_question degrade to typed-unavailable).
      packageSurface: null,
      adapterDelegates: null,
      hostRegisteredToolNames: [...childBaseTools, ...childCustomTools]
        .map((t) => t?.name)
        .filter(Boolean),
      boundCanUseTool: perms.boundCanUseTool,
      emit: piEmit,
      getRequestId: () => ctx.id,
      getConversationId: () => piConversationId,
      log,
      manager: null,
      sandboxPolicy: null,
      mcpSurfaceDigest: ctx.mcpSurfaceDigest ?? null,
      agentsDir: childAgentsDir,
      additionalAgentsDirs: ctx.options.additionalAgentsDirs ?? [],
      noUserAvailable: true,
      accessMode: accessProfile.accessMode,
      activeRules: runPolicyContext.activeRules,
      projectPath: runPolicyContext.projectPath,
      userAvailable: runPolicyContext.userAvailable,
    });
    const { buildOrionRuntimeLoader, loadOrionRuntimePackage } = await import(
      "./orion-runtime-package.mjs"
    );
    const { loader, settingsManager } = buildOrionRuntimeLoader({
      cwd: runPolicyContext.executionCwd,
      additionalSkillPaths: skillsPaths,
      vaultRoot: process.env.ORION_VAULT_ROOT || undefined,
      systemPromptOverride: () => childPrompt || undefined,
      // IMPL-004 (preserved through the host cutover): subagents are
      // short-lived in-memory sessions — compaction adds overhead with no
      // benefit; retry stays tuned tighter than main sessions.
      compaction: { enabled: false },
      retry: {
        enabled: true,
        maxRetries: 3,
        baseDelayMs: 1000,
        maxDelayMs: 15000,
      },
    });
    const registrationReceipt = [];
    const registeredToolDefs = [];
    await loadOrionRuntimePackage(loader, {
      // hookProfile 'none' for children — no evaluator hooks in helpers.
      hooksConfig: {},
      hookOptions: { log, conversationId: piConversationId, requestId: ctx.id },
      services,
      registrationReceipt,
      registeredToolDefs,
    });
    // F4: literal zero child-surface delta — the two bare adapter names
    // never reach the child session (deactivated via the allowlist).
    const childExtensionToolDefs = filterChildExtensionToolDefs(registeredToolDefs);
    runtimePackage = {
      loader,
      settingsManager,
      extensionToolDefs: childExtensionToolDefs,
      registrationReceipt,
    };
    log(
      `[pi-session-host] subagent runtime package loaded: ${registrationReceipt.length} adapter(s), ${childExtensionToolDefs.length}/${registeredToolDefs.length} package tool(s) (child-suppressed: spawn_subagent/ask_user_question)`,
    );
  }

  const { runPiAgentQuery } = await import("./pi-query-lifecycle.mjs");
  return await runPiAgentQuery({
    // Spec 7 (D3/M16): child turns carry trace context too (spans only
    // materialize when langfuse is enabled — children pass enabled:false).
    traceContext: buildPiTraceContext(ctx, fingerprints, "fresh"),
    route: ctx.route,
    prompt: ctx.command.prompt || "",
    orionSystemPrompt: childPrompt,
    skillsPaths,
    vaultRoot: ctx.orionHome,
    emit: piEmit,
    id: ctx.id,
    options: ctx.options,
    startTime: ctx.startTime,
    // Engine deps default to no-ops: the runner dispatches children with an
    // empty engine-deps bag (the parent turn owns titles/balance banners),
    // and the lifecycle calls these unconditionally.
    setActiveQuery: deps.setActiveQuery ?? (() => {}),
    deleteActiveQuery: deps.deleteActiveQuery ?? (() => {}),
    generateTitle: deps.generateTitle ?? (async () => {}),
    checkBalanceWarning: deps.checkBalanceWarning ?? (() => {}),
    getTurnCount: deps.getTurnCount ?? (() => 0),
    getAndIncrementTurn: deps.getAndIncrementTurn ?? (() => 0),
    langfuseDeps: {
      enabled: ctx.langfuseEnabled,
      startObservation: ctx.startObs,
    },
    customTools: childCustomTools,
    // M3: the runner-built child base tools REPLACE pi-session's own
    // sandbox construction (they ARE the fresh child-cwd wrappers).
    baseToolsOverride: childBaseTools,
    // Agent-level thinking override (resolveThinkingLevel ran runner-side —
    // agentDef.thinking can name levels effort cannot express, e.g. 'off').
    thinkingLevelOverride: ctx.options.thinkingLevelOverride,
    // M2: children never write {appData}/pi-sessions/.
    sessionPersistence: "memory",
    cwd: ctx.effectiveCwd,
    conversationId: piConversationId,
    isContinue: false,
    conversationHistory: null,
    // M1: children are outside the cache — a live-session offer finds no hooks.
    cacheHooks: null,
    runtimePackage,
    capabilities: ctx.options.capabilities,
    toolMiddleware: [],
    canUseTool: perms.boundCanUseTool,
    sessionType: "subagent",
    accessMode: accessProfile.accessMode,
    securityProfileRevision: accessProfile.securityProfileRevision,
    securityFingerprint: accessProfile.securityFingerprint,
    runPolicyContext,
    usageReportPrefix: ctx.usageReportPrefix ?? null,
    getContinuityRoot: deps.getContinuityRoot,
  });
}


/**
 * Spec 7 (F4/SPEC7-V-2) — child extension-tool suppression. Pre-Spec-7
 * children had ZERO extension tools (the runner's loader was
 * noExtensions:true) and the shared child denylist strips
 * spawn_subagent/ask_user_question from inherited customs. The package
 * load stages both adapter names unconditionally — filtering them out of
 * the child's expected surface keeps the child name set BYTE-EQUAL to
 * pre-Spec-7 children (Pi deactivates extension tools absent from the
 * `tools` allowlist, so suppression here is suppression on the session).
 */
const CHILD_SUPPRESSED_EXTENSION_TOOLS = new Set([
  "spawn_subagent",
  "ask_user_question",
]);

export function filterChildExtensionToolDefs(registeredToolDefs) {
  return (registeredToolDefs || []).filter(
    (def) => !CHILD_SUPPRESSED_EXTENSION_TOOLS.has(def?.name),
  );
}

/**
 * Spec 7 (D3/M16) — the per-turn trace context (root Pi metadata, plus cron
 * job fields when present; mega-plan
 * L1306-1322), sourced from EXISTING host machinery (fingerprints, the
 * transport descriptor, the detached package manifest digest, the
 * invalidation-reason machinery). Threaded to the lifecycle root span
 * (runtime:"pi"); flag-off Claude traces never receive it.
 *
 * @param {object} ctx
 * @param {object|null} fingerprints
 * @param {'fresh'|'reuse'|'evicted'} cacheDisposition
 * @returns {object}
 */
function buildPiTraceContext(ctx, fingerprints, cacheDisposition) {
  let authRoute = null;
  try {
    authRoute = derivePiTransportDescriptor(ctx.route?.provider)?.mode ?? null;
  } catch {
    authRoute = null;
  }
  return {
    runtime: "pi",
    provider: ctx.route?.provider ?? null,
    modelId: ctx.route?.modelId ?? null,
    entrypoint: ctx.hostEntrypoint ?? "chat",
    authorityFingerprint: fingerprints?.authority?.fingerprint ?? null,
    executionFingerprint: fingerprints?.execution?.fingerprint ?? null,
    contextVariant: ctx.route?.wants1M ? "1m" : "base",
    authRoute,
    packageManifestDigest: getPackageManifestDigest(),
    mcpSurfaceDigest: ctx.mcpSurfaceDigest ?? null,
    cacheDisposition:
      cacheDisposition === "fresh" && ctx.hostCacheInvalidation
        ? "evicted"
        : cacheDisposition,
    cacheInvalidationReason: ctx.hostCacheInvalidation ?? null,
    parentRunId: ctx.options?.preCreatedTaskRunId ?? null,
    cronJobId: ctx.cronTraceMetadata?.jobId ?? null,
    cronJobName: ctx.cronTraceMetadata?.jobName ?? null,
    cronExecutionMode: ctx.cronTraceMetadata?.executionMode ?? null,
  };
}

/**
 * Fresh-setup path. Builds the full Pi customTools surface + middleware +
 * system prompt, then calls runPiAgentQuery. Moved verbatim from
 * query/run-pi-engine.mjs (Spec 5 Step 2).
 *
 * @param {object} ctx
 * @param {object} perms
 * @param {object} deps
 * @param {(event: object) => void} piEmit
 * @returns {Promise<unknown>}                Whatever runPiAgentQuery returns
 */
export async function runPiEngineFresh(ctx, perms, deps, piEmit) {
  // Spec 7 (A3/M3): subagent children ride the dedicated child path.
  if (ctx.options?.sessionType === "subagent") {
    return runPiSubagentFresh(ctx, perms, deps, piEmit);
  }
  const runPolicyContext = requirePiRunPolicyContext(ctx, perms);
  const piConversationId = ctx.options.conversationId || ctx.id;
  // Step 4: the fingerprints computed here are STORED with the cached entry
  // (via noteFreshSession) so the next turn's exact-match comparison uses
  // the identical derivation. accessProfile rides along (single build).
  const fingerprints = computePiSessionFingerprints(ctx, perms);
  const accessProfile = fingerprints.accessProfile;
  const memoryBridge = ctx.activeMemoryBridges.get(ctx.id) ?? null;
  const memoryInvoke = memoryBridge?.invoke ?? null;
  const turnBinding = createPiTurnBinding(
    piTurnSnapshot(ctx, perms, piEmit, runPolicyContext, memoryInvoke),
  );
  // PLAN-dual-engine-plugin P3 — re-route plugin contributions to Pi.
  let pluginContribs = { skillDirs: [], connectorPrompt: "" };
  try {
    pluginContribs = wirePluginContributionsForPi(ctx.installedPlugins || [], {
      mcpConfig: ctx.mcpConfig,
      log,
    });
  } catch (err) {
    log(`[pi-plugins] contribution wiring failed (non-fatal): ${err?.message || err}`);
  }

  // Load agent catalog (best-effort; non-fatal).
  const agentsDir = join(ctx.orionDir, "prompts", "agents");
  let agentCatalog = [];
  const additionalAgentsDirs = [];
  try {
    const { loadAgentCatalog } = await import("./pi-agent-loader.mjs");
    const piPluginAgentsDir = pluginAgentsStagingDir(process.env.ORION_APP_DATA_DIR);
    if (piPluginAgentsDir && fsExistsSync(piPluginAgentsDir)) {
      additionalAgentsDirs.push(piPluginAgentsDir);
    }
    const piVaultAgentsDir = process.env.ORION_VAULT_ROOT
      ? join(process.env.ORION_VAULT_ROOT, "agents")
      : null;
    if (piVaultAgentsDir && fsExistsSync(piVaultAgentsDir)) {
      additionalAgentsDirs.push(piVaultAgentsDir);
    }
    agentCatalog = loadAgentCatalog(agentsDir, { additionalAgentsDirs });
    log(
      `[pi-agent] Agent catalog: ${agentCatalog.length} agents loaded (built-in${piPluginAgentsDir && fsExistsSync(piPluginAgentsDir) ? " + plugin" : ""}${piVaultAgentsDir && fsExistsSync(piVaultAgentsDir) ? " + vault" : ""})`,
    );
    try {
      const { registerAgentKeywords } = await import("../subagent/detection.mjs");
      const keywordSet = new Set();
      for (const agent of agentCatalog) {
        if (agent?.slug) keywordSet.add(agent.slug);
        if (agent?.name) keywordSet.add(agent.name);
      }
      if (keywordSet.size > 0) {
        registerAgentKeywords([...keywordSet]);
      }
    } catch (err) {
      log(`[pi-agent] Agent keyword registration failed (non-fatal): ${err?.message}`);
    }
  } catch (err) {
    log(`[pi-agent] Agent catalog load failed (non-fatal): ${err?.message}`);
  }

  // External MCP manager (G9 cron construction gate preserved).
  // Spec 6 (B4 — M16): the gate is entrypoint-aware — autopilot runs under
  // sessionType 'cron' (cache gate, noUser, fingerprint semantics) but DOES
  // own external MCP: its ctx.mcpConfig is pre-filtered through
  // filterCronUnsafeServers by the dispatcher BEFORE entering the host; the
  // per-turn closeAll in the finally below covers its manager (D5).
  const piMcpServers = mergePiMcpServers(ctx);
  let mcpManager = null;
  if (
    (ctx.options.sessionType !== "cron" || ctx.hostEntrypoint === "autopilot") &&
    Object.keys(piMcpServers).length > 0
  ) {
    const { ExternalMcpManager } = await import("./external-mcp-manager.mjs");
    mcpManager = new ExternalMcpManager(piMcpServers, {
      log,
      oauthSingleton: getOAuthSingleton({ cacheKey: "default" }),
      emit: piEmit,
    });
  }

  // Skill paths for ResourceLoader.
  const promptsDir = join(ctx.orionDir, "prompts");
  const skillsPaths = skillDiscoveryRootsFor(ctx.orionDir, ctx.orionHome);
  if (pluginContribs.skillDirs.length > 0) {
    skillsPaths.push(...pluginContribs.skillDirs);
    log(
      `[pi-plugins] added ${pluginContribs.skillDirs.length} plugin skill dir(s) to skillsPaths`,
    );
  }

  // Phase 5b: proxyInternalMcp is route-aware (OpenAI Responses-API only).
  const proxyInternalMcp = isOpenAiResponsesModel(ctx.route);

  // F-001 IMPL-004 (Wave A): build the sandbox policy ONCE per query.
  const piSandboxPolicy = buildPiSandboxPolicy({
    userOverride: ctx.options.capabilities?.pi_sandbox,
    enabled: ctx.options.capabilities?.pi_sandbox?.enabled !== false,
    fileRoot: ctx.effectiveCwd,
    log,
  });
  const childCliCommandLists = deriveCliCommandLists(ctx);

  // Spec 6 (A5 — the M4 cutover): packageProfile 'standard' retires the
  // bridged MCP-group output from the host path — the @orion/pi-runtime
  // adapters become the sole registrar for those groups; the host keeps the
  // residue (M5). toolProfile 'none' (M3) would skip the custom-tool build
  // entirely; no fresh-path producer passes it yet (runPiCompletion
  // dispatches piAgentQuery directly).
  const hostPackageMode =
    (ctx.hostProfiles?.packageProfile ?? "standard") === "standard" &&
    (ctx.hostProfiles?.toolProfile ?? "standard") !== "none";
  // M12 — consume the handler-threaded neutral catalog BY REFERENCE (no
  // rebuild): the extract seam feeds the catalog's internal groups. The
  // orion group is spawn_session-stripped (H1 — today's extract never
  // produces it) and plugin groups already ride the catalog, so the
  // separate pluginToolDefs append is suppressed to avoid doubling.
  let hostCatalogFeed = null;
  let hostPluginToolDefs = ctx.pluginToolDefs;
  if (hostPackageMode && ctx.mcpCatalog?.internalToolGroups instanceof Map) {
    hostCatalogFeed = [...ctx.mcpCatalog.internalToolGroups.entries()].map(
      ([serverName, group]) => ({
        serverName,
        tools:
          serverName === "orion"
            ? (group?.tools || []).filter((t) => t?.name !== "spawn_session")
            : group?.tools || [],
      }),
    );
    hostPluginToolDefs = [];
  }

  // D3 — subagentWriter is the SAME instance the orchestrator created.
  const {
    tools: customTools,
    toolsRef,
    sessionRef,
    mcpToolDefs,
    mcpExposure,
    packageSurface,
    adapterDelegates,
  } = await buildPiCustomTools({
    _internalServerHint: ["orion", "canvas", "orion-tools"],
    // Spec 6 (B3): background entrypoints thread their own composio gate
    // (cron strips mcp__services__* unless the job opts in — cold-start
    // cost); interactive chat keeps today's unconditional true.
    needsComposio: ctx.needsComposio ?? true,
    packageMode: hostPackageMode,
    ...(hostCatalogFeed
      ? { _extractMcpToolDefs: async () => hostCatalogFeed }
      : {}),
    conversationId: piConversationId,
    requestId: ctx.id,
    emit: turnBinding.emit,
    getRequestId: turnBinding.getRequestId,
    getConversationId: turnBinding.getConversationId,
    getRunPolicyContext: turnBinding.getRunPolicyContext,
    getSubagentWriter: turnBinding.getSubagentWriter,
    log,
    memoryInvoke: memoryInvoke ? turnBinding.invokeMemory : null,
    taskInvoke: null,
    cwd: ctx.effectiveCwd,
    runPolicyContext,
    route: ctx.route,
    effort: ctx.options.effort,
    agentsDir,
    additionalAgentsDirs,
    mcpManager,
    capabilities: ctx.options.capabilities,
    sandboxPolicyOverride: ctx.options.capabilities?.pi_sandbox,
    sandboxEnabled:
      ctx.options.capabilities?.pi_sandbox?.enabled !== false,
    accessMode: accessProfile.accessMode,
    securityProfileRevision: accessProfile.securityProfileRevision,
    activeRules: runPolicyContext.activeRules,
    // #587 Phase C2: grants reach the `mcp` proxy gate through buildPiCustomTools.
    pathGrants: runPolicyContext.pathGrants ?? [],
    projectPath: runPolicyContext.projectPath,
    userAvailable: runPolicyContext.userAvailable,
    ...childCliCommandLists,
    pluginToolDefs: hostPluginToolDefs,
    skillsPaths,
    subagentWriter: ctx.subagentWriter,
    sessionType: ctx.options.sessionType,
    noUserAvailable:
      ctx.hostNoUserAvailable ??
      (ctx.options.sessionType === "cron" ||
        process.env.ORION_BOT_SESSION === "1"),
    proxyInternalMcp,
    canUseTool: turnBinding.canUseTool,
    sandboxPolicy: piSandboxPolicy,
    internalServers: ctx.internalServers,
    externallyDefinedServers: ctx.externallyDefinedServers,
    permissionMode: ctx.options.permissionMode || "default",
    agentSlug: ctx.options.agentSlug || null,
    vaultRoot: process.env.ORION_VAULT_ROOT || null,
  });
  if (mcpExposure) {
    const paritySnapshot = buildMcpRuntimeParitySnapshot({
      serverNames: Object.keys(piMcpServers),
      claudeServers: piMcpServers,
      piExposure: mcpExposure,
    });
    if (paritySnapshot.counts.total > 0) {
      log(
        `[mcp-runtime-exposure] pi ${piConversationId}: ` +
          `${paritySnapshot.counts.total} external server(s), ` +
          `pass=${paritySnapshot.counts.pass}, ` +
          `proxy=${paritySnapshot.counts.equivalentViaProxy}, ` +
          `deferred=${paritySnapshot.counts.deferred}, ` +
          `engine_limit=${paritySnapshot.counts.engineLimit}, ` +
          `mismatch=${paritySnapshot.counts.mismatch}`,
      );
    }
  }
  const effectiveCustomTools = customTools.filter(Boolean);

  // Cross-engine context (sessions that switched engines). A recognized
  // legacy identity trusts caller-provided turns only when they arrive with
  // the exact branded durable-resolution receipt minted by the resolver.
  let conversationHistory = ctx.hostConversationHistory ?? null;
  const projectSwitchSeedPayload = ctx.hostProjectSwitchSeedPayload ?? null;
  let durableLegacySeed = false;
  const hostLegacyIdentity =
    ctx.hostLegacyHistoryEligible !== false
      ? classifyLegacyHistoryIdentity(ctx.options)
      : { recognized: false, legacySdkSessionId: null };
  const legacyRecoveryRequired =
    !projectSwitchSeedPayload && hostLegacyIdentity.recognized;
  try {
    // #613 review: the recovery gate uses the CONTENT-validating classifier,
    // not the filename check — a corrupt/truncated `.jsonl` must count as
    // "persistence missing" so the SQLite reseed below can fire instead of
    // the Pi SDK silently opening a fresh empty session over it.
    const { hasUsableSessionFiles } = await import("./pi-session-manager.mjs");
    if (!projectSwitchSeedPayload && !hasUsableSessionFiles(piConversationId)) {
      // Only trusted in-process entrypoint provenance can make a session
      // ineligible for legacy recovery. Missing metadata defaults to eligible
      // so direct test/back-compat calls fail safe; a caller-controlled id
      // prefix can never suppress durable history.
      const legacyIdentity = hostLegacyIdentity;

      if (legacyIdentity.recognized) {
        // #540: direct fresh-host callers share the exact same durable,
        // profile-aware resolver as runPiEngine. A recognized legacy identity
        // never falls back to the aging context cache or newest-file guesses.
        const suppliedResolution = consumeDurableLegacyHistoryResolution(
          ctx.hostLegacyHistoryResolution,
          {
            conversationId: piConversationId,
            legacySdkSessionId: legacyIdentity.legacySdkSessionId,
          },
        );
        const resolved =
          suppliedResolution ??
          resolveLegacyConversationHistory({
            conversationId: piConversationId,
            sessionId: ctx.options?.sessionId ?? null,
            runtimeKind: ctx.options?.runtimeKind ?? "unknown",
            runtimeSessionId: ctx.options?.runtimeSessionId ?? null,
            legacySdkSessionId: legacyIdentity.legacySdkSessionId,
            queryLegacySdkSessionId: ctx.options?.legacySdkSessionId ?? null,
            dbPath: ctx.options?.legacyHistoryFallback?.databasePath,
            ...(ctx.options?.legacyHistoryFallback
              ? { databaseFallback: ctx.options.legacyHistoryFallback }
              : {}),
          });
        conversationHistory = resolved.turns;
        durableLegacySeed = true;
        // Direct host callers must carry the same lifecycle-visible identity
        // stamp as adapter conversions, including an explicit nullable old id.
        ctx.options.runtimeKind = "legacy";
        ctx.options.legacySdkSessionId =
          legacyIdentity.legacySdkSessionId ?? null;
        turnBinding.emit({
          type: "telemetry",
          event: "legacyHistoryResolved",
          sourceKind: resolved.evidence.sourceKind,
          turnCount: resolved.evidence.turnCount,
          turnsSha256: resolved.evidence.turnsSha256,
          aliases: resolved.evidence.aliases,
        });
        log(
          `[pi-agent] Durable legacy context: ${resolved.evidence.turnCount} turns (${resolved.evidence.sourceKind})`,
        );
      } else if (!conversationHistory) {
        // #609 FM-C recovery: a conversation whose JSONL is missing or
        // unusable (destroyed by the pre-fix phantom project-switch archives,
        // by the retired 7-day cleanup, or corrupted on disk) reseeds from
        // the authoritative SQLite tail the send_message gate already
        // attached — the model must never silently start empty while the UI
        // still renders the history.
        //
        // #613 review: the gate is any NON-legacy kind, not `=== "pi"` — the
        // sweep-damaged population whose identity stamp never landed sits at
        // runtime_kind 'unknown' (all session ids NULL), was excluded by the
        // old check, and silently started empty; 'legacy' rows are owned by
        // the recognized-identity branch above. runtimeKind here is the DB's
        // authoritative value (chat.rs substitutes the row's kind into the
        // options bag), never the frontend echo.
        const dbFallback = ctx.options?.legacyHistoryFallback;
        if (
          ctx.options?.runtimeKind !== "legacy" &&
          dbFallback?.databaseStatus === "available" &&
          Array.isArray(dbFallback.turns) &&
          dbFallback.turns.length > 0
        ) {
          conversationHistory = dbFallback.turns;
          log(
            `[pi-agent] Pi transcript missing — reseeded ${dbFallback.turns.length} turns from the SQLite tail (#609 FM-C)`,
          );
        } else {
          // Non-legacy/general cross-engine continuity preserves the existing
          // cache behavior.
          const { hasContext: hasCCtx, _getContext } = await import(
            "../query/conversation-context.mjs"
          );
          if (hasCCtx(piConversationId)) {
            const cctx = _getContext(piConversationId);
            if (cctx?.turns?.length > 0) {
              conversationHistory = cctx.turns;
              log(`[pi-agent] Cross-engine context: ${cctx.turns.length} turns`);
            }
          }
        }
      }
    }
  } catch (ctxErr) {
    if (legacyRecoveryRequired || isLegacyHistoryError(ctxErr)) {
      throw ctxErr;
    }
    log(`[pi-agent] Cross-engine context failed (non-fatal): ${ctxErr?.message}`);
  }

  // Tool middleware composition.
  const toolMiddleware = await composePiToolMiddleware({
    cliConfigPath: ctx.cliConfigPath,
    // Spec 5 (M16): execution-time path resolution via the turn binding —
    // the middleware factory runs once (creation turn) but its closures
    // live for the whole cached-session lifetime.
    getCliConfigPath: turnBinding.getCliConfigPath,
    getMediaCredsPath: turnBinding.getMediaCredsPath,
    vaultRoot: process.env.ORION_VAULT_ROOT || null,
    options: ctx.options,
    conversationId: piConversationId,
    requestId: ctx.id,
    emit: turnBinding.emit,
    getRequestId: turnBinding.getRequestId,
    boundCanUseTool: turnBinding.canUseTool,
    internalServers: ctx.internalServers,
    externallyDefinedServers: ctx.externallyDefinedServers,
  });

  // Populate toolsRef.current with middleware-wrapped tools for child sessions.
  if (toolMiddleware.length > 0) {
    const { applyMiddleware } = await import("./pi-hooks.mjs");
    populateChildToolset(
      toolsRef,
      applyMiddleware(effectiveCustomTools, toolMiddleware),
    );
  } else {
    populateChildToolset(toolsRef, effectiveCustomTools);
  }

  // Spec 6 (A5): the production services surface for the package adapters.
  // Built BEFORE the prompt so the package tool docs can be enumerated
  // side-effect-free (services construction owns no transport lifecycle).
  let hostServices = null;
  let packageToolDocs = [];
  if (hostPackageMode) {
    ({ services: hostServices } = buildPiHostServices({
      entrypoint: ctx.hostEntrypoint ?? "chat",
      conversationId: piConversationId,
      packageSurface,
      adapterDelegates,
      hostRegisteredToolNames: customTools
        .filter(Boolean)
        .map((t) => t?.name)
        .filter(Boolean),
      boundCanUseTool: turnBinding.canUseTool,
      emit: turnBinding.emit,
      getRequestId: turnBinding.getRequestId,
      getConversationId: turnBinding.getConversationId,
      log,
      manager: mcpManager,
      sandboxPolicy: piSandboxPolicy,
      mcpSurfaceDigest: ctx.mcpSurfaceDigest ?? null,
      agentsDir,
      additionalAgentsDirs,
      noUserAvailable:
        ctx.hostNoUserAvailable ??
        (ctx.options.sessionType === "cron" ||
          process.env.ORION_BOT_SESSION === "1"),
      // SPEC6-V1 — scalar policy context for the trusted-control-plane
      // branch (spawn_subagent / ask_user_question keep the retired
      // middleware's no-prompt semantics; Contract 3: scalars only, the
      // branded context never crosses).
      accessMode: accessProfile.accessMode,
      activeRules: runPolicyContext.activeRules,
      projectPath: runPolicyContext.projectPath,
      userAvailable: runPolicyContext.userAvailable,
    }));
    try {
      for (const server of hostServices.mcp.listServers()) {
        const defs = hostServices.mcp.listTools(server);
        if (!Array.isArray(defs)) continue;
        for (const def of defs) {
          packageToolDocs.push({
            name: `mcp__${server}__${def.name}`,
            description: def.description ?? "",
          });
        }
      }
    } catch (docsErr) {
      log(
        `[pi-session-host] package tool-doc enumeration failed (non-fatal): ${docsErr?.message}`,
      );
    }
    for (const delegate of [
      adapterDelegates?.spawnSubagent,
      adapterDelegates?.askUserQuestion,
    ]) {
      if (delegate) {
        packageToolDocs.push({
          name: delegate.name,
          description: delegate.description ?? "",
        });
      }
    }
  }

  // Spec 6 (B3/B4): background entrypoints (cron/autopilot) pass their OWN
  // assembled prompt — the chat assembly below is skipped wholesale. The
  // FUNCTION form (autopilot) receives the host-built tool docs so its
  // prompt keeps documenting the live tool surface.
  const hasPromptOverride =
    (typeof ctx.systemPromptOverride === "string" &&
      ctx.systemPromptOverride.length > 0) ||
    typeof ctx.systemPromptOverride === "function";

  // Build Orion system prompt for Pi (engine: 'pi' skips Claude-only docs).
  let personality = hasPromptOverride
    ? ""
    : loadFullSystemPrompt(promptsDir, { engine: "pi" });

  // Phase 5b: proxy-translation reminder.
  if (proxyInternalMcp) {
    try {
      const reminderPath = join(
        promptsDir,
        "system-reminders",
        "pi-mcp-proxy-translation.md",
      );
      const reminderBody = readFileSync(reminderPath, "utf8");
      personality = `${personality}\n\n${reminderBody}`;
    } catch (err) {
      log(
        `[pi-agent] pi-mcp-proxy-translation reminder unavailable (non-fatal): ${err?.message}`,
      );
    }
  }

  // VAL-A5 (Pi path): resolve the top-level agent body via the shared helper.
  let piAgentBody = null;
  if (ctx.options.agentSlug) {
    const emitPiBindResult = (resolved, sourceLayer, reason) =>
      piEmit({
        type: "agentBindResult",
        id: ctx.id,
        agentSlug: ctx.options.agentSlug,
        resolved,
        sourceLayer: sourceLayer ?? null,
        reason: reason ?? null,
      });
    try {
      const piVaultAgentsDir = process.env.ORION_VAULT_ROOT
        ? join(process.env.ORION_VAULT_ROOT, "agents")
        : null;
      const piVaultDir =
        piVaultAgentsDir && fsExistsSync(piVaultAgentsDir)
          ? piVaultAgentsDir
          : null;
      const piVaultNote = !piVaultAgentsDir
        ? "vault layer unavailable (ORION_VAULT_ROOT unset)"
        : !piVaultDir
          ? `vault agents dir missing (${piVaultAgentsDir})`
          : "not found in vault layer";
      const piPluginDir = pluginAgentsStagingDir(process.env.ORION_APP_DATA_DIR);
      const piResolved = resolveTopLevelAgentBody(ctx.options.agentSlug, {
        builtinDir: agentsDir,
        pluginDir: piPluginDir && fsExistsSync(piPluginDir) ? piPluginDir : null,
        vaultDir: piVaultDir,
      });
      if (piResolved && piResolved.body) {
        piAgentBody = piResolved.body;
        log(
          `[VAL-A5][pi] Bound conversation to agent '${piResolved.slug}' (layer=${piResolved.sourceLayer}, soul+memory~${piResolved.soulMemoryTokens} tokens)`,
        );
        emitPiBindResult(true, piResolved.sourceLayer, null);
      } else if (piResolved) {
        log(
          `[VAL-A5][pi] WARN: agentSlug '${ctx.options.agentSlug}' resolved (layer=${piResolved.sourceLayer}) but its body is empty; using default system prompt`,
        );
        emitPiBindResult(
          false,
          piResolved.sourceLayer,
          "agent body is empty/whitespace",
        );
      } else {
        log(
          `[VAL-A5][pi] WARN: agentSlug '${ctx.options.agentSlug}' did not resolve (${piVaultNote}); using default system prompt`,
        );
        emitPiBindResult(false, null, `not found in builtin layer; ${piVaultNote}`);
      }
    } catch (err) {
      log(
        `[VAL-A5][pi] WARN: failed to resolve agentSlug '${ctx.options.agentSlug}': ${err?.message}; using default`,
      );
      emitPiBindResult(false, null, `resolution failed: ${err?.message}`);
    }
  }

  // Project-switch adoption remains the highest-priority seed. Durable
  // legacy turns are the authoritative first Pi seed and must be rendered
  // before a structured summary can replace them. Nonlegacy sessions retain
  // the existing structured-first ordering.
  let crossEngineContext = projectSwitchSeedPayload;

  if (
    !projectSwitchSeedPayload &&
    durableLegacySeed &&
    conversationHistory?.length > 0
  ) {
    const { buildCrossEngineContext } = await import("./pi-session-manager.mjs");
    // Fresh-session seed: the wider recovery budget, newest messages kept.
    crossEngineContext =
      buildCrossEngineContext(conversationHistory, { recoverySeed: true }) ||
      null;
  }

  const continuityRoot =
    typeof deps?.getContinuityRoot === "function"
      ? deps.getContinuityRoot()
      : null;
  if (
    !projectSwitchSeedPayload &&
    !durableLegacySeed &&
    continuityRoot &&
    piConversationId
  ) {
    try {
      const { loadContinuity } = await import("../continuity/store.mjs");
      const { formatContinuityPrompt, isEmptyContinuity } = await import(
        "../continuity/formatter.mjs"
      );
      const record = await loadContinuity(continuityRoot, piConversationId);
      if (record && !isEmptyContinuity(record)) {
        const rendered = formatContinuityPrompt(record, {
          mode: "pi-cross-engine",
        });
        if (rendered && rendered.trim().length > 0) {
          crossEngineContext = rendered;
          log("[pi][cross-engine] Using structured continuity");
        }
      }
    } catch (err) {
      log(
        `[pi][cross-engine] Structured continuity load failed (falling back): ${err?.message || err}`,
      );
    }
  }

  // Legacy fallback: turn-array formatting (pre-IMPL-006 behavior preserved).
  if (!projectSwitchSeedPayload && !crossEngineContext && conversationHistory?.length > 0) {
    const { buildCrossEngineContext } = await import("./pi-session-manager.mjs");
    // Fresh-session seed: the wider recovery budget, newest messages kept.
    crossEngineContext =
      buildCrossEngineContext(conversationHistory, { recoverySeed: true }) ||
      null;
  }

  const customToolDocs = [
    ...effectiveCustomTools.map((t) => ({
      name: t.name ?? "<unnamed>",
      description: t.description ?? "",
    })),
    // Spec 6 (A5): package-registered tools stay documented in the prompt —
    // the doc SET matches the pre-cutover composition (order may differ; the
    // system-prompt DIGEST is unaffected — it canonicalizes docs to []).
    ...packageToolDocs,
  ];
  // T2 (WFS-pi-auto-memory-parity-2026-05-03): auto-memory directory.
  const _userProjectDirForMemory = ctx.options.projectPath || null;
  const _vaultRootForMemory = process.env.ORION_VAULT_ROOT || null;
  const memoryDir = _userProjectDirForMemory
    ? join(_userProjectDirForMemory, ".orion", "memory")
    : (_vaultRootForMemory
        ? join(_vaultRootForMemory, ".orion", "memory")
        : null);
  // Phase 3a (MEM-01): per-agent accumulation-memory section.
  const piAgentMemorySection = buildAgentMemorySection({
    vaultRoot: _vaultRootForMemory,
    agentSlug: ctx.options.agentSlug || null,
  });
  // Design-system adoption: SHARED resolver (byte-identical across engines).
  const piDesignSystemSection = resolveDesignSystemSectionForQuery({
    vaultRoot: ctx.orionHome,
    projectPath: ctx.options.projectPath || null,
  });
  const piDesignTemplateSection = resolveDesignTemplateSectionForQuery({
    prompt: ctx.command?.prompt || "",
  });
  // Settings → Account display_name → "## User" section (parity w/ Claude).
  const piUserIdentitySection = hasPromptOverride
    ? null
    : buildUserIdentitySection(readDisplayNameLive());
  const orionSystemPrompt = hasPromptOverride
    ? typeof ctx.systemPromptOverride === "function"
      ? ctx.systemPromptOverride({ customToolDocs, mcpToolDefs })
      : ctx.systemPromptOverride
    : buildOrionSystemPrompt({
    personality,
    systemToolsProse: loadToolsDoc(promptsDir, { engine: "pi" }),
    agentCatalog: null, // IMPL-1: deferred to runtime tools (agents_list, agent_info)
    webServers: ctx.webServersEnabled,
    agentBody: piAgentBody,
    hasInternalProxy: proxyInternalMcp,
    internalToolCatalog: proxyInternalMcp ? mcpToolDefs : undefined,
    mcpProxyEnvelope: proxyInternalMcp,
    vaultRoot: ctx.orionHome,
    customToolDocs,
    crossEngineContext,
    memoryDir,
    connectorPrompt: pluginContribs.connectorPrompt,
    agentMemorySection: piAgentMemorySection,
    designSystemSection: piDesignSystemSection,
    designTemplateSection: piDesignTemplateSection,
    userIdentitySection: piUserIdentitySection,
  });

  // Spec 6 (A5): load the runtime package with the frozen per-query context
  // bound (the ONLY sanctioned loader.reload() route — mutex + cross-graph
  // slot). The extension registers all adapters during the load; the sink
  // captures the guard-wrapped defs for the assert + children.
  let runtimePackage = null;
  if (hostPackageMode && hostServices) {
    const { buildOrionRuntimeLoader, loadOrionRuntimePackage } = await import(
      "./orion-runtime-package.mjs"
    );
    const { loadHooksConfig } = await import("./pi-hook-adapter.mjs");
    // M9 — hooks are built HOST-side and ride the frozen context; the
    // package extension is the single hook home (pi-session skips its
    // inline factory when runtimePackage is threaded). hookProfile 'none'
    // suppresses hooks in BOTH homes.
    const hooksConfig =
      (ctx.hostProfiles?.hookProfile ?? "standard") === "none"
        ? {}
        : loadHooksConfig(undefined, { log });
    const hookOptions = {
      log,
      conversationId: piConversationId,
      requestId: ctx.id,
    };
    const vaultRootEnv = process.env.ORION_VAULT_ROOT || undefined;
    const { loader, settingsManager } = buildOrionRuntimeLoader({
      cwd: runPolicyContext.executionCwd,
      additionalSkillPaths: skillsPaths,
      vaultRoot: vaultRootEnv,
      systemPromptOverride: () => orionSystemPrompt || undefined,
      agentsFilesOverride: () => ({
        agentsFiles: loadContextFilesForDigest(
          ctx.effectiveCwd,
          vaultRootEnv ?? null,
        ),
      }),
    });
    const registrationReceipt = [];
    const registeredToolDefs = [];
    await loadOrionRuntimePackage(loader, {
      hooksConfig,
      hookOptions,
      services: hostServices,
      registrationReceipt,
      registeredToolDefs,
    });
    // Children inherit the package tools (guard-wrapped — single-gate M8
    // semantics) alongside the middleware-wrapped residue.
    if (registeredToolDefs.length > 0 && toolsRef?.current) {
      toolsRef.current = [...toolsRef.current, ...registeredToolDefs];
    }
    runtimePackage = {
      loader,
      settingsManager,
      extensionToolDefs: registeredToolDefs,
      registrationReceipt,
    };
    log(
      `[pi-session-host] runtime package loaded: ${registrationReceipt.length} adapter(s), ${registeredToolDefs.length} package tool(s)`,
    );
  }

  // TASK-003 (F1): resolve multimodal attachments before dispatch.
  const freshAttachments = resolvePiAttachments(ctx, piEmit);
  if (!freshAttachments.proceed) {
    if (mcpManager) {
      mcpManager
        .closeAll()
        .catch((err) =>
          log(`[pi-agent] MCP cleanup error (fresh, backstop): ${err?.message}`),
        );
    }
    return null;
  }

  const { runPiAgentQuery } = await import("./pi-query-lifecycle.mjs");
  const releaseTurnBinding = activatePiTurnBinding(turnBinding);
  try {
    return await runPiAgentQuery({
      // Spec 7 (D3/M16): fresh-turn trace context ('evicted' when the
      // invalidation machinery named a reason this turn).
      traceContext: buildPiTraceContext(ctx, fingerprints, "fresh"),
      route: ctx.route,
      prompt: ctx.command.prompt || "",
      images: freshAttachments.images,
      orionSystemPrompt,
      skillsPaths,
      vaultRoot: ctx.orionHome,
      emit: turnBinding.emit,
      id: ctx.id,
      options: ctx.options,
      startTime: ctx.startTime,
      setActiveQuery: deps.setActiveQuery,
      deleteActiveQuery: deps.deleteActiveQuery,
      generateTitle: deps.generateTitle,
      checkBalanceWarning: deps.checkBalanceWarning,
      getTurnCount: deps.getTurnCount,
      getAndIncrementTurn: deps.getAndIncrementTurn,
      langfuseDeps: {
        enabled: ctx.langfuseEnabled,
        startObservation: ctx.startObs,
      },
      customTools: effectiveCustomTools,
      cwd: ctx.effectiveCwd,
      conversationId: piConversationId,
      // Spec 6 (B3): cron persistent-mode continuity rides an explicit
      // override (on-disk SessionManager resume); chat keeps the
      // sessionId-derived value.
      isContinue: ctx.isContinue ?? !!ctx.options.sessionId,
      conversationHistory,
      // Spec 5 (M14/M15b): host-owned cache callbacks — pi-session offers
      // the fresh session back via noteFreshSession; only cacheable
      // entrypoints (interactive chat) get non-null hooks. The Step-4
      // fingerprints are merged into the cached metadata at write time.
      cacheHooks: buildHostCacheHooks(piConversationId, ctx, fingerprints),
      // Spec 6 (A5): the pre-loaded package handle — pi-session skips its
      // inline loader + hook factory and extends the registration assert.
      runtimePackage,
      runtimeSessionIdOverride:
        ctx.hostProjectSwitchAdoptedRuntimeSessionId ?? null,
      projectSwitchPreflightResult:
        ctx.hostProjectSwitchPreflightResult ?? null,
      projectSwitchPromptResolved:
        ctx.hostProjectSwitchPromptResolved ?? null,
      projectSwitchReleaseBeforeAcceptance:
        ctx.hostProjectSwitchReleaseBeforeAcceptance ?? null,
      projectSwitchCanonicalTransition:
        ctx.hostProjectSwitchCanonicalTransition ?? null,
      capabilities: ctx.options.capabilities,
      toolMiddleware,
      sessionRef,
      memoryBridge,
      memoryInvoke: memoryInvoke ? turnBinding.invokeMemory : null,
      canUseTool: turnBinding.canUseTool,
      turnBinding,
      sessionType: ctx.options.sessionType,
      sandboxPolicyOverride: ctx.options.capabilities?.pi_sandbox,
      sandboxEnabled:
        ctx.options.capabilities?.pi_sandbox?.enabled !== false,
      accessMode: accessProfile.accessMode,
      securityProfileRevision: accessProfile.securityProfileRevision,
      securityFingerprint: accessProfile.securityFingerprint,
      runPolicyContext,
      ...childCliCommandLists,
      paraTaskId: ctx.options.paraTaskId,
      agentId: ctx.options.agentId,
      runSource: ctx.options.runSource,
      preCreatedTaskRunId: ctx.options.preCreatedTaskRunId,
      // Spec 6 (B3, M20): the lifecycle is the SINGLE per-turn reporter —
      // per-entrypoint billing prefix rides the ctx (cron: 'cron-pi').
      usageReportPrefix: ctx.usageReportPrefix ?? null,
      getContinuityRoot: deps.getContinuityRoot,
    });
  } finally {
    try {
      // P2.2 (G5): hand the manager (or its absence) to the live-session cache.
      if (ctx.options.sessionType !== "cron") {
        try {
          attachManager(piConversationId, mcpManager, {
            hadExternalServers: !!mcpManager,
          });
        } catch (attachErr) {
          log(`[pi-agent] attachManager failed (non-fatal): ${attachErr?.message}`);
        }
      }
      // D5 — per-turn transport close always runs, even on throw.
      if (mcpManager) {
        try {
          await mcpManager.closeAll();
        } catch (err) {
          log(`[pi-agent] MCP cleanup error: ${err?.message}`);
        }
      }
    } finally {
      releaseTurnBinding();
    }
  }
}

/**
 * runPiSession — the single Pi session entrypoint (mega-plan L806-821).
 *
 * Authority-first: missing/untrusted authority rejects BEFORE model
 * resolution, tool creation, or any cache read (mega-plan L840/L878).
 *
 * @param {{
 *   entrypoint: 'chat'|'cron'|'autopilot'|'subagent'|'ccw',
 *   command: object,
 *   route: object,
 *   runPolicyContext: object,
 *   cwd: string,
 *   sessionType?: string,
 *   userAvailable?: boolean,
 *   conversationHistory?: Array<object>|null,
 *   legacyHistoryResolution?: object|null,
 *   toolProfile?: 'standard'|'none',
 *   packageProfile?: 'standard'|'none',
 *   hookProfile?: 'standard'|'none',
 *   abortSignal?: AbortSignal,
 *   deps: {
 *     ctx: object,           // legacy RunPiEngineCtx (Orion-specific inputs)
 *     perms: { boundCanUseTool: Function, runPolicyContext: object },
 *     engine: object,        // setActiveQuery/deleteActiveQuery/... deps
 *     piEmit?: (event: object) => void,
 *   },
 * }} input
 * @returns {Promise<unknown>}
 */
export async function runPiSession(input) {
  const {
    command,
    route,
    runPolicyContext,
    cwd,
    sessionType,
    toolProfile = "standard",
    packageProfile = "standard",
    hookProfile = "standard",
    deps = {},
  } = input || {};

  // Authority FIRST — before model resolution, tool creation, or cache reads.
  const trusted = assertTrustedRunPolicyContext(runPolicyContext);

  // Behavior-preservation: when the first-class fields agree with the legacy
  // ctx (the adapter always passes the same objects), keep the legacy ctx
  // IDENTITY so downstream by-reference contracts (options bag, Sets) are
  // untouched. A divergent input builds a shallow override copy.
  const legacy = deps.ctx || {};
  const unchanged =
    (command === undefined || command === legacy.command) &&
    (route === undefined || route === legacy.route) &&
    (cwd === undefined || cwd === legacy.effectiveCwd) &&
    trusted === legacy.runPolicyContext &&
    (sessionType === undefined || sessionType === legacy.options?.sessionType);
  const ctx = unchanged
    ? legacy
    : {
        ...legacy,
        command: command ?? legacy.command,
        route: route ?? legacy.route,
        effectiveCwd: cwd ?? legacy.effectiveCwd,
        runPolicyContext: trusted,
        options: {
          ...(legacy.options || {}),
          ...(sessionType !== undefined ? { sessionType } : {}),
        },
      };
  const perms = deps.perms;
  const engineDeps = deps.engine || {};
  const piEmit =
    deps.piEmit ?? createPiEmit(engineDeps.trackModelSwitch ?? (() => {}));

  // Profiles (M8): recorded on ctx so they enter the execution fingerprint.
  ctx.hostProfiles = { toolProfile, packageProfile, hookProfile };
  // Spec 6: the entrypoint is recorded on ctx for the services surface (OQ3
  // background spawn gate) + diagnostics. NOT a fingerprint input — the same
  // conversation may be re-entered by different entrypoints without eviction
  // (brief M2a).
  if (typeof input?.entrypoint !== "string" || input.entrypoint.length === 0) {
    throw new PiPackageContextError(
      "runPiSession requires explicit in-process entrypoint provenance",
    );
  }
  ctx.hostEntrypoint = input.entrypoint;
  if (!PI_SESSION_ENTRYPOINTS.has(ctx.hostEntrypoint)) {
    throw new PiPackageContextError(
      `runPiSession: unsupported in-process entrypoint provenance "${ctx.hostEntrypoint}"`,
    );
  }
  ctx.hostLegacyHistoryEligible = ctx.hostEntrypoint === "chat";
  // Spec 7 (B2/M5a): input.conversationHistory is LIVE — when provided (the
  // legacy-session bridge's transcript seeding), it REPLACES the host's
  // local cross-engine computation and flows down the existing preamble
  // path (buildCrossEngineContext — same rendering, same caps, no new
  // Pi-SDK surface).
  ctx.hostConversationHistory = Array.isArray(input?.conversationHistory)
    ? input.conversationHistory
    : null;
  ctx.hostLegacyHistoryResolution = isDurableLegacyHistoryResolution(
    input?.legacyHistoryResolution,
  )
    ? input.legacyHistoryResolution
    : null;
  ctx.hostProjectSwitchSeedPayload = null;
  ctx.hostProjectSwitchPreflightResult = null;
  ctx.hostProjectSwitchPromptResolved = null;
  ctx.hostProjectSwitchReleaseBeforeAcceptance = null;
  ctx.hostProjectSwitchCanonicalTransition = null;
  ctx.hostProjectSwitchAdoptedRuntimeSessionId = null;
  // M2c — `userAvailable` is the AUTHORITATIVE source of noUserAvailable.
  // Undefined keeps the legacy fresh-path derivation (sessionType cron /
  // bot child) for back-compat; the equality is asserted in tests.
  ctx.hostNoUserAvailable =
    input?.userAvailable === undefined
      ? ctx.options?.sessionType === "cron" ||
        process.env.ORION_BOT_SESSION === "1"
      : input.userAvailable !== true;

  const piConversationId = ctx.options?.conversationId || ctx.id;

  // M23 — conversation-id namespace invariant (ENFORCED, not conventional):
  // background entrypoints own the `cron_`/`autopilot_` prefixes; a chat
  // turn must never collide into them (and vice versa) or two entrypoints
  // could silently share cache/lock identity.
  const backgroundIdPattern = /^(cron|autopilot)_/;
  const subagentIdPattern = /^subagent_/;
  if (ctx.hostEntrypoint === "cron" || ctx.hostEntrypoint === "autopilot") {
    if (!backgroundIdPattern.test(piConversationId)) {
      throw new PiPackageContextError(
        `runPiSession: ${ctx.hostEntrypoint} entrypoint requires a namespaced conversation id (cron_*/autopilot_*), got "${piConversationId}"`,
      );
    }
  } else if (ctx.hostEntrypoint === "subagent") {
    // Spec 7 (A3/M17): children own the `subagent_` prefix — unique per
    // child toolId, never colliding with chat/cron ids; the per-conversation
    // lock namespacing then gives per-child locks.
    if (!subagentIdPattern.test(piConversationId)) {
      throw new PiPackageContextError(
        `runPiSession: subagent entrypoint requires a subagent_-namespaced conversation id, got "${piConversationId}"`,
      );
    }
    if (ctx.options?.sessionType !== "subagent") {
      throw new PiPackageContextError(
        `runPiSession: subagent entrypoint requires sessionType 'subagent', got "${ctx.options?.sessionType}"`,
      );
    }
  } else if (backgroundIdPattern.test(piConversationId)) {
    throw new PiPackageContextError(
      `runPiSession: ${ctx.hostEntrypoint} entrypoint must not use a background-namespaced conversation id ("${piConversationId}")`,
    );
  } else if (subagentIdPattern.test(piConversationId)) {
    throw new PiPackageContextError(
      `runPiSession: ${ctx.hostEntrypoint} entrypoint must not use a subagent-namespaced conversation id ("${piConversationId}")`,
    );
  }
  if (
    ctx.options?.sessionType === "subagent" &&
    ctx.hostEntrypoint !== "subagent"
  ) {
    throw new PiPackageContextError(
      `runPiSession: sessionType 'subagent' requires the subagent entrypoint, got "${ctx.hostEntrypoint}"`,
    );
  }

  // F1/M10 — switch_model support: intercept modelChange (source !==
  // 'initial') to record the LIVE model as a diagnostic-only field on the
  // cached entry. Stored fingerprint components are NEVER rewritten — the
  // composer's route stays the identity, so same-composer turns reuse (the
  // switch persists on the live session) and composer-driven changes evict.
  const hostEmit = (event) => {
    if (event?.type === "modelChange" && event.source !== "initial") {
      try {
        noteModelSwitch(piConversationId, event.provider, event.modelId);
      } catch (err) {
        log(`[pi-session-host] noteModelSwitch failed (non-fatal): ${err?.message}`);
      }
    }
    piEmit(event);
  };

  // M2b — abortSignal: the host wraps the setActiveQuery dep to capture the
  // lifecycle's cancel handle ({close: () => controller.abort()}) and closes
  // it on abort; the listener is removed on settle. This is the SAME seam
  // cron/autopilot use today via their own controllers.
  const abortSignal = input?.abortSignal;
  let engineDepsEffective = engineDeps;
  let removeAbortListener = () => {};
  if (abortSignal && typeof abortSignal.addEventListener === "function") {
    let activeHandle = null;
    const onAbort = () => {
      try {
        activeHandle?.close?.();
      } catch (abortErr) {
        log(`[pi-session-host] abort close failed (non-fatal): ${abortErr?.message}`);
      }
    };
    engineDepsEffective = {
      ...engineDeps,
      setActiveQuery: (id, q) => {
        activeHandle = q;
        engineDeps.setActiveQuery?.(id, q);
        // BR-2a: an abort that fired DURING the construction window (before
        // registration) consumed the once-listener with a null handle —
        // close the moment the handle registers. This restores origin/main's
        // in-callsite `if (signal.aborted) activeClose()` guard (cron
        // executor / autopilot dispatcher).
        if (abortSignal.aborted) onAbort();
      },
      deleteActiveQuery: (id) => {
        activeHandle = null;
        engineDeps.deleteActiveQuery?.(id);
      },
    };
    if (abortSignal.aborted) {
      onAbort();
    } else {
      abortSignal.addEventListener("abort", onAbort, { once: true });
      removeAbortListener = () => {
        try {
          abortSignal.removeEventListener("abort", onAbort);
        } catch {
          /* listener already removed */
        }
      };
    }
  }

  // BR-2b: already-aborted BEFORE any dispatch — typed cancelled result,
  // no construction, no lifecycle dispatch, no billing row. Origin/main's
  // cron branch passed the signal straight into piAgentQuery (pre-aborted
  // resolves immediately); the host preserves that fail-fast. Later aborts
  // in the construction window are covered by the BR-2a registration guard.
  if (abortSignal?.aborted) {
    log(
      `[pi-session-host] runPiSession: signal already aborted — skipping dispatch (${piConversationId})`,
    );
    return {
      engine: "pi-agent",
      provider: ctx.route?.provider ?? null,
      modelId: ctx.route?.modelId ?? null,
      text: "",
      thinking: "",
      cancelled: true,
      piStopReason: "aborted",
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    };
  }

  // M23 — HOST-NAMESPACED per-conversation turn lock, EVERY entrypoint.
  // Two entrypoints targeting the same piConversationId serialize here
  // regardless of origin. The handler's raw-key lock stays ABOVE this
  // (turn-level chat serialization, also covers the Claude path) — the
  // namespaced key cannot deadlock against it.
  const releaseHostLock = await acquireConversationLock(`pi:${piConversationId}`);
  const mediaCredsLease = registerTurnMediaCredsGetter(
    piConversationId,
    () => ctx.mediaCredsPath ?? null,
  );
  try {
    if (
      ctx.hostEntrypoint === "chat" &&
      process.env.ORION_APP_DATA_DIR &&
      /^[1-9]\d*$/.test(process.env.ORION_PROCESS_GENERATION ?? "")
    ) {
      const receipt = await consumePiProjectSwitchPreparedReceipt({
        conversationId: piConversationId,
        incomingRuntimeSessionId: ctx.options?.runtimeSessionId ?? null,
        effectiveCwd: ctx.effectiveCwd ?? cwd ?? null,
      });
      if (receipt.status === "seed") {
        ctx.hostProjectSwitchSeedPayload = receipt.seedPayload;
      }
      if (receipt.status === "seed" || receipt.status === "resume") {
        ctx.hostProjectSwitchPreflightResult =
          receipt.preflightResult ?? null;
        ctx.hostProjectSwitchPromptResolved =
          receipt.promptResolved ?? null;
        ctx.hostProjectSwitchReleaseBeforeAcceptance =
          receipt.releaseBeforeAcceptance ?? null;
        ctx.hostProjectSwitchCanonicalTransition =
          receipt.canonicalTransition ?? null;
        ctx.hostProjectSwitchAdoptedRuntimeSessionId =
          receipt.adoptedRuntimeSessionId;
      }
    }

    // Spec 7 (A3/M1): subagent children never touch the live-session cache —
    // no M19 wait, no cached-path read, no attach. Fresh-through-host only.
    const isSubagentSession = ctx.options?.sessionType === "subagent";

    // M19 — per-conversation construction serialization: adopt the cache's
    // existing markSessionCreating/getOrWaitForSession primitives. A failed
    // prior construction must never wedge this turn.
    if (!isSubagentSession) {
      try {
        await getOrWaitForSession(piConversationId);
      } catch {
        /* prior construction failed — proceed to build fresh */
      }
    }

    const cachedResult = isSubagentSession
      ? null
      : await runPiEngineCached(ctx, perms, engineDepsEffective, hostEmit);
    if (cachedResult !== null) {
      return cachedResult.result;
    }

    if (isSubagentSession) {
      // Subagent children (M1): direct fresh dispatch — no markSessionCreating,
      // no pending-map adoption, no getSession — the cache module is never
      // touched for a child id.
      return await runPiEngineFresh(ctx, perms, engineDepsEffective, hostEmit);
    }

    const creation = markSessionCreating(piConversationId);
    // Adopt the pending promise so a construction failure can never surface
    // as an unhandled rejection out of the cache's pending map.
    try {
      const pendingAdoption = getOrWaitForSession(piConversationId);
      if (pendingAdoption?.catch) pendingAdoption.catch(() => {});
    } catch {
      /* adoption is best-effort */
    }
    try {
      const result = await runPiEngineFresh(
        ctx,
        perms,
        engineDepsEffective,
        hostEmit,
      );
      creation.resolve(getSession(piConversationId) ?? null);
      return result;
    } catch (err) {
      creation.reject(err);
      throw err;
    } finally {
      // F5 (SPEC5-BEH-3): the settled pending entry must not linger in the
      // map — a retained REJECTED promise would poison later waiters and
      // leak. In-flight waiters already hold the promise reference;
      // settlement above reached them before this cleanup.
      clearPendingCreation(piConversationId);
    }
  } catch (err) {
    try {
      ctx.hostProjectSwitchReleaseBeforeAcceptance?.("pi_session_host_error");
    } catch (releaseErr) {
      log(
        `[pi-session-host] project-switch release failed during host error unwind (non-fatal): ${releaseErr?.message}`,
      );
    }
    throw err;
  } finally {
    removeAbortListener();
    unregisterTurnMediaCredsGetter(piConversationId, mediaCredsLease);
    releaseHostLock();
    // SPEC6-V2 (M11b settle leg): never-cached sessions (cron/autopilot/
    // utility — the null-cacheHooks class) must not leave lifecycle
    // handlers behind. Autopilot conversationIds are unique per dispatch —
    // without this, every dispatch leaks one handler set PERMANENTLY that
    // keeps executing on all later terminal events. Cacheable (chat)
    // sessions keep their handlers across settle — released on eviction
    // (evictPiSession / evictOnError / removeAllPiSessions / the
    // construction-time replace). Gate is the cacheability PREDICATE, not a
    // cache read.
    try {
      if (!isHostCacheableSession(ctx)) {
        releasePiHostLifecycleHandlers(piConversationId);
      } else if (!getSession(piConversationId)) {
        // Spec 7 (C3/M13): construction-scoped release for the CACHEABLE
        // class — a chat construction that registered handlers (package
        // load) but never reached a successful cache store (throw before
        // noteFreshSession, no evictOnError target) must not leak one
        // handler set per abandoned conversation. Deterministic — no TTL
        // clock; a LIVE cached entry keeps its handlers (released on
        // eviction), and eviction's own release makes this idempotent.
        releasePiHostLifecycleHandlers(piConversationId);
      }
    } catch (settleErr) {
      log(
        `[pi-session-host] settle handler release failed (non-fatal): ${settleErr?.message}`,
      );
    }
  }
}

/**
 * runPiCompletion — utility completion wrapper (M20, mega-plan L823-838).
 *
 * Derivations (fixed, not caller-controllable): command 'complete',
 * sessionType 'utility', userAvailable false, toolProfile/packageProfile/
 * hookProfile all 'none'. Dispatches through piAgentQuery DIRECTLY —
 * never pi-query-lifecycle — so no task-run rows, no terminal lifecycle
 * events, and no hook extension can recurse (evaluator-hook rationale).
 * Never cached: no conversationId is passed, so the session is disposed at
 * query end.
 *
 * Ships consumer-less in Spec 5; Task 9 / adaptation 7 migrate the
 * background/utility completion callers in Spec 6.
 *
 * @param {{
 *   prompt: string,
 *   route: object,
 *   runPolicyContext: object,
 *   cwd?: string,
 *   abortSignal?: AbortSignal,
 *   deps?: { requestId?: string, emit?: Function, effort?: string, log?: Function,
 *            systemPrompt?: string },  // Spec 6 (C2): optional system prompt
 * }} input
 * @returns {Promise<unknown>}
 */
export async function runPiCompletion(input) {
  const { prompt, route, runPolicyContext, cwd, abortSignal, deps = {} } =
    input || {};

  // Authority FIRST (same bar as runPiSession).
  const trusted = assertTrustedRunPolicyContext(runPolicyContext);

  const { piAgentQuery } = await import("./pi-session.mjs");
  return piAgentQuery({
    route,
    prompt: prompt ?? "",
    // Spec 6 (C2): utility callers with a fixed system prompt
    // (task-prompt-generator) thread it here; absent keeps today's empty
    // system prompt.
    ...(typeof deps.systemPrompt === "string" && deps.systemPrompt.length > 0
      ? { orionSystemPrompt: deps.systemPrompt }
      : {}),
    emit: typeof deps.emit === "function" ? deps.emit : () => {},
    requestId: deps.requestId || `pi-completion-${Date.now()}`,
    cwd: cwd || trusted.executionCwd,
    effort: deps.effort,
    abortSignal,
    // Utility surface: no agent tools, no middleware, no hook extension,
    // never cached (no conversationId).
    customTools: [],
    toolMiddleware: [],
    sessionType: "utility",
    toolProfile: "none",
    hookProfile: "none",
    // Brief M1 packageProfile:'none' — piAgentQuery has no packageProfile
    // param (M13 added `runtimePackage` instead); the explicit null IS the
    // 'none' marker: no package handle ⇒ no package load, no adapter
    // registration, no hook extension from the package home (GATE-4).
    runtimePackage: null,
    runPolicyContext: trusted,
    accessMode: trusted.accessMode,
    securityProfileRevision: trusted.securityRevision,
  });
}
