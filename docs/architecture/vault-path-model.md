> Last verified against code: **2026-11-11**.

# Vault, profile and device path model

This doc explains how Orion turns a Firebase UID into filesystem paths, and which function owns each path in Rust, in the sidecar and in the webview. It covers the device registry and its path override, the activation sequence on sign-in and sign-out, the legacy flat-layout migration, and the order in which vault context files reach a query. Read it before you add a path, move a directory or touch sign-in. The list of files inside a vault is in [vault-directory-conventions.md](vault-directory-conventions.md). The database publication that activation triggers is in [active-database-authority.md](active-database-authority.md). How env vars reach child processes is in [env-var-forwarding.md](env-var-forwarding.md) and [child-process-environment.md](child-process-environment.md).

## Three path scopes

| Scope | Root | Holds | Rust type |
| --- | --- | --- | --- |
| Per-user vault | `~/Orion/vaults/{uid}/`, or the registry `vaultPath` | PARA content and `.orion/` | `VaultPaths.vault_root` |
| Per-user profile | `{AppData}/profiles/{uid}/` | `orion.db`, `sdk-sessions/`, `context/` | `VaultPaths.profile_root`, `db_path`, `sdk_sessions_dir`, `context_dir` |
| Device | `~/Orion/.device/` and `{AppData}/` | Vault registry; shared caches and binaries | `DevicePaths` |

`VaultPaths` and `DevicePaths` live in `src-tauri/src/vault/paths.rs`. `VaultPaths` serializes with camelCase field names and is the shape the webview receives (`VaultPaths` in `src/lib/ipc/vault.ts`).

`{AppData}` is `dirs::data_dir()` joined with `com.orionagent.app` (`app_data_dir()` in `paths.rs`). The `paths.rs` doc comment gives the per-OS form: `~/Library/Application Support/com.orionagent.app/` on macOS, `AppData\Roaming\com.orionagent.app\` on Windows, `~/.local/share/com.orionagent.app/` on Linux. The Tauri commands that hold an `AppHandle` (`resolve_active_vault`, `ensure_vault_dirs`, `run_vault_migration`, the cleanup step of `set_active_vault`) use `app.path().app_data_dir()` instead; the bundle identifier in `src-tauri/tauri.conf.json` is `com.orionagent.app`.

### Device paths

`resolve_device_paths_with_base(orion_home, app_data)` builds `DevicePaths`:

| Field | Path |
| --- | --- |
| `device_dir` | `~/Orion/.device/` |
| `registry_path` | `~/Orion/.device/vault-registry.json` |
| `fastembed_dir`, `python_dir`, `uv_cache_dir`, `bin_dir` | `{AppData}/fastembed`, `python`, `uv-cache`, `bin` |
| `device_id_path` | `{AppData}/device_id.txt` |

Only `device_dir` and `registry_path` are read from this struct (in `commands/vault.rs`). The other fields are not the source for their directories. `configure_sidecar_env` in `src-tauri/src/sidecar/config.rs` (through `populate_sidecar_env_candidate`) builds `{AppData}` itself from `dirs::data_dir()` (falling back to the temp dir), pre-creates `bin`, `uv-cache`, `python`, `fastembed`, `sdk-sessions`, `context`, `runtime`, `skill-venvs`, `skill-node` and `tools` under it, and forwards it as `ORION_APP_DATA_DIR`. The device ID file `device_id.txt` has two resolvers: `get_device_id_path()` in `sidecar/config.rs` (used by `get_or_create_device_id`, which forwards `DEVICE_ID` to sidecars and first runs `migrate_device_id_if_needed` to carry an ID forward from the former app identifier directory), and `get_device_id_path(app)` in `src-tauri/src/commands/device.rs` (used by the `get_device_id` and `reset_device_id` commands, built from `app.path().app_data_dir()`). `get_or_create_device_id` caches the ID for the process; `reset_device_id` clears that cache, so the next call runs `migrate_device_id_if_needed` again, and while the former identifier's `device_id.txt` still exists its ID overwrites `{AppData}/device_id.txt`. When you move one of these directories, change the consumers, not `DevicePaths`.

### Profile paths and where sessions really live

`resolve_vault_paths` puts `orion.db`, `sdk-sessions/` and `context/` under `profiles/{uid}/`, and `ensure_vault_dirs` creates all three. The runtime uses the database per profile; of the other two, only the legacy history resolver reads `profiles/{uid}/sdk-sessions/`. The sidecar keeps session files at the `{AppData}` level, shared by every account on the device:

| Data | Path | Owner |
| --- | --- | --- |
| Pi session JSONL | `{ORION_APP_DATA_DIR}/pi-sessions/{conv}/` | `getBaseDir()` in `src-tauri/sidecar/engine/pi-session-manager.mjs` |
| Cross-engine context cache | `{ORION_APP_DATA_DIR}/context/{conv}.json` | `query/conversation-context.mjs` |
| Structured continuity records | `ORION_CONTINUITY_ROOT`, else `{ORION_APP_DATA_DIR}/continuity/` | `resolveContinuityRootFromEnv()` in `src-tauri/sidecar/cleanup-conversation.mjs` (see [continuity-store.md](continuity-store.md)) |
| Legacy SDK transcripts (read only) | `{ORION_APP_DATA_DIR}/sdk-sessions/{conv}/` | `sessions/legacy-transcript-reader.mjs`, `query/session-config.mjs`, `bot/session-manager.mjs` |
| Legacy SDK transcripts for history resolution (read only) | `sdk-sessions/{conv}/projects/*/` under the directory of `ORION_DB_PATH` (`profiles/{uid}/`, source `profile-jsonl`, preferred) and under `{ORION_APP_DATA_DIR}` (source `device-jsonl`) | `resolveLegacyConversationHistory` in `sessions/legacy-history-resolver.mjs` |

`delete_conversation` (`src-tauri/src/commands/conversation/crud.rs`, through `cleanup_conversation_files`) removes the Pi JSONL, the context file and the continuity records from these `{AppData}`-level paths, not from the profile. To list every site, run:

```bash
rg -n "\"pi-sessions\"|'pi-sessions'|\"sdk-sessions\"|'sdk-sessions'" src-tauri/sidecar src-tauri/src -g "!node_modules"
```

## The vault registry

`VaultRegistry` (`src-tauri/src/vault/registry.rs`) is a JSON file at `~/Orion/.device/vault-registry.json`:

```json
{
  "version": 1,
  "vaults": {
    "<firebase uid>": {
      "vaultPath": "/Users/me/Orion/vaults/<uid>",
      "email": "user@example.com",
      "displayName": null,
      "createdAt": "<RFC 3339>",
      "lastActiveAt": "<RFC 3339>"
    }
  }
}
```

| Operation | Behaviour |
| --- | --- |
| `load_or_create` | Missing or blank file gives an empty version-1 registry. Malformed JSON returns an error. |
| `register_vault` | Inserts only when the UID is absent. An existing entry, including its `vaultPath` and `email`, is never overwritten. |
| `update_last_active` | Sets `lastActiveAt` to now; no-op for an unknown UID. |
| `save` | Creates the parent directory and writes pretty-printed JSON with `fs::write` (not an atomic rename). |

`ensure_vault_dirs` is the only writer. It registers the UID with the resolved vault root, the email from `get_firebase_email()` and a `displayName` of `None`. No command writes a custom `vaultPath`, so an override exists only when someone edits the file.

A malformed registry fails `ensure_vault_dirs` (the first activation call) and `resolve_active_vault`, so `VaultProvider` shows its error screen with a Retry button and `set_active_vault` never runs. Fix or delete the file to recover. After a delete, the next sign-in re-registers the UID with the default path and a new `createdAt`, which the migration check uses to pick the oldest account.

## The vault path override

`resolve_vault_paths(uid, orion_home, app_data, vault_path_override)` returns the override as `vault_root` when one is given, else `~/Orion/vaults/{uid}`. The override changes only the vault root. The profile root and `db_path` always stay at `{AppData}/profiles/{uid}/`.

Only some resolvers read the registry. A hand-edited `vaultPath` therefore splits the vault:

| Resolver | Reads registry override | Used by |
| --- | --- | --- |
| `resolve_active_vault`, `ensure_vault_dirs` (`commands/vault.rs`) | yes | Activation; the result goes into `ActiveVaultState` and the webview |
| `get_orion_home_from_state` (`vault/paths.rs`) | yes, through `ActiveVaultState` | Tauri commands that hold the state |
| `get_active_orion_home(Some(uid))` | no | `ORION_VAULT_ROOT` and `ORION_USER_SKILLS_DIR` in `configure_sidecar_env` (`sidecar/config.rs`) |
| `get_orion_home_from_env()` | no | Bot host vault root (`bot_service.rs`), memory reindex worker (`lib.rs`), the PARA and task invoke handlers (`sidecar/registry/para_invoke.rs`, `task_invoke.rs`), and some Tauri commands (`commands/archive.rs`, `para.rs`, `bot.rs`, `anthropic_oauth.rs`, `codex_oauth.rs`) |
| `check_vault_migration_needed`, `run_vault_migration` | no | Legacy migration |
| `validate_project_path_for_active_profile_with_base` (`commands/chat.rs`) | no | Project path checks on send |

With an override, the webview, the scaffolding and the Rust commands that read `ActiveVaultState` use the custom root, while the sidecar, cron, bot, migration and every `get_orion_home_from_env()` caller use `~/Orion/vaults/{uid}`. Run `rg -n "get_orion_home_from_env|get_orion_home_from_state" src-tauri/src` to see which side a given command is on. Nothing warns about the split. Treat the override as unsupported until every row reads it.

## Single source per path

| Path | Rust | Sidecar (Node) | Webview |
| --- | --- | --- | --- |
| Vault root | `resolve_vault_paths` (registry-aware), held in `ActiveVaultState`; `get_active_orion_home` for the env default | `getOrionHome()` (reads) and `requireVaultRoot()` (writes) in `src-tauri/sidecar/lib/paths.mjs`, both from `ORION_VAULT_ROOT` | `getOrionRoot()` in `src/lib/path-service.ts`, set by `setVaultRoot()` |
| Profile DB | `resolve_vault_paths().db_path`; `profile_db_path_for` and `derived_profile_db_path` in `sidecar/config.rs` repeat the derivation | `ORION_DB_PATH`, staged from the active database publication by `stage_host_birth_env` (`sidecar/config.rs`) | `VaultPaths.dbPath` |
| Device registry | `resolve_device_paths_with_base().registry_path` | not read | not read |
| `{AppData}` | `app_data_dir()` (`vault/paths.rs`) or `app.path().app_data_dir()` | `ORION_APP_DATA_DIR` | not read |
| User skills | `get_active_orion_home` + `.orion/skills` (as `ORION_USER_SKILLS_DIR`) | `userSkillsDirFor(vaultRoot)` in `lib/paths.mjs` | n/a |

The read and write rule for the sidecar resolvers, and the search commands for every consumer, are in [vault-directory-conventions.md](vault-directory-conventions.md) (Vault Path Resolution, Changing a vault path safely).

When nobody is signed in, each layer falls back to `~/Orion`: `get_orion_home_from_state` and `get_orion_home_from_env` return it, `getOrionHome()` returns it, and `getOrionRoot()` returns it (with a console warning in development). `requireVaultRoot()` returns `null` instead, and `build-query-context.mjs` logs a `[PROJECT-BIND] WARNING` when a query has neither `ORION_VAULT_ROOT` nor a project path.

`get_orion_home_from_env()` resolves the UID in this order: the in-process auth mutex (`get_firebase_uid()` in `commands/auth.rs`), then the `FIREBASE_UID` env var, then no UID (`~/Orion`).

## Activation on sign-in

The webview only mounts the vault after Rust has accepted the credentials. `AppShell` (`src/components/layout/AppShell.tsx`) renders `VaultProvider` keyed by `authUser.uid`, so an account switch remounts it and runs activation again.

1. `useAuth` (`src/hooks/useAuth.ts`) invokes `set_firebase_auth` and publishes the authenticated user after a `ready` receipt. A `committedDegraded` receipt keeps the loading gate up and goes through the tracked recovery path first.
2. `set_firebase_auth` (`commands/auth.rs`) stores the token, UID and email in process mutexes inside its host transition. When the UID changed and the outcome is ready, it broadcasts `mcp_oauth_reset` and `agents_reload` to running sidecars and prewarms the `__system__` sidecar. Each broadcast carries `new_vault_root` read from `ActiveVaultState`. That state is not yet set for the new UID: it is `None` at app launch and after a sign-out through `authStore.signOut`, so the broadcast carries `null`. After a sign-out that Firebase reports on its own (see Sign-out), it still holds the previous account's paths, so the broadcast carries the previous account's vault root. A sidecar spawned from here on gets `FIREBASE_UID` and `ORION_VAULT_ROOT` (default path, see the override table) from `configure_sidecar_env`.
3. `VaultProvider` (`src/components/providers/VaultProvider.tsx`) calls `ensure_vault_dirs(uid)`. It loads the registry, resolves the paths (with any override), creates the vault scaffolding and the three profile directories, registers the UID, updates `lastActiveAt`, saves the registry, then runs `ensure_ccw_assets` (see below). The full scaffold list is in [vault-directory-conventions.md](vault-directory-conventions.md).
4. `VaultProvider` calls `set_active_vault(uid)`, which:
   1. resolves the paths again through `resolve_active_vault`;
   2. reconnects `DbState` to `profiles/{uid}/orion.db` and calls `memory_invoke::reset_connections()` (the reconnect and publication are in [active-database-authority.md](active-database-authority.md));
   3. stores the paths in `ActiveVaultState`;
   4. if a UID is signed in, spawns async tasks that restart the cron and bot hosts, unless a host is already running on the new database path. A failed start is logged, not returned;
   5. once per device, when `{AppData}/.legacy_db_cleaned` is absent and the legacy `{AppData}/orion.db` differs from the profile DB and opens, deletes all rows from `para_tasks` and `sessions` in it, then writes that sentinel. A failed `para_tasks` delete is logged and a failed `sessions` delete is ignored; neither is returned, and the sentinel is written either way;
   6. broadcasts `agents_reload` with `new_vault_root` and `new_db_path` to every running sidecar.
5. `VaultProvider` stores the paths in `useVaultStore` and calls `setVaultRoot(vaultPaths.vaultRoot)`, using the result of `ensure_vault_dirs`.
6. `VaultProvider` invokes `check_vault_migration_needed`. If it returns true, `VaultMigrationScreen` runs the migration; on success activation restarts at step 3, and on a rejected `run_vault_migration` the provider enters its error state. If the check throws, the provider continues as if no migration were needed.

A failure in steps 3 or 4 puts `VaultProvider` into its error state; Retry runs steps 3 to 6 again. The children (`DatabaseProvider`, `ParaProvider` and the app) do not render until the provider is ready.

### What a running sidecar does with `agents_reload`

The handler is the `agents_reload` case in `src-tauri/sidecar/sdk-runner.mjs`. It uses `new_vault_root` (or its own `ORION_VAULT_ROOT` when the value is null) to run the agent folder migration, `runAgentsReconcile`, `runMcpIndexReconcile`, the PARA manifest migration and a read-only status-drift check. `runAgentsReconcile` adopts `new_db_path` into `process.env.ORION_DB_PATH`. The handler does not change `process.env.ORION_VAULT_ROOT`: a sidecar keeps the vault root it was spawned with, and `getOrionHome()` keeps returning it. Code that must follow a vault switch has to take the root from the command, or the host has to be restarted.

## Sign-out

`authStore.signOut` (`src/stores/authStore.ts`) runs in this order:

1. `clear_firebase_auth` clears the token, UID and email mutexes inside a host transition. When the outcome is ready, it broadcasts `mcp_oauth_reset` and `agents_reload` with `new_vault_root: null`. If the command fails, `signOut` throws and none of the steps below run.
2. Firebase sign-out runs. If it fails after a ready clear, `signOut` throws, so the steps below do not run; before throwing it restores the previous credentials with `set_firebase_auth` when a previous user and token are held. If it fails after a degraded clear, the clear stays committed: steps 3 to 5 run, and `signOut` throws the Firebase error afterwards.
3. `clear_active_vault` sets `ActiveVaultState` to `None`. It does not reconnect `DbState`.
4. `clearVaultRoot()` resets the webview path service to the `~/Orion` fallback.
5. `resetAllStores()` closes the webview database connection and resets the stores registered in `src/lib/store-reset.ts`. That is not every account-scoped store; see [frontend-stores.md](frontend-stores.md).

Errors from steps 3 to 5 are caught and ignored, so a failed `clear_active_vault` leaves the previous account's paths in `ActiveVaultState` without any signal.

`authStore.signOut` is the only caller of `clear_active_vault` and `clearVaultRoot()`. When Firebase reports a sign-out by itself, the `useAuth` observer clears the Rust credentials through `reconcileCommittedAuthClearFence` (`authStore.ts`) and clears the user, but `ActiveVaultState` and the webview path service keep the previous account's paths until the next activation overwrites them. Run `rg -n "clearActiveVault|clearVaultRoot\(" src` to confirm the callers.

## Legacy flat-layout migration

Older installs kept PARA content directly in `~/Orion/` and the database at `{AppData}/orion.db`. The migration is live: `check_vault_migration_needed` and `run_vault_migration` are registered in `src-tauri/src/lib.rs` and called from the webview.

`check_vault_migration_needed(uid)` returns true only when all of these hold:

1. `~/Orion/Projects/` has at least one entry not starting with `.` (`check_migration_needed` in `src-tauri/src/vault/migration.rs`).
2. `~/Orion/vaults/{uid}/Projects/` is missing or has no such entry.
3. When the registry holds more than one UID, this UID has the smallest `createdAt` string.

`run_vault_migration(uid)` calls `migrate_to_vault`:

| Source | Target | Rule |
| --- | --- | --- |
| `~/Orion/{Projects,Areas,Resources,Archive,Inbox,.orion,memories,04-media,skills}` (`PARA_DIRS`) | `~/Orion/vaults/{uid}/<same>` | Skipped with a warning when the target has a non-dot entry. An empty target is removed first. `fs::rename`, then copy-and-delete when rename fails (cross-device). |
| `{AppData}/orion.db` | `{AppData}/profiles/{uid}/orion.db` | Copied (the legacy file stays as a backup) when the profile DB is missing, or when the legacy file is larger than the profile DB and larger than 1,000,000 bytes. Existing `orion.db-wal` and `orion.db-shm` next to the profile DB are deleted first. |
| `{AppData}/sdk-sessions/`, `{AppData}/context/` | `{AppData}/profiles/{uid}/sdk-sessions/`, `.../context/` | Renamed when the target is missing or empty; otherwise skipped with a warning. |

Consequences of the activation order:

- `ensure_vault_dirs` runs before the migration check, so the vault's `Resources/` (with its four scaffolded subdirectories) and `.orion/` already have non-dot entries. `migrate_to_vault` skips both with a warning, and the legacy `~/Orion/Resources/` and `~/Orion/.orion/` stay where they are. The empty `Projects/`, `Areas/`, `Archive/` and `Inbox/` are replaced.
- `set_active_vault` runs before the migration, so the one-time legacy cleanup (activation step 4.5) has already emptied `para_tasks` and `sessions` in the legacy database when it is copied.
- Every sidecar spawn pre-creates `{AppData}/sdk-sessions/` and `{AppData}/context/`, and `ensure_vault_dirs` creates the empty profile targets, so both directories are renamed into the profile. Apart from the legacy history resolver, which also searches the profile directory, the sidecar reads legacy transcripts and context files only at the `{AppData}` level (see the table under Profile paths), so after the move those readers no longer find the files that were moved.
- The migration copies the database file while `DbState` is already connected to the profile path. Activation then runs again and reconnects.
- `VaultMigrationScreen` ignores the returned `MigrationResult`, so its `warnings` reach only the Rust log (`[vault-migration]` lines).
- `migrate_to_vault` returns `Err` only when it cannot create the vault root or the profile directory. Every other failure becomes a warning.

The migration is idempotent in effect: after it moves `Projects/`, condition 2 no longer holds and the check returns false.

## Vault context files in a query

A query's working directory, `effectiveCwd`, is the project path when the query carries one, otherwise `getOrionHome()` (`buildQueryContext` in `src-tauri/sidecar/query/build-query-context.mjs`). Both Pi resource loaders receive the files through `agentsFilesOverride`, with no walk-up (the package loader built by `engine/orion-runtime-package.mjs` also sets `noContextFiles: true`). The order is:

1. From `effectiveCwd`: the first file that exists of `CLAUDE.md`, `AGENTS.md`.
2. From the vault root (`ORION_VAULT_ROOT`), only when it is set and differs from `effectiveCwd`: the first file that exists of `AGENTS.md`, `CLAUDE.md`.

The package loader uses `loadContextFilesForDigest` in `engine/pi-session-host.mjs`; the inline loader uses `loadOrionContextFiles` in `engine/pi-session.mjs`. The two functions apply the same rule and must change together. Which loader runs is described in [orion-isolation-architecture.md](orion-isolation-architecture.md).

The two lists probe in opposite orders. `ensure_vault_dirs` scaffolds a vault-root `CLAUDE.md` when none exists. In an ad-hoc chat the working directory is the vault, so the vault `CLAUDE.md` is loaded. In a project chat the vault-root probe finds the `AGENTS.md` that `ensure_ccw_assets` copied there first, so the vault `CLAUDE.md` is not loaded. Other vault-derived prompt content (PARA context, memory) is injected by hooks and the prompt builder; see [hooks.md](hooks.md) and [memory-runtime.md](memory-runtime.md).

### CCW asset scaffolding

`ensure_ccw_assets(vault_root)` in `src-tauri/src/commands/vault.rs` runs at the end of every `ensure_vault_dirs`. What the CCW assets are for is in [ccw.md](ccw.md). It finds the bundled assets with `resolve_ccw_assets_dir()`: `sidecar/ccw/assets/` or `src-tauri/sidecar/ccw/assets/` under the resolved project root, accepted only when the directory resolves inside that root.

| Asset source | Vault target | Written when |
| --- | --- | --- |
| `codex/AGENTS.md` | `AGENTS.md` | target absent |
| `gemini/GEMINI.md`, `qwen/QWEN.md` | `GEMINI.md`, `QWEN.md` | target absent |
| `codex/` (without `AGENTS.md`) | `.codex/` | target absent |
| `claude-cli/` | `.orion/ccw/claude-cli/` | target absent |
| `ccw-config/specs/` | `.orion/specs/` | target absent |
| `ccw-config/workflows/`, `ccw-config/personal/` | `.orion/ccw/workflows/`, `.orion/ccw/personal/` | target absent |

Version sentinel: when `assets/.version` differs from `<vault>/.orion/ccw/.version`, the function first deletes `.orion/ccw/{claude-cli,codex,ccw-config,gemini,qwen}`, then copies, then writes the bundled version into the vault sentinel. Of those, only `claude-cli/` is ever created by the copy step, so a version bump re-copies `claude-cli/` alone. The root instruction files, `.codex/`, `.orion/specs/`, `workflows/` and `personal/` keep their first-copied content.

It also moves a legacy `.orion/ccw/specs/` to `.orion/specs/` (copy unless the target exists, then delete the old directory and `.orion/ccw/.spec-index/specs.index.json`).

Failure behaviour: a missing assets directory is logged and skipped. A symlink anywhere in the asset tree, or a failed copy, returns an error, which fails `ensure_vault_dirs` and therefore the whole vault activation. The registry has already been saved at that point.

## Changing the model safely

- New per-user data that must follow the account goes under the vault (resolve it with `requireVaultRoot()` in the sidecar, `get_orion_home_from_state` in Tauri commands) or under `profiles/{uid}/` (derive it next to `db_path` in `resolve_vault_paths`). Data under `{AppData}/` directly is shared by every account on the device.
- A sidecar host freezes `ORION_VAULT_ROOT` at spawn. If your feature reads the vault root in a long-lived host, either take it from the `agents_reload` / `mcp_oauth_reset` command or make sure the host restarts on account change, as `set_active_vault` does for cron and bot.
- If you make the registry override real, update every "no" row in the override table, and the migration commands, in the same change.
- Before moving or renaming a directory, run the consumer searches in [vault-directory-conventions.md](vault-directory-conventions.md) and this one:

```bash
rg -n "get_orion_home_from_state|get_orion_home_from_env|get_active_orion_home|resolve_vault_paths" src-tauri/src
```

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/src/vault/paths.rs` | `VaultPaths`, `DevicePaths`, `resolve_vault_paths`, `app_data_dir`, the `get_*orion_home*` resolvers |
| `src-tauri/src/vault/registry.rs` | `VaultRegistry`, `VaultEntry` |
| `src-tauri/src/vault/migration.rs` | `check_migration_needed`, `migrate_to_vault`, `PARA_DIRS` |
| `src-tauri/src/vault/mod.rs` | `ActiveVaultState` |
| `src-tauri/src/commands/vault.rs` | Vault commands, `ensure_ccw_assets`, `ensure_git_isolation_boundary` |
| `src-tauri/src/commands/auth.rs` | `set_firebase_auth`, `clear_firebase_auth`, `get_firebase_uid`, the auth broadcasts |
| `src-tauri/src/sidecar/config.rs` | `ORION_VAULT_ROOT`, `ORION_USER_SKILLS_DIR`, `ORION_APP_DATA_DIR`, sidecar `DEVICE_ID`, profile DB path helpers |
| `src-tauri/src/commands/device.rs` | `get_device_id` / `reset_device_id` and their device ID path |
| `src-tauri/sidecar/lib/paths.mjs` | `getOrionHome`, `requireVaultRoot`, `userSkillsDirFor`, `skillDiscoveryRootsFor` |
| `src-tauri/sidecar/sdk-runner.mjs` | `agents_reload` and `mcp_oauth_reset` handlers |
| `src-tauri/sidecar/engine/pi-session-host.mjs`, `engine/pi-session.mjs` | Context-file loading |
| `src/components/providers/VaultProvider.tsx` | Webview activation sequence |
| `src/components/auth/VaultMigrationScreen.tsx` | Migration UI |
| `src/lib/path-service.ts` | Webview vault root |
| `src/lib/ipc/vault.ts` | Typed wrappers for the vault commands |

## Related docs

- [vault-directory-conventions.md](vault-directory-conventions.md): what is inside a vault and how to change a path
- [active-database-authority.md](active-database-authority.md): DB reconnect and publication on activation
- [credentials-and-auth.md](credentials-and-auth.md): the auth lifecycle around `set_firebase_auth`
- [env-var-forwarding.md](env-var-forwarding.md): how `ORION_VAULT_ROOT` and friends reach child processes
- [orion-isolation-architecture.md](orion-isolation-architecture.md): Pi resource loaders and what they read
- [app-lifecycle.md](app-lifecycle.md): where vault activation sits in app startup
- [ccw.md](ccw.md): the CCW assets that `ensure_ccw_assets` scaffolds
- [bot-service.md](bot-service.md): the bot host that activation restarts
