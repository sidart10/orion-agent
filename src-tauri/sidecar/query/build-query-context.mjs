/**
 * buildQueryContext (Phoenix Helper 1) — per-query context assembly for
 * handleQueryInternal. Two functions for the split-span design (Phoenix
 * §3 "Split-span sequencing"):
 *
 *   buildQueryContext(command, options, deps) → QueryContext
 *     Runs BEFORE buildNeutralMcpCatalog. Resolves paths, mutates process.env,
 *     writes the per-query cli-config + media-creds JSON files, loads the
 *     CLI registry, sets the current request id, builds the session config
 *     dir and registers agent keywords for subagent display-name inference.
 *
 *   buildPostMcpContext(queryContext, mcp) → PostMcpContext
 *     Runs AFTER buildNeutralMcpCatalog. Resolves the active-sessions registry,
 *     parses the [1m] suffix off the model id, runs routeModel, and
 *     constructs the SubagentJsonlWriter. Must run after buildNeutralMcpCatalog
 *     because the wider flow has `internalServers` fully populated before
 *     buildPermissionContext binds its auto-trust list (Phoenix C3).
 *
 * Extracted from query/handler.mjs (WFS-handler-decompose Phase B / TASK-103,
 * plan §2 helper 1).
 *
 * Load-bearing branches preserved:
 *
 *   I1 — process.env mutations co-located. Four vars
 *        (ORION_SESSION_TYPE, ORION_ACTIVE_PROJECT_NAME, ORION_ONBOARDING_NAME,
 *        ORION_ONBOARDING_STEPS) are set inside this helper before the orchestrator
 *        dispatches the SDK call. They are inherited by PreToolUse hook
 *        subprocesses (Stop, SessionEnd, etc.) — Rust never reads them via
 *        std::env::var(). A refactor that returned a fresh env object instead
 *        of mutating process.env would silently break hook subprocesses.
 *        Additionally, ORION_CLI_CONFIG is set on process.env so subprocesses
 *        spawned during the query (Pi bash, subagent bash, etc.) inherit it
 *        synchronously — last-write-wins is acceptable for Orion's single-
 *        user / single-active-query shape.
 *
 *   I2 — ORION_APP_DATA_DIR throw propagates to the orchestrator's outer try.
 *        `if (!appDataDir) throw new Error(...)` fires inside this helper so
 *        the orchestrator's outer catch (handleEngineError) routes it as a
 *        generic error event. Do NOT catch internally; do NOT default
 *        silently to tmpdir()/homedir() — see docs/architecture/
 *        env-var-forwarding.md.
 *
 *   PT2 — Latent TDZ in cliConfigPath / mediaCredsPath FIXED. The orchestrator
 *        finally previously did `unlinkSync(cliConfigPath)` where the const
 *        was declared inside the inner try; an early throw at I2 hit
 *        ReferenceError TDZ which masked the original error. PT2 fix:
 *        `cliConfigPath` + `mediaCredsPath` are now properties of the
 *        returned QueryContext. Orchestrator uses optional chaining:
 *        `unlinkSync(queryContext?.cliConfigPath)` — early throw before
 *        helper returns leaves queryContext undefined; optional-chain
 *        is a no-op so the original error surfaces. DO NOT "clean up"
 *        the `?.` to direct access — that re-introduces the TDZ bug.
 *
 *   setCurrentRequestId(id) — preserved. Hook error routing in
 *        sdk-runner.mjs:265 reads this stash to attribute permission
 *        errors back to the correct request.
 *
 *   Agent keyword registration — preserved. The session agents dir scan
 *        + initAgentKeywords call populate the subagent-detection module's
 *        in-memory keyword set so display names render correctly on
 *        subsequent tool calls. Move this OUT of the helper and you break
 *        the subagent UI for the rest of the turn.
 *
 * @typedef {Object} BuildQueryContextDeps
 * @property {boolean} [langfuseEnabled]
 * @property {Function | null} [startObs]                  langfuse-helpers.mjs
 *                                                        startObservation
 * @property {Map<string, unknown>} [activeToolSpans]      langfuse trace cache
 * @property {object | null} [oauthSingleton]              MCP OAuth singleton
 *
 * @typedef {Object} QueryContext
 * @property {string} txnId                                R3 transaction ID
 * @property {boolean} langfuseEnabled
 * @property {Function | null} startObs
 * @property {Map<string, unknown>} activeToolSpans
 * @property {object | null} oauthSingleton
 * @property {string} orionDir                             Orion app source root
 * @property {string} orionHome                            User PARA workspace (~/Orion/)
 * @property {string | null} uvCacheDir
 * @property {string} appDataDir                           Required (throws on missing)
 * @property {string} runtimeDir                           {appDataDir}/runtime
 * @property {string | null} userProjectDir                options.projectPath
 * @property {string | undefined} vaultRoot                ORION_VAULT_ROOT env
 * @property {string} effectiveCwd                         userProjectDir || orionHome
 * @property {() => string} getProjectPath                 () => effectiveCwd thunk
 * @property {string} cliConfigPath                        Per-query JSON file (PT2)
 * @property {string} mediaCredsPath                       Per-query JSON file (PT2)
 * @property {string[]} registryCliSlugs                   Native CLI tool slugs
 * @property {Set<string>} disabledCliTools                Tools user disabled
 * @property {string} sessionConfigDir                     Symlinked agents/skills dir
 * @property {string} sessionAgentsDir                     For subagent-detection scan
 *
 * @typedef {Object} PostMcpContext
 * @property {object} activeSessionsRegistry               Singleton (no-op when off)
 * @property {string} registrySessionId                    conversationId || id
 * @property {string[]} nativeCliSlugs                     Enabled native CLI slugs
 * @property {string[]} enabledCliExclusions               Sandbox excludedCommands
 * @property {string} rawModel                             options.model || DEFAULT_MODEL
 * @property {boolean} wants1M                             rawModel.endsWith("[1m]")
 * @property {string} effectiveModel                       rawModel without [1m]
 * @property {object} route                                routeModel(effectiveModel) result
 * @property {object | null} subagentWriter                R2 JSONL writer (null if no convId)
 */

import { createRequire } from "node:module";
import { join } from "path";
import {
  mkdirSync,
  readFileSync as fsReadFileSync,
  readdirSync,
  writeFileSync,
} from "fs";

import { getOrionHome } from "../lib/paths.mjs";
import { log } from "../protocol/emit.mjs";
import { ensureRuntimeConfigDir } from "./session-config.mjs";
import { setCurrentRequestId } from "../permissions/context.mjs";
import { getRegistry as getActiveSessionsRegistry } from "../sessions/registry.mjs";
import { DEFAULT_MODEL } from "../config/constants.mjs";
import { routeModel } from "../engine/model-router.mjs";
import { isGeminiByok } from "../usage-reporter.mjs";
import { SubagentJsonlWriter } from "../subagent/jsonl-writer.mjs";
// P3-c: plugin agents are a 3rd reconcile-owned layer (builtin → plugin → vault).
import {
  generateTransactionId,
  maybeInjectTxnId,
} from "../engine/transaction-id.mjs";

const _require = createRequire(import.meta.url);

/**
 * Persist a transaction ID to session_index.transaction_id. Mirrors the
 * private updateSessionIndexTxnId previously inlined in handler.mjs (lifted
 * here so the helper is self-contained — handler no longer needs to re-export
 * it). WAL + busy_timeout PRAGMAs match the previous implementation. The
 * caller invokes this fire-and-forget and catches the rejection separately.
 *
 * @param {string} conversationId
 * @param {string} txnId
 */
async function updateSessionIndexTxnId(conversationId, txnId) {
  const dbPath = process.env.ORION_DB_PATH;
  if (!dbPath) throw new Error("ORION_DB_PATH not set");
  const { DatabaseSync } = _require("node:sqlite");
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA busy_timeout = 30000");
    const stmt = db.prepare(
      "UPDATE session_index SET transaction_id = ? WHERE conversation_id = ?",
    );
    stmt.run(txnId, conversationId);
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Helper 1, Span 1 — per-query context assembly that runs BEFORE
 * buildNeutralMcpCatalog. See file-level JSDoc for invariants.
 *
 * @param {{ id: string, prompt?: string, content_blocks?: unknown }} command
 * @param {Record<string, any>} options
 * @param {BuildQueryContextDeps} deps
 * @returns {Promise<QueryContext>}
 */
export async function buildQueryContext(command, options, deps) {
  const { id } = command;

  // R3: Generate transaction ID unconditionally (column always populated).
  // Injection into prompt is gated behind ORION_TXN_ID_INJECT (default: false).
  const txnId = generateTransactionId();
  if (options.conversationId) {
    updateSessionIndexTxnId(options.conversationId, txnId).catch((err) => {
      log(`[txn-id] Failed to persist transaction_id: ${err.message}`);
    });
  }
  if (command.prompt) {
    command.prompt = maybeInjectTxnId(
      command.prompt,
      txnId,
      command,
      process.env,
    );
  }

  // Auth token: Device UUID is set at sidecar spawn time (config.rs) and never changes.
  // No per-query mutation needed — the token never expires.

  // I1 — Phase 2.3: Forward session type and project name for capture-evaluator hook.
  // These env vars are inherited by hook subprocesses (Stop, SessionEnd, etc.).
  // Must also be in ORION_INTERNAL_ENV_VARS to prevent leakage to user Bash commands.
  process.env.ORION_SESSION_TYPE = options.sessionType || "ad-hoc";
  process.env.ORION_ACTIVE_PROJECT_NAME = options.activeProjectName || "";

  // I1 — Phase 5B: Forward onboarding context for para-context-hook.
  process.env.ORION_ONBOARDING_NAME = options.onboardingDisplayName || "";
  process.env.ORION_ONBOARDING_STEPS = options.onboardingCompletedSteps || "";

  const {
    langfuseEnabled = false,
    startObservation: startObs = null,
    activeToolSpans = new Map(),
    oauthSingleton = null,
  } = deps || {};

  // Project-Session Context Binding: split orionDir (config) from cwd (agent work)
  // orionDir = Orion app source (config, hooks, skills live here)
  // orionHome = user's PARA workspace (~/Orion/) — default for ad-hoc sessions
  const orionDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const orionHome = getOrionHome();
  // App data dir: where uv cache, python installs, and other runtime data live.
  // Prefer explicit ORION_APP_DATA_DIR (set by Rust config.rs) over deriving from UV_CACHE_DIR.
  // Must be in the sandbox allowlist so Bash commands (uv run, pip, etc.) can write there.
  const uvCacheDir = process.env.UV_CACHE_DIR;
  const appDataDir =
    process.env.ORION_APP_DATA_DIR ||
    (uvCacheDir ? join(uvCacheDir, "..") : null);
  if (!appDataDir) {
    // I2 — propagate to orchestrator's outer try; do NOT silently default.
    throw new Error(
      "ORION_APP_DATA_DIR not set — sidecar misconfigured. Rust always sets this env var; see docs/architecture/env-var-forwarding.md",
    );
  }
  const runtimeDir = join(appDataDir, "runtime");
  try {
    mkdirSync(runtimeDir, { recursive: true });
  } catch (err) {
    log(`[runtime-dir] Failed to create ${runtimeDir}: ${err.message}`);
  }
  const userProjectDir = options.projectPath || null;
  // Guard: effectiveCwd must be inside a vault, never bare ~/Orion/.
  // If ORION_VAULT_ROOT is set, orionHome already points to the vault.
  // If it falls back to ~/Orion/ (no vault), warn — the runtime would create files at root.
  const vaultRoot = process.env.ORION_VAULT_ROOT;
  if (!vaultRoot && !userProjectDir) {
    log(
      `[PROJECT-BIND] WARNING: No ORION_VAULT_ROOT and no projectPath — cwd will be bare ~/Orion/. Files created here are stray.`,
    );
  }
  const effectiveCwd = userProjectDir || orionHome;
  const getProjectPath = () => effectiveCwd;
  log(
    `[PROJECT-BIND] options.projectPath=${options.projectPath}, userProjectDir=${userProjectDir}, effectiveCwd=${effectiveCwd}, orionDir=${orionDir}`,
  );

  // PT2 — CLI config file: write runtime config to a temp file so the `orion` CLI
  // (running as a child of the Bash tool) can access DB paths and vault root.
  // Credentials (proxyUrl, deviceId) are intentionally excluded. Path is
  // returned in QueryContext so the orchestrator's outer finally can unlink it.
  const cliConfigPath = join(runtimeDir, `orion-cli-${id}.json`);
  try {
    writeFileSync(
      cliConfigPath,
      JSON.stringify({
        dbPath: process.env.ORION_DB_PATH || "",
        vaultRoot: process.env.ORION_VAULT_ROOT || "",
        firebaseUid: process.env.FIREBASE_UID || "",
        appDataDir: appDataDir || "",
        toolsDir: join(orionDir, "tools"),
        sidecarDir: orionDir,
        activeProjectDir: userProjectDir || null,
      }),
      { mode: 0o600 },
    );
    // I1 — IMPL-016 defense-in-depth: also set on sidecar process.env so any
    // child process spawned during this query (Pi bash, subagent bash, etc.)
    // inherits it without depending on shell-export timing. Safe for Orion's
    // single-user / single-active-query shape; last-write-wins acceptable
    // because each cliConfigPath JSON contains the same vault-scoped fields.
    process.env.ORION_CLI_CONFIG = cliConfigPath;
  } catch (err) {
    log(`[cli-config] Failed to write CLI config: ${err.message}`);
  }

  // Load CLI tool state from registry.json — single source of truth with Rust catalog.
  // P5.4 (G13): disabled tools are removed from excludedCommands, but that alone
  // does NOT block them — it only moves the command INSIDE sandbox-exec, where it
  // still auto-runs. The real refusal is the per-query deny derived from this set,
  // enforced by Pi's first-token deny in pi-sandbox/bash-wrapper.mjs.
  let disabledCliTools = new Set();
  let registryCliSlugs = [];
  if (appDataDir) {
    try {
      const registryPath = join(appDataDir, "tools", "registry.json");
      const registryData = JSON.parse(fsReadFileSync(registryPath, "utf8"));
      if (Array.isArray(registryData.disabledTools)) {
        disabledCliTools = new Set(registryData.disabledTools);
      }
      if (Array.isArray(registryData.tools)) {
        registryCliSlugs = registryData.tools.map((t) => t.slug);
      }
    } catch {
      // registry.json may not exist yet — defaults applied below
    }
  }

  // PT2 — Media credential file: written separately from CLI config so credentials
  // are not readable via `cat $ORION_CLI_CONFIG`. Python scripts read this
  // via ORION_CRED_FILE env var. (Phase 5 -- credential isolation)
  // Path is returned in QueryContext so the orchestrator can unlink it.
  const mediaCredsPath = join(runtimeDir, `orion-media-creds-${id}.json`);
  try {
    // BYOK: when the user has brought their own Google key, route media DIRECTLY
    // to Google with it (the media clients skip the Orion proxy when geminiByok
    // is set). The key must travel via this 0o600 file because GEMINI_API_KEY is
    // stripped from the CLI subprocess by the env-isolation hook. Only written
    // when BYOK is active, so the pooled-key path never persists a key here.
    const geminiByok = isGeminiByok();
    writeFileSync(
      mediaCredsPath,
      JSON.stringify({
        proxyUrl: process.env.ORION_PROXY_URL || "",
        deviceId: process.env.DEVICE_ID || "",
        firebaseUid: process.env.FIREBASE_UID || "",
        geminiByok,
        ...(geminiByok ? { geminiApiKey: process.env.GEMINI_API_KEY || "" } : {}),
      }),
      { mode: 0o600 },
    );
  } catch (err) {
    log(`[cli-config] Failed to write media creds: ${err.message}`);
  }

  // Best-effort request ID for hook error routing (sdk-runner.mjs:265)
  setCurrentRequestId(id);

  // Pi still needs a merged filesystem view for agent/skill discovery. Keep
  // it outside legacy sdk-sessions so fresh interactive turns never create a
  // legacy SDK-session artifact.
  const sessionConfigDir =
    appDataDir && options.conversationId
      ? ensureRuntimeConfigDir(appDataDir, options.conversationId, orionDir)
      : join(orionDir, "prompts");

  log(`Hooks: runtime settings + programmatic middleware available`);

  // Register known agent names for UI display inference (subagent detection).
  // Read the session agents dir (includes built-in + skill-internal + plugin + user agents).
  const sessionAgentsDir = join(sessionConfigDir, "agents");
  try {
    const fsAgentNames = readdirSync(sessionAgentsDir)
      .filter((f) => f.toLowerCase().endsWith(".md"))
      .map((f) => f.replace(/\.md$/i, ""));
    const { initAgentKeywords } = await import("../subagent/detection.mjs");
    initAgentKeywords(fsAgentNames);
    log(`Agents: ${fsAgentNames.length} filesystem`);
  } catch (err) {
    log(`[agents] WARN: Failed to scan agents dir: ${err.message}`);
  }

  return {
    txnId,
    langfuseEnabled,
    startObs,
    activeToolSpans,
    oauthSingleton,
    orionDir,
    orionHome,
    uvCacheDir,
    appDataDir,
    runtimeDir,
    userProjectDir,
    vaultRoot,
    effectiveCwd,
    getProjectPath,
    cliConfigPath,
    mediaCredsPath,
    registryCliSlugs,
    disabledCliTools,
    sessionConfigDir,
    sessionAgentsDir,
  };
}

/**
 * Helper 1, Span 2 — runs AFTER buildNeutralMcpCatalog because the orchestrator
 * needs `internalServers` fully populated before buildPermissionContext binds
 * its auto-trust list (Phoenix C3). This helper itself does not depend on
 * mcp.internalServers — it composes the active-sessions registry, the
 * native-CLI exclusions, model parsing/routing, and the SubagentJsonlWriter.
 *
 * Note: `activeSessionsRegistry` here is the SAME singleton instance returned
 * by `getActiveSessionsRegistry()`; multiple concurrent queries share it on
 * purpose (it's the Command Center peek surface). The `registrySessionId`
 * keys each query's entry distinctly.
 *
 * The signature takes the original `command` + `options` so we can resolve
 * `options.conversationId || id` for `registrySessionId` and read
 * `options.model` for model parsing. The queryContext fields we read
 * (registryCliSlugs / disabledCliTools) are forwarded as-is.
 *
 * @param {QueryContext} queryContext
 * @param {{
 *   internalServers: Set<string>,
 *   enabledCliExclusions: string[]
 * }} mcp
 * @param {{ id: string }} command
 * @param {Record<string, any>} options
 * @returns {PostMcpContext}
 */
export function buildPostMcpContext(queryContext, mcp, command, options) {
  // IMPL-005: Active-session registry — created here (before canUseTool)
  // so the permission wrapper below can flip state to 'blocked' while a
  // permission prompt is in flight. Singleton; no-op when feature flag is
  // off. The same instance is passed through iterCtx further down.
  const activeSessionsRegistry = getActiveSessionsRegistry();
  const registrySessionId = options?.conversationId || command?.id;

  // Native-CLI sandbox exclusions: enabledCliExclusions is computed inside
  // buildNeutralMcpCatalog (Helper 2) and forwarded here for any caller that
  // wants both registry slugs (raw, no `:*` suffix) and the sandbox-shaped
  // form in one bag.
  const nativeCliSlugs = (queryContext.registryCliSlugs || []).filter(
    (slug) => !(queryContext.disabledCliTools || new Set()).has(slug),
  );
  const enabledCliExclusions = mcp?.enabledCliExclusions || [];

  // Parse [1m] context suffix — strip suffix and add beta flag.
  // D1 routing invariant: [1m] MUST be stripped BEFORE routeModel(); otherwise
  // claude-sonnet-4-6[1m] misroutes to Pi because the model string doesn't
  // match ^claude-.
  const rawModel = options?.model || DEFAULT_MODEL;
  const wants1M = typeof rawModel === "string" && rawModel.endsWith("[1m]");
  const effectiveModel = wants1M ? rawModel.replace("[1m]", "") : rawModel;

  // Single-runtime routing: routeModel still resolves provider/model metadata
  // for the Pi host, even though interactive execution stays on Pi.
  const route = routeModel(effectiveModel);

  // Spec 3: this interactive path strips [1m] BEFORE routing
  // (the D1 invariant above), so the fail-closed resolver cannot see the
  // suffix here and the route comes back wants1M:false for a [1m] selection.
  // Rehydrate the route from this call site's own parse so the Pi engine reads
  // route.wants1M EXCLUSIVELY (cron/autopilot/ccw/distillation pass the raw
  // suffixed id and the resolver sets it itself).
  if (route.wants1M === false && wants1M) {
    route.wants1M = true;
  }

  // IMPL-016: R2 subagent JSONL writer — one instance per query, keyed by
  // conversationId. Null when no conversationId (ad-hoc / early error path).
  // Fire-and-forget; callers must NOT await append(). Declared here so the
  // shared interactive Pi path can thread it into buildPiCustomTools.
  const subagentWriter = options?.conversationId
    ? new SubagentJsonlWriter(options.conversationId)
    : null;

  return {
    activeSessionsRegistry,
    registrySessionId,
    nativeCliSlugs,
    enabledCliExclusions,
    rawModel,
    wants1M,
    effectiveModel,
    route,
    subagentWriter,
  };
}
