/**
 * Shared chat-session MCP server curation + health-gate filters (SID-174).
 *
 * Single source of truth for two interactive-session questions:
 *   1. "Which MCP servers has the user opted OUT of chat exposure?"
 *      (`filterChatDisabledServers` — the Studio → Tools "Active in chat"
 *      toggle persists `chatEnabled: false` on the `.mcp.json` entry).
 *   2. "Which servers have KNOWN-BROKEN auth this session?"
 *      (`filterUnhealthyServers` — fed by injectOAuthHeaders' brokenAuth set;
 *      a server with an existing-but-unrefreshable token is excluded from the
 *      session instead of being bridged header-less and failing at call time).
 *
 * Both filters run ONCE at the assembly choke point
 * (`query/neutral-mcp-catalog.mjs`) and the curated map is consumed by the
 * Pi engine via the returned `mcpConfig.mcpServers`.
 *
 * ## Anti-patterns (same lesson as lib/mcp-cron-filter.mjs)
 *
 *   - Do NOT inline these predicates at call sites — the cron-filter history
 *     shows inlined copies drift and reintroduce bypass bugs.
 *   - Do NOT mutate the input map — `filtered` is always a NEW object;
 *     `mcpConfig.mcpServers` itself is NEVER mutated (maintained invariant).
 *   - Chat curation applies to INTERACTIVE sessions only. Cron/autopilot
 *     filtering stays owned by `filterCronUnsafeServers` — do not compose
 *     chat curation into those paths.
 *
 * @module lib/mcp-chat-filter
 */

/**
 * Filter out servers the user disabled for chat sessions.
 *
 * Predicate: `def.chatEnabled === false`. Absent or any other value =
 * enabled (back-compat default-on, matching the `disabled` key convention
 * where absence means enabled).
 *
 * @param {Object<string, object> | null | undefined} mcpServers
 *   Map of server name → server definition. Tolerates null/undefined.
 * @param {(message: string) => void} [log]
 *   Logging fn. Called once with a summary line if any servers were removed.
 * @returns {{ filtered: Object<string, object>, removed: string[] }}
 *   `filtered` is a NEW map (input never mutated). `removed` is sorted
 *   alphabetically for deterministic logs.
 */
export function filterChatDisabledServers(mcpServers, log) {
  const logFn = typeof log === 'function' ? log : () => {};

  if (!mcpServers || typeof mcpServers !== 'object') {
    return { filtered: {}, removed: [] };
  }

  /** @type {Object<string, object>} */
  const filtered = {};
  /** @type {string[]} */
  const removed = [];

  for (const [name, def] of Object.entries(mcpServers)) {
    if (def && typeof def === 'object' && def.chatEnabled === false) {
      removed.push(name);
    } else {
      filtered[name] = def;
    }
  }

  if (removed.length > 0) {
    removed.sort();
    logFn(
      `[mcp-chat-filter] Removed ${removed.length} chat-disabled server(s) ` +
        `(${removed.join(', ')}) — user opted out via Studio → Tools.`,
    );
  }

  return { filtered, removed };
}

/**
 * Filter out servers with known-broken auth this session.
 *
 * `brokenAuthNames` is computed by `injectOAuthHeaders`
 * (engine/mcp-oauth/claude-header-injection.mjs): OAuth-eligible servers
 * whose token file EXISTS but could not be read/refreshed. Never-authed
 * servers (no token file) are NOT in the set — they are first-time-auth
 * candidates, not "known-broken".
 *
 * @param {Object<string, object> | null | undefined} mcpServers
 * @param {Set<string> | string[] | null | undefined} brokenAuthNames
 * @param {(message: string) => void} [log]
 * @returns {{ filtered: Object<string, object>, removed: string[] }}
 */
export function filterUnhealthyServers(mcpServers, brokenAuthNames, log) {
  const logFn = typeof log === 'function' ? log : () => {};

  if (!mcpServers || typeof mcpServers !== 'object') {
    return { filtered: {}, removed: [] };
  }

  const broken =
    brokenAuthNames instanceof Set
      ? brokenAuthNames
      : new Set(Array.isArray(brokenAuthNames) ? brokenAuthNames : []);

  /** @type {Object<string, object>} */
  const filtered = {};
  /** @type {string[]} */
  const removed = [];

  for (const [name, def] of Object.entries(mcpServers)) {
    if (broken.has(name)) {
      removed.push(name);
    } else {
      filtered[name] = def;
    }
  }

  if (removed.length > 0) {
    removed.sort();
    logFn(
      `[mcp-health-gate] Removed ${removed.length} broken-auth server(s) ` +
        `(${removed.join(', ')}) — excluded from this session; re-connect in Studio → Tools.`,
    );
  }

  return { filtered, removed };
}

const PROBE_BLOCKING_STATUSES = new Set([
  'disabled',
  'probe_skipped',
  'invalid_config',
  'missing_secret',
  'auth_required',
  'registered_client_required',
  'unreachable',
  'unsupported_transport',
  'binary_missing',
  'package_missing',
  'error',
]);

/**
 * Filter out servers with a known persisted probe failure.
 *
 * Unknown/unprobed servers are left alone for backwards compatibility. Once a
 * server has a probe row, only `healthy` keeps it in the runtime set.
 *
 * @param {Object<string, object> | null | undefined} mcpServers
 * @param {Map<string, {status:string,reason?:string|null}> | Object<string, {status:string,reason?:string|null}> | null | undefined} healthSnapshot
 * @param {(message: string) => void} [log]
 * @returns {{ filtered: Object<string, object>, removed: Array<{name:string,status:string,reason:string|null}> }}
 */
export function filterProbeUnhealthyServers(mcpServers, healthSnapshot, log) {
  const logFn = typeof log === 'function' ? log : () => {};

  if (!mcpServers || typeof mcpServers !== 'object') {
    return { filtered: {}, removed: [] };
  }

  const lookup = (name) => {
    if (healthSnapshot instanceof Map) return healthSnapshot.get(name);
    if (healthSnapshot && typeof healthSnapshot === 'object') return healthSnapshot[name];
    return null;
  };

  /** @type {Object<string, object>} */
  const filtered = {};
  /** @type {Array<{name:string,status:string,reason:string|null}>} */
  const removed = [];

  for (const [name, def] of Object.entries(mcpServers)) {
    const health = lookup(name);
    const status = typeof health?.status === 'string' ? health.status : null;
    if (status && PROBE_BLOCKING_STATUSES.has(status)) {
      removed.push({
        name,
        status,
        reason: typeof health.reason === 'string' ? health.reason : null,
      });
    } else {
      filtered[name] = def;
    }
  }

  if (removed.length > 0) {
    removed.sort((a, b) => a.name.localeCompare(b.name));
    logFn(
      `[mcp-probe-gate] Removed ${removed.length} probe-unhealthy server(s) ` +
        `(${removed.map((r) => `${r.name}:${r.status}`).join(', ')}) — run orion mcp probe after fixing the server.`,
    );
  }

  return { filtered, removed };
}

/**
 * Rough token-count estimate for a set of MCP tool schemas.
 *
 * Heuristic only (~4 chars/token on JSON): used in sidecar LOGS to make the
 * per-session tool-schema footprint observable. Do NOT surface in UI as fact
 * — real usage comes from the engines' `contextTokens` events.
 *
 * Accepts either the mcp-bridge flatten shape
 * (`[{serverName, tools: [{name, description, inputSchema}]}]`) or a flat
 * array of tool defs (`[{name, description, inputSchema}]`).
 *
 * @param {Array<object> | null | undefined} toolDefs
 * @returns {number} estimated tokens (0 for empty/invalid input)
 */
export function estimateToolSchemaTokens(toolDefs) {
  if (!Array.isArray(toolDefs) || toolDefs.length === 0) return 0;

  let chars = 0;
  for (const entry of toolDefs) {
    if (!entry || typeof entry !== 'object') continue;
    const tools = Array.isArray(entry.tools) ? entry.tools : [entry];
    for (const t of tools) {
      if (!t || typeof t !== 'object') continue;
      try {
        chars += JSON.stringify({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema ?? t.schema ?? null,
        }).length;
      } catch {
        // Circular/unserializable schema — skip; estimate stays a floor.
      }
    }
  }
  return Math.ceil(chars / 4);
}
