/**
 * Internal MCP Manager — Sibling to ExternalMcpManager.
 *
 * Provides the same public interface as `external-mcp-manager.mjs`
 * (`serverNames` / `connect` / `listTools` / `callTool` / `searchTools` /
 * `describeTool` / `findToolServer` / `getStatus` / `closeAll`) for the
 * INTERNAL SDK MCP servers (`orion`, `canvas`, `orion-tools`) so the `mcp`
 * proxy tool can broker their tools alongside user-configured external
 * servers via a single `CombinedMcpManager` facade.
 *
 * No transport, no async connect — internal handlers are local closures
 * captured during sidecar startup. `connect()` is therefore a no-op that
 * always returns `{ tools, status: 'connected' }`. `callTool()` invokes
 * the original handler with the args object and normalizes the result.
 *
 * This module is referenced by `mcp-bridge.mjs::buildPiCustomTools()` when
 * the new `proxyInternalMcp: true` flag is set (Phase 5).
 * When the flag is `false` (legacy / escape hatch) the existing
 * `bridgeMcpTools()` registers each tool individually as
 * `mcp__<server>__<tool>`.
 *
 * @module engine/internal-mcp-manager
 */

import { z } from 'zod';
import { normalizeToolResult, enforceWriteSandbox } from './mcp-bridge.mjs';

/**
 * Schema target string used for `z.toJSONSchema()` — kept identical to the
 * value used in `mcp-bridge.mjs::toToolSchema()` so describe output matches
 * what agents have been seeing from bridged tools (no behaviour drift).
 */
const SCHEMA_TARGET = 'draft-2020-12';

function ensureObjectRoot(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  if (schema.type === 'object') return schema;
  if (schema.oneOf || schema.anyOf) {
    return { type: 'object', oneOf: schema.oneOf || schema.anyOf };
  }
  return schema;
}

function toJsonSchema(zodSchema) {
  if (!zodSchema) return { type: 'object' };
  try {
    const raw = z.toJSONSchema(zodSchema, { target: SCHEMA_TARGET });
    delete raw['$schema'];
    return ensureObjectRoot(raw);
  } catch {
    return { type: 'object' };
  }
}

export class InternalMcpManager {
  /** @type {Map<string, Array<{ name: string, description: string, schema: any, handler: function }>>} */
  #serverTools = new Map();

  /** @type {Map<string, number>} */
  #lastUsedAt = new Map();

  /** @type {function} */
  #log;

  /**
   * P2.3 (PLAN-mcp-dual-engine-alignment, G4): frozen per-query sandbox
   * policy threaded from buildPiCustomTools' proxy branch. Consumed by
   * callTool() via the shared enforceWriteSandbox guard so proxied
   * orion-tools write_file/edit_file enforce the same denyWrite floor the
   * bridged route does. May be undefined (cron / early-init) — the guard
   * logs the gap and passes through, matching bridge behaviour.
   * @type {object|undefined}
   */
  #sandboxPolicy;

  /**
   * @param {Array<{ serverName: string, tools: Array<{ name: string, description: string, schema: any, handler: function }> }>} internalServers
   *   The shape produced by `extractMcpToolDefs()` (see mcp-bridge.mjs).
   * @param {{ log?: function, sandboxPolicy?: object }} [opts]
   */
  constructor(internalServers, { log, sandboxPolicy } = {}) {
    this.#log = log || (() => {});
    this.#sandboxPolicy = sandboxPolicy;
    if (!Array.isArray(internalServers)) return;
    for (const entry of internalServers) {
      if (!entry || typeof entry !== 'object') continue;
      const { serverName, tools } = entry;
      if (!serverName || !Array.isArray(tools)) continue;
      this.#serverTools.set(serverName, tools);
      this.#lastUsedAt.set(serverName, Date.now());
    }
  }

  get serverNames() {
    return Array.from(this.#serverTools.keys());
  }

  /**
   * No-op connect — internal handlers are local closures, always "connected".
   * Mirrors `ExternalMcpManager.connect()` so callers can dispatch uniformly.
   */
  async connect(name) {
    const tools = this.#serverTools.get(name);
    if (!tools) return null;
    this.#lastUsedAt.set(name, Date.now());
    return {
      client: null,
      transport: null,
      tools: tools.map((t) => ({ name: t.name, description: t.description })),
      status: 'connected',
      lastUsedAt: this.#lastUsedAt.get(name),
    };
  }

  /**
   * List tools for a specific server, or for all servers when name is omitted.
   */
  async listTools(serverName) {
    if (serverName) {
      const tools = this.#serverTools.get(serverName) || [];
      return tools.map((t) => ({ name: t.name, description: t.description }));
    }
    const all = [];
    for (const [name, tools] of this.#serverTools) {
      for (const t of tools) {
        all.push({ server: name, name: t.name, description: t.description });
      }
    }
    return all;
  }

  /**
   * Call a tool by `(serverName, toolName)`. Invokes the original closure
   * captured by `extractMcpToolDefs()` and normalizes the result via the
   * same logic `bridgeMcpTools()` uses (single source of truth).
   */
  async callTool(serverName, toolName, args = {}) {
    const tools = this.#serverTools.get(serverName);
    if (!tools) {
      return {
        content: [
          {
            type: 'text',
            text: `Server "${serverName}" is not available.`,
          },
        ],
      };
    }
    const def = tools.find((t) => t.name === toolName);
    if (!def) {
      return {
        content: [
          {
            type: 'text',
            text: `Tool "${toolName}" not found on server "${serverName}".`,
          },
        ],
      };
    }
    this.#lastUsedAt.set(serverName, Date.now());
    // P2.3 (G4): proxy-mode sandbox floor. Same shared write-guard the
    // bridged route runs in bridgeMcpTools' execute wrapper — proxied
    // orion-tools write_file/edit_file can never bypass denyWrite. The guard
    // self-scopes to the mutator set; everything else returns allowed.
    const guard = enforceWriteSandbox({
      serverName,
      toolName,
      args,
      sandboxPolicy: this.#sandboxPolicy,
      log: this.#log,
    });
    if (!guard.allowed) return guard.result;
    try {
      const result = await def.handler(args);
      return normalizeToolResult(result);
    } catch (err) {
      this.#log(
        `[internal-mcp] ${serverName}/${toolName} error: ${err?.message ?? String(err)}`,
      );
      return {
        content: [
          {
            type: 'text',
            text: `Error calling ${serverName}/${toolName}: ${err?.message ?? String(err)}`,
          },
        ],
        details: { error: true },
      };
    }
  }

  /**
   * Case-insensitive substring match against tool name + description.
   * Returns `[{ server, name, description }]` ordered by server then name
   * for deterministic output.
   */
  searchTools(query) {
    const q = String(query || '').toLowerCase();
    if (!q) return [];
    const results = [];
    for (const [serverName, tools] of this.#serverTools) {
      for (const t of tools) {
        const nameMatch = (t.name || '').toLowerCase().includes(q);
        const descMatch = (t.description || '').toLowerCase().includes(q);
        if (nameMatch || descMatch) {
          results.push({
            server: serverName,
            name: t.name,
            description: t.description || '',
          });
        }
      }
    }
    return results;
  }

  /**
   * Describe a tool. Returns `{ server, name, description, inputSchema }`
   * where `inputSchema` is the same JSON schema shape callers see for
   * bridged tools today (`z.toJSONSchema(schema, { target: 'draft-2020-12' })`).
   */
  describeTool(toolName) {
    for (const [serverName, tools] of this.#serverTools) {
      const def = tools.find((t) => t.name === toolName);
      if (def) {
        return {
          server: serverName,
          name: def.name,
          description: def.description || '',
          inputSchema: toJsonSchema(def.schema),
        };
      }
    }
    return null;
  }

  /**
   * Locate which server owns a tool, scanning in insertion order.
   */
  findToolServer(toolName) {
    for (const [serverName, tools] of this.#serverTools) {
      if (tools.some((t) => t.name === toolName)) return serverName;
    }
    return null;
  }

  /**
   * Status snapshot per server. Internal servers are always 'connected'
   * (no transport, handlers are local closures) — symmetry with
   * `ExternalMcpManager.getStatus()`.
   */
  getStatus() {
    const status = {};
    for (const [name, tools] of this.#serverTools) {
      const last = this.#lastUsedAt.get(name) || Date.now();
      status[name] = {
        status: 'connected',
        tools: tools.length,
        idle: Math.max(0, Date.now() - last),
      };
    }
    return status;
  }

  /**
   * No-op close — internal servers have no transport. Provided for
   * interface symmetry so `CombinedMcpManager.closeAll()` can fire-and-forget
   * across both managers without branching.
   */
  async closeAll() {
    this.#lastUsedAt.clear();
    return undefined;
  }
}
