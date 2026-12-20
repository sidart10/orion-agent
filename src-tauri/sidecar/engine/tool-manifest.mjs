/**
 * Tool Manifest — reflected agent-facing tool surface
 *
 * PASSIVE REFLECTION ONLY. This module composes the agent-facing tool
 * surface by reflecting from three canonical runtime sources:
 *
 *   1. `extractMcpToolDefs()` in `./mcp-bridge.mjs` — returns the raw defs of
 *      the internal MCP servers (`orion`, `canvas`, `orion-tools`) from the
 *      factories' own `build*ToolDefs` builders. `buildClaudeMcpSurface()`
 *      keeps them under the legacy `claude` key (the Claude Agent SDK runtime
 *      was removed, ADR-008).
 *   2. `getBuiltinToolNames()` in `../tool-naming.mjs` — the builtin tool
 *      names. (Note: path is `src-tauri/sidecar/tool-naming.mjs`,
 *      NOT `src-tauri/sidecar/engine/tool-naming.mjs`.)
 *   3. `createOrionTools()` in `./pi-tools.mjs` — the hardcoded Pi
 *      `ToolDefinition`s. Invoked twice with the proxy-on / proxy-off
 *      composition via `buildPiCustomTools()` to surface both bridged surfaces.
 *
 * No registration site imports the manifest (handler.mjs / pi-session.mjs /
 * cron executors call the canonical sources directly). Its consumers are
 * the tool-surface snapshot test
 * (`tests/unit/sidecar/tool-surface-snapshot.spec.ts`) and the drift report
 * generator (`scripts/generate-tool-surface-drift.mjs`), which read one
 * shape and trust it.
 *
 * @module engine/tool-manifest
 */

import { extractMcpToolDefs, buildPiCustomTools } from "./mcp-bridge.mjs";
import { createOrionTools, describeSpawnSubagentTool } from "./pi-tools.mjs";
import { getBuiltinToolNames } from "../tool-naming.mjs";

/**
 * Status vocabulary for tool manifest entries.
 *
 * - `canonical` — current preferred form for new authoring.
 * - `compat`    — older callable name that still resolves at runtime but is
 *                 hidden from new agent / skill / command authoring (lint
 *                 surfaces; manifest annotates).
 * - `deprecated`— scheduled for removal; do not author against; runtime may
 *                 still accept but emits a warning.
 * - `internal`  — runtime-only plumbing (proxy / bridge transport), never
 *                 user-authored.
 *
 * Locked by F-006a planning notes ("Bundled Capability Inventory") +
 * legacy IMPL-010 alias ledger. Mirrored in the snapshot tests so any
 * value drift is caught by snapshot review.
 *
 * @type {readonly ['canonical', 'compat', 'deprecated', 'internal']}
 */
export const MANIFEST_STATUS_VOCAB = Object.freeze([
  "canonical",
  "compat",
  "deprecated",
  "internal",
]);

/**
 * Bare tool names that resolve at runtime but are hidden from new authoring.
 *
 * Sourced from the F-006a "Bundled Capability Inventory" + legacy alias
 * ledger. Matched against the BARE tool name (last segment after `__`)
 * so this set works for both bridged `mcp__<server>__<tool>` names and
 * direct Pi `ToolDefinition`s.
 *
 * Stamping happens lazily inside `annotateToolEntry()`.
 *
 * @type {ReadonlySet<string>}
 */
const COMPAT_BARE_NAMES = new Set([
  "manage_task",    // → manage_para (legacy IMPL-008)
  "manage_entity",  // → manage_para
  "manage_inbox",   // → manage_para
  "link_entities",  // → manage_para
]);

/**
 * Internal-only tool names (transport plumbing, not user-authored).
 *
 * - `mcp` is the Pi proxy that brokers external + internal MCP servers
 *   (Phase 5 PEX-extend-mcp-proxy-internal). It is never authored against
 *   directly; agents call its sub-tools via search/describe/call.
 *
 * @type {ReadonlySet<string>}
 */
const INTERNAL_BARE_NAMES = new Set(["mcp"]);

/**
 * Compute the bare tool name (segment after the final `__`).
 * Returns the original name if it contains no `__`.
 *
 * @param {string} name
 * @returns {string}
 */
function getBareName(name) {
  if (typeof name !== "string") return "";
  const idx = name.lastIndexOf("__");
  return idx >= 0 ? name.slice(idx + 2) : name;
}

/**
 * Stamp `{name, source, status}` on a raw tool name / def.
 *
 * @param {string} name - Full tool name (may include `mcp__server__` prefix).
 * @param {string} source - Origin tag used by snapshot diff (e.g.
 *   `mcp:orion`, `pi:direct`, `pi:bridged`, `sdk:builtin`).
 * @returns {{name: string, source: string, status: typeof MANIFEST_STATUS_VOCAB[number]}}
 */
function annotateToolEntry(name, source) {
  const bare = getBareName(name);
  let status = "canonical";
  if (INTERNAL_BARE_NAMES.has(bare)) {
    status = "internal";
  } else if (COMPAT_BARE_NAMES.has(bare)) {
    status = "compat";
  }
  return { name, source, status };
}

/**
 * Map an array of tool defs (each with a `.name`) to annotated entries.
 *
 * @param {Array<{name: string}>} defs
 * @param {string} source
 * @returns {Array<{name: string, source: string, status: string}>}
 */
function annotateAll(defs, source) {
  if (!Array.isArray(defs)) return [];
  return defs
    .filter((d) => d && typeof d.name === "string")
    .map((d) => annotateToolEntry(d.name, source));
}

/**
 * Build the internal MCP surface kept under the legacy `claude` key
 * (orion / canvas / orion-tools).
 *
 * @returns {Promise<{orion: object[], canvas: object[], 'orion-tools': object[]}>}
 */
async function buildClaudeMcpSurface() {
  const noop = () => {};
  const safeInvoke = () => Promise.resolve([]);

  const extracted = await extractMcpToolDefs({
    log: noop,
    invoke: safeInvoke,
    emit: noop,
    getRequestId: () => "",
    getConversationId: () => "",
    cwd: process.cwd(),
  });

  const byServer = {};
  for (const { serverName, tools } of extracted) {
    byServer[serverName] = annotateAll(tools, `mcp:${serverName}`);
  }

  return {
    orion: byServer.orion || [],
    canvas: byServer.canvas || [],
    "orion-tools": byServer["orion-tools"] || [],
  };
}

/**
 * Build the builtin tool-name surface (kept under the legacy `claude` key).
 *
 * Reflects `getBuiltinToolNames()` (the only exported accessor for
 * `BUILTIN_TOOLS` in `../tool-naming.mjs` — the const itself is module-local).
 *
 * @returns {Array<{name: string, source: string, status: string}>}
 */
function buildClaudeBuiltinSurface() {
  const names = getBuiltinToolNames();
  return names.map((name) => annotateToolEntry(name, "sdk:builtin"));
}

/**
 * Build the Pi direct ToolDefinition surface.
 *
 * Invokes `createOrionTools()` with a stubbed-but-complete deps object so
 * every conditional `tools.push(...)` branch fires:
 *
 *   - `invoke` truthy           → `knowledge_search`
 *   - `route` + `cwd`           → `spawn_subagent`
 *   - `agentsDir`               → `agents_list`, `agent_info`
 *   - `emit` + getRequestId
 *     + getConversationId       → `ask_user_question`
 *   - (always)                  → `TodoWrite`
 *   - `emit` + getRequestId
 *     + capabilities not
 *     `disabled`                → `switch_model`
 *   - `mcpManager` truthy       → `mcp` (proxy)
 *
 * `mcpToolDefs: []` skips the bridging branch so this returns ONLY the
 * direct tools. The bridged surfaces are produced separately by
 * `buildPiBridgedSurface()` via the canonical `buildPiCustomTools()` path.
 *
 * @returns {Array<{name: string, source: string, status: string}>}
 */
function buildPiDirectSurface() {
  const noop = () => {};
  const stubRoute = { engine: "pi", provider: "google", modelId: "stub-model" };
  const stubMcpManager = { serverNames: [], _stub: true };

  const { tools } = createOrionTools({
    invoke: () => Promise.resolve([]),
    log: noop,
    mcpToolDefs: [], // skip bridging — direct surface only
    cwd: process.cwd(),
    route: stubRoute,
    effort: "medium",
    agentsDir: "/stub/agents",
    emit: noop,
    getRequestId: () => "manifest-stub",
    getConversationId: () => "manifest-stub",
    mcpManager: stubMcpManager,
    capabilities: {},
    skillsPaths: [],
  });

  if (!tools.some((tool) => tool?.name === "spawn_subagent")) {
    const knowledgeIndex = tools.findIndex(
      (tool) => tool?.name === "knowledge_search",
    );
    tools.splice(
      knowledgeIndex >= 0 ? knowledgeIndex + 1 : tools.length,
      0,
      describeSpawnSubagentTool({ agentsDir: "/stub/agents" }),
    );
  }

  return annotateAll(tools, "pi:direct");
}

/**
 * Build the Pi bridged MCP surface for a given proxy-gate fixture.
 *
 * Invokes `buildPiCustomTools()` with an explicit `proxyInternalMcp` value
 * to exercise both Phase 5b code paths (default-resolver in mcp-bridge.mjs
 * derives this from `isOpenAiResponsesModel(route)` when omitted; we pass
 * the boolean directly so the manifest doesn't depend on a specific
 * provider list).
 *
 * - `proxyInternalMcp=true`  → the `mcp` proxy is registered and internal
 *   MCP tools are hidden behind it. The surface contains only the direct
 *   tools (knowledge_search / spawn_subagent / agents_list / agent_info /
 *   ask_user_question / TodoWrite / switch_model / mcp, as far as the
 *   conditional branches fire).
 *
 * - `proxyInternalMcp=false` → the `existingNames` dedup loop in
 *   `createOrionTools()` runs. Each internal MCP tool gets bridged as
 *   `mcp__<server>__<tool>`, EXCEPT bare-name collisions with direct tools
 *   are skipped (for example `knowledge_search`; `plugin-*` servers are
 *   exempt from the bare-name dedup).
 *
 * @param {boolean} proxyInternalMcp
 * @returns {Promise<Array<{name: string, source: string, status: string}>>}
 */
async function buildPiBridgedSurface(proxyInternalMcp) {
  const noop = () => {};
  const stubRoute = { engine: "pi", provider: "google", modelId: "stub-model" };

  const { tools } = await buildPiCustomTools({
    needsComposio: false,
    conversationId: "manifest-stub",
    requestId: "manifest-stub",
    emit: noop,
    log: noop,
    memoryInvoke: () => Promise.resolve([]),
    taskInvoke: null,
    cwd: process.cwd(),
    route: stubRoute,
    effort: "medium",
    agentsDir: "/stub/agents",
    mcpManager: undefined, // no external .mcp.json
    capabilities: {},
    skillsPaths: [],
    proxyInternalMcp,
  });

  if (!tools.some((tool) => tool?.name === "spawn_subagent")) {
    const knowledgeIndex = tools.findIndex(
      (tool) => tool?.name === "knowledge_search",
    );
    tools.splice(
      knowledgeIndex >= 0 ? knowledgeIndex + 1 : tools.length,
      0,
      describeSpawnSubagentTool({ agentsDir: "/stub/agents" }),
    );
  }

  const sourceTag = proxyInternalMcp ? "pi:bridged_proxy_on" : "pi:bridged_proxy_off";
  return annotateAll(tools, sourceTag);
}

/**
 * Compose the full agent-facing tool manifest. The `claude` key is a legacy
 * name kept for the snapshot shape
 * (the Claude Agent SDK runtime was removed, ADR-008).
 *
 * Shape:
 *
 *   {
 *     claude: {
 *       mcp: {
 *         orion:        Array<{name, source, status}>,
 *         canvas:       Array<{name, source, status}>,
 *         'orion-tools':Array<{name, source, status}>,
 *       },
 *       builtin: Array<{name, source, status}>,
 *     },
 *     pi: {
 *       direct:             Array<{name, source, status}>,
 *       bridged_proxy_on:   Array<{name, source, status}>, // proxy gate on
 *       bridged_proxy_off:  Array<{name, source, status}>, // internal tools bridged
 *     },
 *   }
 *
 * All counts are surfaced by composition — if a canonical source adds or
 * removes a tool, the manifest reflects the new count and the tool-surface
 * snapshot test fails loudly so a human reviews the diff. The command that
 * prints the current counts is in
 * `tests/snapshot/tool-surface/snapshot-baseline.md`.
 *
 * @returns {Promise<{
 *   claude: {
 *     mcp: {
 *       orion: object[],
 *       canvas: object[],
 *       'orion-tools': object[],
 *     },
 *     builtin: object[],
 *   },
 *   pi: {
 *     direct: object[],
 *     bridged_proxy_on: object[],
 *     bridged_proxy_off: object[],
 *   },
 * }>}
 */
export async function buildToolManifest() {
  const [mcp, builtin, piDirect, piProxyOn, piProxyOff] = await Promise.all([
    buildClaudeMcpSurface(),
    Promise.resolve(buildClaudeBuiltinSurface()),
    Promise.resolve(buildPiDirectSurface()),
    buildPiBridgedSurface(true),
    buildPiBridgedSurface(false),
  ]);

  return {
    claude: {
      mcp,
      builtin,
    },
    pi: {
      direct: piDirect,
      bridged_proxy_on: piProxyOn,
      bridged_proxy_off: piProxyOff,
    },
  };
}
