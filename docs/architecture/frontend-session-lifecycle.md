> Last verified against code: **2026-11-11**.

# Frontend session lifecycle

This doc follows one conversation through the frontend: how it is created, activated, sent, restored on launch, switched, renamed, archived and deleted, and which in-memory tier holds its live `StreamingSession`. Read it before you touch session creation, the sidebar actions or `useStreamingSession`. It does not repeat the id shapes ([session-id-management.md](session-id-management.md)), the JSONL-versus-SQLite laws and the follow-up resume flow ([conversation-storage.md](conversation-storage.md)), or the table columns and every writer of the table pair ([orion-session-tables.md](orion-session-tables.md)). The XState machine and the event handlers are in [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md); the New Session button is in [frontend-app-shell.md](frontend-app-shell.md); the store inventory is in [frontend-stores.md](frontend-stores.md).

## The three layers

| Layer | Code | Holds | Lifetime |
|---|---|---|---|
| Session store | `useSessionStore` in `src/stores/sessionStore.ts` | `activeSession` (a `Session`: metadata, the messages `load_session` returned plus any older pages prepended, runtime identity), `recentSessions` (sidebar metadata), `activeRequests` (keyed by conversationId) | App process; `reset()` on sign-out |
| Streaming sessions | `SessionManager` in `src/lib/sdk/session-manager.ts`, one singleton from `getSessionManager()` in `src/hooks/useStreamingSession.ts` | One `StreamingSession` (`src/lib/sdk/streaming-session.ts`) per sessionId: the XState actor, the Tauri event subscription, the in-memory runtime identity | App process; see [Session tiers as wired](#session-tiers-as-wired) |
| SQLite | Tauri commands in `src-tauri/src/commands/session.rs`, `src-tauri/src/commands/conversation/crud.rs`, `src-tauri/src/commands/archive.rs` | The `session_index` + `conversations` pair and `messages` | Durable |

Apart from the schema migrations that `src/db/init.ts` runs (which also install the triggers that mirror `type` between the two tables), no frontend code writes rows in the session tables; every lifecycle write is a Tauri command. The one other writer in the source tree is dead code: `SessionStore` in `src/lib/sdk/session-store.ts` opens `sqlite:orion.db` through `@tauri-apps/plugin-sql` and creates its own `sessions` table, but nothing outside the `src/lib/sdk/index.ts` barrel imports it (`rg -n "getSessionStore|new SessionStore" src -g '!*.spec.*' -g '!*.test.*'`).

`activeSession` is the switch. Create, restore and switch end in `setActiveSession(...)`; `useStreamingSession` reacts only to a change of `activeSession.id` or `activeSession.conversationId`, so an update that keeps both (a rename, a project link) does not re-run activation.

## Create

Two kinds of creation exist. Only the launchpad path is ephemeral.

| Path | Code | DB write | Ids |
|---|---|---|---|
| New Session (sidebar and launchpad buttons, and the `orion:new-session` window event) | `handleNewSession` in `src/components/layout/AppShell.tsx` | None until the first streamed chunk | `orion-adhoc-{uuid}` / `conv_adhoc-{uuid}`, built in the frontend, `ephemeral: true` |
| Everything else | `createSession(type, projectId?)` in `src/lib/ipc/conversation.ts` → `create_session` | Immediate, both tables in one transaction | Minted by Rust |

The ephemeral path and its promotion (`promoteEphemeralOnFirstDelta` → `ensure_session_row`, fired from the `onMessageChunk` handler in `src/lib/sdk/streaming-session/tauri-event-handlers.ts`, so a text or thinking chunk both count) and its cleanup on an error while the actor holds zero messages (`delete_empty_session_row`, which an ordinary send never reaches because the user message is already in the actor) are described in [orion-session-tables.md](orion-session-tables.md) § Ephemeral-Session Pattern. Frontend details on top:

- `handleNewSession` does not create a second session when the active one is an unsent ephemeral (no store messages, no actor messages, no active request); it only switches the view to chat and leaves the project page.
- When a project page is the current context (`useProjectStore.currentProjectId`), the ephemeral session is created with `type: 'project'` and that project's id and name. The ids still use the `adhoc` shape.
- `promoteEphemeral` in `sessionStore` is the moment the session enters `recentSessions`. Before that it is not in the sidebar list.
- Promotion runs only while the ephemeral session is still the active session (`promoteEphemeralOnFirstDelta` returns early otherwise). If the user switches away after sending but before the first chunk arrives, the turn still streams in the background and `save_conversation_turn` inserts a `conversations` row, but no `session_index` row is written, so the conversation never appears in the sidebar and cannot be loaded (see [The two tables](#the-two-tables)).
- `useSessionIPC`'s `send` writes the heuristic title to the store at once, but skips `update_conversation_title` while the session is ephemeral, because no `conversations` row exists yet.

Callers of `createSession` (regenerate with `rg -n "createSession\(" src -g '!*.spec.*' -g '!*.test.*'`):

| Caller | Type |
|---|---|
| `useSessionLoader` (cold start, no sessions at all) | `adhoc` |
| `createAndActivateSession` in `AppShell.tsx` (called by `handleProjectNewSession`, the project page's new-session prompt) | `project` |
| `QuickPromptInput.tsx`, `studioActions.ts`, `OnboardingWizard.tsx`, `AutomationsSection.tsx`, `AutomationSettingsView.tsx`, `useTaskExecution.ts` | `adhoc` (the task run passes the task's project id) |

`useTaskExecution` does not activate the session it creates. It calls `getOrCreateStreamingSession` itself so the run streams and saves in the background, refreshes `recentSessions`, and activates the session only from the toast's View action.

Behaviour to know:

- `create_session` builds a project session id as `orion-project-{projectId}` and inserts with `ON CONFLICT(id) DO NOTHING` on `conversations` and `ON CONFLICT(id) DO UPDATE SET last_active, is_active = 1` on `session_index`. A second "new project session" for the same project therefore returns the same id pair and the same conversation. `createAndActivateSession` still builds the store session by hand with `messages: []` and no runtime identity fields. Step 5 of activation then seeds a null runtime id, so when that conversation already carries a stamped `runtime_session_id`, the first send fails `send_message`'s identity check (see [Send](#send-first-message-and-follow-ups)).
- No frontend code creates a `daily` session: nothing calls `createSession('daily')`, and `getOrCreateConversation` (`get_or_create_conversation`) has no caller in `src/`.
- `selectSidebarSessions` in `src/lib/sessions/sidebar-grouping.ts` hides sessions with `messageCount` 0 unless `ephemeral === false`. The sidebar's Recent list (`SessionSelector`) and project groups (`ProjectsSection`) use it, so a freshly created, never-used `create_session` session does not show there. Project pages list sessions through `get_sessions_by_project` (`useProjectSessions`), which applies no message-count filter.

## Activate: what `useStreamingSession` does on a session change

`useStreamingMachineWrapper` (called by `StreamingProvider`) calls `useStreamingSession`. Its main effect depends on `activeSession.id` and `activeSession.conversationId`. On every change it:

1. Clears `todoStore`, sets `isSessionReady` false and `readySessionId` null, and resets the rendered snapshot to `DEFAULT_STATE` so the previous session's messages stop rendering.
2. Stops if there is no active session id. Throws (surfaced as `initError`) if the active session has no `conversationId`.
3. Leaves the previous `StreamingSession` alone. If it has an active request it keeps streaming in the background; it is not destroyed.
4. Calls `getSessionManager().getOrCreateStreamingSession(sessionId, conversationId)` and stores the result in `sessionRef`.
5. Seeds the runtime identity from the store session: `runtimeSessionId ?? sdkSessionId`, `runtimeKind ?? 'unknown'`, `legacySdkSessionId ?? sdkSessionId` (`setRuntimeIdentity`).
6. Sets the project path (from `useProjectStore.allProjects`: `externalPath` or `getProjectDir(path)`), the session type, the active project name and, during the onboarding tour, the onboarding context.
7. Subscribes to the actor. Snapshots are coalesced to one React update per animation frame, except a change of `activeQuestion`, which renders at once. A new `runtimeSessionId` in the snapshot is copied into the session's in-memory identity; durable stamping is the `complete` handler's job.
8. Loads `activeSession.messages` into the actor (`loadMessages`), parsing `toolCalls`/`toolResults`, `activityStream` and `contentBlocks`, and restores the last assistant message's activity stream and context-token counts. It skips this when the actor is in `sending` or `streaming`, because the live actor is newer than the DB rows.
9. Emits the initial snapshot and sets `isSessionReady` true with `readySessionId` = this session id.

Auto-send consumers must check `readySessionId === activeSession.id`, not `isSessionReady` alone: `isSessionReady` is React state and can still read true for the previous session for one render (`StreamingSessionReturn.readySessionId`).

## Send: first message and follow-ups

`StreamingSession.send()` mints a `requestId`, marks the conversation in `activeRequests`, registers the request in `requestRegistry`, and calls `sendMessage` with the in-memory identity: `runtimeKind`, `runtimeSessionId`, `legacySdkSessionId`, and the compat field `sessionId` (which carries the runtime id). While a request is in flight and `FEATURES.ENABLE_MESSAGE_QUEUE` is on, `send()` queues the message in the actor instead.

| Turn | Identity sent | Where it comes from |
|---|---|---|
| First message of a new conversation | `runtimeKind: 'unknown'`, no runtime id | Default `StreamingSession` fields |
| Follow-up after a `complete` in this app run | The identity `update_runtime_identity` returned | The `complete` handler in `src/lib/sdk/streaming-session/tauri-event-handlers.ts` mirrors the persisted value through `setRuntimeIdentity`, and only when the stamp landed |
| First send after reopen or switch | The row's `runtime_session_id` / `runtime_kind` / `legacy_sdk_session_id` | `load_session` returns them; step 5 above seeds them |

`send_message` treats the DB row as the authority (`legacy_history_fallback_from_connection` in `src-tauri/src/commands/chat.rs`). An asserted `runtimeKind` of `'unknown'` defers to the row's kind, but a different concrete kind fails closed, and the asserted `sessionId`, `runtimeSessionId` and `legacySdkSessionId` must match the row exactly; a mismatch returns `Conversation history is temporarily unavailable`. See [conversation-storage.md](conversation-storage.md) § The follow-up flow and law 5. What breaks if you change this: advancing the in-memory identity past the DB stamp (for example mirroring the raw `complete` payload, or nulling the identity on a project switch) makes every later send fail closed until the session is reopened.

The first send also arms title generation: `useSessionIPC` sets `pendingTitleGeneration` when the actor holds no messages. A `titleGenerated` event replaces the title in the store and persists it with `update_conversation_title`, then refreshes `recentSessions`. If no AI title arrives within 6 s of the turn reaching `complete`, `useStreamingSession` applies the `extractTitle` heuristic.

On `complete`, the handler saves the turn (`save_conversation_turn`), then stamps the runtime identity, then applies any deferred project assignment, in that order.

## Restore on launch

`useSessionLoader` (`src/hooks/useSessionLoader.ts`, called in `AppShell`) runs once per mount after `DatabaseProvider` reports `ready`, and only when the store has no active session yet. It makes up to `MAX_RETRIES` (3) attempts, sleeping 500 ms and then 1000 ms between them; when all fail it sets `sessionError` and activates nothing.

1. `get_recent_sessions` with `RECENT_SESSIONS_LIMIT` (50) → `setRecentSessions`. The query inner-joins the two tables and lists rows with `is_active = 1 AND is_archived = 0`, newest `last_active` first.
2. `clearStaleActiveRequests`: waits for `requestRegistry.waitForRestore()` and unregisters every restored request, because no request survives a restart.
3. `get_todays_daily_session` looks up `orion-daily-{UTC date}` with `is_active = 1`. If found, `load_session` it and activate it.
4. Else, if `recentSessions` is not empty, `load_session` the first one and activate it. (If that first entry is flagged `isCorrupted`, the loader sets `sessionError` and stops without activating anything, but `get_recent_sessions` always returns `isCorrupted: false`.)
5. Else (no sessions at all), `createSession('adhoc')`, `load_session` it, activate it and refresh `recentSessions`.

Before every `setActiveSession`, and before the cold-start insert, the loader checks whether the user already created a session during boot. If so it aborts and keeps the user's session. A cold-start row created during that window is left in the DB, not activated.

`load_session` returns the session metadata, the runtime identity columns, token totals and the newest 50 messages in chronological order, with `hasMoreMessages` true when 50 came back. It does not filter on `is_archived`. Older pages come from `load_older_messages` (`handleLoadEarlierMessages` in `src/components/chat/ChatColumn.tsx`, 50 per page), which `prependMessages` adds to `activeSession.messages`.

## Switch

The shared path is `useSessionSwitch` (`src/hooks/useSessionSwitch.tsx`), used by the Recent list (`SessionSelector`), the sidebar project groups (`ProjectsSection`), `PinnedSection` and `ChatColumn` (regenerate with `rg -ln "useSessionSwitch" src -g '!*.spec.*' -g '!*.test.*'`):

1. Ignore the click if that session is already loading, or already active while the chat view is showing.
2. If the current conversation has unsent attachments, show `AttachmentSwitchDialog`. Confirm clears them; cancel stays.
3. A ref guard allows one switch at a time.
4. `load_session` → `setActiveSession` → `useAttachmentStore.onConversationSwitch(prev, next)` → `exitProjectView()` → `setViewMode('chat')`. A failure sets `sessionError`.

Other surfaces load and activate a session directly with `load_session` + `setActiveSession`: `handleProjectSessionSelect` in `AppShell.tsx` (also with an attachment guard, and it prepends the session to `recentSessions`), `galleryStore.ts`, `TaskDetailPanel.tsx` and the View action in `useTaskExecution.ts`. `useTaskActivity.ts` also calls `load_session`, but only to read the activity stream; it does not activate. Regenerate the list with `rg -n "'load_session'" src -g '!*.spec.*' -g '!*.test.*'`.

A switch does not cancel or destroy the previous session. Its `StreamingSession` stays in the hot tier and keeps receiving its own events, because events are routed by conversationId ([session-id-management.md](session-id-management.md) § Event routing). Switching back returns the same object, and step 8 above keeps its live state. The exception is LRU demotion: when the hot tier is full, an idle session is serialized to the warm tier and its `StreamingSession` is destroyed (see [Session tiers as wired](#session-tiers-as-wired)).

`AppShell` also calls `switchCanvasSession(conversationId)` whenever the active conversation id changes.

## Rename, project link, archive, delete, fork

| Action | Frontend entry | Command | Tables | One transaction |
|---|---|---|---|---|
| Rename | `renameSession` in `src/lib/ipc/conversation.ts`. `ChatColumn` then calls `sessionStore.renameSession` (title and `displayName`); `SessionSelector`, `ProjectsSection` and `PinnedSection` patch `title` in `recentSessions` and, for the active session, `activeSession` | `rename_session` | `conversations.title` and `session_index.display_name` | No: two `UPDATE`s |
| Auto title | `updateConversationTitle` | `update_conversation_title` | `conversations.title` only | n/a |
| Link a project on an ephemeral session | `ProjectControl` and `ProjectSelector` call `sessionStore.updateSessionProject` only | none until promotion; `ensure_session_row` writes the store's `type` and `projectId` | both, on promotion | Yes (`ensure_session_row`) |
| Link a project before the first message on a persisted session, or clear an invalid one | `updateConversationProjectId` | `update_conversation_project_id` | `conversations.project_id` + `type`, `session_index.type` | No: two `UPDATE`s; fails with `Conversation not found` when no `conversations` row exists |
| Switch project mid-conversation | `switchConversationProject` | `switch_conversation_project` | both | Yes (compare-and-swap) |
| Archive | see below | `archive_item` with `category: 'session'` | `is_archived` + `archived_at` on both | Yes |
| Restore from archive | `archiveStore.restoreItem` | `restore_from_archive` | clears both | Yes |
| Delete | `deleteSession` in `src/lib/ipc/conversation.ts` | `delete_conversation` | `messages`, `conversations`, `session_index`, then on-disk files | Yes |
| Fork / merge | `forkSession` / `mergeSessions` in `src/lib/ipc/session-lineage.ts` (re-exported by `src/lib/sdk/session-lineage.ts`) | `fork_session` / `merge_sessions` (`src-tauri/src/commands/session_lineage.rs`) | both target rows + the `session_lineage_operations` journal | Journaled across several `IMMEDIATE` transactions |

Project linking and switching rules, including why a switch keeps the transcript and the runtime identity, are in [orion-session-tables.md](orion-session-tables.md) § Project link and [conversation-storage.md](conversation-storage.md) laws 2 and 3. When the chat receives `PROJECT_PATH_INVALIDATED` for the active conversation, `useStreamingSession` calls `clearProjectBinding` (type back to `adhoc`), `updateConversationProjectId(conversationId, null)`, clears the project path on the `StreamingSession` and shows a toast. It does not touch the runtime identity.

**Archive** has two frontend flows, both ending in `archive_item` with the `session_index.id`:

- The chat header (`handleHeaderArchive` in `ChatColumn.tsx`) archives at once, then `removeSession(conversationId)`, which also clears `activeSession` when it is the archived one.
- Sidebar and project rows (`SessionSelector`, `SessionListItem`, `ProjectsSection`, `PinnedSection`, `ProjectSessionList`) use `useArchiveWithUndo` (`src/hooks/useArchiveWithUndo.ts`): the row fades, a toast offers Undo, and `archive_item` runs only after `ARCHIVE_UNDO_WINDOW_MS` (10 s). Undo clears the timer and nothing is written. Unmounting the surface clears pending timers, so an archive that has not committed is dropped. After a successful commit these surfaces hide the row in component-local state (or reload projects); none calls `removeSession`. Archiving the active session from the sidebar therefore leaves it open in the chat and leaves its entry in `recentSessions` until the next `get_recent_sessions` call.

Archive is DB-only. It does not stop a running request, does not remove the `StreamingSession`, and does not touch the Pi JSONL. An archived session leaves the sidebar because `get_recent_sessions` filters `is_archived = 0`; a restored one returns on the next `get_recent_sessions` call.

**Delete** is implemented in Rust and wrapped in TypeScript, but no component calls it: `deleteSession` has no caller and `DeleteSessionDialog` (`src/components/session/DeleteSessionDialog.tsx`) is not imported anywhere (`rg -n "deleteSession\(|DeleteSessionDialog" src -g '!*.spec.*' -g '!*.test.*'`). The command itself kills the conversation's sidecar, deletes the three tables' rows in one transaction, then removes `pi-sessions/{conv}/`, `context/{conv}.json` and the continuity records ([conversation-storage.md](conversation-storage.md) law 1). A UI that wires it must also call `sessionStore.removeSession`; nothing in the frontend removes the session's `StreamingSession` or warm-tier entry.

**Fork and merge** likewise have IPC wrappers and no UI caller (`rg -n "forkSession|mergeSessions" src -g '!*.spec.*' -g '!*.test.*'`). The end-to-end protocol is in [sessions-runtime.md](sessions-runtime.md#fork-and-merge-lineage); the row-level rules are in [orion-session-tables.md](orion-session-tables.md) § Fork/Merge Operations.

## The two tables

A session is a `session_index` row plus a `conversations` row. The frontend depends on the pair in three places:

- `get_recent_sessions` and `load_session` inner-join the two. A `conversations` row without its `session_index` row never appears in the sidebar and cannot be loaded.
- `type` is read from `session_index` by both queries; `project_id`, `title` and the runtime identity are read from `conversations`.
- `get_recent_sessions` lists only pairs with `session_index.is_active = 1` and `session_index.is_archived = 0`. `load_session` checks neither flag, and neither query reads `conversations.is_archived`.

Rules when you add or change a lifecycle action:

1. Insert and delete the pair in one transaction (see the writer table in [orion-session-tables.md](orion-session-tables.md)). A failure between two separate statements leaves a half pair.
2. Write `is_archived` / `archived_at` to both tables; triggers mirror only `type`.
3. Update the store in the same handler. The store actions `renameSession`, `updateSessionProject`, `clearProjectBinding`, `removeSession` and `promoteEphemeral` each update both `activeSession` and the matching `recentSessions` entry; prefer them to patching one field by hand. Updating only one leaves the header and the sidebar disagreeing until the next reload.

## Session tiers as wired

`SessionManager` keeps three in-memory collections. Only the hot tier is used in normal operation.

| Tier | Storage | Entered by | Left by |
|---|---|---|---|
| Hot | `hotSessions: Map<sessionId, StreamingSession>` | `getOrCreateStreamingSession` (new session, or promotion) | `demoteLRUSession` when the hot tier is full |
| Warm | `warmSessions` map plus `localStorage` key `orion_warm_sessions` (`src/lib/sdk/session-storage.ts`) | Demotion: `StreamingSession.serialize()` (messages, XState snapshot, pending user message, runtime id in the field `sdkSessionId`; not `runtimeKind` or `legacySdkSessionId`, which step 5 above re-seeds from the store) | Promotion back to hot (`StreamingSession.restore`), or `demoteOldestWarmToCold` when the warm tier is over its limit |
| Cold | `coldSessions: Set<sessionId>` | `demoteOldestWarmToCold` | `promoteColdToHot`, which creates an empty `StreamingSession` |

How it behaves today:

- Production callers of the manager: `useStreamingSession`, `useTaskExecution` (both `getOrCreateStreamingSession`) and `useTaskActivity` (`getStreamingSession`, read-only). Regenerate with `rg -n "getSessionManager\(\)" src -g '!*.spec.*' -g '!*.test.*'`.
- `getOrCreateStreamingSession` checks hot, then warm (in memory, then `localStorage`), then cold, then creates a new hot session. A per-sessionId promise lock stops concurrent callers from creating two.
- Limits come from `sessionLimits.getLimits()` (`src/lib/sdk/session-limits.ts`): hot = `calculateMaxHotSessions` (total RAM minus 2048 MB and 512 MB, times 0.6, divided by 50 MB, clamped to 5..200), warm = hot × 5, cached for 60 s. RAM comes from `tauri-plugin-system-info-api`, with an 8 GB fallback outside Tauri or on error. Until the first refresh succeeds the manager uses `MAX_SESSIONS_PHASE1` (2) hot and 10 warm.
- Demotion never picks a session with an active request. It serializes the least-recently-accessed idle session, destroys its `StreamingSession` and stores the serialized state in the warm tier. If every hot session has an active request, creating a session throws `Cannot create new session: all hot sessions have active requests` and promoting a warm one throws `Cannot promote session: all hot sessions have active requests`; `useStreamingSession` surfaces either as `initError`.
- A warm entry in `localStorage` outlives the app process. The next `getOrCreateStreamingSession` for that sessionId restores it, and `useStreamingSession` then overwrites its messages with the DB rows from `load_session` (step 8 above) unless the actor is mid-stream.
- A cold promotion does not load anything. The chat history comes from `activeSession.messages` (step 8), and the model's memory comes from the Pi JSONL in the sidecar, so a cold session still resumes correctly.
- `getMemoryPressure` is read into `cachedMemoryPressure` and reported by `getSessionStats`, but no code acts on it. `demoteIdleSessions`, `demoteAllExceptActive`, `clearWarmTier`, `registerColdSession`, `cleanupExcessStreamingSessions`, `destroyStreamingSession` and `sendStreamingMessage` have no production caller.
- The manager singleton is built without a `SessionStore`, so its persistence methods (`getOrCreateDailySession`, `createSession`, `resumeOrCreate`, `getOrCreateProjectSession`, `listProjectSessions`, `archiveOldDailySessions`) throw from `requireStore()` if called. None is called in production. `resumeByTransactionId` (a module export wrapping `resume_by_transaction_id`) also has no caller in `src/`.
- Sign-out (`resetAllStores` in `src/lib/store-reset.ts`) resets `sessionStore` but not the `SessionManager` maps or `orion_warm_sessions`.

[ADR-003](../adr/ADR-003-tiered-session-storage.md) records the original tier design and its post-decision corrections.

## Changing this safely

- New creation path: decide whether a failed first turn may leave a sidebar row. If not, use the ephemeral pattern; if yes, call `createSession` and insert the result into `recentSessions` yourself.
- New way to open a session: call `load_session`, then `setActiveSession`. Do not build a `Session` by hand for an existing conversation; the runtime identity fields would be missing, activation would seed a null runtime id, and the first send fails closed whenever the row already has a stamped `runtime_session_id`, because `send_message` compares the session ids exactly.
- Never null or reset the in-memory runtime identity outside teardown, and never call `setRuntimeIdentity` with anything but the value a stamp command returned or the row `load_session` returned.
- Wiring delete: call `deleteSession`, then `removeSession`, and decide what happens to a running request in that conversation (the command kills the sidecar).
- Tests: `tests/unit/lib/sdk/session-manager*.spec.ts` (tiers), `tests/unit/hooks/useSessionLoader*.spec.ts` (restore), `tests/unit/components/layout/AppShell-new-session.spec.tsx` (New Session).

## Key files

| Path | Owns |
|---|---|
| `src/stores/sessionStore.ts` | `activeSession`, `recentSessions`, `activeRequests` and the store-side lifecycle actions |
| `src/hooks/useStreamingSession.ts` | `getSessionManager()`; activation, identity seeding, message load, title and project-invalidation listeners |
| `src/hooks/useSessionLoader.ts` | Restore on launch |
| `src/hooks/useSessionSwitch.tsx` | Sidebar switch with attachment guard |
| `src/hooks/useSessionIPC.ts` | Send, first-message title |
| `src/hooks/useArchiveWithUndo.ts` | Deferred archive with a 10 s undo |
| `src/lib/sdk/session-manager.ts` | Hot/warm/cold tiers, LRU demotion |
| `src/lib/sdk/session-storage.ts` | Warm tier in `localStorage` |
| `src/lib/sdk/session-limits.ts` | Tier limits from system RAM |
| `src/lib/sdk/streaming-session.ts` | `send`, in-memory runtime identity, `serialize` / `restore` |
| `src/lib/sdk/streaming-session/tauri-event-handlers.ts` | Ephemeral promotion and drop, `complete` save and identity stamp |
| `src/lib/sessions/sidebar-grouping.ts` | Sidebar partition and zero-message filter |
| `src/lib/ipc/conversation.ts` | Wrappers for create, ensure, delete-empty, rename, title, project link and switch, delete, identity stamp |
| `src/components/layout/AppShell.tsx` | New Session, project session create and select |
| `src-tauri/src/commands/session.rs` | `get_recent_sessions`, `load_session`, `load_older_messages`, `create_session`, `ensure_session_row`, `delete_empty_session_row`, `get_todays_daily_session`, `rename_session` |
| `src-tauri/src/commands/conversation/crud.rs` | `update_conversation_project_id`, `delete_conversation` and file cleanup |
| `src-tauri/src/commands/archive.rs` | `archive_item` and `restore_from_archive` for sessions |

## Related docs

- [session-id-management.md](session-id-management.md): id shapes, event routing, request registry
- [conversation-storage.md](conversation-storage.md): JSONL versus SQLite laws and the follow-up flow
- [orion-session-tables.md](orion-session-tables.md): table columns, every writer, ephemeral pattern, fork/merge
- [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md): the XState machine and event handlers
- [frontend-app-shell.md](frontend-app-shell.md): New Session and view routing
- [frontend-stores.md](frontend-stores.md): store inventory and sign-out reset
- [frontend-database-layer.md](frontend-database-layer.md): the frontend database client
- [ADR-003](../adr/ADR-003-tiered-session-storage.md): the tiered storage decision
