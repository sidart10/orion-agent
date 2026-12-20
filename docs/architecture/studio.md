> Last verified against code: **2026-11-11**.

# Studio

Studio is the full-page view where the user browses and edits what Orion can do: agents, skills, design-template resources, hooks and tools. This doc covers each tab as shipped, where its data comes from, what each control writes to disk, and the design-templates catalog behind the Resources tab. Read it before changing anything under `src/components/studio/` or `src/lib/studio/`. Neighbouring subjects live elsewhere: agent folders and the agents index in [agents-as-first-class-entities.md](agents-as-first-class-entities.md), `config.yaml` fields in [agent-config-reference.md](agent-config-reference.md), skill authoring and the `skill-changed` event in [skill-authoring.md](skill-authoring.md), the hook runtime in [hooks.md](hooks.md), the vault `.mcp.json` in [mcp-config-pipeline.md](mcp-config-pipeline.md), connector keychain entries in [credentials-and-auth.md](credentials-and-auth.md), and template injection alongside design systems in [design-systems-architecture.md](design-systems-architecture.md).

## Entry point and navigation

1. The sidebar Studio item (`src/components/sidebar/Sidebar.tsx`) calls `setViewMode('studio')` on `useLayoutStore`.
2. `studio` is in `FULL_PAGE_VIEWS` (`src/stores/layoutStore.ts`), so the canvas closes and Studio fills the content area.
3. `ActiveView` in `src/components/layout/AppShell.tsx` lazy-loads `StudioColumn` from `src/components/studio/index.ts`.
4. `StudioColumn` reads `activeTab` from `useStudioStore` (`src/stores/studioStore.ts`) and lazy-renders one tab component.
5. Each tab renders `StudioTabBar` at the top of its own 280px list column, with the selected item's workspace on the right.

`StudioTab` in `studioStore.ts` and `TABS` in `StudioTabBar.tsx` define five tabs: `agents`, `skills`, `resources`, `hooks`, `tools`. The default is `agents`. `studioStore` also holds the selected item per tab, so selection survives the column remounting. The store is in memory only. It has a `reset()` action, but nothing calls it, so the tab and selections persist across sign-out within one app run. Settings → Connections (`src/components/settings/ConnectionsSection.tsx`) also calls `setActiveTab('tools')` to open Studio on the Tools tab.

## Tabs at a glance

| Tab | Component | List data | Create | Edit / mutate |
| --- | --- | --- | --- | --- |
| Agents | `AgentsTab.tsx`, `AgentWorkspace.tsx` | `useAgents()` → Rust `list_agents` (the `agents` SQLite index) | "New agent" opens a chat running `/create-agent` | Inline edit of vault agents through `update_agent`; built-ins become editable through `create_agent` |
| Skills | `SkillsTab.tsx`, `SkillWorkspace.tsx` | `useResourceConfigStore.loadAll()`: generated `COMMAND_REGISTRY` plus Rust `list_user_skills` | "New skill" opens a chat running `/skill-creator` | Inline edit of vault skill files through `write_user_skill_file`; built-ins become editable through `customize_builtin_skill`; enable toggle through `toggle_skill` |
| Resources | `ResourcesTab.tsx`, `DesignTemplateWorkspace.tsx` | `BUNDLED_DESIGN_TEMPLATE_RECORDS`, built at compile time from `prompts/design-templates/index.json` | none | "Use" opens a chat with an explicit template marker; nothing is written |
| Hooks | `HooksTab.tsx`, `HookWorkspace.tsx` | `src/lib/generated/hooks-catalog.json` via `src/lib/studio/hookCatalog.ts` | none | none (read-only) |
| Tools | `ToolsTab.tsx`, `ToolWorkspace.tsx` | `useTools()`: `src/lib/generated/tools-catalog.json` plus live MCP and CLI IPC | Add MCP server, add custom CLI tool, add a catalog connector | MCP enable and chat-exposure toggles, OAuth sign-in and disconnect, CLI enable toggle, custom CLI removal |

## Chat-driven create: `studioActions`

`src/lib/studio/studioActions.ts` owns every Studio action that hands off to chat. `STUDIO_SKILLS` maps actions to slash commands; only `newAgent` (`/create-agent`) and `newSkill` (`/skill-creator`) have production callers (`AgentsTab`, `SkillsTab`). Both skills ship in `prompts/skills/`.

`startSkillInChat(message, displayName)`:

1. Calls `createSession("adhoc")` (`src/lib/ipc/conversation`).
2. Stages `{ message, source: "selection" }` in `usePendingPromptStore`.
3. Makes the new session active in `useSessionStore` and prepends it to the recent list.
4. Calls `exitProjectView()` and `setViewMode("chat")`.
5. `ChatColumn` consumes the pending prompt and sends it, because the staged prompt does not set `autoSend: false`.

On any failure it logs and shows the toast "Couldn't open a chat to start that — please try again." When `createSession` fails, nothing is staged and the view does not change. `startDesignTemplateInChat(template)` is the same flow with the prompt from `buildDesignTemplateUsePrompt` and the template name as the session label.

## Agents tab

**Data.** `useAgents()` (`src/hooks/useAgents.ts`) calls `listAgents()` → Rust `list_agents` in `src-tauri/src/commands/agents.rs`, filters out archived rows, and refetches on window focus and on the `orion://agents/reloaded` Tauri event. `agentToStudio` (`src/components/studio/agentIdentity.ts`) maps each row to a `StudioAgent`. `source` and `editable` come from `isBuiltinSourcePath(sourcePath)` (`src/lib/studio/agentEdit.ts`), which mirrors Rust `is_builtin_source_path`: a path containing `/prompts/agents/` is built-in and read-only; anything else is shown under "Your agents" and marked editable. The list groups rows into built-in chat personas (visibility `chat` or `both`), built-in subagents (`subagent`) and the user's agents. With no selection, the tab selects `general`, or the first agent.

**Workspace.** `AgentWorkspace` opens `AGENTS.md` and loads `config.yaml` for the selected agent. File reads go through `readCapabilityContent("agent", slug, "<slug>/<file>")` → Rust `read_capability_content` (`src-tauri/src/commands/capability.rs`), which reads the vault copy `<vault>/agents/<slug>/` first. The file tree uses `list_capability_tree`. Files render through `CapabilityFileViewer`; see [markdown-rendering.md](../design/reference/markdown-rendering.md).

**What each control writes.** Every edit of an existing agent is `updateAgent(slug, patch)` → Rust `update_agent`, which rejects built-ins and requires `<vault>/agents/<slug>/` to exist for disk changes. Making a built-in editable is the one write that goes through `create_agent` instead (last row).

| Control | Helper (`agentEdit.ts`) | Patch | On disk |
| --- | --- | --- | --- |
| `AGENTS.md`, `SOUL.md`, `MEMORY.md` editor (800 ms debounce, flushed on file or agent switch) | `saveAgentBody` | `agentsMd` / `soulMd` / `memoryMd` | Atomic write of that file. An empty `AGENTS.md` is never sent from the editor and Rust rejects it. An exactly empty `SOUL.md` or `MEMORY.md` deletes the file; whitespace-only text is written. |
| `config.yaml` visual view: visibility, model, tools | `saveAgentConfigField` | `content` | Merged into the existing `config.yaml` (`merge_config_yaml`), other keys kept; the merge fails if `name` or `description` ends up empty |
| `config.yaml` raw view (800 ms debounce; empty text is not saved) | `saveAgentConfigYaml` | `configYaml` | Verbatim write after Rust checks it is a YAML mapping with non-empty `name` and `description` |
| "Edit" or "Duplicate to edit" on a built-in | `customizeBuiltinInVault` | `createAgent({ slug, vaultLocal: true, … })` | New `<vault>/agents/<slug>/` with the same slug, copied `AGENTS.md`, optional `SOUL.md`/`MEMORY.md`, and a `config.yaml` built from the known `AgentContentPatch` fields. An "already exists" error is treated as success. |

Both `config.yaml` paths also pass the result through `validate_agent_config_tools` (`src-tauri/src/commands/tool_validation.rs`) before writing; a rejected `tools` entry fails the save and nothing is written.

After a `config.yaml` write, Rust re-syncs the agent's DB row from the file (`sync_agent_db_row_from_config`). Every successful mutation calls `trigger_agents_reload`, which emits `orion://agents/reloaded` to the window and broadcasts `agents_reload` to live sidecars. Studio has no delete or archive control for agents; `delete_agent` and `archive_agent` exist in `agents.rs` but no Studio component calls them. `duplicateAgentToVault` (`<slug>-copy`) is exported but has no production caller.

## Skills tab

**Data.** `SkillsTab` calls the `loadAll` action of `useResourceConfigStore` (`src/stores/resourceConfigStore.ts`) on mount and again on every `skill-changed` Tauri event. `loadAll` returns early while a load is in flight. It combines:

- Built-in skills: entries with `source: 'skill'` in `COMMAND_REGISTRY` (`src/lib/slash-commands/generated-registry.ts`; see [slash-commands.md](slash-commands.md)). `npm run generate:registry` (`scripts/generate-skill-registry.mjs`) builds it from `prompts/skills/*/SKILL.md`; `predev` and `prebuild` both run it.
- Vault skills: Rust `list_user_skills` (`src-tauri/src/commands/skill.rs`), which scans `<vault>/.orion/skills/*/SKILL.md`, skips symlinks, and returns an empty list when no vault is active. Its path resolver (`resolve_vault_skills_root`) also renames a legacy `<vault>/skills/` folder to `<vault>/.orion/skills/` when only the legacy folder exists, so opening the Skills tab can move that folder.
- Enabled state: Rust `get_skill_manifest`.

`dedupeUserWins` keeps the vault entry when a vault skill and a built-in share a name. Skills with `userInvocable === false` are hidden. Plugin skills are not part of this list.

**Workspace.** `SkillWorkspace` opens `SKILL.md`. The meta strip shows the `trigger` (default `/<slug>`) and `allowed-tools` (or `tools`) parsed from the frontmatter by `parseSkillMd` (`src/lib/studio/skillEdit.ts`), and the enable toggle. The strip is display-only; frontmatter is edited in the raw `SKILL.md` editor. Reads go through `read_capability_content` with kind `skill`, which reads `<vault>/.orion/skills/<slug>/` first.

**What each control writes.**

| Control | Rust command | On disk |
| --- | --- | --- |
| `SKILL.md` editor and nested text files (800 ms debounce; empty `SKILL.md` is not saved) | `write_user_skill_file` via `saveSkillFile` | Verbatim write inside `<vault>/.orion/skills/<slug>/`. The path must be relative, 1–512 characters and free of `..`. `SKILL.md` content passes `validate_skill_markdown_tools` first. Fails with "customize it first" when the skill has no vault folder. |
| "Edit" on a built-in | `customize_builtin_skill` via `customizeBuiltinSkillInVault` | Recursive copy of `prompts/skills/<slug>/` (symlinks skipped) to the vault, after the built-in `SKILL.md` passes `validate_skill_markdown_tools`. Returns success without copying, and without emitting `skill-changed`, if the vault folder already exists. |
| Enable toggle | `toggle_skill` via `useResourceConfigStore.toggleSkill` | `skill-manifest.json` in the Tauri `app_data_dir()`. Only disabled skills are stored. The store updates optimistically and reverts on error. |

`isEditableSkillFile` limits the editor to `SKILL.md` and a fixed set of text extensions. `write_user_skill_file`, a copying `customize_builtin_skill` and `install_companion_skill` emit `skill-changed`, which reloads the list. `toggle_skill` emits nothing; the list reflects the toggle through the store's optimistic update. Studio has no delete control for skills; `delete_user_skill` is not called from Studio.

In the sidecar, the skill manifest is read only by `ensureConfigDir` in `src-tauri/sidecar/query/session-config.mjs`, reached through `ensureRuntimeConfigDir` from `query/build-query-context.mjs` when it builds the per-conversation runtime config directory. The Pi session's skill roots come from `skillDiscoveryRootsFor` (`src-tauri/sidecar/lib/paths.mjs`) in `runPiEngineFresh` (`engine/pi-session-host.mjs`), which does not read the manifest.

## Resources tab and the design-templates catalog

Design templates are renderable artifact recipes (decks, prototypes, documents, live artifacts). They live outside `prompts/skills/` so they do not join the slash-command skill list.

### Where templates live

- One folder per template: `prompts/design-templates/<slug>/SKILL.md`, plus side files. The folder name is the slug and must match `^[a-z0-9][a-z0-9-]*$`.
- One manifest: `prompts/design-templates/index.json` with `version`, `defaults` and `entries[]` (plus provenance keys `source` and `vendored_from`). Each entry carries `slug`, `name`, `description`, `artifactKind`, `mode`, `tags`, `status` (`available`, `hidden` or `draft`) and `includeInSlashCommands`, plus optional `featured`. Both readers also accept an optional `previewUrl`.
- The folder ships in the app through the `../prompts/design-templates/` entry in `bundle.resources` (`src-tauri/tauri.conf.json`); see [tauri-resource-bundling.md](tauri-resource-bundling.md).

Inventory commands (run from the repo root):

```bash
ls -d prompts/design-templates/*/ | wc -l
node -e "const m=require('./prompts/design-templates/index.json');const c={};for(const e of m.entries)c[e.status]=(c[e.status]||0)+1;console.log(m.entries.length,c)"
```

Today the manifest has more entries than there are folders: the `hidden` entries name templates that have no folder.

### Two readers, two catalogs

| Reader | Source | Includes a template when |
| --- | --- | --- |
| Studio: `BUNDLED_DESIGN_TEMPLATE_RECORDS` (`src/lib/design-templates/bundled-catalog.ts`) | `index.json` only, imported at build time | The entry has a valid slug and `status` is neither `hidden` nor `draft`. The folder is never read. |
| Runtime: `listDesignTemplates` (`src-tauri/sidecar/design-templates/loader.mjs`) | Folders under `bundledDesignTemplatesDir()` = `<ORION_DIR or CLAUDE_PROJECT_DIR or cwd>/prompts/design-templates`, merged with `index.json` | The folder name is a valid slug not starting with `.` or `_`, the folder has a readable `SKILL.md` whose frontmatter `od` block is renderable (`od.mode` `prototype`, `deck` or `template`, or an `od.outputs` value such as `html`, `deck`, `slides`; `od.mode` `utility` or `design-system` is never renderable), and the manifest entry is not `hidden`. A folder with no manifest entry is still included. |

`listDesignTemplates` sorts by `featured`, then name. `BUNDLED_DESIGN_TEMPLATE_RECORDS` keeps manifest order, and Studio re-sorts it by name (see Listing). `src/lib/design-templates/catalog.ts` holds a TypeScript port of the folder-based builder (`buildDesignTemplateCatalog`), which has no production caller.

The two readers can disagree. A `draft` entry is hidden from Studio but resolvable at runtime. A folder with no manifest entry is resolvable at runtime but absent from Studio. A manifest entry with no renderable folder appears in Studio, and choosing it injects nothing, because `buildDesignTemplateSection` returns an empty string for a missing template.

### Listing

`ResourcesTab` turns the records into `StudioDesignTemplate` view models with `getStudioDesignTemplates` (`src/lib/studio/designTemplates.ts`), which sorts user entries first, then by name; `featured` is ignored. Every bundled record has `source: 'bundled'`, so the "Your resources" group is empty today. Filters match `artifactKind`: All, Pages (`prototype`), Decks (`deck`), Docs (`document`), Live (`live-artifact`). Search covers name, slug, description, artifact kind, the category, platform and scenario facets, and tags. In the bundled records the category facet equals the artifact kind and platform and scenario are always null, so in practice search matches name, slug, description, kind and tags. With no selection, the tab selects the first record.

### How a template is scoped to a query

1. "Use" in `DesignTemplateWorkspace` calls `startDesignTemplateInChat`.
2. `buildDesignTemplateUsePrompt` writes `Use design template "<slug>": <prompt>`. The bundled records carry no example prompt, so `<prompt>` is `Create a polished <artifact kind> from this resource.`
3. The message is sent in a new ad hoc chat (see `startSkillInChat` above).
4. `runPiEngineFresh` (building a session's system prompt) and `computePiSystemPromptDigest` (computed on every turn as part of the execution fingerprint) in `engine/pi-session-host.mjs` call `resolveDesignTemplateSectionForQuery({ prompt })` with that turn's prompt only.
5. The resolver takes the slug from the first match of `use design template <slug>`, `design template: <slug>` or `template: <slug>` (`=` also works; quotes are optional) in `extractDesignTemplateIdFromPrompt`. An explicit slug that `getDesignTemplate` cannot find in the runtime catalog yields no section; inference is not tried. Without an explicit slug, `inferDesignTemplateIdFromPrompt` scores each template's frontmatter `triggers` (base 1000) and the `TEMPLATE_INTENT_ALIASES` phrases (base 1200), applies `TEMPLATE_FALLBACK_PENALTY` to the generic `html-ppt`, `web-prototype` and `live-artifact`, and picks the highest score, then lowest `featured`, then name.
6. `buildDesignTemplateSection` renders an "Active design template" block with the facets, the template root folder and the full `SKILL.md` body. `buildOrionSystemPrompt` (`engine/pi-system-prompt.mjs`) adds it, when non-empty, right after the design-system section. A system-prompt override skips `buildOrionSystemPrompt`, and with it the template.

There is no selection state: the template applies only to a turn whose prompt names it or matches its triggers. A follow-up turn without the marker goes through inference again. On a cached conversation, `runPiEngineCached` compares the stored execution fingerprint with the new one; when the resolved template section differs, the digest differs, the cached session is evicted and `runPiEngineFresh` rebuilds the system prompt. The `templateId` argument of the resolver has no caller.

## Hooks tab

Read-only. `HooksTab` renders `HOOKS_CATALOG` from `src/lib/generated/hooks-catalog.json`, grouped by event, and `HookWorkspace` shows the curated description, the `prompts/settings.json` registration key and the script source. There is no create, edit or enable control. Regenerate with `npm run generate:hooks` after changing `prompts/settings.json` or a hook script; `prebuild` runs it, `predev` does not. Hook behaviour is in [hooks.md](hooks.md).

## Tools tab

`useTools()` (`src/hooks/useTools.ts`) merges three sources into `ToolSource` rows:

- Static catalog: `TOOL_CATALOG` from `src/lib/generated/tools-catalog.json`, produced by `npm run generate:tools` (`scripts/generate-tools-catalog.mjs`; `prebuild` runs it, `predev` does not). It holds the Pi built-ins, the `orion` CLI groups and the internal MCP servers. List the servers with `node -e "for (const s of require('./src/lib/generated/tools-catalog.json').servers) console.log(s.key, s.kind, s.tools.length)"`.
- External MCP servers: `listMcpServers` (Rust `list_mcp_servers`, the vault `.mcp.json`), `listOAuthStatus` and `listMcpCachedTools`.
- CLI delegation tools: `useCliToolStore` (`src/stores/cliToolStore.ts`).

Browse mode lists connectors from `CONNECTOR_CATALOG` (`src/lib/studio/connectorCatalog.ts`, which imports `src/lib/generated/mcp-connectors-catalog.json`, maintained by `npm run update-mcp-catalog`).

| Action | Call | Writes |
| --- | --- | --- |
| Enable / disable an external MCP server | `toggleMcpServer` → `toggle_mcp_server` | `"disabled": true` on the entry in `<vault>/.mcp.json`, or removes the key |
| Chat exposure of an MCP server (`ToolWorkspace`) | `setMcpServerChatEnabled` → `set_mcp_server_chat_enabled` | `"chatEnabled": false` on the entry, or removes the key |
| Add MCP server (`AddMcpDialog`), add catalog connector (`ToolsTab`), store-domain connector (`StoreDomainDialog`) | `addMcpServerEntry` → `add_mcp_server_entry` | An entry in `<vault>/.mcp.json`. Rust first runs `validate_mcp_entry` (among its checks: name must match `^[a-z0-9][a-z0-9_-]{0,63}$`, reserved built-in names such as `orion` or `canvas` are rejected, exactly one of `url` or `command`) and then inserts the entry, replacing any existing entry of the same name. In `AddMcpDialog`, an API key or OAuth client secret goes to the OS keychain through `connectorCredentialsSet`; see [credentials-and-auth.md](credentials-and-auth.md). |
| Sign in / disconnect | `startOAuthFlow` → `start_oauth_flow`; `disconnectOAuth` → `disconnect_mcp_oauth` | OAuth token state owned by Rust |
| Companion skill after adding a connector | `maybeInstallCompanionSkill` → `install_companion_skill` | `<vault>/.orion/skills/<slug>/`, only for slugs in `VENDORED_COMPANION_SKILLS` (`src/lib/studio/companionSkills.ts`). Rust spawns `src-tauri/sidecar/plugins/companion-skill-installer.mjs` with a 120 s timeout; it fetches the skill over the network and re-checks its own allowlist. Failure is a toast; the connector stays added. |
| Enable / disable a CLI tool | `cliToolStore.toggleEnabled` → `enable_tool` / `disable_tool` | `disabled_tools` in `tools/registry.json` under `dirs::data_dir()/<APP_BUNDLE_ID>` (`src-tauri/src/commands/cli_tools.rs`) |
| Add / remove a custom CLI tool (`AddCliDialog`) | `add_custom_cli_tool` / `remove_custom_cli_tool` | `tools/custom-tools.json` in the same directory. Removal never deletes the binary. |

Built-in and internal sources have no toggle; `handleToggle` ignores them. Studio has no control that removes an external MCP server; `removeMcpServer` in `src/lib/ipc/mcp.ts` has no component caller. How the sidecar consumes `.mcp.json` (including `disabled` and `chatEnabled`) is in [mcp-config-pipeline.md](mcp-config-pipeline.md); the internal servers are in [builtin-mcp-servers.md](builtin-mcp-servers.md).

## Failure behaviour

- No active vault: `list_user_skills` returns an empty list, and the vault skill commands (`write_user_skill_file`, `customize_builtin_skill`, `install_companion_skill`) return "No active vault — sign in to create or manage skills". `toggle_skill` does not need a vault. The `.mcp.json` commands return "Vault root does not exist" when the vault root folder is missing (`mcp_config_path` in `src-tauri/src/commands/mcp.rs`).
- A failed save in the agent or skill workspace shows a toast and sets the save indicator to error. The draft stays in the editor. Agent writes go through `updateAgent` / `createAgent` in `src/lib/ipc/agents.ts`, which wrap the Rust error in an `Error`, so the toast reads "Failed to update agent: <Rust message>". The skill wrappers in `src/lib/ipc/skills.ts` re-throw the raw `invoke` rejection, which is a string, so the workspace's `err instanceof Error` check fails and the toast shows only the fallback text ("Couldn't save SKILL.md.", "Couldn't save the change." or "Couldn't make this skill editable."). The Rust reason (for example a rejected `allowed-tools` entry) is not shown.
- A failed skill enable toggle reverts the switch and only logs; no toast is shown.
- In a browser without Tauri, `useAgents` logs a warning when it cannot subscribe to `orion://agents/reloaded`, and the manifests and user skills in `loadAll` fall back to empty lists.
- The static catalogs (skills registry, hooks, tools, design templates) are fixed at build time. A change to `prompts/` that is not followed by the matching generator leaves Studio showing the old list while the runtime reads the new files.

## Changing Studio safely

1. **Adding a tab.** Add the id to `StudioTab` in `studioStore.ts`, a row to `TABS` in `StudioTabBar.tsx`, and a lazy branch in `StudioColumn.tsx`. DESIGN.md locks Studio at four tabs (Agents, Skills, Hooks, Tools) and lists the shipped Resources tab as an open drift item; settle any tab change there first.
2. **Adding a chat-driven action.** Add an entry to `STUDIO_SKILLS` and call `startSkillInChat`. The target must be a skill that exists in `prompts/skills/`, or the chat receives an unknown slash command.
3. **Editing agent or skill files.** Go through `agentEdit.ts` / `skillEdit.ts` and the Rust commands. Those commands emit the refresh events (`orion://agents/reloaded` from `trigger_agents_reload`, `skill-changed` from `skill.rs`); the sidecar's `agentsReloaded` relay in `src-tauri/src/sidecar/registry/routing.rs` is the only other source of `orion://agents/reloaded`. A direct file write emits neither, so Studio stays stale until the next mount, window focus (agents) or event, and the agents index is not re-synced.
4. **Adding a design template.** Create `prompts/design-templates/<slug>/SKILL.md` with a renderable `od` block and `triggers`, and add an `index.json` entry with `status: available`. Without the entry the runtime can still infer the template, but Studio does not list it. Set `status: hidden` to remove a template from both readers.
5. **Changing tool, hook or skill sources.** Run the matching generator (`generate:tools`, `generate:hooks`, `generate:registry`). `npm run check:generated` runs all four `--check` variants, the agents registry included.

## Key files

| Path | Owns |
| --- | --- |
| `src/components/studio/StudioColumn.tsx` | Tab switcher for `viewMode` `studio` |
| `src/components/studio/StudioTabBar.tsx` | The five-tab strip (`TABS`) |
| `src/stores/studioStore.ts` | Active tab and per-tab selection |
| `src/components/studio/AgentsTab.tsx`, `AgentWorkspace.tsx`, `agentIdentity.ts` | Agents list, workspace, built-in vs vault derivation |
| `src/lib/studio/agentEdit.ts` | Agent read/write helpers over `update_agent` / `create_agent` |
| `src/components/studio/SkillsTab.tsx`, `SkillWorkspace.tsx`, `skillIdentity.ts` | Skills list and workspace |
| `src/lib/studio/skillEdit.ts` | `SKILL.md` parsing and skill write helpers |
| `src/stores/resourceConfigStore.ts` | Skill list assembly and enable toggles |
| `src/components/studio/ResourcesTab.tsx`, `DesignTemplateWorkspace.tsx` | Resources list and "Use" action |
| `src/lib/studio/designTemplates.ts` | Studio template view model and the use prompt |
| `src/lib/design-templates/bundled-catalog.ts`, `catalog.ts` | Build-time template records from `index.json`; TS port of the folder builder |
| `src-tauri/sidecar/design-templates/loader.mjs` | Runtime template catalog, selection, inference and prompt section |
| `prompts/design-templates/` | Template folders and `index.json` |
| `src/components/studio/HooksTab.tsx`, `src/lib/studio/hookCatalog.ts` | Read-only hooks view |
| `src/components/studio/ToolsTab.tsx`, `ToolWorkspace.tsx`, `src/hooks/useTools.ts`, `src/lib/studio/toolCatalog.ts` | Tools view and source merge |
| `src/lib/studio/connectorCatalog.ts`, `companionSkills.ts` | Connector gallery data and companion-skill gate |
| `src/lib/studio/studioActions.ts` | Hand-off from Studio to a new chat |
| `src-tauri/src/commands/skill.rs` | Skill CRUD, skill/agent/hook manifests, companion install |
| `src-tauri/src/commands/agents.rs` | Agent CRUD and `trigger_agents_reload` |
| `src-tauri/src/commands/capability.rs` | Vault-first file reads and trees for agents and skills |

## Related docs

- [agents-as-first-class-entities.md](agents-as-first-class-entities.md)
- [agent-config-reference.md](agent-config-reference.md)
- [skill-authoring.md](skill-authoring.md)
- [hooks.md](hooks.md)
- [mcp-config-pipeline.md](mcp-config-pipeline.md)
- [design-systems-architecture.md](design-systems-architecture.md)
- [slash-commands.md](slash-commands.md)
- [frontend-app-shell.md](frontend-app-shell.md)
