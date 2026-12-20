> Last verified against code: **2026-11-11**.

# MCP configuration pipeline

This doc follows a user-configured MCP server from the `.mcp.json` file that names it to the tools a live Pi session can call: where config comes from and which source wins, how the per-query catalog filters it, how the session connects to servers, which tools each model route and entrypoint exposes, and what happens when a server fails. Read it before you change MCP config handling, add a config field, or debug a server that is "configured but missing". The built-in Orion servers, the trust classes and the registration chain through the `@orion/pi-runtime` adapters are in [builtin-mcp-servers.md](builtin-mcp-servers.md). OAuth token and flow ownership is in [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md). Permission decisions for MCP tools are in `docs/architecture/sdk-sandbox-and-permissions.md`.

Sidecar paths below are relative to `src-tauri/sidecar/`.

## Config sources

`loadMcpConfig(projectDir)` (`config/mcp-loader.mjs`) reads up to three files and merges their `mcpServers` maps with a top-level object spread. A later file replaces an earlier entry of the same name whole; fields are not merged.

| Order | File | Read when | Written by |
| --- | --- | --- | --- |
| 1 | `<project root>/.mcp.json` | always | hand-edited; none is tracked in the repo (`git ls-files "*.mcp.json"` prints nothing) |
| 2 | `<project root>/.claude/mcp_config.json` | only when `ORION_DEV=1`; otherwise its presence is logged as a skipped dev-only source | hand-edited |
| 3 | `<ORION_VAULT_ROOT>/.mcp.json` | only when `ORION_VAULT_ROOT` is set | the Settings and Studio UI through the Rust commands below |

The project root is the `projectDir` argument. `query/build-query-context.mjs` (as `orionDir`), `autopilot/dispatcher.mjs` and `refreshMcpConfigSnapshot` (`config/mcp-config-snapshot.mjs`) pass `process.env.CLAUDE_PROJECT_DIR || process.cwd()`. Cron passes `CronService._orionDir` (`cron/cron-service.mjs`): the first of that directory and its ancestors that contains `prompts/` (`_resolveOrionDir`). For the main sidecar, `src-tauri/src/sidecar/config.rs` sets `CLAUDE_PROJECT_DIR` from `resolve_project_root()`.

For the main sidecar, `config.rs` sets `ORION_VAULT_ROOT` only when a Firebase UID is present (`get_firebase_uid()`) and `get_active_orion_home` resolves a vault. The Rust commands write to `get_orion_home_from_state(...)/.mcp.json`, which falls back to `~/Orion` when no vault is active. With no signed-in user the UI can write a file the sidecar does not read.

Two more sources feed the session but not `loadMcpConfig`:

- **Plugin `.mcp.json` files.** Each enabled plugin's `<plugin>/.mcp.json`. Read by `buildNeutralMcpCatalog` for trust and digest, and by `collectPluginMcpServers` (`plugins/pi-contributions.mjs`) for the server map the session connects to. See [Into the session](#into-the-session).
- **Web servers.** `exa` and `firecrawl` stdio defs built in code by `buildNeutralMcpCatalog` from `EXA_API_KEY` / `FIRECRAWL_API_KEY`. See [builtin-mcp-servers.md](builtin-mcp-servers.md).

Autopilot runs take their external servers from a different source. See [Per-entrypoint differences](#per-entrypoint-differences).

## Loader rules

For every merged entry, `loadMcpConfig` applies these steps in order:

1. `"disabled": true` drops the entry and logs it under `Skipped MCP servers: <name> (disabled)`.
2. `serverHasRequiredEnvVars` drops the entry when it references a variable that is not in the sidecar's `process.env`: any `${VAR}`, and any `$VAR` whose first character is an uppercase letter (`$schema` and `$ref` are ignored). A variable that is set to an empty string counts as present. The log reason is `(missing env vars)`.
3. `validateServerConfig` returns warnings and never changes or drops the entry. It warns when the name is reserved (`RESERVED_MCP_SERVERS` from `plugins/constants.mjs` plus `orion-tools`), when a `type`/`transport` `sse` server's URL path ends in `/mcp`, and when a URL server has no headers, no `env`, no OAuth hint and no variable reference. The warning goes to the sidecar log as `Warning: MCP server "<name>" config looks misconfigured: ...`. It never includes the URL.
4. `expandEnvVars` substitutes `${VAR}` and `$VAR` with live values from `process.env` (empty string when unset) and deletes the `disabled` key. A bare `$VAR` is replaced only when it ends the string or is followed by `/`, `:`, a quote, `@` or whitespace; `$VAR.x` or `$VAR-x` stays literal while still passing step 2. Use `${VAR}` inside longer strings.

A file that fails `JSON.parse` is logged as `Warning: Failed to parse <path>` and contributes nothing; the other files still load. An entry whose value is `null` makes the `disabled` check throw; the outer `catch` logs `Warning: Failed to load MCP config` and the function returns no servers at all, from any file. The function returns `{ mcpServers, allowedTools }`, where `allowedTools` is `mcp__<name>__*` per surviving server.

The expanded defs carry live secret values from here on. Credentials therefore belong in the environment, not in the file. A connector key stored through `connector_credentials_set` (`src-tauri/src/commands/credentials.rs`) is kept in the OS keychain (credential kind `connector:<slug>`, keychain service `com.orionagent.app.byok.connector:<slug>`, see `src-tauri/src/credentials/vault.rs`) and forwarded to the sidecar as `ORION_CONNECTOR_<SLUG>` (`connector_env_var` in `src-tauri/src/sidecar/config.rs`: slug uppercased, `-` replaced by `_`). The `.mcp.json` entry references it as `${ORION_CONNECTOR_<SLUG>}` or `$ORION_CONNECTOR_<SLUG>`. The environment is fixed when the sidecar starts, so setting or deleting a connector key restarts the sidecars.

## Writing the vault file

The Rust commands in `src-tauri/src/commands/mcp.rs` own every UI write to `<vault>/.mcp.json`. List them with `rg -n "pub (async )?fn [a-z_]+\(" src-tauri/src/commands/mcp.rs`.

| Command | Effect on `.mcp.json` | Validation |
| --- | --- | --- |
| `add_mcp_server_entry` | inserts or replaces one entry | rejects reserved names, then `validate_mcp_entry` |
| `save_mcp_config` | replaces the whole `mcpServers` map, keeps other top-level keys | `validate_mcp_servers_map` (each entry through `validate_mcp_entry`) |
| `write_mcp_config_raw` | writes the in-app editor text as is | must parse as JSON and contain `mcpServers`; returns `collect_mcp_config_warnings` but does not reject on them |
| `toggle_mcp_server` | sets `"disabled": true` or removes the key | entry must exist |
| `set_mcp_server_chat_enabled` | sets `"chatEnabled": false` or removes the key | entry must exist |
| `remove_mcp_server` | deletes the entry; when the name passes the Rust name rule, removes `<vault>/.orion/mcp-oauth/<name>/` and `<vault>/.orion/mcp-tools/<name>.json` (`cleanup_mcp_cached_state`); clears the connector credentials for the slugs derived from the name, and calls `restart_for_credential_change` when a cleanup step succeeded | none |
| `ensure_mcp_config` | creates `{ "mcpServers": {} }` when the file is missing | none |

All writes except `ensure_mcp_config` go through a temp file and a rename. Every command resolves the file through `mcp_config_path`, which returns an error when the vault root directory does not exist.

The sidecar writes tool snapshots as `<sanitized-name>__<hash>.json` (below), not `<name>.json`, so `remove_mcp_server` leaves a removed server's snapshot in `<vault>/.orion/mcp-tools/`.

`validate_mcp_entry` enforces:

- The name matches `^[a-z0-9][a-z0-9_-]{0,63}$` and is not in `RESERVED_MCP_SERVER_NAMES` (`services`, `canvas`, `orion`, `orion-tools`, `shadcn`, `docs`, `claude-code-docs`).
- Exactly one of `url` or `command`.
- A URL entry sets `type` (or `transport`) to `http` or `sse`, and uses `https`. Plain `http` is allowed only when the parsed host string matches `is_localhost` (`localhost`, `127.0.0.1`, `::1`); the `url` crate returns an IPv6 host in brackets, so `http://[::1]` is rejected.
- Every `headers` value is a variable reference (`${VAR}`, `$VAR`, or `Bearer ` followed by one). Every `env` value is a variable reference. A plaintext value is rejected as `plaintext-secret`.
- An `oauthClient` block has a non-empty `clientId`, `scopes` (if set) as an array of strings, `redirect: "loopback"` if set, and a `secretRef` of the form `keychain:mcp-oauth-client:<slug>` where the slug passes the same name rule.

The sidecar keeps its own copy of the reserved list (`RESERVED_EXTERNAL_SERVER_NAMES` in `config/mcp-loader.mjs`). The two lists must change together. A name added on one side only lets a hand-edited entry through on the other.

The editor path (`write_mcp_config_raw`) and hand edits bypass `validate_mcp_entry`. The sidecar loads such entries anyway; the only gates are the loader rules above.

## The per-query catalog

Each query builds a fresh catalog with `buildNeutralMcpCatalog(ctx, deps)` (`query/neutral-mcp-catalog.mjs`). Callers: `query/handler.mjs` (chat and bot queries), `cron/executor.mjs`, `autopilot/dispatcher.mjs`. The catalog does not connect to any server.

Steps that touch external config:

1. Discover plugins (`seedBundledPlugins`, `syncBundledPlugins`, `discoverPlugins` from `plugins/plugin-loader.mjs`) unless the caller passes `installedPlugins`. Cron and autopilot pass `[]`.
2. Read each plugin `.mcp.json` (trust pass only; nothing connects here). Skip a server that is `disabled`, references a missing variable (`${CLAUDE_PLUGIN_ROOT}` counts as available), is already claimed by an earlier plugin, or collides with `RESERVED_MCP_SERVERS` or an already-trusted name. Add the survivors to `internalServerNames` (raw name and the sanitized `plugin_<plugin>_<server>` form) and keep their raw defs in `pluginMcpServers`.
3. Load plugin script tools into `plugin-<name>` internal groups (`plugins/tool-loader.mjs`).
4. Call `loadMcpConfig(orionDir)`. Record every loaded name in `externallyDefinedServerNames` before any filter runs, so a filtered-out name is still de-trusted by the permission gates.
5. Build the built-in internal groups (`canvas`, `orion-tools`, `orion`) and the web servers. Web servers are skipped when the `web_search_enabled` preference is `disabled`, and in cron sessions when that preference was not passed.
6. Run the external pipeline in this fixed order. Each filter returns a new map; the loaded config object is never mutated.
   1. Interactive sessions: `filterChatDisabledServers` (`lib/mcp-chat-filter.mjs`) drops entries with `chatEnabled === false`. Cron sessions (`sessionType === "cron"` or `ORION_CRON_JOB=1`) skip this and run `filterCronUnsafeServers` (`lib/mcp-cron-filter.mjs`) instead, which keeps stdio servers and `cronSafe: true` entries and drops every other entry that has a `url` or is OAuth-eligible.
   2. Interactive sessions with an OAuth singleton: `detectBrokenOAuth` (`engine/mcp-oauth/claude-header-injection.mjs`) returns the OAuth-eligible servers whose token file exists but cannot be read or refreshed. An expired token that has a refresh token is refreshed here, before any connect. A server with no token file is not broken. A throw here is logged and treated as an empty set.
   3. `filterUnhealthyServers` drops those broken-auth names.
   4. `loadMcpProbeHealthSnapshot` (`config/mcp-probe-store.mjs`) reads `health_status` from the `mcp_servers_index` table in `ORION_DB_PATH`. `filterProbeUnhealthyServers` drops a server whose stored status is in `PROBE_BLOCKING_STATUSES` (`lib/mcp-chat-filter.mjs`). A server with no probe row stays.
7. Log `[mcp-measure] session <id>: N external server(s) ... (curation removed X, health-gate removed Y, probe-health removed Z)`.
8. Compute `surfaceDigest`, a SHA-256 over a secret-free form of the catalog (`buildSurfaceDigestInput`). It covers the internal groups (tool names, descriptions and JSON schemas), the filtered external defs, the plugin `.mcp.json` defs, the web defs and the trust name sets. In each server def, headers are dropped, `env` is reduced to sorted key names, `url` to origin plus path, and each `args` element is replaced by a hash prefix.

The returned object carries `externalConfig` (the loaded config with the filtered `mcpServers`), `webServers`, `internalToolGroups`, `internalServerNames`, `externallyDefinedServerNames`, `installedPlugins`, `pluginMcpServers`, `oauth: { brokenServers, singleton }` and `surfaceDigest`. No token value enters the catalog.

`surfaceDigest` is an input to the Pi execution fingerprint (`EXECUTION_COMPONENT_KEYS` in `engine/pi-session-fingerprint.mjs`). Any change to a def's shape, or a server appearing or disappearing, evicts the cached Pi session on the next turn. A changed `env` or `headers` value does not move the digest; it reaches a cached session through `updateServerDefs` (below). A changed `args` element or URL path does move it.

## Into the session

`runPiSession` (`engine/pi-session-host.mjs`) receives the catalog as `ctx.mcpCatalog`, the filtered external config as `ctx.mcpConfig`, and the web defs as `ctx.webMcpServers`.

`mergePiMcpServers(ctx)` builds the server map the session can connect to:

```js
{ ...webServers, ...pluginMcp, ...configServers }
```

On a name collision the `.mcp.json` entry wins over a plugin server, and a plugin server wins over a web server. `pluginMcp` comes from `collectPluginMcpServers`, which skips `disabled` and `RESERVED_MCP_SERVERS` names, keeps the first plugin to claim a name, and expands only `${CLAUDE_PLUGIN_ROOT}`. For `sessionType === "cron"` the function returns `{}` unless `ctx.hostEntrypoint === "autopilot"`.

When the map is not empty (and the session is not plain cron), the host constructs one `ExternalMcpManager` (`engine/external-mcp-manager.mjs`) with the process OAuth singleton from `getOAuthSingleton({ cacheKey: "default" })`. The manager connects lazily:

| Def shape | Transport |
| --- | --- |
| `command` | `StdioClientTransport`, env from `buildSafeStdioEnv(def.env)` (see [child-process-environment.md](child-process-environment.md#stdio-mcp-servers)) |
| `url` with `type` or `transport` `sse` | `SSEClientTransport`, with the OAuth provider and static `headers` when present |
| any other `url` | `StreamableHTTPClientTransport`, with the OAuth provider and static `headers` when present |
| neither | not connected; logged as having no transport |

Before spawning a stdio server, `checkPackageForMalware` checks its package against OSV malware advisories; a confirmed advisory blocks the server, while a clean or unknown package, or a network error, lets the spawn proceed. Each connect plus the first `listTools` loop must finish within the connect deadline: `CONNECT_DEADLINE_MS` (8000 ms), overridable with `ORION_MCP_CONNECT_TIMEOUT_MS`. A successful connect writes a tool snapshot to `<vault>/.orion/mcp-tools/<sanitized-name>__<hash>.json` when a vault is active (`requireVaultRoot`), and emits `mcpToolsDiscovered` with the tool names. Connections unused for 10 minutes (`IDLE_TIMEOUT_MS`) are closed by a 60-second sweep.

A cached chat session keeps its manager across turns. On every reused turn `runPiEngineCached` calls `manager.updateServerDefs(mergePiMcpServers(ctx))`: changed or removed defs drop their live connection so the next call reconnects, and a changed def clears the failure backoff. The manager's teardown rules (transport only, never the OAuth singleton) are in [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md).

`buildPiCustomTools` (`engine/mcp-bridge.mjs`) then decides which tools the model sees, and `buildPiHostServices` (`engine/pi-host-services.mjs`) hands them to the package adapters. That registration chain is described step by step in [builtin-mcp-servers.md](builtin-mcp-servers.md#how-tools-reach-pi). The `services.mcp` surface the adapters call is built by `buildPiHostServices`; `buildPiMcpServicesSurface` in `engine/pi-mcp-services.mjs` has no production caller, and only `normalizeInternalToolDefs` from that module is used on the live path.

## Tool exposure per route and entrypoint

Two switches decide the surface:

- **Proxy mode.** `isOpenAiResponsesModel(route)` (`engine/model-router.mjs`) is true for providers in `OPENAI_RESPONSES_API_PROVIDERS` (`openai`, `openai-codex`, `azure-openai-responses`). On those routes no MCP tool is registered by name; everything goes through one `mcp` tool (search, describe, call) backed by a `CombinedMcpManager` of the internal and external managers.
- **No user available.** `runPiSession` sets `ctx.hostNoUserAvailable` from the run's `userAvailable` flag: `false` for cron (`cron/executor.mjs`), autopilot (`autopilot/dispatcher.mjs`) and bot sessions (the bot `RunPolicyContext` built in `bot/bot-service.mjs`); interactive chat carries `user_available: true` from Rust (`src-tauri/src/commands/chat.rs`). When the flag is absent it falls back to `sessionType === "cron"` or `ORION_BOT_SESSION=1`. With no user, `buildPiCustomTools` (`restrictNoUserExternalTools`) and `createOrionTools` in `engine/pi-tools.mjs` (`exposeFlattenedExternalTools`) expose no external or web tools, because no caller passes `noUserExternalToolsPermissionSafe: true`.

| Session | Internal servers | External, plugin `.mcp.json` and web servers | `mcp` tool |
| --- | --- | --- | --- |
| Chat, other routes | named `mcp__<server>__<tool>` | named, when the flattenable tool count is at most `ORION_MCP_FLATTEN_MAX` (default 60); otherwise behind the `mcp` tool | registered only when the cap is exceeded or an OAuth server has no connection and no snapshot |
| Chat, OpenAI Responses routes | behind the `mcp` tool | behind the `mcp` tool | registered |
| Cron, autopilot, bot, other routes | named | not exposed | not registered |
| Cron, autopilot, bot, OpenAI Responses routes | behind the `mcp` tool | not exposed; the `mcp` tool serves internal servers only | registered |

On flatten routes `ExternalMcpManager.getFlattenableToolDefs` lists each server's tools from its live connection, else its on-disk snapshot, else (non-OAuth servers, `eagerStdio` true, which is every session type except cron) a one-time connect. An entry's `enabledTools` array (allowlist) or `disabledTools` array (denylist) filters its tools first (`filterServerToolDefs`). When `needsComposio` is false, `mcp__services__*` tools are stripped.

The system prompt follows the same switch. On proxy routes `buildMcpProxySection` (`engine/pi-system-prompt.mjs`) teaches the `mcp` tool, and the host appends `prompts/system-reminders/pi-mcp-proxy-translation.md`. On other routes, when web servers are enabled, `buildFlattenedMcpSection` teaches named calls. Tools registered through the package adapters are listed in the prompt's tool docs from `services.mcp.listServers()` / `listTools()`.

## Namespacing

Every named MCP tool is `mcp__<server>__<tool>`: `bridgeMcpTools` and `bridgeExternalMcpTools` in `engine/mcp-bridge.mjs`, and `createMcpProxyTool` in `orion-pi-runtime/adapters/adapter-registry.mjs`. Plugin script tools use the server name `plugin-<name>` (plugin name lowercased, characters outside `[a-z0-9-]` replaced by `-`). The bare `knowledge_search` host tool hides `mcp__orion__knowledge_search`; see [cron-engine-routing.md](cron-engine-routing.md).

`parseMcpToolName` and `isExternalToolName` (`tool-naming.mjs`) only accept server and tool names made of letters, digits, `_` and `-`. The permission code imports `tool-naming.mjs` (`rg -l "tool-naming.mjs" src-tauri/sidecar --glob "!**/node_modules/**"` lists the importers), so a tool whose name contains other characters, such as `.`, is not parsed as an MCP tool there. The Rust name rule (`is_valid_mcp_name`) is stricter: lowercase only, first character a letter or digit, at most 64 characters. A hand-edited name outside that rule draws an `invalid-slug` warning from `write_mcp_config_raw` and still loads.

## OAuth-backed servers

A server is OAuth-eligible when `isOAuthEligible` (`lib/mcp-oauth-eligibility.mjs`) is true: `auth: "oauth"`, `oauth: true`, or `oauth: { enabled: true }`, with `oauth: false` always winning. `src-tauri/src/commands/mcp_oauth.rs::is_oauth_eligible` is a Rust copy of the same rule. The manager treats a server as needing OAuth only when it is eligible and has a `url` (`#requiresOAuth`).

For such a server the manager asks the singleton for a provider and passes it to the HTTP or SSE transport. A first `401` leaves the server in status `authenticating` while the browser flow runs. A second connect during a pending flow returns early without opening another browser window. Sign-in, disconnect and status come from the Settings UI through `start_oauth_flow`, `disconnect_mcp_oauth`, `list_oauth_status` and `get_oauth_status_for_server` in `mcp_oauth.rs`; the sidecar side of those commands (the `mcp_oauth_start_flow`, `mcp_oauth_disconnect`, `mcp_oauth_list_status` and `mcp_oauth_get_status` cases in `sdk-runner.mjs`) calls `refreshMcpConfigSnapshot()` first, so a server added since boot is known. Token storage, flow state and lifetime rules are in [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md).

## Failure behaviour

| Condition | Where | Result |
| --- | --- | --- |
| A config file is not valid JSON | `loadMcpConfig` | that file contributes no servers; the others load |
| An entry's value is `null` | `loadMcpConfig` | no external servers load from any file; logged as `Warning: Failed to load MCP config` |
| `disabled: true`, or a referenced variable is unset | `loadMcpConfig` | entry skipped, logged under `Skipped MCP servers` |
| Reserved name, SSE-at-`/mcp`, or no auth hint | `validateServerConfig` | warning logged; the server still loads. A reserved name is not auto-trusted and prompts like any external server |
| `chatEnabled: false` | catalog | absent from interactive sessions; cron is unaffected |
| OAuth token file exists but cannot be read or refreshed | catalog | absent from this interactive session; logged by `[mcp-health-gate]`, which points the user to Studio → Tools to reconnect |
| Stored probe status is blocking | catalog | dropped from every catalog's external config until the stored status changes (see [Process snapshot, index and probes](#process-snapshot-index-and-probes)) |
| An internal tool builder throws | catalog | that group is missing; logged as `Failed to initialize ...`; the query continues |
| The catalog build throws in cron or autopilot | `cron/executor.mjs`, `autopilot/dispatcher.mjs` | cron logs it as non-fatal, autopilot swallows it silently; `surfaceDigest` is `null` and the host builds the internal groups itself through `extractMcpToolDefs` |
| No `command` and no `url`, or an unparsable `url` | `#doConnect` | not connected; logged |
| OSV malware advisory on a stdio package | `#doConnect` | blocked; 60-second backoff; `mcpOAuthError` with code `blocked` |
| Connect or first `listTools` exceeds the deadline | `#connectWithDeadline` | transport closed; 60-second backoff; URL servers get status `error` (OAuth) or `unreachable` and an `mcpOAuthError` event; stdio servers are logged only |
| `401` on an OAuth server | `#doConnect` | status `authenticating`; if it was connected before, status `needs_auth` and `mcpOAuthError` code `needs_reauth` |
| Any other connect error | `#doConnect` | 60-second backoff; OAuth servers get `error`, URL servers get `needs_auth` (on `401`) or `unreachable`, each with an `mcpOAuthError` event; stdio servers are logged only |
| Tool call while the server cannot connect | `ExternalMcpManager.callTool` | `McpToolError` with code `SERVER_UNAVAILABLE`, returned to the model as an error result |
| Tool call fails on the server | `ExternalMcpManager.callTool` | `McpToolError` whose message is the sanitized root cause |

A failed server never fails the query. Its tools are missing or return errors, and the next attempt waits out the 60-second backoff (`FAILURE_BACKOFF_MS`) unless the def changes.

## Per-entrypoint differences

| Entrypoint | External config the session connects to | Web servers | Plugins |
| --- | --- | --- | --- |
| Chat (`query/handler.mjs`) | `.mcp.json` sources after chat curation and both health gates | yes, when enabled and keyed | yes |
| Bot (`bot/bot-service.mjs` spawns a sidecar with `ORION_BOT_SESSION=1`; queries go through `query/handler.mjs`) | same map as chat; tools not exposed (no user) | built when enabled and keyed; not exposed | yes |
| Cron (`cron/executor.mjs`) | none: `ctx.mcpConfig` is `null` and `mergePiMcpServers` returns `{}` | none | none |
| Autopilot (`autopilot/dispatcher.mjs`) | the dispatched agent's `mcp_config` column (`resolveAgentById` in `agents/resolver.mjs`) after `filterCronUnsafeServers`; tools not exposed (no user) | none | none |
| CCW sub-queries (`ccw/services/ccw-subquery.mjs`) | none: `mcpConfig: null`, no catalog; the host builds the internal groups through `extractMcpToolDefs` (`packageProfile: "none"`) | none | none |

For cron and autopilot the catalog still calls `loadMcpConfig` and filters with `filterCronUnsafeServers`, so their `surfaceDigest` covers the cron-safe `.mcp.json` servers. The autopilot session connects to the agent's `mcp_config` servers instead.

## Process snapshot, index and probes

These parts read the same config outside a query:

- **Config snapshot.** `refreshMcpConfigSnapshot` (`config/mcp-config-snapshot.mjs`) calls `loadMcpConfig` and stores the result for the process. `sdk-runner.mjs` calls it at boot, in the four OAuth commands named above, and in `list_mcp_server_tools`. `mcp_oauth_reset` does not refresh it.
- **On-demand tool list.** The Rust `list_mcp_server_tools` command sends `list_mcp_server_tools` to the sidecar, which connects a short-lived `ExternalMcpManager` to that one server, replies `mcpServerToolsList` with the tool names (or `mcpOAuthError` code `list_tools_failed`), and closes the transports.
- **Tool snapshots.** `list_mcp_cached_tools` (Rust) reads the files in `<vault>/.orion/mcp-tools/` without contacting a sidecar. The manager reads the same files to flatten tools and to route a tool name to its server.
- **SQLite index.** `initLoader` in `config/mcp-index-loader.mjs` mirrors the app-root, dev and vault sources into `mcp_servers_index`, one row per server name (`slug`). It runs from `sdk-runner.mjs::runMcpIndexReconcile` at boot and on an auth change, and at the start of every `orion mcp probe` run. A UI write to `.mcp.json` does not run it. `.mcp.json` stays the only persisted config; the table is rebuildable.
- **Probes.** `orion mcp probe <server...> | --all` (`cli/commands/mcp.mjs` → `probeConfiguredMcpServers` in `config/mcp-probe.mjs`) checks servers and stores the result with `persistMcpProbeResult` in the database at `ORION_DB_PATH`; the catalog's probe gate reads it back. Nothing else in the sidecar or in Rust writes `health_status`. `probeMcpServer` stores a blocking status (`PROBE_BLOCKING_STATUSES` in `lib/mcp-chat-filter.mjs`) in these cases, each of which a later run with the same config and environment stores again:
  - `--all` without `--stdio`: `probe_skipped` for every stdio server it does not name explicitly.
  - An entry that fails `validateServerEntry` (`config/mcp-canonical.mjs`: name rule, exactly one of `url` or `command`, an explicit `http` or `sse` type for a URL, variable references in `env` and `headers`, `oauthClient` shape): `invalid_config`. A URL entry with no `type` is one example; the loader connects it, but a probe blocks it.
  - A variable reference that is unset in the environment of the process running `orion mcp probe`: `missing_secret`.
  - An entry with `auth: "oauth"` (`classifyAuth`): `auth_required` or `registered_client_required`. The probe never connects such a server, so it never stores `healthy` for it, even after the user has signed in.

  A stored status clears only when the reconcile sees the server's source, transport or auth class change, or when the entry leaves every config file and the next reconcile deletes its row (no row is deleted for a source file that fails to parse). Probe a server only when its result can be `healthy`. `orion mcp audit` prints a redacted inventory of every source.

## Changing the pipeline safely

- **New `.mcp.json` field.** Decide whether it is a credential. A credential belongs in `env` or `headers` as a variable reference: `validate_mcp_entry` rejects plaintext there, and `sanitizeDefForDigest` drops header values and keeps only `env` key names. Any other field is copied into the digest input as is, so a secret placed in a new field would enter the digest input (`buildSurfaceDigestInput` must stay free of token material; extend `sanitizeDefForDigest` if you add one), and every edit to it evicts cached sessions.
- **New filter.** Add it to the external pipeline in `buildNeutralMcpCatalog` and return a new map. Mutating `mcpConfig.mcpServers` breaks the reference contract the other filters and `externallyDefinedServerNames` rely on. Keep cron filtering in `filterCronUnsafeServers`; the cron and autopilot callers import that one helper.
- **New reserved name.** Change `RESERVED_MCP_SERVERS` (`plugins/constants.mjs`), `RESERVED_EXTERNAL_SERVER_NAMES` (`config/mcp-loader.mjs`) and `RESERVED_MCP_SERVER_NAMES` (`src-tauri/src/commands/mcp.rs`) together.
- **OAuth eligibility.** Change `isOAuthEligible` and the Rust `is_oauth_eligible` together. A mismatch shows a server as needing sign-in in one place and connecting without OAuth in another.
- **Exposure.** Proxy mode is chosen only by `isOpenAiResponsesModel`. Adding a provider to `OPENAI_RESPONSES_API_PROVIDERS` moves its sessions to the `mcp` tool and changes the system prompt.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/config/mcp-loader.mjs` | source list and order, `disabled` and env-var skips, warnings, env expansion |
| `src-tauri/sidecar/query/neutral-mcp-catalog.mjs` | per-query catalog, plugin trust pass, external filter order, `surfaceDigest` |
| `src-tauri/sidecar/lib/mcp-chat-filter.mjs` | `chatEnabled` curation, broken-auth gate, probe gate, `PROBE_BLOCKING_STATUSES` |
| `src-tauri/sidecar/lib/mcp-cron-filter.mjs` | cron and autopilot server filter |
| `src-tauri/sidecar/lib/mcp-oauth-eligibility.mjs` | `isOAuthEligible`, `requiresBrowserFlow` |
| `src-tauri/sidecar/engine/pi-session-host.mjs` | `mergePiMcpServers`, manager construction, per-turn `updateServerDefs`, proxy-mode switch |
| `src-tauri/sidecar/engine/external-mcp-manager.mjs` | transports, connect deadline, backoff, snapshots, failure statuses |
| `src-tauri/sidecar/engine/mcp-bridge.mjs` | `buildPiCustomTools`: proxy mode, flatten cap, no-user suppression, package surface |
| `src-tauri/sidecar/engine/pi-host-services.mjs` | `services.mcp` for the package adapters |
| `src-tauri/sidecar/plugins/pi-contributions.mjs` | `collectPluginMcpServers` |
| `src-tauri/sidecar/config/mcp-config-snapshot.mjs` | process-scoped config snapshot |
| `src-tauri/sidecar/config/mcp-index-loader.mjs`, `config/mcp-probe.mjs`, `config/mcp-probe-store.mjs` | SQLite mirror, probes, probe health reads |
| `src-tauri/sidecar/tool-naming.mjs` | `mcp__<server>__<tool>` parsing and display names |
| `src-tauri/src/commands/mcp.rs` | vault `.mcp.json` writes and validation, reserved names, cached tool reads |
| `src-tauri/src/commands/mcp_oauth.rs` | OAuth command pass-throughs to the sidecar |

## Related docs

- [builtin-mcp-servers.md](builtin-mcp-servers.md): built-in servers, trust classes, registration chain
- [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md): OAuth singleton and manager lifetime
- [plugins-runtime.md](plugins-runtime.md): plugin discovery and plugin `.mcp.json` contributions
- [child-process-environment.md](child-process-environment.md): stdio MCP server environment
- [orion-cli.md](orion-cli.md): `orion mcp audit` and `orion mcp probe`
- [credentials-and-auth.md](credentials-and-auth.md): connector keychain credentials
- [orion-pi-runtime.md](orion-pi-runtime.md): the package adapters
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): permission decisions for MCP tools
