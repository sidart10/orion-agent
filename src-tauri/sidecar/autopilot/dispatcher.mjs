import { createRequire } from "module";
import { join } from "path";
import { resolveAgent } from "../agents/resolver.mjs";
import {
  DEFAULT_MODEL,
  BACKGROUND_MODEL_DEFAULTS,
} from "../config/constants.mjs";
import {
  routeModel,
  isOpenAiResponsesModel,
} from "../engine/model-router.mjs";
import {
  loadBackgroundPathGrantSnapshot,
  loadBackgroundRuleSnapshot,
} from "../permissions/rule-snapshot-store.mjs";
import { buildOrionSystemPrompt } from "../engine/pi-system-prompt.mjs";
// Settings → Account display_name — parity with Claude autopilot dispatch,
// which flows through the sidecar's top-level system-prompt builder.
import {
  buildUserIdentitySection,
  readDisplayNameLive,
} from "../lib/user-identity-section.mjs";
import { filterCronUnsafeServers } from "../lib/mcp-cron-filter.mjs";
import { getOrionHome } from "../lib/paths.mjs";
import { loadFullSystemPrompt, loadToolsDoc } from "../prompts/loader.mjs";
import { buildAutopilotSkillsPaths } from "./skill-paths.mjs";
import {
  getActiveQuery as _getActiveQuery,
  setActiveQuery as _setActiveQuery,
  deleteActiveQuery as _deleteActiveQuery,
} from "../query/active-queries.mjs";
import { appendMessage } from "../tasks/message-log.mjs";
import { createComment } from "../tasks/comments.mjs";
import { getRun, updateStatus } from "../tasks/runs.mjs";

const _require = createRequire(import.meta.url);

const _autopilotAbortControllers = new Map();

function openDb(explicitPath) {
  const dbPath = explicitPath || process.env.ORION_DB_PATH;
  if (!dbPath) return null;
  try {
    const { DatabaseSync } = _require("node:sqlite");
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.exec("PRAGMA foreign_keys = ON");
    } catch {
      /* non-fatal */
    }
    return db;
  } catch {
    return null;
  }
}

function readAutopilotName(autopilotId) {
  const db = openDb();
  if (!db) return autopilotId;
  try {
    const row = db
      .prepare("SELECT name FROM autopilots WHERE id = ?")
      .get(autopilotId);
    return row?.name ? String(row.name) : autopilotId;
  } catch {
    return autopilotId;
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

function getEffectiveModel(resolved) {
  const configured = String(resolved?.agent?.model || "").trim();
  if (configured) return configured;
  return BACKGROUND_MODEL_DEFAULTS.cron_default_model || DEFAULT_MODEL;
}

function buildDispatchPrompt(prompt, resolved, source, now) {
  const trimmed = typeof prompt === "string" ? prompt.trim() : "";
  if (trimmed) return trimmed;

  const agentDefault = String(
    resolved?.agent?.description || resolved?.agent?.name || "",
  ).trim();
  if (agentDefault) return agentDefault;

  return `${String(prompt || "Autopilot task")} - triggered ${source} at ${now}`;
}

function normalizeMcpServers(mcpConfig) {
  if (!mcpConfig || typeof mcpConfig !== "object") return null;
  if (
    mcpConfig.mcpServers &&
    typeof mcpConfig.mcpServers === "object" &&
    !Array.isArray(mcpConfig.mcpServers)
  ) {
    return mcpConfig.mcpServers;
  }
  if (!Array.isArray(mcpConfig)) {
    return mcpConfig;
  }
  return null;
}

function isAbortError(err, controller) {
  if (controller?.signal?.aborted) return true;
  const message = String(err?.message || err || "");
  return err?.name === "AbortError" || /abort|cancel/i.test(message);
}

async function insertDispatchComment({ taskId, taskRunId, autopilotId, source }) {
  const autopilotName = readAutopilotName(autopilotId);
  createComment({
    taskId,
    authorType: "system",
    authorId: "system",
    bodyMd: `Dispatched by autopilot ${autopilotName} via ${source}`,
    kind: "system",
    taskRunId,
  });
}

async function runPiDispatch({
  controller,
  taskRunId,
  route,
  prompt,
  resolved,
  requestId,
  conversationId,
  activeRules,
  pathGrants = [],
}) {
  const orionDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const promptsDir = join(orionDir, "prompts");
  const vaultRoot = getOrionHome();
  const skillsPaths = buildAutopilotSkillsPaths(orionDir, vaultRoot);
  void skillsPaths;

  // P0-14 (sixth-pass premortem): autopilot dispatch runs in a browser-absent
  // context (sessionType: 'cron' below). Without filtering, a vault with
  // HTTP/OAuth MCP servers in `.mcp.json` would hand the full unfiltered map
  // to the host's ExternalMcpManager — first call to such a server would
  // trigger OAuth → no browser → silent hang forever. Single source of truth
  // lives in lib/mcp-cron-filter.mjs; cron/context.mjs imports the same
  // helper. Spec 6 (B4 — M16): the FILTERED config is threaded into the host
  // (ctx.mcpConfig); the host's entrypoint-aware manager gate builds the
  // manager and its per-turn finally closeAll covers it (D5) — the
  // dispatcher no longer owns a manager lifecycle.
  const rawMcpServers = normalizeMcpServers(resolved.mcpConfig);
  const { filtered: mcpServers } = filterCronUnsafeServers(
    rawMcpServers,
    () => {},
  );
  const externallyDefinedServers = new Set(Object.keys(mcpServers || {}));

  const emit = () => {};
  // Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29): mirror the
  // interactive Pi path — pin proxy mode to the route here so the system
  // prompt and translation reminder stay symmetric with handler.mjs.
  const proxyInternalMcp = isOpenAiResponsesModel(route);

  // Spec 6 (B4 — M14): sidecar-minted fail-closed background authority
  // replaces the "no Rust-issued RunPolicyContext" gap. Rules come from the
  // Rust-persisted background rule store (loadBackgroundRuleSnapshot at the
  // dispatch entry); the vault root is the containment.
  const { mintBackgroundRunPolicyContext, buildBackgroundCanUseTool } =
    await import("../permissions/background-policy.mjs");
  const runPolicyContext = mintBackgroundRunPolicyContext({
    containmentRoot: vaultRoot,
    sessionType: "cron",
    entrypoint: "autopilot",
    activeRules,
    pathGrants,
  });
  const hostCwd = runPolicyContext.executionCwd;
  const autopilotInternalServers = new Set([
    "orion",
    "canvas",
    "orion-tools",
  ]);
  const boundCanUseTool = buildBackgroundCanUseTool(runPolicyContext, {
    requestId,
    conversationId,
    internalServers: autopilotInternalServers,
    externallyDefinedServers,
  });

  let personality = [
    loadFullSystemPrompt(promptsDir, { engine: "pi" }),
    String(resolved.systemPrompt || "").trim(),
  ]
    .filter(Boolean)
    .join("\n\n");

  // Phase 5b: inject the Pi-only `mcp__*` → `mcp({ tool, args })`
  // translation reminder when the proxy is active so autopilot agents /
  // command bodies that still reference the bridged tool names work
  // without per-prompt rewrites. Mirrors handler.mjs Phase 5b wiring.
  if (proxyInternalMcp) {
    try {
      const { readFileSync } = await import("node:fs");
      const reminderPath = join(
        promptsDir,
        "system-reminders",
        "pi-mcp-proxy-translation.md",
      );
      const reminderBody = readFileSync(reminderPath, "utf8");
      personality = `${personality}\n\n${reminderBody}`;
    } catch {
      // non-fatal — reminder is best-effort UX guidance
    }
  }

  // T2 (WFS-pi-auto-memory-parity-2026-05-03): compute the auto-memory
  // directory for autopilot Pi dispatch. NOT getOrionHome() — null-when-no-
  // vault fallback per constraint C2 (Tiger 6 / vault-migration rule).
  const envVaultRoot = process.env.ORION_VAULT_ROOT || null;
  const memoryDir = envVaultRoot
    ? join(envVaultRoot, ".orion", "memory")
    : null;
  // Spec 6 (B4): the prompt is assembled by a BUILDER the host invokes with
  // ITS computed tool docs (function-form systemPromptOverride) — the
  // autopilot prompt keeps documenting the live tool surface (residue +
  // package tools) without the dispatcher building any tools itself.
  const buildAutopilotPrompt = ({ customToolDocs, mcpToolDefs }) =>
    buildOrionSystemPrompt({
      personality,
      systemToolsProse: loadToolsDoc(promptsDir, { engine: "pi" }),
      agentCatalog: null,
      webServers: [],
      hasInternalProxy: proxyInternalMcp,
      internalToolCatalog: proxyInternalMcp ? mcpToolDefs : undefined,
      vaultRoot,
      customToolDocs,
      crossEngineContext: null,
      memoryDir,
      userIdentitySection: buildUserIdentitySection(readDisplayNameLive()),
    });

  // Spec 7 (C1/M9): per-dispatch neutral catalog, EXPLICIT empty plugin
  // override (zero background surface delta; real digest for Task 13).
  // The filterCronUnsafeServers pre-filter on mcpConfig above is untouched.
  let autopilotMcpCatalog = null;
  try {
    const { buildNeutralMcpCatalog } = await import(
      "../query/neutral-mcp-catalog.mjs"
    );
    autopilotMcpCatalog = await buildNeutralMcpCatalog(
      {
        id: requestId,
        options: { conversationId, sessionType: "cron" },
        orionDir,
        effectiveCwd: hostCwd,
        registryCliSlugs: [],
        disabledCliTools: new Set(),
        oauthSingleton: null,
        installedPlugins: [],
      },
      { activeMemoryBridges: new Map() },
    );
  } catch {
    // Non-fatal: the host can construct the same internal surface without a
    // precomputed digest if catalog assembly is unavailable.
  }

  const autopilotCtx = {
    id: requestId,
    command: { prompt },
    options: {
      conversationId,
      sessionType: "cron",
      effort: "low",
      capabilities: {},
      preCreatedTaskRunId: taskRunId,
    },
    route,
    startTime: performance.now(),
    effectiveCwd: hostCwd,
    runPolicyContext,
    orionDir,
    orionHome: vaultRoot,
    cliConfigPath: null,
    // M16: pre-filtered external config — the host builds + closes the
    // manager (entrypoint-aware gate).
    mcpConfig:
      mcpServers && Object.keys(mcpServers).length > 0
        ? { mcpServers }
        : null,
    installedPlugins: [],
    pluginToolDefs: [],
    subagentWriter: null,
    webServersEnabled: [],
    webMcpServers: {},
    activeMemoryBridges: new Map(),
    langfuseEnabled: false,
    startObs: null,
    internalServers: autopilotInternalServers,
    externallyDefinedServers,
    // Spec 7 (C1/M9): the per-dispatch catalog + its REAL digest.
    mcpCatalog: autopilotMcpCatalog,
    mcpSurfaceDigest: autopilotMcpCatalog?.surfaceDigest ?? null,
    nativeCliSlugs: [],
    disabledCliTools: [],
    systemPromptOverride: buildAutopilotPrompt,
    needsComposio: true,
    // M20: autopilot keeps the lifecycle default 'pi' prefix (PRESERVED —
    // deliberately no new prefix; re-prefix is out of Spec 6 scope).
    usageReportPrefix: null,
    isContinue: false,
  };
  const { runPiSession } = await import("../engine/pi-session-host.mjs");
  await runPiSession({
    entrypoint: "autopilot",
    command: autopilotCtx.command,
    route,
    runPolicyContext,
    cwd: hostCwd,
    sessionType: "cron",
    userAvailable: false,
    toolProfile: "standard",
    packageProfile: "standard",
    hookProfile: "standard",
    // T3-parity: the dispatcher's controller reaches the host abort seam
    // (B1) — the old activeClose interception is retired with it.
    abortSignal: controller.signal,
    deps: {
      ctx: autopilotCtx,
      perms: { boundCanUseTool, runPolicyContext },
      engine: {
        setActiveQuery: _setActiveQuery,
        deleteActiveQuery: _deleteActiveQuery,
        generateTitle: () => Promise.resolve(),
        checkBalanceWarning: () => {},
        getTurnCount: () => 0,
        getAndIncrementTurn: () => 1,
        trackModelSwitch: () => {},
        getContinuityRoot: null,
      },
      piEmit: emit,
    },
  });
}

async function finalizeDispatchError(taskRunId, err, controller) {
  const message = String(err?.message || err || "Autopilot dispatch failed");
  const run = getRun(taskRunId);
  const terminal = new Set(["completed", "failed", "cancelled"]);

  if (terminal.has(run?.status || "") && run?.status !== "running") {
    return;
  }

  if (isAbortError(err, controller) || run?.status === "cancelled") {
    try {
      updateStatus(taskRunId, "cancelled");
    } catch {
      /* ignore double-cancel / terminal races */
    }
    return;
  }

  try {
    updateStatus(taskRunId, "failed");
  } catch {
    /* ignore invalid-transition races */
  }
  appendMessage({
    taskRunId,
    type: "error",
    content: message,
    isError: true,
  });
}

/**
 * Dispatch an autopilot-created task run through the Pi lifecycle.
 *
 * @param {object} params
 * @param {string} params.taskRunId
 * @param {string} params.taskId
 * @param {string} params.autopilotId
 * @param {string} params.agentSlug
 * @param {string} params.prompt
 * @param {string} params.source
 * @param {string} [params.model]
 */
export async function dispatchAutopilotRun({
  taskRunId,
  taskId,
  autopilotId,
  agentSlug,
  prompt,
  source,
  model,
}) {
  const controller = new AbortController();
  _autopilotAbortControllers.set(taskRunId, controller);

  const requestId = `autopilot_${taskRunId}`;
  const conversationId = requestId;

  try {
    const resolved = resolveAgent(
      typeof agentSlug === "string" && agentSlug.startsWith("agent_")
        ? agentSlug.slice(6)
        : agentSlug,
    );
    if (!resolved) {
      throw new Error(
        `dispatchAutopilotRun: agent slug "${agentSlug}" could not be resolved`,
      );
    }

    const effectiveModel = String(model || "").trim() || getEffectiveModel(resolved);
    const route = routeModel(effectiveModel);
    const runtimePrompt = buildDispatchPrompt(
      prompt,
      resolved,
      source,
      new Date().toISOString(),
    );
    const activeRules = loadBackgroundRuleSnapshot({ projectPath: null });
    const pathGrants = loadBackgroundPathGrantSnapshot({ projectPath: null });

    try {
      await insertDispatchComment({
        taskId,
        taskRunId,
        autopilotId,
        source,
      });
    } catch {
      /* non-fatal activity trail */
    }

    if (controller.signal.aborted) {
      throw new Error("Autopilot dispatch aborted before query start");
    }

    await runPiDispatch({
      controller,
      taskRunId,
      route,
      prompt: runtimePrompt,
      resolved,
      requestId,
      conversationId,
      activeRules,
      pathGrants,
    });
  } catch (err) {
    await finalizeDispatchError(taskRunId, err, controller);
    throw err;
  } finally {
    _autopilotAbortControllers.delete(taskRunId);
  }
}

export function cancelAutopilotDispatch(taskRunId) {
  const controller = _autopilotAbortControllers.get(taskRunId);
  if (!controller) return false;
  controller.abort(new Error(`Autopilot dispatch cancelled for ${taskRunId}`));
  return true;
}

export const __TEST_ONLY__ = {
  clearAbortControllers() {
    _autopilotAbortControllers.clear();
  },
  getAbortControllerCount() {
    return _autopilotAbortControllers.size;
  },
  setAbortController(taskRunId, controller) {
    _autopilotAbortControllers.set(taskRunId, controller);
  },
  deleteAbortController(taskRunId) {
    _autopilotAbortControllers.delete(taskRunId);
  },
};
