> Last verified against code: **2026-11-11**.

# Agents as First-Class Entities

Orion agents are folders on disk. The `agents` SQLite table is an index derived from those folders, plus a few runtime-only columns. This doc covers the folder layout, the three layers, the two loaders that read them, the derived table, what top-level chat and subagent dispatch each receive, and the agent memory surfaces.

## Folder-per-agent layout (D1)

```
<dir>/<slug>/
  AGENTS.md       # required: system prompt body
  config.yaml     # required: typed config (needs non-empty name + description)
  SOUL.md         # optional: persona/voice, top-level chat only, ignored for type: utility
  MEMORY.md       # optional: static seed memory, top-level chat only (D8 surface A)
```

`readAgentWorkspace` in `src-tauri/sidecar/agents/loader.mjs` reads one folder. It returns `null` (the folder is skipped) when `AGENTS.md` is missing or `config.yaml` is missing, malformed, or lacks `name` / `description`.

### `config.yaml` fields

Parsed by `parseConfigYaml` in `agents/loader.mjs`. `name` and `description` are required; every other key is optional. Two keys shape this doc's contracts: `visibility` (see "Agent visibility model") and `type` (a `utility` agent never loads `SOUL.md`). Tool names in `tools` are bare (see the bare-tool-name rule in [skill-authoring.md](skill-authoring.md)). Every key, with its type, default, coercion and runtime effect on each surface, is in [agent-config-reference.md](agent-config-reference.md).

## Three layers, wholesale replacement (D3/D4)

| Layer | Path | Mutability |
| --- | --- | --- |
| Built-in | `prompts/agents/<slug>/` | Read-only at runtime; ships with the app. `ls prompts/agents` lists them. |
| Plugin | Staging dir `pluginAgentsStagingDir(ORION_APP_DATA_DIR)`, filled by `materializePluginAgents` in `plugins/pi-contributions.mjs`; slugs are `<pluginId>__<slug>` | Rewritten on every reconcile from the enabled plugin set. |
| User | `<vault>/agents/<slug>/` (top level, not under `.orion/`) | User-editable; travels with the vault. |

Precedence is built-in, then plugin, then user: a higher layer **replaces** a lower one for the same slug. Files are never merged across layers (D4). `resolveAgentLayered({builtinDir, pluginDir, vaultDir})` in `agents/loader.mjs` implements this.

To customize a built-in, create a vault folder with the same slug. Rust rejects content edits and deletes on built-ins.

## Two loaders

Both loaders parse folders with the same `readAgentWorkspace` / `assembleAgentBody` from `agents/loader.mjs`. They differ in layering and caching.

| Loader | Used by | Behaviour |
| --- | --- | --- |
| `resolveAgentLayered` / `resolveTopLevelAgentBody` (`agents/loader.mjs`) | DB reconcile (`agents/initLoader.mjs`); top-level chat body when a conversation is bound to an agent (`engine/pi-session-host.mjs`, `options.agentSlug`) | Full three-layer scan on every call. No cache. |
| `engine/pi-agent-loader.mjs` | Subagent dispatch (`getAgentDefForSubagent`, called from `engine/pi-subagent-runner.mjs`); the `agents_list` and `agent_info` Pi tools and the `spawn_subagent` compact list (`engine/pi-tools.mjs`); the catalog in `engine/pi-session-host.mjs` and `engine/pi-host-services.mjs` | Built-in dir plus the extra dirs the caller passes (plugin staging and vault), last dir wins. Also reads a legacy single-file `<slug>.md` when no folder exists. `loadAgentCatalog` keeps a module-level `_catalogCache`, keyed by the dir list and deduplicated by display name, filtered to dispatchable and non-archived agents. `clearAgentCache()` empties it. |

`agents/resolver.mjs` (`resolveAgent`, `resolveAgentById`) is a third reader used by `autopilot/runner.mjs` and `autopilot/dispatcher.mjs`: it joins the DB row (runtime columns) with the folder's `AGENTS.md`.

## What each surface receives (D9)

**Top-level chat.** When a conversation is bound to an agent, `resolveTopLevelAgentBody` returns `AGENTS.md` plus `SOUL.md` under `## Voice` plus `MEMORY.md` under `## Memory` (`assembleAgentBody({isSubagent:false})`). `buildOrionSystemPrompt` in `engine/pi-system-prompt.mjs` then **swaps** identity: the Orion persona (`personality`) is dropped and the agent body takes its place, while the tools layer (`systemToolsProse`, from `loadToolsDoc`) stays. An empty or whitespace body falls back to the full Orion persona.

**D9 invariant: subagent body = `AGENTS.md` only.** When an agent is dispatched as a subagent (`spawn_subagent` -> `runSubagent` in `engine/pi-subagent-runner.mjs`), `getAgentDefForSubagent` builds the body with `assembleAgentBody({isSubagent:true})`, which returns `AGENTS.md` alone. `SOUL.md` and `MEMORY.md` are dropped because a persona and seed memory pollute a delegated helper. The runner prepends the guardrails floor (`loadGuardrails`, the `scope: floor` file `prompts/system/00-guardrails.md`) and nothing else from the top-level tools layer. Keep it that way: a subagent inherits its operator's tool access at dispatch, so do not inject the full `layer: tools` docs (`loadToolsDoc`) or the runtime tool sections of `buildOrionSystemPrompt` into subagent prompts.

**Discovery tools follow D9 too.** Any tool whose result flows into another model's context must resolve agents through `getAgentDefForSubagent`, never `getAgentDef`. `agent_info` in `engine/pi-tools.mjs` does this, so a vault agent's `SOUL.md` and `MEMORY.md` never reach another model through discovery.

**Dispatch gates.** `runSubagent` refuses an archived agent (`AgentArchivedError`, via `agents/archive-cache.mjs`) and a chat-only agent (`AgentNotDispatchableError`, via `resolveVisibility` + `isDispatchable`). Autopilot dispatch resolves agents through `agents/resolver.mjs` and does not run the visibility check.

**No in-prompt agent roster.** Agent discovery is the live tools' job (`agents_list`, `spawn_subagent`). No system prompt carries a list of agent names; a roster change needs no prompt edit.

## Agent visibility model

`visibility` (`chat | subagent | both`) decides where an agent appears: the chat picker (`chat`, `both`) or subagent dispatch (`subagent`, `both`). It is a `config.yaml` field projected into the DB as a **derived** column; it is re-derived on every reconcile, unlike the runtime-only columns.

- **Resolver** (`src-tauri/sidecar/agents/visibility.mjs`, `resolveVisibility`): an explicit valid value wins; otherwise built-in slugs in `CHAT_ALLOWLIST` default to `both`, other built-ins to `subagent`, and plugin and vault agents to `both`. Every shipped built-in sets `visibility` explicitly, so the allowlist default applies only to a built-in that omits the key.
- **Helpers:** `isDispatchable(v)` (`subagent|both`) and `isPickable(v)` (`chat|both`). The frontend mirror is `src/lib/agents/visibility.ts` (`isPickableVisibility`, `isDispatchableVisibility`).
- **Where it is applied:** `loadAgentCatalog` filters to dispatchable agents; `agents_list` filters again (`filterDispatchableAgents`); `runSubagent` rejects a chat-only slug passed verbatim.
- **Column:** migration 0052 adds `agents.visibility TEXT NOT NULL DEFAULT 'both'`. `list_agents_query` and `get_agent` in `src-tauri/src/commands/agents.rs` return an empty result (not an error) on a DB that lacks the table or the column.

## The `agents` table is a derived index (D7)

The folders are the source of truth. The table caches parsed config for the UI and holds runtime-only state.

| Column group | Written by | Survives reconcile? |
| --- | --- | --- |
| `name`, `description`, `avatar_emoji`, `source_path` (folder path), `provider`, `model`, `visibility` | `initLoader` from `config.yaml`; Rust `sync_agent_db_row_from_config` after a create or config edit | No, re-derived every reconcile. `provider` falls back to the legacy string `claude_sdk` when `config.yaml` has none. |
| `is_archived`, `custom_env`, `custom_args`, `mcp_config`, `max_concurrent_runs` | Rust `apply_runtime_patch_to_db` (`update_agent` with `patch.runtime`, `archive_agent`) | Yes. The upsert's `ON CONFLICT(id) DO UPDATE SET` does not touch them. |

Primary key is `id = "agent_<slug>"`.

**Reconcile** (`initLoader` in `agents/initLoader.mjs`, wrapped by `runAgentsReconcile` in `sdk-runner.mjs`) runs in one SQLite transaction:

1. `resolveAgentLayered` over built-in, plugin staging and vault dirs.
2. Upsert one row per workspace.
3. A slug in the DB but no longer on disk is deleted, or soft-archived (`is_archived = 1`) when `para_task_runs` or `autopilots` rows still reference it. If the scan returns zero workspaces while the DB has rows, the delete phase is skipped.

`scanAgentDir` throws on a real `readdir` failure so a transient error aborts the reconcile instead of deleting every row.

**Reconcile triggers** (each reaches the sidecar as the `agents_reload` stdin command, or runs in-process):

| Trigger | Source |
| --- | --- |
| Boot | `sdk-runner.mjs` `main()` calls `runAgentsReconcile({cause:'boot'})` |
| Sign-in / sign-out | `trigger_agents_reload_for_auth` in `src-tauri/src/commands/auth.rs` |
| Vault activation | `src-tauri/src/commands/vault.rs` sends `agents_reload` with `new_db_path`; the sidecar adopts that DB path |
| Agent CRUD | `trigger_agents_reload` in `src-tauri/src/commands/agents.rs` |
| Plugin change | `runAgentsReconcile({cause:'plugin_change'})` in the `plugin_install`, `plugin_install_github`, `plugin_install_marketplace`, `plugin_update`, `plugin_toggle` and `plugin_uninstall` commands in `sdk-runner.mjs` |

Before reconciling, `runAgentsReconcile` clears the archive cache (`invalidateAll` in `agents/archive-cache.mjs`, 5 s TTL otherwise) and the Pi catalog cache (`clearAgentCache`). On `agents_reload` the sidecar first runs the vault runtime migration (below).

**What Rust CRUD writes** (`src-tauri/src/commands/agents.rs`):

| Command | Disk | DB |
| --- | --- | --- |
| `create_agent` | Writes `<vault>/agents/<slug>/{config.yaml, AGENTS.md, SOUL.md?, MEMORY.md?}` | Syncs the row from the new `config.yaml`; applies `runtime` if given |
| `update_agent` `patch.content` | Merges into `config.yaml` | Re-syncs derived columns |
| `update_agent` `patch.config_yaml` | Writes the raw YAML verbatim (must parse as a mapping with `name` + `description`); wins over `content` | Re-syncs derived columns |
| `update_agent` `patch.agents_md` / `soul_md` / `memory_md` | Writes the file; an empty string deletes `SOUL.md` / `MEMORY.md` | None |
| `update_agent` `patch.runtime` | None | Runtime-only columns |
| `archive_agent` | None | `is_archived` only |
| `delete_agent` | Removes the vault folder | Deletes the row; re-syncs the built-in row when the slug shadowed a built-in |

Disk-touching patches and deletes are rejected for built-ins. Every successful mutation calls `trigger_agents_reload`, which emits `orion://agents/reloaded` from Rust (`{cause:'crud', viaRust:true}`) and broadcasts `agents_reload` to live sidecars.

`orion agent sync <slug>` and `orion agent list` (`src-tauri/sidecar/cli/commands/agent.mjs`) let an agent-authoring skill index a folder it just wrote without waiting for a reconcile; `sync` derives the row with `readAgentWorkspace` + `workspaceToDbRow` and runs the same upsert SQL as the `initLoader` reconcile, so the next reconcile writes an identical row.

### Rules for code that reads agents

- Archive state, custom env/args and MCP config: read the DB (`list_agents` / `get_agent`, or `agents/resolver.mjs` in the sidecar).
- Prompt body and any `config.yaml` field: read the folder through one of the two loaders.
- Name, slug and avatar for synchronous UI on cold load: `src/lib/agents/generated-agent-registry.ts`, generated from `prompts/agents/*/config.yaml` by `npm run generate:agents` (built-ins only; never hand-edit).
- New UI pickers use `useAgents()` (`src/hooks/useAgents.ts`): it calls `list_agents` (which always excludes archived rows), caches for 5 s, and refetches on `orion://agents/reloaded`.
- A new agent field: decide its owner first. A `config.yaml` field goes through `parseConfigYaml` and, if the UI needs it, the DB row mapping in both `initLoader.workspaceToDbRow` and Rust `sync_agent_db_row_from_config`. A runtime-only field goes straight into the table and the runtime patch.

## IPC events for agents

| Direction | Name | Notes |
| --- | --- | --- |
| Rust -> sidecar | `agents_reload` | Raw JSON line `{type, new_vault_root?, new_db_path?}`. Runs the vault migration, then `runAgentsReconcile`. |
| Sidecar -> Rust -> window | `agentsReloaded` -> `orion://agents/reloaded` | Payload `{cause, scanned, inserted, replaced, deleted, total, errors?, error?}` (`SidecarEvent::AgentsReloaded` in `src-tauri/src/sidecar/events.rs`). Emitted after every reconcile, including no-ops and failures. Rust CRUD also emits this window event directly. |
| Sidecar -> Rust -> window | `agentMigrationComplete` -> `orion://agents/migrated` | Emitted when the vault migration moved files or failed. No frontend listener. |

Adding an agent event follows the six-site rule under **Add IPC Event Type** in [AGENTS.md](../../AGENTS.md); event naming follows `sdk-ipc-naming-convention.md`.

## Migrations from the flat layout

- **Bundled, build time:** `scripts/migrate-bundled-agents.mjs` (`npm run migrate:agents`, first step of `prebuild`; `migrate:agents:dry` previews) converts any `prompts/agents/*.md` into folders and archives originals under `prompts/agents/.legacy/`. Every bundled agent is already a folder, so it is a no-op today.
- **Vault, runtime:** `runMigration` in `src-tauri/sidecar/agents/runtime-migration.mjs` moves `<vault>/.orion/agents/*.md` into `<vault>/agents/<slug>/`. It backs up to `<vault>/.orion/agents/.backup-<ISO>/`, archives originals to `.archived-pre-migration/<ISO>/`, and writes a `.migrated` marker. It runs at boot and on every `agents_reload`. `ORION_AGENT_MIGRATION_DRY_RUN=1` previews; `ORION_AGENT_MIGRATION_DISABLED=1` skips it. Rollback: move the backup files back to `<vault>/.orion/agents/`, delete `<vault>/agents/<slug>/` and the `.migrated` marker.

## D8 — two distinct memory surfaces (static seed vs accumulating store)

An agent's memory is two separate surfaces. They differ in author, path, cap and lifecycle; do not conflate them.

| Surface | Path | Author | Cap | Lifecycle |
| --- | --- | --- | --- | --- |
| **(A) Static seed** | `<dir>/<slug>/MEMORY.md` in the agent folder (any layer) | Hand-authored | None (`safeReadText` reads the whole file) | Edited like any agent file; a higher layer replaces it with the rest of the folder (D4). Never written at runtime. |
| **(B) Accumulating store** | `<vaultRoot>/.orion/agent-memory/<slug>/MEMORY.md`; slug `orion` (`DEFAULT_AGENT_MEMORY_SLUG`) when no agent is bound | The model, through the `remember` tool on the `orion` MCP server (`memory/tools.mjs`), written in-process by `appendAgentMemory` (only `kind: "fact"`; `kind: "episode"` goes to the dated journal through `appendJournalEntry` instead, see [memory-runtime.md](memory-runtime.md)) | `AUTO_MEMORY_MAX_LINES` (200) and `AUTO_MEMORY_MAX_BYTES` (50 KB) in `agents/agent-memory.mjs`, enforced at the write site; the oldest entries are trimmed behind a visible marker | Append-only, provenance-stamped markdown in the vault. The Rust memory indexer (`src-tauri/src/memory/indexer.rs`) indexes it into `memory_chunks` with `source = 'agent-memory'`, so `knowledge_search` finds it. |

Both surfaces reach **top-level chat only** and are dropped from subagent dispatch (D9): (A) through `resolveTopLevelAgentBody`, (B) through `buildAgentMemorySection` (`agents/agent-memory.mjs`), both called from `engine/pi-session-host.mjs`.

The old `<vault>/.orion/agent-states/<slug>.md` file is not a memory surface. Recent agent activity comes from the `para_task_runs` table (`hooks/para-context-hook.mjs`, `hooks/context/memory-recall.mjs`). `ensure_vault_dirs` in `src-tauri/src/commands/vault.rs` still creates the empty `.orion/agent-states/` directory; do not add readers or writers for it.

## Task runs, comments and autopilots

Agents own task runs. The full contract (tables, run state machine, transcript writer, comments and mentions, autopilot fire/accept/dismiss/dispatch, the suggest/auto gate, the event bus, commands and window events) is in [task-runs.md](task-runs.md).

The old `src/lib/tasks/feature-flag.ts` reader was removed in #620. Task surfaces render unconditionally; the stored preference and migration history do not imply a live feature gate.

### Legacy `para_tasks` columns

`sort_order`, `assignee` and `activity` remain in `src/db/schema/paraTasks.ts`. `sort_order` is still read and written by the task tools and the `orion para` CLI. `identifier` is the trigger-rendered `T-{seq}` label, not a sort key.

## Related docs

- [agent-config-reference.md](agent-config-reference.md): every `config.yaml` key and its runtime effect
- [task-runs.md](task-runs.md): task runs, comments, mentions and autopilots
- [plugins-runtime.md](plugins-runtime.md): how plugin agents are materialized into the staging dir
- [vault-directory-conventions.md](vault-directory-conventions.md): the `<vault>/agents/` layer and the agents vs skills path asymmetry
- [skill-authoring.md](skill-authoring.md): the bare-tool-name rule
- [memory-runtime.md](memory-runtime.md): the journal and the accumulating memory store
- [studio.md](studio.md): the agent editor UI
- [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md): event naming
