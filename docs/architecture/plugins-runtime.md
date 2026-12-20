> Last verified against code: **2026-11-11**.

# Plugins runtime (sidecar side)

This doc covers how an installed plugin takes effect in the Node sidecar: where plugins live on disk, which manifest fields the runtime reads, what each contribution (agents, skills, MCP servers, script tools, connectors) feeds into, how enable and disable work, and what the sidecar does on install, update, uninstall and verify. Read it before changing anything under `src-tauri/sidecar/plugins/` or the plugin wiring in the query path. Trust rules (the `verified` tier, commit pins, the unverified-source opt-in, install-command consent, verify-on-load) are in [plugin-trust-model.md](plugin-trust-model.md) and are not restated here. The Marketplace UI is in [marketplace-frontend.md](marketplace-frontend.md). The sidecar command wire format is in [sidecar-command-reference.md](sidecar-command-reference.md).

Sidecar paths below are relative to `src-tauri/sidecar/` unless they start with `src/` or `src-tauri/src/`.

## On-disk layout

All paths come from `plugins/constants.mjs`. They are built from `getOrionHome()` (`lib/paths.mjs`), which returns `ORION_VAULT_ROOT` when it is set and `~/Orion` otherwise. The constants are evaluated once, when `plugins/constants.mjs` is first imported in a sidecar process.

| Constant | Path | Holds |
| --- | --- | --- |
| `ORION_PLUGINS_DIR` | `<orionHome>/.orion/plugins/` | Root. Local-path and GitHub installs are copied to `<ORION_PLUGINS_DIR>/<name>/` |
| `INSTALLED_PLUGINS_FILE` | `<ORION_PLUGINS_DIR>/installed_plugins.json` | The registry (`{ version: 1, plugins: [...] }`) |
| `PLUGIN_CACHE_DIR` | `<ORION_PLUGINS_DIR>/cache/` | Versioned copies: `cache/<marketplace>/<name>/<version>/` and `cache/orion-bundled/<name>/<version>/` |
| `MARKETPLACES_DIR` | `<ORION_PLUGINS_DIR>/marketplaces/` | Git clones of marketplace repos, one dir per marketplace name |
| `INSTALL_MANIFESTS_DIR` | `<ORION_PLUGINS_DIR>/.install-manifests/` | `<name>@<marketplace>.json` SHA-256 manifests written by marketplace installs |
| `KNOWN_MARKETPLACES_FILE` | `plugins/known_marketplaces.json` (ships with the app) | Marketplace name to GitHub repo map |

Two more locations are derived from the app-data dir (`ORION_APP_DATA_DIR`), not the vault:

- `<appData>/plugin-agents-staging/` (`pluginAgentsStagingDir` in `plugins/pi-contributions.mjs`) holds plugin agents converted to folder workspaces. See [Agents](#agents).
- The per-conversation runtime config dir built by `ensureRuntimeConfigDir` (`query/session-config.mjs`) also links each enabled plugin's skill folders and flat agent `.md` files, and links `plugins/` to `<appData>/shared-plugins`. It reads the registry file itself (enabled entries whose `installPath` exists) and does not run validation, the blocked-commit check or verify-on-load. The Pi engine does not load skills or agents from it; `query/build-query-context.mjs` only scans its `agents/` folder for subagent keyword detection.

The frontend (`src/lib/plugins/plugin-manager.ts`) and the Rust capability commands (`src-tauri/src/commands/capability.rs`, plugin agent and skill lookups) read the same registry file directly. Neither writes it; all registry writes go through the sidecar.

## The registry entry

`installed_plugins.json` holds one entry per plugin, keyed by `name` (an install with an existing name replaces the old entry). Fields written by the install functions in `plugins/plugin-registry.mjs` and `plugins/plugin-loader.mjs`:

| Field | Meaning |
| --- | --- |
| `name`, `version` | From the manifest. `name` falls back to the directory basename; `version` falls back to `0.0.0` (`1.0.0` for bundled seeds) |
| `installPath` | Absolute dir the runtime loads from |
| `source` | `{type:'local', path}`, `{type:'github', repo, ref}` or `{type:'marketplace', marketplace, dirName}` |
| `scope` | Stored (`user` by default). Nothing in the runtime branches on it; `updatePlugin` passes it back to the reinstall |
| `enabled` | `false` excludes the plugin from discovery. A missing value counts as enabled |
| `installedAt`, `updatedAt` | ISO timestamps |
| `verified`, `gitCommitSha`, `integrityManifest`, `postInstallSkipped` | Trust fields. See [plugin-trust-model.md](plugin-trust-model.md) |
| `cliDependencies` | Copied from the manifest when present. Rust installs them (see [Install](#install-update-uninstall-verify)) |

`plugins/schemas.mjs` defines `InstalledPluginSchema` and `InstalledPluginsRegistrySchema`, but no runtime code parses the registry with them. `readRegistry` returns `{ version: 1, plugins: [] }` when the file is missing or is not valid JSON, so a corrupt registry reads as "no plugins". The next sidecar write then replaces the file with that empty list plus the new entry.

## Plugin directory and manifest

`validatePlugin` (`plugins/plugin-validator.mjs`) gates every install and every load. It reads an optional manifest at `.claude-plugin/plugin.json` and parses it with `PluginManifestSchema` (`plugins/schemas.mjs`).

Manifest fields the runtime acts on:

| Field | Used by |
| --- | --- |
| `name` (required, kebab-case `^[a-z0-9]+(-[a-z0-9]+)*$`) | Registry key, install dir name, cache path, namespacing |
| `description` (required) | Schema validation only on the sidecar side |
| `version` | Registry `version`, cache path, bundled-sync comparison |
| `postInstall.command`, `postInstall.cwd` | Install-time command (default-deny; see the trust doc) |
| `cliDependencies[]` (`source`, `ref`, `versionPolicy`) | Copied to the entry; Rust `install_plugin_cli_deps` installs `source:'catalog'` deps only |

The schema also accepts `author`, `homepage`, `repository`, `license`, `keywords` (shown by the UI) and the path overrides `commands`, `agents`, `skills`, `hooks`, `mcpServers`, `lspServers`. The runtime never reads the path overrides. Every contribution is found at its fixed location below.

Validation rules. Any entry in `errors` makes the plugin invalid, including the two `WARNING:` entries:

1. The directory must exist.
2. A present manifest must parse and pass the schema.
3. With no manifest, at least one of `commands/`, `skills/`, `agents/`, `hooks/` or `.mcp.json` must exist. The name is then the directory basename.
4. Every subdirectory of `skills/` must contain `SKILL.md`.
5. A present `.mcp.json` must parse, and no server in it may use a name in `RESERVED_MCP_SERVERS` (`plugins/constants.mjs`).
6. `hooks/hooks.json` must not contain a `type: "command"` hook.
7. No `commands/<name>.md` may use a name in `RESERVED_COMMANDS`.

A plugin that fails validation cannot be installed, and an installed one that later fails is skipped at load with a `[plugins] Skipping` log line.

## Discovery: from registry to `installedPlugins`

`discoverPlugins()` (`plugins/plugin-loader.mjs`) turns the registry into the list every consumer uses: `{ name, path, manifest, connectors }` per loaded plugin.

1. Return `[]` if the registry file is missing or unreadable.
2. Run `migrateRegistryToCache`, then re-read the registry.
3. Keep entries with `enabled !== false`.
4. For each entry: skip a blocked `gitCommitSha`, run `validatePlugin(installPath)`, then run `verifyPluginForLoad`. A blocked commit, a failed validation or a tampered result skips that plugin only. If `verifyPluginForLoad` throws, discovery logs `verify-on-load failed` and loads the plugin anyway.
5. Parse `CONNECTORS.md` at the plugin root, if present, with `parseConnectorsMd` (`plugins/connector-resolver.mjs`).

`migrateRegistryToCache` handles every `source.type:'local'` entry whose `installPath` exists and does not contain the `PLUGIN_CACHE_DIR` path. It copies the dir into `cache/orion-bundled/<name>/<version>/` (or only repoints when that cache dir already exists) and rewrites `installPath`. This includes user local-path installs, not only bundled seeds. The old copy under `ORION_PLUGINS_DIR/<name>/` is left in place. Because `runAgentsReconcile` also calls `discoverPlugins`, the migration runs right after a successful install command, not only on the next chat query.

Consequence for local reinstalls: `installPlugin` writes to `ORION_PLUGINS_DIR/<name>/` and records an `integrityManifest` of the new files. If the manifest `version` is unchanged, `cache/orion-bundled/<name>/<version>/` already exists, so the migration only repoints `installPath` to it and the older cached files are what load. `verifyPluginForLoad` then compares the new manifest with those cached files; any file that differs makes the plugin count as tampered and it is skipped. Within one sidecar process the verify result is cached per `installPath` and directory mtime, so the skip can first appear after a restart. Bump `version` when changing a locally installed plugin.

### Who calls discovery

| Caller | When | Uses the result for |
| --- | --- | --- |
| `buildNeutralMcpCatalog` (`query/neutral-mcp-catalog.mjs`) | Every chat query that does not pass `ctx.installedPlugins` | All per-query contributions. It first calls `seedBundledPlugins(orionDir)` and `syncBundledPlugins(orionDir)` |
| `runAgentsReconcile` (`sdk-runner.mjs`) | Boot, every `agents_reload` command (Rust broadcasts it after auth change, agent CRUD and vault activation), and after each successful install, update, uninstall or toggle command (not after `plugin_verify` or `plugin_list_marketplace`) | Materializing plugin agents |

Cron (`cron/executor.mjs`), autopilot (`autopilot/dispatcher.mjs`) and CCW sub-queries (`ccw/services/ccw-subquery.mjs`) pass `installedPlugins: []` and `pluginToolDefs: []`. Plugins therefore contribute nothing to background runs. Plugin agents still exist in the shared staging dir and the `agents` table.

### Bundled plugins

`seedBundledPlugins` runs only when the registry file does not exist. It copies each valid subdirectory of `<orionDir>/plugins/` to `cache/orion-bundled/<name>/<version>/` and writes the registry with `verified: true` entries. `syncBundledPlugins` runs when the registry exists: it adds bundled plugins not yet registered and replaces one whose bundled `version` is a higher semver, keeping the user's `enabled` flag. Entries added by the sync carry no `verified` field, so `listPlugins` derives it. Both functions return early when `<orionDir>/plugins/` is absent; this repository has no top-level `plugins/` directory (`ls plugins` from the repo root fails).

## What a plugin contributes, and where it lands

Discovery output flows through two places. `buildNeutralMcpCatalog` builds the catalog that `query/handler.mjs` threads to `runPiEngine`, together with `installedPlugins` and `pluginToolDefs`. `runPiSession` (`engine/pi-session-host.mjs`) dispatches to `runPiEngineFresh` when no cached session is reused, and `runPiEngineFresh` calls `wirePluginContributionsForPi` (`plugins/pi-contributions.mjs`) and `mergePiMcpServers`. Plugin skill paths are therefore set only when a session is built fresh. A reused session (`runPiEngineCached`) calls only `mergePiMcpServers`, to refresh the existing manager's server defs.

| Plugin path | Contribution | Merged into | Code |
| --- | --- | --- | --- |
| `agents/*.md` | Agents | Staging dir, then the plugin layer of both agent loaders and the `agents` table | `materializePluginAgents`; `runAgentsReconcile` |
| `skills/<name>/SKILL.md` | Skills | Pi `skillsPaths`, after `skillDiscoveryRootsFor()` | `collectPluginSkillDirs` |
| `skills/<name>/` (names only) | Autocomplete | `pluginSkillsDiscovered` event | `buildNeutralMcpCatalog` |
| `.mcp.json` | External MCP servers | Pi `ExternalMcpManager` defs; trust set; surface digest | `collectPluginMcpServers`; `buildNeutralMcpCatalog` |
| `tools/_registry.yaml` + scripts | Script-backed tools | One internal tool group per plugin | `loadPluginTools` (`plugins/tool-loader.mjs`) |
| `CONNECTORS.md` | Connector table | "Plugin Connectors" section of the system prompt | `buildPluginConnectorPrompt` |
| `commands/*.md` | none at runtime | Validated (reserved names), counted in marketplace listings | `plugin-validator.mjs`, `marketplace-sync.mjs` |
| `hooks/hooks.json` | none at runtime | Validated (command hooks are rejected) | `plugin-validator.mjs` |

Outside the validator, no sidecar code reads a plugin's `hooks/hooks.json`, and none reads its `commands/` as slash commands (`rg -n "hooks\.json" src-tauri/sidecar --glob '!ccw/assets/**' --glob '!**/node_modules/**'` lists only the validator). Where sidecar hooks do come from is in [hooks.md](hooks.md).

### Agents

`materializePluginAgents(plugins, stagingDir)` deletes and recreates the staging dir, then writes one folder per `<plugin>/agents/<slug>.md`:

- Folder and `config.yaml` `name` are both `namespacedAgentSlug(pluginName, slug)`, which is `<pluginId>__<slug>`. `pluginIdSegment` maps underscores and other characters outside `[a-z0-9-]` to `-`, so a plugin id never contains `__`.
- `AGENTS.md` is the markdown body after gray-matter frontmatter.
- `config.yaml` carries `description` as `[<frontmatter name or slug>] <description>` (default `Plugin agent.`), `visibility` (frontmatter `chat`, `subagent` or `both`, else `subagent`), and `model`, `provider`, `tools` when the frontmatter has them as strings. See [agent-config-reference.md](agent-config-reference.md) for what those keys do.

Only `runAgentsReconcile` in `sdk-runner.mjs` calls `materializePluginAgents` with a staging dir. It then passes the dir to `runAgentsInitLoader` as `pluginDir`, which writes the `agents` table rows. Per-query code only reads the dir:

- `loadAgentCatalog` (`engine/pi-agent-loader.mjs`) gets it in `additionalAgentsDirs` before the vault dir (subagent dispatch, `agents_list`).
- `resolveTopLevelAgentBody` / `resolveAgentLayered` (`agents/loader.mjs`) get it as `pluginDir`. Layer order is built-in, then plugin, then vault, and a later layer replaces an earlier one per slug.

`buildNeutralMcpCatalog` also registers each plugin's raw `agents/*.md` file names (not namespaced) with `registerAgentKeywords` (`subagent/detection.mjs`), which is used for subagent display detection only.

The layering contract is in [agents-as-first-class-entities.md](agents-as-first-class-entities.md).

### Skills

`collectPluginSkillDirs` returns leaf dirs only: each `skills/<name>` that contains `SKILL.md` and whose `realpath` stays inside the real path of the plugin's `skills/` dir. A symlinked leaf that points outside is dropped with a `DROP skill` log line. The plugin `skills/` root itself is never returned. `runPiEngineFresh` appends the leaves to `skillsPaths`. Hermetic skill loading is described in [orion-isolation-architecture.md](orion-isolation-architecture.md).

Separately, `buildNeutralMcpCatalog` lists each plugin's skill folder names (real directories containing `SKILL.md`) and, when at least one plugin has one, emits a `pluginSkillsDiscovered` event (`{ id, pluginSkills: { <plugin>: [<skill>...] } }`). Rust re-emits it to the webview as `orion://plugin/skills-discovered` (`src-tauri/src/sidecar/registry/routing.rs`).

### MCP servers

Two passes read each plugin's `.mcp.json` `mcpServers` object. They apply different filters.

`buildNeutralMcpCatalog` (trust and digest pass) runs before any built-in server is registered. For each server it:

1. Skips `disabled: true`.
2. Skips a server whose required env vars are missing (`serverHasRequiredEnvVars` on the raw config, with `${CLAUDE_PLUGIN_ROOT}` treated as available).
3. Skips a name already claimed by an earlier plugin (first wins).
4. Skips a name in `RESERVED_MCP_SERVERS` or already in `internalServerNames`.
5. Otherwise records the raw def in `pluginMcpServers` (an input to the surface digest) and adds both `serverName` and the sanitized `plugin_<name>_<server>` form to `internalServerNames`, the auto-trust set handed to the permission layer.

`collectPluginMcpServers` (launch pass, called from `mergePiMcpServers` with `reserved: RESERVED_MCP_SERVERS`) skips `disabled`, reserved and duplicate names, and replaces every `${CLAUDE_PLUGIN_ROOT}` with the plugin path. It does not check env vars. `mergePiMcpServers` returns `{ ...webServers, ...pluginServers, ...configServers }`, so a server of the same name in the user's `.mcp.json` config wins over a plugin server. Plain cron sessions get `{}`. The result goes to `ExternalMcpManager`. Config sources and precedence for the non-plugin servers are in [mcp-config-pipeline.md](mcp-config-pipeline.md).

### Script-backed tools

`loadPluginTools` reads `tools/_registry.yaml` and builds one tool per `tools:` key:

- `entry_point` is resolved under `<plugin>/tools/`; an entry that resolves outside it, or a missing script, is skipped. An entry with no `entry_point`, or a `_registry.yaml` that parses to nothing (an empty file), throws instead. The throw leaves `loadPluginTools`, and `buildNeutralMcpCatalog` logs `[plugin-tools] Failed to load plugin tools`; no plugin gets script tools for that query. The containment check is a string prefix test against `<tools dir>/` with a forward slash, so on Windows, where resolved paths use `\`, every entry fails it and the plugin gets no script tools.
- `input_schema` becomes a Zod object (`yamlSchemaToZod`: `string`, `number`, `boolean`, `enum`, `default`, `required`).
- The handler runs `uv run <script> --json <input>` (`ORION_UV_PATH`, else `uv`) with cwd `<plugin>/tools`, `timeout` seconds (default 60), a 1 MB output buffer, and an env of `PATH`, `HOME`, `PYTHONPATH=<plugin>/tools`, plus `UV_CACHE_DIR` and `UV_PYTHON_INSTALL_DIR` when set. Stdout (else stderr) is the tool result; a thrown error becomes an `isError` result.

`buildNeutralMcpCatalog` registers each plugin's tools as internal group `plugin-<name>` (lowercased, characters outside `[a-z0-9-]` mapped to `-`) with `source: "plugin"`, and adds the group name to `internalServerNames`. A name collision skips the group. `query/handler.mjs` copies the `source: "plugin"` groups into `pluginToolDefs`. In the default package mode `runPiEngineFresh` feeds all catalog groups to the bridge and empties `pluginToolDefs` so plugin tools are not registered twice. Exposed tool names follow AGENTS.md Gotcha 9. On that package path `buildPiHostServices` (`engine/pi-host-services.mjs`, `packageVisibleInternalTools`) hides any internal tool whose bare name matches a tool the host registers directly, and it applies this to `plugin-*` groups too, so a plugin script tool named, for example, `knowledge_search` is not exposed.

### Connectors

`parseConnectorsMd` reads the table under a `## Categories` heading (columns Category, Placeholder, Included Server, Type, Other Options). Rows whose type is not `mcp-http` or `mcp-stdio` are dropped. `buildPluginConnectorPrompt` resolves each row to `via MCP server (mcp__<server>__*)`, matching the included name against `ctx.mcpConfig` servers case-insensitively and falling back to the lowercased name. `buildConnectorPrompt` passes every cell through `sanitizeConnectorCell` (no newlines, pipes, backticks or control characters; 120-character cap, 200 for the access method) and renders the result as the `## Plugin Connectors` table. `runPiEngineFresh` passes it to `buildOrionSystemPrompt` as `connectorPrompt`. `computePiSystemPromptDigest` builds the same section so a connector change moves the `systemPromptDigest` in `computePiExecutionComponents`.

## Enable and disable

`plugin_toggle` calls `setPluginEnabled(name, enabled)`, which sets `enabled` and `updatedAt` and rewrites the registry, then runs `runAgentsReconcile({ cause: "plugin_change" })`.

- `buildNeutralMcpCatalog` re-runs discovery on every chat query. In a conversation with no cached Pi session, every contribution follows on the next query.
- In a conversation whose Pi session is cached, `runPiEngineCached` reuses the session only when the execution fingerprint matches. Plugin MCP server defs and script-tool groups feed `mcpSurfaceDigest`, and connectors feed `systemPromptDigest`, so a change to any of them forces a fresh session. Plugin skill dirs and the subagent catalog are not fingerprint inputs: a change that touches only skills or `agents/*.md` reaches that conversation only when its session is next built fresh.
- Agents follow when the reconcile rebuilds the staging dir. A disabled plugin's agents leave the dir; the `agents` table rows go through the reconcile in `agents/initLoader.mjs`, described in [agents-as-first-class-entities.md](agents-as-first-class-entities.md).
- An unknown name throws `Plugin "<name>" not found`, returned as `pluginResult` with `success: false`.

## Install, update, uninstall, verify

Every plugin Tauri command in `src-tauri/src/commands/plugins.rs` sends its sidecar command to an idle chat sidecar, or to `__system__` when none is idle (`plugin_sidecar_id`). The sidecar replies with one `pluginResult` event (`{ id, success, plugin? | plugins? | integrity?, syncError?, error? }`), which Rust matches to the waiting caller. On success, every mutating handler in `sdk-runner.mjs` emits the result first and then runs `runAgentsReconcile({ cause: "plugin_change" })`, so the Tauri command can return before the reconcile finishes. The reconcile runs only in the sidecar process that handled the command; Rust sends no `agents_reload` broadcast for plugin commands. Other sidecar processes keep their in-memory Pi agent catalog (`loadAgentCatalog` caches per directory list in `engine/pi-agent-loader.mjs`; the reconcile clears it with `clearAgentCache`) until they next reconcile.

| Sidecar command | Tauri command (timeout) | Sidecar function | Writes |
| --- | --- | --- | --- |
| `plugin_install` | `plugin_install_local` (60 s) | `installPlugin(sourcePath, {scope})` | Copy to `<ORION_PLUGINS_DIR>/<name>/`; registry entry with `integrityManifest` |
| `plugin_install_github` | `plugin_install_github` (120 s) | `installFromGithub(repo, {ref, scope})` | Temp clone, then as `installPlugin`; second registry write adds `source`, `gitCommitSha`, `verified` |
| `plugin_install_marketplace` | `plugin_install_marketplace` (120 s) | `syncMarketplace`, then `installFromMarketplace(marketplace, pluginDirName)` | Copy to `cache/<marketplace>/<name>/<version>/`; `.install-manifests/<name>@<marketplace>.json`; registry entry |
| `plugin_list_marketplace` | `plugin_list_marketplace` (120 s) | `syncMarketplaceIfStale`, then `listMarketplacePlugins` | `.manifest-index.json` in the clone (on sync) |
| `plugin_update` | `plugin_update` (60 s) | `updatePlugin(name, {confirmAdvance})` | Depends on source; see below |
| `plugin_uninstall` | `plugin_uninstall` (30 s) | `uninstallPlugin(name)` | Deletes `installPath`, then removes the entry |
| `plugin_verify` | `plugin_verify_integrity` (30 s) | `verifyIntegrity(name)` | Nothing; returns `{ valid, modified, missing, added }` |
| `plugin_toggle` | `plugin_toggle` (15 s) | `setPluginEnabled` | `enabled`, `updatedAt` |

`plugin_install` and `plugin_install_github` reject the install unless the command carries `allowUnverifiedSource: true`.

The git calls in install, update and marketplace sync use the synchronous `execSync` / `execFileSync`, so the sidecar process that handles the command does nothing else until they return (up to the 120 s clone timeout). When the command lands on an idle chat sidecar, that process cannot serve a query in the meantime.

### `installPlugin` (local path, and the second half of GitHub)

1. `validatePlugin(sourcePath)`; throw `Invalid plugin: ...` on failure.
2. `installPath = <ORION_PLUGINS_DIR>/<name>`; `mkdir` and recursive copy (an existing dir is copied over, not cleared).
3. Resolve a post-install command (manifest `postInstall`, else `detectPostInstall`: `npm install --production --ignore-scripts`, `uv pip install -r requirements.txt` or `uv pip install .`). Run it only if the consent handler approves; otherwise record `postInstallSkipped`. The sidecar handlers pass no handler, so the default `denyInstallConsent` applies (details in the trust doc). A failed command is logged and does not fail the install. `runPostInstall` uses a 120 s timeout and an env allowlist (`PATH`, `HOME`, `TMPDIR`, `UV_CACHE_DIR`, `UV_PYTHON_INSTALL_DIR`, `LANG`, `LC_ALL`).
4. Build the entry (`source:{type:'local'}`, `enabled: true`, `verified` from `deriveVerified`, `integrityManifest` from `generateIntegrityManifest`, `cliDependencies` when declared).
5. Replace any entry with the same name and write the registry.

`installFromGithub` validates `repo`, `ref` and any `pinSha`, resolves the default branch with `git ls-remote --symref` when no ref is given (falls back to `main` when the remote is unreachable or the output does not parse; throws when the `git` binary is missing), shallow-clones over https into `<tmpdir>/orion-plugin-<timestamp>` with `GIT_TERMINAL_PROMPT=0` and a 120 s timeout, pins the SHA, calls `installPlugin` on the temp dir, patches the registry, and always deletes the temp dir. A manifest-less GitHub plugin takes its name from that temp dir's basename. The clone errors it maps to messages are in `toGitCloneError`; pinning rules are in [plugin-trust-model.md](plugin-trust-model.md).

`installFromMarketplace` rejects a `pluginDirName` containing `/`, `\` or `..`, requires `<MARKETPLACES_DIR>/<marketplace>/<pluginDirName>` to exist, validates it, copies it into the cache, writes the integrity manifest file, records the clone's `git rev-parse HEAD` as `gitCommitSha` (left undefined if git fails), and writes a `verified: true` entry.

### Rust half of install and uninstall

After a successful install or a non-probe update, `install_plugin_cli_deps` installs each `cliDependencies` entry with `source: "catalog"` through `cli_tools::install_tool_inner`, tagged with the plugin name. Other sources are reported as `deferred`. Failures do not fail the install. The per-dep outcomes are attached to the returned entry as `cliDependencyResults`. `plugin_uninstall` calls `cli_tools::revoke_plugin_clis(name)` after the sidecar succeeds.

### `updatePlugin`

| `source.type` | Behaviour |
| --- | --- |
| `local` | `installPlugin(source.path, {scope})` again |
| `github` | `git ls-remote` the ref. Same SHA, unresolvable, or blocked: return the entry with `updateAvailable: false` (`blocked: true` for a blocked SHA). New SHA without `confirmAdvance`: return `{ updateAvailable: true, fromSha, toSha }` and install nothing. With `confirmAdvance`: `installFromGithub(repo, {ref, scope, pinSha: toSha})` |
| `marketplace` | `syncMarketplace(source.marketplace)`, then `installFromMarketplace(source.marketplace, source.dirName)` |

Rust skips the CLI-dependency step when the returned entry has `updateAvailable: true`.

No update path deletes the previous install. A reinstall copies over the existing dir without clearing it, and a marketplace or bundled version change writes a new `<version>/` dir and leaves the old one in the cache.

### Marketplace sync

`syncMarketplace(name)` looks the name up in `known_marketplaces.json` (unknown name throws `Unknown marketplace`). With no clone it runs `git clone --depth 1` (120 s). With a clone it deletes `.manifest-index.json` and runs `git pull --ff-only` (30 s); if the pull fails it clones into `<clone>.reclone` and swaps it in only when that clone succeeds. It then rebuilds `.manifest-index.json` (`buildManifestIndex`: name, dirName, description, version, author, keywords, and agent, skill and command counts per subdirectory that has `.claude-plugin/plugin.json` or a root `plugin.json`).

`syncMarketplaceIfStale(name, maxAgeMs = 15 min)` skips git when the index's `generatedAt` is younger than `maxAgeMs`. In `plugin_list_marketplace` a sync failure is caught: the listing is served from whatever clone exists and the error is returned as `syncError`. In `plugin_install_marketplace` a sync failure fails the install.

### Uninstall

`uninstallPlugin` deletes `installPath` first, then removes the entry and writes the registry. For a marketplace plugin only `cache/<marketplace>/<name>/<version>/` is deleted; the `.install-manifests` file stays. The reconcile then drops the plugin's agents. When `<orionDir>/plugins/` exists, `syncBundledPlugins` re-adds any bundled plugin missing from the registry on the next chat query, so an uninstalled bundled plugin comes back enabled; disabling it is what persists.

## Failure behaviour

| Failure | Effect |
| --- | --- |
| Registry missing or not JSON | Discovery returns `[]`; chat runs with no plugins |
| Discovery throws inside `buildNeutralMcpCatalog` | Logged as `[plugins] Failed to discover plugins`; the query continues with no plugins |
| One plugin invalid, blocked or tampered | That plugin is skipped; the others load |
| `CONNECTORS.md` parse error | Logged; the plugin loads with no connectors |
| `.mcp.json` not valid JSON | `validatePlugin` fails, so the whole plugin is skipped at discovery |
| `verifyPluginForLoad` throws | Logged as a warning; the plugin still loads |
| `tools/_registry.yaml` unparseable | Logged; that plugin has no script tools |
| `tools/_registry.yaml` empty, or a tool without `entry_point` | `loadPluginTools` throws; every plugin loses its script tools for that query |
| A registry entry with no `installPath` | `migrateRegistryToCache` throws, so `discoverPlugins` throws; the query runs with no plugins and the reconcile materializes no plugin agents |
| `wirePluginContributionsForPi` throws | Logged as non-fatal; the session runs with no plugin skills or connector prompt |
| Plugin agent materialization throws | Logged as non-fatal; the built-in and vault agent reconcile still runs |
| Sidecar handler throws | `pluginResult` with `success: false`; Rust returns an `Err` of the form `<prefix> failed: <message>`, with a per-command prefix such as `Plugin install` or `Integrity check` |

## Changing this safely

- A new contribution type needs both a discovery consumer and a decision for the background paths, which pass `installedPlugins: []` today.
- Keep the two MCP passes in step. A filter added to only one of them leaves a server trusted but not launched, or launched but not trusted.
- Plugin agents must stay namespaced. `namespacedAgentSlug` is what keeps a plugin agent from replacing a built-in or vault agent with the same slug.
- Never pass a plugin `skills/` root to Pi. Only the realpath-checked leaves from `collectPluginSkillDirs` are safe.
- Do not mutate `ctx.mcpConfig.mcpServers`; `collectPluginMcpServers` returns a new object and `mergePiMcpServers` spreads into a new one.
- Registry writers are the sidecar functions above. The frontend reads the file but must route writes through the Tauri commands.
- Tests: `tests/unit/sidecar/plugin-registry.spec.ts`, `tests/unit/sidecar/plugins/` (list it for the current set).

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/plugins/constants.mjs` | Paths, manifest location, reserved MCP server and command names |
| `src-tauri/sidecar/plugins/schemas.mjs` | Zod schemas for the manifest, connectors and registry entries |
| `src-tauri/sidecar/plugins/plugin-validator.mjs` | `validatePlugin` |
| `src-tauri/sidecar/plugins/plugin-loader.mjs` | `discoverPlugins`, bundled seed and sync, cache migration |
| `src-tauri/sidecar/plugins/plugin-registry.mjs` | Registry read and write, install, update, uninstall, enable, integrity |
| `src-tauri/sidecar/plugins/post-install.mjs` | Post-install detection and the env-stripped runner |
| `src-tauri/sidecar/plugins/marketplace-sync.mjs` | Marketplace clone, pull, index and listing |
| `src-tauri/sidecar/plugins/known_marketplaces.json` | Marketplace name to repo map |
| `src-tauri/sidecar/plugins/pi-contributions.mjs` | Skill leaves, MCP merge, connector prompt, agent materialization, staging dir |
| `src-tauri/sidecar/plugins/tool-loader.mjs` | Script-backed plugin tools |
| `src-tauri/sidecar/plugins/connector-resolver.mjs` | `CONNECTORS.md` parsing and the sanitized prompt |
| `src-tauri/sidecar/plugins/companion-skill-installer.mjs` | Vendored connector companion skills, run by the Rust `install_companion_skill` command (`src-tauri/src/commands/skill.rs`); not part of the plugin registry |
| `src-tauri/sidecar/query/neutral-mcp-catalog.mjs` | Per-query discovery, MCP trust pass, script-tool groups, `pluginSkillsDiscovered` |
| `src-tauri/sidecar/engine/pi-session-host.mjs` | `wirePluginContributionsForPi` call sites, `mergePiMcpServers`, agent dirs |
| `src-tauri/sidecar/sdk-runner.mjs` | `plugin_*` command handlers, `runAgentsReconcile` |
| `src-tauri/src/commands/plugins.rs` | Tauri plugin commands, CLI-dependency install and revoke |

## Related docs

- [plugin-trust-model.md](plugin-trust-model.md) — trust tiers, pins, consent, verify-on-load
- [marketplace-frontend.md](marketplace-frontend.md) — the Marketplace UI
- [sidecar-command-reference.md](sidecar-command-reference.md) — inbound command wire format
- [agents-as-first-class-entities.md](agents-as-first-class-entities.md) — agent layers and the `agents` table
- [agent-config-reference.md](agent-config-reference.md) — `config.yaml` keys
- [mcp-config-pipeline.md](mcp-config-pipeline.md) — non-plugin MCP config sources
- [builtin-mcp-servers.md](builtin-mcp-servers.md) — the built-in servers plugins cannot shadow, and the auto-trust set
- [hooks.md](hooks.md) — where sidecar hooks come from
