/**
 * MCP OAuth status snapshot — `collectOAuthStatuses` (P5.1, G7).
 *
 * Extracted from sdk-runner.mjs (IMPL-006 origin) so the snapshot logic is
 * unit-testable without booting the sidecar entry point (same pattern as the
 * P4.2 `refreshMcpConfigSnapshot` extraction into config/mcp-config-snapshot.mjs).
 *
 * Status is derived from THREE merged sources (base → overlay → pending flow):
 *   1. Token storage on disk (vault `.orion/mcp-oauth/<server>/tokens.json`) —
 *      the `'connected'` vs `'needs_auth'` BASE.
 *   2. The OAuth singleton's process-scoped status OVERLAY
 *      (`OAuthSingleton.getStatusOverlay()`) — written by ExternalMcpManager
 *      status transitions (forwarded from `#setOAuthStatus`) and by the
 *      singleton's own callback failures. Negative states
 *      (`'error'` / `'needs_auth'` / `'unreachable'`) survive into the
 *      snapshot and OVERRIDE the tokens-on-disk base — e.g. a
 *      non-InvalidGrant 401-after-connected leaves tokens on disk (P0-15)
 *      but must NOT render as `'connected'`.
 *   3. The singleton's pending-state registry (`hasActiveFlow`, P3.4) —
 *      an unexpired in-flight browser flow wins LAST as `'authenticating'`
 *      (the most current truth while the user is mid-redirect).
 *
 * KNOWN LIMITATION (by design — do not re-file): the overlay's
 * `'error'` / `'unreachable'` / `'needs_reauth'`-derived states are sourced
 * from Pi-side `ExternalMcpManager` events ONLY. Claude-only sessions
 * construct no manager and never populate the overlay, so for Claude-only
 * servers tokens-on-disk remains the sole signal. The snapshot is
 * intentionally NOT engine-complete (the per-turn manager is never consulted
 * directly — documented three-lifetimes design,
 * docs/architecture/mcp-oauth-singleton-ownership.md).
 *
 * @module engine/mcp-oauth/status-snapshot
 */

import { isOAuthEligible } from "../../lib/mcp-oauth-eligibility.mjs";

/** Overlay states that override a tokens-on-disk 'connected' base. */
const NEGATIVE_OVERLAY_STATUSES = new Set([
  "error",
  "needs_auth",
  "unreachable",
]);

/**
 * Aggregate per-server OAuth status for the Settings UI.
 *
 * Returns alphabetical Vec<{ server, status, lastError, expiresAt }>.
 *
 * @param {object} singleton OAuthSingleton instance (vaultRoot + hasActiveFlow + getStatusOverlay)
 * @param {object} mcpServers map of serverName → server config
 * @param {{ log?: Function }} [opts]
 * @returns {Promise<Array<{ server: string, status: string, lastError: string|null, expiresAt: string|null }>>}
 */
export async function collectOAuthStatuses(singleton, mcpServers, opts = {}) {
  const log = typeof opts.log === "function" ? opts.log : () => {};
  const out = [];
  if (!mcpServers || typeof mcpServers !== "object") {
    return out;
  }
  // Lazy import to avoid circular load at sidecar startup.
  const { TokenStorage } = await import("./token-storage.mjs");

  const names = Object.keys(mcpServers).sort();
  for (const name of names) {
    const def = mcpServers[name];
    // Ground-truth OAuth detection via shared helper (lib/mcp-oauth-eligibility.mjs).
    if (!isOAuthEligible(def)) continue;

    // P1a (2026-06-14): sse+oauth is now SUPPORTED — the SSE transport carries
    // the authProvider (external-mcp-manager.mjs + the OAuthSingleton transport
    // factory), so an oauth-marked SSE entry authenticates and persists tokens
    // exactly like http. It therefore falls through to the normal token-on-disk
    // status path below (no special 'unsupported_transport' case).

    // Source 1 — tokens-on-disk base.
    let status = "needs_auth";
    let lastError = null;
    let expiresAt = null;
    try {
      const storage = new TokenStorage({
        vaultRoot: singleton.vaultRoot,
        serverName: name,
        log,
      });
      const tokens = await storage.readTokens();
      if (tokens && (tokens.access_token || tokens.refresh_token)) {
        status = "connected";
        if (typeof tokens.expires_at === "number") {
          expiresAt = new Date(tokens.expires_at).toISOString();
        } else if (typeof tokens.expires_in === "number" && tokens.obtained_at) {
          expiresAt = new Date(
            tokens.obtained_at + tokens.expires_in * 1000,
          ).toISOString();
        }
      }
    } catch (err) {
      // No vault / corrupt token → "needs_auth" with the error captured.
      lastError = String(err?.message ?? err);
    }

    // Source 2 — process-scoped status overlay (Pi-manager-sourced; see the
    // module-level engine-limitation note). Negative states override the base.
    if (typeof singleton?.getStatusOverlay === "function") {
      const overlay = singleton.getStatusOverlay(name);
      if (overlay && NEGATIVE_OVERLAY_STATUSES.has(overlay.status)) {
        status = overlay.status;
        if (overlay.lastError) {
          lastError = overlay.lastError;
        }
      }
    }

    // Source 3 — an unexpired in-flight browser flow (P3.4 pending-state
    // registry) wins last: while the user is mid-redirect, 'authenticating'
    // is the most current truth regardless of tokens or overlay.
    if (
      typeof singleton?.hasActiveFlow === "function" &&
      singleton.hasActiveFlow(name)
    ) {
      status = "authenticating";
    }

    out.push({ server: name, status, lastError, expiresAt });
  }
  return out;
}
