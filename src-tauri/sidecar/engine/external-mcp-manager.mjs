/**
 * External MCP Manager — Lazy connection manager for user-configured MCP servers.
 *
 * Bridges external MCP servers (from .mcp.json) to the Pi agent path.
 * The Claude SDK handles its own MCP server lifecycle; this module provides
 * equivalent functionality for non-Claude models using Pi.
 *
 * Adapted from pi-mcp-adapter (github.com/nicobailon/pi-mcp-adapter) with
 * boring transport lifecycle semantics: fresh/autopilot managers are
 * per-turn-disposable, interactive cached Pi sessions own a SESSION-scoped
 * manager (P2.2 G5 — stored in pi-live-session-cache, closed on eviction,
 * defs refreshed per turn via updateServerDefs), while OAuth state lives in
 * the process-scoped OAuthSingleton.
 *
 * @module engine/external-mcp-manager
 */

import { mkdirSync, writeFileSync, renameSync, unlinkSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';

import { isOAuthEligible } from '../lib/mcp-oauth-eligibility.mjs';
import { requireVaultRoot } from '../lib/paths.mjs';
import { McpToolError } from './mcp-bridge.mjs';
import { sanitizeError } from './mcp-error-sanitize.mjs';
import { buildSafeStdioEnv } from './stdio-safe-env.mjs';
import { checkPackageForMalware } from './osv-malware-check.mjs';

const FAILURE_BACKOFF_MS = 60_000;
const IDLE_TIMEOUT_MS = 10 * 60_000;

/**
 * Defensive isolation hardening: bound the external MCP connect handshake
 * (client.connect + initial listTools discovery loop) with a per-server abort
 * deadline. A slow/hung external server must never starve the single-threaded
 * sidecar event loop — matching how Claude Code/Cursor isolate server failures.
 * Override per-instance via the constructor `connectTimeoutMs` option.
 * @type {number}
 */
const CONNECT_DEADLINE_MS = 8000;

/**
 * WS-A1.6 — per-server tool allow/deny filter applied BEFORE flattening an
 * external server's tools into the Pi context. Keeps the flattened surface
 * small (the Pi-philosophy context-bloat mitigation) without losing named-tool
 * ergonomics. Pure + exported for unit testing.
 *
 * Config lives on the `.mcp.json` server def (the same object passed to the
 * manager), mirroring the allow/deny convention used by `@0xkobold/pi-mcp` and
 * Cline's McpHub:
 *   - `enabledTools: string[]`  — ALLOWLIST: keep only these tool names.
 *   - `disabledTools: string[]` — DENYLIST: drop these tool names.
 * Allowlist wins when both are present. No config → return tools unchanged.
 *
 * @param {object|undefined} serverDef - the `.mcp.json` def for this server
 * @param {Array<{name?: string}>} tools
 * @returns {Array} filtered tools (same element refs; never mutates input)
 */
export function filterServerToolDefs(serverDef, tools) {
  const list = Array.isArray(tools) ? tools : [];
  const allow = Array.isArray(serverDef?.enabledTools)
    ? new Set(serverDef.enabledTools)
    : null;
  if (allow) return list.filter((t) => t && allow.has(t.name));
  const deny = Array.isArray(serverDef?.disabledTools)
    ? new Set(serverDef.disabledTools)
    : null;
  if (deny) return list.filter((t) => t && !deny.has(t.name));
  return list;
}

export class ExternalMcpManager {
  /** @type {Map<string, { client: Client, transport: StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport, tools: Array, status: string, lastUsedAt: number }>} */
  #connections = new Map();

  /** @type {Map<string, Promise>} */
  #connectPromises = new Map();

  /** @type {Map<string, number>} */
  #failureTracker = new Map();

  /**
   * G2 — manager-level in-flight counter. Tracks how many public entry points
   * (connect / listTools(name) / callTool) are currently holding a connection
   * open for a given server. closeIdle skips any server with inFlight > 0.
   * Lives on the manager (not the conn record) because connect() runs BEFORE
   * the conn entry exists in #connections.
   * @type {Map<string, number>}
   */
  #inFlight = new Map();

  /**
   * G3 — lifecycle generation counter. Bumped on every connect() and on
   * closeAll(). A stale #doConnect await that resolves AFTER a newer
   * connection (or a closeAll) superseded it is discarded. ORTHOGONAL to the
   * #connectPromises dedup (which handles concurrent same-server connects).
   * @type {number}
   */
  #lifecycleGeneration = 0;

  /**
   * G3 — the #lifecycleGeneration value recorded at the most recent
   * closeAll(). A #doConnect whose captured generation predates this was
   * initiated BEFORE the manager was torn down, so it must discard its handle
   * rather than re-populate a closed manager (and restart the idle timer).
   * This covers the closeAll-only race that the per-server supersede check
   * cannot — closeAll clears #connections, so `#connections.has(name)` is
   * false and there is no live newer entry to compare against.
   * @type {number}
   */
  #closeGeneration = 0;

  /**
   * G4 — handle for the 60s idle-sweep interval. Bootstrapped lazily on the
   * first successful connect; cleared in closeAll(). Always .unref()'d so it
   * never blocks process exit.
   * @type {ReturnType<typeof setInterval> | null}
   */
  #idleTimer = null;

  /** @type {Object<string, object>} */
  #serverDefs;

  /** @type {function} */
  #log;

  /** @type {function} */
  #emit;

  /** @type {import('./mcp-oauth/oauth-singleton.mjs').OAuthSingleton | null} */
  #oauthSingleton;

  /**
   * Per-server health/status map. P0-13 + P5.1 doc fix: Pi tools read this
   * via getOAuthStatus(); the Settings UI does NOT — it reads the
   * process-scoped snapshot (collectOAuthStatuses), fed by the singleton
   * status overlay that #setOAuthStatus forwards every transition into.
   * Originally OAuth-only; TASK-004 extends it to ALSO carry
   * non-OAuth health states so a connect-timeout (TASK-001), an unreachable
   * server, and a needs-auth server all surface through ONE accessor:
   *   - OAuth states:   connected | authenticating | needs_auth | error
   *   - Health states:  unreachable (non-OAuth connect failure / timeout)
   *                     needs_auth  (401 from a server with no OAuth provider)
   * Both share the same `{ status, lastError }` shape — no parallel map needed.
   * @type {Map<string, { status: string, lastError: string|null }>}
   */
  #oauthStatus = new Map();

  /**
   * WS-A1.4 — connection-free tool→server routing index. Maps a tool NAME to
   * the server that owns it, built by READING the on-disk snapshots
   * (`{vault}/.orion/mcp-tools/<server>.json`) the connect path already
   * persists via #writeToolsSnapshot. Reading a JSON file connects NOTHING, so
   * routing is structurally browser-storm-proof: a never-snapshotted OAuth
   * server is simply absent from the index and only its FIRST actual tool call
   * lazy-connects (one server, one browser) — never an all-server fan-out.
   * Refreshed in-memory after every #writeToolsSnapshot; entries are purged on
   * TRUE server removal (updateServerDefs), never a transient disconnect
   * (Cline #9822).
   * @type {Map<string, string>}
   */
  #routingIndex = new Map();

  /** @type {boolean} whether the disk snapshots have been read into #routingIndex */
  #routingIndexLoaded = false;

  /**
   * Per-server connect deadline (ms). Bounds the client.connect + initial
   * listTools discovery loop so a hung server can never block the event loop.
   * Defaults to CONNECT_DEADLINE_MS; overridable via the constructor opt.
   * @type {number}
   */
  #connectTimeoutMs;

  /**
   * @param {Object<string, object>} mcpServers
   * @param {{
   *   log?: Function,
   *   emit?: Function,
   *   oauthSingleton?: import('./mcp-oauth/oauth-singleton.mjs').OAuthSingleton | null,
   *   connectTimeoutMs?: number,
   * }} [opts]
   */
  constructor(mcpServers, { log, emit, oauthSingleton, connectTimeoutMs } = {}) {
    this.#serverDefs = mcpServers;
    this.#log = log || (() => {});
    this.#emit = typeof emit === 'function' ? emit : () => {};
    this.#oauthSingleton = oauthSingleton || null;
    // Allow an env override (ORION_MCP_CONNECT_TIMEOUT_MS) as a secondary path,
    // but the constructor opt is primary. Falls back to CONNECT_DEADLINE_MS.
    const envOverride = Number(process.env.ORION_MCP_CONNECT_TIMEOUT_MS);
    this.#connectTimeoutMs =
      connectTimeoutMs ??
      (Number.isFinite(envOverride) && envOverride > 0 ? envOverride : CONNECT_DEADLINE_MS);
  }

  get serverNames() {
    return Object.keys(this.#serverDefs);
  }

  /**
   * WS-A1.4 — build the connection-free routing index by READING the on-disk
   * tool snapshots (`{vault}/.orion/mcp-tools/*.json`). Mirrors the Rust
   * `list_mcp_cached_tools` reader (commands/mcp.rs): skip non-`.json`, key off
   * the in-JSON `server` field, fail-soft per file. Only indexes tools for
   * servers configured in THIS manager (#serverDefs) so we never route to a
   * server this session doesn't know about. Idempotent — clears + rebuilds.
   * Connects NOTHING.
   * @returns {Map<string, string>} the (re)built toolName → serverName index
   */
  loadRoutingIndexFromDisk() {
    this.#routingIndex.clear();
    this.#routingIndexLoaded = true;
    try {
      const vaultRoot = requireVaultRoot();
      if (!vaultRoot) return this.#routingIndex; // no active vault — nothing to read
      const dir = join(vaultRoot, '.orion', 'mcp-tools');
      let entries;
      try {
        entries = readdirSync(dir);
      } catch {
        return this.#routingIndex; // no snapshots yet — not an error
      }
      for (const file of entries) {
        if (!file.endsWith('.json')) continue;
        let snap;
        try {
          snap = JSON.parse(readFileSync(join(dir, file), 'utf-8'));
        } catch {
          continue; // fail-soft per file (torn/partial/foreign JSON)
        }
        const server = snap?.server;
        if (typeof server !== 'string' || server.length === 0) continue;
        // Only route to servers this manager actually knows about.
        if (!this.#serverDefs[server]) continue;
        for (const t of Array.isArray(snap.tools) ? snap.tools : []) {
          if (t && typeof t.name === 'string' && t.name.length > 0) {
            this.#routingIndex.set(t.name, server);
          }
        }
      }
    } catch (err) {
      this.#log(`[mcp-manager] routing index load failed: ${err?.message ?? err}`);
    }
    return this.#routingIndex;
  }

  #ensureRoutingIndex() {
    if (!this.#routingIndexLoaded) this.loadRoutingIndexFromDisk();
  }

  /**
   * WS-A1.4 — record a freshly-discovered server's tools into the in-memory
   * routing index so they become routable immediately (without a disk re-read)
   * after a successful connect. Called from #writeToolsSnapshot.
   * @param {string} name server name
   * @param {Array<{name?: string}>} tools
   */
  #indexServerTools(name, tools) {
    for (const t of Array.isArray(tools) ? tools : []) {
      if (t && typeof t.name === 'string' && t.name.length > 0) {
        this.#routingIndex.set(t.name, name);
      }
    }
  }

  /**
   * WS-A1.4/A1.5 — resolve which server owns a tool WITHOUT a fan-out. Consults
   * the disk-built routing index first (connection-free), then falls back to the
   * connected-only live scan. Returns null if unknown (caller decides whether to
   * lazy-connect a single server / surface a "connect first" affordance) — it
   * NEVER connects every server to find out.
   * @param {string} toolName
   * @returns {string|null}
   */
  serverForTool(toolName) {
    this.#ensureRoutingIndex();
    return this.#routingIndex.get(toolName) ?? this.findToolServer(toolName);
  }

  /**
   * WS-A1.5 — bounded, browser-safe discovery: connect every configured server
   * that is NOT OAuth-eligible (stdio command servers such as exa/firecrawl) and
   * is not already connected, then return. Used as the empty-result fallback for
   * `mcp({search})` so a fresh session can still keyword-discover web/stdio tools
   * WITHOUT the old all-server fan-out that drove OAuth browser storms. OAuth
   * (url/auth) servers are deliberately excluded — they require an explicit
   * connect (one server, one browser).
   * @returns {Promise<void>}
   */
  async connectNonOAuthUnconnected() {
    const targets = this.serverNames.filter((name) => {
      const def = this.#serverDefs[name];
      if (this.#requiresOAuth(def)) return false; // never eager-connect OAuth
      const conn = this.#connections.get(name);
      return conn?.status !== 'connected';
    });
    if (targets.length === 0) return;
    await Promise.allSettled(
      targets.map((name) =>
        this.connect(name).catch((err) => {
          this.#log(
            `[mcp-manager] safe-discover connect("${name}") failed: ${err?.message ?? String(err)}`,
          );
        }),
      ),
    );
  }

  /**
   * WS-A1.6 — read EVERY on-disk tool snapshot into full flatten-ready defs,
   * connection-free. Same reader logic as loadRoutingIndexFromDisk() but keeps
   * the per-tool `{name, description, inputSchema}` (the index only keeps the
   * name→server map). Scoped to servers configured in THIS manager. Connects
   * nothing.
   * @returns {Object<string, Array<{name:string,description:string,inputSchema:object|null}>>}
   */
  #readAllSnapshotDefs() {
    const out = {};
    try {
      const vaultRoot = requireVaultRoot();
      if (!vaultRoot) return out;
      const dir = join(vaultRoot, '.orion', 'mcp-tools');
      let entries;
      try {
        entries = readdirSync(dir);
      } catch {
        return out; // no snapshots yet — not an error
      }
      for (const file of entries) {
        if (!file.endsWith('.json')) continue;
        let snap;
        try {
          snap = JSON.parse(readFileSync(join(dir, file), 'utf-8'));
        } catch {
          continue; // fail-soft per file
        }
        const server = snap?.server;
        if (typeof server !== 'string' || !this.#serverDefs[server]) continue;
        const tools = (Array.isArray(snap.tools) ? snap.tools : [])
          .filter((t) => t && typeof t.name === 'string' && t.name.length > 0)
          .map((t) => ({
            name: t.name,
            description: typeof t.description === 'string' ? t.description : '',
            inputSchema: t.inputSchema ?? null,
          }));
        if (tools.length > 0) out[server] = tools;
      }
    } catch (err) {
      this.#log(`[mcp-manager] readAllSnapshotDefs failed: ${err?.message ?? err}`);
    }
    return out;
  }

  /**
   * WS-A1.6 — return external/web MCP tool defs to FLATTEN as named
   * `mcp__<server>__<tool>` Pi tools, WITHOUT driving any OAuth browser.
   *
   * Per configured server (#serverDefs), browser-storm-safe resolution:
   *   1. Already connected → use the live conn.tools (fresh, has inputSchema).
   *   2. Else an on-disk snapshot exists → use it (connection-free).
   *   3. Else NON-OAuth (stdio exa/firecrawl, non-OAuth http) AND eagerStdio →
   *      one-time lazy listTools() (connects + persists a snapshot; OAuth-safe).
   *   4. Else (OAuth-eligible, unconnected, un-snapshotted) → DEFERRED: never
   *      eager-connected; returned in `deferredOAuthServers` so the caller keeps
   *      a lazy `mcp` connect path (one server, one browser, on explicit use).
   *
   * Per-server allow/deny filtering (filterServerToolDefs) is applied so only
   * enabled/relevant tools flatten into context.
   *
   * @param {{eagerStdio?: boolean}} [opts] eagerStdio=false on cron/autopilot
   *   (no connects at all — snapshot-only flatten).
   * @returns {Promise<{
   *   defs: Array<{serverName:string, tools:Array<{name:string,description:string,inputSchema:object|null}>}>,
   *   deferredOAuthServers: string[]
   * }>}
   */
  async getFlattenableToolDefs({ eagerStdio = true } = {}) {
    const defs = [];
    const deferredOAuthServers = [];
    const snapshots = this.#readAllSnapshotDefs();
    for (const name of this.serverNames) {
      const def = this.#serverDefs[name];
      const oauth = this.#requiresOAuth(def);
      const push = (tools) => {
        const filtered = filterServerToolDefs(def, tools);
        if (filtered.length > 0) defs.push({ serverName: name, tools: filtered });
      };

      // 1. live connection (freshest)
      const conn = this.#connections.get(name);
      if (conn?.status === 'connected' && Array.isArray(conn.tools) && conn.tools.length > 0) {
        push(
          conn.tools.map((t) => ({
            name: t.name,
            description: typeof t.description === 'string' ? t.description : '',
            inputSchema: t.inputSchema ?? null,
          })),
        );
        continue;
      }

      // 2. on-disk snapshot (connection-free)
      if (snapshots[name]) {
        push(snapshots[name]);
        continue;
      }

      // 3. eager, browser-safe (non-OAuth) listing — stdio exa/firecrawl etc.
      if (!oauth && eagerStdio) {
        try {
          const tools = await this.listTools(name); // lazy-connects + persists snapshot
          if (Array.isArray(tools) && tools.length > 0) {
            push(
              tools.map((t) => ({
                name: t.name,
                description: typeof t.description === 'string' ? t.description : '',
                inputSchema: t.inputSchema ?? null,
              })),
            );
          }
        } catch (err) {
          this.#log(
            `[mcp-manager] flatten eager listTools("${name}") failed: ${err?.message ?? String(err)}`,
          );
        }
        continue;
      }

      // 4. OAuth-eligible, unconnected, un-snapshotted → defer (lazy connect path)
      if (oauth) deferredOAuthServers.push(name);
    }
    return { defs, deferredOAuthServers };
  }

  /**
   * P2.2 (G5, PLAN-mcp-dual-engine-alignment) — refresh server definitions on
   * a SESSION-scoped manager. Interactive cached Pi sessions keep ONE manager
   * for their whole lifetime (owned by pi-live-session-cache, closed on
   * eviction); this is called on every cached-turn reuse with the fresh
   * `mcpConfig.mcpServers` so config edits become visible without eviction.
   *
   * Semantics:
   *   - Not-connected servers: def replaced outright (next connect uses it).
   *   - Connected servers whose def changed or was removed: disconnected now
   *     (fire-and-forget; disconnect() is race-safe) so the next call
   *     reconnects with the fresh def — "reconnect-on-next-call".
   *   - Changed defs clear the 60s failure backoff (a config edit is an
   *     explicit fix attempt; the next call should retry immediately).
   *
   * @param {Object<string, object>} mcpServers
   */
  updateServerDefs(mcpServers) {
    const next =
      mcpServers && typeof mcpServers === 'object' ? { ...mcpServers } : {};
    for (const [name] of this.#connections) {
      const oldDef = this.#serverDefs?.[name];
      const newDef = next[name];
      const changed =
        !newDef || JSON.stringify(oldDef) !== JSON.stringify(newDef);
      if (changed) {
        this.#log(
          `[mcp-manager] Server def ${newDef ? 'changed' : 'removed'} for "${name}" — dropping live connection (reconnect-on-next-call)`,
        );
        this.disconnect(name).catch(() => {});
      }
    }
    // WS-A1.4 (Cline #9822): purge routing-index entries ONLY for TRULY removed
    // servers (def absent in the next config), never a transient disconnect — so
    // a server dropped from .mcp.json stops resolving, but a reconnect-on-next-
    // call server keeps its tools routable.
    for (const name of Object.keys(this.#serverDefs || {})) {
      if (!next[name]) {
        for (const [toolName, owner] of this.#routingIndex) {
          if (owner === name) this.#routingIndex.delete(toolName);
        }
      }
    }
    for (const name of this.#failureTracker.keys()) {
      const oldDef = this.#serverDefs?.[name];
      const newDef = next[name];
      if (newDef && JSON.stringify(oldDef) !== JSON.stringify(newDef)) {
        this.#failureTracker.delete(name);
      }
    }
    this.#serverDefs = next;
  }

  /**
   * Lazily connect to a server. Returns existing connection if available.
   * Deduplicates concurrent connect() calls for the same server.
   *
   * G2: the entire body is wrapped in an inFlight try/finally so closeIdle
   * cannot reap a server while a connect handshake is in progress.
   * G3: each connect captures a fresh lifecycle generation; #doConnect
   * discards its result if a newer connection has superseded it.
   */
  async connect(name) {
    this.#incInFlight(name);
    try {
      const existing = this.#connections.get(name);
      if (existing?.status === 'connected') {
        existing.lastUsedAt = Date.now();
        return existing;
      }

      // P3.4 (G21) — double-browser guard. While this server's OAuth flow is
      // pending ('authenticating' AND the singleton holds an unexpired state
      // entry), a retry must NOT re-drive the flow: a second redirect opens a
      // second browser window and the provider's P0-12 verifier sweep breaks
      // the FIRST tab's token exchange. Return null with NO failure-tracker
      // entry so the moment the flow completes (state consumed) the next
      // connect proceeds immediately. Connect-path ONLY — singleton startFlow
      // (Settings explicit sign-in) and disconnect stay un-guarded so a user
      // who closed the tab is never locked out (replacement-flow contract).
      if (
        this.#oauthStatus.get(name)?.status === 'authenticating' &&
        this.#oauthSingleton?.hasActiveFlow?.(name)
      ) {
        this.#log(
          `[mcp-manager] OAuth flow already pending for "${name}" — skipping reconnect (no new browser window)`,
        );
        return null;
      }

      // Failure backoff — don't retry within 60s of a failure
      const failedAt = this.#failureTracker.get(name);
      if (failedAt && Date.now() - failedAt < FAILURE_BACKOFF_MS) {
        return null;
      }

      // Deduplicate concurrent connect() calls
      const inflight = this.#connectPromises.get(name);
      if (inflight) return inflight;

      // G3 — capture this connect's generation BEFORE the #doConnect await.
      const gen = ++this.#lifecycleGeneration;
      const promise = this.#doConnect(name, gen);
      this.#connectPromises.set(name, promise);
      try {
        return await promise;
      } finally {
        this.#connectPromises.delete(name);
      }
    } finally {
      this.#decInFlight(name);
    }
  }

  /**
   * G2 — internal in-flight counter helpers. Counter lives on the manager so
   * connect() (which runs before the #connections entry exists) is covered.
   */
  #incInFlight(name) {
    this.#inFlight.set(name, (this.#inFlight.get(name) || 0) + 1);
  }

  #decInFlight(name) {
    const next = Math.max(0, (this.#inFlight.get(name) || 1) - 1);
    if (next === 0) this.#inFlight.delete(name);
    else this.#inFlight.set(name, next);
  }

  /** @returns {number} current in-flight count for a server (0 if idle). */
  getInFlight(name) {
    return this.#inFlight.get(name) || 0;
  }

  /**
   * G4 — lazily start the 60s idle-sweep interval. Idempotent; the timer is
   * always .unref()'d (typeof-guarded so test fakes without unref tolerate it)
   * so it never keeps the process alive.
   */
  #startIdleTimer() {
    if (this.#idleTimer) return;
    this.#idleTimer = setInterval(() => this.closeIdle().catch(() => {}), 60_000);
    if (typeof this.#idleTimer.unref === 'function') this.#idleTimer.unref();
  }

  /**
   * Persist a rich tool snapshot for a freshly-discovered external server so the
   * Studio Tools page can render its tools (name + description + annotations +
   * inputSchema) from disk, with no sidecar cold-spawn on render (GAP-1).
   *
   * Writes `{vault}/.orion/mcp-tools/<server>.json`. Fully fail-soft — a write
   * error must never break the connect path. Uses requireVaultRoot() (returns
   * null when no vault is active) per docs/architecture/vault-directory-conventions.md.
   *
   * @param {string} name server name
   * @param {Array<{name?:string,description?:string,inputSchema?:unknown,annotations?:Record<string,unknown>}>} tools
   */
  #writeToolsSnapshot(name, tools) {
    // WS-A1.4: keep the in-memory routing index current the moment a server's
    // tools are (re)discovered — so a tool becomes routable without waiting for
    // the next disk re-read. Done unconditionally (even if the disk write below
    // is skipped for a vault-less session) since the index is in-process state.
    this.#indexServerTools(name, tools);
    try {
      const vaultRoot = requireVaultRoot();
      if (!vaultRoot) return; // no active vault — nothing to write to
      const dir = join(vaultRoot, '.orion', 'mcp-tools');
      mkdirSync(dir, { recursive: true });
      const snapshot = {
        server: name,
        discoveredAt: new Date().toISOString(),
        tools: (Array.isArray(tools) ? tools : [])
          .filter((t) => t && typeof t.name === 'string' && t.name.length > 0)
          .map((t) => {
            const a = t.annotations || {};
            return {
              name: t.name,
              description: typeof t.description === 'string' ? t.description : '',
              annotations: {
                readOnly: a.readOnlyHint === true,
                destructive: a.destructiveHint === true,
                openWorld: a.openWorldHint === true,
              },
              inputSchema: t.inputSchema ?? null,
            };
          }),
      };
      // Filename: sanitized stem (server names are user-supplied .mcp.json keys)
      // + a short hash of the RAW name so two names differing only in
      // disallowed chars (e.g. "my server" vs "my_server") never clobber each
      // other's file. The Rust reader keys display off the in-JSON `server`.
      const safe = name.replace(/[^a-zA-Z0-9._-]/g, '_');
      let h = 0;
      for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
      const finalPath = join(dir, `${safe}__${(h >>> 0).toString(36)}.json`);
      // Atomic write (tmp + rename) — mirrors token-storage.mjs::atomicWriteJson.
      // A concurrent reader (the Rust list_mcp_cached_tools disk read, or another
      // sidecar) sees either the old or the new WHOLE file, never a torn one.
      const tmpPath = `${finalPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
      try {
        writeFileSync(tmpPath, JSON.stringify(snapshot), 'utf-8');
        renameSync(tmpPath, finalPath);
      } catch (writeErr) {
        try { unlinkSync(tmpPath); } catch { /* best-effort residue cleanup */ }
        throw writeErr;
      }
    } catch (err) {
      this.#log(`[mcp-manager] tool snapshot write failed for "${name}": ${err?.message ?? err}`);
    }
  }

  async #doConnect(name, gen) {
    const def = this.#serverDefs[name];
    if (!def) return null;

    // Build the transport based on server definition shape:
    //   - def.command       → stdio (child process)
    //   - def.url + sse     → SSE (legacy MCP HTTP transport)
    //   - def.url (default) → Streamable HTTP (current MCP HTTP transport)
    //   - neither           → unsupported, skip
    // NOTE: we deliberately avoid logging full URLs (may contain sensitive query
    // params / tokens). Hostname is included for diagnostics.
    let transport;
    if (def.command) {
      // Phase 3a stdio hardening: OSV malware pre-flight. A stdio MCP server is
      // an arbitrary local subprocess (npx/uvx package) — before spawning it,
      // check its package against OSV's confirmed-malware (MAL-*) advisories.
      // Fail-open: a clean/unknown package or any network/timeout error proceeds
      // (the check can never break a legitimate connect); only a confirmed
      // advisory blocks. Mirrors the failure path — backoff + status + emit.
      const malware = await checkPackageForMalware(def.command, def.args || []);
      if (malware) {
        this.#failureTracker.set(name, Date.now());
        this.#setOAuthStatus(name, 'error', malware.message);
        this.#emit({
          type: 'mcpOAuthError',
          server: name,
          code: 'blocked',
          message: malware.message,
        });
        this.#log(
          `[mcp-manager] BLOCKED stdio "${name}" — OSV malware advisory: ${malware.ids.join(', ')}`,
        );
        return null;
      }
      // Phase 3a stdio hardening: pass an ALLOW-LISTED env (baseline OS vars
      // + the server's own `env`) instead of the full `process.env`, so the
      // subprocess never inherits Orion's secrets (ANTHROPIC_AUTH_TOKEN, proxy
      // token, LANGFUSE_*, GEMINI_API_KEY, ORION_CONNECTOR_*, Pi provider keys).
      // The SDK's StdioClientTransport.close() already escalates SIGTERM→SIGKILL
      // on teardown (stdio.js), so no separate PID force-kill is needed.
      transport = new StdioClientTransport({
        command: def.command,
        args: def.args || [],
        env: buildSafeStdioEnv(def.env),
      });
    } else if (def.url) {
      const oauthProvider = await this.#getOAuthProvider(name, def);
      let url;
      try {
        url = new URL(def.url);
      } catch (err) {
        this.#log(`[mcp-manager] Server "${name}" has invalid url — skipping: ${err?.message}`);
        return null;
      }
      // P1.3 (G6/G9) — forward user-configured static headers (already
      // env-expanded by loadMcpConfig) to the HTTP transports. NEVER log
      // header values — they carry credentials (bearer tokens, API keys).
      const staticHeaders =
        def.headers && typeof def.headers === 'object' && Object.keys(def.headers).length > 0
          ? def.headers
          : null;
      if (def.transport === 'sse' || def.type === 'sse') {
        // P1a (2026-06-14): SSE now carries the OAuth authProvider. The MCP SDK's
        // SSEClientTransport accepts `authProvider` (sse.js) and has finishAuth,
        // so the 401 -> browser -> token flow works on SSE too. Previously the
        // provider was DROPPED here ("sse is a legacy opt-in"), so sse+oauth
        // servers (e.g. make) could authenticate on Claude but NEVER on Pi — a
        // real cross-engine asymmetry. We mirror the http branch: attach the
        // provider when present, plus any static headers.
        const sseOptions = {};
        if (oauthProvider) sseOptions.authProvider = oauthProvider;
        if (staticHeaders) {
          // Carries the headers on the recurring POST requests.
          sseOptions.requestInit = { headers: staticHeaders };
          // The GET event stream does not reliably honor requestInit on its own
          // — carry the headers via the eventSourceInit custom-fetch arrangement
          // too (sse.d.ts SSEClientTransportOptions).
          sseOptions.eventSourceInit = {
            fetch: (fetchUrl, fetchInit) => {
              const headers = new Headers(fetchInit?.headers);
              for (const [key, value] of Object.entries(staticHeaders)) {
                headers.set(key, value);
              }
              return fetch(fetchUrl, { ...fetchInit, headers });
            },
          };
        }
        transport = Object.keys(sseOptions).length > 0
          ? new SSEClientTransport(url, sseOptions)
          : new SSEClientTransport(url);
      } else {
        // Default to Streamable HTTP for any url-based server (incl. {type:'http'})
        const httpOptions = {};
        if (oauthProvider) httpOptions.authProvider = oauthProvider;
        if (staticHeaders) httpOptions.requestInit = { headers: staticHeaders };
        transport = Object.keys(httpOptions).length > 0
          ? new StreamableHTTPClientTransport(url, httpOptions)
          : new StreamableHTTPClientTransport(url);
      }

      if (oauthProvider && transport && typeof transport.finishAuth === 'function') {
        try {
          this.#oauthSingleton.trackPendingTransport(name, transport);
        } catch (err) {
          if (err?.code === 'OAUTH_FLOW_IN_PROGRESS' && this.#requiresOAuth(def)) {
            // Route through sanitizeError for consistency with every other
            // #setOAuthStatus call site — harmless content today, but no raw
            // err.message should ever reach #oauthStatus / the events bus / logs.
            const message = sanitizeError(err) || 'OAuth flow already in progress';
            this.#setOAuthStatus(name, 'authenticating', message);
            this.#log(`[mcp-manager] OAuth flow already in progress for "${name}"`);
            return null;
          }
          throw err;
        }
      }
    } else {
      this.#log(`[mcp-manager] Server "${name}" has neither command nor url — skipping (no transport configured)`);
      return null;
    }

    try {
      const client = new Client({ name: `orion-${name}`, version: '1.0.0' });

      // Defensive isolation hardening: bound client.connect + the initial
      // listTools discovery loop with a per-server abort deadline. A null
      // return means the deadline won (or the discovery threw) — all failure
      // bookkeeping (transport/client teardown, failureTracker backoff,
      // clearPendingTransport, status surfacing) already happened inside the
      // helper, so propagate null without falling through to the catch below.
      const handshake = await this.#connectWithDeadline(client, transport, name, def, gen);
      if (handshake === null) {
        return null;
      }
      const { tools } = handshake;

      // G3 — discard this completion if it is stale. Two races:
      //  (a) closeAll() ran after this connect was initiated — gen predates
      //      #closeGeneration. The manager was torn down; re-populating it
      //      would leak a connection and restart the idle-sweep timer.
      //  (b) a newer connection for THIS server already superseded it
      //      (close→reconnect). A stale await must not clobber the live conn.
      // Either way, tear down our now-orphaned client/transport.
      if (
        gen < this.#closeGeneration ||
        (gen !== this.#lifecycleGeneration &&
          this.#connections.has(name) &&
          this.#connections.get(name)?.generation > gen)
      ) {
        this.#log(`[mcp-manager] Discarding stale connect for "${name}" (gen ${gen})`);
        try { await client.close(); } catch { /* tolerate */ }
        try { await transport.close(); } catch { /* tolerate */ }
        return null;
      }

      const conn = { client, transport, tools, status: 'connected', lastUsedAt: Date.now(), generation: gen };
      this.#connections.set(name, conn);
      this.#failureTracker.delete(name);
      if (this.#oauthSingleton) {
        this.#oauthSingleton.clearPendingTransport(name);
      }
      // P0-13: track per-server OAuth status (Pi tools read the map directly;
      // Settings sees it via the singleton overlay forward in #setOAuthStatus)
      if (this.#requiresOAuth(def)) {
        this.#setOAuthStatus(name, 'connected', null);
      }
      this.#log(`[mcp-manager] Connected to "${name}" — ${tools.length} tools`);
      // P5.2 (G8) task 1 — discovery → seed pipeline. Every successful
      // listTools discovery converges here (the deadline helper's cursor loop
      // is the only discovery site; the public listTools(name) lazy-connects
      // through this same path), so emit ONE mcpToolsDiscovered per fresh
      // discovery. The Rust routing handler INSERT OR IGNOREs candidate rows
      // (permission='ask') into mcp_tool_permissions — seeding at 'ask'
      // changes NO runtime behavior (AI-WITH-YOU: the user decides). Tool
      // NAMES only — never schemas/descriptions/headers across IPC.
      this.#emit({
        type: 'mcpToolsDiscovered',
        server: name,
        tools: tools
          .map((t) => t?.name)
          .filter((n) => typeof n === 'string' && n.length > 0),
      });
      // Studio Tools-page parity (GAP-1): persist a RICH tool snapshot (name +
      // description + annotations + inputSchema) to disk so the Tools page can
      // render external-server tools with the same detail pane as internal
      // tools — WITHOUT cold-spawning a sidecar on render (commit 981b2a66).
      // This is a local vault FILE, not the IPC event above: the "names only
      // across IPC" policy bounds the event payload, not on-disk vault state
      // (descriptions/schemas are not credentials; they live beside tokens.json).
      this.#writeToolsSnapshot(name, tools);
      // G4 — first successful connect bootstraps the idle-sweep timer.
      this.#startIdleTimer();
      return conn;
    } catch (err) {
      if (this.#isUnauthorizedError(err) && this.#requiresOAuth(def)) {
        // Two distinct sub-cases:
        //  (a) First-time auth — no tokens stored yet. SDK is starting OAuth.
        //      OAuthSingleton handles emit('mcpOAuthSuccess')/('mcpOAuthError')
        //      after the browser flow completes. Manager surfaces 'authenticating'.
        //  (b) Post-refresh failure (P0-11) — SDK tried refresh, got
        //      invalid_grant/401, auto-fired provider.invalidateCredentials('tokens'),
        //      and re-threw UnauthorizedError. Manager's role is UX: emit
        //      mcpOAuthError { code: 'needs_reauth' } so Settings flips state
        //      from 'connected' → 'needs_auth'. Manager MUST NOT call
        //      tokenStorage.clear*() — provider/SDK already did per P0-15.
        const previous = this.#oauthStatus.get(name)?.status;
        if (previous === 'connected') {
          // Refresh-failure path
          this.#setOAuthStatus(name, 'needs_auth', sanitizeError(err));
          this.#emit({
            type: 'mcpOAuthError',
            server: name,
            code: 'needs_reauth',
            message: sanitizeError(err) || 'Token refresh failed; user must re-authenticate',
          });
          this.#log(`[mcp-manager] OAuth refresh failed for "${name}" — needs re-auth`);
        } else {
          this.#setOAuthStatus(name, 'authenticating', null);
          this.#log(`[mcp-manager] OAuth authorization started for "${name}"`);
        }
        return null;
      }
      if (this.#oauthSingleton) {
        this.#oauthSingleton.clearPendingTransport(name);
      }
      this.#failureTracker.set(name, Date.now());
      // Surface a meaningful health status for Settings + Pi tools. TASK-004:
      //   - OAuth server failure          → 'error'   (generic OAuth fault)
      //   - 401 WITHOUT an OAuth provider  → 'needs_auth' (url server, no creds)
      //   - any other non-OAuth failure    → 'unreachable' (network/connect fault)
      // All three flow through the SAME #oauthStatus map / getOAuthStatus()
      // accessor, joining TASK-001's deadline-failure status (see
      // #connectWithDeadline). url-only (def.url) servers get a health status;
      // stdio servers stay status-less (a bad command is its own log line).
      // P5.1 (G7) task 2 — these branches previously set map state with NO
      // emit, so live UIs (Settings pill / connected-services) never heard
      // about the failure until the next snapshot poll. Reuse mcpOAuthError
      // (code mirrors the status) instead of adding a new SidecarEvent
      // variant. The message is error text only — never headers/tokens/URLs.
      // sanitizeError() flattens the nested cause/AggregateError chain so the
      // ROOT cause surfaces (not a generic "fetch failed" wrapper) and redacts
      // any credentials before the message reaches #oauthStatus / the events
      // bus / the log.
      const safeMessage = sanitizeError(err);
      if (this.#requiresOAuth(def)) {
        this.#setOAuthStatus(name, 'error', safeMessage);
        this.#emit({
          type: 'mcpOAuthError',
          server: name,
          code: 'error',
          message: safeMessage,
        });
      } else if (def?.url && this.#isUnauthorizedError(err)) {
        this.#setOAuthStatus(name, 'needs_auth', safeMessage);
        this.#emit({
          type: 'mcpOAuthError',
          server: name,
          code: 'needs_auth',
          message: safeMessage,
        });
      } else if (def?.url) {
        this.#setOAuthStatus(name, 'unreachable', safeMessage);
        this.#emit({
          type: 'mcpOAuthError',
          server: name,
          code: 'unreachable',
          message: safeMessage,
        });
      }
      this.#log(
        `[mcp-manager] Failed to connect "${name}" (${this.#hostnameForLog(def)}): ${safeMessage}`,
      );
      return null;
    }
  }

  /**
   * Bound the connect handshake (client.connect + the initial listTools
   * discovery cursor loop) with a per-server abort deadline. Defensive
   * isolation hardening so a slow/hung external MCP server can never starve
   * the single-threaded sidecar event loop.
   *
   * Resolution contract (so #doConnect can stay simple):
   *   - Healthy: resolves `{ tools }`. Deadline timer is always cleared.
   *   - Deadline win: tears down transport+client (best-effort), engages the
   *     60s failure backoff, clears the OAuth singleton pending-transport
   *     (F-005 — mirrors the success + stale-discard exit paths so an aborted
   *     OAuth-HTTP connect does not orphan per-flow state until the 10-min TTL
   *     sweep, per docs/architecture/mcp-oauth-singleton-ownership.md), surfaces
   *     status (OAuth 'error' or a hostname-only timeout log), and resolves
   *     `null`. NEVER throws past here for the deadline case.
   *   - Real connect/listTools error: re-throws so #doConnect's existing catch
   *     handles UnauthorizedError (authenticating/needs_reauth) + generic
   *     failure bookkeeping UNCHANGED. The OAuth non-blocking path
   *     (OAUTH_FLOW_IN_PROGRESS → 'authenticating' → null) already short-
   *     circuits BEFORE this helper runs, so it is never misclassified.
   *
   * @param {import('@modelcontextprotocol/sdk/client/index.js').Client} client
   * @param {object} transport
   * @param {string} name
   * @param {object} def
   * @param {number} gen
   * @returns {Promise<{ tools: Array } | null>}
   */
  async #connectWithDeadline(client, transport, name, def, gen) {
    const controller = new AbortController();
    let timer = null;

    // Sentinel that the deadline branch resolves with, so we can distinguish a
    // timeout from a genuine connect/listTools value via identity (not throw).
    const DEADLINE = Symbol('mcp-connect-deadline');

    const deadlinePromise = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(DEADLINE);
      }, this.#connectTimeoutMs);
    });

    const handshakePromise = (async () => {
      await client.connect(transport);
      // Discover tools (cursor loop) — also bounded by the same deadline race.
      const tools = [];
      let cursor = undefined;
      do {
        const result = await client.listTools({ cursor });
        tools.push(...(result.tools || []));
        cursor = result.nextCursor;
      } while (cursor);
      return { tools };
    })();
    // If the deadline wins the race, the handshake keeps running in the
    // background and may later reject (post-abort). Swallow that to avoid an
    // unhandled-rejection warning — the deadline branch already did cleanup.
    handshakePromise.catch(() => {});

    let winner;
    try {
      winner = await Promise.race([handshakePromise, deadlinePromise]);
    } finally {
      // ALWAYS clear the deadline timer — a healthy connect must leave no
      // dangling timer (and on the deadline path the timer has already fired).
      if (timer !== null) clearTimeout(timer);
    }

    // Healthy connect won the race.
    if (winner !== DEADLINE) {
      return /** @type {{ tools: Array }} */ (winner);
    }

    // Deadline won — best-effort teardown of the orphaned transport+client so
    // the hung server's socket/child does not leak. Each wrapped independently.
    try {
      await transport.close();
    } catch {
      /* tolerate — transport may be mid-handshake / closeless */
    }
    try {
      await client.close();
    } catch {
      /* tolerate */
    }

    // Engage the existing 60s failure backoff so an immediate retry short-
    // circuits without a fresh SDK connect attempt.
    this.#failureTracker.set(name, Date.now());

    // F-005 — mirror the success + stale-discard exit paths: release the OAuth
    // singleton's per-flow pending-transport so an aborted OAuth-HTTP connect
    // does not orphan singleton state until the 10-min TTL sweep.
    if (this.#oauthSingleton) {
      this.#oauthSingleton.clearPendingTransport(name);
    }

    // Surface status: OAuth-flagged servers get an 'error' status for Settings;
    // non-OAuth url servers get 'unreachable' (TASK-004 — a hung remote server
    // is unreachable, same as a connect-refused one, and must be readable via
    // getOAuthStatus() not just the log). stdio servers stay status-less. The
    // log is ALWAYS emitted. NEVER log the full url/token — hostname only.
    // P5.1 (G7) task 2 — the deadline branch previously set map state with NO
    // emit. Reuse mcpOAuthError (code mirrors the status) so the singleton
    // overlay + both UIs receive the timeout without a new SidecarEvent
    // variant. stdio servers stay event-less (status-less, same as before).
    if (this.#requiresOAuth(def)) {
      this.#setOAuthStatus(
        name,
        'error',
        `Connect timed out after ${this.#connectTimeoutMs}ms`,
      );
      this.#emit({
        type: 'mcpOAuthError',
        server: name,
        code: 'error',
        message: `Connect timed out after ${this.#connectTimeoutMs}ms`,
      });
    } else if (def?.url) {
      this.#setOAuthStatus(
        name,
        'unreachable',
        `Connect timed out after ${this.#connectTimeoutMs}ms`,
      );
      this.#emit({
        type: 'mcpOAuthError',
        server: name,
        code: 'unreachable',
        message: `Connect timed out after ${this.#connectTimeoutMs}ms`,
      });
    }
    this.#log(
      `[mcp-manager] Connect timed out for "${name}" (${this.#hostnameForLog(def)}) ` +
        `after ${this.#connectTimeoutMs}ms (gen ${gen}) — aborted`,
    );

    return null;
  }

  /**
   * Extract a hostname-only string for diagnostic logging. NEVER returns the
   * full URL (may contain sensitive query params / tokens). For stdio servers
   * (no url) returns 'stdio'.
   * @param {object} def
   * @returns {string}
   */
  #hostnameForLog(def) {
    if (!def?.url) return 'stdio';
    try {
      return new URL(def.url).hostname;
    } catch {
      return 'unknown-host';
    }
  }

  /**
   * Call a tool on a specific server. Lazy-connects if needed.
   *
   * G2: the whole call (including the lazy-connect) is wrapped in an inFlight
   * try/finally — a long-running tool call is the dominant closeIdle race
   * window. The IMPL-001 McpToolError throws are preserved inside the wrap.
   */
  async callTool(serverName, toolName, args = {}) {
    this.#incInFlight(serverName);
    try {
      let conn = this.#connections.get(serverName);
      if (!conn || conn.status !== 'connected') {
        conn = await this.connect(serverName);
      }
      if (!conn) {
        throw new McpToolError(`Server "${serverName}" is not available.`, {
          code: 'SERVER_UNAVAILABLE',
          retryable: true,
          source: 'external-mcp',
        });
      }

      conn.lastUsedAt = Date.now();
      try {
        const result = await conn.client.callTool({ name: toolName, arguments: args });
        conn.lastUsedAt = Date.now();
        return result;
      } catch (err) {
        // Flatten the nested cause chain to surface the root cause and redact
        // any credentials before the message is thrown (the McpToolError
        // message propagates to the UI/log). The original error is preserved
        // verbatim on `cause` for internal inspection.
        throw new McpToolError(`Error calling ${serverName}/${toolName}: ${sanitizeError(err)}`, {
          code: err?.code || null,
          retryable: false,
          source: 'external-mcp',
          cause: err,
        });
      }
    } finally {
      this.#decInFlight(serverName);
    }
  }

  /**
   * List tools for a specific server (lazy-connects) or all servers (cached only).
   *
   * G2: the with-name branch lazy-connects, so it bumps inFlight (nests with
   * connect()'s own bump — the counter reaching 2 during a lazy-connect
   * listTools is intentional; both entry points hold the connection open).
   * The no-arg branch is a pure cached read and does NOT bump inFlight.
   */
  async listTools(serverName) {
    if (serverName) {
      this.#incInFlight(serverName);
      try {
        const conn = await this.connect(serverName);
        return conn?.tools || [];
      } finally {
        this.#decInFlight(serverName);
      }
    }
    const all = [];
    for (const [name, conn] of this.#connections) {
      if (conn.status === 'connected') {
        for (const t of conn.tools) {
          all.push({ server: name, ...t });
        }
      }
    }
    return all;
  }

  /**
   * Search tools by keyword across all connected servers.
   */
  searchTools(query) {
    const q = query.toLowerCase();
    const results = [];
    for (const [serverName, conn] of this.#connections) {
      if (conn.status !== 'connected') continue;
      for (const tool of conn.tools) {
        const nameMatch = tool.name.toLowerCase().includes(q);
        const descMatch = (tool.description || '').toLowerCase().includes(q);
        if (nameMatch || descMatch) {
          results.push({ server: serverName, name: tool.name, description: tool.description || '' });
        }
      }
    }
    return results;
  }

  /**
   * Describe a specific tool (find it across all connected servers).
   */
  describeTool(toolName) {
    for (const [serverName, conn] of this.#connections) {
      if (conn.status !== 'connected') continue;
      const tool = conn.tools.find(t => t.name === toolName);
      if (tool) return { server: serverName, ...tool };
    }
    return null;
  }

  /**
   * Find which server owns a tool (across all connected servers).
   */
  findToolServer(toolName) {
    for (const [serverName, conn] of this.#connections) {
      if (conn.status !== 'connected') continue;
      if (conn.tools.some(t => t.name === toolName)) return serverName;
    }
    return null;
  }

  /**
   * Get status of all servers.
   */
  getStatus() {
    const status = {};
    for (const name of this.serverNames) {
      const conn = this.#connections.get(name);
      status[name] = conn
        ? { status: conn.status, tools: conn.tools.length, idle: Date.now() - conn.lastUsedAt }
        : { status: 'not_connected', tools: 0 };
    }
    return status;
  }

  /**
   * G6 — Return seconds since the last recorded connection failure for a
   * server, or null if no failure is currently tracked. Used by Settings UI +
   * Pi error messages to render 'last failed N seconds ago' helpers.
   *
   * #failureTracker stores raw ms timestamps directly (Map<string, number>);
   * a missing entry (server never failed, or failure cleared) yields null.
   *
   * @param {string} serverName
   * @returns {number|null}
   */
  getFailureAgeSeconds(serverName) {
    const failedAt = this.#failureTracker.get(serverName);
    if (typeof failedAt !== 'number') return null;
    return Math.floor((Date.now() - failedAt) / 1000);
  }

  /**
   * Close all connections gracefully.
   *
   * G3: bumps #lifecycleGeneration and records #closeGeneration so any
   * in-flight #doConnect await initiated before this closeAll resolves into
   * the stale-generation discard branch instead of re-populating the map.
   * G4: clears the idle-sweep timer.
   * G5: snapshots + clears #connections BEFORE awaiting the close ops, so a
   * concurrent connect/callTool sees an empty map immediately.
   */
  async closeAll() {
    // G3 — invalidate any in-flight connect completions. #closeGeneration
    // records the post-bump counter so #doConnect can detect connects that
    // predate this teardown (gen < #closeGeneration) even though the map is
    // cleared below (which defeats the per-server supersede check).
    this.#lifecycleGeneration++;
    this.#closeGeneration = this.#lifecycleGeneration;
    // G5 — snapshot entries, then clear maps BEFORE awaiting close().
    const entries = Array.from(this.#connections.entries());
    this.#connections.clear();
    this.#connectPromises.clear();
    // G4 — stop the idle-sweep timer.
    if (this.#idleTimer) {
      clearInterval(this.#idleTimer);
      this.#idleTimer = null;
    }
    const closeOps = entries.map(([name, conn]) =>
      Promise.resolve().then(async () => {
        try {
          conn.status = 'closed';
          await conn.client.close();
          this.#log(`[mcp-manager] Closed "${name}"`);
        } catch (err) {
          this.#log(`[mcp-manager] Error closing "${name}": ${err?.message}`);
        }
      })
    );
    await Promise.allSettled(closeOps);
  }

  /**
   * G5 — disconnect a single server (race-safe). Deletes the #connections
   * entry BEFORE awaiting client.close() / transport.close() so a concurrent
   * connect/callTool sees the server gone immediately.
   *
   * Does NOT touch the OAuth singleton lifecycle (no reset()/shutdown()) —
   * see docs/architecture/mcp-oauth-singleton-ownership.md.
   */
  async disconnect(name) {
    const conn = this.#connections.get(name);
    if (!conn) return;
    conn.status = 'closed';
    this.#connections.delete(name); // DELETE FROM MAP BEFORE AWAIT
    try {
      await conn.client.close();
    } catch (err) {
      this.#log(`[mcp-manager] disconnect client.close error for "${name}": ${err?.message}`);
    }
    try {
      await conn.transport.close();
    } catch (err) {
      this.#log(`[mcp-manager] disconnect transport.close error for "${name}": ${err?.message}`);
    }
  }

  /**
   * Close idle connections (those unused for IDLE_TIMEOUT_MS).
   *
   * G2: skips any server with getInFlight(name) > 0 — an active
   * connect/listTools/callTool must not have its connection reaped.
   * G5: deletes the #connections entry BEFORE awaiting client.close().
   */
  async closeIdle() {
    const now = Date.now();
    for (const [name, conn] of this.#connections) {
      if (
        conn.status === 'connected' &&
        this.getInFlight(name) === 0 &&
        now - conn.lastUsedAt > IDLE_TIMEOUT_MS
      ) {
        this.#log(`[mcp-manager] Closing idle server "${name}"`);
        conn.status = 'closed';
        this.#connections.delete(name); // DELETE FIRST
        try {
          await conn.client.close();
        } catch {
          /* tolerate */
        }
      }
    }
    // P2.2 (G5) — interval-leak fix: when the connection map is empty, stop
    // the 60s sweep timer (previously only closeAll cleared it; a session-
    // scoped manager whose connections all idled out would otherwise tick
    // forever past cache eviction). The next successful connect restarts it
    // via #startIdleTimer.
    if (this.#connections.size === 0 && this.#idleTimer) {
      clearInterval(this.#idleTimer);
      this.#idleTimer = null;
    }
  }

  /**
   * Return the current OAuth status for a server, or for all servers if no
   * server name is provided.
   *
   * CONSUMERS (P5.1 doc fix): the Pi tool surface ONLY (pi-tools.mjs `mcp`
   * proxy status/connect routing). The Settings UI does NOT read this
   * accessor — it reads the process-scoped snapshot built by
   * `collectOAuthStatuses` (engine/mcp-oauth/status-snapshot.mjs), which the
   * per-turn map feeds indirectly via the singleton status overlay
   * (#setOAuthStatus forwards every transition to
   * `OAuthSingleton.noteStatus`).
   *
   * Status values:
   *   - 'connected'      — OAuth flow completed; tokens valid; tools discovered
   *   - 'authenticating' — OAuth flow in progress (browser open or pending)
   *   - 'needs_auth'     — token refresh failed (OAuth) OR a 401 from a url
   *                        server with no OAuth provider — user must sign in
   *   - 'error'          — generic OAuth-server failure during connect
   *   - 'unreachable'    — non-OAuth url server failed/timed out at connect
   *                        (TASK-004 — network fault or hung server). This is
   *                        the one accessor through which the TASK-001 connect-
   *                        timeout, an unreachable server, and a needs-auth
   *                        server all surface consistently.
   *   - 'unknown'        — never attempted (no entry yet)
   *
   * Status values match the IPC/Rust/TS contract (underscore form). DO NOT
   * use 'needs-auth' (hyphen) — UI status-pill switch tables key on the
   * underscore form per `docs/architecture/sdk-ipc-naming-convention.md`.
   *
   * @param {string} [serverName]
   * @returns {{ server: string, status: string, lastError: string|null }
   *           | Object<string, { status: string, lastError: string|null }>}
   */
  getOAuthStatus(serverName) {
    if (typeof serverName === 'string') {
      const entry = this.#oauthStatus.get(serverName);
      return {
        server: serverName,
        status: entry?.status || 'unknown',
        lastError: entry?.lastError || null,
      };
    }
    const out = {};
    for (const [name, entry] of this.#oauthStatus) {
      out[name] = { status: entry.status, lastError: entry.lastError };
    }
    return out;
  }

  #setOAuthStatus(name, status, lastError) {
    this.#oauthStatus.set(name, { status, lastError: lastError || null });
    // P5.1 (G7) — forward every status transition into the process-scoped
    // singleton overlay so it outlives this per-turn/session manager and
    // reaches the Settings snapshot (collectOAuthStatuses). Optional-guarded:
    // test doubles and legacy callers may pass a singleton without noteStatus.
    if (
      this.#oauthSingleton &&
      typeof this.#oauthSingleton.noteStatus === 'function'
    ) {
      this.#oauthSingleton.noteStatus(name, status, lastError || null);
    }
  }

  async #getOAuthProvider(name, def) {
    if (!this.#oauthSingleton || !this.#requiresOAuth(def)) {
      return null;
    }

    return this.#oauthSingleton.registerProvider(name, ({ registerState, vaultRoot, emit }) => {
      // premortem-3 item B: the provider's browser-open emit MUST be the
      // singleton's TRANSLATING emit (mcpOAuthRedirect -> mcpOAuthLaunchBrowser),
      // forwarded by registerProvider. Falling back to this.#emit (the per-turn
      // manager emit, e.g. raw piEmit) means the browser NEVER opens. Warn loud
      // so a future removal of the registerProvider forwarding is visible.
      if (typeof emit !== 'function') {
        this.#log(
          `[mcp-manager] WARN: #getOAuthProvider("${name}") has no forwarded singleton emit; ` +
            `falling back to manager emit — browser-open (mcpOAuthLaunchBrowser) may not fire.`,
        );
      }
      return import('./mcp-oauth/orion-oauth-provider.mjs').then(({ OrionOAuthProvider }) =>
        new OrionOAuthProvider({
          serverName: name,
          serverUrl: def.url,
          vaultRoot: vaultRoot || undefined,
          log: this.#log,
          emit: emit ?? this.#emit,
          awaitCallbackInRedirect: false,
          onAuthorizationUrl: ({ state }) => registerState(state),
        }),
      );
    });
  }

  #requiresOAuth(def) {
    // Transport-level gate: stdio servers never need OAuth, regardless of
    // eligibility flags. Intentional and orthogonal to OAuth eligibility (R3).
    if (!def?.url) return false;
    // Delegate eligibility to the shared ground-truth predicate
    // (lib/mcp-oauth-eligibility.mjs, D1 strict semantic).
    return isOAuthEligible(def);
  }

  #isUnauthorizedError(err) {
    return (
      err?.name === 'UnauthorizedError' ||
      err?.constructor?.name === 'UnauthorizedError' ||
      err?.code === 'UNAUTHORIZED'
    );
  }
}
