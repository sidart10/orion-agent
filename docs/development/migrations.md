> Last verified against code: **2026-11-11**.

# Authoring database migrations

This doc is the procedure for changing a database schema in Orion: the app-side SQLite database (one per profile, migrated by the frontend at startup) and the Worker's Cloudflare D1 database. It covers what actually executes, the steps in order, the rules the runner relies on, and the mistakes that break existing installs. It is for anyone adding a table, column, index, trigger or data fix. How the webview opens the database and runs queries (`OrionDatabase`, the connection layer) is in [frontend-database-layer.md](../architecture/frontend-database-layer.md); which file is the active database, the 0063 identity row and the `DbState` publication are in [active-database-authority.md](../architecture/active-database-authority.md). The per-migration history is in [migrations-log.md](../architecture/migrations-log.md); CI jobs that run the specs named here are in [ci-pipeline.md](ci-pipeline.md); Worker billing rules are in [billing-pipeline-invariants.md](../architecture/billing-pipeline-invariants.md).

## App database: what executes

Only TypeScript executes app migrations. The entry points are `initializeDatabase` and `initializeDatabaseWithConnection` in `src/db/init.ts`; `OrionDatabase._doInit` in `src/db/client.ts` calls the second with the connection from `src/db/connection.ts`. `_doInitialize` runs, in order:

1. The `INIT_PRAGMAS` list (WAL, foreign keys, busy timeout and others).
2. `createTables`, only when one of `conversations`, `messages`, `session_index` is missing. It splits the `initialSchema` string from `src/db/migrations/sql.ts` on `--> statement-breakpoint` and rewrites each `CREATE TABLE` / `CREATE INDEX` / `CREATE UNIQUE INDEX` to `IF NOT EXISTS`.
3. `applyMigrations(db)` from `src/db/migrations/runner.ts`.
4. Non-fatal seeding and repair: `seedDefaultAreas`, `seedOnboardingProject`, `normalizeDbPaths`, `migrateYamlIds`. Each logs a warning on failure and startup continues.
5. A check that the three core tables exist. A missing one throws `Database init incomplete`.

`initializeDatabaseWithConnection` holds a module-level `_initLock`, so a second concurrent call (React Strict Mode double mount) awaits the first instead of racing it.

### Executed files versus artifacts

| Path | Executed at runtime? | Role |
|---|---|---|
| `src/db/migrations/runner.ts` | Yes | Every `applyMigrationNNNN` function, `applyMigrations()`, `LATEST_MIGRATION_VERSION`. |
| `src/db/migrations/sql.ts` | Yes, fresh databases only | `initialSchema`, the baseline DDL that `createTables` runs. Returning installs never run it again. |
| `src/db/migrations/yaml-id-migration.ts` | Yes | `migrateYamlIds`, a one-time PARA id data fix called from `init.ts`. |
| `src/db/migrations/NNNN_<name>_up.sql` / `_down.sql` | No | Reviewable artifacts (a few, such as `0033_add_project_external_path.sql`, have no suffix; many numbers have no down file). Vitest specs read them, and some Rust `#[cfg(test)]` modules compile them in with `include_str!` (for example `src-tauri/src/commands/session_lineage.rs` loads `0062_session_lineage_operations_up.sql`). No runtime code loads them. |
| `src/db/migrations/NNNN_<name>.ts` (early numbers) | No | Modules that model old migrations for their specs. `src/lib/para/search.ts` imports one type from `0007_add_para_fts5.ts`; no function from these files runs at startup. |
| `src/db/migrations/0000_*.sql`, `0001_omniscient_kitty_pryde.sql`, `meta/` | No | drizzle-kit output from the original baseline. |
| `src/db/schema/*.ts` (exported from `src/db/schema/index.ts`) | No DDL | Drizzle table definitions used for TypeScript types. |

`init.ts` imports only `sql.ts`, `runner.ts` and `yaml-id-migration.ts` from the migrations folder. Not every number has an apply function; list the chained ones with:

```bash
rg -o "await applyMigration[0-9]{4}\(db\);" --no-filename src/db/migrations/runner.ts
```

## How `applyMigrations()` decides what to run

`schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))` records applied versions. `applyMigrations()` first runs one query that reads `MAX(version)`, the count of versions 48 and 49 (`backfilled`), and the count of versions 56 to 63 (`required_current`). If that query throws (no table yet), all three are 0. Then:

| Condition | What runs |
|---|---|
| `MAX >= LATEST_MIGRATION_VERSION` and `backfilled >= 2` and `required_current >= 8` | Fast path: `applyMigration0063`, `0064`, `0065`, then return. |
| `MAX >= LATEST_MIGRATION_VERSION` and `backfilled >= 2` | Repair path: `applyMigration0056` through `0065`, then return. |
| Anything else | Full chain: every chained `applyMigrationNNNN` from `0001` to `0065`, in order. |

`MAX(version)` is not the app's migration version. Rust writes its own rows into the same table before the runner runs (next section), including the marker versions 9009 and 9010. On a real install `MAX(version)` is therefore above `LATEST_MIGRATION_VERSION` whenever Rust's memory tables initialised, and the choice between the three paths depends on the two counts. A new migration that is chained only into the full chain never runs on a fully migrated install: those installs take the fast path and return before reaching it.

The 0063 function runs on every path because it re-validates the immutable `orion_database_identity` row and re-attests its guard triggers even when version 63 is already stamped (`attestCanonicalDatabaseIdentityTriggers`). It throws, and so fails startup, when the identity row or triggers are malformed. It never mints a replacement identity.

### Failure behaviour

An exception from any `applyMigrationNNNN` propagates out of `applyMigrations()`. Later migrations in the chain do not run, `_doInitialize` rejects, and `OrionDatabase` moves to state `error` (a retry needs `close()` first). A migration that stamps its version as its last statement (the shape of `applyMigration0064` and `applyMigration0065`) has no stamp after such a failure, so it runs again on the next launch.

## Who else writes `schema_migrations`

The Rust connection (`DbState` in `src-tauri/src/db/mod.rs`) opens the active database file with rusqlite: the root `orion.db` at boot, then the profile database once `set_active_vault` reconnects it. `DbState::new` (startup) and `DbState::reconnect` (vault switch) both call `ensure_required_tables` and then `memory::schema::ensure_memory_tables` (on reconnect, after the new connection is published):

| Writer | Rows it inserts | Tables it creates |
|---|---|---|
| `DbState::ensure_required_tables` | `2` | `schema_migrations`, `tool_permission_memory`, `mcp_tool_permissions` and other tables Rust commands need; `orion_database_identity` and its triggers via `ensure_active_database_identity`; `unrestricted_consent_receipts` via `unrestricted_consent::ensure_table`; `path_access_grants` via `path_grants::ensure_table`. |
| `memory::schema::ensure_memory_tables` | `MEMORY_SCHEMA_VERSION`, `ONE_TIME_WIPE_MARKER_VERSION`, `ENTITY_ID_BACKFILL_MARKER_VERSION` | All `memory_*` tables and the others in `MEMORY_TABLES`. These are not in the TypeScript runner. |

Print the current Rust values:

```bash
rg -n "MEMORY_SCHEMA_VERSION: i32|MARKER_VERSION: i32" src-tauri/src/memory/schema.rs
```

Consequences for authors:

- App and memory versions share one number space. A runner migration whose guard is `SELECT version FROM schema_migrations WHERE version = N` returns early if Rust has already stamped `N`. Before choosing a number, confirm it is not a value Rust writes, now or after a planned `MEMORY_SCHEMA_VERSION` bump. The current `MEMORY_SCHEMA_VERSION` already equals an app migration number (`0023`); `applyMigration0023` has no stamp probe (it catches `duplicate column` and `already exists` errors instead), so it still runs.
- Tauri commands can run before the TypeScript runner finishes. When Rust code reads a new table on its first use, give Rust the same DDL (`CREATE TABLE IF NOT EXISTS`, identical columns) as well. Migrations 0064 and 0065 do it in `ensure_required_tables` (through `unrestricted_consent::ensure_table` and `path_grants::ensure_table`); migration 0049 does it in `ensure_table` in `src-tauri/src/credentials/audit.rs`, which `log_credential_audit`, `prune_old_entries` and `recent_entries` each call first. Whichever side runs first creates the table and the other is a no-op.
- `get_schema_version` (`src-tauri/src/commands/conversation/active_requests.rs`) returns `COALESCE(MAX(version), 0)`, so it reports the highest row from any writer, not the app migration level.

The sidecar opens the database with its own SQLite handles and reads no version row. It sees schema only through its queries. Some readers treat `no such table` as empty, for example `loadActivePathGrantSnapshot` in `src-tauri/sidecar/permissions/rule-snapshot-store.mjs` and the query helper in `src-tauri/sidecar/sessions/queries.mjs`; others throw. A sidecar query against a column or table that an older profile lacks fails at query time, so ship sidecar readers in the same release as the migration, or make them tolerate the absence.

## Adding an app migration

1. **Pick the number.** `rg -n "LATEST_MIGRATION_VERSION =" src/db/migrations/runner.ts` gives the current value; use the next one, after checking the Rust-written versions above.
2. **Write `applyMigrationNNNN(db: IDatabase)` in `runner.ts`.** Follow the shape of `applyMigration0064` / `applyMigration0065`:
   1. Probe `SELECT version FROM schema_migrations WHERE version = NNNN` and return if present.
   2. Use `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `CREATE TRIGGER IF NOT EXISTS`.
   3. For `ALTER TABLE ... ADD COLUMN`, catch the error and continue only when the message contains `duplicate column` (as `applyMigration0003`, `applyMigration0044` and the local `addColumnIfMissing` used by 0051 do); rethrow anything else.
   4. Guard data updates so a re-run changes nothing (for example `applyMigration0047` updates only `value = 'false'` and seeds with `INSERT OR IGNORE`).
   5. Stamp last: `INSERT OR IGNORE INTO schema_migrations (version) VALUES (NNNN);`.
   Export the function if a spec will import it.
3. **Chain it in every path of `applyMigrations()`:** append `await applyMigrationNNNN(db);` to the full chain, to the repair path, and to the fast path, after `applyMigration0065`. Skipping the fast path means existing installs never get the migration.
4. **Bump `export const LATEST_MIGRATION_VERSION`** to NNNN. The spec helper parses this exact declaration form.
5. **Write the artifact pair** `src/db/migrations/NNNN_<name>_up.sql` and `NNNN_<name>_down.sql` by hand. The up file holds the same DDL as the runner, including the version insert. The down file deletes the `schema_migrations` row before dropping objects (see `0065_path_access_grants_down.sql`).
6. **Mirror Rust's needs.** If a Rust command reads the table, add identical DDL on the Rust side: in `DbState::ensure_required_tables`, or in an `ensure_table` the command calls before use (previous section).
7. **Update the Drizzle definition** in `src/db/schema/` and export it from `src/db/schema/index.ts` when TypeScript code reads the table through Drizzle types.
8. **Do not touch `sql.ts` for the change.** It only reaches fresh databases; every change must also be a chained migration or returning users never receive it.
9. **Add a spec and update the fast-path counts** (next section).
10. **Add a row to** [migrations-log.md](../architecture/migrations-log.md).

### Transactions

The runner's `db` is the `@tauri-apps/plugin-sql` handle from `src/db/connection.ts`; each `execute` / `select` is a separate call. The comment in `applyMigration0063` states that these calls may be served by different pooled SQLite connections, and 0063 avoids cross-call savepoints for that reason. Migrations 0036 and 0044 issue `BEGIN TRANSACTION` / `COMMIT` / `ROLLBACK` as separate `execute` calls. Do not rely on that pattern for atomicity in new work: make each statement idempotent and stamp last, so a partial apply is completed by the next run. When a migration rewrites existing rows, keep a forensic backup table as 0054 and 0057 do (`_migration_0054_path_backup`, `_migration_0057_status_backup`).

### Down migrations

Nothing executes `_down.sql` files. They are the reversibility record and are exercised only by specs (for example the 0065 spec runs up then down and checks the stamp is gone and is deleted before `DROP TABLE`). A rollback in production is a manual act against a specific profile database.

## Tests that guard the chain

| Spec | What it enforces |
|---|---|
| `tests/unit/db/startup-performance.spec.ts` | `LATEST_MIGRATION_VERSION` equals the highest `await applyMigrationNNNN(db);` in `applyMigrations()`; the fast path, repair path and full-chain selection. It pins exact `select` / `execute` call counts on the fast and repair paths, so adding a migration to those paths changes the expected counts. |
| `tests/helpers/migration-runner-source.ts` | `parseLatestMigrationVersion`, `applyMigrationsBody`, `highestChainedMigration`. Specs use these instead of hard-coding the latest version. |
| `tests/unit/db/migrations/0065-path-access-grants.spec.ts` | Template for a new migration spec: runs the function twice on `node:sqlite` (idempotency), compares the columns the `_up.sql` artifact creates with the runner's, checks that `src-tauri/src/path_grants.rs` contains the same `CREATE TABLE` and unique key, checks down ordering, and asserts `await applyMigration0065(db);` appears 3 times (every path). |
| `tests/unit/db/migrations/runner-atomicity.spec.ts` | 0044 atomic apply, rollback, and recovery from a partial apply, on a copy of the 0044 logic defined inside the spec (the runner does not export `applyMigration0044`). A change to the runner's 0044 is not caught here. |

List all migration specs with `rg -l -i migration tests/`. Run one with `npx vitest run tests/unit/db/startup-performance.spec.ts` under Node 22 (`.nvmrc`); the specs that use `node:sqlite` or `better-sqlite3` need it.

## Drizzle-kit scripts

`package.json` defines `db:generate` (`drizzle-kit generate`), `db:migrate` (`drizzle-kit migrate`), `db:studio` and `db:generate:ts`. None of them is part of the authoring procedure above:

- `drizzle.config.ts` sets `schema: './src/db/schema/index.ts'`, `out: './src/db/migrations'` and `dbCredentials.url: './orion-dev.db'`. `db:migrate` therefore targets `orion-dev.db`, not a profile database.
- `src/db/migrations/meta/_journal.json` ends at an entry tagged `0002_clear_human_cannonball`, and no `.sql` file with that tag exists. `db:generate` output is written into the migrations folder, where nothing executes it.
- `db:generate:ts` runs `db:generate` and then `scripts/generate-migration-ts.sh`, which takes the most recently modified `*.sql` in `src/db/migrations` (`ls -t ... | head -n 1`) and overwrites `sql.ts` with it. That replaces the fresh-install baseline with a single migration file, so `createTables` no longer creates the baseline tables on a new install. Do not run it.

## Worker database (D1)

The Worker binds one D1 database in `orion-worker/wrangler.toml`: binding `USAGE_DB`, `database_name = "orion-usage"`. Migrations live in `orion-worker/migrations/NNNN_<name>.sql` (`ls orion-worker/migrations`). There is no migration runner and no version table in Worker code (one table, `desktop_auth_credentials`, is created at request time by `ensureDesktopAuthCredentialTable` in `orion-worker/src/index.ts`), no `package.json` script for migrations, and no CI step that applies them (`rg -n --hidden "d1 execute|d1 migrations" .github` prints nothing). Each file is applied by hand, run from `orion-worker/`. The newer files carry the command in a `Run via:` header line, for example in `0019_plan_price.sql`:

```bash
npx wrangler d1 execute orion-usage --remote --file=migrations/0019_plan_price.sql
```

Not every file has that line, and the older headers omit `--remote` (`rg -n "Run via" orion-worker/migrations` lists them). Confirm which database the command targets before you run a header command as written. Running `wrangler d1 execute` against production, including read-only queries, is covered in [worker-operations.md](worker-operations.md). To add one:

1. Create the next-numbered file in `orion-worker/migrations/`, with a header comment stating what it changes, the deploy order, and the full apply command including `--remote`.
2. Prefer `IF NOT EXISTS` forms. `ALTER TABLE ... ADD COLUMN` is not idempotent and fails if the file is run twice, so record in the header whether the file is safe to re-run.
3. Apply it to the remote database before `npm run deploy` when the new Worker code reads the new columns. `handleSubscriptionStatus` in `orion-worker/src/billing.ts` selects `price_cents`; deploying that before `0019_plan_price.sql` makes the query fail on every `/subscription/status` call.
4. Update the Worker tests that create their own tables (`rg -l "CREATE TABLE" orion-worker/test`), and read [billing-pipeline-invariants.md](../architecture/billing-pipeline-invariants.md) before touching usage or billing tables.

`orion-worker/schema.sql` also exists; its status is an open owner decision. Treat `orion-worker/migrations/` as what has been applied.

## Mistakes that break existing installs

| Mistake | Effect |
|---|---|
| Chaining the new function only into the full chain | Fully migrated installs take the fast path and never run it. |
| Bumping `LATEST_MIGRATION_VERSION` without chaining, or the reverse | The `LATEST_MIGRATION_VERSION equals the highest migration chained` test in `startup-performance.spec.ts` fails. |
| Putting the change only in `sql.ts` | Fresh installs get it; returning installs never do. |
| Choosing a version Rust also writes | The stamp probe returns early and the migration is skipped. |
| Non-idempotent DDL (bare `CREATE`, unguarded `ALTER`, unguarded `UPDATE`) | A re-run after a partial apply throws, and every later launch fails at the same migration. |
| Stamping before the DDL | A crash leaves the version recorded with the schema missing; the migration never re-runs. |
| Rust command reading a new table without the defensive DDL | The command fails until the frontend runner has run on that profile. |
| Running `npm run db:generate:ts` | `sql.ts` is overwritten; fresh installs no longer get the baseline schema. |
| Deploying Worker code before its D1 migration | Queries against the missing columns fail in production. |

## Key files

| Path | Owns |
|---|---|
| `src/db/init.ts` | Startup sequence: pragmas, baseline tables, `applyMigrations`, seeding, core-table check. |
| `src/db/migrations/runner.ts` | Every app migration, the path selection in `applyMigrations()`, `LATEST_MIGRATION_VERSION`. |
| `src/db/migrations/sql.ts` | `initialSchema` baseline for fresh databases. |
| `src/db/migrations/*_up.sql`, `*_down.sql` | Non-executed artifacts read by specs. |
| `src/db/connection.ts`, `src/db/client.ts` | The plugin-sql handle the runner receives; `OrionDatabase` init and error state. |
| `src/db/schema/` | Drizzle table definitions (types only). |
| `src-tauri/src/db/mod.rs` | `DbState::new`, `reconnect`, `ensure_required_tables`, `ensure_active_database_identity`. |
| `src-tauri/src/memory/schema.rs` | `ensure_memory_tables` and the version numbers it writes. |
| `drizzle.config.ts`, `scripts/generate-migration-ts.sh` | drizzle-kit configuration and the `sql.ts` generator. |
| `tests/unit/db/startup-performance.spec.ts`, `tests/helpers/migration-runner-source.ts` | Chain and version guards. |
| `orion-worker/migrations/`, `orion-worker/wrangler.toml` | Worker D1 migrations and the D1 binding. |

## Related docs

- [migrations-log.md](../architecture/migrations-log.md): what each recent migration changed.
- [frontend-database-layer.md](../architecture/frontend-database-layer.md): `OrionDatabase`, the connection layer and the query helpers.
- [active-database-authority.md](../architecture/active-database-authority.md): the active database file, the 0063 identity row and the `DbState` publication.
- [worker-operations.md](worker-operations.md): deploying the Worker and running `wrangler d1 execute` against production.
- [orion-session-tables.md](../architecture/orion-session-tables.md): the session tables several migrations touch.
- [spec9-ticket-3b-active-database-cutover.md](../architecture/spec9-ticket-3b-active-database-cutover.md): the active-database publication contract that `DbState::new` and `DbState::reconnect` commit after the Rust-side schema checks.
- [ci-pipeline.md](ci-pipeline.md): where the specs above run.
- [local-setup.md](local-setup.md): Node 22 and the local stack.
