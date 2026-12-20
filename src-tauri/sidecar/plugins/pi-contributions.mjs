/**
 * pi-contributions.mjs — re-route plugin contributions through Orion's Pi bridges.
 *
 * The Claude path delivers plugin MCP-servers/hooks/commands SDK-natively (via the
 * `plugins:` option) and bridges skills/agents/connectors/script-tools through
 * Orion. Pi runs in-process (`piAgentQuery`) and never sees the SDK-native
 * channel, so plugins are Claude-only today. This module re-routes each
 * contribution through Orion's EXISTING Pi bridges (the dual-engine thesis),
 * applying the P3 security guards verified in DESIGN-T3 + the premortem:
 *
 *   - **skills (R1):** only realpath-verified LEAF skill dirs are exposed —
 *     never the plugin `skills/` root. Pi's `additionalSkillPaths` is a recursive,
 *     SYMLINK-FOLLOWING walk root, so an attacker `skills/leak → ~/.claude/skills`
 *     symlink under the root would re-open the isolation leak. We `realpathSync`
 *     each leaf and drop any whose real path escapes the plugin's real skills dir.
 *   - **agents (D1/D2/D6):** flat Claude `agents/*.md` are materialized into
 *     namespaced folder workspaces `<pluginId>__<slug>` (the `__` separator passes
 *     every slug validator; `/` does not). BOTH the folder slug (Claude key) and
 *     the config `name` (Pi key) are the namespaced value, so a plugin agent can
 *     never collide with a built-in/vault agent or another plugin's agent on
 *     either engine. Visibility defaults to `subagent` unless the agent opts in.
 *   - **mcp (`${CLAUDE_PLUGIN_ROOT}`):** the SDK expands this token natively; Pi's
 *     ExternalMcpManager will NOT, so we expand it to the plugin path here and
 *     return a NEW object (callers must never mutate `ctx.mcpConfig.mcpServers`).
 *   - **connectors:** rendered via the shared (now sanitized) `buildConnectorPrompt`.
 *
 * All fs is DI-injectable for unit testing.
 */

import {
  existsSync,
  readdirSync,
  realpathSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "fs";
import { join, sep } from "path";
import matter from "gray-matter";

import { resolveConnectors, buildConnectorPrompt } from "./connector-resolver.mjs";

const defaultDeps = {
  existsSync,
  readdirSync,
  realpathSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  log: () => {},
};

// ---------------------------------------------------------------------------
// Plugin-agents staging dir (P3-c) — single source of truth for the location.
// ---------------------------------------------------------------------------

/**
 * Subdir (under appData) where plugin agents are materialized into namespaced
 * folder workspaces. Reconcile (sdk-runner) is the SOLE writer — it discovers
 * enabled plugins, materializes them here once (serialized), and registers them
 * in the DB index. Every query path (Claude `buildClaudeAgentsMap`, Pi
 * `loadAgentCatalog`, `resolveTopLevelAgentBody`) READS this dir by path as the
 * plugin layer — no per-query materialization, so concurrent queries never race
 * on it.
 */
export const PLUGIN_AGENTS_STAGING_DIRNAME = "plugin-agents-staging";

/**
 * Resolve the stable plugin-agents staging dir from the app-data dir.
 * Returns null when `appDataDir` is falsy (callers then skip the plugin layer).
 *
 * @param {string|undefined|null} appDataDir
 * @returns {string|null}
 */
export function pluginAgentsStagingDir(appDataDir) {
  return appDataDir ? join(appDataDir, PLUGIN_AGENTS_STAGING_DIRNAME) : null;
}

// ---------------------------------------------------------------------------
// Namespacing (D1/D2)
// ---------------------------------------------------------------------------

/**
 * Sanitize a plugin name into a slug-safe id segment (`[a-z0-9-]`). Collapses
 * everything else to `-` so the `__` separator is unambiguous (no `__` inside an id).
 *
 * @param {string} pluginName
 * @returns {string}
 */
export function pluginIdSegment(pluginName) {
  return String(pluginName || "")
    .toLowerCase()
    .replace(/_/g, "-") // strip underscores so the `__` separator can't be forged
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Namespace a plugin agent slug as `<pluginId>__<slug>` (D1). The result is a
 * single bare segment of `[a-z0-9-_]` — valid for every slug validator and the
 * hardcoded `agent_<slug>` id; `pluginId/slug` would be rejected.
 *
 * @param {string} pluginName
 * @param {string} slug
 * @returns {string}
 */
export function namespacedAgentSlug(pluginName, slug) {
  const id = pluginIdSegment(pluginName);
  const base = String(slug || "")
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `${id}__${base}`;
}

// ---------------------------------------------------------------------------
// Skills (R1 — realpath-flattened leaf dirs, symlink-escape guarded)
// ---------------------------------------------------------------------------

/**
 * Collect the realpath-verified LEAF skill directories of every plugin.
 *
 * Returns ONLY `<plugin>/skills/<name>` dirs that (a) contain a SKILL.md and
 * (b) whose real path is inside the plugin's real `skills/` dir. NEVER returns
 * the `skills/` root itself — passing that to Pi's symlink-following walk would
 * re-open the `~/.claude` leak (R1). A `skills/<name> → ~/.claude/skills/x`
 * symlink is dropped because its realpath escapes the plugin skills root.
 *
 * @param {Array<{name: string, path: string}>} installedPlugins
 * @param {typeof defaultDeps} [_deps]
 * @returns {string[]} realpath'd leaf skill dirs (safe to push onto skillsPaths)
 */
export function collectPluginSkillDirs(installedPlugins, _deps = defaultDeps) {
  const { existsSync: ex, readdirSync: rd, realpathSync: rp, join: _join = join, log } = _deps;
  const out = [];
  for (const plugin of installedPlugins || []) {
    const skillsRoot = (_join)(plugin.path, "skills");
    if (!ex(skillsRoot)) continue;
    let realRoot;
    try {
      realRoot = rp(skillsRoot);
    } catch {
      continue;
    }
    let entries;
    try {
      entries = rd(skillsRoot, { withFileTypes: true });
    } catch (e) {
      log(`[pi-plugins] skills scan failed for "${plugin.name}": ${e?.message || e}`);
      continue;
    }
    for (const entry of entries) {
      // dirent.isDirectory() OR a symlink-to-dir — resolve via realpath either way.
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const leaf = (_join)(skillsRoot, entry.name);
      if (!ex((_join)(leaf, "SKILL.md"))) continue;
      let realLeaf;
      try {
        realLeaf = rp(leaf);
      } catch {
        continue;
      }
      // R1: the leaf's REAL path must live inside the plugin's REAL skills dir.
      if (realLeaf !== realRoot && !realLeaf.startsWith(realRoot + sep)) {
        log(
          `[pi-plugins] DROP skill "${entry.name}" from "${plugin.name}" — realpath escapes plugin (symlink leak guard)`,
        );
        continue;
      }
      out.push(realLeaf);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// MCP servers (${CLAUDE_PLUGIN_ROOT} expansion + NEW-object merge)
// ---------------------------------------------------------------------------

/**
 * Expand every `${CLAUDE_PLUGIN_ROOT}` occurrence in a server config to the
 * plugin path. The Claude SDK does this natively; Pi's ExternalMcpManager does
 * not, so an unexpanded token would reach the launcher verbatim and fail.
 * Pure — returns a NEW config (never mutates the input).
 *
 * @param {object} serverConfig
 * @param {string} pluginPath
 * @returns {object}
 */
export function expandClaudePluginRoot(serverConfig, pluginPath) {
  const json = JSON.stringify(serverConfig ?? {});
  // JSON.stringify-escape the path so backslashes (Windows) survive the round-trip.
  const escaped = JSON.stringify(pluginPath).slice(1, -1);
  return JSON.parse(json.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, escaped));
}

/**
 * Collect every enabled plugin's `.mcp.json` servers into ONE NEW object Pi can
 * read, with `${CLAUDE_PLUGIN_ROOT}` expanded. Skips `disabled` servers and any
 * name in `reserved` (built-in / config-owned). First definition wins on a
 * cross-plugin name collision. The caller merges this into a NEW object —
 * NEVER into `ctx.mcpConfig.mcpServers` (a maintained invariant).
 *
 * @param {Array<{name: string, path: string}>} installedPlugins
 * @param {{ reserved?: Set<string>, _deps?: typeof defaultDeps }} [opts]
 * @returns {Record<string, object>}
 */
export function collectPluginMcpServers(installedPlugins, opts = {}) {
  const _deps = opts._deps || defaultDeps;
  const reserved = opts.reserved || new Set();
  const { existsSync: ex, readFileSync: rf, log } = _deps;
  /** @type {Record<string, object>} */
  const servers = {};
  const owners = new Map();
  for (const plugin of installedPlugins || []) {
    const mcpPath = join(plugin.path, ".mcp.json");
    if (!ex(mcpPath)) continue;
    let parsed;
    try {
      parsed = JSON.parse(rf(mcpPath, "utf-8"));
    } catch (e) {
      log(`[pi-plugins] failed to read ${plugin.name}/.mcp.json: ${e?.message || e}`);
      continue;
    }
    for (const [serverName, serverConfig] of Object.entries(parsed.mcpServers || {})) {
      if (serverConfig?.disabled === true) continue;
      if (reserved.has(serverName)) {
        log(`[pi-plugins] skip plugin MCP "${serverName}" (collides with reserved/built-in)`);
        continue;
      }
      if (owners.has(serverName)) {
        log(
          `[pi-plugins] skip plugin MCP "${serverName}" from "${plugin.name}" (already defined by "${owners.get(serverName)}")`,
        );
        continue;
      }
      owners.set(serverName, plugin.name);
      servers[serverName] = expandClaudePluginRoot(serverConfig, plugin.path);
    }
  }
  return servers;
}

// ---------------------------------------------------------------------------
// Connectors (sanitized prompt — reuses the shared builder)
// ---------------------------------------------------------------------------

/**
 * Build the sanitized "Plugin Connectors" prompt section from every plugin's
 * parsed connectors. Empty string when there are none. `buildConnectorPrompt`
 * sanitizes each cell (T-connector) and inline-code-wraps untrusted values.
 *
 * @param {Array<{connectors?: Array}>} installedPlugins
 * @param {object} [mcpConfig] - for server-name resolution in access methods
 * @returns {string}
 */
export function buildPluginConnectorPrompt(installedPlugins, mcpConfig) {
  const all = [];
  for (const plugin of installedPlugins || []) {
    if (Array.isArray(plugin.connectors)) all.push(...plugin.connectors);
  }
  if (all.length === 0) return "";
  return buildConnectorPrompt(resolveConnectors(all, mcpConfig || {}));
}

// ---------------------------------------------------------------------------
// Agents (D1/D2/D6 — materialize flat agents/*.md into namespaced workspaces)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Orchestrator — compose all bridges for the Pi engine path.
// ---------------------------------------------------------------------------

/**
 * Derive all Pi-consumable plugin contributions in one call. The Pi engine
 * (run-pi-engine.mjs) consumes the result:
 *   - `skillDirs`       → appended to `skillsPaths` (R1-safe leaf dirs)
 *   - `agentDir`        → appended to `additionalAgentsDirs` (null when no agents)
 *   - `mcpServers`      → merged into a NEW object for the ExternalMcpManager
 *   - `connectorPrompt` → passed to buildOrionSystemPrompt
 *
 * No-op-safe: an empty plugin set yields `[]`/`{}`/`''`/`null` so the caller's
 * spreads/appends are inert.
 *
 * @param {Array<{name: string, path: string, connectors?: Array}>} installedPlugins
 * @param {{ agentStagingDir?: string, reserved?: Set<string>, mcpConfig?: object, _deps?: typeof defaultDeps }} [opts]
 * @returns {{ skillDirs: string[], agentDir: string|null, agentCount: number, mcpServers: Record<string, object>, connectorPrompt: string }}
 */
export function wirePluginContributionsForPi(installedPlugins, opts = {}) {
  const plugins = installedPlugins || [];
  const _deps =
    opts._deps || (opts.log ? { ...defaultDeps, log: opts.log } : defaultDeps);
  const skillDirs = collectPluginSkillDirs(plugins, _deps);
  const mcpServers = collectPluginMcpServers(plugins, { reserved: opts.reserved, _deps });
  const connectorPrompt = buildPluginConnectorPrompt(plugins, opts.mcpConfig);
  let agentDir = null;
  let agentCount = 0;
  if (opts.agentStagingDir) {
    const r = materializePluginAgents(plugins, opts.agentStagingDir, _deps);
    agentCount = r.count;
    agentDir = r.count > 0 ? r.dir : null;
  }
  return { skillDirs, agentDir, agentCount, mcpServers, connectorPrompt };
}

const CONFIG_VISIBILITY = new Set(["chat", "subagent", "both"]);

/** YAML-quote a scalar for the generated config.yaml. */
function yamlString(v) {
  return JSON.stringify(String(v ?? ""));
}

/**
 * Materialize every plugin's flat `agents/*.md` into namespaced folder
 * workspaces under `stagingDir`, so the EXISTING folder loaders (Claude
 * `resolveAgentLayered`, Pi `loadAgentCatalog`) can consume them unchanged.
 *
 * For each `<plugin>/agents/<slug>.md`:
 *   - dir   = `stagingDir/<pluginId>__<slug>/`
 *   - AGENTS.md = the markdown body
 *   - config.yaml = name = `<pluginId>__<slug>` (BOTH keys namespaced — D2),
 *     description (prefixed with the human label), visibility (default
 *     `subagent` — D6, unless the frontmatter explicitly opts into chat/both),
 *     and pass-through model/tools when present.
 *
 * `stagingDir` is recreated each call (idempotent; reflects the current enabled
 * plugin set). Returns `{ dir, count }`; `count===0` ⇒ caller should not add the
 * (empty) staging dir as a resolver source.
 *
 * @param {Array<{name: string, path: string, manifest?: object}>} installedPlugins
 * @param {string} stagingDir
 * @param {typeof defaultDeps} [_deps]
 * @returns {{ dir: string, count: number }}
 */
export function materializePluginAgents(installedPlugins, stagingDir, _deps = defaultDeps) {
  const {
    existsSync: ex,
    readdirSync: rd,
    readFileSync: rf,
    mkdirSync: mk,
    writeFileSync: wf,
    rmSync: rm,
    log,
  } = _deps;

  // Recreate the staging dir so it always reflects the CURRENT enabled set
  // (a disabled/uninstalled plugin's agents must not linger).
  try {
    rm(stagingDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  mk(stagingDir, { recursive: true });

  let count = 0;
  for (const plugin of installedPlugins || []) {
    const agentsDir = join(plugin.path, "agents");
    if (!ex(agentsDir)) continue;
    let files;
    try {
      files = rd(agentsDir, { withFileTypes: true });
    } catch (e) {
      log(`[pi-plugins] agents scan failed for "${plugin.name}": ${e?.message || e}`);
      continue;
    }
    for (const entry of files) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const slug = entry.name.slice(0, -3);
      let raw;
      try {
        raw = rf(join(agentsDir, entry.name), "utf-8");
      } catch {
        continue;
      }
      let data, body;
      try {
        ({ data, content: body } = matter(raw));
      } catch {
        log(`[pi-plugins] skip malformed agent "${plugin.name}/${entry.name}"`);
        continue;
      }
      const nsSlug = namespacedAgentSlug(plugin.name, slug);
      const humanName =
        data && typeof data.name === "string" && data.name.trim() ? data.name.trim() : slug;
      // D6: default subagent; only an explicit valid frontmatter value overrides.
      const visibility = CONFIG_VISIBILITY.has(data?.visibility) ? data.visibility : "subagent";
      const description =
        (typeof data?.description === "string" && data.description.trim()) || "Plugin agent.";

      const outDir = join(stagingDir, nsSlug);
      mk(outDir, { recursive: true });
      wf(join(outDir, "AGENTS.md"), `${(body || "").trim()}\n`, "utf-8");

      const lines = [
        `name: ${yamlString(nsSlug)}`,
        // Human label preserved in the description (config schema has no displayName).
        `description: ${yamlString(`[${humanName}] ${description}`)}`,
        `visibility: ${yamlString(visibility)}`,
      ];
      if (typeof data?.model === "string" && data.model.trim()) {
        lines.push(`model: ${yamlString(data.model.trim())}`);
      }
      if (typeof data?.provider === "string" && data.provider.trim()) {
        lines.push(`provider: ${yamlString(data.provider.trim())}`);
      }
      if (typeof data?.tools === "string" && data.tools.trim()) {
        lines.push(`tools: ${yamlString(data.tools.trim())}`);
      }
      wf(join(outDir, "config.yaml"), `${lines.join("\n")}\n`, "utf-8");
      count++;
    }
  }
  return { dir: stagingDir, count };
}
