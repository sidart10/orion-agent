> Last verified against code: **2026-11-11**.

# Session ID Management

Orion uses several ID types across the UI, SQLite, IPC and the Pi runtime. Mixing them up is the usual root cause of misrouted events and "the model forgot everything" bugs. Persistence semantics (JSONL vs SQLite, deletion laws, reseed) and the single description of the resume flow live in [conversation-storage.md](conversation-storage.md); read it before touching resume logic. Table columns and writers: [orion-session-tables.md](orion-session-tables.md). Paths that start with `engine/`, `memory/` or `cli/` are relative to `src-tauri/sidecar/`.

## The IDs

| ID | Format | Created by | Stored in |
|----|--------|-----------|-----------|
| **sessionId** (UI session) | `orion-{type}-{suffix}`. TypeScript `generateSessionId()` (`src/lib/sdk/session-naming.ts`): `orion-daily-{YYYY-MM-DD}` and `orion-inbox-{YYYY-MM-DD}` (local date), `orion-project-{slugify(context)}`, `orion-adhoc-{uuid}`. Rust `create_session` (`src-tauri/src/commands/session.rs`) and `get_or_create_conversation` (`src-tauri/src/commands/conversation/crud.rs`) build the same shapes with a UTC date, and build project ids as `orion-project-{project_id or "default"}` with no slugify. Spawned sessions: `orion-spawn-{uuid}` (`create_session_programmatically`, the sidecar `spawn_session` tool in `memory/tools.mjs`, and `orion session spawn` in `cli/commands/session.mjs`). Fork/merge targets: `orion-{mode}-{uuid}` (`src/lib/ipc/session-lineage.ts`). | See left. The launchpad's ephemeral session builds `orion-adhoc-{uuid}` in `src/components/layout/AppShell.tsx`. | `session_index.id`; `useSessionStore` |
| **conversationId** | `conv_{sessionId minus "orion-"}`, e.g. `conv_daily-2026-11-06`, `conv_adhoc-{uuid}`, `conv_spawn-{uuid}`, `conv_{mode}-{uuid}` | Derived: `format!("conv_{}", session_id.replace("orion-", ""))` in Rust; the same string transform in TypeScript and the sidecar writers | `conversations.id` (PK), `session_index.conversation_id`, `messages.conversation_id`; also names the `pi-sessions/{conversationId}/` directory |
| **runtimeSessionId** | Pi session id (the `id` in the JSONL header line; format owned by the Pi SDK) | Pi `SessionManager.create()` on the first turn (`engine/pi-session-manager.mjs`); returned on the `complete` event | `conversations.runtime_session_id` (+ `runtime_kind`: `'unknown' \| 'legacy' \| 'pi'`, migration 0061); the JSONL file name `{appData}/pi-sessions/{conv}/{ts}_{runtimeSessionId}.jsonl` |
| **legacySdkSessionId** / `sdk_session_id` | Session UUID from the removed Claude Agent SDK runtime (ADR-008), pre-Spec-9 conversations only | No longer created | `conversations.legacy_sdk_session_id`; `sdk_session_id` is a read-only legacy column |
| **requestId** | `crypto.randomUUID()` | `StreamingSession` (`src/lib/sdk/streaming-session.ts`), one per `send_message` | `RequestRegistry` (`src/lib/ipc/request-registry.ts`), written behind to `conversations.active_request_id` through `batch_update_active_requests`; carried as `id` on every sidecar event and as `requestId` on every re-emitted window event |
| **messageId** | user: `user_{timestamp}`; assistant: `msg_{uuid}` | user: `StreamingSession` and `src/machines/streaming/actions/messages.ts`; assistant: `send_message` emits it on `orion://message/start` (`src-tauri/src/commands/chat.rs`) | `messages.id`, written by `save_conversation_turn` |

`generateId()` in `src/db/schema/id-generator.ts` (`{prefix}_{nanoid}`) is used for PARA entities, artifacts and page versions — not for conversations, requests or chat messages.

## Resume

The follow-up flow is described once, in [conversation-storage.md](conversation-storage.md#the-follow-up-flow-message-2). In short: `send_message` treats the DB row as the authority for runtime identity and fails closed when the frontend asserts a different one; the sidecar resumes from `pi-sessions/{conversationId}/` (normally the newest JSONL there, via `continueRecent`), so the resume key is the conversation directory, not the runtime id. The runtime id selects an exact file only when a project-switch receipt supplies it.

A first message carries no runtime identity — Pi creates the session. Never invent or reuse a runtime id across conversations.

## Event routing

Window events are routed by **conversationId**. Rust re-emits each sidecar event as an `orion://…` window event whose payload carries `conversationId` and `requestId` (`src-tauri/src/sidecar/registry/routing.rs`). On the frontend, `routeEventToHandlers` (`src/lib/ipc/chat-subscription.ts`) delivers it in this order:

1. payload `conversationId` → the handlers registered for that conversation by `subscribeToChatEvents`; an event for a conversation with no handler is dropped and logged;
2. payload `sessionId` (legacy) → the handlers registered under that id;
3. no routing key → the default event buffer, if one exists.

`requestId` is a staleness guard, not a routing key: each handler in `src/lib/sdk/streaming-session/tauri-event-handlers.ts` drops an event whose `requestId` is not the session's current request (`isStaleRequestId`).

`RequestRegistry` tracks which conversation owns each in-flight request: `register(requestId, conversationId)` before send, `unregister()` on completion (queues the null write that clears `active_request_id`). At startup `restoreFromDatabase()` loads mappings from `get_active_conversations`, and `useSessionLoader` then unregisters all of them as stale, because no request survives an app restart.

## Pitfalls

1. **sessionId ≠ conversationId ≠ runtimeSessionId.** conversationId keys SQLite and the JSONL directory; the runtime id is an identity check, not a lookup key.
2. **Don't null runtime identity outside teardown.** A project switch keeps the transcript and `runtime_session_id` ([conversation-storage.md](conversation-storage.md), laws 3 and 5).
3. **Paired inserts and deletes must hit both `session_index` and `conversations`.** A `type` update is mirrored between the two tables by triggers; other columns are not ([orion-session-tables.md](orion-session-tables.md)).
4. **`active_request_id` is crash-recovery state only** — cleared on completion and at startup, never a stable key.

## Identify IDs in logs

| Pattern | Type |
|---------|------|
| `orion-daily-…`, `orion-adhoc-…`, `orion-spawn-…` | sessionId |
| `conv_…` | conversationId |
| bare UUID as `requestId` / event `id` | requestId |
| `user_…` / `msg_…` | messageId |
| sidecar `[pi-session-manager] Opening exact runtime <id> for <conv>`; Rust `[conversation] Updated runtime identity for <conv>: kind=… runtime_session_id=…` | Pi runtime session |

## Related docs

- [conversation-storage.md](conversation-storage.md): storage laws and the follow-up flow
- [orion-session-tables.md](orion-session-tables.md): table columns and every writer of the pair
- [frontend-session-lifecycle.md](frontend-session-lifecycle.md): where the frontend creates, opens and switches sessions
- [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md): event handlers and the stale-request guard
- [sessions-runtime.md](sessions-runtime.md): fork/merge targets and spawned sessions
- [ipc-event-reference.md](ipc-event-reference.md): the `orion://` window events
