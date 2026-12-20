> Last verified against code: **2026-11-11**.

# MCP OAuth Singleton Ownership

Sidecar paths below are relative to `src-tauri/sidecar/`. Code comments cite the hard rules below by number; keep the numbering.

## Why

OAuth for external HTTP MCP servers must outlive any one query turn. A turn cancel, a teardown, or a Settings-triggered auth flow started while no query is running (IDLE) can all outlive the per-turn `ExternalMcpManager`, so the callback that finishes token persistence needs a stable owner.

That owner is `OAuthSingleton` in `engine/mcp-oauth/oauth-singleton.mjs`. `getOAuthSingleton({cacheKey: 'default'})` returns one instance per sidecar process; `sdk-runner.mjs` boot creates it with the translating emit (Hard Rule 8).

**One instance per process, not per app.** Rust runs a pool of sidecar processes (`calculate_max_sidecars()` in `src-tauri/src/sidecar/registry/mod.rs`, clamped to 5..=200 by available RAM) plus the `__system__` control-plane sidecar. Each process has its own singleton. OAuth commands from Settings go to an idle chat sidecar, else `__system__` (`oauth_sidecar_id()` in `src-tauri/src/commands/mcp_oauth.rs`). The callback port is pinned to `127.0.0.1:19876` (`CALLBACK_PORT` in `engine/mcp-oauth/callback-server.mjs`), so only one process can hold the listener at a time; the server fails loud on `EADDRINUSE`. The host pool and the reserved `__system__` id are described in [sidecar-overview.md](sidecar-overview.md#process-topology); handle state and `broadcast_ipc` are described in [rust-sidecar-layer.md](rust-sidecar-layer.md).

## The three lifetimes

### 1. Sidecar-process lifetime — `OAuthSingleton`

- the shared `CallbackServer`
- one `OrionOAuthProvider` per server, created via `registerProvider` with the singleton's emit forwarded
- the pending OAuth-state registry, pending transports, and the status overlay read by Settings

This state survives query turns, autopilot teardown, and IDLE auth starts.

Entry points, each reached from an `sdk-runner.mjs` command case:

- `startFlow(serverName, serverDef)` (`mcp_oauth_start_flow`) — starts an auth flow outside a query turn. It bounds `client.connect()` by a deadline (`connectTimeoutMs` option, else `ORION_MCP_OAUTH_CONNECT_TIMEOUT_MS`, else 10 000 ms). It returns `started` on a 401 challenge, `already_authorized` when tokens are present, and `requires_registered_client` when the server issues no challenge and no tokens exist.
- `revokeTokens(serverName, serverDef)` (`mcp_oauth_disconnect` with `revoke: true`) — best-effort RFC 7009 revocation at the server's `revocation_endpoint`, 5 s timeout. It never throws; it returns `{revoked, reason?}`.
- `unregisterServer(serverName)` (`mcp_oauth_disconnect`) — calls `invalidateCredentials('all')` on that server's provider (which deletes its token files), then drops the provider, pending transport and pending states.
- `reset({newVaultRoot})` (`mcp_oauth_reset`) — see Hard Rule 2.
- `shutdown()` — process exit only; see Hard Rules 3 and 9.

### 2. Transport lifetime — `ExternalMcpManager` (`engine/external-mcp-manager.mjs`)

Each manager owns its `Client`, its transport, and its tool-discovery cache. OAuth state never lives on a manager.

Construction sites:

- **`engine/pi-session-host.mjs`**: the Pi session path — interactive, autopilot and bot sessions, when external servers exist. Plain cron gets none (`mergePiMcpServers` returns `{}`). It passes `oauthSingleton: getOAuthSingleton({cacheKey:'default'})`.
  - **Fresh turns** close their manager with `closeAll()` in the turn's `finally`.
  - **Cached interactive sessions** own a session-scoped manager, stored via `pi-live-session-cache.attachManager`.
    - It is closed on `removeSession` / `cleanupIdle` / `removeAll`, transport-only (Hard Rule 1).
    - On every cached-turn reuse it is re-synced with `updateServerDefs(...)`. That covers secret-only changes such as a rotated header, because those do not move the fingerprint.
    - Any MCP def **shape** change (zero to nonzero servers and back included) evicts the cached session, because `mcpSurfaceDigest` is an execution-fingerprint input.
- **`sdk-runner.mjs` `list_mcp_server_tools`**: a short-lived manager for Settings "Load tools". It reuses the singleton and tears down with `closeAll()` only.
- **`config/mcp-probe.mjs`**: the health probe. It runs with `oauthSingleton: null` and therefore never starts an auth flow.

### 3. Per-flow lifetime — keyed by OAuth `state`

- One pending state maps to one server/provider continuation.
- TTL is 10 minutes (`STATE_TTL_MS`). The sweeper runs every 60 s (`SWEEP_INTERVAL_MS`, `unref`'d).
- Expired entries are logged (`Evicted stale state …`) and removed. The sweeper evicts only state entries; pending transports are released through `clearPendingTransport(server)`.

## Hard rules

1. `ExternalMcpManager.closeAll()` closes transports only. It must never call `oauthSingleton.reset()` or `oauthSingleton.shutdown()`.
2. `OAuthSingleton.reset({newVaultRoot})` does four things and keeps the callback server listening:
   - calls `invalidateCredentials('all')` on every registered provider, which deletes that vault's token files;
   - re-roots token storage to `newVaultRoot`;
   - clears the providers, pending transports, status overlay, and pending states;
   - cancels the waiters on those states.

   `reset()` is one of two paths that delete token files; the other is `unregisterServer()` on a user disconnect (see above).
3. `OAuthSingleton.shutdown()` is only for sidecar process exit.
4. When owned by the singleton, the provider runs with `awaitCallbackInRedirect: false`. `redirectToAuthorization()` emits the redirect and registers state, but does not wait inline for the callback.
5. Auth changes propagate from Rust as the `mcp_oauth_reset` command, broadcast to every sidecar by `trigger_mcp_oauth_reset_for_auth` in `src-tauri/src/commands/auth.rs`. On sign-in it is sent only when the uid changed and the credential lifecycle outcome is `Ready`, carrying whatever vault root `ActiveVaultState` holds at that moment (`null` when no vault is active yet, for example at app launch; see [vault-path-model.md](vault-path-model.md)). On sign-out it is sent only when the outcome is `Ready`, carrying no vault root.
6. Sign-in to a different vault must re-root future token storage before any new token write. `reset({newVaultRoot})` does this.
7. Pending OAuth state must never be stored on a per-turn object.
8. **Browser launch is Rust-owned** (tauri-plugin-opener):
   - The provider emits `mcpOAuthRedirect {server, authUrl}`.
   - The singleton's emit, wired at `sdk-runner.mjs` boot, re-types it to `mcpOAuthLaunchBrowser`. Only that event is opened.
   - `src-tauri/src/sidecar/registry/routing.rs` calls `app.opener().open_url(authUrl, None::<&str>)`, then broadcasts `orion://mcpOAuth/redirect {server}`. `authUrl` is never broadcast.
   - If `open_url` fails, it emits `orion://mcpOAuth/error` with `code: 'browser_launch_failed'`.
   - A raw `mcpOAuthRedirect` (`SidecarEvent::McpOAuthRedirect {server}`) carries no URL. It only re-broadcasts and opens nothing.
   - The sidecar must never spawn a process to open a browser.
   - Any provider created outside `startFlow` (for example by `engine/mcp-oauth/claude-header-injection.mjs`) is registered through `oauthSingleton.registerProvider` so it is singleton-owned and carries the translating emit.
9. **Persistent OAuth artifacts are deleted only by an explicit reset or disconnect.**
   - `shutdown()` stops the sweeper and callback listener and clears in-memory maps. It never calls `invalidateCredentials()` or clears token storage. Tokens at `{vault}/.orion/mcp-oauth/<server>/tokens.json` (plus `client.json`, `code-verifier.json`; see `engine/mcp-oauth/token-storage.mjs`) survive restart.
   - A token refresh or token-read failure never clears on-disk tokens either. The caller reports `needs_auth` through the status overlay and leaves the tokens in place (`engine/mcp-oauth/claude-header-injection.mjs`).
   - Vault-switch teardown is the separate `reset()` path in rule 2.

## Provider emit

`registerProvider` forwards `emit: this.#emit` (the translating emit) into the provider factory. `ExternalMcpManager.#getOAuthProvider` builds the provider with that forwarded emit and logs a loud `WARN` if none was forwarded. A raw per-turn emit such as `piEmit` does not translate. If it ever becomes the provider's emit, the browser never opens. The regression test is in `tests/unit/sidecar/engine/external-mcp-manager.spec.ts` (search "premortem-3 item B", the label the code comment and test share).

## Background exposure

- Plain cron has no manager (`mergePiMcpServers` returns `{}` for `sessionType === 'cron'` unless `hostEntrypoint === 'autopilot'`).
- Autopilot's config is pre-filtered by `lib/mcp-cron-filter.mjs::filterCronUnsafeServers`, which strips HTTP/OAuth servers before any manager exists.
- So neither cron nor autopilot opens a browser.
- Bot sessions (`bot/bot-service.mjs`) are deliberately not filtered: they keep HTTP/OAuth servers so already-authorized servers work through injected headers. A bot run gets the same external server set as an interactive turn (`mergePiMcpServers` applies no filter to it).

## Verification checklist

- IDLE-state OAuth start works with no active query turn.
- A provider survives `ExternalMcpManager.closeAll()`.
- `reset()` clears providers and state without stopping the callback server.
- After sign-in to a different vault, token writes target the new vault root.
- Stale `state` entries are evicted after the TTL and logged.
- `grep -rn 'child_process.*spawn\|defaultOpenBrowser' src-tauri/sidecar/engine/mcp-oauth/` finds only the deletion comment in `orion-oauth-provider.mjs`.
- Tokens survive `shutdown()`: `tests/integration/sidecar/mcp-oauth-shutdown-persistence.spec.ts`.

## Related docs

- [mcp-config-pipeline.md](mcp-config-pipeline.md) — where MCP server definitions come from and how they are filtered
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md) — external MCP connect deadline and exposure pipeline
- [credentials-and-auth.md](credentials-and-auth.md) — the credential lifecycle transaction that sends `mcp_oauth_reset`
- [sidecar-overview.md](sidecar-overview.md) — the sidecar process pool and `__system__`
- [sidecar-command-reference.md](sidecar-command-reference.md) — the `mcp_oauth_*` commands
- [env-var-forwarding.md](env-var-forwarding.md) — the host env manifest
