> Last verified against code: **2026-11-11**.

# Frontend database layer

This doc explains how the Next.js webview reads and writes the Orion SQLite database: the `src/db/` module, how the connection opens and follows the signed-in profile, the query helpers that run raw SQL, the data the webview reaches through Rust commands instead, and how errors and transactions behave. Read it before you add a query, a table read or a new persistence module in `src/`. Which file is the active database, and how Rust and the sidecar learn it, is in [active-database-authority.md](active-database-authority.md). Migration authoring is in [../development/migrations.md](../development/migrations.md); the per-migration history is in [migrations-log.md](migrations-log.md). The on-disk profile and vault paths are in [vault-path-model.md](vault-path-model.md).

## The shape of the layer

The webview talks to SQLite through `@tauri-apps/plugin-sql` (registered in `src-tauri/src/lib.rs` as `tauri_plugin_sql::Builder::new().build()`). `src-tauri/capabilities/default.json` grants `sql:allow-load`, `sql:allow-execute` and `sql:allow-select`.

Drizzle is used for table definitions and TypeScript types only. No module outside `src/db/schema/` imports `drizzle-orm`, so there is no Drizzle query builder at runtime. Check it with:

```bash
rg -n "drizzle-orm" src -g "!src/db/schema/**"
```

(no output). Every query is a raw SQL string with `?` placeholders, sent through the `db` singleton.

| Module | Owns |
| --- | --- |
| `src/db/index.ts` | The `@/db` barrel: re-exports the schema, the types, `getDatabase` / `getVaultDatabase` / `resetDatabase` / `setDatabase`, the init functions, and `db` / `OrionDatabase`. |
| `src/db/connection.ts` | The one underlying plugin connection (`dbInstance`) and the path it points at (`dbCurrentPath`). `getDatabase`, `getVaultDatabase`, `closeDatabase`, `getCurrentDbPath`, the test hooks, and the in-memory stub. |
| `src/db/client.ts` | `OrionDatabase` and its exported singleton `db`: connection state, init, `select`, `execute`, `close`, `healthCheck`. |
| `src/db/init.ts` | `INIT_PRAGMAS`, baseline table creation, the migration call, seeding, and config verification. |
| `src/db/types.ts` | `IDatabase`, `DbConnectionState`, `DbConfigResult`, `DbHealthStatus`. |
| `src/db/schema/` | One Drizzle file per table group, plus `id-generator.ts`; `index.ts` is the barrel. |
| `src/db/migrations/` | The runner and its artifacts. See [../development/migrations.md](../development/migrations.md). |

## Opening the database

The database opens inside the signed-in tree. `AppShell` (`src/components/layout/AppShell.tsx`) renders `SignInScreen` when there is no user; otherwise it nests `VaultProvider key={authUser.uid}` > `DatabaseProvider` > `ParaProvider` > `OnboardingGate` > `AppShellContent`.

1. `VaultProvider` (`src/components/providers/VaultProvider.tsx`) calls `ensureVaultDirs(uid)` (Rust `ensure_vault_dirs`), then `setActiveVault(uid)` (Rust `set_active_vault`), then stores the `VaultPaths` that `ensureVaultDirs` returned with `useVaultStore.setVault`. `VaultPaths.dbPath` is the profile database, `profile_root.join(DB_FILENAME)` in `src-tauri/src/vault/paths.rs`. After storing the paths it calls `check_vault_migration_needed`; when that returns true it shows `VaultMigrationScreen` first and re-runs activation afterwards, and when the check itself throws it carries on as if no migration were needed. If `ensureVaultDirs` or `setActiveVault` fails it shows its own error screen and never renders `DatabaseProvider`. The full activation sequence is in [vault-path-model.md](vault-path-model.md).
2. `DatabaseProvider` (`src/components/providers/DatabaseProvider.tsx`) reads `useVaultStore((s) => s.paths?.dbPath)`. With no path it does nothing.
3. If `db.isReadyForVaultPath(dbPath)` is true (state `connected` and `getCurrentDbPath()` equals the path), it skips the reopen, re-registers the request registry shutdown hook and goes straight to `ready`. The initial state is also `ready` in that case, so a remount does not flash the loading screen.
4. Otherwise it sets `initializing`, calls `db.close()`, then `db.initWithVaultPath(dbPath)`.
5. `OrionDatabase._doInit` throws if `window.__TAURI__` is missing, calls the Rust command `db_ensure_dir` (creates the app data directory), gets the connection from `getVaultDatabase(dbPath)` (`Database.load("sqlite:" + dbPath)`), then runs `initializeDatabaseWithConnection` and `verifyConfig`.
6. `DatabaseProvider` initializes the request registry and its shutdown hook, then sets `ready` and renders children.
7. After the first paint a deferred effect runs, in order: `useOnboardingTourStore.getState().hydrate()`, `reconcileCatalogWithStatic()` (failure logged), `subscribeToCheckpointEvents()`, `registerParaCommands()`, `subscribeToSkillChangedEvents()`.

`useDatabaseStatus()` exposes `{ state, retry }` to children and throws when called outside `DatabaseProvider`.

### What init does

`initializeDatabaseWithConnection` (`src/db/init.ts`) serialises callers through a module-level `_initLock`, so a second concurrent call awaits the first. `_doInitialize` then:

1. Runs `INIT_PRAGMAS`: `journal_mode = WAL`, `foreign_keys = ON`, `synchronous = NORMAL`, `busy_timeout = 15000`, `cache_size = -64000`, `temp_store = MEMORY`.
2. Runs `createTables` only when one of `conversations`, `messages`, `session_index` is missing.
3. Runs `applyMigrations(db)`.
4. Runs `seedDefaultAreas`, `seedOnboardingProject`, `normalizeDbPaths` and `migrateYamlIds`. Each failure is logged and init continues.
5. Reads `PRAGMA journal_mode` and `PRAGMA foreign_keys`, and throws `Database init incomplete. Missing tables: ...` if a core table is missing.

`verifyConfig` then fails init unless WAL is on, foreign keys are on and all three core tables exist. Steps 2 and 3 are described in full in [../development/migrations.md](../development/migrations.md).

## The `db` singleton

`db` (`src/db/client.ts`) is the only handle feature code should use. Its state machine is `DbConnectionState`: `disconnected`, `connecting`, `connected`, `error`.

| Method | Behaviour |
| --- | --- |
| `init()` | Lazy init with no vault path. Returns the in-flight promise if one exists, returns at once when `connected`, throws `Database initialization failed previously. Call close() to reset.` when in `error`. Opens through `getDatabase()`, which is the legacy root database (see below). |
| `initWithVaultPath(path)` | Same guards, opens through `getVaultDatabase(path)`. |
| `select<T>(sql, params)` | Calls `init()`, runs the query, then renames every result key from snake_case to camelCase (`/_([a-z])/g`). |
| `execute(sql, params)` | Calls `init()`, runs the statement, returns nothing. |
| `close()` | Awaits any in-flight init, resets state to `disconnected`, then calls `closeDatabase()`. This is also the only way out of `error`. |
| `isReadyForVaultPath(path)` | The fast-path check used by `DatabaseProvider`. |
| `healthCheck()` | Calls the Rust command `db_health_check` (`src-tauri/src/commands/db.rs`). It checks the Rust active database path from `crate::db::get_active_db_path()`, or the app data `DB_FILENAME` when none is set, not the webview's own connection path. It reports the path, whether the file exists and its size. When the file exists, `journalMode` and `foreignKeysEnabled` are the fixed values `"wal"` and `true`, not read from the database. Nothing in `src/` calls it: `rg -n "healthCheck\(" src` matches only the definition. |

### The camelCase rule

`db.select` rewrites keys, so a row type must use camelCase field names: `created_at` arrives as `createdAt`, `area_id` as `areaId`, `open_count` as `openCount`. Single-word columns are unchanged. The Drizzle row types (`ParaProject`, `ParaTask` and the rest) are camelCase, which is why `db.select<ParaProject>("SELECT * FROM para_projects ...")` type-checks and matches at runtime. A row interface written with snake_case keys compiles, but every multi-word field reads `undefined` at runtime. The rewrite applies to `db.select` only; a raw `IDatabase` from `getDatabase()` or `getVaultDatabase()` returns the column names as SQLite reports them.

`db.execute` does not rewrite anything: parameters are positional and column names in the SQL stay snake_case.

## Following the active profile

`connection.ts` holds exactly one plugin connection and remembers its path.

| Call | When the current connection is reused | Otherwise |
| --- | --- | --- |
| `getVaultDatabase(path)` | `dbCurrentPath === path` | Closes the current connection, loads `sqlite:<path>`, sets `dbCurrentPath = path`. |
| `getDatabase()` | `dbCurrentPath === null` | Closes the current connection, logs a warning that no vault path was given, loads the relative `sqlite:orion.db` (the legacy root database, not the profile database), sets `dbCurrentPath = null`. `tauri-plugin-sql` resolves a relative path against `app_config_dir()`, which on macOS and Windows is the same directory as the app data directory that holds Rust's root `orion.db`. |

Account changes move the connection as follows:

- **Sign-out.** `resetAllStores()` (`src/lib/store-reset.ts`) calls `closeDatabase()` first, then resets the stores. `closeDatabase` calls the handle's `close()`, logs and swallows any error, and clears `dbInstance` and `dbCurrentPath`. It does not touch the `OrionDatabase` singleton's own `state` or `db` fields, so the singleton stays `connected` and a `db.select` or `db.execute` that runs before the next `DatabaseProvider` init uses the closed handle. The next init recovers, because `getCurrentDbPath()` is now `null` and the fast path does not apply. Store resets are in [frontend-stores.md](frontend-stores.md).
- **Account switch.** `VaultProvider` is keyed by UID, so the whole tree, `DatabaseProvider` included, remounts. `getCurrentDbPath()` no longer matches, so `DatabaseProvider` runs `db.close()` and `initWithVaultPath` for the new path. `init.ts` runs PRAGMAs, migrations and seeding again on that file.
- **Sign-out in progress.** When `paths` is cleared, `DatabaseProvider` skips init rather than reopening the root database.
- **Lazy access.** Any `db.select` or `db.execute` that runs before `DatabaseProvider` has opened the profile database calls `init()` and opens the root `orion.db` instead, and runs migrations on it. `DatabaseProvider` then closes that and opens the profile database. Code outside the `DatabaseProvider` subtree must not query `db`.

The webview never reads the Rust active-database publication; it learns its path only from `VaultPaths.dbPath`. Rust opens its own rusqlite connections to the same file (see [active-database-authority.md](active-database-authority.md)), so the webview and Rust are separate writers on one WAL database.

### Outside Tauri

`connection.ts` falls back to an in-memory stub (`createInMemoryDatabase`) when the plugin import or `Database.load` throws, and outside Tauri. The stub knows only `conversations`, `messages` and `session_index`, and does pattern matching on `INSERT INTO`, `DELETE FROM ... WHERE id = ?` and `FROM <table>`; it does not execute SQL. `OrionDatabase._doInit` refuses to run outside Tauri, and `DatabaseProvider` skips init there and renders children as `ready`. Inside Tauri, a stub connection cannot pass init: at the latest, the final table check finds no core tables and throws.

## Who reads and writes what

The webview reaches the database two ways. Direct SQL through `db` is used for PARA entities, canvas persistence and the service-connection cache. Conversation, session, task-write and preference state goes through Rust commands, which run on Rust's own connections to the active database. List the direct-SQL modules with:

```bash
rg -l "from ['\"]@/db(/client)?['\"]" src
```

A few matches import only a type (for example `src/lib/para/areas.ts`). The init-time seeders (`seedDefaultAreas`, `seedOnboardingProject`, `normalizeDbPaths`, `migrateYamlIds`) do not use the `db` singleton; `_doInitialize` passes them the raw `IDatabase`, so their `select` results keep snake_case keys.

| Data | Path | Code |
| --- | --- | --- |
| PARA projects, areas, resources, inbox, contacts, relations, aggregates, home stats | Direct SQL | `src/lib/para/queries/` (barrel `index.ts`), `src/lib/para/relations.ts`, `src/lib/para/archival.ts`, `src/hooks/useParaSync.ts`, `src/hooks/useGettingStarted.ts`, `src/components/library/contacts/ContactEditDialog.tsx` |
| PARA task reads | Direct SQL | `src/lib/para/queries/tasks.ts` |
| PARA task create, update, complete, delete | Rust commands `create_task`, `update_task`, `complete_task`, `delete_task` | `src/lib/ipc/task-commands.ts` |
| Conversations, messages, session rows, titles, project moves, runtime identity, deletion | Rust commands (`save_conversation_turn`, `get_or_create_conversation`, `create_session`, `ensure_session_row`, `update_runtime_identity`, `delete_conversation` and others) | `src/lib/ipc/conversation.ts`, `src/lib/ipc/session.ts` |
| User preferences | Rust commands `get_preference`, `set_preference`, `get_all_preferences`, `reset_all_preferences` | `src/lib/ipc/preferences.ts` |
| Canvas state and named canvas artifacts, page versions | Direct SQL | `src/lib/canvas/canvas-persistence.ts`, `src/lib/canvas/artifact-persistence.ts`, `src/lib/canvas/version-history.ts` |
| Service catalog, connection and account cache | Direct SQL | `src/lib/ipc/connection-cache.ts`, `src/lib/ipc/catalog-reconciler.ts` |
| First-run seeding and repair | Direct SQL during init | `src/lib/para/areas.ts` (`seedDefaultAreas`), `src/lib/para/onboarding.ts` (`seedOnboardingProject`), `src/lib/para/db-normalize.ts`, `src/db/migrations/yaml-id-migration.ts` |

Two exceptions to the split write Rust-routed tables directly: the seeding code in `src/lib/para/onboarding.ts` inserts and updates `para_tasks` rows and writes `user_preferences` keys (`onboarding_project_seeded`, `onboarding_tour`, `onboarding_task_content_version`, `documentation_content_version`), and `src/lib/para/areas.ts` writes the `areas_seeded` key. List the Rust commands a wrapper calls with `rg -n "invoke(<[^>]*>)?\('" src/lib/ipc/<module>.ts`; the command surface itself is in [tauri-command-surface.md](tauri-command-surface.md). For the session tables and the rule that a `type` change updates both `session_index` and `conversations`, see [orion-session-tables.md](orion-session-tables.md) and [conversation-storage.md](conversation-storage.md).

### A second connection

`SessionStore` (`src/lib/sdk/session-store.ts`) tries to open its own plugin handle to `sqlite:orion.db` (the legacy root database, whatever profile is active) through `sqlModule.Database.load`, and creates a `sessions` table there; if that export is missing or the load throws, it falls back to in-memory storage. `getSessionStore()` appears in `src/` only in its definition and the re-export in `src/lib/sdk/index.ts` (`rg -n "getSessionStore" src`). Do not build on it; use `db`.

## Errors and transactions

There is no shared error convention for query helpers. Each module chooses:

- Most PARA read helpers (for example `getActiveProjects` in `src/lib/para/queries/projects.ts`) catch, log and return `[]` or `null`, so a failed query renders as empty data.
- `loadCanvasState` returns `null` on error; the `connection-cache.ts` list readers return `[]`, `getCacheAge` returns `null`, and its writers log and swallow.
- `artifact-persistence.ts` and the PARA mutation helpers (`upsertProject`, `upsertArea`, `deleteEntityWithCleanup`) do not catch; errors reach the caller. The one exception is the final `memory_edges` prune in `deleteEntityWithCleanup`, which logs and continues. `deleteEntityWithCleanup` also throws before any delete when `canDeleteEntity` reports blockers; a failed blocker query counts as a blocker, so the delete is refused rather than run unchecked.

Feature code does not use transactions. Multi-statement writes run as separate `execute` calls with no atomicity: `upsertProject` and `upsertArea` delete a stale row and then insert; `writeConnectionCache` upserts rows one by one and then deletes the rest; `deleteEntityWithCleanup` deletes junction rows, the entity, then `memory_edges`. A failure part-way leaves the earlier statements applied. The only `BEGIN TRANSACTION` / `COMMIT` / `ROLLBACK` sequences in `src/` are inside `src/db/migrations/runner.ts` (migrations 0036 and 0044). Check with:

```bash
rg -n "'(BEGIN TRANSACTION|COMMIT|ROLLBACK)'" src
```

## Failure behaviour

| Failure | What the user sees |
| --- | --- |
| Init throws (plugin load, migration, missing core table, WAL or foreign keys off) | `DatabaseProvider` shows "Database Error" with the message and a Retry button. Retry runs `initDb` again, whose `db.close()` clears the `error` state. |
| `set_active_vault` or `ensure_vault_dirs` fails | `VaultProvider` error screen; the database is never opened. |
| A seeding or repair step fails | Logged warning; startup continues. |
| A read helper fails | Usually logged and shown as empty data (see above). |
| `close()` on the plugin handle fails | Logged warning; the module still forgets the handle. |

## Changing the layer safely

- **New query.** Put it in the feature's persistence module (`src/lib/para/queries/<area>.ts` and export it from the barrel, or the canvas or IPC module that owns the table). Use `db.select<T>` with a camelCase `T`, ideally a Drizzle row type from `@/db/schema`. Use `?` placeholders; never interpolate values into SQL.
- **New table or column.** Add the `applyMigrationNNNN` function in `src/db/migrations/runner.ts` following [../development/migrations.md](../development/migrations.md), then add or update the Drizzle definition in `src/db/schema/` and export it from `src/db/schema/index.ts`. The Drizzle file produces no DDL at runtime; it only gives types, so it can drift from the real table without any build error. If Rust reads the table, see the `ensure_required_tables` rule in [active-database-authority.md](active-database-authority.md).
- **Tables Rust writes.** Conversations, sessions, task writes and preferences go through a Rust command. Add or extend the command rather than writing the table from the webview.
- **Multi-statement writes.** There is no transaction helper. If partial application would corrupt state, make each statement idempotent or route the write through a Rust command.
- **Query timing.** Only query `db` from components and hooks under `DatabaseProvider`, or from code they call. Earlier calls open the root database.
- **Tests.** Tests replace the connection with `setDatabase()` / `resetDatabase()` from `src/db/connection.ts`, or mock `@/db` with `vi.mock`.

## Key files

| Path | Owns |
| --- | --- |
| `src/db/client.ts` | `OrionDatabase`, the `db` singleton, camelCase key mapping |
| `src/db/connection.ts` | The single plugin connection, path tracking, root vs profile open, in-memory stub |
| `src/db/init.ts` | `INIT_PRAGMAS`, baseline tables, migration call, seeding, `verifyConfig` |
| `src/db/types.ts` | `IDatabase` and the status types |
| `src/db/index.ts` | `@/db` barrel |
| `src/db/schema/index.ts` | Drizzle table definitions and row types |
| `src/components/providers/DatabaseProvider.tsx` | Webview open sequence, fast path, loading and error screens, deferred post-init work, `useDatabaseStatus` |
| `src/components/providers/VaultProvider.tsx` | Vault activation that supplies `dbPath` |
| `src/lib/store-reset.ts` | `resetAllStores`, which closes the connection on sign-out |
| `src/lib/para/queries/` | PARA query and mutation helpers |
| `src/lib/canvas/canvas-persistence.ts`, `src/lib/canvas/artifact-persistence.ts`, `src/lib/canvas/version-history.ts` | Canvas persistence |
| `src/lib/ipc/connection-cache.ts` | Service catalog and connection cache |
| `src-tauri/src/commands/db.rs` | `db_ensure_dir`, `db_health_check`, `db_get_path` |
| `src-tauri/capabilities/default.json` | The `sql:` permissions granted to the webview |

## Related docs

- [active-database-authority.md](active-database-authority.md): which file is active and how Rust and the sidecar learn it
- [../development/migrations.md](../development/migrations.md): how migrations run and how to add one
- [migrations-log.md](migrations-log.md): per-migration history
- [vault-path-model.md](vault-path-model.md): profile and vault paths
- [orion-session-tables.md](orion-session-tables.md): `conversations`, `session_index` and related tables
- [conversation-storage.md](conversation-storage.md): Pi JSONL versus SQLite
- [tauri-command-surface.md](tauri-command-surface.md): the Rust commands the webview calls
- [frontend-stores.md](frontend-stores.md): Zustand stores and `resetAllStores` on sign-out
