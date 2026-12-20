> Last verified against code: **2026-11-11**.

# PARA runtime

This doc covers how the code stores and keeps in step the PARA entities (projects, areas, resources), the inbox, captures and tasks. It covers the per-entity manifest, the write paths from the agent tools, the CLI and the UI, which store wins when they disagree, the manifest migration, the status-drift detector, structural edges and the `paraSync` path from Node through Rust to the webview. Read it before you change a PARA writer, a PARA table or a manifest field. The on-disk vault layout is in [vault-directory-conventions.md](vault-directory-conventions.md). Task runs, comments and autopilots are in [task-runs.md](task-runs.md). The `orion para` command surface is in [orion-cli.md](orion-cli.md). The vault index that reads manifests for search is in [vault-index.md](vault-index.md).

## Stores at a glance

Each entity lives in two places: an entity directory in the vault and a row in the active profile database.

| Kind | On disk | SQLite | `path` column holds |
|---|---|---|---|
| Project | `Projects/<slug>/index.md` (legacy `_meta.yaml`) plus `CLAUDE.md` | `para_projects` | The entity directory |
| Area | `Areas/<slug>/index.md` (legacy `_meta.yaml`) | `para_areas` | The entity directory |
| Resource | `Resources/<slug>/index.md` (legacy `_meta.yaml`) | `para_resources` | The entity directory |
| Inbox item | `Inbox/<timestamp>-<type>-<slug>.md` | `para_inbox_items` | The file |
| Contact | `Resources/contacts/<slug>.yaml` | `para_contacts` | The file |
| Task | Nothing | `para_tasks` | `source_path` holds the owning entity directory |

Legacy rows can still hold a manifest file path (`<dir>/_meta.yaml` or `<dir>/index.md`). To get the directory from any stored path, use `getProjectDir` (`src/lib/para/project-path.ts`) in the frontend, `stripManifestSuffix` (`src-tauri/sidecar/para/manifest-runtime-migration.mjs`) in the sidecar, and `classify_stored_project_path`, `bundle_dir_for_sync` (`src-tauri/src/commands/para.rs`) or `bundle_dir_for_reindex` (`src-tauri/src/sidecar/registry/para_invoke.rs`) in Rust. All of them strip a trailing `_meta.yaml` or `index.md` and pass any other path through. `getProjectDir`, `stripManifestSuffix` and `bundle_dir_for_sync` match either `/` or `\`; `classify_stored_project_path` and `bundle_dir_for_reindex` use `std::path::Path`, so they split on the host separator only.

## The entity manifest

### Formats

A manifest is one of two formats. The both-format reader has three copies, one per language:

| Copy | File | Symbol |
|---|---|---|
| Sidecar | `src-tauri/sidecar/para/manifest-frontmatter.mjs` | `readManifest`, `splitFrontmatter` |
| Frontend | `src/lib/para/manifest-frontmatter.ts` | `readManifest` |
| Rust | `src-tauri/src/para/frontmatter.rs` | `read_manifest`, `split_frontmatter` |

The sidecar `readManifest` resolves the format like this:

1. Text that starts with a `---` line is `index.md`. Only the block up to the first closing `---` line goes to the YAML parser. The body is returned untouched and is never parsed, so a body line such as `id: x` cannot leak into the data. A fence that does not parse to a YAML mapping gives format `none`.
2. Otherwise, text that parses as a YAML mapping is `_meta.yaml` (whole-file YAML, empty body).
3. Otherwise the format is `none` and `data` is `null`. It never throws.

The Rust `read_manifest` returns a `Result` instead: a fenced document parses the fence only, and a fenceless document parses the whole file.

When both files exist in one directory, every directory-level reader picks `index.md` first: `resolveManifestPath` in `operations.mjs`, `deriveFsStatus` in `status-drift-detector.mjs`, `infer_entity_ids` in `task_invoke.rs`, and `resolve_project_folder_and_manifest` in `commands/para.rs`.

### Fields

`buildMetaYaml` in `src-tauri/sidecar/para/operations.mjs` defines the field set and order. `buildIndexMd` wraps the same YAML in a `---` fence and adds a body, so the two formats cannot drift.

| Field | Written for | Value |
|---|---|---|
| `id` | All | `proj_`, `area_` or `res_` plus 12 random alphanumerics (`generateId` in `para/constants.mjs`) |
| `name` | All | Display name. Readers and the DB upsert use this. |
| `title` | All | Same as `name` unless given. The DB upsert and `sync_para_entity` read `name`, not `title`. |
| `slug` | All | `toSlug(name)`: lowercase, runs of non-alphanumerics become `-`, edges trimmed |
| `type` | All | The entity type (`project`, `area`, `resource`) |
| `status` | All | `active` unless given |
| `created_at`, `updated_at` | All | ISO timestamps |
| `description`, `tags` | All, when given | |
| `kind`, `priority`, `deadline`, `area_id`, `owner`, `goal`, `start_date`, `estimated_completion`, `progress`, `heartbeat_cadence` | Projects, when given | |
| `review_cadence`, `heartbeat_cadence`, `responsibility`, `goals` | Areas, when given | |
| `category`, `resource_type`, `source_url` | Resources, when given | The resource sub-type goes in `resource_type`; `type` stays `resource`. |

Archiving adds `status: archived`, `archived_at` and `archived_from` (the source category directory name).

`ENTITY_TYPES` in `para/constants.mjs` lists statuses per type (projects `active`, `paused`, `completed`, `cancelled`; areas `active`, `dormant`; resources `active`, `archived`). No sidecar writer checks a status against this list.

The default `index.md` body (`buildIndexMdScaffold`) is `# <name>`, the description if any, and two empty section headers: `## Purpose` and `## Success criteria` for projects, `## Purpose` and `## Current focus` for areas, `## Topic` and `## Key takeaways` for resources.

The `PostToolUse` hook `para-metadata-validator-hook.mjs` warns, without blocking, when an agent writes an `index.md` or `_meta.yaml` that lacks `title`/`name` or `type`. It compares `tool_name` against `Write`/`Edit` and reads `tool_input.file_path`, while the Pi hook adapter passes the Pi tool name unchanged (`write`/`edit`) and those tools take `path`, so today it returns `{}` for every Pi write. See [hooks.md](hooks.md).

### Which writer emits which format

| Writer | Fresh entity | Existing entity |
|---|---|---|
| Agent tool `manage_entity` (`operations.mjs` `createEntity`, `updateEntity`, `archiveEntity`) | `index.md` | Rewrites the format already on disk. For `index.md` only the fence changes and the body is re-attached byte for byte. For `_meta.yaml` (or a directory with no manifest) the whole file is rewritten as YAML. If an `index.md` fence does not parse, `updateEntity` writes a new fence holding only the changes and `updated_at`, and keeps the whole original text, old fence included, as the body. |
| CLI (`src-tauri/sidecar/cli/lib/para-entity.mjs`) | `index.md` via `buildIndexMd` | Same rule as the agent tool |
| UI project create (`createProject` in `src/lib/para/create-project.ts`) | `index.md` with `type: project`, plus `external_path` and `external_type: local` for an existing-folder project | |
| UI default areas (`seedDefaultAreas` in `src/lib/para/areas.ts`) | `index.md` | |
| UI rename (`rename_project` in `src-tauri/src/commands/para.rs`) | | Rewrites `name`, `slug`, `updated_at` in the existing format, body kept |

No writer creates an `index.md` next to an existing `_meta.yaml`. Breaking that rule leaves two manifests; every reader then uses `index.md` and silently ignores later edits to `_meta.yaml`.

### CLAUDE.md

The agent tool and the UI write a `CLAUDE.md` for projects only. `createEntity` writes it from `scaffoldClaudeMd`, whose project sections depend on `kind` (`software`, `writing`, `business`, `learning`, `creative`, `event`, `research`, anything else). With `template: 'full'` it also seeds `.claude/rules/` with the files in `SEED_RULES`, skipping files that exist. Areas and resources created by the agent tool or the UI keep their context in the `index.md` body. The CLI `createEntity` (`cli/lib/para-entity.mjs`) writes a `CLAUDE.md` from `scaffoldClaudeMd` for every type, so CLI-created areas and resources carry one too.

Each `CLAUDE.md` write from `createEntity`, `updateContext` or `fileToEntity` calls `recordClaudeMdVersion`, which hashes the content and inserts a `page_version_insert` row (with a diff snippet capped at 4 KB) unless the latest hash for that path matches.

## Write paths

### Agent tools

The `orion` MCP server's tool module (`src-tauri/sidecar/memory/tools.mjs`, `buildMemoryToolDefs`) is the only production importer of the entity operations. List importers with:

```bash
rg -n "para/operations" src-tauri/sidecar -g "!node_modules"
```

| Tool | Calls | Rust invoke commands |
|---|---|---|
| `manage_entity` `create` | `createEntity` | `para_upsert_entity`, `page_version_latest_hash`, `page_version_insert` |
| `manage_entity` `update` | `updateEntity` (accepts `name`, `status`, `description`, `priority`, `deadline`, `kind`) | `para_update_entity` |
| `manage_entity` `archive` | `archiveEntity` | `para_archive_entity_fs` (precheck, then the move) |
| `link_entities` | `linkEntities`, resolving slugs to ids through `findEntityBySlug` | `para_link_entities` |
| `manage_inbox` `add` / `process` | `addToInbox` / `processInboxItem` | `para_add_inbox` / `para_process_inbox` |
| `manage_task` | Calls the invoke bridge directly; on `create` it resolves `projectId` as a slug through `findEntityBySlug` to get `entityPath`, and sends an empty `entityPath` when that fails | `task_create`, `task_update`, `task_complete`, `task_delete` |

`captureDecision`, `captureContact`, `learnPreference`, `updateContext`, `fileToEntity`, `listEntities` and `listInbox` are exported from `operations.mjs` but nothing in production imports them. List the exports with:

```bash
rg -n "^export (async )?function" src-tauri/sidecar/para/operations.mjs
```

Every operation takes the `invoke` bridge the tool module receives. Rust dispatches each command in `handle_memory_invoke` (`src-tauri/src/sidecar/registry/memory_invoke.rs`) to `para_invoke.rs` or `task_invoke.rs`. List the PARA and task commands with:

```bash
rg -n -o "\"(para|task)_[a-z_]+\" \|" src-tauri/src/sidecar/registry/memory_invoke.rs
```

Each Rust handler opens a fresh connection to the active profile database (`crate::db::get_active_db_path`). How the bridge carries the call is in [memory-runtime.md](memory-runtime.md).

### Create

`createEntity` in `operations.mjs`:

1. Rejects a type outside `ENTITY_TYPES` (with a hint for `inbox` and `archive`).
2. Requires an active vault (`requireVaultRoot`), then throws `Entity already exists` if `<vault>/<Dir>/<slug>` exists.
3. Creates the directory and writes `index.md`.
4. For projects, writes `CLAUDE.md` and records its page version; with `template: 'full'`, seeds `.claude/rules/`.
5. Calls `para_upsert_entity` with the type's known fields as top-level args and the rest as a `metadata` JSON blob.
6. Queues a vault-index `entity_created` change (best effort).

`handle_upsert_entity` (`para_invoke.rs`) checks the id prefix against the type, checks dates are `YYYY-MM-DD` and progress is 0 to 100, and runs `INSERT OR REPLACE`. That statement sets every column it is not given to NULL, so it is safe only for a full create. It checks slug uniqueness on disk only when the caller passes `isCreate: true`; `createEntity` does not pass it and relies on its own existence check. After the write it runs `reconcile_edges_best_effort` and `enqueue_entity_reindex`.

A failed upsert after step 3 leaves the directory and manifest on disk with no row. The CLI `createEntity` differs here: it inserts the row itself and removes the directory when the insert throws.

### Update

`updateEntity` finds the entity by slug, merges `changes` and a fresh `updated_at` into the manifest data, rewrites the manifest in its existing format, then calls `para_update_entity` with the manifest `id`.

`handle_update_entity` maps camelCase keys to columns (`areaId` to `area_id`, `resourceType` to `type`, and so on), drops any key not on its allowlist without an error, requires `progress` to be an integer, and fails with `No valid columns found in changes` when nothing is left. It snapshots the tracked fields before and after and writes one `entity_changes` row per changed field (source `system`) on a second connection, best effort. Then it reconciles edges and queues a reindex of the post-update path.

The manifest is written before the database. A failed `para_update_entity` leaves the manifest changed and the row unchanged.

### Archive

The archive move has one writer of record for the agent tool and the UI: `archive_entity_fs_core` in `para_invoke.rs`. The UI reaches it through `commands::archive`. The sequence for `manage_entity archive`:

1. `findEntityBySlug` locates the entity under `Projects/`, `Areas/`, `Resources/`, then the flat `Archive/<slug>`. It does not look in the nested `Archive/<Category>/<YYYY-MM>/` folders, so an entity archived there cannot be found by slug for `update`, `link_entities` or `manage_task`. A match in the flat `Archive/<slug>` comes back with type `archive`, which the Rust archive and update handlers reject as an invalid entity type.
2. For a project with no `openTaskAction`, it calls `para_archive_entity_fs` with `precheck: true`. Rust returns the project's open tasks (normalized status `todo`, `queued`, `in_progress` or `blocked`, not archived) and writes nothing. If any exist, the tool throws a message listing them. The agent must ask the user, then retry with `openTaskAction: 'archive'` or `'move'` plus `moveToProjectId`.
3. It sets `status: archived`, `archived_at` and `archived_from` in the manifest, in place, keeping any `index.md` body, so the manifest travels with the directory. When an `index.md` fence does not parse (`readManifest` returns format `none`), this step rewrites the whole file as plain YAML holding only the three archive fields, and the markdown body and the old fence are lost.
4. It calls `para_archive_entity_fs`. Rust:
   1. Validates the action. `move` needs a target project that exists and is not archived.
   2. Re-checks open tasks. If some appeared since the precheck and no action was given, it returns `needsDecision` and writes nothing; the JS side restores the original manifest text and throws.
   3. Computes `Archive/<Category>/<YYYY-MM>/<basename>` (UTC month, `compute_archive_destination` in `commands/archive.rs`) and refuses if it exists.
   4. Moves the directory with `para_move_directory` (`commands/para.rs`). It runs `validate_orion_path` on both paths before it creates any parent folder. For a destination that does not exist yet, that check canonicalizes the destination's parent, `Archive/<Category>/<YYYY-MM>/`. When that month folder does not exist, the check fails with `Destination path invalid` and nothing moves; the JS writer then throws with the manifest already flipped (step 3). The CLI creates the month folder before it moves.
   5. In one transaction sets the row to `archived` with the new `path`, re-parents open tasks for `move`, and sets `is_archived = 1` on every task still attached to the project.
   6. On a database failure, moves the directory back and returns the error.
   7. After commit, writes `entity_changes` rows (best effort) and queues a reindex of the new path.
5. It queues vault-index `entity_archived` changes for the old and new paths.

`archiveEntity` restores the original manifest text only on a `needsDecision` result. When `para_archive_entity_fs` returns an error (overwrite guard, path check, move failure, or a database failure after which Rust moved the directory back), the directory stays where it was with a manifest that says `archived`.

The CLI cannot reach the Rust bridge. `archiveEntity` in `cli/lib/para-entity.mjs` repeats the same gate, destination, overwrite guard and transaction against the database directly, and writes its own audit row with source `cli_archive`.

Restore runs through `restore_entity_db_mutation` in `para_invoke.rs`. It finds the row by its archived `path`, sets it back to `active` with the new path, and sets `is_archived = 0` on the project's tasks in the same transaction. A missing row is a no-op (`Ok(0)`), so a directory archived without a database update restores on disk only.

### Inbox and captures

`addToInbox` writes `Inbox/<timestamp>-<type>-<slug>.md` with a frontmatter fence (`id` with prefix `inbox_`, `type`, optional `source` and `priority_score`, `created_at`) and the content, then calls `para_add_inbox`. `processInboxItem` only calls `para_process_inbox` to mark the item processed. It does not move the file; filing is done by the typed tool the user accepts (`manage_entity`, `manage_task`, or `orion para capture-resource`).

The capture helpers in `operations.mjs` write these files when called:

| Helper | File | Database |
|---|---|---|
| `captureDecision` | `Resources/decisions/<date>-<slug>.md` with `type: decision`, `topic`, `date` frontmatter | None; sends an `index_path` reindex signal |
| `captureContact` | `Resources/contacts/<slug>.yaml`: a `---` fenced block with `type: contact` and the details, then a markdown dossier body (`buildContactDossierBody`) | `para_upsert_contact`, keeping the existing `id` on update |
| `learnPreference` | Merges the key into `Resources/preferences.yaml` with `type: preference` | `memory_store` with type `USER_PREFERENCE` |
| `updateContext` | Appends a `## Session Learnings (<date>)` section to the entity's `CLAUDE.md` | Page version |
| `fileToEntity` | Writes a file inside the entity directory; rejects an absolute name or a path that resolves outside it | Page version when the file is `CLAUDE.md` |

The CLI's `orion para` capture commands reuse `buildContactYaml` from this module (`cli/lib/para-capture.mjs`).

## Tasks

Tasks are stored only in `para_tasks`. No task data is written to the vault. The Rust handlers in `src-tauri/src/sidecar/registry/task_invoke.rs` are the writers for the agent tool and the UI; the UI reaches them through the Tauri commands in `src-tauri/src/commands/task.rs`. The CLI writes the same table from its own process through `cli/lib/para-write.mjs`. The column list is `TASK_SELECT_COLS` in `task_invoke.rs`.

`handle_task_create`:

1. Requires `title`. An empty `entityPath` becomes `<vault>/Inbox` (created if missing). Otherwise `validate_entity_path` expands `~`, then requires the path (or its parent, when the path does not exist) to canonicalize inside the vault or `~/Orion`. When neither exists it falls back to a string prefix check.
2. Stores the expanded entity path as `source_path`.
3. Reads the entity's manifest (`infer_entity_ids`). An `id` starting `proj_` becomes `project_id`; `area_` becomes `area_id`. The manifest id wins over a `projectId` or `areaId` argument, which is used only when the manifest gives none.
4. Resolves priority from an integer, a numeric string or `urgent`/`high`/`medium`/`low`/`lowest` (1 to 5), default 3. Create does not range-check the number, so an integer outside 1 to 5 is stored as given; `handle_task_update` rejects it.
5. Accepts `tags` only as a JSON array; any other shape stores `[]`.
6. Sets `is_archived` when any path component is exactly `Archive`.
7. Inserts the row with an initial `activity` entry `created`.
8. Reconciles edges and queues a reindex of `source_path`, both best effort.

`handle_task_update` rejects a priority outside 1 to 5, logs but stores a non-standard status, sets `completed_at` and `completed_by` when status becomes `done`, appends an `activity` entry naming the changed fields, writes `entity_changes` rows, reconciles edges and queues a reindex. `tags` is applied only when it is a JSON array. `handle_task_complete` is an update to `done`.

`handle_task_delete` deletes the row, then deletes every `memory_edges` row with the task at either end. The `manage_task` tool's `archive` action calls `task_delete`, so it removes the row.

Statuses are stored as given. `normalize_task_status` maps legacy values on read and in list filters: `registered` and `planned` to `todo`, `executing` to `in_progress`, `paused` and `failed` to `blocked`, `completed` to `done`. The same mapping is `TASK_STATUS_SQL_CASE` and `TASK_OPEN_STATUS_SQL` in `task_invoke.rs` and `TASK_STATUS_NORMALIZED_SQL` in `para_invoke.rs`, and must match `taskStatusSqlCase` in `src/lib/para/task-constants.ts`. A drift between them makes the archive gate and the dashboards count different tasks as open.

The `activity` column holds a JSON array of `{ at, action, by, detail? }`. The entry shapes are typed in `src-tauri/sidecar/para/activity-types.mjs`.

### Task change notifications

The UI learns about task writes through the `orion://task/changed` window event:

- The Tauri commands in `commands/task.rs` emit it after each create, update, complete and delete. The frontend wrappers in `src/lib/ipc/task-commands.ts` also dispatch a `para-entity-synced` DOM event after each mutation.
- The invoke-bridge handlers in `task_invoke.rs` emit no window event themselves, so a `manage_task` write produces neither event.
- `runPiToolCompleteSideEffects` (`src-tauri/sidecar/engine/pi-tool-complete-side-effects.mjs`) emits a `taskDataChanged` event with `taskId: 'refresh-all'` after a successful Bash command that starts with `orion para (plan-task|queue|execute|create|update|complete|delete)` (the regex is anchored, so a command such as `cd x && orion para update ...` does not match) (`isTaskParaCommand` in `lib/para-command-detect.mjs`). The chat reader in `registry/routing.rs` re-emits it as `orion://task/changed`.

## Which store wins

| Disagreement | Behaviour |
|---|---|
| Task data | SQLite only. Nothing on disk to disagree with. |
| Manifest edited by an agent `Write`/`Edit` vs the row | The `paraSync` path is built to re-read the manifest and overwrite the row's synced columns (file wins), but Orion's Pi `write` and `edit` tools never trigger it (see the next section). Nothing else re-reads an agent-edited `index.md` into the row; the initial scan re-syncs legacy `_meta.yaml` entities only. |
| Entity row says `archived` but the directory is outside `Archive/`, or the reverse | The status-drift detector reports it to the log. Nothing is changed. |
| Active row whose directory is gone | The frontend orphan sweep sets the row to `archived`. |

### paraSync: agent manifest edits to SQLite

1. **Sidecar detect.** After each Pi tool call ends, `runPiToolCompleteSideEffects` maps Pi's lowercase `write` and `edit` to `Write` and `Edit` and calls `handleToolCompleteWithParaSync` (`src-tauri/sidecar/para-sync-handler.mjs`) without awaiting it; errors are logged, never thrown.
2. **Filter.** The handler continues only when the tool is `Write` or `Edit`, did not error, and its input has a string `file_path`. It reads no other key. The input it receives is the raw Pi tool arguments (`event.args`, stored by the `tool_execution_start` handling in `engine/pi-session.mjs`), and Orion's Pi `write` and `edit` tools name their target `path` (`wrapWriteTool` and `wrapEditTool` in `engine/pi-sandbox/fs-wrappers.mjs` read `params.path`). So an agent manifest edit through those tools stops here and emits no `paraSync`; the steps below run only for a tool input that carries `file_path` (as the unit test `tests/unit/sidecar/engine/pi-session-para-sync.spec.ts` supplies). It expands `~/`, requires the path inside the vault or `~/Orion` (`isWithinOrion` in `lib/paths.mjs`), takes the part after the vault root, skips `.orion/`, requires the basename `index.md` or `_meta.yaml`, and maps the first path segment (`Projects`, `Areas`, `Resources`, `Inbox`, `Archive`) to an entity type.
3. **Emit.** It stats the file and emits `{ type: 'paraSync', id, entityType, filePath, fileMtime }`. A failed stat emits nothing.
4. **Rust re-emit.** `SidecarEvent::ParaSync` in `src-tauri/src/sidecar/events.rs` decodes it. The chat reader (`registry/routing.rs`) re-emits it to the window as `orion://para/sync` with `conversationId`, `requestId`, `entityType`, `filePath`, `fileMtime`; an `error` field makes it log and drop the event instead. Desktop-mobile sync never forwards it (`sync/protocol/event_router.rs`).
5. **Frontend sync.** `useParaSync` (`src/hooks/useParaSync.ts`, mounted by `ParaProvider` once PARA is ready) listens for `orion://para/sync` and invokes `sync_para_entity` with `entityType` and `filePath`.
6. **Parse.** `sync_para_entity` (`commands/para.rs`) checks the path is inside the vault or `~/Orion`, reads the file mtime, parses with `read_manifest`, and requires a `name`. It returns `name`, `status`, `description`, `id`, every other field as an `extra` JSON string, and `path` collapsed to the entity directory by `bundle_dir_for_sync`. A missing file, read error or parse error returns `Err` with a `FILE_NOT_FOUND:`, `FILE_READ_ERROR:` or `YAML_PARSE_ERROR:` prefix.
7. **Upsert.** `upsertParaEntity` validates `extra` with a per-type Zod schema (falling back to `{}` on failure), uses the manifest `id` or generates one, repoints an existing row that has the same `id` at a different path (`cleanStaleIdConflict`), then runs `INSERT ... ON CONFLICT(path) DO UPDATE`. The update never changes `id`. The tables are `para_projects`, `para_areas`, `para_resources`, `para_inbox_items` and `para_contacts`. Any other `entityType`, including `archive`, logs a warning and writes nothing.
8. **Notify.** It dispatches a `para-entity-synced` DOM event. `useProjectContext` and several dashboard hooks listen for it; list them with `rg -n "para-entity-synced" src`.

`checkConflict` (`src/lib/para/conflict-detection.ts`) never blocks a sync: the file always wins. It logs a warning when the stored sync time is more than `CLOCK_SKEW_TOLERANCE_MS` after the file mtime. `upsertParaEntity` reads that time as `existing[0].synced_at` from `db.select`, which returns camelCase keys (`syncedAt`), so the value it passes is always `null` and the warning does not fire.

Writes made inside `operations.mjs` use `writeFileSync`, not a tool call, so they never produce `paraSync`. They update SQLite through the invoke bridge instead.

When `ORION_VAULT_INDEX_QUEUE_HOOKS=1`, the vault-index write guard (`classifyVaultIndexWriteIntent` in `src-tauri/sidecar/vault-index/write-guard.mjs`) denies an agent `Write` or `Edit` of `<ParaRoot>/<slug>/index.md` before the tool runs; the guard reads `path` as well as `file_path`, so it does apply to the Pi tools. The switch is off unless the environment sets it; see [vault-index.md](vault-index.md).

### Initial scan and orphan sweep

On first mount `useParaSync` runs `performInitialSync`:

1. `ensureJunctionSchema` heals the resource junction tables.
2. For each folder in `Projects/`, `Areas/`, `Resources/` and `Archive/` (hidden folders skipped) it calls `sync_para_entity` on `<folder>/_meta.yaml` (`META_YAML` in `src/lib/path-service.ts`) and upserts the result. A folder without `_meta.yaml` fails that call and is skipped at debug log level. Every writer in this doc creates fresh entities with `index.md` only, so the scan re-syncs only legacy `_meta.yaml` entities. `Archive/` folders map to type `archive`, which the upsert skips.
3. It reloads the project store if anything synced, then runs `checkForOrphans`.

`checkForOrphans` runs at the end of the initial scan, then 60 seconds after the listener is set up, then every 5 minutes. A timed run is skipped while the window is hidden; one catch-up run happens when the window shows again after a skip. It takes the `active` rows of `para_projects` and `para_areas`, lists the directories under `Projects/` and `Areas/`, and compares each row's `getProjectDir(path)` to that set. It does nothing when:

- the scan found no directories but the database has active rows,
- more than 5 rows are active and fewer than 30% were found on disk, or
- every active row would be an orphan while directories exist.

Otherwise it sets each orphan row to `archived` and reloads the project store. Migration 0055's trigger records each of those status changes.

## Status drift

### Audit trail

Migration 0055 (`applyMigration0055` in `src/db/migrations/runner.ts`) adds an `AFTER UPDATE OF status` trigger on `para_projects`, `para_areas` and `para_resources`. Each real status change inserts an `entity_changes` row with `change_type = 'status_change'` and `source = 'db_trigger'`, whichever connection made the change. An app archive therefore also writes a `system` row (Rust) or a `cli_archive` row (CLI). A `db_trigger` row with no app row beside it marks a change made outside the app's writers. Migration 0057 (`MIGRATION_0057_TRIGGER_TASKS` in `runner.ts`) adds the same trigger on `para_tasks` with entity type `task`.

### Detector

`detectStatusDrift` (`src-tauri/sidecar/para/status-drift-detector.mjs`) is read-only. It opens the database with `readOnly: true` and never writes.

1. Returns `disabled` when `ORION_PARA_DRIFT_DETECT_DISABLED=1`, and `no_vault` when the vault root is missing.
2. Reads `id, name, status, path` from the three entity tables (a missing table is skipped and logged).
3. Resolves each `path` to a directory with `stripManifestSuffix`, joined to the vault root when relative.
4. Derives the filesystem status (`deriveFsStatus`): a missing directory is an orphan and is skipped; a directory with a path segment named `archive` (any case) is `archived`; otherwise it is `paused` when the manifest says `paused`, else `active`.
5. Reports drift only when "DB status is `archived`" and "directory is under `Archive/`" disagree. `completed`, `cancelled`, `dormant` and `paused` rows outside `Archive/` are not drift.
6. Returns `{ checked, drifts, orphans, reason }` with `reason` `clean`, `drift` or `error`.

The sidecar runs it in the `agents_reload` command handler in `src-tauri/sidecar/sdk-runner.mjs`, after the manifest migration. It uses `new_vault_root` and `new_db_path` from the command when present, and otherwise `ORION_VAULT_ROOT` and `ORION_DB_PATH`, read after `runAgentsReconcile` has run, and it is skipped when either is unknown. The result goes to the log only (`[para-drift]` lines). No event reaches the UI and no row is corrected. Which Rust paths send `agents_reload` (auth changes, vault switches, agent edits) is in [sidecar-command-reference.md](sidecar-command-reference.md).

## Manifest migration (`_meta.yaml` to `index.md`)

The migration has a database half and a filesystem half.

- **Database: migration 0054** (`applyMigration0054`) rewrites `path` in `para_projects`, `para_areas` and `para_resources` from a manifest file to its directory, by string only. The old values go to `_migration_0054_path_backup`. Contacts and inbox items keep file paths. See [migrations-log.md](migrations-log.md).
- **Filesystem: `runManifestMigration`** (`src-tauri/sidecar/para/manifest-runtime-migration.mjs`) converts each entity's `_meta.yaml` to `index.md`.

`runManifestMigration` runs in the same `agents_reload` handler, after the agents and MCP-index reconciles and before the drift detector, only when both a vault root and a database path are known. Its failures are logged and never block the handler.

1. Returns `disabled` when `ORION_PARA_MANIFEST_MIGRATION_DISABLED=1`, `no_vault` when the vault root is missing, and `marker_present` when `<vault>/.orion/para-manifest-migration/.migrated` exists.
2. Opens the database and reads `id, path` from the three entity tables. Directories with no row are not touched.
3. Classifies each entity: `index.md` present (skipped, and a leftover `_meta.yaml` is scheduled for cleanup), neither file (orphan, reported), or `_meta.yaml` only (to convert).
4. With `ORION_PARA_MANIFEST_MIGRATION_DRY_RUN=1` (or `dryRun: true`), logs the plan and writes nothing.
5. With nothing to convert, writes the marker with reason `noop`.
6. Copies every `_meta.yaml` it will touch to `.backup-<stamp>/<table>/<id>/`.
7. For each entity, wraps the raw `_meta.yaml` text in a `---` fence with an empty body and writes `index.md` atomically. It re-reads the file with `readManifest` and compares it to the parsed original. On a mismatch (for example a `---` line inside the YAML) it deletes the new `index.md`, leaves `_meta.yaml` in place and records the entity in `failed`. On a match it moves `_meta.yaml` to `.archived-<stamp>/<table>/<id>/`.
8. Writes the marker only when `failed` is empty, so a later run retries failures.

A `_meta.yaml` that does not parse as YAML is recorded in `failed` and left in place. The migration never deletes an original `_meta.yaml`; the only file it removes is an `index.md` it wrote that failed the round-trip check. Originals are in the backup and archive folders under `<vault>/.orion/para-manifest-migration/`.

The marker is written even when no rows were found. Run against the wrong database, the migration would mark a vault done without converting it. The handler therefore resolves the database path the same way as the detector: `new_db_path` from the command, else `ORION_DB_PATH` read after `runAgentsReconcile`.

## Structural edges

PARA links are mirrored as rows in `memory_edges` so the knowledge graph can read them. The primary key is `(from_id, to_id, edge_type)` and strength is `0.5`.

| Link | Edge | Written by |
|---|---|---|
| Project to area (`para_projects.area_id`) | project `belongs_to` area | `reconcile_para_edges` |
| Task to project (`para_tasks.project_id`) | task `belongs_to` project | `reconcile_para_edges` |
| Resource to project (`para_resource_projects`) | resource `uses` project | `reconcile_para_edges`, and every link writer |
| Resource to area (`para_resource_areas`) | resource `references` area | `reconcile_para_edges`, and every link writer |

`reconcile_para_edges` (`src-tauri/src/memory/indexer.rs`) inserts all four kinds with source `yaml_sync` and `ON CONFLICT DO NOTHING`, only when both endpoints exist. `para_invoke.rs` and `task_invoke.rs` call it after every entity upsert, entity update, task create and task update (`reconcile_edges_best_effort`, errors logged). The resource is always `from_id`. Only resource-to-project and resource-to-area links have junction tables; `validate_link_pair` rejects any other pair.

Each link writer writes the junction row, then upserts the edge with `ON CONFLICT DO UPDATE` of strength, source and `updated_at`. A failed edge write does not fail the link: Rust and the UI log it, the CLI swallows it.

| Writer | File | Edge source |
|---|---|---|
| Agent tool `link_entities` | `handle_link_entities` in `para_invoke.rs` (via `edge_upsert_impl`) | `user` |
| CLI link | `cli/lib/para-inbox.mjs` via `upsertStructuralEdge` in `src-tauri/sidecar/para/structural-edges.mjs` | `user` |
| UI link and unlink | `linkResourceToProject`, `linkResourceToArea`, `unlinkResourceFromProject`, `unlinkResourceFromArea` in `src/lib/para/queries/relations.ts` | `user`, or `yaml_sync` when the link source is `yaml` |

`structural-edges.mjs` and `relations.ts` must keep the same SQL shape, so a link made from the CLI and one made from the UI produce identical rows. Unlinking from the UI deletes the matching edge. Archiving keeps edges.

`reconcile_para_edges` only inserts. When `task_update` or `para_update_entity` changes a task's `project_id` or a project's `area_id`, the new `belongs_to` edge is added and the edge to the old parent stays. An archive with `openTaskAction: 'move'` re-parents tasks without running the reconcile, so their new edges appear on the next reconcile. The production sites that delete structural edges are:

| Site | Deletes |
|---|---|
| `handle_task_delete` (`task_invoke.rs`), `deleteTask` (`cli/lib/para-write.mjs`) | Every edge with the deleted task at either end |
| `deleteEntityWithCleanup` (`src/lib/para/queries/mutations.ts`) | Every edge with the deleted project, area or resource at either end |
| UI unlink in `relations.ts` | The one mirrored edge |
| `reconcile_orphans` (`src-tauri/src/memory/indexer.rs`) | Edges whose `proj_`, `area_`, `res_` or `task_` endpoint no longer has a row |

List every edge delete site, including the wikilink and inferred-edge prunes that do not touch structural edges, with `rg -n "DELETE FROM memory_edges" src src-tauri/src src-tauri/sidecar -g "!node_modules"`. `deleteStructuralEdge` in `structural-edges.mjs` also deletes one edge, but nothing imports it.

`ensure_junction_schema` (Rust), `ensureJunctionSchema` (CLI and frontend) create the two junction tables if missing and add any of `source`, `last_synced_at` and `relationship` that a table lacks. They never drop or recreate a table.

## Changing this code safely

- **New manifest field.** Add it to `buildMetaYaml`. If it needs a column, also add it to the `para_upsert_entity` argument handling, the `handle_update_entity` allowlist, the per-type tracked-field list in `para_invoke.rs`, the matching Zod schema and `INSERT` in `useParaSync.ts`, and the CLI insert in `cli/lib/para-entity.mjs`. A field missing from the update allowlist is dropped without an error.
- **New manifest reader.** Use one of the three `readManifest` copies and pick `index.md` before `_meta.yaml`. Do not parse a whole `index.md` as YAML: the body either breaks the parse or leaks keys.
- **Writing an existing manifest.** Rewrite the format on disk and keep the `index.md` body. Never add a second manifest beside the first.
- **New archive path.** Route it through `archive_entity_fs_core`. A second implementation has to repeat the open-tasks gate, the destination rule, the overwrite guard, the single transaction and the move rollback, as the CLI does.
- **Task status values.** Change the Rust mappings and `taskStatusSqlCase` together.
- **New writer of `para_*` status.** The 0055 trigger audits it automatically; write an app-attributed `entity_changes` row as well, or the change looks like raw SQL.
- **New `paraSync` field.** Follow the six-site checklist under **Add IPC Event Type** in [AGENTS.md](../../AGENTS.md) and [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md).
- **Switches.** `ORION_PARA_MANIFEST_MIGRATION_DISABLED`, `ORION_PARA_MANIFEST_MIGRATION_DRY_RUN` and `ORION_PARA_DRIFT_DETECT_DISABLED` are listed in [../development/environment-variables.md](../development/environment-variables.md).

## Key files

| Path | Owns |
|---|---|
| `src-tauri/sidecar/para/operations.mjs` | Agent-side entity create, update and archive, inbox, captures, manifest and `CLAUDE.md` builders |
| `src-tauri/sidecar/para/constants.mjs` | Categories, entity types, id prefixes, `toSlug`, `generateId` |
| `src-tauri/sidecar/para/manifest-frontmatter.mjs` | Sidecar both-format manifest reader |
| `src-tauri/sidecar/para/manifest-runtime-migration.mjs` | `_meta.yaml` to `index.md` conversion, `stripManifestSuffix` |
| `src-tauri/sidecar/para/status-drift-detector.mjs` | Read-only DB vs filesystem archive-status check |
| `src-tauri/sidecar/para/structural-edges.mjs` | Node edge mirror for CLI links |
| `src-tauri/sidecar/para/activity-types.mjs` | Typedefs for `para_tasks.activity` entries |
| `src-tauri/sidecar/para-sync-handler.mjs` | `paraSync` detection and emit |
| `src-tauri/sidecar/engine/pi-tool-complete-side-effects.mjs` | Runs the `paraSync` and `taskDataChanged` side effects after Pi tool calls |
| `src-tauri/sidecar/memory/tools.mjs` | `manage_entity`, `manage_task`, `manage_inbox`, `link_entities` tools |
| `src-tauri/sidecar/cli/lib/para-entity.mjs` | CLI entity create, update and archive |
| `src-tauri/sidecar/sdk-runner.mjs` | `agents_reload` handler that runs the migration and the detector |
| `src-tauri/src/sidecar/registry/para_invoke.rs` | Rust entity, link, inbox and archive handlers, archive writer of record |
| `src-tauri/src/sidecar/registry/task_invoke.rs` | Rust task handlers, the `para_tasks` writer |
| `src-tauri/src/sidecar/registry/memory_invoke.rs` | Dispatch of `para_*` and `task_*` invoke commands |
| `src-tauri/src/commands/para.rs` | `sync_para_entity`, `rename_project`, `para_move_directory`, path checks |
| `src-tauri/src/commands/task.rs` | Task Tauri commands and `orion://task/changed` |
| `src-tauri/src/commands/archive.rs` | Archive destination and UI archive and restore |
| `src-tauri/src/para/frontmatter.rs` | Rust both-format manifest reader |
| `src-tauri/src/memory/indexer.rs` | `reconcile_para_edges` |
| `src/hooks/useParaSync.ts` | `orion://para/sync` listener, initial scan, orphan sweep |
| `src/lib/para/manifest-frontmatter.ts` | Frontend both-format manifest reader |
| `src/lib/para/project-path.ts` | `getProjectDir` |
| `src/lib/para/create-project.ts`, `src/lib/para/areas.ts` | UI project create and default areas |
| `src/lib/para/queries/relations.ts` | UI link and unlink with edge mirror |
| `src/db/migrations/runner.ts` | Migrations 0054 (path to directory) and 0055 (status audit triggers) |

## Related docs

- [vault-directory-conventions.md](vault-directory-conventions.md): what lives where in the vault
- [task-runs.md](task-runs.md): task runs, comments, mentions and autopilots
- [orion-cli.md](orion-cli.md): the `orion para` command group
- [vault-index.md](vault-index.md): how manifests feed the vault index
- [hooks.md](hooks.md): the manifest validator hook
- [memory-runtime.md](memory-runtime.md): the invoke bridge and memory tables
- [sidecar-command-reference.md](sidecar-command-reference.md): the `agents_reload` command
- [migrations-log.md](migrations-log.md): migrations 0054, 0055 and 0057
