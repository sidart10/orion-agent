#!/usr/bin/env node
/**
 * SDK Runner - Node.js Sidecar Process (Entry Point)
 * TD-009: Decomposed into modular structure
 *
 * This is the thin entry point that:
 * 1. Imports all modules (triggering initialization)
 * 2. Provides the command router (processCommand)
 * 3. Runs the main loop (readline + graceful shutdown)
 *
 * Protocol:
 * - Input: JSON commands from stdin (one per line)
 * - Output: JSON events to stdout (one per line)
 * - Errors: Written to stderr (for logging)
 *
 * Commands:
 * - { type: "query", id: string, prompt: string, options: {...} }
 * - { type: "interrupt", id: string }
 * - { type: "cancel", id: string }
 * - { type: "rewind", id: string, userMessageId: string, dryRun?: boolean }
 * - { type: "feedback", traceId: string, rating: number, comment?: string }
 * - { type: "addToDataset", datasetName: string, input: any, ... }
 * - { type: "ping" }
 * - { type: "plugin_install", id, sourcePath, scope? }
 * - { type: "plugin_install_github", id, repo, gitRef?, scope? }
 * - { type: "plugin_uninstall", id, name }
 * - { type: "plugin_update", id, name }
 * - { type: "plugin_verify", id, name }
 * - { type: "plugin_toggle", id, name, enabled }
 * - { type: "plugin_install_marketplace", id, marketplace, pluginDirName }
 * - { type: "plugin_list_marketplace", id, marketplace }
 *
 * Events:
 * - { type: "text", id, content, isPartial }
 * - { type: "thinking", id, content, isPartial }
 * - { type: "toolStarting", id, toolId, name }
 * - { type: "toolStart", id, toolId, name, input }
 * - { type: "toolComplete", id, toolId, result, isError }
 * - { type: "usageUpdate", id, outputTokens }
 * - { type: "complete", id, sessionId, costUsd, tokenCount, durationMs, stopReason }
 * - { type: "cancelled", id }
 * - { type: "error", id, code, message, recoverable }
 * - { type: "userMessageTracked", id, userMessageId, timestamp }
 * - { type: "rewindResult", id, canRewind, error?, filesChanged?, insertions?, deletions?, dryRun }
 * - { type: "pong" }
 */

import readline from "readline";
import {
  readFileSync,
  readdirSync,
  copyFileSync,
  existsSync as fsExists,
  mkdirSync,
  realpathSync,
} from "fs";
import { join, dirname, resolve } from "path";
import { fileURLToPath } from "url";
import { onShutdown } from "./lib/process-utils.mjs";
import { startParentWatch } from "./lib/parent-watch.mjs";
import { getOAuthSingleton } from "./engine/mcp-oauth/index.mjs";
import { collectOAuthStatuses } from "./engine/mcp-oauth/status-snapshot.mjs";
import { refreshMcpConfigSnapshot } from "./config/mcp-config-snapshot.mjs";
import { initLoader as runMcpIndexInitLoader } from "./config/mcp-index-loader.mjs";
import {
  HOST_PROTOCOL_VERSION,
  emitHostHello,
  emitHostReady,
  readHostBirthAttestation,
} from "./protocol/host-birth.mjs";
import { initializeActiveDatabasePublicationRuntime } from "./lib/active-database-publication-runtime.mjs";
// P4.2 (G16): re-exported so the snapshot-refresh contract is part of
// sdk-runner.mjs's public surface (tests import the extracted module directly
// to avoid loading this file's full transitive chain).
export { refreshMcpConfigSnapshot } from "./config/mcp-config-snapshot.mjs";

// T3.1: Protocol version constant — bump when IPC contract changes.
// A LITERAL by design: the active-database boundary attestor reads this value
// statically. `host-birth.mjs` owns emission; the guard below fails closed if
// the two ever drift.
export const PROTOCOL_VERSION = 3;
if (PROTOCOL_VERSION !== HOST_PROTOCOL_VERSION) {
  throw new Error(
    `Sidecar protocol version ${PROTOCOL_VERSION} drifted from host-birth protocol ${HOST_PROTOCOL_VERSION}`,
  );
}

// Realpath both sides: ESM realpaths its main entry before deriving
// import.meta.url, while resolve() alone leaves symlinked launch paths intact.
// The fallback keeps missing-path predicate tests deterministic without
// allowing test-runner environment variables to disable a real sidecar launch.
export function isDirectExecution(moduleUrl, entryPath = process.argv[1]) {
  if (!entryPath) return false;
  const selfPath = fileURLToPath(moduleUrl);
  try {
    return realpathSync(entryPath) === realpathSync(selfPath);
  } catch {
    return resolve(entryPath) === selfPath;
  }
}

// Read SDK version from package.json deps (process.env.npm_package_version is unreliable outside npm)
const __sidecarDir = dirname(fileURLToPath(import.meta.url));
const __sidecarPkg = JSON.parse(
  readFileSync(join(__sidecarDir, "package.json"), "utf8"),
);
// IMPL-4: Pi SDK version (Claude SDK removed)
const SDK_VERSION = (
  __sidecarPkg.dependencies?.["@earendil-works/pi-coding-agent"] || "unknown"
).replace(/^\^/, "");

// =============================================================================
// Module Imports (Load Order Matters!)
// =============================================================================

// Phase 1: Protocol (no dependencies)
import {
  emit,
  log,
  beginHostProtocolBootBuffer,
  flushHostProtocolBootBuffer,
} from "./protocol/emit.mjs";

// Phase 2: Permissions context (no circular deps)
import { getCurrentRequestId } from "./permissions/context.mjs";

// Phase 3: Permission response handlers
import {
  handlePermissionResponse,
  preparePermissionResponse,
  abortPermissionResponse,
  handleQuestionResponse,
  cleanupPending,
} from "./permissions/index.mjs";
import { getAccessPolicyDiagnostics } from "./observability/access-policy-diagnostics.mjs";
import { BACKGROUND_RUN_POLICY_UNAVAILABLE_CODE } from "./permissions/run-policy-context.mjs";

// Phase 4: Observability (triggers Langfuse init on import)
import {
  isLangfuseEnabled,
  getLangfuseProcessor,
  getLangfuseClient,
  getLangfuseSampleRate,
  getLangfuseFlushConfig,
  startActiveObservation,
  startObservation,
  propagateAttributes,
  getActiveTraceId,
  getActiveToolSpans,
  createToolSpanCleanupInterval,
} from "./observability/index.mjs";

import { handleFeedback } from "./observability/feedback.mjs";
import { handleAddToDataset } from "./observability/dataset.mjs";
import { preparePiLineageEvent } from "./sessions/pi-lineage-bridge.mjs";
import { preparePiProjectSwitchArchivedEvent } from "./engine/pi-project-switch-control.mjs";
import { dispatchQueryCommand } from "./query/query-profile-authority-ingress.mjs";

// Phase 5: Plugin management
import {
  installPlugin,
  installFromGithub,
  uninstallPlugin,
  updatePlugin,
  verifyIntegrity,
  setPluginEnabled,
} from "./plugins/plugin-registry.mjs";

// IMPL-002 (WFS-multica-backend-port): Events-bus → stdout bridge.
// Subscribes to the 3 task-run topics published by tasks/runs.mjs and
// tasks/message-log.mjs, and forwards each payload to Rust via emit().
// Rust's routing.rs handles broadcast + 50ms batching for messageAppended.
import { subscribe as _subscribeBus } from "./events/bus.mjs";

// IMPL-003: Register default bus subscribers (comment:created → mentions,
// taskRunStatusChanged → run_summary comment). Idempotent — the subscribers
// module no-ops on repeat calls.
import { initDefaultSubscribers as _initDefaultBusSubscribers } from "./events/subscribers.mjs";
try {
  _initDefaultBusSubscribers({ log });
} catch (err) {
  log(`[events-bus] initDefaultSubscribers failed: ${err?.message ?? err}`);
}

// IMPL-008.5 PHASE 1 (R7 mitigation): Configure the message-log singleton at
// sidecar boot so Pi-path appendMessage calls have a working log channel.
// Without this, any taskRunId-threaded appendMessage on the Pi engine logs
// silently via the default `_log = () => {}` stub because handler.mjs:2917
// (configure call) is only reached on the Claude SDK path. The configure()
// function is idempotent per tasks/message-log.mjs:79 — safe to co-exist with
// the handler.mjs call.
import { configure as _messageLogConfigure } from "./tasks/message-log.mjs";
try {
  _messageLogConfigure({ log });
} catch (err) {
  log(`[task-run] message-log configure failed: ${err?.message ?? err}`);
}

_subscribeBus("taskRunCreated", (payload) => {
  try {
    emit({ type: "taskRunCreated", ...(payload || {}) });
  } catch (err) {
    log(`taskRunCreated bridge emit failed: ${err?.message ?? err}`);
  }
});
_subscribeBus("taskRunStatusChanged", (payload) => {
  try {
    emit({ type: "taskRunStatusChanged", ...(payload || {}) });
  } catch (err) {
    log(`taskRunStatusChanged bridge emit failed: ${err?.message ?? err}`);
  }
});
_subscribeBus("taskRunMessageAppended", (payload) => {
  try {
    // The IPC protocol uses tag `type` for the outer enum, so the inner
    // JS field `type` (tool_use / tool_result / thinking / text / error)
    // must be renamed to `messageType` on the wire. Rust deserializes
    // `messageType` back via #[serde(rename = "messageType")].
    const { type: innerType, ...rest } = payload || {};
    emit({
      type: "taskRunMessageAppended",
      messageType: innerType,
      ...rest,
    });
  } catch (err) {
    log(`taskRunMessageAppended bridge emit failed: ${err?.message ?? err}`);
  }
});

// WFS-agent-folder-unification IMPL-005: Folder-aware agents loader.
// Runs at boot (in main()) and on auth-change (`agents_reload` IPC command).
// In-process — no script subprocess. Reconciles `agents` DB table against the
// layered filesystem (built-in + vault) per locked decision D7.
import { initLoader as runAgentsInitLoader } from "./agents/initLoader.mjs";
// P3-c (dual-engine plugins): reconcile materializes plugin agents into the
// stable staging dir and registers them in the DB index. Pure helpers (no
// side effects at import) — see plugins/pi-contributions.mjs.
import {
  pluginAgentsStagingDir,
  materializePluginAgents,
} from "./plugins/pi-contributions.mjs";

// WFS-agent-folder-unification IMPL-007: Archive-status cache invalidation.
// Cleared on every `agents_reload` so a freshly-archived/unarchived/deleted
// agent is reflected on the next spawn within milliseconds (the 5s TTL is
// just a backstop).
import { invalidateAll as invalidateArchiveCache } from "./agents/archive-cache.mjs";

// VAL-006: The Pi agent loader caches a dispatch-filtered catalog
// (`_catalogCache`) keyed on the agents dir list. That filter depends on the
// runtime `is_archived` DB flag AND config.yaml `visibility`, so it must be
// cleared on the same `agents_reload` broadcast that invalidates the archive
// cache — otherwise a freshly-archived / re-visibility'd agent would linger in
// the spawn-target list until the cache key changed. Reuses the existing
// reconcile path (no new IPC).
import { clearAgentCache as clearPiAgentCatalogCache } from "./engine/pi-agent-loader.mjs";

// WFS-agent-folder-unification IMPL-009: Runtime auto-migration for legacy
// user vault agents at <vault>/.orion/agents/*.md → <vault>/agents/<slug>/
// folder layout (D3). Idempotent (marker-gated), runs once per vault before
// the first DB reconcile so initLoader sees the canonical layout immediately.
import { runMigration as runAgentsRuntimeMigration } from "./agents/runtime-migration.mjs";
// Phase-1 "1e" cutover (manifest `_meta.yaml` -> `index.md`). DB-ROW-DRIVEN, so
// unlike the agent migration above (filesystem-only) it MUST read the correct
// per-vault profile DB. It is therefore wired ONLY at the auth-change site below
// (which carries the authoritative `new_db_path`), NEVER at cold boot where
// `process.env.ORION_DB_PATH` can be frozen at the legacy top-level DB (see the
// prewarm-race note in runAgentsReconcile) — running it there against a stale DB
// would write the .migrated marker on a 0-entity no-op and permanently strand
// the real vault. Idempotent (marker-gated); a no-op once the offline cutover ran.
import { runManifestMigration } from "./para/manifest-runtime-migration.mjs";
import { detectStatusDrift } from "./para/status-drift-detector.mjs";

// Phase 6: Query handler
import { handleQuery, handleInvokeMemoryResult } from "./query/handler.mjs";
// IMPL-019c: OrionBridge tools.invoke round-trip — resolves the active query's
// bound canUseTool (registered by handler.mjs) and gates the bridge tool call.
import { handleCanvasBridgeToolCall } from "./canvas/canvas-bridge-tool-call.mjs";
import {
  handleInterrupt,
  handleCancel,
  handleRewind,
} from "./query/interrupts.mjs";
import { performCrashSweep } from "./crash-sweep.mjs";
import {
  _configure as configureConversationContext,
  flushAll as flushConversationContext,
  cleanupStaleFiles as cleanupStaleContextFiles,
} from "./query/conversation-context.mjs";

// IMPL-008: conversation cleanup helper + continuity-root resolver. Both
// live in a dedicated module so the cleanup body is unit-testable without
// loading sdk-runner.mjs's full transitive import chain (handler.mjs +
// build-query-context.mjs eventually pull in `node:sqlite` consumers that
// Vitest cannot bundle under jsdom — see IMPL-007 summary).
import {
  cleanupConversation,
  resolveContinuityRootFromEnv,
} from "./cleanup-conversation.mjs";
// Re-exported so historical callers/tests that look on sdk-runner.mjs still
// find these symbols.
export {
  cleanupConversation,
  resolveContinuityRootFromEnv,
} from "./cleanup-conversation.mjs";

// =============================================================================
// Startup Validation
// =============================================================================

if (!process.env.ANTHROPIC_API_KEY) {
  log("WARNING: ANTHROPIC_API_KEY not set");
}

// =============================================================================
// Sentry Crash Reporting (Node.js sidecar)
// =============================================================================
let SentryNode = null;
try {
  if (process.env.SENTRY_DSN && !process.env.ORION_TELEMETRY_OPT_OUT) {
    const sentry = await import("@sentry/node");
    sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment:
        process.env.NODE_ENV !== "production" ? "development" : "production",
      release: `orion-sidecar@${__sidecarPkg.version || "0.1.0"}`,
      sampleRate: 1.0,
      tracesSampleRate: 0,
      beforeSend(event) {
        if (event.exception?.values) {
          for (const exc of event.exception.values) {
            for (const frame of exc.stacktrace?.frames ?? []) {
              if (frame.filename) {
                frame.filename = frame.filename
                  .replace(/^\/Users\/[^/]+/, "~")
                  .replace(/^\/home\/[^/]+/, "~")
                  .replace(/^C:\\Users\\[^\\]+/, "~");
              }
            }
          }
        }
        return event;
      },
    });
    SentryNode = sentry;
    log("[SENTRY] Node.js Sentry initialized");
  }
} catch (err) {
  log(`[SENTRY] Init failed (non-fatal): ${err.message}`);
}

// =============================================================================
// Langfuse State (shared across query calls)
// =============================================================================

const langfuseState = {
  traceCount: 0,
  flushController: null,
  sampleRate: getLangfuseSampleRate(),
  flushConfig: getLangfuseFlushConfig(),
};

let oauthSingleton = null;

// P4.2 (G16): the MCP config snapshot state + `refreshMcpConfigSnapshot()`
// live in ./config/mcp-config-snapshot.mjs (extracted for testability —
// behavior identical). The startup snapshot goes stale the moment the user
// adds/edits a server in Studio/Settings (the UI writes the vault `.mcp.json`
// via Rust). The OAuth command handlers (`mcp_oauth_*`) are user-triggered
// and cheap, so they refresh the snapshot on every call — otherwise a freshly
// added server can't sign in until sidecar restart ("Unknown MCP server").

// ISS-20260528-001: structured-continuity root, resolved ONCE at boot in
// main() from environment (ORION_CONTINUITY_ROOT / ORION_APP_DATA_DIR). The
// `getContinuityRoot` closure is a single shared reference handed to every
// continuity consumer (conversation-context config + per-query engine deps)
// so all sites stay in lock-step on the same resolved value. Null until
// main() runs and whenever continuity is not configured.
let continuityRoot = null;
const getContinuityRoot = () => continuityRoot;

// =============================================================================
// Agents init loader (WFS-agent-folder-unification IMPL-005)
// =============================================================================

/**
 * Resolve the built-in `prompts/agents/` directory.
 *
 * Priority: ORION_DIR (set by Rust) → CLAUDE_PROJECT_DIR → process.cwd().
 * Returns null when the resolved directory does not exist (e.g. running the
 * sidecar from a non-Orion checkout).
 *
 * @returns {string | null}
 */
function resolveBuiltinAgentsDir() {
  const root =
    process.env.ORION_DIR ||
    process.env.CLAUDE_PROJECT_DIR ||
    process.cwd();
  const dir = join(root, "prompts", "agents");
  return fsExists(dir) ? dir : null;
}

/**
 * Resolve the vault `<vault>/agents/` directory if a vault is signed in.
 * @param {string} [overrideVaultRoot]
 * @returns {string | null}
 */
function resolveVaultAgentsDir(overrideVaultRoot) {
  const vaultRoot = overrideVaultRoot || process.env.ORION_VAULT_ROOT || null;
  if (!vaultRoot) return null;
  const dir = join(vaultRoot, "agents");
  return fsExists(dir) ? dir : null;
}

/**
 * Run the in-process agents reconcile.
 * Emits a single `agentsReloaded` event on completion (or on a no-op) so the
 * frontend can refresh agent lists without polling.
 *
 * @param {object} [opts]
 * @param {string} [opts.vaultRootOverride] - When set (auth-change path), use
 *   this instead of process.env.ORION_VAULT_ROOT.
 * @param {string} [opts.dbPathOverride] - When set (vault-activation broadcast),
 *   the freshly-resolved active profile DB path. Adopted as the reconcile target
 *   AND written back to process.env.ORION_DB_PATH so it corrects a frozen,
 *   spawn-time stale env. See the DB-targeting note below.
 * @param {string} [opts.cause] - 'boot' | 'auth_change' | 'plugin_change' (telemetry).
 * @returns {Promise<void>}
 */
async function runAgentsReconcile({ vaultRootOverride, dbPathOverride, cause = "boot" } = {}) {
  // DB-targeting determinism (boot-reconcile race fix). The `__system__`
  // sidecar can be prewarmed BEFORE vault activation, freezing its spawn-time
  // ORION_DB_PATH at the legacy top-level DB; its boot reconcile would then
  // write agent rows to the wrong DB. Rust's `set_active_vault` broadcasts an
  // authoritative `agents_reload` carrying the live profile DB path once the
  // vault is active — adopt it here (and rewrite process.env so every later
  // reconcile + env consumer in this process sees the corrected path) so the
  // reconcile target is independent of spawn order.
  // See .claude/rules/runtime/{env-var-forwarding,vault-migration-blast-radius}.md
  if (dbPathOverride && dbPathOverride !== process.env.ORION_DB_PATH) {
    log(
      `[agents-init] cause=${cause}: adopting forwarded DB path ${dbPathOverride} (was ${process.env.ORION_DB_PATH || "unset"})`,
    );
    process.env.ORION_DB_PATH = dbPathOverride;
  }
  // IMPL-007: Drop the in-memory archive-status cache before reconciling so
  // any freshly-mutated `is_archived` flag (set by Rust CRUD commands prior
  // to broadcasting `agents_reload`) is read from the DB on next spawn. The
  // 5s TTL is a backstop — this is the primary refresh trigger.
  invalidateArchiveCache();
  // VAL-006: Drop the Pi dispatch-filtered agent catalog cache too. Its filter
  // reads `is_archived` (just invalidated above) AND config.yaml `visibility`,
  // both of which can change on the mutation that triggered this reload.
  clearPiAgentCatalogCache();
  try {
    const builtinDir = resolveBuiltinAgentsDir();
    const vaultDir = resolveVaultAgentsDir(vaultRootOverride);

    // P3-c (dual-engine plugins): reconcile is the SOLE materializer of plugin
    // agents. Discover the ENABLED plugin set, materialize each plugin's flat
    // `agents/*.md` into namespaced folder workspaces under the stable staging
    // dir, then feed that dir to initLoader as the `plugin` layer so plugin
    // agents (a) register in the `agents` DB index — the FK-safe reconcile from
    // P3-a then protects any with live para_task_runs/autopilots — and (b) the
    // staging dir becomes the well-known plugin layer every query path reads.
    // Because reconcile is serialized (boot / auth-change / plugin-change),
    // there is no per-query materialization and concurrent queries never race
    // on the dir. Non-fatal: a plugin failure must never block the
    // built-in/vault reconcile.
    let pluginDir = null;
    try {
      const stagingDir = pluginAgentsStagingDir(process.env.ORION_APP_DATA_DIR);
      if (stagingDir) {
        const { discoverPlugins } = await import("./plugins/plugin-loader.mjs");
        const plugins = await discoverPlugins();
        const { count } = materializePluginAgents(plugins, stagingDir);
        pluginDir = count > 0 ? stagingDir : null;
        if (count > 0) {
          log(`[agents-init] materialized ${count} plugin agent(s) into ${stagingDir}`);
        }
      }
    } catch (e) {
      log(
        `[agents-init] plugin agent materialization failed (non-fatal): ${e?.message ?? e}`,
      );
    }

    if (!builtinDir && !vaultDir && !pluginDir) {
      log(
        `[agents-init] cause=${cause}: no built-in, vault, or plugin dir present — skipping`,
      );
      emit({
        type: "agentsReloaded",
        cause,
        scanned: 0,
        inserted: 0,
        replaced: 0,
        deleted: 0,
        errors: [],
      });
      return;
    }
    const result = runAgentsInitLoader({
      dbPath: process.env.ORION_DB_PATH,
      builtinDir: builtinDir || undefined,
      pluginDir: pluginDir || undefined,
      vaultDir: vaultDir || null,
      log,
    });
    log(
      `[agents-init] cause=${cause} scanned=${result.scanned} inserted=${result.inserted} replaced=${result.replaced} deleted=${result.deleted} db_total=${result.total}`,
    );
    emit({
      type: "agentsReloaded",
      cause,
      scanned: result.scanned,
      inserted: result.inserted,
      replaced: result.replaced,
      deleted: result.deleted,
      total: result.total,
      errors: result.errors,
    });
  } catch (err) {
    // Non-fatal: agents reconcile failure should not bring the sidecar down.
    log(
      `[agents-init] reconcile threw (cause=${cause}): ${err?.message ?? err}`,
    );
    emit({
      type: "agentsReloaded",
      cause,
      error: String(err?.message ?? err),
    });
  }
}

// =============================================================================
// MCP servers index reconcile (Wave 2 catalog groundwork)
// =============================================================================

function resolveMcpIndexAppRoot() {
  return (
    process.env.ORION_DIR ||
    process.env.CLAUDE_PROJECT_DIR ||
    process.cwd()
  );
}

async function runMcpIndexReconcile({ vaultRootOverride, cause = "boot" } = {}) {
  try {
    const result = runMcpIndexInitLoader({
      dbPath: process.env.ORION_DB_PATH,
      appRoot: resolveMcpIndexAppRoot(),
      vaultRoot: vaultRootOverride || process.env.ORION_VAULT_ROOT || null,
      devMode: process.env.ORION_DEV === "1",
      log,
    });
    log(
      `[mcp-index] cause=${cause} scanned=${result.scanned} inserted=${result.inserted} replaced=${result.replaced} deleted=${result.deleted} db_total=${result.total}`,
    );
  } catch (err) {
    log(
      `[mcp-index] reconcile threw (cause=${cause}): ${err?.message ?? err}`,
    );
  }
}

// P5.1 (G7): `collectOAuthStatuses` was extracted to
// engine/mcp-oauth/status-snapshot.mjs (unit-testable, same pattern as the
// P4.2 refreshMcpConfigSnapshot extraction). The snapshot now MERGES three
// sources — tokens-on-disk base, the singleton's process-scoped status
// overlay (Pi-manager-sourced 'error'/'needs_auth'/'unreachable'), and the
// pending-flow registry ('authenticating') — see the module doc for the
// precedence rules and the Claude-only engine limitation.

// =============================================================================
// Command Router
// =============================================================================

/**
 * Process a single command from stdin
 */
async function processCommand(line, deps = {}) {
  try {
    const {
      adoptQueryProfileAuthorityFn,
      emitFn = emit,
      handleQueryFn = handleQuery,
    } = deps;
    const command = JSON.parse(line);

    switch (command.type) {
      case "query": {
        dispatchQueryCommand(command, {
          emitFn,
          handleQueryFn,
          logFn: log,
          langfuseState,
          getLangfuseSampleRateFn: getLangfuseSampleRate,
          isLangfuseEnabledFn: isLangfuseEnabled,
          getLangfuseProcessorFn: getLangfuseProcessor,
          getLangfuseClientFn: getLangfuseClient,
          startActiveObservation,
          startObservation,
          propagateAttributes,
          getActiveTraceId,
          getActiveToolSpansFn: getActiveToolSpans,
          oauthSingleton,
          // ISS-20260528-001: single shared continuity-root accessor. handler.mjs
          // threads this into both engine paths (Claude + Pi) in later tasks.
          getContinuityRoot,
          backgroundRunPolicyUnavailableCode:
            BACKGROUND_RUN_POLICY_UNAVAILABLE_CODE,
          adoptQueryProfileAuthorityFn,
        });
        break;
      }

      case "interrupt":
        await handleInterrupt(command);
        break;

      case "cancel":
        handleCancel(command);
        break;

      case "rewind":
        await handleRewind(command);
        break;

      case "feedback":
        await handleFeedback(command, getLangfuseClient());
        break;

      case "addToDataset":
        await handleAddToDataset(command, getLangfuseClient());
        break;

      case "ping":
        emit({ type: "pong" });
        break;

      case "permissionResponse":
        handlePermissionResponse(command);
        break;

      case "permissionCommit":
        emit({
          type: "permissionPrepared",
          id: command.id,
          accepted: handlePermissionResponse(command),
        });
        break;

      case "permissionPrepare":
        {
          const prepared = preparePermissionResponse(command.requestId);
          emit({
          type: "permissionPrepared",
          id: command.id,
          accepted: prepared.accepted,
          prepareToken: prepared.prepareToken,
          });
        }
        break;

      case "permissionAbort":
        emit({
          type: "permissionPrepared",
          id: command.id,
          accepted: abortPermissionResponse(command.requestId, command.prepareToken),
        });
        break;

      case "accessPolicyDiagnostics":
        emit({
          type: "accessPolicyDiagnostics",
          id: command.id,
          diagnostics: getAccessPolicyDiagnostics(),
        });
        break;

      case "questionResponse":
        handleQuestionResponse(command);
        break;

      // Epic 6: Memory invoke bridge response from Rust
      case "invokeMemoryResult":
        handleInvokeMemoryResult(command);
        break;

      // IMPL-019c: OrionBridge tools.invoke — route through the active query's
      // bound canUseTool (NOT a parallel permission path, Codex #4152). Emits a
      // canvasBridgeToolResult with the matching id back to the awaiting Rust
      // send_command_with_response future.
      case "canvasBridgeToolCall":
        await handleCanvasBridgeToolCall(command, { emit });
        break;

      case "prepareSessionLineage": {
        emit(await preparePiLineageEvent(command));
        break;
      }

      // Task 8C: awaited project-switch archive control. Reuses the accepted
      // archive primitive and returns exactly one id-correlated, attested
      // response to the waiting Rust caller; never windowed.
      case "archivePiProjectSwitch": {
        emit(await preparePiProjectSwitchArchivedEvent(command));
        break;
      }

      // Phase 4: Generate a task execution prompt via LLM
      case "generateTaskPrompt": {
        try {
          const { generateTaskPrompt } =
            await import("./query/task-prompt-generator.mjs");
          const prompt = await generateTaskPrompt(
            command.task,
            command.claudeMd,
          );
          emit({ type: "taskPromptGenerated", id: command.id, prompt });
        } catch (err) {
          log(`generateTaskPrompt error: ${err.message}`);
          emit({
            type: "taskPromptGenerated",
            id: command.id,
            prompt: `Complete the following task: ${command.task?.title || "Unknown task"}`,
          });
        }
        break;
      }

      case "mcp_oauth_start_flow": {
        const { id, server_name: serverName } = command;
        try {
          if (!oauthSingleton) {
            throw new Error("OAuth singleton not initialized");
          }
          const serverDef =
            refreshMcpConfigSnapshot()?.mcpServers?.[serverName];
          if (!serverDef) {
            throw new Error(`Unknown MCP server: ${serverName}`);
          }
          const result = await oauthSingleton.startFlow(serverName, serverDef);
          emit({
            type: "mcpOAuthFlowStarted",
            id,
            server: serverName,
            status: result.status,
          });
        } catch (err) {
          emit({
            type: "mcpOAuthError",
            id,
            server: serverName || null,
            code: "start_flow_failed",
            message: String(err?.message ?? err),
          });
        }
        break;
      }

      case "mcp_oauth_reset": {
        const { id, new_vault_root: newVaultRoot } = command;
        try {
          if (!oauthSingleton) {
            throw new Error("OAuth singleton not initialized");
          }
          await oauthSingleton.reset({ newVaultRoot: newVaultRoot || null });
          emit({ type: "mcpOAuthReset", id: id || null });
        } catch (err) {
          emit({
            type: "mcpOAuthError",
            id: id || null,
            code: "reset_failed",
            message: String(err?.message ?? err),
          });
        }
        break;
      }

      // WFS-agent-folder-unification IMPL-005: re-run the in-process agents
      // reconcile after auth/vault identity change. Mirrors mcp_oauth_reset
      // shape — broadcast from auth.rs::trigger_agents_reload_for_auth.
      // IMPL-009: also runs runtime migration for the new vault BEFORE the
      // reconcile, so the freshly-signed-in user inherits the canonical D3
      // folder layout in a single pass. Idempotency means safe per-vault.
      case "agents_reload": {
        const { new_vault_root: newVaultRoot, new_db_path: newDbPath } = command;
        try {
          const vaultRootForAuth = newVaultRoot || process.env.ORION_VAULT_ROOT || null;
          if (vaultRootForAuth) {
            const migrationResult = await runAgentsRuntimeMigration(
              vaultRootForAuth,
              { log },
            );
            if (migrationResult.migrated > 0 || migrationResult.reason === "error") {
              emit({
                type: "agentMigrationComplete",
                cause: "auth_change",
                migrated: migrationResult.migrated,
                skipped: migrationResult.skipped,
                reason: migrationResult.reason,
                backupDir: migrationResult.backupDir,
                archiveDir: migrationResult.archiveDir,
                error: migrationResult.error
                  ? String(migrationResult.error.message ?? migrationResult.error)
                  : undefined,
              });
            }
          }
        } catch (err) {
          log(`[agents-migrate] auth_change threw (non-fatal): ${err?.message ?? err}`);
        }
        await runAgentsReconcile({
          vaultRootOverride: newVaultRoot || undefined,
          dbPathOverride: newDbPath || undefined,
          cause: "auth_change",
        });
        await runMcpIndexReconcile({
          vaultRootOverride: newVaultRoot || undefined,
          cause: "auth_change",
        });
        // Phase-1 "1e" — migrate THIS vault's legacy `_meta.yaml` manifests to
        // `index.md`. Runs AFTER runAgentsReconcile (so process.env.ORION_DB_PATH
        // has been corrected to the active profile DB) and passes the authoritative
        // `new_db_path` explicitly, so it NEVER reads a stale top-level DB. The
        // module is DB-row-driven + writes the `.migrated` marker on a 0-entity
        // no-op, so a stale-DB read would permanently strand the vault — hence the
        // authoritative-dbPath wiring here instead of cold boot. Idempotent
        // (marker-gated → a no-op once the offline cutover ran). Non-fatal: a
        // failure must never block the auth flow. Log-only (no IPC event yet).
        try {
          const vaultRootForManifest =
            newVaultRoot || process.env.ORION_VAULT_ROOT || null;
          const dbPathForManifest = newDbPath || process.env.ORION_DB_PATH || null;
          if (vaultRootForManifest && dbPathForManifest) {
            const manifestResult = await runManifestMigration(
              vaultRootForManifest,
              { dbPath: dbPathForManifest, log },
            );
            if (
              manifestResult.migrated > 0 ||
              manifestResult.failed.length > 0 ||
              manifestResult.reason === "error"
            ) {
              log(
                `[para-migrate] auth_change: reason=${manifestResult.reason} migrated=${manifestResult.migrated} skipped=${manifestResult.skipped} orphans=${manifestResult.orphans.length} failed=${manifestResult.failed.length}`,
              );
            }
          }
        } catch (err) {
          log(
            `[para-migrate] auth_change threw (non-fatal): ${err?.message ?? err}`,
          );
        }
        // READ-ONLY status-drift detection. Runs at the SAME authoritative-db
        // auth-change site as runManifestMigration (so process.env.ORION_DB_PATH
        // is the active profile DB) and reuses the resolved vault root + db path.
        // Compares each PARA entity's DB `status` against filesystem truth and
        // SURFACES (log-only) any mismatch — it NEVER rewrites status (archive vs
        // active is a user-meaning decision; auto-flipping violates the
        // AI-WITH-YOU gate). A user-facing accept-UI is a deliberate follow-up.
        // Best-effort: a detector failure must never block the auth flow.
        try {
          const vaultRootForDrift =
            newVaultRoot || process.env.ORION_VAULT_ROOT || null;
          const dbPathForDrift = newDbPath || process.env.ORION_DB_PATH || null;
          if (vaultRootForDrift && dbPathForDrift) {
            const driftResult = await detectStatusDrift(vaultRootForDrift, {
              dbPath: dbPathForDrift,
              log,
            });
            if (driftResult.drifts.length > 0) {
              const summary = driftResult.drifts
                .map((d) => `${d.id}:${d.dbStatus}->${d.fsStatus}`)
                .join(", ");
              log(
                `[para-drift] ${driftResult.drifts.length} entities have DB/FS status drift (checked=${driftResult.checked}, orphans=${driftResult.orphans.length}): ${summary}`,
              );
            } else {
              log(
                `[para-drift] no status drift (reason=${driftResult.reason} checked=${driftResult.checked} orphans=${driftResult.orphans.length})`,
              );
            }
          }
        } catch (err) {
          log(
            `[para-drift] auth_change threw (non-fatal): ${err?.message ?? err}`,
          );
        }
        break;
      }

      // VAL-013 — Pi credential HOT-SWAP. Rust fans `credentials_apply` out to
      // all 3 long-lived sidecar processes; each mutates its OWN process.env
      // for the Pi-provider env var, updates ORION_PI_BYOK (VAL-014 billing
      // skip), and resets the cached Pi model registry. The next Pi query
      // re-reads env — no sidecar restart. NEVER logs the raw key.
      case "credentials_apply": {
        try {
          // Dynamic import: keeps `@earendil-works/pi-coding-agent` (a transitive
          // dep of pi-model-registry.mjs) out of sdk-runner.mjs's static module
          // graph — it is only needed when a hot-swap actually fires.
          const { applyCredentialHotswap } = await import(
            "./engine/pi-model-registry.mjs"
          );
          applyCredentialHotswap(command);
        } catch (err) {
          log(`credentials_apply error: ${err?.message ?? err}`);
        }
        break;
      }

      case "mcp_oauth_disconnect": {
        const { id, server_name: serverName, revoke } = command;
        try {
          if (!oauthSingleton) {
            throw new Error("OAuth singleton not initialized");
          }
          // IMPL-006 D7 RFC 7009: when revoke=true, attempt server-side
          // revocation before clearing local state. The singleton's
          // unregisterServer() owns local cleanup; remote revocation is
          // best-effort (network failure must not prevent disconnect).
          //
          // The singleton's revokeTokens() never throws (returns
          // {revoked: bool, reason?: string}); we still wrap defensively in
          // case a future change accidentally surfaces an exception.
          if (revoke === true) {
            const serverDef =
              refreshMcpConfigSnapshot()?.mcpServers?.[serverName];
            if (!serverDef?.url) {
              log(
                `mcp_oauth_disconnect(${serverName}): no server config or URL — skipping remote revoke`,
              );
            } else if (typeof oauthSingleton.revokeTokens === "function") {
              try {
                const result = await oauthSingleton.revokeTokens(
                  serverName,
                  serverDef,
                );
                if (!result?.revoked) {
                  log(
                    `mcp_oauth_disconnect(${serverName}): remote revoke skipped (${result?.reason ?? "unknown"}); continuing with local clear`,
                  );
                } else {
                  log(
                    `mcp_oauth_disconnect(${serverName}): RFC 7009 revoke succeeded`,
                  );
                }
              } catch (revokeErr) {
                log(
                  `mcp_oauth_disconnect(${serverName}): remote revoke threw (continuing with local clear): ${revokeErr?.message ?? revokeErr}`,
                );
              }
            }
          }
          await oauthSingleton.unregisterServer(serverName);
          emit({
            type: "mcpOAuthDisconnected",
            id,
            server: serverName,
          });
        } catch (err) {
          emit({
            type: "mcpOAuthError",
            id,
            server: serverName || null,
            code: "disconnect_failed",
            message: String(err?.message ?? err),
          });
        }
        break;
      }

      case "mcp_oauth_list_status": {
        const { id } = command;
        try {
          if (!oauthSingleton) {
            throw new Error("OAuth singleton not initialized");
          }
          // IMPL-006 + P5.1: derive status snapshot from token-storage on
          // disk merged with the singleton's pending-flow registry + status
          // overlay. This is process-scoped state (per the SOL ownership
          // rule); the per-turn ExternalMcpManager is never consulted.
          const statuses = await collectOAuthStatuses(
            oauthSingleton,
            refreshMcpConfigSnapshot()?.mcpServers || {},
            { log },
          );
          emit({
            type: "mcpOAuthStatusList",
            id,
            statuses,
          });
        } catch (err) {
          emit({
            type: "mcpOAuthError",
            id,
            code: "list_status_failed",
            message: String(err?.message ?? err),
          });
        }
        break;
      }

      case "mcp_oauth_get_status": {
        const { id, server_name: serverName } = command;
        try {
          if (!oauthSingleton) {
            throw new Error("OAuth singleton not initialized");
          }
          const all = await collectOAuthStatuses(
            oauthSingleton,
            refreshMcpConfigSnapshot()?.mcpServers || {},
            { log },
          );
          const status = all.find((s) => s.server === serverName) || null;
          emit({
            type: "mcpOAuthStatus",
            id,
            status,
          });
        } catch (err) {
          emit({
            type: "mcpOAuthError",
            id,
            server: serverName || null,
            code: "get_status_failed",
            message: String(err?.message ?? err),
          });
        }
        break;
      }

      // VAL-002 — Codex ("Sign in with ChatGPT") interactive OAuth.
      // Mirrors the MCP-OAuth model: the sidecar drives pi-coding-agent's
      // file-backed AuthStorage.login('openai-codex', ...) (PKCE + its own
      // localhost callback server + token persist) and EMITS
      // codexOAuthLaunchBrowser{url}; Rust opens the browser via shell().open().
      // Dynamic import keeps @earendil-works/pi-coding-agent (a transitive dep of
      // engine/codex-oauth.mjs) OUT of sdk-runner.mjs's static module graph —
      // same pattern as credentials_apply.
      case "codex_oauth_login": {
        try {
          const { startCodexLogin } = await import("./engine/codex-oauth.mjs");
          // Fire-and-forget: the login runs to completion in the background and
          // drives the UI entirely through the emitted events. The message loop
          // must NOT block on the (up-to-5-min) interactive flow.
          startCodexLogin({ emit, log }).catch((err) => {
            log(`codex_oauth_login error: ${err?.message ?? err}`);
            emit({
              type: "codexOAuthError",
              message: String(err?.message ?? err),
            });
          });
        } catch (err) {
          log(`codex_oauth_login dispatch error: ${err?.message ?? err}`);
          emit({
            type: "codexOAuthError",
            message: String(err?.message ?? err),
          });
        }
        break;
      }

      case "codex_oauth_cancel": {
        try {
          const { cancelCodexLogin } = await import("./engine/codex-oauth.mjs");
          cancelCodexLogin({ log });
        } catch (err) {
          log(`codex_oauth_cancel error: ${err?.message ?? err}`);
        }
        break;
      }

      case "codex_oauth_disconnect": {
        const { id } = command;
        try {
          const { disconnectCodex } = await import("./engine/codex-oauth.mjs");
          const { removed } = disconnectCodex({ log });
          emit({ type: "codexOAuthDisconnected", id: id || null, removed });
        } catch (err) {
          log(`codex_oauth_disconnect error: ${err?.message ?? err}`);
          emit({
            type: "codexOAuthError",
            id: id || null,
            message: String(err?.message ?? err),
          });
        }
        break;
      }

      // Anthropic ("Claude Pro/Max") interactive OAuth. Mirrors the Codex flow
      // but uses pi-coding-agent's built-in `anthropic` OAuth provider.
      case "anthropic_oauth_login": {
        try {
          const { startAnthropicLogin } = await import("./engine/anthropic-oauth.mjs");
          startAnthropicLogin({ emit, log }).catch((err) => {
            log(`anthropic_oauth_login error: ${err?.message ?? err}`);
            emit({
              type: "anthropicOAuthError",
              message: String(err?.message ?? err),
            });
          });
        } catch (err) {
          log(`anthropic_oauth_login dispatch error: ${err?.message ?? err}`);
          emit({
            type: "anthropicOAuthError",
            message: String(err?.message ?? err),
          });
        }
        break;
      }

      case "anthropic_oauth_cancel": {
        try {
          const { cancelAnthropicLogin } = await import("./engine/anthropic-oauth.mjs");
          cancelAnthropicLogin({ log });
        } catch (err) {
          log(`anthropic_oauth_cancel error: ${err?.message ?? err}`);
        }
        break;
      }

      case "anthropic_oauth_disconnect": {
        const { id } = command;
        try {
          const { disconnectAnthropic } = await import("./engine/anthropic-oauth.mjs");
          const { removed } = disconnectAnthropic({ log });
          emit({ type: "anthropicOAuthDisconnected", id: id || null, removed });
        } catch (err) {
          log(`anthropic_oauth_disconnect error: ${err?.message ?? err}`);
          emit({
            type: "anthropicOAuthError",
            id: id || null,
            message: String(err?.message ?? err),
          });
        }
        break;
      }

      // P5.2 (G8) task 2 — on-demand tool enumeration for the Settings
      // ToolPermissions "Load tools" affordance. Connects via a SHORT-LIVED
      // ExternalMcpManager and returns tool NAMES only. Singleton constraints
      // (mcp-oauth-singleton-ownership.md): (a) the manager MUST reuse the
      // process-scoped OAuth singleton (getOAuthSingleton({cacheKey:
      // 'default'}) — the same instance `oauthSingleton` holds) — it never
      // spawns its own callback server / provider lifecycle; (b) teardown is
      // transport-only closeAll() (Hard Rule 1 — NEVER reset()/shutdown()).
      // This is also the Claude-only user's seeding path: the success emit
      // inside the manager fires mcpToolsDiscovered, which Rust seeds into
      // mcp_tool_permissions at 'ask'.
      case "list_mcp_server_tools": {
        const { id, server_name: serverName } = command;
        let shortLived = null;
        try {
          const serverDef =
            refreshMcpConfigSnapshot()?.mcpServers?.[serverName];
          if (!serverDef) {
            throw new Error(`Unknown MCP server: ${serverName}`);
          }
          const { ExternalMcpManager } = await import(
            "./engine/external-mcp-manager.mjs"
          );
          const singleton =
            oauthSingleton || getOAuthSingleton({ cacheKey: "default" });
          shortLived = new ExternalMcpManager(
            { [serverName]: serverDef },
            {
              log,
              // The manager's emit flows through the sidecar's standard emit:
              // mcpToolsDiscovered reaches the Rust seeding handler; OAuth
              // provider events keep their singleton-translated path.
              emit,
              oauthSingleton: singleton,
            },
          );
          const conn = await shortLived.connect(serverName);
          if (!conn) {
            const status = shortLived.getOAuthStatus(serverName);
            throw new Error(
              status?.lastError ||
                `Could not connect to "${serverName}" (${status?.status || "unknown"})`,
            );
          }
          const names = (conn.tools || [])
            .map((t) => t?.name)
            .filter((n) => typeof n === "string" && n.length > 0);
          emit({
            type: "mcpServerToolsList",
            id,
            server: serverName,
            tools: names,
          });
        } catch (err) {
          emit({
            type: "mcpOAuthError",
            id,
            server: serverName || null,
            code: "list_tools_failed",
            message: String(err?.message ?? err),
          });
        } finally {
          if (shortLived) {
            // Transport-only teardown (Hard Rule 1) — leaves the singleton's
            // callback server, providers, and on-disk tokens untouched.
            try {
              await shortLived.closeAll();
            } catch {
              /* tolerate */
            }
          }
        }
        break;
      }

      // Multica backend port (IMPL-002): cancel a task run.
      // Sets the run row's status to 'cancelled' via the shared runs.mjs
      // helper, which publishes a `taskRunStatusChanged` event to the bus.
      // Future IMPL will also abort any in-flight SDK query tied to this
      // run via gracefulKill / AbortController (see cron-engine-routing).
      case "cancelTaskRun": {
        const runId = command.runId;
        if (typeof runId !== "string" || runId.length === 0) {
          log("cancelTaskRun: missing runId, ignored");
          break;
        }
        try {
          const runs = await import("./tasks/runs.mjs");
          runs.updateStatus(runId, "cancelled");
          log(`cancelTaskRun: marked ${runId} cancelled`);
        } catch (err) {
          // Not-found / invalid-transition are expected on broadcast (only
          // the sidecar that owns the run will succeed). Log at debug.
          log(`cancelTaskRun ${runId}: ${err?.message ?? err}`);
        }
        try {
          const dispatcher = await import("./autopilot/dispatcher.mjs");
          dispatcher.cancelAutopilotDispatch(runId);
        } catch (err) {
          log(`cancelTaskRun abort ${runId}: ${err?.message ?? err}`);
        }
        break;
      }

      case "cancelAutopilotDispatch": {
        const runId = command.runId;
        if (typeof runId !== "string" || runId.length === 0) {
          log("cancelAutopilotDispatch: missing runId, ignored");
          break;
        }
        try {
          const dispatcher = await import("./autopilot/dispatcher.mjs");
          const aborted = dispatcher.cancelAutopilotDispatch(runId);
          emit({
            type: "autopilotDispatchCancelled",
            id: command.id || null,
            runId,
            aborted,
          });
        } catch (err) {
          log(`cancelAutopilotDispatch ${runId}: ${err?.message ?? err}`);
          emit({
            type: "autopilotDispatchCancelled",
            id: command.id || null,
            runId,
            aborted: false,
            error: String(err?.message ?? err),
          });
        }
        break;
      }

      // Multica backend port (IMPL-003): create a task comment.
      // Forwards to tasks/comments.mjs so the bus subscribers fire (comment:created
      // → parse mentions → insert mention rows → publish mention:created).
      //
      // Payload shape:
      //   {type: 'createTaskComment', id, taskId, authorType, authorId?, bodyMd, kind?, taskRunId?}
      case "createTaskComment": {
        const {
          id: cmdId,
          taskId,
          authorType,
          authorId,
          bodyMd,
          kind,
          taskRunId,
        } = command;
        try {
          const comments = await import("./tasks/comments.mjs");
          const newId = comments.createComment({
            taskId,
            authorType,
            authorId,
            bodyMd,
            kind,
            taskRunId,
          });
          emit({
            type: "taskCommentCreated",
            id: cmdId || null,
            commentId: newId,
            taskId,
          });
        } catch (err) {
          log(`createTaskComment error: ${err?.message ?? err}`);
          emit({
            type: "taskCommentCreated",
            id: cmdId || null,
            error: String(err?.message ?? err),
          });
        }
        break;
      }

      // Multica backend port (IMPL-004): autopilot fire / accept / dismiss.
      // All three forward to sidecar/autopilot/runner.mjs which owns the
      // proposal state machine + bus publishes (consumed by routing.rs when
      // routing variants land).
      case "fireAutopilot": {
        const { id: cmdId, autopilotId, source } = command;
        if (typeof autopilotId !== "string" || autopilotId.length === 0) {
          const error = "fireAutopilot: autopilotId is required";
          log(error);
          emit({
            type: "autopilotFired",
            id: cmdId || null,
            autopilotId: autopilotId || null,
            success: false,
            error,
          });
          break;
        }
        try {
          const runner = await import("./autopilot/runner.mjs");
          const result = runner.fireAutopilot(autopilotId, {
            source: source || "manual",
          });
          emit({
            type: "autopilotFired",
            id: cmdId || null,
            autopilotId,
            autopilotRunId: result.autopilotRunId,
            status: result.status,
            success: true,
          });
        } catch (err) {
          log(`fireAutopilot error: ${err?.message ?? err}`);
          emit({
            type: "autopilotFired",
            id: cmdId || null,
            autopilotId,
            success: false,
            error: String(err?.message ?? err),
          });
        }
        break;
      }

      case "acceptAutopilotProposal": {
        const { id: cmdId, autopilotRunId } = command;
        if (typeof autopilotRunId !== "string" || autopilotRunId.length === 0) {
          const error = "acceptAutopilotProposal: autopilotRunId is required";
          log(error);
          emit({
            type: "autopilotProposalAccepted",
            id: cmdId || null,
            autopilotRunId: autopilotRunId || null,
            success: false,
            error,
          });
          break;
        }
        try {
          const runner = await import("./autopilot/runner.mjs");
          const result = runner.acceptProposal(autopilotRunId);
          emit({
            type: "autopilotProposalAccepted",
            id: cmdId || null,
            autopilotRunId,
            taskId: result.taskId,
            taskRunId: result.taskRunId,
            success: true,
          });
        } catch (err) {
          log(
            `acceptAutopilotProposal ${autopilotRunId}: ${err?.message ?? err}`,
          );
          emit({
            type: "autopilotProposalAccepted",
            id: cmdId || null,
            autopilotRunId,
            success: false,
            error: String(err?.message ?? err),
          });
        }
        break;
      }

      case "dismissAutopilotProposal": {
        const { id: cmdId, autopilotRunId, reason } = command;
        if (typeof autopilotRunId !== "string" || autopilotRunId.length === 0) {
          const error = "dismissAutopilotProposal: autopilotRunId is required";
          log(error);
          emit({
            type: "autopilotProposalDismissed",
            id: cmdId || null,
            autopilotRunId: autopilotRunId || null,
            success: false,
            error,
          });
          break;
        }
        try {
          const runner = await import("./autopilot/runner.mjs");
          runner.dismissProposal(autopilotRunId, { reason });
          emit({
            type: "autopilotProposalDismissed",
            id: cmdId || null,
            autopilotRunId,
            success: true,
          });
        } catch (err) {
          log(
            `dismissAutopilotProposal ${autopilotRunId}: ${err?.message ?? err}`,
          );
          emit({
            type: "autopilotProposalDismissed",
            id: cmdId || null,
            autopilotRunId,
            success: false,
            error: String(err?.message ?? err),
          });
        }
        break;
      }

      // Phase 5: Plugin management commands
      case "plugin_install": {
        const { id, sourcePath, scope, allowUnverifiedSource } = command;
        try {
          // P4-c gate: a local-path plugin is unverified provenance (not the curated
          // marketplace). Require an explicit opt-in — provenance honesty, not a
          // security control (no consent dialog yet; see PLAN-p4 §6).
          if (!allowUnverifiedSource) {
            throw new Error(
              "unverified source — a local-path plugin is not from the curated marketplace; pass allowUnverifiedSource to install it",
            );
          }
          const entry = await installPlugin(sourcePath, { scope });
          // P4-d: installPlugin now writes the integrity manifest at the registry
          // layer (no bolt-on needed here).
          emit({ type: "pluginResult", id, plugin: entry, success: true });
          // P3-c: refresh plugin agents (staging dir + DB index) without restart.
          await runAgentsReconcile({ cause: "plugin_change" });
        } catch (err) {
          emit({
            type: "pluginResult",
            id,
            success: false,
            error: err.message,
          });
        }
        break;
      }

      case "plugin_install_github": {
        const { id, repo, gitRef, scope, allowUnverifiedSource } = command;
        try {
          // P4-c gate: an arbitrary github repo is unverified provenance. Require
          // an explicit opt-in (the github install UI is, by definition, the
          // unverified entry point).
          if (!allowUnverifiedSource) {
            throw new Error(
              "unverified source — an arbitrary github repo is not from the curated marketplace; pass allowUnverifiedSource to install it",
            );
          }
          const entry = await installFromGithub(repo, { ref: gitRef, scope });
          // P4-d: installFromGithub → installPlugin writes the integrity manifest.
          emit({ type: "pluginResult", id, plugin: entry, success: true });
          // P3-c: refresh plugin agents (staging dir + DB index) without restart.
          await runAgentsReconcile({ cause: "plugin_change" });
        } catch (err) {
          emit({
            type: "pluginResult",
            id,
            success: false,
            error: err.message,
          });
        }
        break;
      }

      case "plugin_uninstall": {
        const { id, name } = command;
        try {
          await uninstallPlugin(name);
          emit({ type: "pluginResult", id, success: true });
          // P3-c: drop the plugin's agents (FK-safe soft-archive if they have
          // dependent runs/autopilots; otherwise removed from staging + DB).
          await runAgentsReconcile({ cause: "plugin_change" });
        } catch (err) {
          emit({
            type: "pluginResult",
            id,
            success: false,
            error: err.message,
          });
        }
        break;
      }

      case "plugin_update": {
        const { id, name, confirmAdvance } = command;
        try {
          // P4-b: pass the advance opt-in; an unverified github update without it
          // only reports `updateAvailable` (no silent HEAD pull).
          const entry = await updatePlugin(name, { confirmAdvance: !!confirmAdvance });
          emit({ type: "pluginResult", id, plugin: entry, success: true });
          // P3-c: a code update may add/remove/rename agents — re-materialize.
          await runAgentsReconcile({ cause: "plugin_change" });
        } catch (err) {
          emit({
            type: "pluginResult",
            id,
            success: false,
            error: err.message,
          });
        }
        break;
      }

      case "plugin_verify": {
        const { id, name } = command;
        try {
          const result = await verifyIntegrity(name);
          emit({ type: "pluginResult", id, integrity: result, success: true });
        } catch (err) {
          emit({
            type: "pluginResult",
            id,
            success: false,
            error: err.message,
          });
        }
        break;
      }

      case "plugin_toggle": {
        const { id, name, enabled } = command;
        try {
          setPluginEnabled(name, enabled);
          emit({ type: "pluginResult", id, success: true });
          // P3-c: enable/disable changes the enabled-plugin set discoverPlugins
          // returns — reconcile so the plugin's agents appear/soft-archive (D5).
          await runAgentsReconcile({ cause: "plugin_change" });
        } catch (err) {
          emit({
            type: "pluginResult",
            id,
            success: false,
            error: err.message,
          });
        }
        break;
      }

      case "plugin_install_marketplace": {
        const { id, marketplace, pluginDirName } = command;
        try {
          const { syncMarketplace } =
            await import("./plugins/marketplace-sync.mjs");
          syncMarketplace(marketplace); // Ensure repo is up to date
          const { installFromMarketplace } =
            await import("./plugins/plugin-registry.mjs");
          const entry = await installFromMarketplace(
            marketplace,
            pluginDirName,
          );
          emit({ type: "pluginResult", id, plugin: entry, success: true });
          // P3-c: refresh plugin agents (staging dir + DB index) without restart.
          await runAgentsReconcile({ cause: "plugin_change" });
        } catch (err) {
          emit({
            type: "pluginResult",
            id,
            success: false,
            error: err.message,
          });
        }
        break;
      }

      case "plugin_list_marketplace": {
        const { id, marketplace } = command;
        try {
          const { syncMarketplaceIfStale, listMarketplacePlugins } =
            await import("./plugins/marketplace-sync.mjs");
          let syncError;
          try {
            syncMarketplaceIfStale(marketplace);
          } catch (syncErr) {
            // A failed sync degrades to whatever clone exists (possibly none) —
            // the listing itself must not fail because the network did.
            syncError = syncErr?.message ?? String(syncErr);
            log(`plugin_list_marketplace: sync degraded — ${syncError}`);
          }
          const listing = listMarketplacePlugins(marketplace);
          const plugins = listing.map((p) => ({
            name: p.name,
            dirName: p.dirName,
            description: p.manifest?.description ?? "",
            version: p.manifest?.version,
            author: p.author ?? p.manifest?.author,
            keywords: p.keywords ?? p.manifest?.keywords ?? [],
            agentCount: p.agentCount ?? 0,
            skillCount: p.skillCount ?? 0,
            commandCount: p.commandCount ?? 0,
          }));
          emit({ type: "pluginResult", id, plugins, syncError, success: true });
        } catch (err) {
          emit({
            type: "pluginResult",
            id,
            success: false,
            error: err.message,
          });
        }
        break;
      }

      // IMPL-006: Clean up Pi session files when a conversation is deleted.
      // IMPL-008: Also remove structured continuity records (parent file,
      // subagent subtree, orphan tmp artifacts). Delegated to the exported
      // cleanupConversation() helper so the body is independently testable.
      case "cleanup_conversation": {
        await cleanupConversation(command, { log });
        break;
      }

      // Phase 6: Stop a running background SDK sub-agent
      case "stop_task": {
        const { id: requestId, task_id: taskId } = command;
        log(`Stopping background task ${taskId} (request=${requestId})`);
        try {
          const { cancelTask } = await import("./query/active-queries.mjs");
          if (typeof cancelTask === "function") {
            await cancelTask(taskId);
          } else {
            log(
              `cancelTask not available — task ${taskId} may not be stoppable`,
            );
          }
        } catch (err) {
          log(`Error stopping task ${taskId}: ${err.message}`);
        }
        break;
      }

      default:
        log(`Unknown command type: ${command.type}`);
    }
  } catch (error) {
    log(`Error parsing command: ${error.message}`);
  }
}

// =============================================================================
// Global Error Guards — prevent sidecar crashes from killing the Tauri app
// =============================================================================

process.on("uncaughtException", (err) => {
  // EPIPE means a pipe is broken — do NOT call emit() or we may recurse:
  // uncaughtException(EPIPE) → emit() → write() → EPIPE → uncaughtException → ...
  // Check BOTH err.code and err.message because MCP child process pipe errors
  // may arrive with message='write EPIPE' but code!='EPIPE' (e.g., code is undefined
  // or 'ERR_STREAM_WRITE' depending on the Node.js internal that propagated it).
  const isEpipe =
    err?.code === "EPIPE" || (err?.message && err.message.includes("EPIPE"));
  if (isEpipe) {
    // Log the full stack to identify WHICH pipe broke (stdout to Rust? SDK subprocess? MCP child?)
    console.error(
      `[sdk-runner] [CRASH-GUARD] EPIPE suppressed (code=${err?.code}, msg=${err?.message}). Stack: ${err.stack?.split("\n").slice(0, 6).join(" | ") || "no stack"}`,
    );
    return;
  }
  if (SentryNode && !isEpipe) {
    SentryNode.captureException(err, {
      tags: { handler: "uncaughtException" },
    });
  }
  log(`[CRASH-GUARD] Uncaught exception: ${err.message}`);
  if (err.stack) {
    log(
      `[CRASH-GUARD] Stack: ${err.stack.split("\n").slice(0, 5).join(" | ")}`,
    );
  }
  try {
    performCrashSweep({
      reason: "SIDECAR_CRASHED",
      subreason: "uncaughtException",
      message: err.message,
    });
  } catch (sweepErr) {
    try {
      log(`[CRASH-GUARD] sweep itself threw: ${sweepErr?.message}`);
    } catch {}
  }
  // Do NOT call process.exit() — keep the sidecar alive for future commands
});

process.on("unhandledRejection", (reason) => {
  // EPIPE rejection — pipe is dead, don't try to emit.
  // Check both .code and .message (see uncaughtException handler comment for why).
  const reasonMsg =
    reason instanceof Error ? reason.message : String(reason ?? "");
  const isEpipe = reason?.code === "EPIPE" || reasonMsg.includes("EPIPE");
  if (isEpipe) {
    console.error(
      `[sdk-runner] [CRASH-GUARD] EPIPE in unhandledRejection — suppressed (code=${reason?.code})`,
    );
    return;
  }
  if (SentryNode && !isEpipe) {
    SentryNode.captureException(
      reason instanceof Error ? reason : new Error(String(reason)),
      { tags: { handler: "unhandledRejection" } },
    );
  }
  const msg = reason instanceof Error ? reason.message : String(reason);
  const stack = reason instanceof Error ? reason.stack : undefined;
  log(`[CRASH-GUARD] Unhandled rejection: ${msg}`);
  if (stack) {
    log(`[CRASH-GUARD] Stack: ${stack.split("\n").slice(0, 5).join(" | ")}`);
  }
  try {
    performCrashSweep({
      reason: "SIDECAR_CRASHED",
      subreason: "unhandledRejection",
      message: msg,
    });
  } catch (sweepErr) {
    try {
      log(`[CRASH-GUARD] sweep itself threw: ${sweepErr?.message}`);
    } catch {}
  }
});

// =============================================================================
// Main Loop
// =============================================================================

async function main() {
  // IMPL-001 (WFS-bg-services-consolidation-2026-05-01): Start the parent-PID
  // watchdog FIRST — even before any logging — so that any failure during
  // sidecar init still leaves the watch armed and capable of self-terminating
  // when the Tauri parent crashes. Tauri's graceful-exit path
  // (RunEvent::ExitRequested + kill_on_drop) bypasses on crash / SIGKILL /
  // dev-restart, leaving 8 confirmed orphans across 7 days (forensic 2026-05-01).
  // The env var is set by Rust in src-tauri/src/sidecar/config.rs::configure_sidecar_env.
  if (process.env.ORION_PARENT_PID) {
    startParentWatch(process.env.ORION_PARENT_PID);
  }

  // Protocol-3 handshake (#584): the Rust reader requires hello and ready to
  // be the first two stdout lines. Boot init below (agents/mcp reconcile,
  // OAuth singleton) emits events — hold them until ready has been written.
  beginHostProtocolBootBuffer();

  const hostBirth = readHostBirthAttestation();
  log("SDK runner started");

  // Protocol-3 host-bound birth attestation. The exact active-database
  // publication is hashed from its immutable Rust-staged env snapshot and is
  // never copied onto the wire.
  emitHostHello(emit, hostBirth, {
    sdkVersion: SDK_VERSION,
    sidecarVersion: __sidecarPkg.version || "1.0.0",
  });

  // Ticket 3B: construct the process-wide publication controller from this
  // exact birth BEFORE readiness — no query/cron/bot/autopilot/utility ingress
  // may race ahead of the birth publication. Poisoning is fail-closed: the
  // host stops serving rather than continuing on a revoked publication.
  initializeActiveDatabasePublicationRuntime({
    birth: hostBirth,
    fatal: () => {
      log("Active database publication poisoned; terminating host");
      process.exit(1);
    },
  });

  // Register hook error emitter for observability
  globalThis.__hookErrorEmit = (event) => {
    emit({ type: "hookError", id: getCurrentRequestId(), ...event });
  };

  // Configure conversation context persistence (M-5 wiring)
  // Conversation context is Orion-authored (not SDK), shared across all queries in this process.
  // Store in app data dir (not prompts/ and not per-session dirs).
  // ORION_APP_DATA_DIR is set by config.rs (line 415) as a process env var.
  const appDataDir = process.env.ORION_APP_DATA_DIR;
  const contextBaseDir =
    appDataDir ||
    join(process.env.CLAUDE_PROJECT_DIR || process.cwd(), "prompts");

  // ISS-20260528-001: resolve the structured-continuity root ONCE at boot
  // (env-derived, process-stable) BEFORE the stdin loop. The module-level
  // `getContinuityRoot` closure shares this single value with every consumer
  // (conversation-context mirror below + the per-query engine deps in
  // processCommand). Null = continuity not configured; all consumers no-op.
  continuityRoot = resolveContinuityRootFromEnv();

  configureConversationContext({
    contextDir: join(contextBaseDir, "context"),
    continuityRoot,
  });

  // One-time migration: copy context files from prompts/context/ to appDataDir/context/
  // so existing conversations retain their recovery data after the migration.
  if (appDataDir) {
    const newContextDir = join(appDataDir, "context");
    const oldContextDir = join(
      process.env.CLAUDE_PROJECT_DIR || process.cwd(),
      "prompts",
      "context",
    );
    try {
      if (
        fsExists(oldContextDir) &&
        (!fsExists(newContextDir) || readdirSync(newContextDir).length === 0)
      ) {
        mkdirSync(newContextDir, { recursive: true });
        const files = readdirSync(oldContextDir).filter((f) =>
          f.endsWith(".json"),
        );
        for (const file of files) {
          copyFileSync(join(oldContextDir, file), join(newContextDir, file));
        }
        if (files.length > 0) {
          log(
            `[context-migration] Migrated ${files.length} context files from prompts/context/ to ${newContextDir}`,
          );
        }
      }
    } catch (err) {
      log(`[context-migration] Non-fatal: ${err?.message || err}`);
    }
  }

  cleanupStaleContextFiles();

  // Boot the MCP config snapshot (same code path the mcp_oauth_* handlers
  // use to refresh it — see config/mcp-config-snapshot.mjs).
  refreshMcpConfigSnapshot();
  oauthSingleton = getOAuthSingleton({
    cacheKey: "default",
    vaultRoot: process.env.ORION_VAULT_ROOT || null,
    log: (message) => log(message),
    emit: (event) => {
      if (event?.type === "mcpOAuthRedirect") {
        emit({ ...event, type: "mcpOAuthLaunchBrowser" });
        return;
      }
      emit(event);
    },
  });

  // #609 (owner decision 2026-08-19): the boot-time 7-day stale-session sweep
  // (IMPL-006 `cleanupStaleSessions`) was DELETED. Conversation JSONL is
  // permanent — pruning it silently emptied the model's memory of any chat
  // idle >7 days while SQLite kept rendering the messages. Only the
  // user-initiated conversation delete removes a session directory.

  // WFS-agent-folder-unification IMPL-009: runtime auto-migration for legacy
  // <vault>/.orion/agents/*.md → <vault>/agents/<slug>/ (D3). Runs BEFORE the
  // first reconcile so initLoader picks up the canonical layout in a single
  // pass. Idempotent via marker file. Non-fatal on failure (DB always has
  // built-in agents at minimum).
  try {
    const vaultRootForBoot = process.env.ORION_VAULT_ROOT || null;
    if (vaultRootForBoot) {
      const migrationResult = await runAgentsRuntimeMigration(
        vaultRootForBoot,
        { log },
      );
      if (migrationResult.migrated > 0 || migrationResult.reason === "error") {
        emit({
          type: "agentMigrationComplete",
          cause: "boot",
          migrated: migrationResult.migrated,
          skipped: migrationResult.skipped,
          reason: migrationResult.reason,
          backupDir: migrationResult.backupDir,
          archiveDir: migrationResult.archiveDir,
          error: migrationResult.error
            ? String(migrationResult.error.message ?? migrationResult.error)
            : undefined,
        });
      }
    }
  } catch (err) {
    log(`[agents-migrate] boot threw (non-fatal): ${err?.message ?? err}`);
  }

  // WFS-agent-folder-unification IMPL-005: reconcile the agents DB table
  // against the layered filesystem (built-in + vault). Runs in-process, no
  // script subprocess. Idempotent (D7 INSERT OR REPLACE), non-fatal on
  // failure (errors are logged + emitted but do not block startup).
  await runAgentsReconcile({ cause: "boot" });
  await runMcpIndexReconcile({ cause: "boot" });

  log("Conversation context persistence configured");

  const rl = readline.createInterface({
    input: process.stdin,
    // NOTE: output omitted intentionally — stdout is reserved for IPC protocol (emit.mjs).
    // Binding readline output to stdout creates an unguarded write path that can trigger
    // EPIPE when the Rust pipe is closed (e.g. during sidecar eviction).
    terminal: false,
  });

  rl.on("line", (line) => {
    if (line.trim()) {
      processCommand(line);
    }
  });

  // P0-2 (PLAN-mcp-production-grade-connection): readiness handshake. By this
  // point the OAuth singleton + MCP config snapshot + agents reconcile are
  // wired AND the stdin line handler above is live, so control commands
  // (OAuth/status) will be consumed immediately. Rust latches this `ready`
  // signal and waits on it before sending OAuth commands, eliminating the
  // cold-boot race (a cold `__system__` spawn returns its handle long before
  // this point). Unlike `hello` (emitted at main() start, before init), `ready`
  // means "fully initialised and reading stdin".
  emitHostReady(emit, hostBirth);
  // Ready is on the wire — release everything boot init held back, in order.
  flushHostProtocolBootBuffer();

  // Graceful shutdown with Langfuse flush
  const toolSpanCleanupInterval = createToolSpanCleanupInterval();
  async function gracefulShutdown() {
    log("Shutting down...");

    // Stop flush timer
    if (langfuseState.flushController) {
      langfuseState.flushController.stop();
      langfuseState.flushController = null;
    }

    // Clear cleanup intervals
    clearInterval(toolSpanCleanupInterval);
    cleanupPending();

    // Flush conversation context to disk before exit
    flushConversationContext();

    if (oauthSingleton) {
      await oauthSingleton.shutdown().catch((err) => {
        log(`OAuth singleton shutdown failed: ${err?.message ?? err}`);
      });
    }

    // Phase 4: Kill active background delegations
    try {
      const { killAllDelegations } =
        await import("./ccw/services/delegation-manager.mjs");
      killAllDelegations();
    } catch {
      /* delegation-manager not loaded — nothing to clean up */
    }

    // Flush Langfuse
    const processor = getLangfuseProcessor();
    const client = getLangfuseClient();

    if (processor) {
      await processor.forceFlush();
      await processor.shutdown();
      log("Langfuse v4 traces flushed");
    }
    if (client) {
      await client.flush();
      log("Langfuse client flushed");
    }
    process.exit(0);
  }

  rl.on("close", async () => {
    log("SDK runner shutting down");
    // Flush conversation context to disk before exit
    flushConversationContext();

    if (oauthSingleton) {
      await oauthSingleton.shutdown().catch((err) => {
        log(`OAuth singleton shutdown failed: ${err?.message ?? err}`);
      });
    }

    // IMPL-6 (re-homed by Spec 5 M14): dispose all cached Pi sessions via
    // the host — the SOLE sanctioned pi-live-session-cache caller. F7: a
    // host load failure means the shutdown eviction was SKIPPED — log it.
    try {
      const { removeAllPiSessions } = await import(
        "./engine/pi-session-host.mjs"
      );
      removeAllPiSessions("shutdown");
    } catch (err) {
      console.error(
        `[pi-session-host:evict] shutdown eviction skipped — host import failed: ${err?.message ?? err}`,
      );
    }

    // Phase 4: Kill active background delegations
    try {
      const { killAllDelegations } =
        await import("./ccw/services/delegation-manager.mjs");
      killAllDelegations();
    } catch {
      /* delegation-manager not loaded — nothing to clean up */
    }
    const processor = getLangfuseProcessor();
    const client = getLangfuseClient();

    if (processor) {
      await processor.forceFlush();
      await processor.shutdown();
    }
    if (client) {
      await client.flush();
    }
    process.exit(0);
  });

  onShutdown(gracefulShutdown);
}

// Re-export for backward compatibility (tests import these from sdk-runner.mjs)
export { isTaskTool } from "./subagent/detection.mjs";

if (isDirectExecution(import.meta.url, process.argv[1])) {
  main();
}
