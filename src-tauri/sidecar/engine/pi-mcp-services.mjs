/**
 * pi-mcp-services — `listTools` / `callTool` over the ENGINE-NEUTRAL MCP
 * catalog (Spec 2 / mega-plan Task 5 Step 2).
 *
 * The Pi-side (and, later, the private `@orion/pi-runtime` package) service
 * surface for the neutral catalog built by
 * query/neutral-mcp-catalog.mjs::buildNeutralMcpCatalog. Covers:
 *
 *   - internal Orion groups (`orion`, `canvas`, `orion-tools`) and plugin
 *     script-tool groups — dispatched DIRECTLY
 *     via the raw def handlers (never reverse-engineered out of Claude SDK
 *     tool()/createSdkMcpServer objects);
 *   - web servers (exa/firecrawl) and curated external MCP — routed through
 *     the EXISTING session-scoped ExternalMcpManager passed by the caller.
 *     This module adds NO connect/close lifecycle of its own (Hard Rule 1 of
 *     docs/architecture/mcp-oauth-singleton-ownership.md stays with the
 *     manager); a web/external call without a manager fails TYPED.
 *
 * Result + denial shapes byte-match the bridged route
 * (engine/mcp-bridge.mjs::bridgeMcpTools): normalizeToolResult on success,
 * the McpToolError envelope on structured errors, and the identical
 * enforceWriteSandbox floor on orion-tools file mutators.
 *
 * This module never imports the removed `@anthropic-ai/claude-agent-sdk`.
 *
 * @module engine/pi-mcp-services
 */

import {
  enforceWriteSandbox,
  normalizeToolResult,
  McpToolError,
  toToolSchema,
} from "./mcp-bridge.mjs";

const noop = () => {};

/** @typedef {{ internalToolGroups: Map<string, {source: string, tools: Array}>, externalConfig?: {mcpServers?: Object}, webServers?: Object }} NeutralCatalog */

/**
 * Classify a server name against the catalog.
 * @param {NeutralCatalog} catalog
 * @param {string} server
 * @returns {"internal"|"web"|"external"|null}
 */
function classifyServer(catalog, server) {
  if (catalog?.internalToolGroups?.has?.(server)) return "internal";
  if (catalog?.webServers && Object.prototype.hasOwnProperty.call(catalog.webServers, server)) {
    return "web";
  }
  const external = catalog?.externalConfig?.mcpServers;
  if (external && Object.prototype.hasOwnProperty.call(external, server)) {
    return "external";
  }
  return null;
}

function unknownServerError(server) {
  return new McpToolError(`Unknown MCP server "${server}"`, {
    code: "unknown-mcp-server",
    retryable: false,
    source: "pi-mcp-services",
  });
}

// H1 asymmetry (mega-plan Task 5 / IMPL-008): `spawn_session` is a
// Claude-only, chat depth-0-only tool. The neutral catalog's 'orion' group
// legitimately CONTAINS it in exactly that case (the Claude adapter needs
// it), and memory/tools.mjs's own defense-in-depth handler guard PASSES in
// exactly that case too — so the Pi service surface must enforce the
// exclusion itself: never listed, never callable. Pi has spawn_subagent.
const SPAWN_SESSION_TOOL = "spawn_session";

function stripSpawnSession(server, tools) {
  if (server !== "orion" || !Array.isArray(tools)) return tools;
  return tools.some((t) => t?.name === SPAWN_SESSION_TOOL)
    ? tools.filter((t) => t?.name !== SPAWN_SESSION_TOOL)
    : tools;
}

function spawnSessionClaudeOnlyError() {
  return new McpToolError(
    `Tool "${SPAWN_SESSION_TOOL}" is Claude-only (H1 chat depth-0 gate) and is not exposed on the Pi MCP service surface — use spawn_subagent`,
    {
      code: "spawn-session-claude-only",
      retryable: false,
      source: "pi-mcp-services",
    },
  );
}

function managerRequiredError(server) {
  return new McpToolError(
    `MCP server "${server}" is external — pass the session's ExternalMcpManager (pi-mcp-services owns no transport lifecycle)`,
    {
      code: "external-requires-manager",
      retryable: false,
      source: "pi-mcp-services",
    },
  );
}

/**
 * Every server name the catalog exposes: internal groups + web + curated
 * external config entries.
 *
 * @param {NeutralCatalog} catalog
 * @returns {string[]}
 */
export function listMcpServers(catalog) {
  return [
    ...(catalog?.internalToolGroups?.keys?.() ?? []),
    ...Object.keys(catalog?.webServers || {}),
    ...Object.keys(catalog?.externalConfig?.mcpServers || {}),
  ];
}

/**
 * List tools for a server.
 *
 * Internal/plugin groups: returns the RAW defs array BY REFERENCE
 * (synchronous). Web/external servers: routes through the provided
 * manager's `listTools(server)` (async); throws typed without one.
 *
 * @param {NeutralCatalog} catalog
 * @param {string} server
 * @param {{ manager?: { listTools: Function } }} [opts]
 */
export function listTools(catalog, server, { manager } = {}) {
  const kind = classifyServer(catalog, server);
  if (kind === "internal") {
    // H1: spawn_session never crosses this surface. The array keeps
    // reference identity when no exclusion applies; a filtered COPY is
    // returned otherwise (the catalog group itself is never mutated).
    return stripSpawnSession(server, catalog.internalToolGroups.get(server).tools);
  }
  if (kind === "web" || kind === "external") {
    if (manager && typeof manager.listTools === "function") {
      return manager.listTools(server);
    }
    throw managerRequiredError(server);
  }
  throw unknownServerError(server);
}

/**
 * Call a tool on a server.
 *
 * Internal/plugin groups: dispatches the raw def handler directly, with the
 * bridged route's enforceWriteSandbox floor on orion-tools file mutators and
 * the identical success/denial/error envelopes. Web/external servers: routes
 * through the provided manager's `callTool` (the manager owns permissions +
 * transport); throws typed without one.
 *
 * @param {NeutralCatalog} catalog
 * @param {string} server
 * @param {string} name
 * @param {object} args
 * @param {{ manager?: { callTool: Function }, sandboxPolicy?: object, log?: Function }} [opts]
 * @returns {Promise<{ content: Array, details?: object }>}
 */
export async function callTool(
  catalog,
  server,
  name,
  args,
  { manager, sandboxPolicy, log = noop } = {},
) {
  const kind = classifyServer(catalog, server);
  if (kind === "internal") {
    // H1: reject BEFORE def lookup so a chat depth-0 catalog (whose orion
    // group contains the def, with a handler whose own guard would pass)
    // can never dispatch spawn_session from the Pi surface.
    if (server === "orion" && name === SPAWN_SESSION_TOOL) {
      throw spawnSessionClaudeOnlyError();
    }
    const group = catalog.internalToolGroups.get(server);
    const def = group.tools.find((t) => t?.name === name);
    if (!def) {
      throw new McpToolError(
        `Unknown tool "${name}" on MCP server "${server}"`,
        {
          code: "unknown-mcp-tool",
          retryable: false,
          source: "pi-mcp-services",
        },
      );
    }
    try {
      // Same shared floor as bridgeMcpTools' execute wrapper and
      // InternalMcpManager.callTool (P2.3/G4) — denial envelopes byte-match.
      const guard = enforceWriteSandbox({
        serverName: server,
        toolName: name,
        args,
        sandboxPolicy,
        log,
      });
      if (!guard.allowed) throw guard.error;

      const result = await def.handler(args);
      return normalizeToolResult(result);
    } catch (err) {
      if (err instanceof McpToolError) {
        log(
          `[pi-mcp-services] ${server}/${name} McpToolError: code=${err.code} retryable=${err.retryable}`,
        );
        return {
          content: [{ type: "text", text: err.message }],
          details: {
            error: true,
            code: err.code,
            retryable: err.retryable,
            source: err.source,
          },
        };
      }
      log(`[pi-mcp-services] ${server}/${name} error: ${err?.message}`);
      return {
        content: [
          { type: "text", text: `Error: ${err?.message ?? String(err)}` },
        ],
        details: { error: true },
      };
    }
  }
  if (kind === "web" || kind === "external") {
    if (manager && typeof manager.callTool === "function") {
      const result = await manager.callTool(server, name, args || {});
      return normalizeToolResult(result);
    }
    throw managerRequiredError(server);
  }
  throw unknownServerError(server);
}

// ---------------------------------------------------------------------------
// Spec 5 (M4) — host services surface with def NORMALIZATION.
// ---------------------------------------------------------------------------

/**
 * Normalize internal raw defs for the @orion/pi-runtime package adapters:
 * every def carrying a raw Zod `schema` without a JSON-Schema `inputSchema`
 * leaves this seam as a COPY with `inputSchema` derived via the EXACT
 * converter the bridged route uses (mcp-bridge::toToolSchema) — byte-parity
 * with `bridgeMcpTools`' `parameters` is the locked oracle. The raw catalog
 * def is never mutated. Defs already carrying an `inputSchema` (external/
 * web wire defs) pass through untouched.
 *
 * The package-side `ORION_PI_UNNORMALIZED_TOOL_DEF` guard
 * (adapter-registry.mjs::createMcpProxyTool) stays in place — it is the
 * fail-closed BACKSTOP, not the mechanism.
 *
 * @param {Array<object>} defs
 * @returns {Array<object>}
 */
export function normalizeInternalToolDefs(defs) {
  if (!Array.isArray(defs)) return defs;
  return defs.map((def) => {
    if (!def || typeof def !== "object") return def;
    if (def.inputSchema != null || def.schema == null) return def;
    let inputSchema;
    try {
      inputSchema = toToolSchema(def.schema);
    } catch {
      // Non-Zod / unserializable schema — same degradation the digest path
      // uses: an empty object schema (the proxy factory accepts it).
      inputSchema = { type: "object", properties: {} };
    }
    return { ...def, inputSchema };
  });
}

/**
 * Build the host-bound `services.mcp` surface for the @orion/pi-runtime
 * package (mcp-surface adapter contract: listServers / listTools /
 * callTool / surfaceDigest). Wraps this module's free functions with:
 *   - def normalization on internal listTools output (above);
 *   - the session's ExternalMcpManager + sandbox policy bound in;
 *   - the neutral catalog's precomputed secret-free surfaceDigest.
 *
 * Consumer-ready for the Spec 5/6 package threading — constructing this
 * surface has no side effects and owns no transport lifecycle.
 *
 * @param {NeutralCatalog} catalog
 * @param {{ manager?: object|null, sandboxPolicy?: object|null, log?: Function }} [opts]
 */
export function buildPiMcpServicesSurface(
  catalog,
  { manager = null, sandboxPolicy = null, log = noop } = {},
) {
  return {
    listServers: () => listMcpServers(catalog),
    listTools: (server) => {
      const defs = listTools(catalog, server, { manager });
      // Web/external defs arrive async from the manager already in wire
      // shape (inputSchema) — pass through untouched.
      if (defs && typeof defs.then === "function") return defs;
      return normalizeInternalToolDefs(defs);
    },
    callTool: (server, name, args) =>
      callTool(catalog, server, name, args, { manager, sandboxPolicy, log }),
    surfaceDigest: () => catalog?.surfaceDigest ?? null,
  };
}
