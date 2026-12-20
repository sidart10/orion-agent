> Last verified against code: **2026-11-11**.

# Built-in MCP Servers

Every query gets three in-process Orion tool servers (`orion`, `orion-tools`, `canvas`), plus web servers and enabled-plugin tools when they apply. All of them are assembled by `buildNeutralMcpCatalog` (`src-tauri/sidecar/query/neutral-mcp-catalog.mjs`). Sidecar paths below are relative to `src-tauri/sidecar/`.

## Servers and tools

Tool lists come from the `create*McpServer` factory each builder wraps. Pi names each tool `mcp__{server}__{tool}`; on OpenAI Responses routes the internal tools sit behind one `mcp` proxy tool instead (see Exposure modes).

| Server | Built by | Tools |
| --- | --- | --- |
| `orion` | `buildMemoryToolDefs` (`memory/tools.mjs`) | `knowledge_search`, `remember`, `reindex`, `user_profile`, `select_project`, `query_para`, `manage_task`, `manage_entity`, `link_entities`, `knowledge_graph`, `manage_inbox`, `proactive_context`, `list_sessions`, `session_transcript`, `session_summary`, `peek_session`, `cross_project_feed`, `manage_task_run`, `create_task_comment`; plus `spawn_session` when the spawn gate is open (see below) |
| `orion-tools` | `buildOrionToolsToolDefs` (`ccw/orion-tools-mcp-server.mjs`) | `edit_file`, `write_file`, `read_file`, `read_many_files`, `read_outline`, `context_cache`, `get_modules_by_depth`, `classify_folders`, `detect_changed_modules`, `session_manager`, `team_msg`; plus `delegate_to_cli`, `execute_cli_inprocess`, `cancel_delegation`, `check_delegations` (the factory builds these four in order inside one `try`; if one throws, it and the ones after it are dropped, earlier ones still ship). Per-tool handlers, path confinement and delegation behaviour: [ccw.md](ccw.md) |
| `canvas` | `buildCanvasToolDefs` (`canvas/canvas-tools.mjs`) | `canvas`, `sheet_operation`, `social_preview`, `list_media`, `canvas_screenshot`, `canvas_snapshot` |
| `exa` / `firecrawl` | stdio defs in the catalog's `webServers` | The tools the `exa-mcp-server` / `firecrawl-mcp` packages publish. Created only when `preferences.web_search_enabled` is not `"disabled"` (a cron session with no preference counts as disabled) and `EXA_API_KEY` / `FIRECRAWL_API_KEY` is set. Only interactive chat exposes them: cron and autopilot pass an empty web-server map to the Pi host, and bot sessions build them but do not expose them (no user available, see Exposure modes) |
| `plugin-{name}` | `loadPluginTools` (`plugins/tool-loader.mjs`) | Script tools of an enabled plugin. The name is the plugin name lowercased with non `[a-z0-9-]` characters replaced by `-`; a name that collides with an existing group is skipped. Chat only: cron and autopilot pass `installedPlugins: []` |

`spawn_session` gate: `buildNeutralMcpCatalog` sets `allowSpawn` when `sessionType === "chat"` and `spawnDepth === 0`, and `buildMemoryToolDefs` only includes the tool then. Pi never exposes it: `runPiSession` (`engine/pi-session-host.mjs`) filters it out of the `orion` group before building tools, and `buildPiHostServices` (`engine/pi-host-services.mjs`) strips it again and rejects a direct call with code `spawn-session-claude-only`. Pi sessions delegate with `spawn_subagent` instead.

## Trust classes

`internalServerNames` (built in the catalog, passed by reference to the permission context) marks a server as Orion-owned for `decideMcpToolPermission`. Classes:

| Source | Auto-trusted | Where |
| --- | --- | --- |
| The three built-in servers | yes | `neutral-mcp-catalog.mjs` |
| `exa` / `firecrawl` | yes, when created | `neutral-mcp-catalog.mjs` |
| Plugin script tools (`plugin-{name}`) | yes | `neutral-mcp-catalog.mjs` |
| `.mcp.json` servers inside an enabled plugin | yes (both the raw name and the sanitized `plugin_{name}_{server}` form). Skipped when the name is in `RESERVED_MCP_SERVERS` (`plugins/constants.mjs`), already trusted, already claimed by another plugin, marked `disabled`, or missing a required env var | `neutral-mcp-catalog.mjs`; merged into the Pi external server map by `mergePiMcpServers` (`engine/pi-session-host.mjs`) |
| External servers from `loadMcpConfig` (`config/mcp-loader.mjs`): the Orion-root `.mcp.json`, the vault `.mcp.json` (read last, so vault entries win), and `.claude/mcp_config.json` only when `ORION_DEV=1` | no | `externallyDefinedServerNames` is computed from the raw loaded config, so an external server whose name collides with a built-in one is de-trusted and still prompts |

External servers pass through a fixed filter order in the catalog before they reach Pi: chat curation (`filterChatDisabledServers`, interactive only) or the cron filter (`filterCronUnsafeServers`), then broken-OAuth detection, then the two health gates.

## How tools reach Pi

1. **Catalog.** `buildNeutralMcpCatalog` returns `internalToolGroups` (a `Map` of server name to raw defs `{name, description, schema (zod), handler, annotations?}`), `externalConfig`, `webServers`, `internalServerNames`, `externallyDefinedServerNames` and the spawn gate. Three callers build it: `query/handler.mjs` (chat), `cron/executor.mjs` and `autopilot/dispatcher.mjs`. Each threads it as `mcpCatalog` into `runPiSession` (`engine/pi-session-host.mjs`); the chat handler goes through `runPiEngine` (`query/run-pi-engine.mjs`), cron and autopilot call the host directly.
2. **Host feed.** In package mode (`hostProfiles.packageProfile` `"standard"`, the default for chat, cron and autopilot), `runPiSession` turns `ctx.mcpCatalog.internalToolGroups` into a feed and hands it to `buildPiCustomTools` (`engine/mcp-bridge.mjs`) as `_extractMcpToolDefs`. With `packageMode: true` that function registers none of these groups itself; it returns `packageSurface = {internalGroups, externalGroups}` and the `spawn_subagent` / `ask_user_question` delegates. External and web servers come from the session's `ExternalMcpManager`, built from `mergePiMcpServers(ctx)`.
3. **Services.** `buildPiHostServices` (`engine/pi-host-services.mjs`) wraps the package surface as `services.mcp` (`listServers`, `listTools`, `callTool`). It normalizes internal Zod schemas to JSON Schema, hides internal defs whose bare name the host already registered, and runs `enforceWriteSandbox` before calling an internal handler.
4. **Package adapters.** `loadOrionRuntimePackage` (`engine/orion-runtime-package.mjs`) loads `@orion/pi-runtime` (`orion-pi-runtime/`) with those services. The `memory-para` adapter registers the `orion` group, `canvas-mcp` registers `canvas`, and `mcp-surface` registers every other server. Each tool is built by `createMcpProxyTool` (`orion-pi-runtime/adapters/adapter-registry.mjs`), which names it `mcp__{server}__{tool}`. Package internals, the adapter registry and the host services are documented in [orion-pi-runtime.md](orion-pi-runtime.md).

Profile `packageProfile: "none"` (used by `ccw/services/ccw-subquery.mjs`) skips steps 3 and 4: `buildPiCustomTools` re-invokes the tool factories itself and bridges each group directly as `mcp__{server}__{tool}` tools.

`buildPiMcpServicesSurface` (`engine/pi-mcp-services.mjs`) is not on this path; only tests call it.

## Exposure modes

`buildPiCustomTools` picks the surface per query:

- **Flattened (default).** Internal tools are named `mcp__{server}__{tool}` functions. External and web tools are flattened too while their count stays at or below `ORION_MCP_FLATTEN_MAX` (default 60); above the cap they move behind the lazy `mcp` proxy tool (search, describe, call), and internal tools stay flattened.
- **Proxy.** When `isOpenAiResponsesModel(route)` is true (`engine/model-router.mjs`), internal groups are not flattened: an `InternalMcpManager` (inside a `CombinedMcpManager` with the external manager) serves them through the single `mcp` proxy tool, and the package surface carries no internal groups.
- **No user available.** Cron, autopilot and bot sessions expose no external or web tools on either route.

The per-session table, the provider list, how flattened external tools are listed (live connection, snapshot, one-time connect) and the matching system-prompt sections are in [mcp-config-pipeline.md](mcp-config-pipeline.md#tool-exposure-per-route-and-entrypoint).

## Adding an MCP tool

Add a `tool(name, description, schema, handler, options?)` call to the right `create*McpServer` factory and put it in that factory's `tools` array (for example `createMemoryMcpServer` in `memory/tools.mjs` for `orion`). The matching `build*ToolDefs` builder calls the factory with capture shims for `tool` and `createSdkMcpServer`, so it returns the raw defs and no MCP server object is constructed. The catalog groups the defs under the server name and the adapters namespace them as `mcp__{server}__{toolName}`.

## Removed servers

The `terminal` and `codexlens` agent-facing MCP servers were removed 2026-05-28 (commit `b1a968d0` — also dropped the dead `recall` alias, `knowledge_insights`, and the `caption`/`sora` media types). The Rust PTY + inline terminal UI and the `ccw index` CodexLens **CLI** are preserved — only the model-callable MCP surfaces were deleted.

The `orion-social` server (`social_connect`/`social_post`/`social_schedule`/`social_list`/`social_cancel`, `query/social-mcp-tools.mjs`) was removed 2026-11-29 together with the rest of social publishing — the `orion social` CLI, Settings → Social Accounts, the Rust `social` commands, and the Worker `/social` Upload-Post proxy. It was never reachable end-to-end (`UPLOAD_POST_API_KEY` was never set). App migration 0066 drops the 0056 mirror tables; Worker migration 0020 drops `social_jobs` / `social_profiles`. The canvas `social_preview` tool (link-preview metadata) is unrelated and stays.

## Related docs

- [mcp-config-pipeline.md](mcp-config-pipeline.md): user-configured MCP servers, the catalog filters and tool exposure per route
- [orion-pi-runtime.md](orion-pi-runtime.md): the `@orion/pi-runtime` adapters that register these tools
- [ccw.md](ccw.md): the `orion-tools` server handlers
- [memory-runtime.md](memory-runtime.md): the `orion` memory tools
- [canvas-panel.md](canvas-panel.md): the `canvas` tools and the panel they drive
- [plugins-runtime.md](plugins-runtime.md): plugin script tools and plugin `.mcp.json` servers
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): permission decisions for MCP tools
