> Last verified against code: **2026-11-11**.

# Agent config.yaml reference

Every agent folder carries a `config.yaml`. This doc lists every key the loaders read, its type, how a bad value is handled, and what it changes at runtime on each surface: top-level chat, subagent dispatch, autopilot runs, the `agents` DB index and the UI. Read it before you author or edit an agent, or add a key. Folder layout, the three layers (built-in, plugin, vault), the DB index and the two loaders are in [agents-as-first-class-entities.md](agents-as-first-class-entities.md). Tool-name rules are in [skill-authoring.md](skill-authoring.md) and [tool-suite-standard.md](tool-suite-standard.md). The Studio editor that writes these files is in [studio.md](studio.md).

## Who reads config.yaml

| Reader | Code | Uses |
| --- | --- | --- |
| Shared parser | `parseConfigYaml` in `src-tauri/sidecar/agents/loader.mjs` | Every key below. Both sidecar loaders call it through `readAgentWorkspace`. |
| Subagent dispatch | `workspaceToAgentDef`, `getAgentDefForSubagent` in `src-tauri/sidecar/engine/pi-agent-loader.mjs`, then `runSubagent` in `src-tauri/sidecar/engine/pi-subagent-runner.mjs` | `name`, `description`, `tools`, `model`, `fallback_models`, `thinking`, `max_subagent_depth`, `visibility`, `type` (through the body). |
| Top-level chat binding | `resolveTopLevelAgentBody` in `agents/loader.mjs`, called from `src-tauri/sidecar/engine/pi-session-host.mjs` | The body only. `type` decides whether `SOUL.md` is included. |
| DB reconcile | `workspaceToDbRow` in `src-tauri/sidecar/agents/initLoader.mjs` | `name`, `description`, `avatar_emoji`, `provider`, `model`, `visibility`. |
| Rust CRUD | `sync_agent_db_row_from_config`, `config_yaml_string`, `merge_config_yaml` in `src-tauri/src/commands/agents.rs`; `validate_agent_config_tools` in `src-tauri/src/commands/tool_validation.rs` | Same DB columns, plus write-time `tools` validation. |
| Autopilot | `resolveAgent` in `src-tauri/sidecar/agents/resolver.mjs`, `dispatchAutopilotRun` in `src-tauri/sidecar/autopilot/dispatcher.mjs` | The DB row (`model`, `description`, `name`) and the `AGENTS.md` body. It does not parse `config.yaml`. |
| Build-time registry | `scripts/generate-agent-registry.mjs` writes `src/lib/agents/generated-agent-registry.ts` | Built-ins only: `name`, `description`, `tools`, `disallowedTools` / `disallowed_tools`, `visibility`. UI code imports `AGENT_REGISTRY` for display only: the `MentionAutocomplete` fallback when the runtime agent list is empty, the managed-agent list in `src/stores/resourceConfigStore.ts`, the tool list shown per row in `src/components/studio/AgentsTab.tsx`, and display names in `src/components/chat/ActivityStreamV3/utils/agent-display.ts`. List them with `rg -l generated-agent-registry src`. |

List the keys the shared parser reads:

```bash
rg -o --no-filename "data\.[A-Za-z_]+" src-tauri/sidecar/agents/loader.mjs
```

## How a value is parsed

`parseConfigYaml` reads the file with the `yaml` package and coerces each key with one of these helpers (all in `agents/loader.mjs`). A value that fails coercion becomes `null`, which every consumer treats as "unset". No key raises an error.

| Helper | Accepts | Becomes `null` when |
| --- | --- | --- |
| `asTrimmedString` | A YAML string, trimmed | Not a string (a YAML number, boolean, list or map), or empty after trimming |
| `asStringArray` | A YAML list (each item `String()`-ed and trimmed) or a comma-separated string | Missing, not a list or string, a blank string, or a list whose items are all empty (so `tools: []` is `null`). A non-blank string of separators only, such as `","`, becomes an empty list, not `null`. |
| `asBoolean` | A YAML boolean, or the strings `true` / `false` (any case) | Anything else |
| `asInteger` | Anything `parseInt(String(v), 10)` reads | `parseInt` returns `NaN` |
| `asThinking` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh` (lowercased) | Any other value |
| `asVisibility` | `chat`, `subagent`, `both` (lowercased) | Any other value |
| `asAgentType` | `persona`, `utility` (lowercased) | Any other value |

String keys must be YAML strings. `version: 1.1` is a YAML number and is dropped; write `version: "1.1"`. The same applies to `name` and `description`, and there the agent disappears (next section).

Keys with a two-word name accept snake_case and camelCase. When both spellings are present, snake_case wins (`data.avatar_emoji ?? data.avatarEmoji`). Unknown keys are ignored by the sidecar. The Rust DB sync (`sync_agent_db_row_from_config`) reads only the snake_case `avatar_emoji`, so a camelCase `avatarEmoji` reaches the DB only at the next sidecar reconcile. Prefer snake_case.

A legacy single-file agent (`<dir>/<slug>.md` with YAML frontmatter, no folder) is still read by the dispatch loader through `parseLegacyAgentFile` in `engine/pi-agent-loader.mjs`. That parser reads camelCase keys only (`fallbackModels`, `defaultReads`, `maxSubagentDepth`, `defaultProgress`), falls back to the file name when `name` is missing, and does not require `description`. `resolveAgentLayered` scans folders only, so a legacy file is dispatchable but never bound top-level and never indexed in the DB. A folder wins over a legacy file with the same slug in the same directory.

## Validity: the two required keys

`name` and `description` must both be non-empty strings. When either is missing, empty or not a string, or the file is unreadable or not valid YAML, `parseConfigYaml` returns `null` and `readAgentWorkspace` returns `null`. The folder is then skipped silently by every sidecar scan. If a lower layer has a valid folder with the same slug (an invalid vault override of a built-in, for example), that lower folder is used instead, with no warning. If no layer has a valid folder for the slug:

- it is absent from subagent dispatch, `agents_list` and `agent_info`;
- a conversation bound to its slug falls back to the default system prompt (`agentBindResult` with `resolved: false` from `pi-session-host.mjs`);
- the reconcile in `initLoader` treats the slug as gone and deletes its DB row (or soft-archives it when task runs or autopilots still reference it).

`scripts/generate-agent-registry.mjs` is looser: it requires only `name`, and uses the slug when `description` is missing. A built-in with no description therefore appears in the build-time registry but not at runtime.

## Field reference

"Subagent" means the agent is the target of `spawn_subagent`. "Top-level" means a chat conversation bound to the agent slug.

### Identity and display

| Key | Type | Default | Runtime effect |
| --- | --- | --- | --- |
| `name` | string, required | none | Display name. Written to `agents.name`. It is also the name the dispatch catalog advertises; see "Name versus slug" below. |
| `description` | string, required | none | Written to `agents.description`. In the dispatch catalog `parseDescription` cuts it at `Examples:`, joins the lines and truncates to 200 characters; the `spawn_subagent` tool description shows its first line cut to 60 characters. An autopilot run with an empty prompt uses it as the prompt (`buildDispatchPrompt`). |
| `avatar_emoji` / `avatarEmoji` | string | `null` | Written to `agents.avatar_emoji` for the UI. Quote emoji values. |
| `color` | string | `null` | Carried on the dispatch `AgentDef` and returned by `agent_info`. No sidecar or Rust code reads it after that. |
| `type` | `persona` or `utility` | `null` (unset) | `utility` removes `SOUL.md`: `readAgentWorkspace` sets `soul` to `null` and logs `[agents] "<slug>" is type:utility but has a SOUL.md — ignoring it`, and `assembleAgentBody` never appends `## Voice` for a utility. `persona` and unset behave the same. |
| `vibe`, `role`, `born`, `version`, `home` | string | `null` | Parsed onto the config object. No sidecar or Rust code reads them after parsing. |
| `connectors` | list or comma string | `null` | Parsed onto the config object. No sidecar or Rust code reads it after parsing; `connectors: []` parses to `null`. |

### Where the agent appears

| Key | Type | Default | Runtime effect |
| --- | --- | --- | --- |
| `visibility` | `chat`, `subagent`, `both` | Resolved by `resolveVisibility` in `src-tauri/sidecar/agents/visibility.mjs` | `chat`: chat picker only. `subagent`: dispatch only. `both`: both. Unset or invalid: a built-in slug in `CHAT_ALLOWLIST` gets `both`, any other built-in gets `subagent`, a plugin or vault agent gets `both`. The resolved value is written to `agents.visibility`, which the chat agent picker (`MentionAutocomplete`) and the task assignee menus filter with `isPickableVisibility` (`src/lib/agents/visibility.ts`). Write the value in lowercase: the Node parser lowercases it, but `sync_agent_db_row_from_config` matches `chat` and `subagent` exactly and writes `both` for anything else, so a mixed-case value lands in the DB as `both` until the next reconcile. `loadAgentCatalog` drops non-dispatchable agents from the catalog, and `runSubagent` rejects a chat-only slug with `AgentNotDispatchableError`. Visibility does not gate top-level binding: `resolveTopLevelAgentBody` binds any valid slug, whatever its visibility or archive state, so `subagent` only hides the agent from the pickers. The full policy is in [agents-as-first-class-entities.md](agents-as-first-class-entities.md). |

### Model selection

| Key | Type | Default | Runtime effect |
| --- | --- | --- | --- |
| `model` | string | `null` (inherit) | **Subagent:** the primary model, unless the caller passes `modelOverride`; when unset, the parent route `<provider>/<modelId>` is used. `parseModelString` splits on the first `/`: `anthropic/claude-x` gives provider `anthropic`; a value without `/` takes the provider of the parent route, or `openrouter` when there is no route. The runner builds the child route directly and does not call `routeModel`, so a bare `claude-*` id does not resolve to `orion-anthropic` here; write `<provider>/<id>`. `assertPiProviderAllowed` (`engine/pi-provider-containment.mjs`) rejects the `openai-codex` provider when `ORION_CONTAIN_CODEX=1` and `ORION_CODEX_LIVE_SMOKE` is not `1`; that attempt fails and no fallback is tried. **Autopilot:** a `model` passed to `dispatchAutopilotRun` wins; otherwise `agents.model`; when that is empty, the static `BACKGROUND_MODEL_DEFAULTS.cron_default_model` from `src-tauri/sidecar/config/constants.mjs` (`getEffectiveModel` in `autopilot/dispatcher.mjs`). That fallback is the constant, not the user's cron default preference. The chosen id goes through `routeModel`. **Top-level chat:** not read; the user's selected model applies. |
| `fallback_models` / `fallbackModels` | list or comma string | `null` | **Subagent only.** `buildModelCandidates` builds `[primary, ...fallback_models]`, trimmed and de-duplicated. At most `maxAttempts` candidates run (default 3, `runSubagent`). The runner moves to the next candidate only when `isRetryableModelFailure` accepts the error. |
| `provider` | string | `null` | Written to `agents.provider` only. When unset the column gets the legacy string `claude_sdk` (both `workspaceToDbRow` and `sync_agent_db_row_from_config`). No run path reads it to choose a model or transport. |
| `thinking` | thinking level | `null` | **Subagent only.** When set it replaces the effort-derived level (`resolveThinkingLevel` in `pi-subagent-runner.mjs`); when unset `mapEffortToThinking(effort)` applies. |

### Tools

| Key | Type | Default | Runtime effect |
| --- | --- | --- | --- |
| `tools` | list or comma string | `null` (all tools) | **Subagent only.** See "How `tools` resolves" below. Top-level chat and autopilot runs ignore it. |

### Subagent run options

| Key | Type | Default | Runtime effect |
| --- | --- | --- | --- |
| `max_subagent_depth` / `maxSubagentDepth` | integer | `DEFAULT_MAX_SUBAGENT_DEPTH` (2) in `pi-subagent-runner.mjs` | `checkSubagentDepth` blocks the spawn when the current call tree is already at this depth and returns `Subagent depth limit reached (<depth>/<max>)`. `0` blocks every spawn of the agent. A negative value falls back to the default. |
| `output` | string | `null` | Carried on the `AgentDef` and returned by `agent_info`. `runSubagent` does not read it. |
| `default_reads` / `defaultReads` | list or comma string | `null` | Same as `output`: carried and returned by `agent_info`, not read by the runner. |
| `default_progress` / `defaultProgress` | boolean | `null` | Same as `output`. |

### Keys the sidecar does not read

`disallowedTools` / `disallowed_tools` is read only by `scripts/generate-agent-registry.mjs` into the build-time registry. No runtime path enforces it. Archive state is not a `config.yaml` key; it is the `agents.is_archived` DB column set by `archive_agent`.

## How `tools` resolves

`resolveAgentTools` in `src-tauri/sidecar/engine/resolve-agent-tools.mjs` matches the declared names against what the child session actually has.

1. `tools` absent or `null`: the agent is unrestricted and gets every tool the parent passes down. `tools: []` parses to `null` (see `asStringArray`), so an empty YAML list also grants every tool. A string value is split on commas only: `tools: Read Grep` is one token, `Read Grep`, which matches nothing.
2. Each entry is normalised: surrounding brackets, quotes, commas and braces are trimmed, and a trailing `(...)` qualifier is removed, so `Bash(git *)` becomes `Bash`. The qualifier does not narrow the grant.
3. Entries that are empty, `[]`, `-`, start with `skill:` or `<`, or end with `:` are skipped. `skill:<name>` entries therefore grant nothing at dispatch time. Skills reach the child by another route: `runSingleAttempt` passes the parent's `skillsPaths` to every child session, whatever `tools` says.
4. On the Pi engine, PascalCase aliases map through `CLAUDE_TO_PI_TOOLS` (`Read` to `read`, `Glob` to `find`, `Task` and `Agent` to `spawn_subagent`, and so on). An `mcp__server__tool` name matches by its last segment, and matching is also tried in lowercase.
5. The filter runs twice in `runSingleAttempt`: once over the base coding tools (after the capability gates remove `bash` when code execution is disabled and `write` / `edit` when file editing is read-only), and once over the parent's custom tools (after `filterChildSafeTools`). A list that names only `Read` therefore leaves the child with no MCP tools.
6. A restrictive list that matches nothing yields an empty tool set for that group, not the full set. For the base coding tools the runner logs `tools filter matched no base coding tools ... instead of granting the full toolset`; the custom-tool pass passes no logger, so an empty custom set is silent.

The tool filter decides which tools exist in the child. Whether each call is allowed is decided by the run policy the child inherits; see [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md).

**Write-time validation.** `create_agent` and `update_agent` run `validate_agent_config_tools` on the YAML they are about to write. A name absent from `src/lib/generated/cross-engine-tools.json` fails the write. A prefixed internal name (`mcp__orion__*`, `mcp__canvas__*`, `mcp__orion-tools__*`) and the removed names `recall` and `remember_memory` also fail. A name marked `piProxyOnly` in the manifest produces a warning on stderr, not an error. The validator splits a comma-less string on whitespace, so `tools: Read Grep` passes validation as two names while the runtime treats it as one unmatched token; write a YAML list. Built-in agents under `prompts/agents/` are not written through this path, so the validation does not cover them.

## Name versus slug

The slug is the folder name. Dispatch resolves by slug: `getAgentDefForSubagent` strips a trailing `.md`, rejects names containing `/`, `\` or `..`, and looks for `<dir>/<slug>/AGENTS.md` (then a legacy `<dir>/<slug>.md`) in the extra dirs from last to first, then the built-in dir.

The discovery surfaces print `name`, not the slug: `loadAgentCatalog` keys its map by `name`, `agents_list` returns `name`, and the `spawn_subagent` description lists `name: <description>`. A model that copies a display name such as `Second Brain` into `agentName` gets `Unknown agent`. In single mode, `spawn_subagent` without `agentName` runs the `general` slug. Two agents with the same `name` collapse to one catalog entry; the one scanned later wins, and the extra dirs (plugin staging, then vault) are scanned after the built-in dir.

## What a subagent receives

`runSubagent` builds the child from the dispatch `AgentDef`:

1. Body: `AGENTS.md` only (`assembleAgentBody({ isSubagent: true })`), passed through `stripClaudePatterns`. A `systemPrompt` argument on `spawn_subagent` replaces it.
2. The guardrails floor from `loadGuardrails` is prepended when `options.agentsDir` is set.
3. Gates, in order: unknown slug, archived (`AgentArchivedError`), not dispatchable (`AgentNotDispatchableError`), depth limit, no model candidate. Each returns an error result and emits `subagentStart` plus `subagentComplete`.
4. Model candidates from `model` and `fallback_models`, thinking from `thinking`, tools from `tools`, as described above.

A top-level bound conversation receives only the body from `resolveTopLevelAgentBody`: `AGENTS.md`, then `## Voice` with `SOUL.md` unless `type: utility`, then `## Memory` with `MEMORY.md`. No other `config.yaml` key changes a top-level chat turn.

## Built-in agents

```bash
ls prompts/agents
cat prompts/agents/*/config.yaml
```

The shipped configs use `name`, `description`, `tools`, `thinking`, `color`, `visibility`, `type`, and on `zoe` also `role`, `vibe`, `version`, `avatar_emoji`, `home`, `connectors`. Two of them combine settings in ways this reference explains:

- `generative-expression` sets `type: utility` and ships a `SOUL.md`. The loader drops that `SOUL.md` and logs the utility warning on each scan.
- `zoe` lists `skill:media-generation` and `skill:content-writer` under `tools`. Those entries are skipped at dispatch (step 3 of the tool resolution); they grant no tool.

## Changing config.yaml safely

- **Vault agents** are edited through `update_agent`. `patch.content` merges known keys into the existing file and keeps every other key; `patch.config_yaml` writes the raw text after checking it parses as a mapping with non-empty `name` and `description`. Both run the tool validation, then `sync_agent_db_row_from_config` updates the DB row, then Rust emits `orion://agents/reloaded` to the webview and broadcasts `agents_reload` to the sidecars already in the registry (`trigger_agents_reload`; it spawns none). The sidecar handles `agents_reload` by re-running the reconcile, which also clears the archive cache and the dispatch catalog cache (`runAgentsReconcile` in `sdk-runner.mjs`).
- **Built-in agents** are read-only through IPC: `update_agent` refuses a disk change when `source_path` is under `prompts/agents/`. To change one for a user, create a vault agent with the same slug; it replaces the built-in wholesale.
- **Studio copy and customize** (`duplicateAgentToVault`, `customizeBuiltinInVault` in `src/lib/studio/agentEdit.ts`) rebuild the config through `configToPatch`, which copies only the `AgentContentPatch` keys and only list-valued `tools`. `type`, `vibe`, `role`, `born`, `version`, `connectors` and `home` are not copied, camelCase spellings (`avatarEmoji`, `fallbackModels`, `defaultReads`, `maxSubagentDepth` and so on) are not copied, and a comma-string `tools` value is not copied either. The copy is a vault agent, so an unset `visibility` resolves to `both` on it, not to the built-in default.
- **After editing a built-in `config.yaml`**, regenerate the registry with `npm run generate:agents`. `npm run lint:prompts`, which CI runs in `.github/workflows/test.yml`, includes `generate:agents:check` through `check:generated` and fails when the registry is stale.
- **Adding a key**: parse it in `parseConfigYaml`, add it to `workspaceToAgentDef` if dispatch needs it, add it to both `workspaceToDbRow` and `sync_agent_db_row_from_config` if the UI needs it, and to `AgentContentPatch` (Rust and `src/lib/ipc/agents.ts`) plus `configToPatch` if the structured editor must write or copy it. A key parsed only in `parseConfigYaml` reaches nothing.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/agents/loader.mjs` | `parseConfigYaml`, the coercion helpers, `readAgentWorkspace`, `assembleAgentBody`, `resolveTopLevelAgentBody` |
| `src-tauri/sidecar/engine/pi-agent-loader.mjs` | `AgentDef`, `loadAgentCatalog`, `getAgentDefForSubagent`, legacy single-file parsing |
| `src-tauri/sidecar/engine/pi-subagent-runner.mjs` | Use of `model`, `fallback_models`, `thinking`, `tools`, `max_subagent_depth` at dispatch |
| `src-tauri/sidecar/engine/resolve-agent-tools.mjs` | `resolveAgentTools`, `CLAUDE_TO_PI_TOOLS` |
| `src-tauri/sidecar/agents/visibility.mjs` | `resolveVisibility`, `CHAT_ALLOWLIST`, `isDispatchable`, `isPickable` |
| `src-tauri/sidecar/agents/initLoader.mjs` | `workspaceToDbRow` and the DB reconcile |
| `src-tauri/sidecar/agents/resolver.mjs` | DB-backed agent lookup for autopilot runs |
| `src-tauri/src/commands/agents.rs` | `create_agent`, `update_agent`, YAML write and merge, DB row sync |
| `src-tauri/src/commands/tool_validation.rs` | `validate_agent_config_tools` |
| `scripts/generate-agent-registry.mjs` | Build-time registry of built-in agents |
| `src/lib/studio/agentEdit.ts` | Studio config read, write, copy and customize |
| `prompts/agents/` | Built-in agent folders |

## Related docs

- [agents-as-first-class-entities.md](agents-as-first-class-entities.md): folder layout, layers, loaders, DB index, agent memory
- [skill-authoring.md](skill-authoring.md): the bare tool-name rule
- [tool-suite-standard.md](tool-suite-standard.md): the tool inventory
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): per-call permission decisions inside a subagent
- [task-runs.md](task-runs.md): autopilot runs that use an agent's DB row
- [plugins-runtime.md](plugins-runtime.md): plugin-contributed agents
- [studio.md](studio.md): the agent editor UI
- [cron-engine-routing.md](cron-engine-routing.md): cron model preferences and Pi routing for scheduled runs
