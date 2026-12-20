import { isOAuthEligible } from "./mcp-oauth-eligibility.mjs";

/**
 * Shared cron/autopilot MCP server filter (P0-14, IMPL-005).
 *
 * Single source of truth for "which MCP servers can safely run in a
 * browser-absent execution context (cron + autopilot dispatch)?"
 *
 * `cron/context.mjs`, `autopilot/dispatcher.mjs`, AND (P2.1, G11) the
 * per-query catalog build `query/neutral-mcp-catalog.mjs` all import this helper.
 * Without a single source of truth the filter conditions drift — sixth-pass
 * premortem caught exactly this: the original H1/H3 fix patched cron only,
 * leaving autopilot dispatch to construct ExternalMcpManager with the full
 * unfiltered map, so a vault with HTTP/OAuth servers in `.mcp.json` plus an
 * active autopilot trigger would attempt OAuth, hit the no-browser context,
 * and silently hang forever (no UI to surface the error).
 *
 * ## Bot posture (P2.1 decision, recorded 2026-06-12)
 *
 * Bot sessions (bot/bot-service.mjs) deliberately do NOT call this filter —
 * a human is present on the messaging surface (unlike cron/autopilot), and
 * OAuth servers carry injected headers (P1.2) so already-authorized servers
 * work. Filtering applies only to browser-absent contexts: cron + autopilot.
 *
 * ## Filter rule (broader-than-D5-strict on purpose)
 *
 * D5 strictly mandates: drop OAuth-eligible servers (per `isOAuthEligible`
 * in lib/mcp-oauth-eligibility.mjs) from cron. This helper is BROADER: it
 * also drops any server with a truthy `url` (i.e. HTTP/SSE), even when no
 * OAuth flag is set.
 *
 * Why broader:
 *   1. HTTP MCP servers may transparently require OAuth on first call
 *      (server discovery + DCR happens on UnauthorizedError, not from
 *      static config). Detecting "this HTTP server will require OAuth"
 *      pre-connection requires a probe request that itself can't run
 *      in cron without a network policy decision.
 *   2. Hostnames in HTTP MCP configs are user-trusted at config time
 *      but the network reach from cron is policy-divergent — different
 *      proxies, different env vars, different kerberos/VPN state.
 *   3. Stdio servers are local subprocesses with no browser dependency,
 *      so they pass through cleanly.
 *
 * If a future use case demands HTTP-without-OAuth in cron (e.g. a public
 * read-only HTTP MCP), add an explicit `def.cronSafe === true` opt-in to
 * the filter rule. Do NOT relax the broad rule wholesale.
 *
 * ## Anti-patterns
 *
 *   - Do NOT inline this filter in cron/context.mjs and autopilot/dispatcher.mjs
 *     separately — drift will reintroduce the autopilot bypass bug.
 *   - Do NOT make this filter nullable / optional — both paths MUST call it.
 *
 * @module lib/mcp-cron-filter
 */

/**
 * Filter MCP servers down to those safe for browser-absent execution.
 *
 * Removes any server that is OAuth-eligible (per `isOAuthEligible` in
 * lib/mcp-oauth-eligibility.mjs) OR has a truthy `url`. Stdio servers
 * (those with `command`) and any server explicitly opted in via
 * `def.cronSafe === true` (future use) pass through.
 *
 * @param {Object<string, object> | null | undefined} mcpServers
 *   Map of server name → server definition. May be null/undefined; helper
 *   tolerates both and returns `{ filtered: {}, removed: [] }`.
 * @param {(message: string) => void} [log]
 *   Logging fn. Called once with a summary line if any servers were removed.
 *   Defaults to no-op.
 * @returns {{ filtered: Object<string, object>, removed: string[] }}
 *   `filtered` is the safe subset (object map). `removed` is the array of
 *   removed server names (sorted alphabetically for deterministic logs).
 */
export function filterCronUnsafeServers(mcpServers, log) {
  const logFn = typeof log === 'function' ? log : () => {};

  if (!mcpServers || typeof mcpServers !== 'object') {
    return { filtered: {}, removed: [] };
  }

  /** @type {Object<string, object>} */
  const filtered = {};
  /** @type {string[]} */
  const removed = [];

  for (const [name, def] of Object.entries(mcpServers)) {
    if (isCronUnsafe(def)) {
      removed.push(name);
    } else {
      filtered[name] = def;
    }
  }

  if (removed.length > 0) {
    removed.sort();
    logFn(
      `[mcp-cron-filter] Removed ${removed.length} HTTP/OAuth server(s) ` +
        `(${removed.join(', ')}) — cron context skips browser flows.`,
    );
  }

  return { filtered, removed };
}

function isCronUnsafe(def) {
  if (!def || typeof def !== 'object') return false;
  // Stdio servers are always safe (local subprocess, no browser dependency).
  if (def.command) return false;
  // Explicit opt-in (future): allow user to mark a server cronSafe.
  if (def.cronSafe === true) return false;
  // OAuth-flagged → always unsafe. Eligibility is the ground-truth predicate
  // from lib/mcp-oauth-eligibility.mjs (D1 strict semantic).
  if (isOAuthEligible(def)) return true;
  // HTTP/SSE without explicit oauth flag → broader-than-D5 default-deny.
  // This is a SEPARATE concern from OAuth eligibility: HTTP servers may
  // transparently require OAuth on first call, and we cannot distinguish
  // that from config alone — so we deny defensively at the cron layer only.
  if (def.url) return true;
  return false;
}
