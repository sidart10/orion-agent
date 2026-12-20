/**
 * Public exports for the MCP OAuth module (PLAN-mcp-http-oauth).
 *
 * Four modules compose the OAuth 2.1 flow for external HTTP/SSE MCP servers:
 *
 *   - OrionOAuthProvider — implements SDK's OAuthClientProvider interface;
 *     bridges SDK callbacks to vault storage + browser launcher.
 *   - TokenStorage      — vault-scoped 0600 JSON store (tokens / DCR client
 *     info / PKCE verifier), atomic writes, granular clears.
 *   - CallbackServer    — shared 127.0.0.1:19876 listener that demuxes
 *     concurrent flows by `state` parameter (pinned port per D8 Option A).
 *   - OAuthSingleton    — process-scoped owner of CallbackServer + provider
 *     cache + pending state/transport registry.
 *
 * Ownership contract (SOL-ISS-20260427-005): OAuthSingleton owns ONE
 * CallbackServer instance per sidecar process and hands out per-server
 * providers to per-turn managers. Managers own transport teardown only.
 *
 * Cleanup contract (P0-15): all credential invalidation goes through
 * `provider.invalidateCredentials(scope)` so SDK auto-fire (auth.js:149,153)
 * and manager-side cleanup share one code path. Callers MUST NOT call
 * TokenStorage.clear*() directly from outside the provider.
 *
 * @module engine/mcp-oauth
 */

export { OrionOAuthProvider } from './orion-oauth-provider.mjs';
export { TokenStorage } from './token-storage.mjs';
export { OAuthSingleton, getOAuthSingleton } from './oauth-singleton.mjs';
export {
  CallbackServer,
  OAUTH_CALLBACK_PORT,
  OAUTH_CALLBACK_REDIRECT_URI,
} from './callback-server.mjs';
