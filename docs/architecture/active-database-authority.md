> Last verified against code: **2026-11-11**.

# Active-database authority

This doc explains which SQLite file is the active Orion database, who decides it, and how every process learns it. It covers the Rust database layer (`src-tauri/src/db/`), the published authority record, the dispatch gate, how the webview, the sidecar hosts and each query receive the path, and what sign-in, profile switch and sign-out do to it. Read it before you touch `DbState`, vault activation, host launch or query dispatch. Migration mechanics are in [../development/migrations.md](../development/migrations.md) (log: [migrations-log.md](migrations-log.md)). The frozen boundary contract for the sidecar side is [spec9-ticket-3b-active-database-cutover.md](spec9-ticket-3b-active-database-cutover.md). The hello/ready handshake is in [host-protocol.md](host-protocol.md). Auth state and credentials are in [credentials-and-auth.md](credentials-and-auth.md). How the webview queries the database once it is open is in [frontend-database-layer.md](frontend-database-layer.md).

## The two database files

| File | Path | When it is active |
| --- | --- | --- |
| Root (legacy shared) database | `<app_data_dir>/orion.db` (`db::config::DB_FILENAME`) | From boot until the first successful vault activation. `lib.rs` opens it with `DbState::new` in the Tauri `setup` hook. |
| Profile database | `<app_data_dir>/profiles/<firebase_uid>/orion.db` (`vault::paths::resolve_vault_paths`) | After `set_active_vault` reconnects `DbState` to it. |

The profile path never depends on the vault-registry override: `resolve_vault_paths` applies the override to `vault_root` only, and always builds `db_path` as `profile_root.join(DB_FILENAME)`.

## The authority in Rust

Rust is the only writer of the active-database authority. The webview and the sidecar never choose the active database; they receive it.

| Symbol (`src-tauri/src/db/`) | Role |
| --- | --- |
| `DbState` (`mod.rs`) | Managed Tauri state holding `conn: Arc<Mutex<Connection>>`, the one rusqlite connection for the active database. |
| `DbState::new` | Boot open of the root database, then first publication. |
| `DbState::reconnect` | Opens a different database, swaps the connection, republishes. Its only production caller is `commands::vault::set_active_vault`. |
| `ACTIVE_DATABASE_AUTHORITY` (`active_database_publication.rs`) | Process-wide `Mutex<ActiveDatabasePublicationState>`: the current published record plus `last_issued_generation`. |
| `ProfileDatabasePublicationV1` | The published envelope (crate-private). |
| `ACTIVE_DB_DISPATCH_GATE` (`mod.rs`) | `RwLock<()>` that orders query dispatch against reconnect. |
| `get_active_database_publication()` | Snapshot of the envelope under the shared gate. Errors with `No active database authority set` before any publication. |
| `get_active_db_path()` | Path-only view for raw-SQL consumers. Reads the publication, then falls back to the `ORION_DB_PATH` process env var. |
| `set_active_db_path()` | Compatibility publisher: verifies and publishes a path without swapping `DbState.conn`. Production code does not call it: `rg -n "set_active_db_path\(" src-tauri/src` matches only the definition and the `active_db_dispatch_tests` module in `db/mod.rs`. |
| `DbState::with_stable_active_connection_then` | The only way to prepare and enqueue a query against the active database. |

### The published envelope

`ProfileDatabasePublicationV1` serializes camelCase:

| Field | Meaning |
| --- | --- |
| `schemaVersion` | Always `1`. |
| `profileGeneration` | Decimal string of a `u64`. Starts at `1`, increases on every new publication, never reused. A failed candidate may still consume a number. At `u64::MAX` the next reservation fails. |
| `authority.schemaVersion` | Always `1`. |
| `authority.databasePath` | The path with its parent canonicalized (`resolve_active_db_path`). The final entry is not resolved, so a final symlink is rejected rather than followed. |
| `authority.fileIdentity` | `{ kind: "node-stat-v1", dev, ino }` as decimal strings. Unix uses the file's `dev`/`ino`. Windows uses the volume serial number and the full 64-bit file index, and only on NTFS. |
| `authority.databaseInstanceId` | 64 lowercase hex characters from the singleton row of `orion_database_identity` (migration 0063). |

`ActiveDatabaseAuthority` and `DatabaseFileIdentityV1` are defined in `src-tauri/src/sidecar/types.rs`. Alongside the envelope, the publication keeps an open OS file handle (`same_file::Handle`). Every later check compares against that handle.

Re-publishing the exact same authority returns the existing envelope and does not advance `profileGeneration`. Publishing A, then B, then A again advances it each time.

## How a database becomes active

`DbState::new` (boot) and `DbState::reconnect` (vault activation) follow the same steps:

1. `prepare_verified_active_connection` canonicalizes the parent directory and opens the file with `O_NOFOLLOW | O_NONBLOCK` on Unix and `FILE_FLAG_OPEN_REPARSE_POINT` on Windows. It must be a regular file and, on Windows, not a reparse point. A missing file is created with `create_new`. The step captures the handle and the file identity.
2. SQLite opens the same path with `SQLITE_OPEN_NOFOLLOW` and without create. `connection_matches_identity` checks that SQLite's file is the captured file (`SQLITE_FCNTL_HAS_MOVED` on Unix, handle comparison on Windows) before and after `apply_standard_pragmas`.
3. `PRAGMA foreign_keys = ON`, then `ensure_required_tables` (see below). `DbState::new` also runs `memory::schema::ensure_memory_tables` here; a failure there is logged and not fatal.
4. The identity is re-checked. `build_active_database_publication` reads the instance ID and builds the candidate authority.
5. The write side of `ACTIVE_DB_DISPATCH_GATE` is taken.
6. Reconnect only: the connection mutex is taken, the candidate is checked against the new connection again, and the new connection is swapped in.
7. `commit_verified_active_db_publication` reserves the next generation, verifies the candidate once more (path, handle, file identity and instance ID against the live connection), then sets the `ORION_DB_PATH` process env var and stores the envelope plus handle.
8. Reconnect only: if step 7 fails, the old connection is put back and the old publication stays. On success the old connection is dropped, and `ensure_memory_tables` runs on the new connection; a failure there is logged and not fatal.

Lock order is fixed: dispatch gate, then connection mutex (reconnect only), then the publication mutex. A new code path that takes them in another order can deadlock against query dispatch.

### What `ensure_required_tables` guarantees

Rust commands can run before the webview's migration runner finishes, so Rust creates what it depends on itself, all idempotent:

| Object | Source |
| --- | --- |
| `schema_migrations`, plus a version-2 stamp | `ensure_required_tables` |
| `orion_database_identity` and its three immutability triggers | `ensure_active_database_identity` (mirrors migration 0063) |
| `unrestricted_consent_receipts` | `crate::unrestricted_consent::ensure_table` (mirrors migration 0064) |
| `path_access_grants` | `crate::path_grants::ensure_table` (mirrors migration 0065) |
| `tool_permission_memory`, `mcp_tool_permissions`, `tool_access_rules` and their indexes | inline DDL in `ensure_required_tables` |

The identity step is strict. If `schema_migrations` already records version 63, the singleton row must already be valid; Rust never mints a replacement identity for a stamped database. It then runs the three trigger definitions with `CREATE TRIGGER IF NOT EXISTS`, so a missing trigger is recreated. After that it requires exactly the three expected triggers on `orion_database_identity` (canonicalized SQL comparison, so a pre-existing trigger with a changed body, a wrong table, or an extra trigger fails) and runs update, delete and replace probes inside rolled-back savepoints to prove the row cannot change. Any failure aborts the open, so nothing is published.

## Fail-closed checks

| Check | Where | Result when it fails |
| --- | --- | --- |
| Path cannot be resolved, is a symlink, FIFO, directory or reparse point | `prepare_verified_active_connection` | Open fails; previous publication and connection stay. |
| Windows filesystem is not NTFS, or the platform is neither Unix nor Windows | `database_file_identity_from_handle` | Open fails; nothing is published. |
| Stamped database with a missing table or a missing, empty or malformed identity row; any database whose identity triggers differ from the expected set, or whose row changes under the probes | `ensure_active_database_identity` | Open fails; nothing is published. |
| File replaced, renamed or retargeted between capture and publish | `connection_matches_*` checks in steps 2, 4, 6, 7 | `InvalidPath`; old state kept. |
| No publication at boot | `lib.rs` setup (`DbState::new` error) | Logged as `[DB] rusqlite init deferred` and sent to Sentry as a warning. `DbState` is not managed, and every host launch fails because `configure_sidecar_env` requires a publication. |
| Publication changed, file moved, or instance ID differs at dispatch | `with_stable_active_connection_then` | `send_message` gets `Database temporarily unavailable`; the payload is not enqueued. |
| Connection left inside a transaction | `with_stable_active_connection_then` | Rolled back (`repair_non_autocommit_connection`), then the dispatch fails. |
| Host launch path differs from the publication | `configure_sidecar_env`, `configure_sidecar_env_with_publication` | `Host database path conflicts with active publication`; the host is not spawned. |

## Query dispatch

`commands::chat::send_message` builds every interactive query inside `DbState::with_stable_active_connection_then`:

1. Outside the gate, it reserves sidecar channel capacity (`reserve_query_command`). No `await` happens while the gate or connection mutex is held.
2. It takes the shared side of `ACTIVE_DB_DISPATCH_GATE` and the connection mutex, and checks the live connection against the current publication.
3. The `prepare` closure reads project authorization, consent, tool-access rules, path grants and legacy history from that connection, and serializes the `query` command. `QueryOptions.activeDatabaseAuthority` is the publication's `authority`.
4. After `prepare`, the publication must be unchanged and still match the connection, and the connection must be in autocommit mode.
5. Only then does the `commit` closure enqueue the payload (`send_if_pending`).

A reconnect holds the exclusive side of the gate from publication through connection swap, so each dispatched query belongs wholly to the old or the new database. A legacy-history fallback whose `databasePath` differs from the authority path fails the dispatch.

## How each consumer learns the path

| Consumer | Source of the path | Notes |
| --- | --- | --- |
| Rust commands holding `State<DbState>` | `DbState.conn` | The `Arc` is shared, so holders see the swapped connection. |
| Rust raw-SQL paths | `get_active_db_path()` | List them with `rg -l "get_active_db_path\(\)" src-tauri/src`. Each opens its own connection. `set_active_vault` calls `sidecar::registry::memory_invoke::reset_connections()` after reconnect so the memory bridge does not keep a connection to the old file. `db_get_path` and `db_health_check` fall back to `<app_data_dir>/orion.db` when `get_active_db_path()` errors (no publication and no `ORION_DB_PATH`). |
| Webview (`tauri-plugin-sql`) | `VaultPaths.dbPath` returned by `ensure_vault_dirs` | `VaultProvider` awaits `ensureVaultDirs(uid)`, then `setActiveVault(uid)`, and only then stores the paths. `DatabaseProvider` calls `db.initWithVaultPath(dbPath)` (`src/db/client.ts`), which opens `sqlite:<dbPath>` through `getVaultDatabase` (`src/db/connection.ts`); it skips init when no vault path is set. The webview does not read the Rust publication. If `set_active_vault` fails, `VaultProvider` shows its error screen and the webview never opens the profile database. |
| Sidecar host at birth | Env vars staged by `stage_host_birth_env` | `ORION_ACTIVE_DATABASE_PUBLICATION_V1` (the serialized envelope), `ORION_DB_PATH` (its `databasePath`), `ORION_HOST_ROLE`, `ORION_PROCESS_GENERATION`. A host role that tries to set any of these four is refused. |
| Sidecar per query | `QueryOptions.activeDatabaseAuthority` | See "Sidecar side" below. |
| Sidecar modules | `process.env.ORION_DB_PATH` | List them with `rg -n "process.env.ORION_DB_PATH" src-tauri/sidecar -g "!node_modules" -g "!*.spec.*"`. |

### Launch path hints

`configure_sidecar_env` stages the database env from the publication itself. The caller's `db_path` argument is only a cross-check:

- `launch_db_path_hint()` (registry hosts, the legacy manager, the bot) returns the published path when it is this UID's profile database or the root database, and `None` when the publication belongs to another profile. Signed out, it falls back to `resolve_db_path()`. A `None` hint only skips the cross-check: `configure_sidecar_env` still stages the current publication, so the host is born on that database even when it belongs to another profile.
- `publication_gated_profile_db_path()` (cron, via `CronServiceManager::resolve_vault_db_path`) returns the UID-derived profile path only while it is the publication. Otherwise cron start waits for vault activation.
- `resolve_db_path()` precedence: live Firebase UID gives `<app_data>/profiles/<uid>/orion.db`; then `get_active_db_path()`; then the `ORION_DB_PATH` env var; then `<data_dir>/com.orionagent.app/orion.db`.

## Sidecar side

1. `readHostBirthAttestation` (`src-tauri/sidecar/protocol/host-birth.mjs`) reads `ORION_ACTIVE_DATABASE_PUBLICATION_V1`, validates its exact shape, and keeps only `profileGeneration` and a SHA-256 digest of the raw string from it. It also reads `ORION_PROCESS_GENERATION` and `ORION_HOST_ROLE`. It runs before `hello`, so a missing or malformed envelope stops the host before the handshake.
2. `hello` and `ready` carry `profileGeneration` and `activeDatabasePublicationDigest`. The Rust `HostProtocolValidator` (`src-tauri/src/sidecar/host_protocol.rs`) rejects a protocol version other than `SUPPORTED_PROTOCOL_VERSION` (3, defined in `src-tauri/src/sidecar/events.rs`), and any generation, role or digest that differs from the birth snapshot.
3. Between `hello` and `ready`, `sdk-runner.mjs` calls `initializeActiveDatabasePublicationRuntime` (`lib/active-database-publication-runtime.mjs`) with the birth attestation. It builds the process-wide controller from the frozen core, whose `fatal` callback exits the process. A second call throws.
4. For each `query` command, `dispatchQueryCommand` (`query/query-profile-authority-ingress.mjs`) runs the handler inside `withActiveDatabaseAuthority` (`lib/active-database-authority.mjs`) when `activeDatabaseAuthority` is present, and inside `withUnboundActiveDatabaseAuthority` otherwise. A malformed authority, or a legacy fallback path that differs from it, emits a non-recoverable `error` event and the query does not start.
5. `adoptQueryProfileAuthority` (`sessions/legacy-history-resolver.mjs`) sets `process.env.ORION_DB_PATH` to a validated legacy-fallback path. A query with no fallback and no recognized legacy history identity leaves it unchanged. A query whose options carry a recognized legacy identity but no fallback fails with a non-recoverable `LEGACY_HISTORY_UNSAFE_PATH` error event.
6. An `agents_reload` command with `new_db_path` makes `runAgentsReconcile` overwrite `process.env.ORION_DB_PATH`.

The controller from step 3 is constructed, but no production module retrieves it or calls its methods. The authority from step 4 is bound to async context, and only the ingress callback reads it. Check both with:

```bash
rg -n "getActiveDatabasePublicationController|installActiveDatabasePublicationAtBirth|withActiveDatabasePublicationLease" src-tauri/sidecar -g "!node_modules" -g "!*.spec.*"
rg -n "orion.active-database-authority.als.v1" src-tauri/sidecar -g "!node_modules"
```

In practice, sidecar modules open the database through `ORION_DB_PATH`.

## Lifecycle

### Boot

1. `lib.rs` runs `DbState::new(<app_data_dir>/orion.db)`. Success publishes generation 1 for the root database and manages `DbState`. Failure leaves nothing published (see "Fail-closed checks").
2. Cron and bot managers are created but do not start until auth.

### Sign-in and profile switch

1. `set_firebase_auth` (`commands/auth.rs`) drains the registry hosts, stops the manager, cron and bot hosts, sets the UID, starts the legacy manager host, and tries to start cron and bot. Cron and bot start only if the UID's profile database is already the publication. Otherwise they wait for `set_active_vault`. When the UID changed, it then broadcasts `agents_reload` without `new_db_path` and prewarms the `__system__` registry host (`trigger_oauth_sidecar_prewarm_for_auth`), which is born on whatever is published at that moment.
2. `VaultProvider` calls `ensure_vault_dirs`, then `set_active_vault`. These are separate webview calls from `set_firebase_auth`; whichever of the two runs second starts cron and bot on the profile database.
3. `set_active_vault` calls `DbState::reconnect(<app_data>/profiles/<uid>/orion.db)`. That publishes a new generation, sets `ORION_DB_PATH` in the Tauri process, and resets the memory-bridge connections. A reconnect failure is returned to the webview and the old publication stays.
4. It stores `ActiveVaultState`. While a UID is set, it restarts cron with the new path, and restarts the bot, when either is not already running on that path.
5. It runs the one-time root-database cleanup, guarded by the `.legacy_db_cleaned` sentinel in the app data directory.
6. It broadcasts `agents_reload` with `new_db_path` through `SidecarRegistry::broadcast_ipc`, which reaches only registry hosts. Registry hosts born earlier adopt the path into `ORION_DB_PATH`; later hosts are born with the new envelope. The legacy manager host (`SidecarManager`), and cron and bot, are not in the registry and do not receive it; cron and bot are restarted in step 4 instead, and the manager keeps the path it was born with.

A profile switch (account B after account A) follows the same steps. Until step 3, A's profile database is still the publication: cron and bot stay stopped, but a host launched in that window (the manager in step 1, the `__system__` prewarm, any other registry host) is born with A's envelope and `ORION_DB_PATH`, because a `None` launch hint does not refuse the launch. The step 6 broadcast moves registry hosts to B's `ORION_DB_PATH` but not their birth envelope. `set_active_vault` does not restart or message the manager host, so it stays on the database it was born with until it is restarted. On a first sign-in the same applies with the root database in place of A's.

### Sign-out

`clear_firebase_auth` clears the UID and runs the host transition with `signed_in = false`: registry hosts are drained, the manager is not restarted and cron and bot are not started. It then broadcasts `agents_reload` without `new_db_path`, so no sidecar changes `ORION_DB_PATH`. On an explicit sign-out (`authStore.signOut` in `src/stores/authStore.ts`, the only caller), the webview then calls `clear_active_vault`, which clears `ActiveVaultState` only. Nothing calls `DbState::reconnect` or clears `ACTIVE_DATABASE_AUTHORITY` on sign-out (the clearing helper is `#[cfg(test)]`), so the last profile database stays the publication until the next vault activation or app restart.

## Changing this safely

- **Pinned files.** `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json` pins files by SHA-256 (ten today; count them with `rg -c '"path"' src-tauri/dormant-sidecar/active-database-dormancy-manifest.json`). These include `src-tauri/src/db/mod.rs`, `src-tauri/src/db/active_database_publication.rs`, `src-tauri/src/sidecar/types.rs`, `src-tauri/src/sidecar/events.rs`, `src-tauri/sidecar/sdk-runner.mjs`, the three `lib/active-database-*.mjs` files, `query/query-profile-authority-ingress.mjs` and `src-tauri/tauri.conf.json`. Read the manifest for the full list. `npm run check:active-db-authority-dormancy` (run in `.github/workflows/test.yml`) fails on any byte change, and on a file-mode change (each entry also pins `mode`). The verifier (`parseCli` in `verify-active-db-authority-dormancy.mjs`) only reports; it has no write mode. After you edit a pinned file, run `shasum -a 256 <file>` and update its manifest entry in the same change. The frozen core is also pinned by `FROZEN_DORMANT_CORE_SHA256` and `FROZEN_DORMANT_CORE_SIZE_BYTES` in the verifier.
- **Who may touch the publication.** The same verifier rejects any `src-tauri/src` file other than those in `RUST_PUBLICATION_GETTER_ALLOWLIST` (`db/mod.rs`, `sidecar/config.rs`) that mentions `get_active_database_publication`, and any file outside `RUST_PUBLICATION_TYPE_ALLOWLIST` that mentions `ProfileDatabasePublicationV1`. On the sidecar side, only `lib/active-database-publication-runtime.mjs` may reference the frozen core or its factory. A new consumer means extending the allowlist in the verifier, which is part of the boundary change.
- **Boundary contract.** Changes to the publication boundary follow the six-step contract in [spec9-ticket-3b-active-database-cutover.md](spec9-ticket-3b-active-database-cutover.md). `tests/unit/scripts/verify-active-db-authority-dormancy.spec.ts` requires fixed phrases in that file, so keep them when you edit it.
- **New query paths.** Build the payload inside `with_stable_active_connection_then`, reserve channel capacity before entering it, and never `await` inside. A payload built from `get_active_db_path()` can reach the sidecar after a reconnect has moved the database.
- **New host launch paths.** Go through `configure_sidecar_env`, and pass a hint from `launch_db_path_hint` or `publication_gated_profile_db_path`. A UID-derived path that is not the publication is refused.
- **New Rust-dependent tables.** If Rust reads a table before the webview runner can create it, add an idempotent ensure in `ensure_required_tables` that matches the migration DDL (see [../development/migrations.md](../development/migrations.md)).
- **Tests.** The Rust invariants (ABA republish, failed reconnect keeps the old pair, symlink and FIFO rejection, Windows identity mapping, stamped-identity corruption) are in the `active_db_dispatch_tests` module in `src-tauri/src/db/mod.rs`.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/src/db/mod.rs` | `DbState`, open and verification, `ensure_required_tables`, dispatch gate, publication commit, path getters |
| `src-tauri/src/db/active_database_publication.rs` | `ProfileDatabasePublicationV1`, the publication mutex, generation reservation |
| `src-tauri/src/sidecar/types.rs` | `ActiveDatabaseAuthority`, `DatabaseFileIdentityV1`, `QueryOptions.active_database_authority` |
| `src-tauri/src/sidecar/config.rs` | `resolve_db_path`, `launch_db_path_hint`, `publication_gated_profile_db_path`, `configure_sidecar_env`, `HostBirthSnapshotV1`, `stage_host_birth_env` |
| `src-tauri/src/sidecar/host_protocol.rs` | `HostProtocolValidator` (birth digest and generation checks) |
| `src-tauri/src/commands/vault.rs` | `set_active_vault` (reconnect, host restart, `agents_reload`), `clear_active_vault` |
| `src-tauri/src/commands/chat.rs` | Query dispatch through `with_stable_active_connection_then` |
| `src-tauri/src/commands/db.rs` | `db_get_path`, `db_health_check` |
| `src-tauri/src/lib.rs` | Boot `DbState::new` on the root database |
| `src-tauri/src/vault/paths.rs` | `resolve_vault_paths` (`db_path`) |
| `src-tauri/sidecar/protocol/host-birth.mjs` | Birth envelope validation and digest |
| `src-tauri/sidecar/lib/active-database-publication-runtime.mjs` | Single adapter to the frozen core |
| `src-tauri/sidecar/lib/active-database-publication-core.mjs` | Frozen publication controller core |
| `src-tauri/sidecar/lib/active-database-authority.mjs` | Per-query authority validation and async-context binding |
| `src-tauri/sidecar/query/query-profile-authority-ingress.mjs` | `dispatchQueryCommand` |
| `src-tauri/sidecar/sessions/legacy-history-resolver.mjs` | `adoptQueryProfileAuthority` |
| `src/components/providers/VaultProvider.tsx`, `src/components/providers/DatabaseProvider.tsx`, `src/db/connection.ts` | Webview vault activation and database open |
| `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json`, `src-tauri/sidecar/scripts/verify-active-db-authority-dormancy.mjs` | Hash pins and their verifier |

## Related docs

- [spec9-ticket-3b-active-database-cutover.md](spec9-ticket-3b-active-database-cutover.md): frozen boundary contract and release-gate insertion points
- [host-protocol.md](host-protocol.md): the hello/ready handshake
- [credentials-and-auth.md](credentials-and-auth.md): Firebase auth state and host restarts
- [../development/migrations.md](../development/migrations.md): migration authoring and the Rust-side `ensure_required_tables` rule
- [migrations-log.md](migrations-log.md): migrations 0063 to 0065, which the Rust open path mirrors
- [vault-path-model.md](vault-path-model.md): vault, profile and device paths
- [app-lifecycle.md](app-lifecycle.md): startup and shutdown sequence
- [frontend-database-layer.md](frontend-database-layer.md): the webview database access layer
