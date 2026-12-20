> Last verified against code: **2026-11-11**.

# Migrations log (recent)

**Current max:** `0066_drop_social_publishing` (`LATEST_MIGRATION_VERSION = 66` in `src/db/migrations/runner.ts`; check with `grep LATEST_MIGRATION_VERSION src/db/migrations/runner.ts`). The executed path is the `applyMigrationNNNN` chain in `runner.ts`, called from `applyMigrations()`; the `.sql` pairs are artifacts. How to add a migration (including adding a row here): [../development/migrations.md](../development/migrations.md). Older history (0043 and below): read `runner.ts` and `git log src/db/migrations/`.

Each row summarises the `applyMigrationNNNN` function of that number; the function's own comment is the detailed record.

| # | Name | What it does |
|---|------|--------------|
| 0066 | `drop_social_publishing` | Drops the 0056 mirror tables (`social_scheduled_posts`, `social_connected_accounts`) and their indexes, all `IF EXISTS`, after social publishing was removed. 0056 stays shipped and unedited. The down file recreates the empty tables as 0056 defined them. |
| 0065 | `path_access_grants` | Durable, operation-bound path grants: one row per (canonical resource, capability `read`/`write`/`delete`, project path); `kind` file/directory + explicit `recursive`; `decision` is `allow` only; `pending`/`active`/`disabled` staging like `tool_access_rules`. Rust `src-tauri/src/path_grants.rs` writes it and also creates the table in `DbState::ensure_required_tables` (`src-tauri/src/db/mod.rs`). Down = drop (every granted path prompts again). |
| 0064 | `unrestricted_consent_receipts` | Identity-scoped Unrestricted-mode consent receipts: one row per (contract version, Firebase uid, 0063 `instance_id`). Rust `src-tauri/src/unrestricted_consent.rs` writes it and also creates the table in `ensure_required_tables`; without a current row `send_message` runs a requested `unrestricted` query as `sandboxed`. Down = drop (everyone becomes consent-pending). |
| 0063 | `active_database_identity` | Singleton `orion_database_identity.instance_id`, made immutable by insert/update/delete guard triggers; used by the query authority envelope with the OS file identity. The runner validates stamped state and reconciles missing guards without rotating identity. Rust mirrors it via `ensure_active_database_identity` in `ensure_required_tables`. See [active-database-authority.md](active-database-authority.md). |
| 0062 | `session_lineage_operations` | Durable fork/merge journal: immutable request snapshots plus validated `pending`/`adopted` receipts; target ids are unique text without target-row foreign keys because pending rows predate the target rows. See [orion-session-tables.md](orion-session-tables.md). |
| 0061 | `pi_runtime_sessions` | Adds `runtime_session_id`, `runtime_kind` (`'unknown'\|'legacy'\|'pi'`, NOT NULL DEFAULT `'unknown'` with CHECK) and `legacy_sdk_session_id` to `conversations`; `sdk_session_id` is left untouched. `update_runtime_identity` stamps `'pi'` or `'legacy'`; `'legacy'` is sticky. |
| 0060 | `access_profiles_and_permission_grants` | Creates `tool_access_rules` (allow/block, project or global scope, `pending`/`active`/`disabled`). Copies `mcp_tool_permissions` rows (global rows and project blocks active, project allows disabled) and permanent `tool_permission_memory` rows (disabled). |
| 0059 | `mcp_servers_index` | Derived, rebuildable mirror of installed MCP server config; `.mcp.json` stays the source of truth. |
| 0058 | `dream_verdicts` | Significance cache for the nightly dream-cycle: verdict `worth`/`routine` keyed by journal file path + content hash, so unchanged days are not re-scored. |
| 0057 | `normalize_task_statuses_resweep` | Re-applies 0034's legacy → canonical `para_tasks.status` mapping (backup in `_migration_0057_status_backup`) and adds the `trg_para_tasks_status_audit` trigger. |
| 0056 | `social_publishing` | Local mirror tables for social publishing: `social_scheduled_posts` and `social_connected_accounts`. The vendor queue owns delivery. Dropped by 0066. |
| 0055 | `para_status_audit_triggers` | AFTER-UPDATE-OF-status audit triggers on `para_projects`, `para_areas`, `para_resources`; a status write leaves a `source='db_trigger'` row in `entity_changes`. |
| 0054 | `para_path_file_to_dir` | Re-values `para_{projects,areas,resources}.path` from the manifest FILE (`_meta.yaml` / `index.md`) to the bundle DIRECTORY; backup in `_migration_0054_path_backup`. |
| 0053 | `canvas_multicanvas` | Adds nullable `canvas_state.canvases` (JSON `CanvasInstance[]`); the legacy single-canvas columns are still written. |
| 0052 | `agent_visibility` | Adds `agents.visibility` (`chat`/`subagent`/`both`, default `both`); a derived column re-computed from `config.yaml`. |
| 0051 | `archive_columns` | Adds `is_archived`/`archived_at` to `session_index` and `conversations`; adds `kind`, `archive_category`, `archive_days_idle` to `autopilots` and `archive_entity_*`/`archive_reason` to `autopilot_runs`; seeds the sentinel agent `agent_system_archive`. |
| 0050 | `feature_agents_v2_reflip` | Sets `user_preferences.feature_agents_v2` from `'false'` back to `'true'` (seeds it if missing). |
| 0049 | `credential_audit_log` | BYOK credential audit log; Rust also creates the same table in `src-tauri/src/credentials/audit.rs` (`ensure_table`). |
| 0048 | `cron_telemetry` | Creates `cron_telemetry`. No code writes to it; the table and existing rows are kept. |
| 0047 | `feature_agents_v2_flip` | Flips the `feature_agents_v2` default to `'true'`. |
| 0046 | `multica_corrections` | Drops `activity_log`, splits `autopilots` into `autopilots` + `autopilot_triggers` + `autopilot_runs`, drops `para_tasks.position` and `session_index.para_task_run_id`, adds `para_task_comments.parent_id`. |
| 0045 | `agents_and_task_runs` | Creates `agents`, `para_task_runs`, `task_run_messages`, `para_task_comments`, `activity_log`, `mentions`, `autopilots`; adds `session_index.provider` (default `'claude_sdk'`) and `session_index.para_task_run_id`; renames `para_tasks.seq` to `entity_seq`, adds a new global `para_tasks.seq` plus `assignee_type`, `assignee_id`, `identifier` and `position`, installs the seq allocator and identifier render triggers, and seeds the `feature_agents_v2` flag. |
| 0044 | `fork_merge_lineage` | Adds `session_index.parent_session_id`, `session_index.transaction_id` and `conversations.parent_conversation_id`, with three indexes. |

## Related docs

- [../development/migrations.md](../development/migrations.md): how migrations run and how to add one
- [frontend-database-layer.md](frontend-database-layer.md): how the webview opens the database and runs the migration chain
- [active-database-authority.md](active-database-authority.md): the 0063 identity row and the Rust-side `ensure_required_tables` mirrors
- [orion-session-tables.md](orion-session-tables.md): the session tables that 0044, 0051, 0061 and 0062 change
