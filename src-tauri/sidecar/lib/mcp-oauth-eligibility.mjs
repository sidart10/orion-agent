/**
 * MCP OAuth Eligibility — shared ground-truth predicates.
 *
 * Three call-sites in src-tauri/sidecar/ previously inlined OAuth-eligibility
 * predicates with divergent semantics (silent half-bug): sdk-runner.mjs (strict),
 * lib/mcp-cron-filter.mjs (permissive + URL-fallback), and
 * engine/external-mcp-manager.mjs (permissive + url-required). Same MCP config
 * yielded different answers across UI status, cron filtering, and transport
 * OAuth-wrapping — producing inconsistent state (e.g. transport wrapped in OAuth
 * while UI status stuck on "needs_auth" forever).
 *
 * Decision D1 (locked in lite-plan mcp-oauth-eligibility-shared-helper-2026-05-11):
 * unify on sdk-runner's strict semantic. A config without explicit OAuth markers
 * is NOT OAuth-eligible. Explicit `oauth: false` is an opt-out and always wins.
 *
 * Divergence table (rows where pre-refactor behavior split):
 *   { auth: "oauth" }                                    → true
 *   { auth: "oauth", url: "https://..." }                → true
 *   { oauth: { enabled: undefined }, url: "https://..." }→ false (silent half-bug fix)
 *   { oauth: false, url: "https://..." }                 → false (opt-out wins)
 *   { oauth: { enabled: true } }                         → true
 *   { url: "https://..." } (HTTP, no oauth flag)         → false (eligibility-pure)
 *
 * This module is the ground truth for OAuth detection. Transport-level concerns
 * (url-presence, stdio-skip, cron-safety) belong at call sites and are layered
 * on top — see `requiresBrowserFlow` for the broader-than-OAuth predicate used
 * by cron filtering.
 */

/**
 * Pure predicate: is this MCP server config OAuth-eligible?
 *
 * Returns true iff the config explicitly declares OAuth, either via the
 * canonical `auth: 'oauth'` form or the legacy `oauth: true | { enabled: true }`
 * shape. Explicit `oauth: false` always wins as opt-out.
 *
 * @param {object|null|undefined} def — MCP server config object
 * @returns {boolean}
 */
export function isOAuthEligible(def) {
  if (def == null || typeof def !== "object") return false;
  if (def.oauth === false) return false;
  if (def.auth === "oauth") return true;
  if (def.oauth === true) return true;
  if (
    def.oauth &&
    typeof def.oauth === "object" &&
    def.oauth.enabled === true
  ) {
    return true;
  }
  return false;
}

/**
 * Superset predicate: does this config require a browser flow?
 *
 * Returns true if OAuth is declared OR if the server is an HTTP transport
 * (def.url) without explicit stdio (def.command) or cron-safe opt-in
 * (def.cronSafe). The URL default-deny exists because HTTP servers may
 * transparently require OAuth on first call; cron contexts cannot distinguish
 * that from config alone and must deny defensively.
 *
 * Stdio (`def.command`) always short-circuits to false — local subprocesses
 * never need a browser flow. Explicit `cronSafe: true` short-circuits to false
 * as a future opt-in.
 *
 * @param {object|null|undefined} def — MCP server config object
 * @returns {boolean}
 */
export function requiresBrowserFlow(def) {
  if (def == null || typeof def !== "object") return false;
  if (def.command) return false;
  if (def.cronSafe === true) return false;
  if (isOAuthEligible(def)) return true;
  if (def.url) return true;
  return false;
}
