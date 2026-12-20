> Last verified against code: **2026-11-11**.

# Sidecar-to-Rust IPC Naming Convention

**Event `type` values and payload field names on the sidecar → Rust JSON-line protocol are camelCase.**

The source of truth for every event tag and field is the `SidecarEvent` enum in `src-tauri/src/sidecar/events.rs`. Do not trust a prose list, including this one.

This doc covers events the sidecar writes to stdout. Commands Rust writes to the sidecar's stdin are the `SidecarCommand` enum in `src-tauri/src/sidecar/types.rs` (`#[serde(tag = "type", rename_all = "snake_case")]`, so tags such as `query`, `interrupt`, `stop_task`, with per-field renames); the sidecar dispatches them in `processCommand` (`src-tauri/sidecar/sdk-runner.mjs`). The full inbound command table (senders, payload field names, handlers, replies) is in [sidecar-command-reference.md](sidecar-command-reference.md).

## How it works

1. **Sidecar (Node, Pi runtime)** writes one JSON object per stdout line, for example from `src-tauri/sidecar/engine/pi-session.mjs`:
   ```json
   {"type": "toolStart", "id": "req_123", "toolId": "...", "name": "...", "input": {}}
   {"type": "toolComplete", "id": "req_123", "toolId": "...", "result": "...", "isError": false}
   ```

2. **Rust** deserializes the line into `SidecarEvent`:
   ```rust
   #[serde(tag = "type", rename_all = "camelCase")]
   pub enum SidecarEvent {
       #[serde(rename = "toolStart")]
       ToolStart { id: String, #[serde(rename = "toolId")] tool_id: String, ... },
       #[serde(rename = "toolComplete")]
       ToolComplete { ..., #[serde(rename = "isError")] is_error: bool, ... },
       // ...
       #[serde(other)]
       Unknown,
   }
   ```
   The enum-level `rename_all` renames variant tags only. A multi-word field inside a variant needs its own `#[serde(rename = "...")]`.

3. **Rust → frontend.** The registry reader re-emits each event as a Tauri window event with a `json!` body (for example `ToolStart` → `orion://tool/start` in `route_event_to_window`, `src-tauri/src/sidecar/registry/routing.rs`). The payload shapes are the camelCase interfaces in `src/lib/ipc/chat-types.ts` (`ToolStartEvent`, `ToolCompleteEvent { toolId, result, isError }`).

## What happens to a bad line, per reader

Four Rust readers parse sidecar stdout, and they do not treat bad lines the same way. The registry reader (`stdout_reader_for_conversation` in `registry/routing.rs`, which carries every chat query) decodes an unknown tag such as `{"type": "tool_start"}` as `SidecarEvent::Unknown` and drops it without a log line beyond the verbose-only `event=stdout bytes=N`; a line that does not decode is logged as `event=parse_error`, reported to Sentry as a warning and skipped, and the host keeps running. The legacy `SidecarManager` reader (`manager.rs`, whose host only `chat_ready` and the credential transition start) and the cron and bot readers use `HostRuntimeLifetimeValidator::accept_json` (`host_protocol.rs`): an unknown tag is logged as `unknown_event_ignored` and skipped, and a line that does not decode is a `runtime_lifetime_violation` that ends that generation. The per-reader table is in [host-protocol.md](host-protocol.md#after-the-handoff-the-four-read-loops).

Consequences:

- A snake_case or misspelled tag never raises an error on any path. On the chat path it disappears without a log line.
- A payload bug in a chat event (for example a required field sent in snake_case) shows up as a missing UI update plus a `parse_error` line and a Sentry warning, not a crash.
- A misnamed *optional* field deserializes as `None` on every path; there is no `deny_unknown_fields`.
- `SidecarManager::route_event` looks request-scoped events up in `active_requests`, which only `register_request` fills, and nothing calls `register_request`. Its window emits for request-scoped events therefore never fire; the registry path is the live one.

## `toolComplete` carries `isError`, not a duration

`ToolComplete` has `id`, `toolId`, `result`, `isError` and optional `parentToolUseId`; there is no `durationMs`. Elapsed time for long tools arrives separately as `toolProgress` (`toolName`, `elapsedSeconds`).

## Legacy snake_case types

`src/lib/sdk/types.ts` still defines `ToolStartMessage` / `ToolCompleteMessage` with `type: 'tool_start'` / `'tool_complete'`. They are not the IPC contract; only `src/lib/sdk/` (`index.ts`, `type-guards.ts`) uses them.

## Checklist when adding an event or field

- [ ] Emit site in the sidecar (mostly `src-tauri/sidecar/engine/*`) uses a camelCase `type` and camelCase fields.
- [ ] Variant added to `SidecarEvent` (`events.rs`) with `#[serde(rename = "...")]` on every field whose Rust name differs from the JSON name. `events.rs` is SHA-256 pinned in `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json`, so the same change updates that hash (`npm run check:active-db-authority-dormancy`; see [active-database-authority.md](active-database-authority.md)).
- [ ] `json!` re-emit in `route_event_to_window` (`registry/routing.rs`). Cargo forces the destructure, but a `json!` body can silently omit a field. `manager.rs` matches every variant too, so a new variant needs an arm there.
- [ ] The exhaustive match and test constructors in `src-tauri/src/sync/protocol/event_router.rs`.
- [ ] TS type in `src/lib/ipc/chat-types.ts`. A new event also needs its `orion://` name in `CHAT_EVENT_NAMES` (`src/lib/ipc/chat-subscription.ts`), which drives the listener set.
- [ ] Handler in `src/machines/streaming/`.
- [ ] Verified end to end: on the chat path an unrouted or mistyped tag is dropped silently, and an undecodable payload is dropped with only a `parse_error` log.

## Related docs

- [ipc-event-reference.md](ipc-event-reference.md): the `orion://` channel each event becomes and its TypeScript listener
- [sidecar-command-reference.md](sidecar-command-reference.md): the Rust-to-Node stdin commands
- [host-protocol.md](host-protocol.md): the handshake and the four stdout read loops
- [rust-sidecar-layer.md](rust-sidecar-layer.md): the registry reader and `route_event_to_window`
- [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md): what the webview does with the chat events
