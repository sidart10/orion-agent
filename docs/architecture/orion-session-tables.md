> Last verified against code: **2026-11-11**.

# Orion Session Tables

A chat session is stored as a **pair of rows**: one in `session_index` (what the sidebar lists) and
one in `conversations` (metadata, runtime identity, counters). `messages` holds the turns and
`session_lineage_operations` journals fork/merge. This doc lists the columns, every code path that
writes the pair, and the rules that keep the two tables consistent.

Schema sources: Drizzle definitions in `src/db/schema/session-index.ts` and
`src/db/schema/conversations.ts`; the executed DDL is the fresh-install baseline
`src/db/migrations/sql.ts` plus the `applyMigrationNNNN` chain in `src/db/migrations/runner.ts`.
Where the two differ, the DDL is what the database holds. Id shapes:
[session-id-management.md](session-id-management.md). What lives outside SQLite (the Pi JSONL
transcript): [conversation-storage.md](conversation-storage.md). Paths that start with `query/` are
relative to `src-tauri/sidecar/`.

## The tables

### `session_index` — one row per sidebar session

| Column | Notes |
|---|---|
| `id` | PK, the sessionId (`orion-{type}-{suffix}`) |
| `conversation_id` | NOT NULL, FK → `conversations.id` ON DELETE CASCADE |
| `type` | NOT NULL. Drizzle types it `daily \| project \| inbox \| adhoc`; spawned sessions write `agent` |
| `display_name` | NOT NULL; the sidebar label. `rename_session` writes it and `conversations.title`; auto-generated titles (`update_conversation_title`) write only `conversations.title` |
| `last_active` | NOT NULL; sidebar sort key |
| `is_active` | default 1; the sidebar lists only `is_active = 1` |
| `tasks_completed`, `captures_made` | default 0 |
| `tags` | default `''`; comma-separated `key:value` pairs, written by `tag_session` |
| `parent_session_id` | migration 0044; FK → `session_index.id` ON DELETE SET NULL; set on fork/merge targets |
| `transaction_id` | migration 0044; written per query by the sidecar (`updateSessionIndexTxnId` in `query/build-query-context.mjs`); NULL when a lineage target is adopted |
| `provider` | migration 0045; `TEXT DEFAULT 'claude_sdk'`. Ordinary inserts do not set it, so they get `'claude_sdk'`; lineage adoption writes `'pi'`. The value is not a runtime indicator — every query runs on Pi. |
| `is_archived`, `archived_at` | migration 0051; the sidebar lists only `is_archived = 0` |

`session_index` has **no `project_id` column**. The sidebar reads the project through the join.

### `conversations` — one row per conversation

| Column | Notes |
|---|---|
| `id` | PK, the conversationId (`conv_…`) |
| `title` | auto-generated or renamed title |
| `type` | NOT NULL; same vocabulary as `session_index.type` |
| `project_id` | the session's project; the only place the project link is stored |
| `started_at` | NOT NULL; set at insert |
| `last_message_at`, `message_count` | written by `save_conversation_turn` |
| `context_summary` | written by `update_context_summary` |
| `active_request_id` | in-flight request id, crash-recovery state ([session-id-management.md](session-id-management.md)) |
| `total_input_tokens`, `total_output_tokens`, `total_cost_usd` | token totals (`total_cost_usd` is TEXT) |
| `sdk_session_id` | legacy Claude-runtime session id, read-only; written once at insert by `get_or_create_conversation` |
| `runtime_session_id`, `runtime_kind`, `legacy_sdk_session_id` | migration 0061; `runtime_kind` is NOT NULL DEFAULT `'unknown'` with CHECK `unknown \| legacy \| pi`. Only `update_runtime_identity` and lineage adoption write them. |
| `parent_conversation_id` | migration 0044; FK → `conversations.id` ON DELETE SET NULL |
| `is_archived`, `archived_at` | migration 0051 |

### `messages` and `session_lineage_operations`

`messages` (`conversation_id` FK → `conversations.id` ON DELETE CASCADE) holds the saved turns;
`save_conversation_turn` writes it. `session_lineage_operations` (migration 0062) is the fork/merge
journal described under [Fork/Merge Operations](#forkmerge-operations).

## The dual-table rules

1. **Insert and delete the pair together, in one transaction.** A `conversations` row without a
   `session_index` row never appears in the sidebar; `get_recent_sessions`
   (`src-tauri/src/commands/session.rs`) uses an INNER JOIN.
2. **`type` is mirrored by triggers.** Migration 0012 installs `sync_session_type_on_conv_update`
   and `sync_session_type_on_index_update` (`runner.ts`): an `UPDATE OF type` on either table is
   copied to the other. The project-link commands still write both tables explicitly.
3. **Nothing else is mirrored automatically.** `is_archived`/`archived_at` must be written to both
   tables in one transaction (`archive_item`, `restore_from_archive` in
   `src-tauri/src/commands/archive.rs`). A user rename writes `display_name` and `title` through
   `rename_session`.
4. **Single-table columns:** `project_id`, `title`, counters and runtime identity live only on
   `conversations`; `last_active`, `tags`, `transaction_id` and `provider` only on `session_index`.

## Writers

Code that inserts or deletes the pair. Every row is a separate place to update when either table's
schema changes; the two sidecar writers are outside every Rust command, so no Rust compile flags
them.

| Code path | Does | Transaction |
|---|---|---|
| `create_session` (`src-tauri/src/commands/session.rs`) | inserts both; `ON CONFLICT` reactivates an existing `session_index` row | yes |
| `ensure_session_row` (`session.rs`) | idempotent insert of both with caller-provided ids; see [Ephemeral-Session Pattern](#ephemeral-session-pattern-launchpad--first-success-persistence) | yes |
| `delete_empty_session_row` (`session.rs`) | deletes both only when `message_count = 0` | yes |
| `create_session_programmatically` (`session.rs`) | inserts both, type `agent`, id `orion-spawn-{uuid}`; registered in `src-tauri/src/lib.rs`, no caller in `src/` | yes |
| `get_or_create_conversation` (`src-tauri/src/commands/conversation/crud.rs`) | inserts both when the conversation is new, else bumps `last_active` | **no** — two separate statements |
| `delete_conversation` (`crud.rs`) | deletes `messages`, `conversations`, `session_index`, then the on-disk files | yes |
| `fork_session`, `merge_sessions` (`src-tauri/src/commands/session_lineage.rs`) | inserts both target rows and marks the journal `adopted` | yes (`BEGIN IMMEDIATE`) |
| sidecar `spawn_session` tool (`src-tauri/sidecar/memory/tools.mjs`) | direct SQLite insert of both, type `agent`, id `orion-spawn-{uuid}` | yes (`BEGIN`/`COMMIT`) |
| `orion session spawn` CLI (`src-tauri/sidecar/cli/commands/session.mjs`) | same SQL as the tool | yes (`BEGIN`/`COMMIT`) |

`save_conversation_turn` (`crud.rs`) also inserts a bare `conversations` row (type `adhoc`) when the
conversation does not exist yet, without a `session_index` row. `ensure_session_row` uses
`ON CONFLICT(id) DO NOTHING` on `conversations` so it never overwrites that row.

The frontend never writes these tables directly; every write goes through a Tauri command.

**Known drift:** `get_or_create_conversation` breaks rule 1 — it inserts `conversations` and then
`session_index` as two separate statements with no transaction, so a failure between them leaves a
conversation that never appears in the sidebar.

## Project link

Two commands set `conversations.project_id` and flip `type` between `adhoc` and `project` on both
tables:

| Command | Use | Behaviour | Callers |
|---|---|---|---|
| `update_conversation_project_id` (`crud.rs`) | before the first message, and to clear an invalid project | two separate `UPDATE`s, no transaction | `src/components/context/ProjectSelector.tsx` (pre-first-message binding), `src/components/chat/ProjectControl.tsx` (persisted sessions only), `src/hooks/useStreamingSession.ts` (clears the project on the `PROJECT_PATH_INVALIDATED` chat event) |
| `switch_conversation_project` (`src-tauri/src/commands/conversation/project_switch.rs`) | mid-conversation switch | compare-and-swap inside one transaction; requires exactly one row updated in each table; same-project switch is a no-op | `src/components/context/ProjectSelector.tsx` (confirmed switch), `src/lib/sdk/streaming-session/tauri-event-handlers.ts` (deferred auto-switch after a turn completes) |

The switch keeps the Pi transcript and the runtime identity ([conversation-storage.md](conversation-storage.md), laws 2 and 3).

## Fork/Merge Operations

Migration 0044 added `parent_session_id` and `parent_conversation_id`; migration 0062 added the
`session_lineage_operations` journal (status `pending` → `adopted`; `operation_id` equals
`target_session_id`; at most 40 sources and 40 transcript turns).

The end-to-end sequence (target reservation, sidecar clone or seed, attestation, timeouts,
quarantine and every failure code) is in
[sessions-runtime.md](sessions-runtime.md#fork-and-merge-lineage). The row-level rules in
`src-tauri/src/commands/session_lineage.rs`:

1. **Pending snapshot.** Rust validates the caller's target ids (1–128 ASCII bytes from
   `[A-Za-z0-9_-]`) and sources, then commits an immutable `pending` row (sources, bounded
   transcript, target cwd, display name, digests) in a `BEGIN IMMEDIATE` transaction and releases
   the database. Pi preparation never runs while SQLite is locked.
2. **Adoption.** After the sidecar receipt is attested, one `BEGIN IMMEDIATE` transaction inserts
   `conversations` (with the prepared runtime identity), inserts `session_index` with
   `provider = 'pi'` and `transaction_id = NULL`, and moves the journal row from `pending` to
   `adopted`.
3. **Replay.** Retrying with the same target ids replays the stored snapshot, never mutable source
   rows; a retry of an `adopted` operation validates the journal row and both target rows and
   returns without dispatching sidecar control. Partial or pre-existing target rows, a journal row
   that does not match the request, id reuse and conflicting receipts fail closed.
4. **Parents.** For a merge with several sources, `parent_session_id` / `parent_conversation_id`
   point at the **first** source (and are NULL if that source no longer exists at adoption).
5. **Legacy columns.** New targets keep `sdk_session_id` and `legacy_sdk_session_id` NULL; lineage
   never copies, reads, rewrites or deletes legacy session files from the removed Claude Agent SDK
   runtime.
6. **Append-only journal.** A `BEFORE DELETE` trigger (`applyMigration0062` in `runner.ts`) aborts
   every row delete, so `delete_conversation` leaves a target's journal row in place.

## Ephemeral-Session Pattern (Launchpad / First-Success Persistence)

Use this pattern for any surface that must not persist a session unless the first turn succeeds
(the launchpad, or any UX where a failed first request should leave no sidebar trace), instead of
calling `create_session` up front.

1. **Frontend synthesizes ids up front.** The New Session handler in
   `src/components/layout/AppShell.tsx` builds `orion-adhoc-{uuid}` / `conv_adhoc-{uuid}` from one
   `crypto.randomUUID()`, inheriting `type='project'` and `projectId` when a project is the active
   context, and puts a `Session` with `ephemeral: true` in the store. No IPC, no DB write.
2. **The streaming session uses those ids normally**, so `activeSession` is never null during the
   submit-to-first-token window.
3. **On the first streamed chunk** (`orion://message/chunk`, which carries both text and thinking
   deltas): `promoteEphemeralOnFirstDelta`
   (`src/lib/sdk/streaming-session/tauri-event-handlers.ts`) calls `ensure_session_row` and, on
   success, flips `ephemeral: false`. It acts only while the ephemeral session is still the active
   session. A `Set<conversationId>` guards against concurrent chunks; a failed promotion is retried
   on the next chunk.
4. **On error while the actor holds zero messages:** the error handler drops the store session
   (`setActiveSession(null)`) and calls `delete_empty_session_row` (`deleteEmptySessionRow` in
   `src/lib/ipc/conversation.ts`). Rust refuses to delete when `message_count > 0`.
   `StreamingSession.send()` sends `SEND` to the actor (which adds the user message) before it
   invokes `send_message`, so after an ordinary send this branch does not fire and the failed
   session stays in the store as ephemeral, with no row unless a chunk already promoted it
   ([frontend-streaming-pipeline.md](frontend-streaming-pipeline.md)).

`AppShell.tsx` is the only `ephemeral: true` creator in `src/`. Before the first chunk,
`send_message` accepts a conversation with no row as long as the request asserts no runtime
identity (`legacy_history_fallback_from_connection` in `src-tauri/src/commands/chat.rs`).
Frontend details (sidebar entry on promotion, promotion skipped when the user switches away
before the first chunk) are in [frontend-session-lifecycle.md](frontend-session-lifecycle.md#create).

## Related docs

- [frontend-session-lifecycle.md](frontend-session-lifecycle.md): how the frontend creates, opens, archives and deletes the pair
- [conversation-storage.md](conversation-storage.md): JSONL versus SQLite laws and the follow-up flow
- [session-id-management.md](session-id-management.md): id shapes and event routing
- [sessions-runtime.md](sessions-runtime.md): fork/merge sequence, session queries and the `spawn_session` tool
- [migrations.md](../development/migrations.md): adding a migration to `runner.ts`
- [migrations-log.md](migrations-log.md): what each migration changed
