/**
 * Combined MCP Manager — Facade owning one external + one internal manager.
 *
 * Federates the `mcp` proxy tool's queries (`search` / `describe` /
 * `connect` / `callTool`) across both underlying managers and returns a
 * single deterministic result set so `createMcpProxyTool` can stay agnostic
 * to the dual-source backend.
 *
 * Determinism rules:
 *   - `serverNames` returns `[...external, ...internal]` (external first).
 *   - `searchTools(query)` concatenates external-first results, then
 *     deduplicates `(server, name)` pairs (keeps first occurrence) and
 *     sorts lexicographically by `(server, name)` for stable ordering
 *     across runs.
 *   - `findToolServer` / `describeTool` check external first then internal
 *     (parity with how external user-configured tools shadow internal ones
 *     when names collide — a user's MCP server takes precedence).
 *
 * Null tolerance: either side may be null. With both null, every method
 * is a safe no-op (`serverNames` is empty, `findToolServer` returns null,
 * `callTool` returns a "not available" envelope).
 *
 * External-side errors are caught and logged (never thrown) so a
 * misbehaving external server cannot break internal tool dispatch.
 *
 * @module engine/combined-mcp-manager
 */

export class CombinedMcpManager {
  /** @type {object|null} */
  #external;

  /** @type {object|null} */
  #internal;

  /** @type {function} */
  #log;

  /**
   * @param {object|null} externalManager - ExternalMcpManager instance or null.
   * @param {object|null} internalManager - InternalMcpManager instance or null.
   * @param {{ log?: function }} [opts]
   */
  constructor(externalManager, internalManager, { log } = {}) {
    this.#external = externalManager || null;
    this.#internal = internalManager || null;
    this.#log = log || (() => {});
  }

  get serverNames() {
    const ext = safeNames(this.#external);
    const int = safeNames(this.#internal);
    return [...ext, ...int];
  }

  /**
   * Connect to a server. Dispatches by ownership; null-tolerant.
   */
  async connect(name) {
    if (this.#external && safeNames(this.#external).includes(name)) {
      try {
        return await this.#external.connect(name);
      } catch (err) {
        this.#log(`[combined-mcp] external connect("${name}") failed: ${err?.message ?? String(err)}`);
        return null;
      }
    }
    if (this.#internal && safeNames(this.#internal).includes(name)) {
      return await this.#internal.connect(name);
    }
    return null;
  }

  /**
   * List tools. With a serverName, dispatches by ownership. Without, returns
   * `[{ server, name, description }]` from both managers (external first).
   */
  async listTools(serverName) {
    if (serverName) {
      if (this.#external && safeNames(this.#external).includes(serverName)) {
        return safeListTools(this.#external, serverName, this.#log);
      }
      if (this.#internal && safeNames(this.#internal).includes(serverName)) {
        return await this.#internal.listTools(serverName);
      }
      return [];
    }
    const merged = [];
    if (this.#external) {
      const ext = await safeListTools(this.#external, undefined, this.#log);
      for (const t of ext) merged.push(t);
    }
    if (this.#internal) {
      const int = await this.#internal.listTools();
      for (const t of int) merged.push(t);
    }
    return merged;
  }

  /**
   * Call a tool. Resolves the owning manager by `serverName`.
   */
  async callTool(serverName, toolName, args = {}) {
    if (this.#external && safeNames(this.#external).includes(serverName)) {
      try {
        return await this.#external.callTool(serverName, toolName, args);
      } catch (err) {
        this.#log(`[combined-mcp] external callTool("${serverName}/${toolName}") failed: ${err?.message ?? String(err)}`);
        return {
          content: [
            { type: 'text', text: `Error calling ${serverName}/${toolName}: ${err?.message ?? String(err)}` },
          ],
          details: { error: true },
        };
      }
    }
    if (this.#internal && safeNames(this.#internal).includes(serverName)) {
      return await this.#internal.callTool(serverName, toolName, args);
    }
    return {
      content: [
        { type: 'text', text: `Server "${serverName}" is not available.` },
      ],
    };
  }

  /**
   * Search across both managers. External first, dedup `(server,name)`,
   * stable sort by `(server, name)` for run-to-run determinism.
   */
  searchTools(query) {
    const out = [];
    if (this.#external) {
      try {
        const ext = this.#external.searchTools(query) || [];
        for (const r of ext) out.push(r);
      } catch (err) {
        this.#log(`[combined-mcp] external search failed: ${err?.message ?? String(err)}`);
      }
    }
    if (this.#internal) {
      const int = this.#internal.searchTools(query) || [];
      for (const r of int) out.push(r);
    }
    const seen = new Set();
    const deduped = [];
    for (const r of out) {
      const key = `${r.server}::${r.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(r);
    }
    deduped.sort((a, b) => {
      if (a.server === b.server) return a.name.localeCompare(b.name);
      return a.server.localeCompare(b.server);
    });
    return deduped;
  }

  /**
   * Describe a tool. External first, then internal (matches how external
   * shadows internal when names collide).
   */
  describeTool(toolName) {
    if (this.#external) {
      try {
        const ext = this.#external.describeTool(toolName);
        if (ext) return ext;
      } catch (err) {
        this.#log(`[combined-mcp] external describeTool failed: ${err?.message ?? String(err)}`);
      }
    }
    if (this.#internal) {
      const int = this.#internal.describeTool(toolName);
      if (int) return int;
    }
    return null;
  }

  /**
   * Find owning server. External first, then internal.
   */
  findToolServer(toolName) {
    if (this.#external) {
      try {
        const ext = this.#external.findToolServer(toolName);
        if (ext) return ext;
      } catch (err) {
        this.#log(`[combined-mcp] external findToolServer failed: ${err?.message ?? String(err)}`);
      }
    }
    if (this.#internal) {
      const int = this.#internal.findToolServer(toolName);
      if (int) return int;
    }
    return null;
  }

  /**
   * Status snapshot, merged from both managers (external first).
   */
  getStatus() {
    const status = {};
    if (this.#external) {
      try {
        const ext = this.#external.getStatus() || {};
        Object.assign(status, ext);
      } catch (err) {
        this.#log(`[combined-mcp] external getStatus failed: ${err?.message ?? String(err)}`);
      }
    }
    if (this.#internal) {
      const int = this.#internal.getStatus() || {};
      Object.assign(status, int);
    }
    return status;
  }

  /**
   * OAuth status for an external HTTP MCP server. Delegates external-first to
   * the external manager's `getOAuthStatus` (internal SDK servers — orion /
   * canvas / orion-tools — never use OAuth, so external-only delegation is
   * correct). Null-tolerant: when there is no external manager (or it lacks
   * `getOAuthStatus`), returns the same default shape `ExternalMcpManager`
   * returns for a missing entry. Never throws.
   *
   * @param {string} [serverName]
   * @returns {{ server: string, status: string, lastError: string|null }
   *           | Object<string, { status: string, lastError: string|null }>}
   */
  getOAuthStatus(serverName) {
    if (this.#external && typeof this.#external.getOAuthStatus === 'function') {
      try {
        return this.#external.getOAuthStatus(serverName);
      } catch (err) {
        this.#log(`[combined-mcp] external getOAuthStatus failed: ${err?.message ?? String(err)}`);
      }
    }
    if (typeof serverName === 'string') {
      return { server: serverName, status: 'unknown', lastError: null };
    }
    return {};
  }

  /**
   * Close both sides. Uses `Promise.allSettled` so one-side failure cannot
   * block the other.
   */
  async closeAll() {
    const ops = [];
    if (this.#external) ops.push(Promise.resolve().then(() => this.#external.closeAll()));
    if (this.#internal) ops.push(Promise.resolve().then(() => this.#internal.closeAll()));
    await Promise.allSettled(ops);
  }
}

function safeNames(manager) {
  if (!manager) return [];
  try {
    const names = manager.serverNames;
    return Array.isArray(names) ? names : [];
  } catch {
    return [];
  }
}

async function safeListTools(manager, serverName, log) {
  try {
    return await manager.listTools(serverName);
  } catch (err) {
    log(`[combined-mcp] external listTools failed: ${err?.message ?? String(err)}`);
    return [];
  }
}
