> Last verified against code: **2026-11-11**.

# Conversation storage — the dual-store contract

Orion stores every conversation in **two places on purpose**. They are not copies of each other —
they store different things for different consumers. Issue #609 documents the failure the laws
below prevent (a same-project "switch" that archived live transcripts).

| Store | Location | What it holds | Who reads it |
|---|---|---|---|
| **JSONL — the model's memory** | `{appData}/pi-sessions/{conversationId}/{ts}_{runtimeSessionId}.jsonl` | Pi's full transcript: every message **and** every tool call/result. Written live by the Pi SDK `SessionManager` during the turn. | The model. `createOrResumeSession` (`engine/pi-session-manager.mjs`, called from `engine/pi-session.mjs`) resumes it with `SessionManager.continueRecent(cwd, sessionDir)` on a follow-up, or with `SessionManager.open` on the exact runtime file when a project-switch receipt supplies a runtime-id override. |
| **SQLite — the app's memory** | `profiles/{firebase_uid}/orion.db` → `messages` / `conversations` (+ `session_index`) | Clean user/assistant turns, conversation metadata and runtime identity (migration 0061: `runtime_kind`, `runtime_session_id`, `legacy_sdk_session_id`). Saved at turn completion and at 30 s intermediate checkpoints (`StreamingSession.INTERMEDIATE_SAVE_INTERVAL_MS` in `src/lib/sdk/streaming-session.ts` → `save_conversation_turn` in `src-tauri/src/commands/conversation/crud.rs`). | The chat window, the sidebar, the memory/embedding pipeline (`src-tauri/src/memory/session_indexer.rs`), session tools, fork/merge lineage, and the recovery seed. |
| **Context mirror** | `{appData}/context/{conversationId}.json` | Rolling summary from `query/conversation-context.mjs`: the last `MAX_TURNS` (20) turns, each message truncated to `MAX_CONTENT_LENGTH` (2000 chars), tool results to `MAX_TOOL_RESULTS` (1000 chars), and the rendered summary capped at `MAX_SUMMARY_CHARS` (8000 chars). | Last-resort seed only, plus the seeded fork/merge target, whose turns `persistConversationSeed` writes to the same file ([sessions-runtime.md](sessions-runtime.md)). |

Why not JSONL-only: the sidebar, instant history rendering, conversation embedding, lineage and all
pre-Pi (legacy) history need SQLite. Why not SQLite-only: Pi owns JSONL natively, and SQLite lacks
the tool-level fidelity a resume needs.

Table and column details for the SQLite side: [orion-session-tables.md](orion-session-tables.md).
Id shapes: [session-id-management.md](session-id-management.md). Conversion of a legacy
conversation (from the removed Claude Agent SDK runtime) to Pi:
[sessions-runtime.md](sessions-runtime.md#legacy-to-pi-conversion); the decision is
[ADR-008](../adr/ADR-008-pi-only-runtime.md). The structured continuity record is a third,
recovery-only store: [continuity-store.md](continuity-store.md). Paths that start with `engine/`,
`query/`, `sessions/` or `sdk-runner.mjs` are relative to `src-tauri/sidecar/`.

## The laws

1. **JSONL lives exactly as long as its conversation.** No age-based pruning and no cleanup sweeps
   touch `pi-sessions/`. Three reachable code paths remove files there, and only one of them can
   remove an existing conversation's transcript (the project-switch machinery described at the end
   of this doc can also move or remove files there, but only after an archive the app never
   dispatches):
   - **The user-initiated conversation delete.** `delete_conversation`
     (`src-tauri/src/commands/conversation/crud.rs`) kills the conversation's sidecar, deletes the
     `messages`, `conversations` and `session_index` rows in one transaction, then calls
     `cleanup_conversation_files`, which removes `pi-sessions/{conv}/`, `context/{conv}.json` and the
     continuity records. It does not remove the `{appData}/pi-lineage/{conv}.*` lineage manifests
     (`manifestPaths` in `sessions/pi-lineage-bridge.mjs`) or the `session_lineage_operations` rows
     for a fork/merge target; that journal is append-only (a `BEFORE DELETE` trigger aborts every
     row delete, `applyMigration0062` in `src/db/migrations/runner.ts`, and the table has no foreign
     key to `conversations`). Lineage staging and those manifests are described in
     [sessions-runtime.md](sessions-runtime.md#fork-and-merge-lineage). Deleting a conversation MUST delete the transcript — a UI delete that
     leaves the plaintext JSONL on disk is a privacy defect. The sidecar's `cleanup_conversation` stdin
     command (`sdk-runner.mjs` → `cleanup-conversation.mjs` → `deleteSession`) covers the same
     surface but nothing in Rust or the frontend sends it.
   - **The legacy-conversion failure rollback** (`sessions/legacy-session-bridge.mjs`). It removes
     only the files the failed attempt created (it snapshots the directory first and keeps every
     pre-existing file), and removes the directory only when nothing pre-existing remains.
   - **The lineage bridge's owned-stage cleanup** (`sessions/pi-lineage-bridge.mjs`,
     `removeOwnedStage`). It removes the fork/merge staging directory it created next to the
     conversation directories (with the staged temp files it owns, identity-checked), and, when
     linking the target marker fails, `rmdir`s the fork/merge **target** directory only if the same
     attempt created it and it is empty. It never touches a source conversation's directory.
2. **A switch to the project a conversation is already in is a total no-op.** The authoritative
   verdict is decided inside the CAS transaction in `apply_project_switch_cas`
   (`src-tauri/src/commands/conversation/project_switch.rs`) — never from a snapshot read outside it
   (TOCTOU). Two upstream layers avoid redundant work but are heuristics, not authorities: the Pi
   project-detect middleware skips the query's own project (`engine/pi-hooks.mjs`, realpath,
   case and separator normalised; external-path projects can slip past it), and `applyLink` in
   `src/lib/sdk/streaming-session/tauri-event-handlers.ts` does not queue a switch when the session
   store already shows the project. The frontend never cancels a queued assignment from store
   state — the Rust no-op arbitrates.
3. **A real project switch keeps the transcript.** No archive control is dispatched and the entire
   runtime identity survives the CAS (`runtime_session_id` included). The switch is a pure
   dual-table SQLite flip (`conversations` and `session_index` in one transaction). The query lease
   is taken only when a live sidecar handle exists (lease-if-live — no spawn for a cold
   conversation). The live-session cache self-invalidates on the next turn because the authority
   fingerprint (`buildAuthorityFingerprint` in `engine/pi-session-fingerprint.mjs`) includes
   `projectPath` and `executionCwd`, and the session resumes from its JSONL under the new project
   context. `pi-session-archives/` receives no new entries.
4. **The model must never silently start empty while the UI still shows history.** If a
   conversation's JSONL is missing **or unusable** (corruption, manual deletion), the fresh session
   reseeds from the bounded SQLite tail that `send_message` attaches as `legacyHistoryFallback`
   (the "#609 FM-C" branch in `engine/pi-session-host.mjs`). The gate is `hasUsableSessionFiles`
   (`engine/pi-session-manager.mjs`), which validates the newest file's header, so a corrupt
   `.jsonl` counts as missing. The reseed applies to every runtime kind except `legacy`, including
   never-stamped `'unknown'` rows. Unusable persistence with no recognised legacy identity degrades
   to this reseed instead of failing the send (`query/run-pi-engine.mjs`). Any path that removes
   JSONL MUST leave this seed route intact.
   The seed renders with `PI_RECOVERY_SEED_BUDGET` (`engine/pi-session-manager.mjs`: 20 messages /
   1,500 chars each / 32,000 total, oldest shed first) — everything the 20-turn tail can carry.
   The 6,000-char `PI_CROSS_ENGINE_CONTEXT_CONTRACT` is NOT used here (it kept only the oldest ~3
   of 20 full-length turns); it stays frozen because its output is hashed into persisted
   project-switch receipts. Raising the 20-turn bound itself needs `chat.rs`, the resolver, and the
   transcript reader changed in lockstep.
5. **The frontend's runtime identity mirrors the DB stamp — and only the DB stamp.**
   `update_runtime_identity` returns the identity the row holds AFTER the write (`legacy` is sticky:
   a later `pi` stamp never relabels a `legacy` row, so the result can differ from the input). The
   `complete` handler in `tauri-event-handlers.ts` mirrors that persisted value into memory
   (`setRuntimeIdentity`) and mirrors nothing when the stamp fails — memory must never advance past
   the DB, because a concrete in-memory kind/id against an unstamped row fail-closes every send.
   The fail-closed gate in `send_message` treats a frontend `'unknown'` kind as defer-to-DB; only a
   *different concrete* kind fails closed (`legacy_history_fallback_from_connection` in
   `src-tauri/src/commands/chat.rs`). Nothing may null the in-memory identity outside session
   teardown.

## The follow-up flow (message 2+)

This is the single description of resume; other docs link here.

1. `StreamingSession.send()` passes `runtimeSessionId` / `runtimeKind` / `legacySdkSessionId` to
   `send_message` (the wire option `sessionId` is a compat name that carries the runtime id).
2. `send_message` (`src-tauri/src/commands/chat.rs`) reads the conversation row and the bounded
   message tail in one SQLite read transaction, fails closed if the asserted identity disagrees with
   the row, and substitutes the **DB identity as authoritative** into `QueryOptions`, with the tail
   attached as `legacyHistoryFallback`.
3. The sidecar runs `query/run-pi-engine.mjs` → `engine/pi-session-host.mjs`:
   - live-cache hit (interactive chat only, fingerprints match) → reuse the cached session (cache,
     fingerprints and eviction: [engine-module-map.md](engine-module-map.md#the-pi-live-session-cache));
   - else, when `hasUsableSessionFiles` is true → `createOrResumeSession` resumes the JSONL
     (`continueRecent`, or exact `SessionManager.open` when a project-switch receipt supplies the
     runtime id);
   - else → fresh session seeded by legacy resolution, the FM-C SQLite tail, or the context mirror.
4. `complete` carries `runtimeSessionId` / `runtimeKind`; Rust re-emits it as
   `orion://session/complete` (`src-tauri/src/sidecar/registry/routing.rs`).
5. The frontend stamps the DB (`update_runtime_identity`) and mirrors the identity the stamp
   **returned** into memory — nothing is mirrored when the stamp fails.

## Project-switch archive machinery still in the tree

`engine/pi-project-switch-state.mjs` and `engine/pi-project-switch-control.mjs` implement an
archive-and-reseed project switch. The archive half is unreachable from the app: the sidecar still
dispatches an `archivePiProjectSwitch` stdin command (`sdk-runner.mjs`), but no Rust code sends it
(`SidecarCommand::ArchivePiProjectSwitch` in `src-tauri/src/sidecar/types.rs` is constructed only in a
test). The archive renames the whole `pi-sessions/{conv}/` directory into `pi-session-archives/`, and releasing a consume
attempt unlinks the header-only JSONL that attempt created in `pi-sessions/{conv}/`
(`finalizeReleasedCleanup`, `releaseConsumeFamily`). The consume half is live: every interactive
chat turn calls
`consumePiProjectSwitchPreparedReceipt` (`engine/pi-session-host.mjs`) before session setup, when
`ORION_APP_DATA_DIR` is set and `ORION_PROCESS_GENERATION` is a positive integer. When the
conversation has no project-switch records it returns `{ status: 'none' }` and the turn proceeds
normally; a `seed` or `resume` receipt is the only source of the exact-runtime-id override in step 3
above.

## Related docs

- [orion-session-tables.md](orion-session-tables.md): the SQLite tables, their writers and the dual-table rules
- [session-id-management.md](session-id-management.md): id shapes and event routing
- [sessions-runtime.md](sessions-runtime.md): legacy-to-Pi conversion and fork/merge lineage
- [engine-module-map.md](engine-module-map.md): `pi-session-host`, `pi-session-manager` and the live-session cache
- [continuity-store.md](continuity-store.md): the structured continuity record
- [frontend-session-lifecycle.md](frontend-session-lifecycle.md): create, restore, switch and delete in the frontend
- [ADR-008](../adr/ADR-008-pi-only-runtime.md): the Pi-only runtime decision
