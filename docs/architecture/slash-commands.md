> Last verified against code: **2026-11-11**.

# Slash-command pipeline

This doc covers how a `/command` typed in the chat composer is listed, picked, classified and sent: the command sources, the build-time registry, the `slash_commands` SQLite table and its Tauri commands, the autocomplete palette, and what `ChatColumn` does on submit for each command kind. It is for anyone adding a skill, a built-in command or a new command source. How a sent message travels to the sidecar is in [sidecar-overview.md](sidecar-overview.md) and [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md). Skill frontmatter is in [skill-authoring.md](skill-authoring.md). Plugin discovery is in [plugins-runtime.md](plugins-runtime.md). The composer's look is in [chat-stream-and-composer.md](../design/reference/chat-stream-and-composer.md).

## The two lists

The palette merges two lists. The registry decides which commands exist; the database adds rows on top.

| List | Where it lives | Written by | Read by |
|---|---|---|---|
| `COMMAND_REGISTRY` | `src/lib/slash-commands/generated-registry.ts` (checked in, generated) | `scripts/generate-skill-registry.mjs` | `useCommandAutocomplete`, `executeCommand` (through `COMMAND_MAP`), `registerSkillCommands`, `resourceConfigStore`, `ContextSection` |
| `slash_commands` table | app SQLite database | `upsert_commands`, `delete_command` (Tauri) | `useCommandStore.loadCommands` through `get_enabled_commands` |

`src/lib/slash-commands/registry.ts` re-exports the registry and derives `COMMAND_MAP` (name to entry), `COMMANDS` (`category: 'command'`), `SKILLS` (`category: 'skill'`), `isFrontendHandled()` and `isBuiltin()`. It also re-exports `AGENT_REGISTRY` from `src/lib/agents/generated-agent-registry`. `FRONTEND_HANDLED`, `SDK_PASSTHROUGH` and `ALL_BUILTINS` are marked `@deprecated`.

## Command sources

| Source | `source` value | How it enters | Notes |
|---|---|---|---|
| Built-in commands | `builtin` | Hardcoded in `BUILTIN_COMMANDS` inside the generator | `/clear`, `/compact`, `/terminal` |
| Bundled skills | `skill` | One entry per `prompts/skills/<dir>/SKILL.md` that has valid frontmatter and no `hidden: true` | Generated into `DISCOVERED_SKILLS` |
| Command files | `command` | Generator scans `prompts/commands/**/*.md` | The directory does not exist (`ls prompts/commands` fails), so `DISCOVERED_COMMANDS` is empty and the palette hides its Commands category |
| User skills | `skill` (category `custom`, priority 50) | `subscribeToSkillChangedEvents()` in `src/lib/ipc/skills.ts` upserts every `listUserSkills()` entry on each `skill-changed` Tauri event | DB rows only; not in the registry |
| Plugin skills | `plugin` | `pluginSkillsToCommands()` (`src/lib/ipc/plugin-skills.ts`) on each `orion://plugin/skills-discovered` event, then `useCommandStore.upsertFromSdk` | DB rows only; the palette also lists them from the marketplace store |
| PARA commands | none | `PARA_SKILLS` in `src/lib/slash-commands/skill-executor.ts` (`/review`, `/search`) | Not in the registry; see "On submit" |

List the current registry with:

```bash
rg -o "name: '/[a-z0-9-]+'" src/lib/slash-commands/generated-registry.ts
```

## Generating the registry

`scripts/generate-skill-registry.mjs` writes `src/lib/slash-commands/generated-registry.ts`.

1. `scanSkills()` reads each directory under `prompts/skills/` that contains `SKILL.md`, parses the YAML frontmatter with `parseFrontmatter()`, and skips files with no frontmatter, malformed YAML or `hidden: true`.
2. The entry name is `/` plus `commandName` (or `command-name`), else `name`, else the directory name. When that differs from the directory name, the entry carries `skillName: <dir>`.
3. Defaults: `priority` 500, `dbCategory` from `category` else `workflow`. Only the first line of `description` is kept.
4. Optional fields copied: `argument-hint`, `when_to_use`, `allowed-tools`, `user-invocable: false`, `disable-model-invocation: true`, `model`, `version`. `execution: local` sets `localExecution`. Every entry gets `enabled: true`.
5. Entries sort by priority, then name. The output is `BUILTIN_COMMANDS`, then the skills, then the commands.

The script rewrites the file only when the content changed (the `Generated at:` line is ignored in the comparison). `--check` exits 1 when the file is missing or stale.

| npm script | Runs |
|---|---|
| `generate:registry` | `node scripts/generate-skill-registry.mjs` |
| `generate:registry:check` | the same with `--check` |
| `check:generated` | `generate:registry:check` plus the agent, tool and hook checks |
| `lint:prompts` | ends with `check:generated` |
| `predev`, `prebuild` | include `generate:registry` |

CI catches a stale registry: the Unit Tests job in `.github/workflows/test.yml` runs `npm run lint:prompts`, which runs `check:generated`, so a skill added or edited without committing the regenerated `generated-registry.ts` fails that job. Locally, `npm run dev` and builds regenerate the file before they start.

## The `slash_commands` table

Created by migration 0008 (`applyMigration0008` in `src/db/migrations/runner.ts`) and by `initialSchema` in `src/db/migrations/sql.ts`. Columns: `id`, `name` (unique index `unique_command_name`), `description`, `source`, `category` (default `custom`), `priority` (default 100), `is_enabled` (default 1), `skill_path`, `created_at`, `updated_at`. The 0008 seed inserts `/clear` and `/compact` as `builtin` rows. Migrations 0020 and 0021 seed further `skill` rows (for example `/review` and `/search`); `purgeStaleCommands()` deletes every one whose name is not in the registry at the next app start.

The `source` column constraint depends on how the database was created. `_doInitialize` in `src/db/init.ts` runs `createTables` (the `initialSchema` statements) before `applyMigrations` when the core tables are missing, so a new database gets the `initialSchema` table, which has no `CHECK`. A table built by migration 0008, or rebuilt by migration 0022, carries `CHECK (source IN ('builtin', 'sdk', 'skill', 'custom'))`. Migration 0022 rebuilds only when its probe insert fails, so a database created from `initialSchema` keeps the unconstrained table. On a constrained table, an insert with any other `source` (for example `plugin`) fails.

### Tauri commands

All live in `src-tauri/src/commands/slash_commands.rs`, are registered in `generate_handler!` in `src-tauri/src/lib.rs`, and have wrappers in `src/lib/ipc/slash-commands.ts`. `SlashCommandRecord` serializes camelCase.

| Command | Behaviour | Frontend caller |
|---|---|---|
| `get_enabled_commands` | Rows with `is_enabled = 1`, ordered by `priority`, then `name` | `useCommandStore.loadCommands`, `purgeStaleCommands` |
| `get_all_commands` | All rows, same order | none under `src/` |
| `upsert_commands` | Skips inputs with `source == "builtin"`. Inserts with `category` default `custom` and `priority` default 100. On a name conflict it updates only `description` (kept when the new one is null) and `updated_at`, and never touches a `builtin` row. The first failing row returns an error; rows before it stay written. Returns `get_enabled_commands` | `registerSkillCommands`, `useCommandStore.upsertFromSdk`, `subscribeToSkillChangedEvents` |
| `toggle_command` | Sets `is_enabled` by `id` | none under `src/` |
| `update_command` | Updates any of `description`, `category`, `priority` by `id` | none under `src/` |
| `delete_command` | Deletes by `id`; returns `"Command not found"` when no row matched | `purgeStaleCommands` |

Each command returns `"Database temporarily unavailable"` when the connection mutex is poisoned.

### Who writes rows, and when

1. **App start.** `DatabaseProvider` (`src/components/providers/DatabaseProvider.tsx`) calls `registerParaCommands()` (an alias of `registerSkillCommands()` in `src/lib/para/register-commands.ts`), then subscribes to `skill-changed`.
2. `registerSkillCommands()` upserts every registry entry with `source: 'skill'` and `userInvocable !== false`.
3. It then runs `purgeStaleCommands()`: every enabled row whose name is not a user-invocable registry name is deleted, unless its `source` is `custom`. This removes user-skill rows (`source: 'skill'`) and plugin rows on every start. They return only on the next `skill-changed` event or `pluginSkillsDiscovered` event.
4. **Each query.** `buildNeutralMcpCatalog` (`src-tauri/sidecar/query/neutral-mcp-catalog.mjs`) lists each installed plugin's `skills/<name>/SKILL.md` folders and emits `pluginSkillsDiscovered` when it finds any. Rust re-emits it as `orion://plugin/skills-discovered`. The listener in `src/hooks/useStreamingSession.ts` maps it with `pluginSkillsToCommands()` and calls `upsertFromSdk`.
5. **Skill edits.** The Rust skill commands emit `skill-changed`; `subscribeToSkillChangedEvents()` re-lists user skills and upserts them. It never deletes, so the row of a deleted user skill stays until the next start's `purgeStaleCommands()`. It does not reload `useCommandStore`, so the palette shows the new rows after the next `loadCommands` call.

`upsertFromSdk` catches a failed upsert and stores the message in `useCommandStore.error`; nothing else surfaces it. `registerSkillCommands` and the `skill-changed` handler log failures and continue; when the registry upsert fails, `registerSkillCommands` skips the purge for that start.

## Autocomplete

`ChatInput` (`src/components/chat/ChatInput.tsx`) creates one `useCommandAutocomplete(currentWord, hasChip)` instance and renders `CommandAutocomplete` (`src/components/chat/CommandAutocomplete/`) as a pure view of it. `currentWord` is the word at the cursor, so a `/` mid-sentence opens the palette. The optional `disableAutocomplete` prop passes an empty word; no caller sets it.

`useCommandAutocomplete` (`src/hooks/useCommandAutocomplete.ts`):

- On mount it calls `useCommandStore.loadCommands()` and `useMarketplaceStore.loadPlugins()`.
- `allCommands` starts from registry entries with `userInvocable !== false`. A DB row with the same name may replace the description; a DB row with a new name is appended. Skills of the selected plugin pack are appended last. The hook does not read the skill enable/disable manifest.
- The palette is open when the trimmed word starts with `/`, no chip is in the editor, and the user has not closed it for this input.
- **Browse mode** (word is exactly `/`): a category column and a content column. Categories appear only when they have items: `skills` (registry `builtin` plus user-invocable `skill` entries), `commands` (registry `command` entries), `plugins` (enabled marketplace packs, drilling into a pack's skills and agents). `agentCount` is fixed at 0, so agents are never a category. Browse items come from the registry and the marketplace store, not from DB rows.
- **Filter mode** (text after `/`): if any command name contains the query, only those (plus description substring matches) are returned, ranked by `fuzzysort`; otherwise a full fuzzy match over names and descriptions.
- Keys while open: Up/Down move, Right/Left move between columns in browse mode, Tab or Enter select, Escape closes.

Selecting a command calls `ChatInput.handleCommandSelect`, which runs `replaceSlashWordWithChip` on the editor (`src/components/chat/ChatInputEditor.tsx`). That deletes the typed `/word` and inserts a `commandChip` node (`src/components/chat/extensions/command-chip-node.ts`) whose `label` is the name without the slash. On send, `serialize()` walks the document in order and writes each chip back as `/<label>`, so the outgoing string is plain text such as `/capture-url https://…`. While the palette is open, Enter selects the highlighted item instead of sending, so a typed name goes out unchanged only once the palette is closed (Escape, a first Enter with no matches, or the cursor on a word that does not start with `/`).

## On submit

`ChatColumn.handleSend` (`src/components/chat/ChatColumn.tsx`) is the only send path that runs the slash pipeline. Programmatic slash messages enter it too: the composer's "Save to Resources" link offer (`ChatInput.handleSaveLink`) sends `/capture-url <url>` through `onSend`, and `OnboardingWizard` queues `/onboarding <name>` in `usePendingPromptStore` with `autoSend: true`, which ChatColumn's auto-send effect passes to `handleSend`.

1. If the session is not ready, belongs to another session id, or the composer queue is non-empty, the message is queued unchanged (`useComposerQueueStore`). Queued messages re-enter `handleSend` with `fromQueue`, so they are classified at delivery.
2. `detectSlashCommand(message)` (`src/lib/slash-commands/detection.ts`) is true when any whitespace-separated word starts with `/` and is longer than one character. This includes paths such as `/Users/x`.
3. `executeCommand(message, { openTerminal })` (`src/lib/slash-commands/executor.ts`) takes the first such word as the command name and classifies it in this order:

| Kind | Match | Result | What ChatColumn does |
|---|---|---|---|
| PARA command | `isParaSkill`: `/review`, `/search` | Starts `executeParaSkill` (`/review [cycle]` calls `generateReview`; `/search <query>` calls `paraSearch`); `passToSdk: false` | Sends nothing. ChatColumn passes no `onSkillResult`, so the result is discarded |
| `/clear` | `isFrontendHandled` | `passToSdk: true`, `requiresConfirmation: true` | Calls `setPendingClear()`, then sends `/clear` as the message |
| `/terminal` | `isFrontendHandled` | Calls `openTerminal` (`useLayoutStore.openTerminal`); `passToSdk: false` | Sends nothing |
| Anything else | everything, including `/compact`, skills, plugin skills and unknown names | `passToSdk: true`; `effectiveInput` replaces the name with `/<skillName>` when the registry entry has `skillName` | Sends `effectiveInput` or the original text |

4. A rejected send restores the original text (not `effectiveInput`) to the composer and shows a toast.

`parseCommand()` (quote-aware tokenizing) and `executeCommandAsync()` are exported but not called under `src/` outside tests.

### `/clear`

`setPendingClear()` sends `SET_PENDING_CLEAR` to the streaming machine, which sets `pendingClearCommand`. When `COMPLETE` arrives with that flag (guard `hasPendingClear` in `src/machines/streaming/machine.ts`), the machine goes to `idle` and runs `resetOnClearComplete` (`src/machines/streaming/actions/session.ts`): the context returns to `initialContext`, keeping `conversationId`, `sdkSessionId` and `runtimeSessionId`. On `ERROR` the machine runs `clearPendingClear` and keeps the messages. `CANCEL` does not clear the flag, so after a cancelled `/clear` the next completed turn runs `resetOnClearComplete`, unless a `RESET` event (action `resetContext`, which also returns the context to `initialContext`) runs first.

This reset is UI state only. No code under `src-tauri/` handles `/clear` or `/compact` as commands:

```bash
rg -n -F "/clear" src-tauri/sidecar src-tauri/src -g '!node_modules' -g '!*.test.*' -g '!*.spec.*'
```

The matches are comments, a Rust serialization test and vendored CCW assets. The Pi transcript and the SQLite messages are not cleared by this path; see [conversation-storage.md](conversation-storage.md) for what owns them.

## In the sidecar

The command text reaches the sidecar as the prompt of a normal chat query (`StreamingSession.send` calls `sendMessage` with the string). The sidecar hands it to `session.prompt(prompt)` in `src-tauri/sidecar/engine/pi-session.mjs`. One sidecar step can change the text first: `buildQueryContext` (`src-tauri/sidecar/query/build-query-context.mjs`) calls `maybeInjectTxnId` (`engine/transaction-id.mjs`), which prefixes `[TX-ID: <id>]` and a blank line when the env var `ORION_TXN_ID_INJECT` is `true` and the command is not a review-mode query. With that prefix the slash word is no longer at the start of the prompt, so the `^/skill:` match below does not fire. Orion code there recognizes one slash form: a prompt matching `^/skill:<name>` stores up to 70 characters of its arguments in `pendingSkillArgs`. Separately, whenever Pi's `read` tool opens a `SKILL.md` under a configured skill root (`detectSkillRead`), `pi-session.mjs` emits a synthesized `toolStart` named `Skill` with `input: { skill, args }` instead of the raw `read` event; `args` is the stored text for that skill, or empty. The frontend sends registry names (`/<name>`), not `/skill:<name>`, and no code under `src/` writes the `/skill:` form (`rg -n -F "/skill:" src` matches only a comment in `OnboardingWizard.tsx`). Which skills a Pi session loads is set by the hermetic loader; see [orion-isolation-architecture.md](orion-isolation-architecture.md).

## Changing it safely

- **Add a bundled skill:** add `prompts/skills/<dir>/SKILL.md`, then run `npm run generate:registry` and commit `generated-registry.ts`. Set `user-invocable: false` to keep it out of the palette and out of the DB.
- **Add a built-in command:** edit `BUILTIN_COMMANDS` in the generator (not the generated file), regenerate, and add handling to `isFrontendHandled()` and `executeCommand()` if it has a local effect. A name that is not handled locally is sent to the model as text.
- **Add a command source:** its `source` must be one of `builtin`, `sdk`, `skill`, `custom` to insert on a constrained table, and its names must be in `KNOWN_COMMAND_NAMES` or carry `source: 'custom'`, or `purgeStaleCommands()` deletes them on the next start.
- **Rename a skill's command:** set `commandName` in frontmatter. The executor rewrites the outgoing name to the directory name through `skillName`.
- `CommandSourceDB` in `src/types/commands.ts` lists `builtin | sdk | skill | command | custom | plugin`; the TypeScript type is wider than the constrained column.

## Key files

| Path | Owns |
|---|---|
| `scripts/generate-skill-registry.mjs` | Registry generator, built-in command list, `--check` |
| `src/lib/slash-commands/generated-registry.ts` | Generated `COMMAND_REGISTRY` |
| `src/lib/slash-commands/registry.ts` | `COMMAND_MAP`, `isFrontendHandled`, `isBuiltin`, deprecated exports |
| `src/lib/slash-commands/detection.ts` | `detectSlashCommand`, `parseCommand` |
| `src/lib/slash-commands/executor.ts` | `executeCommand`, `executeCommandAsync`, `skillName` rewrite |
| `src/lib/slash-commands/skill-executor.ts` | `PARA_SKILLS`, `executeParaSkill` |
| `src/lib/para/register-commands.ts` | `registerSkillCommands`, `purgeStaleCommands` |
| `src/lib/ipc/slash-commands.ts` | IPC wrappers, `toCommandInfo` |
| `src/lib/ipc/skills.ts` | `subscribeToSkillChangedEvents` |
| `src/lib/ipc/plugin-skills.ts` | `pluginSkillsToCommands` |
| `src/stores/commandStore.ts` | `useCommandStore` (DB rows, `upsertFromSdk`) |
| `src/hooks/useCommandAutocomplete.ts` | Palette state, merge, fuzzy filter, browse navigation |
| `src/components/chat/CommandAutocomplete/` | Palette view components |
| `src/components/chat/ChatInput.tsx`, `ChatInputEditor.tsx`, `extensions/command-chip-node.ts` | Key handling, chip insert, `serialize()` |
| `src/components/chat/ChatColumn.tsx` | `handleSend`: queue gate, classification, dispatch |
| `src/machines/streaming/machine.ts`, `actions/session.ts` | `/clear` pending flag and reset |
| `src-tauri/src/commands/slash_commands.rs` | `slash_commands` Tauri commands |
| `src/db/migrations/runner.ts` | Migrations 0008, 0020, 0021, 0022, 0032 for `slash_commands` |
| `src-tauri/sidecar/query/neutral-mcp-catalog.mjs` | `pluginSkillsDiscovered` emit |
| `src-tauri/sidecar/engine/pi-session.mjs` | `/skill:` capture and synthesized `Skill` tool event |

## Related docs

- [skill-authoring.md](skill-authoring.md) — skill frontmatter and the `skill-changed` event
- [plugins-runtime.md](plugins-runtime.md) — plugin discovery and `pluginSkillsDiscovered`
- [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md) — from `send` to the streaming machine
- [sidecar-overview.md](sidecar-overview.md) — the query lifecycle in the sidecar
- [frontend-stores.md](frontend-stores.md) — `commandStore` among the other stores
- [tauri-command-surface.md](tauri-command-surface.md) — how Tauri commands are registered
- [migrations-log.md](migrations-log.md) — migration history
- [chat-stream-and-composer.md](../design/reference/chat-stream-and-composer.md) — composer design
