/**
 * MCP Server IPC Wrappers
 * IMPL-4: Tauri commands for MCP server management (.mcp.json)
 *
 * @module lib/ipc/mcp
 */

import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

/**
 * Parsed MCP server entry from .mcp.json
 */
export interface McpServerInfo {
  name: string;
  serverType: string; // 'stdio' | 'sse' | 'http' | 'unprobed' | 'unknown'
  command: string | null;
  args: string[] | null;
  url: string | null;
  disabled: boolean;
  /** SID-174: per-connector chat exposure. false ⇔ entry carries `"chatEnabled": false`; absent = enabled. */
  chatEnabled: boolean;
}

export interface McpConfigWarning {
  server: string;
  field: string;
  code: string;
  message: string;
}

export interface WriteMcpConfigRawResult {
  warnings: McpConfigWarning[];
}

/**
 * List all MCP servers from the vault's .mcp.json.
 * Returns an empty array if the file does not exist.
 */
export async function listMcpServers(): Promise<McpServerInfo[]> {
  return invoke<McpServerInfo[]>('list_mcp_servers');
}

/**
 * Save the full mcpServers config to the vault's .mcp.json.
 * Preserves any non-mcpServers keys in the existing file.
 * Writes atomically (temp file + rename).
 */
export async function saveMcpConfig(servers: Record<string, unknown>): Promise<void> {
  return invoke('save_mcp_config', { servers });
}

/**
 * Ensure .mcp.json exists in the vault root.
 * Creates `{ "mcpServers": {} }` if missing.
 * Returns the absolute file path.
 */
export async function ensureMcpConfig(): Promise<string> {
  return invoke<string>('ensure_mcp_config');
}

// ─── Raw Config Read/Write (in-app editor) ────────────────────────────────

/**
 * Read .mcp.json as a raw JSON string for the in-app editor.
 * Returns pretty-printed JSON. Creates the file if it doesn't exist.
 */
export async function readMcpConfigRaw(): Promise<string> {
  return invoke<string>('read_mcp_config_raw');
}

/**
 * Write raw JSON string to .mcp.json (from the in-app editor).
 * Validates JSON, requires "mcpServers" key before writing, and returns
 * warning diagnostics for legacy-unsafe shapes preserved by the escape hatch.
 */
export async function writeMcpConfigRaw(content: string): Promise<WriteMcpConfigRawResult> {
  return invoke<WriteMcpConfigRawResult>('write_mcp_config_raw', { content });
}

// ─── Tool Permissions (IMPL-8) ─────────────────────────────────────────────

/**
 * Per-tool permission entry from the mcp_tool_permissions table.
 * projectPath uses '__global__' sentinel for non-project-scoped permissions
 * (SQLite NULL breaks UNIQUE constraint UPSERT).
 */
export interface ToolPermission {
  serverName: string;
  toolName: string;
  permission: 'allow' | 'ask' | 'block';
  projectPath: string;
}

/**
 * Get all tool permissions for a given MCP server.
 * Returns an empty array if no permissions are set.
 */
export async function getToolPermissions(serverName: string): Promise<ToolPermission[]> {
  return invoke<ToolPermission[]>('get_tool_permissions', { serverName });
}

/**
 * Set the permission level for a single tool on an MCP server.
 * Creates a new entry or updates an existing one (upsert).
 */
export async function setToolPermission(
  serverName: string,
  toolName: string,
  permission: 'allow' | 'ask' | 'block',
): Promise<void> {
  return invoke('set_tool_permission', { serverName, toolName, permission });
}

/**
 * Set the permission level for ALL tools belonging to an MCP server.
 * Updates all existing tool permission entries atomically.
 * Returns the number of rows updated.
 */
export async function setBulkToolPermissions(
  serverName: string,
  permission: 'allow' | 'ask' | 'block',
): Promise<number> {
  return invoke<number>('set_bulk_tool_permissions', { serverName, permission });
}

/**
 * P5.2 (G8) — on-demand tool enumeration ("Load tools").
 *
 * The sidecar connects to the named server via a short-lived
 * ExternalMcpManager (reusing the process-scoped OAuth singleton;
 * transport-only teardown) and returns tool NAMES. As a side effect the
 * discovered names are seeded into `mcp_tool_permissions` at `'ask'`
 * (INSERT OR IGNORE — user-set rows are never clobbered), so a
 * `getToolPermissions` refetch right after this resolves shows the rows.
 */
export async function listMcpServerTools(serverName: string): Promise<string[]> {
  return invoke<string[]>('list_mcp_server_tools', { serverName });
}

// ─── Cached external-MCP tool snapshots (Studio Tools page, GAP-1) ──────────

export interface CachedMcpToolAnnotations {
  readOnly: boolean;
  destructive: boolean;
  openWorld: boolean;
}

export interface CachedMcpTool {
  name: string;
  description: string;
  annotations: CachedMcpToolAnnotations | null;
  /** JSON-Schema for the tool's input (may be null). */
  inputSchema: unknown | null;
}

export interface CachedMcpServerTools {
  server: string;
  /** ISO timestamp of the last successful discovery. */
  discoveredAt: string;
  tools: CachedMcpTool[];
}

/**
 * Read the rich tool snapshots the sidecar persisted for external MCP servers
 * (`{vault}/.orion/mcp-tools/<server>.json`, written on every successful
 * connect). This is a PURE DISK READ in Rust — no sidecar is spawned or
 * contacted, so it honours the 981b2a66 no-cold-spawn-on-render constraint.
 * Servers never discovered yet are simply absent from the result.
 */
export async function listMcpCachedTools(): Promise<CachedMcpServerTools[]> {
  return invoke<CachedMcpServerTools[]>('list_mcp_cached_tools');
}

/** Payload for `orion://mcpToolsDiscovered` (broadcast after each MCP listTools discovery). */
export interface McpToolsDiscoveredEvent {
  server: string;
  tools: string[];
}

/**
 * Subscribe to MCP tool-discovery broadcasts (`orion://mcpToolsDiscovered`).
 *
 * Fires after every successful listTools discovery in the sidecar's
 * ExternalMcpManager (Pi runtime path + the on-demand `listMcpServerTools`
 * path). Discovery updates the catalog only; it never creates policy rows.
 */
export async function subscribeMcpToolsDiscovered(
  handler: (e: McpToolsDiscoveredEvent) => void,
): Promise<UnlistenFn> {
  return listen<McpToolsDiscoveredEvent>('orion://mcpToolsDiscovered', (e) => handler(e.payload));
}

// ─── Targeted Mutations (IMPL-3) ──────────────────────────────────────────

/**
 * Toggle an MCP server's disabled state in-place.
 * Modifies only the "disabled" field, preserving all other config
 * (env, headers, cwd, alwaysAllow, etc.).
 */
export async function toggleMcpServer(name: string, disabled: boolean): Promise<void> {
  return invoke('toggle_mcp_server', { name, disabled });
}

/**
 * SID-174: set a server's per-connector chat exposure ("Active in chat").
 * false → writes `"chatEnabled": false` on the entry; true → removes the key
 * (absent = enabled). Preserves all other config fields.
 */
export async function setMcpServerChatEnabled(name: string, chatEnabled: boolean): Promise<void> {
  return invoke('set_mcp_server_chat_enabled', { name, chatEnabled });
}

/**
 * Add a new MCP server entry to .mcp.json.
 * The entry is written as-is, preserving all fields (headers, env, etc.).
 * Entry must be a JSON object with "command" (stdio) or "url" (sse/http).
 */
export async function addMcpServerEntry(
  name: string,
  entry: Record<string, unknown>,
): Promise<void> {
  return invoke('add_mcp_server_entry', { name, entry });
}

/**
 * Remove an MCP server entry from .mcp.json.
 * Silently succeeds if the server does not exist (idempotent).
 */
export async function removeMcpServer(name: string): Promise<void> {
  return invoke('remove_mcp_server', { name });
}

/**
 * Install a vendored companion skill into the active vault
 * (`{vault}/.orion/skills/<slug>/`). Used after adding a connector whose
 * `companionSkill` is in the vendored allowlist (Increment D). The Rust command
 * spawns the sidecar installer, which fetches the pinned Shopify AI-Toolkit skill,
 * strips telemetry, and writes it. Idempotent: returns `skipped:true` when the
 * skill already exists. `slug` MUST be a vendored slug (the sidecar re-gates).
 */
export async function installCompanionSkill(
  slug: string,
): Promise<{ slug: string; files: number; ref: string; skipped: boolean }> {
  return invoke('install_companion_skill', { slug });
}

// ─── MCP OAuth (IMPL-006) ──────────────────────────────────────────────────
//
// OAuth lifecycle is owned by the sidecar's process-scoped OAuthSingleton (see
// `docs/architecture/mcp-oauth-singleton-ownership.md`). The Tauri commands here
// are thin pass-throughs; server-scoped UI events flow through Tauri's event
// bus on `orion://mcpOAuth/{success|error|redirect}`.
//
// All field names use camelCase per `docs/architecture/sdk-ipc-naming-convention.md`.

/**
 * Per-server health/status snapshot for the Settings UI.
 *
 * `status` values:
 *   - `connected`      Tokens on disk; SDK can auth without prompting.
 *   - `needs_auth`     No tokens / refresh failed (OAuth) OR a 401 from a
 *                      url server with no OAuth provider; sign-in required.
 *   - `authenticating` Browser flow in flight (state pending in singleton).
 *   - `error`          Last OAuth attempt failed; see `lastError`.
 *   - `unreachable`    A non-OAuth remote server failed/timed out at connect
 *                      (TASK-004 — network fault or hung server).
 *   - `unsupported_transport` Hand-edited config marks OAuth on an SSE entry
 *                      (P5.3/G10 hardening) — the SSE transport can never
 *                      consume tokens; switch to HTTP or drop the marker.
 *                      Surfaced only; the config entry is never rewritten.
 *   - `unknown`        Server config unrecognized or singleton not initialized.
 *
 * The status string is carried verbatim across IPC (Rust `OAuthStatus.status`
 * is a free-form String), so health states surface through the same channel as
 * OAuth states without a Rust enum change.
 */
export interface OAuthStatus {
  server: string;
  status:
    | 'connected'
    | 'needs_auth'
    | 'authenticating'
    | 'error'
    | 'unreachable'
    | 'unsupported_transport'
    | 'unknown';
  lastError?: string | null;
  /** ISO-8601 expiry timestamp of the access token, when known. */
  expiresAt?: string | null;
}

/**
 * Start an OAuth authorization flow for the named MCP server.
 *
 * The sidecar opens the system browser to the authorization URL. On success,
 * `subscribeOAuthEvents.onSuccess` will fire with the server name. On failure,
 * `onError` fires with `code` + `message` (or this Promise rejects if the IPC
 * round-trip itself fails before the flow starts).
 *
 * Resolves to the flow status:
 *   - `started`                    a 401 challenge fired; the browser is opening.
 *   - `already_authorized`         valid tokens already on disk; no browser.
 *   - `requires_registered_client` the endpoint issued NO OAuth challenge (e.g.
 *                                  Google's API-gated MCP returns 200) — it needs
 *                                  its own pre-registered OAuth client. No browser,
 *                                  no false success.
 */
export type OAuthFlowStatus = 'started' | 'already_authorized' | 'requires_registered_client';

export async function startOAuthFlow(serverName: string): Promise<OAuthFlowStatus> {
  return invoke<OAuthFlowStatus>('start_oauth_flow', { serverName });
}

/**
 * Disconnect an MCP server's OAuth session.
 *
 * @param serverName Server identifier from .mcp.json
 * @param revoke     RFC 7009 — when true (default), the sidecar attempts a
 *                   server-side token revocation BEFORE clearing local tokens.
 *                   Network-failure during revoke does not prevent local
 *                   cleanup (best-effort).
 */
export async function disconnectOAuth(serverName: string, revoke: boolean = true): Promise<void> {
  return invoke<void>('disconnect_mcp_oauth', { serverName, revoke });
}

/**
 * Snapshot OAuth status for ALL configured MCP servers that require OAuth.
 * Returns alphabetically sorted (deterministic for UI lists).
 */
export async function listOAuthStatus(): Promise<OAuthStatus[]> {
  return invoke<OAuthStatus[]>('list_oauth_status');
}

/**
 * Snapshot OAuth status for a single server, or `null` if the server is not
 * configured / does not require OAuth.
 */
export async function getOAuthStatusForServer(serverName: string): Promise<OAuthStatus | null> {
  return invoke<OAuthStatus | null>('get_oauth_status_for_server', { serverName });
}

/** Server-scoped OAuth event payload — redirect no longer carries `authUrl` across IPC. */
export type OAuthEvent =
  | { kind: 'redirect'; server: string }
  | { kind: 'success'; server: string }
  | { kind: 'error'; server: string | null; code: string; message: string };

/**
 * Subscribe to OAuth lifecycle events from the sidecar.
 *
 * Wires three Tauri event channels — `orion://mcpOAuth/redirect`,
 * `orion://mcpOAuth/success`, `orion://mcpOAuth/error` — to a single
 * discriminated callback. Returns an unsubscribe function that detaches all
 * three listeners.
 *
 * Redirect events are scope-reduced to `{server}` only. The auth URL stays on
 * the Rust-owned browser-launch path and does not cross the window IPC boundary.
 *
 * P0-13: Events are server-scoped — concurrent flows on different servers
 * route through the same listener but the `server` field disambiguates them.
 */
export async function subscribeOAuthEvents(handlers: {
  onRedirect?: (e: { server: string }) => void;
  onSuccess?: (e: { server: string }) => void;
  onError?: (e: { server: string | null; code: string; message: string }) => void;
}): Promise<UnlistenFn> {
  const unlisteners: UnlistenFn[] = [];
  if (handlers.onRedirect) {
    unlisteners.push(
      await listen<{ server: string }>('orion://mcpOAuth/redirect', (e) =>
        handlers.onRedirect!(e.payload),
      ),
    );
  }
  if (handlers.onSuccess) {
    unlisteners.push(
      await listen<{ server: string }>('orion://mcpOAuth/success', (e) =>
        handlers.onSuccess!(e.payload),
      ),
    );
  }
  if (handlers.onError) {
    unlisteners.push(
      await listen<{ server: string | null; code: string; message: string }>(
        'orion://mcpOAuth/error',
        (e) => handlers.onError!(e.payload),
      ),
    );
  }
  return () => {
    for (const fn of unlisteners) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
  };
}
