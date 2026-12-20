> Last verified against code: **2026-11-11**.

# Desktop-mobile sync

This doc describes the desktop half of desktop-mobile sync as the code implements it today: the pairing flow, the crypto, the Socket.IO client, the inbound message handler and the outbound record router. Read it before you touch `src-tauri/src/sync/`, the five `sync_*` Tauri commands or the Mobile Sync settings panel, or before you describe sync as a product feature. Outbound network destinations are listed in [outbound-data-flows.md](outbound-data-flows.md). Tauri commands in general are covered in [tauri-command-surface.md](tauri-command-surface.md). Every Rust module is indexed in [rust-module-index.md](rust-module-index.md).

## Status: what is reachable today

Only the pairing handshake is wired end to end on the desktop. Everything after pairing exists as tested library code with no production caller.

| Piece | Code | Wired into the app? |
|---|---|---|
| Pairing over HTTP (`POST /v1/auth/request`, poll status, re-POST for token) | `sync/auth.rs` `PairingSession`, driven by `sync/manager.rs` `SyncManager` | Yes, through the `sync_*` commands and `DeviceSyncSection` |
| Machine registration (`POST /v1/machines`) | `PairingSession::register_machine` | No. Nothing calls it. |
| Socket.IO client (WebSocket only) | `sync/socket/` `SocketIoClient` | No. `confirm_pairing` stops at `SyncState::Connecting` and carries the marker `DEFERRED(Sync-Epic)` where the connection would start. |
| Inbound mobile messages to `SidecarCommand` | `sync/incoming/` `IncomingHandler` | No production caller |
| Outbound `SidecarEvent` to mobile records | `sync/protocol/` `EventRouter`, `raw_record` | No production caller. The exhaustive `match` in `EventRouter::process` still has to compile. |
| AES-256-GCM, HKDF tree, seeded keypairs, macOS keychain store | `sync/crypto/` | Only `nacl_box::decrypt_box` runs in the app (via `extract_content_data_key`). The rest is used by tests only. |

Prove the wiring yourself. Outside `src-tauri/src/sync/`, only two files reference the module:

```bash
rg -n "crate::sync::" src-tauri/src
```

It prints `src-tauri/src/state.rs` (builds the `SyncManager`) and `src-tauri/src/commands/sync.rs` (the commands).

There is no server side in this repository:

- The relay URL comes from `ORION_SERVER_URL`, read once in `AppState::new` (`src-tauri/src/state.rs`). When it is unset, the URL is `http://localhost:3005`. Nothing in the repository, CI workflows included, sets the variable: `rg -n --hidden -g '!.git' ORION_SERVER_URL` finds only the reader and docs.
- The Cloudflare Worker has no `/v1/auth/request`, `/v1/machines` or Socket.IO route: `rg -n "/v1/auth/request|/v1/machines" orion-worker/src` prints nothing.
- No mobile client is in the tree. The code comments name the mobile app's files (`useConnectTerminal.ts`, `typesRaw.ts`), but those files are not here.

In a shipped build, then, **Pair Mobile Device** posts to `http://localhost:3005` and fails with a network error unless something is listening on that port.

## What sync carries

Sync is remote control of this desktop's chat. It is not a data sync. No vault file, database row, memory or setting is sent. The settings copy states the intended scope: view sessions, approve permissions and send messages remotely.

| Direction | Content | Code | Current behaviour |
|---|---|---|---|
| Desktop to mobile | Final text, final thinking, `tool_use` and `tool_result` blocks, and errors, as RawRecord envelopes | `EventRouter::process` | Not sent. Nothing calls the router. |
| Desktop to mobile | Pending and completed permission requests as an `agentState` object | `build_agent_state` | Not sent. Nothing calls it. |
| Mobile to desktop | `permission_response` | `IncomingHandler::handle_permission_response` | After validation it becomes `SidecarCommand::PermissionResponse`. Nothing feeds the handler. |
| Mobile to desktop | `user_message` | `IncomingHandler::handle_user_message` | Always rejected with `RejectReason::PolicyAuthorityUnavailable`. The handler has no process lease, workspace or rule snapshot, so it fails closed rather than open an unbound path into a query. |
| Mobile to desktop | `ping` | `IncomingHandler::handle` | Updates `last_active` and returns `HandleResult::NoOp` |

## Entry points

### Settings UI

Settings → Account → Devices holds a collapsible **Mobile Sync** button (`data-testid="mobile-sync-toggle"` in `src/components/settings/AccountSection.tsx`). Expanding it mounts `DeviceSyncSection` (`src/components/settings/DeviceSyncSection.tsx`). It only shows or hides the panel; it does not enable or disable anything. No feature flag or platform check hides it.

`DeviceSyncSection` runs a local phase machine: `idle`, `generating`, `scanning`, `authorized`, `connected`, `failed`. It:

1. calls `syncStartPairing`, then renders the returned `qrUrl` as a QR code (`qrcode.react`) and offers a "Copy URL" button;
2. polls `syncConfirmPairing` every 2 seconds (`POLL_INTERVAL_MS`) and shows a 5-minute countdown (`POLL_TIMEOUT_MS`);
3. on `authorized`, opens `PairingConfirmDialog` (`src/components/pairing/PairingConfirmDialog.tsx`). The dialog enables Approve after 5 seconds, and calls `onDeny` by itself after 60 seconds. Approve and Deny only change React state. Neither calls Rust.
4. on `complete`, shows "Mobile device paired" with the first 8 characters of `sessionId`;
5. on `failed`, or on its own 5-minute timeout, shows the error and a Try Again button.

A rejected `syncConfirmPairing` call (a transient poll error) is logged and polling continues.

### Tauri commands

The commands are defined in `src-tauri/src/commands/sync.rs` and registered in `src-tauri/src/lib.rs` (`rg -n "commands::sync_(start|confirm|get|disconnect)" src-tauri/src/lib.rs`). The TypeScript wrappers are in `src/lib/ipc/sync.ts`. Each command locks the single `AppState.sync_manager` (a `tokio::sync::Mutex<SyncManager>`) and delegates. `sync_start_pairing` and `sync_confirm_pairing` hold that lock across their HTTP requests, each of which can take up to the 10-second client timeout. The UI's 2-second `setInterval` does not wait for the previous poll, so on a slow relay the polls, `sync_get_status` and `sync_disconnect` queue behind the lock.

| Command | TS wrapper | Returns |
|---|---|---|
| `sync_start_pairing` | `syncStartPairing` | `{ qrUrl }` |
| `sync_confirm_pairing` | `syncConfirmPairing` | `PairingStatus`, tagged on `status`: `pending`, `authorized`, `complete` (+`sessionId`) or `failed` (+`reason`) |
| `sync_get_status` | `syncGetStatus` | `SyncManager::status_json`: the `SyncState` tagged on `state` (`disconnected`, `pairing`, `connecting`, `connected` +`sessionId`, `failed` +`reason`) plus `debugLogCount` |
| `sync_disconnect` | `syncDisconnect` | Resets the manager to `disconnected` and drops the pairing session and credentials |
| `sync_get_debug_log` | `syncGetDebugLog` | The in-memory log ring (`SyncLogEntry[]`, at most `MAX_LOG_ENTRIES` = 500, oldest evicted first). Every entry is also printed to stderr with the prefix `[sync]`. |

Errors reach the webview as the `Display` string of `SyncError`. No sync command emits a Tauri event, so the UI only learns about state changes by polling.

`get_device_id` and `reset_device_id` in `src-tauri/src/commands/device.rs` manage the installation's `device_id.txt`. That ID is the Worker bearer identity, and the sync code does not use it.

## Pairing flow

`SyncManager` owns the app-level state. `PairingSession` owns one handshake. `PairingSession` builds its own `reqwest` client with a 10-second timeout.

1. **Start** (`SyncManager::start_pairing`). Allowed only from `Disconnected` or `Failed`. In `Pairing` it returns `SyncError::AlreadyInProgress`. In any other state it returns `SyncError::InvalidState`. The state becomes `Pairing`.
2. **Initiate** (`PairingSession::initiate`). Generates an X25519 keypair with `crypto_box::SecretKey::generate`. POSTs `{ publicKey: <standard base64>, supportsV2: true }` to `{server}/v1/auth/request`. The response must carry `state` set to `requested` or `authorized`. Any failure here (a network error, a non-2xx response, unparseable JSON or another `state`) moves the manager to `Failed` and returns `PairingFailed`. Because `start_pairing` accepts `Failed`, **Try Again** works after this kind of failure, which is the path a shipped build with no relay takes.
3. **QR URL** (`qr_url`). `orion://terminal?<base64url, no padding, of the public key>`. The secret key never leaves process memory.
4. **Poll** (`SyncManager::confirm_pairing` → `PairingSession::poll`). `GET {server}/v1/auth/request/status?publicKey=<url-encoded standard base64>`. The response field is `status`, not `state`. The outcomes are handled as follows:
   - `pending`: the manager returns `PairingStatus::Pending`.
   - `not_found`: the manager moves to `Failed` with reason "Auth request expired on server" and returns `PairingStatus::Failed`.
   - `authorized`: continues with step 5 in the same call.
   - A network error, a non-2xx response, an unknown status, or a QR older than `QR_EXPIRY_SECS` (300) or already used: `confirm_pairing` returns `Err` and the manager **stays in `Pairing`** so the next poll can retry.
5. **Complete** (`mark_authorized` then `PairingSession::complete`). Marks the QR used (single use). Re-POSTs the same body to `/v1/auth/request`. The response must carry `state: "authorized"`, a non-empty `token` and a `response` string. `supportsV2` comes from the poll response and counts as `false` when it is missing; in that case no content data key is extracted and the credentials carry only the token. If the server said `supportsV2`, `extract_content_data_key` base64-decodes `response` and opens it with `nacl_box::decrypt_box` and the session's secret key. The plaintext must be `0x00` followed by exactly 32 bytes: the content data key.
6. **Result**. On success the manager stores `PairingCredentials { token, content_data_key }` in memory only, moves to `Connecting`, and returns `PairingStatus::Complete { sessionId: "pending-ws-connect" }`. On failure it moves to `Failed` and returns `PairingStatus::Failed`. The credentials are never written to disk or the keychain. `sync_disconnect` or an app restart discards them.

`confirm_pairing` never returns `PairingStatus::Authorized`, because the authorized step and completion happen in one call. As a result, the `authorized` branch of `DeviceSyncSection` and the `PairingConfirmDialog` it opens do not run with the current Rust code.

`PairingState` in `auth.rs` (`Idle → Requested → Polling → Authorized → Complete`, any state may move to `Failed`, and `Failed` is terminal) documents the session's legal transitions through `can_transition_to`. The session methods set the field directly. They do not consult that function.

### How the UI phase and the Rust state line up

The webview phase and `SyncManager.state` are tracked separately, and only `syncDisconnect` resets the Rust side. Know these interactions before changing either side:

- **Cancel, the UI's 5-minute timeout and Deny** only stop polling and change React state. None of them calls `syncDisconnect`, so `SyncManager` stays in `Pairing`, and the next **Pair Mobile Device** or **Try Again** gets `AlreadyInProgress` ("Already in progress: pairing") until the app restarts. An expired QR has the same effect: every later poll returns `Err` and the state stays `Pairing`.
- **After a successful pairing** the state stays `Connecting`. **Re-pair with new device** calls `syncStartPairing`, which returns `InvalidState` from `Connecting`. The **Disconnect** button (`syncDisconnect`) is the only way back to `Disconnected`, and it is rendered only in the `connected` phase.
- **On mount** the panel calls `syncGetStatus` and shows `connected` only when `state === 'Connected'` or a `sessionId` is present. Rust serialises the tags in lowercase (`connected`, `connecting`), and `Connecting` carries no `sessionId`, so after a reload a paired manager shows the idle phase, and **Pair Mobile Device** then fails with `InvalidState`.
- The TypeScript `SyncStatus` type declares `logCount`; the field Rust sends is `debugLogCount`.

## Crypto

All primitives are in `src-tauri/src/sync/crypto/`. Their byte layouts are pinned against vectors from Node `tweetnacl` and Node `crypto` in `src-tauri/tests/crypto_interop.rs`. The vectors are in `src-tauri/tests/crypto_interop/vectors.json`, written by `generate_vectors.js`.

| Module | Function | Wire format or contract |
|---|---|---|
| `nacl_box.rs` | `encrypt_box` / `decrypt_box` | XSalsa20-Poly1305 (`SalsaBox`) with an ephemeral sender key: `[ephemeral pub 32][nonce 24][ciphertext + MAC]`. Bundles shorter than 72 bytes are rejected. |
| `nacl_box.rs` | `encrypt_dek` / `decrypt_dek` | `[0x00][box(32-byte DEK)]`: the version byte sits outside the box |
| `nacl_box.rs` | `decrypt_v2_pairing_response` | `box([0x00][32-byte key])`: the version byte sits inside the box. It does the same job as `auth::extract_content_data_key`, which is the one pairing uses. |
| `nacl_box.rs` | `seed_keypair` | SHA-512 of the seed, first 32 bytes clamped, then X25519. The comment says this matches libsodium `crypto_box_seed_keypair`. |
| `aes_gcm.rs` | `encrypt_bytes` / `decrypt_bytes`, `encrypt_message` / `decrypt_message` (JSON) | AES-256-GCM: `[0x00][IV 12][ciphertext + tag 16]`. Input shorter than 29 bytes, or with a version byte other than `0x00`, is rejected. |
| `hkdf.rs` | `derive_root`, `derive_child`, `derive_key` | HMAC-SHA512 key tree. The root uses HMAC key `"<usage> Master Seed"` over the seed. That is the reverse of HKDF's key and salt roles, so do not "fix" it. A child uses HMAC(chain code, `0x00` + UTF-8 index). Output is a 32-byte key and a 32-byte chain code. |
| `keystore.rs` (macOS only, `#[cfg(target_os = "macos")]`) | `OrionKeystore` | Stores a 32-byte master secret as hex in the OS keychain under a caller-chosen service and the account `master_secret`. No production code constructs it. |

## WebSocket transport (not yet connected)

`SocketIoClient` (`src-tauri/src/sync/socket/mod.rs`) is a hand-written Engine.IO v4 / Socket.IO v5 client on `tokio-tungstenite`. It uses only the WebSocket transport, with no HTTP long-polling fallback. It speaks only the default namespace (`socket_io.rs` skips any namespace prefix it reads). Binary packets fail to parse (`ParseError::BinaryNotSupported`), and binary WebSocket frames are logged and dropped.

`connect()` runs these steps:

1. `build_ws_url` rewrites `http` to `ws` and `https` to `wss`, keeps `ws` and `wss` as they are, and appends `EIO=4` and `transport=websocket` when they are missing. Any other scheme is an `InvalidUrl` error.
2. Waits up to 10 seconds for the Engine.IO `OPEN` packet and reads `pingInterval` and `pingTimeout` from it.
3. Sends Socket.IO `CONNECT` with the `auth` JSON given to `SocketIoClient::new`. The only auth shape in the tree is in `src-tauri/tests/socket_conformance.rs`: `token`, `clientType: "machine-scoped"`, `machineId`, against `ws://localhost:3005/v1/updates/`.
4. Waits up to 10 seconds for `CONNECT` (returns the socket sid) or `CONNECT_ERROR` (`ConnectError::AuthFailed`).
5. Spawns a reader task and a heartbeat task. The reader answers Engine.IO `PING` with `PONG`, resolves ACKs, and broadcasts `ClientEvent::Event` and `ClientEvent::StateChanged` on a 256-slot `broadcast` channel. The heartbeat task marks the connection `Failed` with reason "dead connection (ping timeout)" and closes the sink when its interval of `pingInterval + pingTimeout` fires. Nothing resets that interval when a `PING` arrives, so it fires one period after connect regardless of traffic. A WebSocket close frame or end of stream sets `Disconnected`; a WebSocket error sets `Failed`. An Engine.IO `CLOSE` or Socket.IO `DISCONNECT` packet from the server is only logged and leaves the state unchanged. Server events that request an ACK are broadcast like any other event; the client never sends the ACK back.

`connect()` sets the state to `Connecting` before it opens the socket. When a later step fails it returns the `ConnectError` and does not reset the state, so `state()` keeps reporting `Connecting` (or `EngineConnected` after the `OPEN` packet). A caller must reset or discard the client itself.

`emit` sends without waiting. `emit_with_ack` waits for an ACK until the given timeout, then returns `EmitError::AckTimeout`. `disconnect` sends Socket.IO `DISCONNECT` and Engine.IO `CLOSE`, closes the socket, drops pending ACKs (their waiters get `EmitError::Disconnected`) and aborts the tasks.

`ReconnectStrategy` (`socket/reconnect.rs`) computes a jittered exponential backoff: 1 second initial delay, factor 2, 30-second cap, ±50% jitter, unlimited attempts, and a 10 ms floor. The client stores the strategy, but no code calls `delay` or `should_retry`, so a dropped connection is never re-established.

## Inbound messages (`IncomingHandler`)

`src-tauri/src/sync/incoming/` parses JSON tagged on `type` (snake_case) into `IncomingMessage`. The limits live in `incoming/types.rs`:

| Constant | Value | Effect |
|---|---|---|
| `MAX_JSON_SIZE` | 1 048 576 bytes | Larger payloads are rejected before parsing (`PayloadTooLarge`) |
| `MAX_NONCE_LENGTH` | 256 | `NonceTooLong` |
| `TIMESTAMP_WINDOW_SECS` | 30 | A timestamp (Unix **milliseconds**) older than this is `TimestampExpired` |
| `TIMESTAMP_FUTURE_TOLERANCE_SECS` | 5 | A timestamp further ahead is `TimestampFuture` |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_SECS` | 10 per 60 s per `device_id` | `RateLimited` |
| `MAX_NONCE_CACHE` | 10 000 | Seen nonces are evicted first in, first out |

A `permission_response` is checked in this order: empty `nonce` or `device_id`, nonce length, timestamp, `request_id` registered through `register_pending_request`, rate limit, then nonce replay. The nonce check comes last because it is the only check that changes state. Putting it last means a message that fails an earlier check cannot fill the nonce cache. Only after every check passes is the rate counter incremented and `SidecarCommand::PermissionResponse { request_id, allowed, message }` returned. The rate limit keys on the `device_id` string the message itself carries, and only accepted responses count toward it. `ping` and `user_message` are not rate-limited. A successful response does not remove the `request_id`: it stays registered, and a second response with a fresh nonce passes again, until the caller calls `unregister_pending_request`. Each message that enters through `handle_raw` adds a `SyncLogEntry` to a local buffer that callers empty with `drain_log_entries`. Messages passed directly to `handle` are not logged.

## Outbound records (`EventRouter`)

`EventRouter::process` (`src-tauri/src/sync/protocol/event_router.rs`) turns a stream of `SidecarEvent`s for one conversation into RawRecord JSON (`protocol/raw_record.rs`):

- Final `Text` and `Thinking` events and `ToolStart` (as `tool_use`) are buffered. Partial events and `ToolStarting` are dropped.
- `ToolComplete` flushes the buffer as one assistant record, then emits a separate `tool_result` record with `data.type: "user"`, whose `parentUuid` points at the turn that held the matching `tool_use`. A `ToolComplete` whose `tool_id` was never seen in a `ToolStart` still emits the record, with `parentUuid: null`.
- `Error` flushes the pending text, then emits `[Error] <message>` as its own assistant record.
- Record UUIDs are `orion-<conversationId>-<turn>`, and the turn advances after every flush and every tool result.
- Every other variant, including `Complete`, the permission, subagent and all desktop-only events, maps to an empty vector. `Complete` does not flush, so text buffered after the last tool result stays in the router until the caller calls `EventRouter::flush`.
- Assistant records carry a fixed `model` string (`MODEL_NAME` in `raw_record.rs`), not the model that produced the turn.
- The router returns plaintext `serde_json::Value`s. Nothing in `src-tauri/src` encrypts them with the content data key (`rg -n "encrypt_message|encrypt_bytes" src-tauri/src` finds only `aes_gcm.rs` and its tests).

The `match` in `process` has no wildcard arm. Adding a variant to `SidecarEvent` (`src-tauri/src/sidecar/events.rs`) therefore fails to compile until you add it here, normally to the desktop-only arm that returns `vec![]`. This is one of the sites in the IPC-event checklist under **Add IPC Event Type** in [AGENTS.md](../../AGENTS.md). The naming rules are in [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md).

## Changing it safely

- **Adding a `SidecarEvent` variant.** Add it to `EventRouter::process`. Put it in the `vec![]` arm unless the mobile transcript should show it.
- **Pointing at a real relay.** Set `ORION_SERVER_URL` in the environment the app process starts with. It is read once, when `AppState` is built. See [../development/environment-variables.md](../development/environment-variables.md).
- **Finishing the connection.** The handoff point is `SyncManager::confirm_pairing` at `DEFERRED(Sync-Epic)`. A caller must: build a `SocketIoClient` from `credentials()`, run a reconnect loop (none exists), feed inbound events to `IncomingHandler` and outbound `SidecarEvent`s through `EventRouter`, encrypt outbound records (the router does not), register pending permission request IDs with the handler and unregister them once answered, call `EventRouter::flush` at the end of each turn, and reset `SyncManager` (or the webview phase) consistently on cancel and timeout. A mobile `user_message` must stay rejected until trusted Rust ingress can attach the process and policy authority a query needs. The permission and sandbox flow is in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md).
- **Changing a wire format.** Regenerate `src-tauri/tests/crypto_interop/vectors.json` from `generate_vectors.js` and keep `crypto_interop.rs` passing. The mobile side decrypts these exact layouts.
- **Tests.** Unit tests sit beside the code (`#[cfg(test)]` in each file, plus `sync/incoming/tests.rs`). Integration tests are `src-tauri/tests/auth_integration.rs`, `crypto_*.rs`, `protocol_raw_record.rs`, `socket_parsers.rs` and `socket_conformance.rs`. The server tests in `socket_conformance.rs` need a server on `localhost:3005`. When nothing answers `GET /health` they print `SKIP` and return early, so they pass without testing anything.

## Key files

| Path | Owns |
|---|---|
| `src-tauri/src/state.rs` | `AppState.sync_manager` and the `ORION_SERVER_URL` read |
| `src-tauri/src/commands/sync.rs` | The five `sync_*` Tauri commands |
| `src-tauri/src/sync/manager.rs` | `SyncManager`, `SyncState`, `PairingStatus`, the debug-log ring |
| `src-tauri/src/sync/auth.rs` | `PairingSession`: HTTP pairing, QR URL, content-data-key extraction, `register_machine` |
| `src-tauri/src/sync/crypto/` | NaCl box, AES-256-GCM, the HMAC-SHA512 key tree, the macOS keychain store |
| `src-tauri/src/sync/socket/` | Engine.IO v4 / Socket.IO v5 WebSocket client and the backoff strategy |
| `src-tauri/src/sync/incoming/` | `IncomingHandler`: inbound validation to `SidecarCommand` |
| `src-tauri/src/sync/protocol/` | `EventRouter` and the RawRecord builders |
| `src/lib/ipc/sync.ts` | TypeScript command wrappers and types |
| `src/components/settings/DeviceSyncSection.tsx` | Pairing UI: QR, polling, countdown |
| `src/components/pairing/PairingConfirmDialog.tsx` | The approve/deny dialog with a 5-second approve delay |
| `src/components/settings/AccountSection.tsx` | The collapsible Mobile Sync button that mounts the pairing UI |

## Related docs

- [outbound-data-flows.md](outbound-data-flows.md): every outbound destination, sync included
- [tauri-command-surface.md](tauri-command-surface.md): how Tauri commands are registered and wrapped
- [rust-module-index.md](rust-module-index.md): where `sync/` sits among the Rust modules
- [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md): `SidecarEvent` naming and the event checklist
- [credentials-and-auth.md](credentials-and-auth.md): the app's real credential storage, which sync does not use
- [../development/environment-variables.md](../development/environment-variables.md): `ORION_SERVER_URL` and the other env vars
