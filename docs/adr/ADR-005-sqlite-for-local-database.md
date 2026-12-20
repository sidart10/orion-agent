# ADR-005: SQLite for Local Database

## Status

Accepted. Amended: the database is per-profile (`profiles/{uid}/orion.db`), the Node sidecar is a third access path, and a desktop-mobile sync layer exists. See "Post-decision corrections" below.

## Date

2026-02-14

## Context

Orion Butler is a desktop application that stores conversations, messages, session state, PARA entities (projects, areas, contacts, inbox items, resources), tool permission memory, cron schedules, and user preferences. The database must work offline, require zero configuration, and ship with the application.

## Decision

Use **SQLite** as the local database, accessed via `@tauri-apps/plugin-sql` on the frontend and `rusqlite` (with bundled SQLite) on the Rust side.

Database initialization (`src/db/init.ts`) configures performance-oriented PRAGMAs:
- `journal_mode = WAL` for concurrent read/write
- `foreign_keys = ON` for referential integrity
- `synchronous = NORMAL` for balanced durability/performance
- `cache_size = -64000` (64MB page cache)
- `temp_store = MEMORY` for faster temp operations

Schema is defined via Drizzle ORM types (`src/db/schema/`) covering conversations, messages, session index, PARA entities (projects, areas, contacts, inbox items, resources), and more.

The Rust side (`rusqlite` 0.31 with `bundled` feature) handles memory operations, embedding storage (`sqlite-vec` 0.1.7-alpha.2 for vector search), and session indexing independently of the frontend. The database file is `orion.db`, loaded via `Database.load('sqlite:orion.db')`.

## Consequences

### Positive
- Zero infrastructure: no database server to install, configure, or maintain
- Works fully offline with no network dependency
- Single file (`orion.db`) is easy to back up and portable
- WAL mode allows concurrent reads during writes

### Negative
- No multi-device sync built in (would require a sync layer)
- Limited to single-writer concurrency (WAL helps but does not eliminate)
- Vector search via `sqlite-vec` is less mature than pgvector

### Neutral
- Two access paths: `@tauri-apps/plugin-sql` (frontend) and `rusqlite` (Rust backend)
- Migrations handled by custom runner (`src/db/migrations/runner.ts`), not Drizzle Kit

## Alternatives Considered

### PostgreSQL
Requires a running server process, installation, and configuration. Unacceptable for a desktop application where users expect zero setup.

### IndexedDB
Browser-only API, not accessible from Rust. Would limit data access to the frontend only and prevent Rust-side memory indexing and cron operations.

## References

- `src/db/init.ts` -- Database initialization and PRAGMA configuration
- `src/db/connection.ts` -- Connection management (`sqlite:orion.db`)
- `src/db/schema/` -- Drizzle schema definitions
- `src-tauri/Cargo.toml` -- `rusqlite = { version = "0.31", features = ["bundled"] }`
- `src-tauri/Cargo.toml` -- `sqlite-vec = "0.1.7-alpha.2"`

## Post-decision corrections (verified 2026-11-11)

- "The database file is `orion.db`, loaded via `Database.load('sqlite:orion.db')`" (Decision) and the `connection.ts` reference: that call in `getDatabase()` (`src/db/connection.ts`) is the legacy path and logs a warning that it is meant only for pre-sign-in or dev mode. Signed-in sessions load a per-profile file through `getVaultDatabase(vaultDbPath)` (called from `src/db/init.ts` and `src/db/client.ts`); Rust builds that path as `{appData}/profiles/{uid}/orion.db` (`src-tauri/src/vault/paths.rs`, `profile_root` / `db_path`). Path model: `docs/architecture/vault-path-model.md`; cutover: `docs/architecture/spec9-ticket-3b-active-database-cutover.md`.
- PRAGMA list (Decision): `INIT_PRAGMAS` in `src/db/init.ts` also sets `busy_timeout = 15000`.
- "Two access paths" (Neutral): there is a third. The Node sidecar opens the database directly with `node:sqlite` `DatabaseSync` (for example `src-tauri/sidecar/cli/db.mjs`, `src-tauri/sidecar/tasks/runs.mjs`; list them with `rg -l "node:sqlite" src-tauri/sidecar -g "!node_modules/**"`). The single-writer limit on the Negative list therefore applies across three processes.
- "No multi-device sync built in" (Negative): a desktop-mobile sync layer exists, but only pairing is wired, and its message types cover chat events and permission requests and answers, not database rows ([desktop-mobile-sync.md](../architecture/desktop-mobile-sync.md)). Rust module `src-tauri/src/sync/`, commands `sync_start_pairing`, `sync_confirm_pairing`, `sync_get_status`, `sync_disconnect`, `sync_get_debug_log` registered in `src-tauri/src/lib.rs`, frontend wrapper `src/lib/ipc/sync.ts`.
- "Single file (`orion.db`) is easy to back up" (Positive): a conversation also lives in the Pi JSONL under `{appData}/pi-sessions/{conversationId}/`, which is the model's transcript. Backing up `orion.db` alone loses it. See `docs/architecture/conversation-storage.md`.
- Schema scope (Context, Decision): current schema version is `LATEST_MIGRATION_VERSION` in `src/db/migrations/runner.ts`; schema modules are `ls src/db/schema`.
