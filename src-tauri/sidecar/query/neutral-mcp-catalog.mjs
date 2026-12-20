/**
 * buildNeutralMcpCatalog — the ENGINE-NEUTRAL MCP catalog for a single query
 * (Spec 2 / mega-plan Task 5; replaces query/assemble-mcp-servers.mjs).
 *
 * This module NEVER imports the removed `@anthropic-ai/claude-agent-sdk` and never
 * constructs SDK objects. It produces raw data + callable Orion services:
 *
 *   - `internalToolGroups` — Map<serverName, {source, version?, tools}> of
 *     RAW tool defs ({name, description, schema (zod), handler,
 *     annotations?}) from the four Orion factories' `buildXToolDefs`
 *     builders plus plugin script tools. The Pi bridge consumes these raw
 *     shapes directly; the SDK tool()/createSdkMcpServer wrapper that used to
 *     consume them was deleted with the Claude runtime (Spec 9 Task 12).
 *   - `externalConfig` — the loadMcpConfig result with `mcpServers`
 *     replaced by the curated + health-gated (UNINJECTED) map. Outer object
 *     is NEW; surviving entries keep reference identity; the loaded config
 *     is never mutated. The Pi engine consumes this whole object (parity by
 *     construction — the old `mcp.mcpConfig` contract, byte-identical).
 *   - `webServers` — plain stdio defs for Exa/Firecrawl (already
 *     engine-neutral; Claude spreads them verbatim, Pi registers them with
 *     its ExternalMcpManager).
 *
 * Load-bearing branches carried over from assemble-mcp-servers.mjs:
 *
 *   C3 — `internalServerNames` is the closure-captured auto-trust Set for
 *        canUseTool. It is now computed DECLARATIVELY (a name is added when
 *        its group/def is successfully built) instead of being observed via
 *        a trackingCreateServer side effect — same membership, same
 *        insertion order, same by-reference threading into
 *        buildPermissionContext. It MUST be fully populated before
 *        buildPermissionContext binds it.
 *
 *   H1 — `spawn_session` is gated by NON-REGISTRATION (Option A). The gate
 *        context (sessionType/spawnDepth/allowSpawn) threads into
 *        `buildMemoryToolDefs`, whose factory includes the tool only when
 *        allowSpawn === true. `spawnGate` is computed even when the memory
 *        builder fails.
 *
 *   R-β1 — `activeMemoryBridges.set(id, bridge)` runs BEFORE the memory
 *        defs builder is invoked, so a builder throw leaves the entry in
 *        place for the orchestrator's finally-delete. The Map is a
 *        PARAMETER (never rebound) — concurrent queries share it, each
 *        keyed by its own request id.
 *
 *   G19 — `externallyDefinedServerNames` is computed from the RAW loaded
 *        config BEFORE any filtering, so the permission de-trust covers
 *        chat-disabled and health-gated names too.
 *
 *   LOCKED external pipeline order: curate(chat, interactive-only) →
 *        cron filter (input = RAW map) → detectBrokenOAuth (interactive +
 *        singleton only; fail-open) → brokenAuth health-gate → probe
 *        health-gate. Filters return new maps and never mutate. OAuth
 *        header INJECTION is not performed here; `oauth.brokenServers` +
 *        `oauth.singleton` carry what a consumer needs WITHOUT copying any
 *        token material into the catalog.
 *
 * @typedef {Object} NeutralMcpCatalogCtx
 * @property {string} id
 * @property {object} options
 * @property {string} orionDir
 * @property {string} effectiveCwd
 * @property {string[]} [registryCliSlugs]
 * @property {Set<string>} [disabledCliTools]
 * @property {object | null} [oauthSingleton]
 *
 * @typedef {Object} NeutralMcpCatalogDeps
 * @property {Map<string, { invoke: Function, handleResult: Function }>} activeMemoryBridges
 */

import { join } from "path";
import {
  existsSync as fsExistsSync,
  readFileSync as fsReadFileSync,
  readdirSync,
} from "fs";
import { createHash } from "crypto";
import { z } from "zod";

import { emit, log } from "../protocol/emit.mjs";
import {
  loadMcpConfig,
  serverHasRequiredEnvVars,
} from "../config/mcp-loader.mjs";
import { filterCronUnsafeServers } from "../lib/mcp-cron-filter.mjs";
import {
  filterChatDisabledServers,
  filterProbeUnhealthyServers,
  filterUnhealthyServers,
} from "../lib/mcp-chat-filter.mjs";
import { loadMcpProbeHealthSnapshot } from "../config/mcp-probe-store.mjs";
import { RESERVED_MCP_SERVERS } from "../plugins/constants.mjs";

/**
 * @param {NeutralMcpCatalogCtx} ctx
 * @param {NeutralMcpCatalogDeps} deps
 */
export async function buildNeutralMcpCatalog(ctx, deps) {
  const {
    id,
    options,
    orionDir,
    effectiveCwd,
    registryCliSlugs = [],
    disabledCliTools = new Set(),
    oauthSingleton = null,
  } = ctx;
  const { activeMemoryBridges } = deps;

  // C3 — declarative auto-trust set. Names are added at the SAME points (and
  // in the same order) the old trackingCreateServer/trust-loop did, so the
  // membership, the insertion order, and the "auto-trusted" log line are
  // unchanged. Handed BY REFERENCE to buildPermissionContext.
  const internalServerNames = new Set();

  /** @type {Map<string, {source: "orion"|"plugin", version?: string, tools: Array}>} */
  const internalToolGroups = new Map();

  // --- Plugin System ---
  // Seed bundled plugins on first run, then discover all installed plugins.
  // Spec 7 (C1/M9): an EXPLICIT `ctx.installedPlugins` array overrides
  // internal discovery entirely — background entrypoints (cron/autopilot)
  // pass `[]` so their catalogs carry ZERO plugin groups (zero background
  // surface delta) while still producing a real surfaceDigest. Absent
  // override = today's discovery path, byte-identical (chat unchanged).
  let installedPlugins = [];
  if (Array.isArray(ctx.installedPlugins)) {
    installedPlugins = ctx.installedPlugins;
  } else {
    try {
      const { seedBundledPlugins, syncBundledPlugins, discoverPlugins } =
        await import("../plugins/plugin-loader.mjs");
      await seedBundledPlugins(orionDir);
      await syncBundledPlugins(orionDir);
      installedPlugins = await discoverPlugins();
    } catch (err) {
      log(
        `[plugins] Failed to discover plugins: ${err?.message || String(err)}`,
      );
    }
  }

  // TRUST-ONLY pass for plugin MCP servers (Phase 0B)
  // SDK starts plugin MCP servers natively via --plugin-dir. Orion only needs to register
  // server names in internalServerNames for canUseTool auto-trust. The SDK emits plugin
  // tool names as mcp__plugin_{name}_{server}__{tool} — the internal
  // `plugin:{name}:{server}` id is sanitized to underscores before any tool name is
  // emitted, so we trust both the raw server name and the sanitized form (G20).
  const pluginServerOwners = new Map();
  // F2 (Spec 5 / M18-plugin-def-gap): retain the surviving plugin server
  // def BODIES (RAW pre-expansion config — placeholders, never expanded
  // secret values) so the surface digest covers in-place def edits.
  // mergePiMcpServers feeds these defs to the session manager, so a body
  // change must move `surfaceDigest` like every other def change.
  const pluginMcpServers = {};
  for (const plugin of installedPlugins) {
    const pluginMcpPath = join(plugin.path, ".mcp.json");
    if (!fsExistsSync(pluginMcpPath)) continue;
    try {
      const pluginMcp = JSON.parse(fsReadFileSync(pluginMcpPath, "utf-8"));
      for (const [serverName, serverConfig] of Object.entries(
        pluginMcp.mcpServers || {},
      )) {
        if (serverConfig.disabled === true) {
          log(
            `[plugins] Skipping MCP server "${serverName}" from plugin "${plugin.name}" (disabled)`,
          );
          continue;
        }

        // Check env vars on RAW config (before expansion). expandEnvVars replaces missing
        // ${VAR} with '' — checking after expansion would always pass (T5 fix).
        // CLAUDE_PLUGIN_ROOT is expanded by the SDK natively, so treat it as available:
        const configWithPluginRoot = JSON.stringify(serverConfig).replace(
          /\$\{CLAUDE_PLUGIN_ROOT\}/g,
          "__AVAILABLE__",
        );
        const parsedForCheck = JSON.parse(configWithPluginRoot);
        if (!serverHasRequiredEnvVars(parsedForCheck)) {
          log(
            `[plugins] Skipping MCP server "${serverName}" from plugin "${plugin.name}" (missing env vars)`,
          );
          continue;
        }

        if (pluginServerOwners.has(serverName)) {
          log(
            `[plugins] WARNING: MCP server "${serverName}" defined by both "${pluginServerOwners.get(serverName)}" and "${plugin.name}" -- using first`,
          );
          continue;
        }
        if (
          RESERVED_MCP_SERVERS.has(serverName) ||
          internalServerNames.has(serverName)
        ) {
          log(
            `[plugins] WARNING: Plugin "${plugin.name}" MCP server "${serverName}" collides with built-in -- skipping`,
          );
          continue;
        }

        pluginServerOwners.set(serverName, plugin.name);
        pluginMcpServers[serverName] = serverConfig;
        // Trust BOTH the raw name AND the SDK-sanitized form (G20 — the
        // SDK sanitizes the `plugin:{name}:{server}` id to underscores
        // before emitting tool names, so the colon form can never match
        // a parsed server name):
        internalServerNames.add(serverName);
        internalServerNames.add(
          `plugin:${plugin.name}:${serverName}`.replace(/[^a-zA-Z0-9_-]/g, "_"),
        );
        log(
          `[plugins] Trusting MCP server "${serverName}" from plugin "${plugin.name}"`,
        );
      }
    } catch (e) {
      log(
        `[plugins] Failed to read ${plugin.name}/.mcp.json: ${e.message}`,
      );
    }
  }

  // Register plugin agent names for subagent detection (cosmetic display names)
  if (installedPlugins.length > 0) {
    const pluginAgentNames = [];
    for (const plugin of installedPlugins) {
      const agentsDir = join(plugin.path, "agents");
      if (fsExistsSync(agentsDir)) {
        try {
          const agentFiles = readdirSync(agentsDir)
            .filter((f) => f.endsWith(".md"))
            .map((f) => f.replace(/\.md$/, ""));
          pluginAgentNames.push(...agentFiles);
        } catch {
          /* ignore read errors */
        }
      }
    }
    if (pluginAgentNames.length > 0) {
      const { registerAgentKeywords } =
        await import("../subagent/detection.mjs");
      registerAgentKeywords(pluginAgentNames);
      log(
        `[plugins] Registered ${pluginAgentNames.length} plugin agent keywords: ${pluginAgentNames.join(", ")}`,
      );
    }
  }

  // Load plugin script-backed tools (Phase 7).
  //
  // P3-f (dual-engine plugins): capture the RAW tool defs once via a capturing
  // `tool` factory ({name, description, schema, handler}). Both engines share
  // the SAME handler closures: the Claude adapter wraps these raw defs into
  // SDK tool() objects per-plugin; the Pi bridge consumes them directly (the
  // R2 dedup bypass in pi-tools.mjs preserves the full
  // `mcp__plugin-{name}__{tool}` name).
  if (installedPlugins.length > 0) {
    try {
      const { loadPluginTools } =
        await import("../plugins/tool-loader.mjs");
      // Capturing factory: record raw defs without building SDK objects.
      // (Plugin tool loaders use the 4-arg tool() form — no annotations.)
      const capturingTool = (name, description, schema, handler) => ({
        name,
        description,
        schema,
        handler,
      });
      const pluginToolMap = loadPluginTools(installedPlugins, {
        log,
        tool: capturingTool,
        cwd: effectiveCwd,
        orionDir,
      });

      // One group per plugin (collision guard). NOTE the sanitize regex here
      // ([^a-z0-9-]/gi → '-', lowercased) is DIFFERENT from the G20 trust
      // regex above ([^a-zA-Z0-9_-] → '_') — both preserved on purpose.
      for (const [pluginName, rawTools] of pluginToolMap) {
        const sanitizedName = `plugin-${pluginName.replace(/[^a-z0-9-]/gi, "-").toLowerCase()}`;
        if (
          internalToolGroups.has(sanitizedName) ||
          internalServerNames.has(sanitizedName)
        ) {
          log(
            `[plugin-tools] SKIP: server name "${sanitizedName}" already exists (collision from plugin "${pluginName}")`,
          );
          continue;
        }
        internalToolGroups.set(sanitizedName, {
          source: "plugin",
          tools: rawTools,
        });
        internalServerNames.add(sanitizedName);
        log(
          `[plugin-tools] Created MCP server "${sanitizedName}" with ${rawTools.length} tools`,
        );
      }
    } catch (e) {
      log(`[plugin-tools] Failed to load plugin tools: ${e.message}`);
    }
  }

  // Phase 4: Scan plugin skills for autocomplete metadata
  const pluginSkillMap = new Map();
  if (installedPlugins.length > 0) {
    for (const plugin of installedPlugins) {
      const skillsDir = join(plugin.path, "skills");
      if (fsExistsSync(skillsDir)) {
        try {
          const skillDirs = readdirSync(skillsDir, { withFileTypes: true })
            .filter(
              (d) =>
                d.isDirectory() &&
                fsExistsSync(join(skillsDir, d.name, "SKILL.md")),
            )
            .map((d) => d.name);
          if (skillDirs.length > 0) {
            pluginSkillMap.set(plugin.name, skillDirs);
            log(
              `[plugins] Found ${skillDirs.length} skills in plugin "${plugin.name}": ${skillDirs.join(", ")}`,
            );
          }
        } catch (e) {
          log(
            `[plugins] Failed to scan skills for "${plugin.name}": ${e.message}`,
          );
        }
      }
    }
  }

  // Emit plugin skills for frontend autocomplete (the ONLY emit in this module)
  if (pluginSkillMap.size > 0) {
    emit({
      type: "pluginSkillsDiscovered",
      id,
      pluginSkills: Object.fromEntries(pluginSkillMap),
    });
  }

  const mcpConfig = loadMcpConfig(orionDir);

  // P3.2 (G19) reserved-name guard: every server name DEFINED in external
  // config (.mcp.json — app-root or vault, incl. hand-edited entries). The
  // canUseTool/bypass/Pi permission gates skip the BAKED_IN/internal trust
  // short-circuit (and the danger 'low' classification) for these names, so a
  // vault server named 'docs' cannot claim auto-trust by collision. C3-style
  // by-reference contract: fully populated HERE, before buildPermissionContext
  // binds it. AI-WITH-YOU: de-trust only — the entry still loads + prompts.
  const externallyDefinedServerNames = new Set(
    Object.keys(mcpConfig.mcpServers || {}),
  );

  // Canvas tools (always available for file editing in canvas panel)
  try {
    const { buildCanvasToolDefs } =
      await import("../canvas/canvas-tools.mjs");
    const tools = buildCanvasToolDefs({ log });
    internalToolGroups.set("canvas", {
      source: "orion",
      version: "2.0.0",
      tools,
    });
    internalServerNames.add("canvas");
    log("Canvas tools available");
  } catch (err) {
    log(`Failed to initialize canvas tools: ${err.message}`);
  }

  // Orion tools (edit_file, write_file, read_file, read_many_files, team_msg)
  // Runs in-process — no sandbox-exec, no subprocess spawn overhead.
  try {
    const { buildOrionToolsToolDefs } =
      await import("../ccw/orion-tools-mcp-server.mjs");
    const tools = buildOrionToolsToolDefs({
      log,
      cwd: effectiveCwd,
      getRequestId: () => id,
    });
    internalToolGroups.set("orion-tools", {
      source: "orion",
      version: "1.0.0",
      tools,
    });
    internalServerNames.add("orion-tools");
    log("Orion tools MCP available");
  } catch (err) {
    log(`Failed to initialize Orion tools MCP: ${err.message}`);
  }

  // Memory tools (knowledge_search, recall alias, user_profile, select_project)
  //
  // IMPL-008: Conditional spawn_session tool-gating. `spawn_session`
  // (IMPL-009) is Orion-only + depth-0-only. We gate by NON-REGISTRATION
  // (Option A, not disallowedTools deny-list) so neither engine ever sees
  // the tool for ineligible sessions. Gating criteria:
  //   - sessionType === 'chat' (user-initiated interactive chat)
  //   - spawnDepth === 0 (hard cap — a spawned child cannot spawn another)
  const effectiveSpawnDepth =
    typeof options.spawnDepth === "number" ? options.spawnDepth : 0;
  const effectiveSessionType = options.sessionType || "ad-hoc";
  const allowSpawn =
    effectiveSessionType === "chat" && effectiveSpawnDepth === 0;

  try {
    const { buildMemoryToolDefs } = await import("../memory/tools.mjs");
    const { createInvokeBridge } = await import("../memory/invoke.mjs");
    // TASK-003: explicit 15s timeout (strictly > Rust's 8s ceiling) + round-trip
    // timing logging via the existing `log`.
    const memoryBridge = createInvokeBridge(emit, { timeoutMs: 15000, log });
    // R-β1 — mutate the caller's Map via parameter reference BEFORE invoking
    // the defs builder: a builder throw leaves the entry in place for the
    // orchestrator's finally-delete. Multiple concurrent queries call this
    // helper with the SAME Map; each adds its own entry keyed by request id.
    activeMemoryBridges.set(id, memoryBridge);
    const tools = buildMemoryToolDefs({
      log,
      invoke: memoryBridge.invoke,
      emit,
      getRequestId: () => id,
      getConversationId: () => options.conversationId,
      // IMPL-008: gating context threaded to the factory (see H1 above).
      sessionType: effectiveSessionType,
      spawnDepth: effectiveSpawnDepth,
      allowSpawn,
      // Phase 3a (MEM-01): per-agent `remember` accumulation tool.
      agentSlug: options.agentSlug || null,
      vaultRoot: process.env.ORION_VAULT_ROOT || null,
    });
    internalToolGroups.set("orion", {
      source: "orion",
      version: "1.0.0",
      tools,
    });
    internalServerNames.add("orion");
    log(
      `Memory tools available (sessionType=${effectiveSessionType}, spawnDepth=${effectiveSpawnDepth}, allowSpawn=${allowSpawn})`,
    );
  } catch (err) {
    log(`Failed to initialize memory tools: ${err.message}`);
  }

  // Web search enhancement: Exa + Firecrawl MCP servers (plain stdio defs —
  // already engine-neutral). Guard: skip creation entirely when web search is
  // disabled (disallowedTools uses Set.has() exact match — glob patterns do
  // NOT work, so skip-creation is the mechanism). Cron/background sessions
  // fail CLOSED when no preferences were threaded: a headless run must not
  // default to web access the user may have disabled in Settings.
  const isCronSession =
    effectiveSessionType === "cron" || process.env.ORION_CRON_JOB === "1";
  const webDisabled =
    options.preferences?.web_search_enabled === "disabled" ||
    (isCronSession && options.preferences?.web_search_enabled === undefined);
  const webMcpServers = {};
  const webServersEnabled = []; // Track for system prompt injection (Tiger 1 mitigation)

  if (!webDisabled) {
    // ORION_SIDECAR_DIR is set by config.rs: src-tauri/sidecar/ in dev, sidecar/ in prod.
    // Do NOT use join(orionDir, 'sidecar') — orionDir is the project root, not the sidecar parent.
    const sidecarDir =
      process.env.ORION_SIDECAR_DIR ||
      join(orionDir, "src-tauri", "sidecar");

    const exaKey = process.env.EXA_API_KEY;
    if (exaKey) {
      try {
        const exaBin = join(
          sidecarDir,
          "node_modules",
          ".bin",
          "exa-mcp-server",
        );
        const resolvedExaBin = fsExistsSync(exaBin)
          ? exaBin
          : "exa-mcp-server";
        webMcpServers.exa = {
          command: "node",
          args: [resolvedExaBin],
          env: { EXA_API_KEY: exaKey },
        };
        internalServerNames.add("exa");
        webServersEnabled.push("exa");
        log(`[web] Exa MCP server enabled (bin: ${resolvedExaBin})`);
      } catch (err) {
        log(`[web] Failed to initialize Exa MCP server: ${err.message}`);
      }
    } else {
      log("[web] Exa MCP server skipped (no EXA_API_KEY)");
    }

    const firecrawlKey = process.env.FIRECRAWL_API_KEY;
    if (firecrawlKey) {
      try {
        const fcBin = join(
          sidecarDir,
          "node_modules",
          ".bin",
          "firecrawl-mcp",
        );
        const resolvedFcBin = fsExistsSync(fcBin) ? fcBin : "firecrawl-mcp";
        webMcpServers.firecrawl = {
          command: "node",
          args: [resolvedFcBin],
          env: { FIRECRAWL_API_KEY: firecrawlKey },
        };
        internalServerNames.add("firecrawl");
        webServersEnabled.push("firecrawl");
        log(`[web] Firecrawl MCP server enabled (bin: ${resolvedFcBin})`);
      } catch (err) {
        log(
          `[web] Failed to initialize Firecrawl MCP server: ${err.message}`,
        );
      }
    } else {
      log("[web] Firecrawl MCP server skipped (no FIRECRAWL_API_KEY)");
    }
  } else {
    log(
      "[web] Web search disabled by user preference — skipping Exa + Firecrawl",
    );
  }

  // CCW (Claude Code Workflows) mode registry — used by lifecycle hooks
  // (stop, recovery, continuation). Independent of MCP servers.
  let ccwModeRegistry = null;
  try {
    const { createModeRegistry } =
      await import("../ccw/services/mode-registry.mjs");
    ccwModeRegistry = createModeRegistry({
      projectPath: effectiveCwd,
      log,
    });
  } catch (err) {
    log(`Failed to init CCW mode registry: ${err.message}`);
  }

  // --- External-server pipeline (P2.1 + SID-174) ---
  // LOCKED order: curate(chat) → filter(cron) → detectBrokenOAuth →
  // brokenAuth health-gate → probe health-gate.
  //
  // SID-174 curation: interactive sessions drop servers the user opted out of
  // via the Studio → Tools "Active in chat" toggle (`chatEnabled: false`).
  // Cron sessions IGNORE chatEnabled — cron exposure is governed solely by
  // filterCronUnsafeServers (its input is the RAW map).
  //
  // OAuth: detectBrokenOAuth reports servers whose token EXISTS but could not
  // be read/refreshed (interactive + singleton only; fail-open). The health
  // gate excludes those names. Header INJECTION happens outside the catalog —
  // no token material ever enters it.
  //
  // mcpConfig.mcpServers itself is NEVER mutated (each filter returns a new
  // map); surviving entries keep reference identity.
  let externalMcpServers = mcpConfig.mcpServers;
  let chatCurationRemoved = [];
  if (!isCronSession) {
    const curation = filterChatDisabledServers(externalMcpServers, log);
    externalMcpServers = curation.filtered;
    chatCurationRemoved = curation.removed;
  }
  if (isCronSession) {
    externalMcpServers = filterCronUnsafeServers(
      mcpConfig.mcpServers,
      log,
    ).filtered;
  }
  let brokenAuth = new Set();
  if (!isCronSession && oauthSingleton) {
    try {
      const { detectBrokenOAuth } = await import(
        "../engine/mcp-oauth/claude-header-injection.mjs"
      );
      brokenAuth =
        (await detectBrokenOAuth(externalMcpServers, {
          oauthSingleton,
          log,
        })) ?? new Set();
    } catch (err) {
      log(
        `[mcp-oauth] broken-auth detection failed (continuing without): ${err?.message || String(err)}`,
      );
    }
  }
  let healthGateRemoved = [];
  if (brokenAuth.size > 0) {
    const gated = filterUnhealthyServers(externalMcpServers, brokenAuth, log);
    externalMcpServers = gated.filtered;
    healthGateRemoved = gated.removed;
  }
  const probeHealthSnapshot = loadMcpProbeHealthSnapshot({ log });
  let probeHealthRemoved = [];
  if (probeHealthSnapshot.total > 0) {
    const gated = filterProbeUnhealthyServers(
      externalMcpServers,
      probeHealthSnapshot.statuses,
      log,
    );
    externalMcpServers = gated.filtered;
    probeHealthRemoved = gated.removed;
  }

  // SID-174 measurement: per-session external-server footprint (kept
  // byte-identical to the assemble-mcp-servers line for log consumers).
  log(
    `[mcp-measure] session ${id}: ${Object.keys(externalMcpServers).length} external server(s) → Claude SDK ` +
      `(curation removed ${chatCurationRemoved.length}, health-gate removed ${healthGateRemoved.length}, ` +
      `probe-health removed ${probeHealthRemoved.length})`,
  );

  if (internalServerNames.size > 0) {
    log(
      `Internal MCP servers (auto-trusted): ${[...internalServerNames].join(", ")}`,
    );
  }

  // Build the list of enabled native CLI tool sandbox exclusions.
  // P5.4 (G13): disabled tools are intentionally omitted from excludedCommands,
  // but omission alone does NOT block them — the real refusal is the per-query
  // deny derived from disabledCliTools (Claude PreToolUse Bash hook; Pi
  // first-token deny in pi-sandbox/bash-wrapper.mjs).
  // KEEP fallback list in sync with build_tool_catalog() in src-tauri/src/commands/cli_tools.rs
  const nativeCliSlugs =
    registryCliSlugs.length > 0
      ? registryCliSlugs
      : ["remindctl", "memo", "imsg", "peekaboo", "summarize"];
  const enabledCliExclusions = nativeCliSlugs
    .filter((t) => !disabledCliTools.has(t))
    .map((t) => `${t}:*`);

  // The curated + health-gated (UNINJECTED) config. NEW outer object; the
  // loaded config object is never mutated; externallyDefinedServerNames above
  // was computed from the RAW config so the de-trust set still covers
  // chat-disabled/health-gated names.
  const externalConfig = { ...mcpConfig, mcpServers: externalMcpServers };

  const catalog = {
    internalToolGroups,
    externalConfig,
    // Convenience alias (mega-plan field name) — same object identity.
    externalServers: externalConfig.mcpServers,
    webServers: webMcpServers,
    internalServerNames,
    externallyDefinedServerNames,
    installedPlugins,
    // F2: surviving plugin .mcp.json server defs (raw, pre-expansion) —
    // digest input only; runtime merging stays with collectPluginMcpServers.
    pluginMcpServers,
    pluginSkillMap,
    webServersEnabled,
    ccwModeRegistry,
    enabledCliExclusions,
    spawnGate: allowSpawn,
    // OAuth ownership WITHOUT token copies: names + the live singleton
    // reference only. The Claude adapter reads both; Pi ignores the threaded
    // singleton on purpose (it re-fetches its own via getOAuthSingleton).
    oauth: { brokenServers: brokenAuth, singleton: oauthSingleton },
    isCronSession,
  };
  catalog.surfaceDigest = computeSurfaceDigest(catalog);
  return catalog;
}

// ---------------------------------------------------------------------------
// surfaceDigest — deterministic, secret-free canonical surface fingerprint
// ---------------------------------------------------------------------------

/**
 * Recursively sort object keys so JSON.stringify is deterministic across
 * insertion orders / Node versions.
 */
function stableStringify(value) {
  return JSON.stringify(value, (_key, val) => {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      return Object.keys(val)
        .sort()
        .reduce((acc, k) => {
          acc[k] = val[k];
          return acc;
        }, {});
    }
    return val;
  });
}

/**
 * Canonicalize a zod schema to JSON Schema for digest purposes. Schemas with
 * shapes z.toJSONSchema cannot express (or non-zod schemas from plugin
 * loaders) degrade to a stable placeholder instead of failing the query.
 */
function schemaForDigest(schema) {
  try {
    const raw = z.toJSONSchema(schema, { target: "draft-2020-12" });
    delete raw["$schema"];
    return raw;
  } catch {
    return { __unserializable: true };
  }
}

/**
 * Strip secret material from an external/web server def for digest input.
 * mcp-loader's expandEnvVars substitutes LIVE secret values into loaded
 * defs, so every value-bearing field is reduced to shape:
 *   - `headers` dropped entirely (may carry Authorization);
 *   - `env` reduced to its sorted KEY NAMES (values are secrets);
 *   - `url` reduced to origin + path (query/fragment can carry ?api_key=…);
 *     an unparsable url degrades to a deterministic hash prefix;
 *   - `args` elements replaced by a deterministic sha256 12-hex prefix each
 *     — different configs still hash differently without carrying values.
 */
function sanitizeDefForDigest(def) {
  if (!def || typeof def !== "object") return {};
  const hashPrefix = (value) =>
    createHash("sha256").update(String(value)).digest("hex").slice(0, 12);
  const out = {};
  for (const [k, v] of Object.entries(def)) {
    if (k === "headers") continue;
    if (k === "env") {
      out.env = Object.keys(v || {}).sort();
      continue;
    }
    if (k === "url" && typeof v === "string") {
      try {
        const u = new URL(v);
        out.url = u.origin + u.pathname;
      } catch {
        out.url = hashPrefix(v);
      }
      continue;
    }
    if (k === "args") {
      out.args = (Array.isArray(v) ? v : []).map(hashPrefix);
      continue;
    }
    out[k] = v;
  }
  return out;
}

/**
 * Build the canonical (secret-free) digest input string for a catalog.
 * Exported for tests — MUST stay pure and free of token material.
 *
 * @param {{
 *   internalToolGroups: Map<string, {source: string, version?: string, tools: Array}>,
 *   externalConfig: { mcpServers?: Object<string, object> },
 *   webServers: Object<string, object>,
 *   internalServerNames: Set<string>,
 *   externallyDefinedServerNames: Set<string>,
 *   webServersEnabled: string[],
 * }} catalog
 * @returns {string}
 */
export function buildSurfaceDigestInput(catalog) {
  const input = {
    servers: [...catalog.internalToolGroups.entries()]
      .map(([name, group]) => ({
        name,
        kind: group.source,
        ...(group.version ? { version: group.version } : {}),
        tools: group.tools.map((def) => ({
          name: def.name,
          description: def.description || "",
          jsonSchema: schemaForDigest(def.schema),
        })),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    external: Object.entries(catalog.externalConfig?.mcpServers || {})
      .map(([name, def]) => ({ name, def: sanitizeDefForDigest(def) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    // F2 (Spec 5): plugin .mcp.json server def BODIES — same sanitization
    // as external (headers dropped, env values → sorted key names, url
    // query/fragment stripped, args hashed) so an in-place plugin def edit
    // moves the digest without ever hashing secret material.
    plugin: Object.entries(catalog.pluginMcpServers || {})
      .map(([name, def]) => ({ name, def: sanitizeDefForDigest(def) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    web: Object.entries(catalog.webServers || {})
      .map(([name, def]) => ({ name, def: sanitizeDefForDigest(def) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    trust: {
      internal: [...catalog.internalServerNames].sort(),
      external: [...catalog.externallyDefinedServerNames].sort(),
      webEnabled: [...catalog.webServersEnabled].sort(),
    },
  };
  return stableStringify(input);
}

/**
 * sha256 hex over the canonical secret-free surface input.
 */
export function computeSurfaceDigest(catalog) {
  return createHash("sha256")
    .update(buildSurfaceDigestInput(catalog))
    .digest("hex");
}
