> Last verified against code: **2026-11-11**.

# Vault Directory Conventions

Each signed-in user has a vault: a directory of PARA content plus Orion's per-user state. This doc covers where the vault and its sibling directories live, what is inside them, how code resolves the vault root, and which code sites must change together when a path changes.

## Where things live

| Path | Contents | Defined in |
| --- | --- | --- |
| `~/Orion/vaults/{firebase_uid}/` | The vault (unless the registry entry carries a custom `vault_path`) | `resolve_vault_paths` in `src-tauri/src/vault/paths.rs` |
| `~/Orion/.device/vault-registry.json` | Device registry: UID to `vaultPath`, `email`, `displayName`, `createdAt`, `lastActiveAt` (`version: 1`) | `resolve_device_paths_with_base` (`paths.rs`), `VaultRegistry` (`src-tauri/src/vault/registry.rs`) |
| `{AppData}/profiles/{uid}/` | Per-user `orion.db`; also scaffolded `sdk-sessions/` and `context/` (the sidecar writes `pi-sessions/` and `context/` at the `{AppData}` level; see [vault-path-model.md](vault-path-model.md)) | `resolve_vault_paths` (`paths.rs`) |
| `{AppData}/` | Shared device state: `fastembed/`, `python/`, `uv-cache/`, `bin/`, `device_id.txt` | `resolve_device_paths_with_base` (`paths.rs`) |

`{AppData}` is `app_data_dir()` in `paths.rs`, `dirs::data_dir()` joined with `com.orionagent.app`:

| OS | `{AppData}` |
| --- | --- |
| macOS | `~/Library/Application Support/com.orionagent.app/` |
| Windows | `%APPDATA%\com.orionagent.app\` |
| Linux | `~/.local/share/com.orionagent.app/` |

The profile database is therefore not in the vault. The vault does hold secrets and runtime state under `.orion/` (see below), so treat a vault copy as sensitive.

Which function owns each path in Rust, the sidecar and the webview, and how the registry override splits them, is in [vault-path-model.md](vault-path-model.md).

## Vault Directory Structure

```
~/Orion/
├── .device/                       # Device registry (lowercase, dot-prefixed)
└── vaults/{firebase_uid}/         # Per-user vault
    ├── .git/                      # Minimal repo marker (see Skill-discovery boundary)
    ├── .gitignore                 # "*" so git status stays clean
    ├── CLAUDE.md                  # Scaffolded vault context file
    ├── AGENTS.md, GEMINI.md, QWEN.md  # CLI instruction files (CCW assets)
    ├── .codex/                    # Codex CLI agents/skills/prompts (CCW assets)
    ├── .mcp.json                  # User MCP servers (written by Settings)
    ├── .cache/                    # Runtime caches
    ├── Projects/  Areas/  Resources/  Archive/  Inbox/   # PARA, UPPERCASE
    ├── .orion/                    # Per-user app data
    └── agents/                    # User-created agents (folder per slug)
```

Root files and their writers:

| Path | Written by | Notes |
| --- | --- | --- |
| `.git/`, `.gitignore` | `ensure_git_isolation_boundary` (`src-tauri/src/commands/vault.rs`) | See below |
| `CLAUDE.md` | `ensure_vault_dirs` (`commands/vault.rs`), only if absent | Template for user context |
| `AGENTS.md`, `GEMINI.md`, `QWEN.md` | `ensure_ccw_assets` (`commands/vault.rs`), only if absent | Copied from `src-tauri/sidecar/ccw/assets/{codex,gemini,qwen}/` |
| `.codex/` | `ensure_ccw_assets`, only if absent | `ccw/assets/codex/` without its `AGENTS.md` |
| `.mcp.json` | Settings (Rust `commands/mcp.rs`) | Read by `src-tauri/sidecar/config/mcp-loader.mjs` |
| `.cache/para-auto-links/`, `.cache/briefing-dedup/`, `.cache/memory-enrichment/` | `hooks/para-context-hook.mjs`, `hooks/session-briefing-hook.mjs`, `query/memory-enrichment.mjs` | See `temp-file-conventions.md` |

### Which context file the model sees

Pi loads context files explicitly, with no walk-up. In an ad-hoc chat the working directory is the vault, so the vault `CLAUDE.md` is loaded. In a project chat the vault-root probe looks for `AGENTS.md` before `CLAUDE.md`, finds the scaffolded `AGENTS.md`, and the vault `CLAUDE.md` is not loaded. The exact rule and its two loader functions are in [vault-path-model.md](vault-path-model.md#vault-context-files-in-a-query).

## Agents vs skills path asymmetry

User-created **agents** live at the top level, `<vault>/agents/<slug>/`. User-created **skills** live at `<vault>/.orion/skills/<slug>/`, not at a top-level `skills/`. The sidecar derives the skills path with `userSkillsDirFor(vaultRoot)` in `src-tauri/sidecar/lib/paths.mjs`; the Pi session's skill roots are `skillDiscoveryRootsFor(orionDir, vaultRoot)` = `[prompts/skills, <vault>/.orion/skills]` plus plugin roots. `query/session-config.mjs` and the Studio commands (Rust `commands/skill.rs`, `commands/capability.rs`) use the same path. Rust also sets `ORION_USER_SKILLS_DIR` (`src-tauri/src/sidecar/config.rs`), but no sidecar code or bundled skill reads it; do not rely on it.

## Critical Rule: PARA Categories Are Uppercase

| Category  | Directory Name | Entity Type (lowercase) |
| --------- | -------------- | ----------------------- |
| Projects  | `Projects/`    | `project`               |
| Areas     | `Areas/`       | `area`                  |
| Resources | `Resources/`   | `resource`              |
| Archive   | `Archive/`     | `archive`               |
| Inbox     | `Inbox/`       | `inbox`                 |

**Why uppercase?** `ensure_vault_dirs` creates them uppercase. macOS (APFS) is case-insensitive, so a lowercase scan still finds the files there but emits wrong-case relative paths. Those paths break string comparison, Rust path resolution and the Linux CI runners, which are case-sensitive.

Each project, area and resource is an entity directory (`Projects/<slug>/`, `Areas/<slug>/`, `Resources/<slug>/`) whose manifest is `index.md` (YAML frontmatter plus a markdown body); legacy entities carry `_meta.yaml` instead, and readers pick `index.md` when both exist. In SQLite the `path` column holds that directory for `para_projects`, `para_areas` and `para_resources`, but the file for `para_contacts` (`Resources/contacts/<slug>.yaml`) and `para_inbox_items` (`Inbox/<file>.md`). Legacy rows can still hold a manifest file path, so derive the directory with `getProjectDir` (`src/lib/para/project-path.ts`) rather than new stripping code. The manifest format, its writers and the `_meta.yaml` to `index.md` migration are in [para-runtime.md](para-runtime.md).

## Skill-discovery boundary (.git)

Each vault root has a minimal `.git/` (`HEAD` pointing to `refs/heads/main`, a minimal `[core]` `config`, empty `refs/{heads,tags}/` and `objects/{info,pack}/`) plus a `.gitignore` of `*`, so `git status` is clean if a user runs git in the vault.

It was added for the Claude Agent SDK runtime (removed, ADR-008), whose upward `.claude/skills/` walk stopped at a `.git` boundary. Orion's isolation under Pi does not depend on it: `buildOrionRuntimeLoader` (`src-tauri/sidecar/engine/orion-runtime-package.mjs`) uses a hermetic `agentDir` (`{AppData}/pi-null-agent`), `noContextFiles: true`, settings built with `projectTrusted: false` (`createOrionRuntimeSettingsManager`), and a skills filter that drops any skill outside the runtime package root and the explicit skill roots. See `orion-isolation-architecture.md`.

**Created by:** `ensure_git_isolation_boundary()` in `src-tauri/src/commands/vault.rs`, called from `ensure_vault_dirs()` on every sign-in. It returns early when `.git/` already exists, so a deleted `.gitignore` is not restored while `.git/` remains.

## When Scanning PARA Directories

```javascript
// WRONG: works on macOS but emits wrong-case paths
const categories = ["projects", "areas", "resources"];

// RIGHT: matches the filesystem
const categories = ["Projects", "Areas", "Resources"];

// Entity type derivation (always lowercase singular)
category.slice(0, -1).toLowerCase(); // 'Projects' -> 'project'
```

```rust
// WRONG
let categories = ["projects", "areas", "resources"];

// RIGHT
let categories = ["Projects", "Areas", "Resources"];
let entity_type = match *category {
    "Projects" => "project",
    "Areas" => "area",
    "Resources" => "resource",
    _ => "unknown",
};
```

## Resources Subdirectories (Structural)

`ensure_vault_dirs()` scaffolds four `Resources/` subdirectories: `contacts/`, `decisions/`, `media/`, `notes/`. These, plus `templates/` and `session-logs/` if present, are **structural**, not PARA entities: `RESOURCES_STRUCTURAL_DIRS` in `src-tauri/sidecar/cron/stale-detection.mjs` excludes all six from archive candidacy. Keep that set in step with the `Resources/` subdirectories `ensure_vault_dirs()` creates.

```
Resources/
├── contacts/              # Contact cards (firstname-lastname.yaml)
├── decisions/             # Decisions (YYYY-MM-DD-topic-slug.md)
├── media/                 # Generated media output
├── notes/                 # Quick notes
└── preferences.yaml       # Learned user preferences (see below)
```

## Preferences File

`learnPreference()` in `src-tauri/sidecar/cli/lib/para-capture.mjs` writes learned preferences to `<vault>/Resources/preferences.yaml` (and the memory DB), so they travel with the vault. `learnPreference` in `para/operations.mjs` writes the same file but has no production caller (see [para-runtime.md](para-runtime.md#inbox-and-captures)).

## .orion/ — Per-user App Data

On every sign-in `ensure_vault_dirs()` scaffolds `.orion/{agents,skills,plugins,agent-memory,memory,agent-states}/` and an empty `.orion/settings.json` (`{}`). When it finds the bundled CCW assets, `ensure_ccw_assets()` scaffolds `.orion/ccw/` and `.orion/specs/`. Everything else is created on first write.

"Secret" marks files that hold credentials. Do not log, sync or index them.

| Path | Purpose | Written by | Secret |
| --- | --- | --- | --- |
| `settings.json` | User hooks. `query/session-config.mjs` merges it with `prompts/settings.json` into a per-conversation runtime copy; the Pi hook loader (`loadHooksConfig` in `engine/pi-hook-adapter.mjs`) reads `prompts/settings.json` only | user; scaffolded by `ensure_vault_dirs` | |
| `skills/<slug>/` | User-created skills | Studio (`commands/skill.rs`), skill-creator | |
| `plugins/` | Installed plugins and `installed_plugins.json` | `src-tauri/sidecar/plugins/` (`ORION_PLUGINS_DIR` in `plugins/constants.mjs`) | |
| `memory/` | Vault-wide auto-memory (`MEMORY.md` index plus topic files), used when the query has no project directory (otherwise `<project>/.orion/memory/`) | The model, through its Write tool (`memoryDir` in `engine/pi-session-host.mjs`) | |
| `agent-memory/<slug>/MEMORY.md` | Per-agent accumulating memory (default slug `orion`) | `remember` tool (`agents/agent-memory.mjs`) | |
| `agent-states/` | Retired memory surface, still scaffolded (see `agents-as-first-class-entities.md`, D8) | nothing | |
| `journal/` | Episodic journal consumed by the nightly dream cycle | `hooks/signal-detector-hook.mjs`, `remember` with `kind: "episode"` (`appendJournalEntry` in `agents/agent-memory.mjs`) | |
| `reflections/`, `patterns/`, `dream-cycle/state.json` | Dream-cycle output and state | `cron/dream-cycle.mjs` | |
| `subagent-events/{rootConversationId}/` | Subagent event logs (`events.jsonl` plus rotated files) | `SubagentJsonlWriter` (`subagent/jsonl-writer.mjs`) | |
| `ccw/` | CCW CLI assets (`claude-cli/`, `workflows/`, `personal/`, `.version`) and CCW workflow artifacts. A change in the bundled `src-tauri/sidecar/ccw/assets/.version` re-copies only `claude-cli/`; `workflows/` and `personal/` are copied only when absent. Copy rules: [vault-path-model.md](vault-path-model.md#ccw-asset-scaffolding); purpose: [ccw.md](ccw.md) | `ensure_ccw_assets`; CCW tools | |
| `specs/` | CCW specs | `ensure_ccw_assets` (from `ccw/assets/ccw-config/specs/`) | |
| `design-systems/`, `design-systems/.pending/` | User design systems and review-gated candidates | `userDesignSystemsDirFor` / `pendingDesignSystemsDirFor` (`lib/paths.mjs`) | |
| `design-system.json` | Default design system (`{ "default": "<slug>" }`) | read by `design-systems/inject.mjs` | |
| `mcp-oauth/<server>/` | MCP OAuth tokens and client registration | `TokenStorage` (`engine/mcp-oauth/token-storage.mjs`) | yes |
| `mcp-tools/` | Cached external MCP tool lists | `engine/external-mcp-manager.mjs` | |
| `codex-oauth/auth.json` | Codex OAuth credentials | path from `engine/pi-model-registry.mjs` | yes |
| `bot-tokens.json` | Bot platform tokens | `bot/token-store.mjs` | yes |
| `bot-pairings.json` | Bot platform pairings | `bot/pairing.mjs` | |
| `bot-service.lock` | Single-instance lock for the bot host | `bot/bot-service.mjs` | |
| `vault-index-maintenance/` (`snapshots/`, `queue/`) and `backups/vault-index-maintenance/<ts>/` | Vault index maintenance state and backups | `src-tauri/sidecar/vault-index/` | |
| `para-manifest-migration/` | PARA manifest migration archive (see [para-runtime.md](para-runtime.md#manifest-migration-_metayaml-to-indexmd)) | `para/manifest-runtime-migration.mjs` | |
| `checkpoints/` | Session checkpoints | `src-tauri/sidecar/scripts/butler/checkpoint.mjs` | |
| `library-pins.yaml`, `sidebar-pins.yaml` | Library and sidebar pins | Rust `commands/library.rs`, `commands/sidebar_pins.rs` | |
| `last-session-date` | Morning-trigger marker | `hooks/morning-trigger-hook.mjs` | |
| `para-review-due.json` | Vault health review flag | read (and marked shown) by `hooks/para-context-hook.mjs` | |
| `agents/.migrated`, `agents/.backup-<ISO>/`, `agents/.archived-pre-migration/<ISO>/` | Marker, backup and archive from the one-time move of flat `.orion/agents/<slug>.md` files to `<vault>/agents/<slug>/` | `agents/runtime-migration.mjs` | |

To regenerate this inventory, search the writers: `rg -n "'\.orion'|\"\.orion\"" src-tauri/sidecar src-tauri/src -g "!**/node_modules/**" -g "!**/*.spec.*"`.

## agents/ — User-Created Agents (D3)

User-authored agents live at top-level `<vault>/agents/<slug>/`, not under `.orion/`. Each slug is a folder with `AGENTS.md` and `config.yaml` (required) plus optional `SOUL.md` and `MEMORY.md`. The vault layer replaces the bundled and plugin layers per slug at query time (see `agents-as-first-class-entities.md`).

Vaults that still have flat `<vault>/.orion/agents/<slug>.md` files are migrated to the folder layout by `agents/runtime-migration.mjs`, which first copies the originals to `.orion/agents/.backup-<ISO>/`. To roll back: copy the files from `.backup-<ISO>/` back to `.orion/agents/`, delete `<vault>/agents/`, and delete `.orion/agents/.migrated`.

## Non-PARA Directories Are Lowercase

`agents/` (top level), `.orion/` and everything under it are lowercase. Only the five PARA categories are uppercase. User skills live under `.orion/skills/`, not a top-level `skills/`.

## Vault Path Resolution

| Context | How to get the vault root |
| --- | --- |
| Rust Tauri commands | `get_orion_home_from_state(state)` (`src-tauri/src/vault/paths.rs`): reads `ActiveVaultState`, so it honours a registry `vault_path` override; `~/Orion` when no vault is active |
| Rust background (no state) | `get_orion_home_from_env()`: UID from the in-process auth state, then the `FIREBASE_UID` env var, then `~/Orion` |
| Sidecar, read paths | `getOrionHome()` (`src-tauri/sidecar/lib/paths.mjs`): `ORION_VAULT_ROOT`, else `~/Orion` |
| Sidecar, write paths | `requireVaultRoot()` (same file): `ORION_VAULT_ROOT`, else `null` |

Rust sets `ORION_VAULT_ROOT` and `FIREBASE_UID` for sidecar hosts in `src-tauri/src/sidecar/config.rs`. The value comes from `get_active_orion_home(Some(uid))`, which always builds `~/Orion/vaults/{uid}`, so a hand-edited registry `vaultPath` reaches `ActiveVaultState` but not the sidecar. Which resolvers honour the override is in [vault-path-model.md](vault-path-model.md#the-vault-path-override).

### Write vs read rule

| Use case | Function | When no vault is active |
| --- | --- | --- |
| Read paths, scanning, comparison | `getOrionHome()` | Falls back to `~/Orion/` |
| Write paths (create dirs or files) | `requireVaultRoot()` | Returns `null` |

**Rule:** code that creates files or directories in the vault must use `requireVaultRoot()` and handle `null` (skip, or throw a descriptive error), so a signed-out sidecar never writes into the legacy `~/Orion/` root. `bot/token-store.mjs` and `engine/mcp-oauth/token-storage.mjs` follow the rule. These writers still derive their path from `getOrionHome()` and fall back to `~/Orion/`: `plugins/constants.mjs`, `engine/pi-model-registry.mjs` (Codex OAuth), `scripts/butler/checkpoint.mjs`, `hooks/morning-trigger-hook.mjs` and `query/memory-enrichment.mjs`.

## Vault activation

On sign-in, `VaultProvider` (`src/components/providers/VaultProvider.tsx`) calls `ensure_vault_dirs`, then `set_active_vault`, then `check_vault_migration_needed`.

- `ensure_vault_dirs` (`src-tauri/src/commands/vault.rs`) runs the scaffolding: PARA directories, `.orion/` subdirectories, `Resources/` subdirectories, `.git` boundary, `CLAUDE.md`, profile directories, registry entry (plus `lastActiveAt`), CCW assets.
- `set_active_vault` resolves the paths (`resolve_active_vault`, honouring a registry `vault_path`), reconnects the Rust `DbState` to `profiles/{uid}/orion.db`, and stores the paths in `ActiveVaultState`. When a user is signed in, it then starts the cron and bot hosts, or restarts them, unless a host is already running on the new database path.

The full sign-in and sign-out sequence, including the auth broadcasts, the legacy-database cleanup and the `agents_reload` handling, is in [vault-path-model.md](vault-path-model.md).

## Legacy flat-layout migration

Older installs kept PARA content directly in `~/Orion/`. `migrate_to_vault` (`src-tauri/src/vault/migration.rs`), offered by `VaultMigrationScreen` (`src/components/auth/VaultMigrationScreen.tsx`), moves the `PARA_DIRS` into `~/Orion/vaults/{uid}/` and copies the legacy database into `profiles/{uid}/`. Because `ensure_vault_dirs` runs first, the vault `Resources/` and `.orion/` already contain scaffolded subdirectories and are skipped. The trigger conditions, the move rules and their consequences are in [vault-path-model.md](vault-path-model.md#legacy-flat-layout-migration).

## Changing a vault path safely

A path change is only complete when every consumer moves with it. Search for consumers, not just the helper you changed.

### Sites that must change together

| Concept | Sites |
| --- | --- |
| Vault root `~/Orion/vaults/{uid}` | `resolve_vault_paths` and `get_active_orion_home` (`src-tauri/src/vault/paths.rs`); `check_vault_migration_needed`, `run_vault_migration` (`src-tauri/src/commands/vault.rs`); `validate_project_path_for_active_profile_with_base` (`src-tauri/src/commands/chat.rs`); `ORION_VAULT_ROOT` forwarding (`src-tauri/src/sidecar/config.rs`) |
| Sidecar vault root | `getOrionHome()` / `requireVaultRoot()` (`lib/paths.mjs`), plus direct `process.env.ORION_VAULT_ROOT` reads across the sidecar |
| Profile directory `{AppData}/profiles/{uid}` | `resolve_vault_paths` (`paths.rs`); `profile_db_path_for` and `derived_profile_db_path` (`src-tauri/src/sidecar/config.rs`); `migrate_to_vault` (`vault/migration.rs`) |
| Device registry `~/Orion/.device/` | `resolve_device_paths_with_base` (`paths.rs`); `VaultRegistry` (`vault/registry.rs`) |
| PARA category names | `ensure_vault_dirs` (`commands/vault.rs`), `PARA_DIRS` (`vault/migration.rs`), `src-tauri/src/memory/indexer.rs`, `commands/archive.rs`, `loadEntityClaudeMd` (`src-tauri/sidecar/cron/context.mjs`), and the other literal sites found by the search below |
| `Resources/` structural subdirectories | `ensure_vault_dirs` and `RESOURCES_STRUCTURAL_DIRS` (`src-tauri/sidecar/cron/stale-detection.mjs`) |
| `.orion/skills` | `userSkillsDirFor` (`lib/paths.mjs`), `ORION_USER_SKILLS_DIR` (`src-tauri/src/sidecar/config.rs`), Studio (`commands/skill.rs`, `commands/capability.rs`), `ensure_vault_dirs` |
| `<vault>/agents` | `query/session-config.mjs`, `agents/loader.mjs` callers, `agents/runtime-migration.mjs` |

Search commands:

```bash
# Vault root (helpers and direct env reads)
rg -n "getOrionHome|requireVaultRoot|process\.env\.ORION_VAULT_ROOT" src-tauri/sidecar -g "*.mjs" -g "!node_modules"
rg -n "get_orion_home|get_active_orion_home|resolve_vault_paths|join\(\"vaults\"\)" src-tauri/src

# PARA category literals, either quote style, either case
rg -n -i "[\"'](projects|areas|resources|archive|inbox)[\"']" src-tauri/sidecar -g "*.mjs" -g "!node_modules"
rg -n -i "\"(projects|areas|resources|archive|inbox)\"" src-tauri/src

# Hard-coded paths in tests
rg -n "Orion/(projects|areas|resources)|/mock/home/Orion/" tests -g "*.ts"
```

### Check both directions and cached state

| Direction | Question |
| --- | --- |
| Parent to child | Rust sets `cmd.env("ORION_VAULT_ROOT", …)` on child processes only. Does the child read it, and does any Rust code wrongly expect it in its own environment? (`env-var-forwarding.md`) |
| Child to parent | A child emits a relative path. Does the parent resolve it against the same root and case? |
| Boot to runtime | A value cached at startup (a `static`, a struct field, a module-level constant such as `ORION_PLUGINS_DIR`) does not follow a later sign-in or vault switch. Re-resolve it, or restart the host that holds it, as `set_active_vault` does for the cron and bot hosts when their database path changes. |

## Related docs

- [vault-path-model.md](vault-path-model.md): UID to path resolution, the registry override, activation, sign-out and the legacy migration
- [para-runtime.md](para-runtime.md): PARA manifests, write paths and the SQLite mirror
- [vault-index.md](vault-index.md): the managed `index.md` and `log.md` regions and `.orion/vault-index-maintenance/`
- [agents-as-first-class-entities.md](agents-as-first-class-entities.md): the agent folders under `<vault>/agents/`
- [ccw.md](ccw.md): the CCW assets scaffolded into the vault
- [orion-isolation-architecture.md](orion-isolation-architecture.md): why the Pi runtime ignores the user's global config
- [env-var-forwarding.md](env-var-forwarding.md): how `ORION_VAULT_ROOT` reaches child processes
- [temp-file-conventions.md](temp-file-conventions.md): the `.cache/` directories
