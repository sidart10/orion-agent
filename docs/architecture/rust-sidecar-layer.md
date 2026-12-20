> Last verified against code: **2026-11-11**.

# Rust sidecar layer

This doc maps `src-tauri/src/sidecar/`: the Rust code that spawns, supervises, talks to and tears down the Node sidecar processes. Read it before you change how a host is born, how a command reaches a host, how a host's stdout is read, or how a host dies. The Node side of a query is in [sidecar-overview.md](sidecar-overview.md), which also holds the pool sizing and the command routing table. The wire-level `hello`/`ready`/`activate` handshake is in [host-protocol.md](host-protocol.md). The bot host is in [bot-service.md](bot-service.md). What a cron job does once Node runs it is in [cron-engine-routing.md](cron-engine-routing.md). The environment each host is born with is in [child-process-environment.md](child-process-environment.md).

## Module map

List the files with `ls src-tauri/src/sidecar src-tauri/src/sidecar/registry`.

| File | Owns | Main callers |
| --- | --- | --- |
| `mod.rs` | Module declarations and re-exports (`SidecarRegistry`, `SidecarManager`, `CronServiceManager`, `BotServiceManager`, `SidecarCommand`, `QueryOptions`) | `lib.rs`, `state.rs`, `commands/*` |
| `types.rs` | `SidecarCommand` (Rust to Node, `#[serde(tag = "type", rename_all = "snake_case")]`), `QueryOptions`, policy snapshots | Every sender |
| `events.rs` | `SidecarEvent` (Node to Rust, camelCase tags, `#[serde(other)] Unknown`), `SUPPORTED_PROTOCOL_VERSION` | Every stdout reader |
| `config.rs` | Node binary and entry-script resolution, auth config, host generation counter, birth snapshot, `configure_sidecar_env` | All four host roots |
| `host_process.rs` | `spawn_supervised`, the per-process supervisor actor, `HostProcessControl`, platform kill boundary | All four host roots |
| `host_protocol.rs` | Birth validator, activation request and ack check, post-handoff `HostRuntimeLifetimeValidator`, sanitized stderr metadata | All four stdout and stderr readers |
| `registry/mod.rs` | `SidecarRegistry`: the per-conversation pool, lifecycle gates, retirement, query leases, restart drain, terminal shutdown | `AppState`, `commands/*` |
| `registry/handle.rs` | `SidecarHandle` (one host), `QueryLease`, control waiters (`ControlTransport`) | `registry/mod.rs`, `registry/routing.rs` |
| `registry/lifecycle.rs` | `spawn_sidecar`: builds and starts one registry host | `SidecarRegistry::get_or_spawn` |
| `registry/routing.rs` | Registry stdout and stderr readers, `route_event_to_window`, the task-run message batcher | Spawned by `spawn_sidecar` |
| `registry/memory_invoke.rs` | `handle_memory_invoke`: the Rust side of `invokeMemoryRequest` (memory, session, task and PARA commands) | Registry and cron stdout readers |
| `registry/task_invoke.rs`, `registry/para_invoke.rs` | Task and PARA handlers dispatched from `handle_memory_invoke` | `memory_invoke.rs` |
| `session_tools.rs` | `handle_session_list`, `handle_session_history`, `handle_session_context` SQL handlers | `memory_invoke.rs` |
| `manager.rs` | `SidecarManager`, the single legacy host; also the static helpers `verify_node_version`, `find_sidecar_path` and `stdin_writer` that `spawn_sidecar` reuses | `commands/chat.rs::chat_ready`, `commands/auth.rs`, `lib.rs` shutdown, `registry/lifecycle.rs` |
| `cron_service.rs` | `CronServiceManager`, the cron host and its watchdog | `commands/cron.rs`, `commands/auth.rs`, `commands/vault.rs`, `lib.rs` |
| `bot_service.rs` | `BotServiceManager`, the bot host | See [bot-service.md](bot-service.md) |

## The four host roots

Every Node process Rust starts here belongs to exactly one root. Each root owns its processes, its stdin channels and its stdout readers.

| Root | Held in | Protocol role | Entry script | Count | Started by |
| --- | --- | --- | --- | --- | --- |
| `SidecarRegistry` | `AppState.sidecar_registry` (`state.rs`) | `registry` | `sdk-runner.mjs` | One per conversation id or reserved id | `get_or_spawn` on first use |
| `SidecarManager` | `Arc<Mutex<SidecarManager>>`, managed in `lib.rs::run` | `manager` | `sdk-runner.mjs` | At most one | The credential transition when signed in; also the `chat_ready` command, which no frontend code calls |
| `CronServiceManager` | `Arc<Mutex<CronServiceManager>>`, managed in the `lib.rs` setup hook | `cron` | `cron/cron-service.mjs` | At most one | Credential transition or vault activation |
| `BotServiceManager` | `Arc<Mutex<BotServiceManager>>`, managed in the `lib.rs` setup hook | `bot` | See [bot-service.md](bot-service.md) | At most one | Credential transition or vault activation |

The setup hook creates the cron and bot managers, gives them the `main` webview window and the `AppHandle`, and does not start them. It logs `waiting for auth before starting`.

Chat queries, cancels, OAuth, plugins, autopilots and task-prompt generation all go through the registry. The legacy manager carries no chat traffic (see [Legacy SidecarManager](#legacy-sidecarmanager)).

## Birth of a host

All four roots follow the same sequence. The registry version is `registry/lifecycle.rs::spawn_sidecar`; cron is `CronServiceManager::prepare_launch` plus `prepare_managed_start`.

1. `load_dotenv()`, then the Node executable and the entry script. The registry and the manager call `SidecarManager::verify_node_version` and `SidecarManager::find_sidecar_path` (which uses `resolve_sidecar_entry` for `sdk-runner.mjs`); cron calls `resolve_node_binary()` and `find_cron_service_path` for `cron/cron-service.mjs`.
2. `get_sdk_auth_config()`. In proxy mode, `fetch_proxy_config` fetches proxy-provided config for the child environment.
3. `configure_sidecar_env` (`config.rs`). It reads the active database publication and fails the spawn if there is none, or if the caller's DB path differs from the published path. It allocates the process generation with `next_host_generation()` (one process-wide counter, starting at 1, capped at 2^53 - 1), builds a `HostBirthSnapshotV1` (generation, role, publication, SHA-256 digest of the serialized publication) and stages `ORION_ACTIVE_DATABASE_PUBLICATION_V1`, `ORION_HOST_ROLE`, `ORION_PROCESS_GENERATION` and `ORION_DB_PATH`. It then clears the command's environment and sets only fields from its frozen manifest. See [child-process-environment.md](child-process-environment.md) and [active-database-authority.md](active-database-authority.md).
4. `spawn_supervised` (`host_process.rs`) spawns the child with piped stdio and `kill_on_drop`, inside a kill boundary (see [Process supervision](#process-supervision)), hands the raw `Child` to a supervisor actor, and returns an armed `UnpublishedHostProcess`. Dropping that lease before publication sends an exact termination request.
5. The root takes stdin, stdout and stderr once each. It starts a stdin writer task fed by an `mpsc` channel of capacity 100, a stdout reader and a stderr reader.
6. The root waits for the attested `hello` then `ready` from that exact generation, up to 10 seconds. Cron and bot then send `activate` and wait up to 10 more seconds for the matching `ack`. Details: [host-protocol.md](host-protocol.md).
7. Publication. Under its own lock the root stores the handle or control, calls `UnpublishedHostProcess::publish()` (which disarms the drop-kill) and, for the registry, cron and bot roots, sends a handoff signal to its stdout reader. Those readers consume nothing past the handshake (and, for cron and bot, the `ack`) until the handoff arrives. The manager instead publishes its command channel through a startup gate shared with its reader.

A failure in step 3 returns an error before any process exists. Any failure in steps 4 to 7 terminates the exact generation and returns an error string; nothing is published. A spawn error after the actor already owns the child carries the armed lease back to the caller (`HostProcessLaunchError::into_parts`) so cleanup still runs.

## Process supervision

`host_process.rs` keeps one supervisor actor per child. The actor is the only owner of the raw `Child`. Everyone else holds a cloneable `HostProcessControl`.

| Piece | Contract |
| --- | --- |
| `HostProcessOwner` | A non-zero generation number. Equal to the birth generation. |
| `HostProcessControl::terminate(owner)` | Requests termination and waits for the receipt. A request with any other owner returns `StaleOwner` and touches nothing. Concurrent requests join one attempt. |
| `HostProcessControl::terminate_now(owner)` | Synchronous enqueue of the same request; used from `Drop` paths. |
| `HostProcessControl::terminal_watch()` | A `watch` of `HostProcessStatus`: `Running`, `Terminating`, `Terminal(receipt)` or `TerminationUnconfirmed`. |

The kill boundary is platform-specific:

- Unix. The child gets its own process group (`process_group(0)`); spawn fails if the group is not dedicated. Termination sends `SIGKILL` to the whole group, reaps the exact child (5 seconds), then polls `kill(-pgid, 0)` every 20 ms until `ESRCH` (5 seconds). After the reap the group is never signalled again, because the numeric id can be reused.
- Windows. The child starts suspended with `CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW`, is assigned to a Job object, then resumed. Termination calls `TerminateJobObject` and waits until the job reports zero active processes (5 seconds).

There is no graceful signal at this layer: termination is a hard kill of the whole tree. If reap or absence is not confirmed, the status becomes `TerminationUnconfirmed`, waiters get the error, and a later request retries.

## The registry

The pool size (`calculate_max_sidecars`), reserved ids (`__system__`, `__task__`) and the routing table are in [sidecar-overview.md](sidecar-overview.md#process-topology). This section covers the internal state machine.

### State

| Field | Meaning |
| --- | --- |
| `sidecars` | Conversation id to `SidecarHandle`. Published hosts only. |
| `lifecycle_gates` | Per-id exclusion: `Spawning`, `LineageReserved`, `LineageQuarantined` or `Terminating`. |
| `retirements` | Termination entries that can outlive their gate (shutdown, cancelled waiter). |
| `lifecycle_state` | `OPEN`, `RESTART_FENCED` or `TERMINAL`. Births need `OPEN`. Unknown values fail closed. |
| `lifecycle_epoch` | Captured by every spawn; bumped by drains. A spawn whose epoch changed cannot publish. |

Lock order is `sidecars` then `lifecycle_gates` (then `retirements`). The routing and retirement paths release these locks before they emit to a window or wait for a termination receipt.

A `SidecarHandle` holds the command sender, the `HostProcessControl`, its `process_generation`, an optional `tauri::Window`, `last_activity`, at most one `QueryLease`, the control waiter map and a `ready` latch. Only `get_or_spawn_with_window` (called by `send_message`) sets the window. Hosts spawned by any other path, including `__system__` and `__task__`, have no window.

### `get_or_spawn`

1. If the lifecycle is not `OPEN`, return `REGISTRY_SHUTTING_DOWN`.
2. If a gate exists for the id: `LineageReserved` returns `LINEAGE_PREPARATION_BUSY`; `LineageQuarantined` returns `LINEAGE_TARGET_QUARANTINED`; `Terminating` returns `SIDECAR_TERMINATING`; `Spawning` waits for that spawn and retries (or returns its failure).
3. If a handle exists: a killed handle is removed; a handle with a host but no command channel (fenced after EOF) is retired at its exact generation, then the loop retries; a live handle is touched and returned.
4. If `capacity_in_use` (published handles plus `Spawning`, `Terminating` and `LineageQuarantined` gates) is at the cap, remove killed handles, then retire the least recently used handle that has no active lease and whose id does not start with `__`. If there is none, return `Maximum concurrent sessions reached (N)`.
5. Install a `Spawning` gate, release the locks, call `spawn_sidecar`, wait for `ready` (10 seconds), then re-take the locks and publish only if the epoch, the lifecycle state and the gate token are unchanged and no handle appeared meanwhile.

### Retirement

`kill`, LRU eviction and EOF cleanup retire a host through `begin_retirement`, which moves the handle out of the map and installs a `Terminating` gate and a retirement entry. Drains move every handle into the same kind of entry directly (`drain_lifecycle_under_transition`). In both cases a worker task then calls `SidecarHandle::kill_confirmed`:

1. Take the active query lease, if any, and mark its dispatch cancelled.
2. Drop the command sender, so no new command can enter.
3. Drop every pending control waiter, so they fail at once instead of timing out.
4. If a query lease was taken, emit `orion://session/error` with `code: "SIDECAR_KILLED"` to the handle's window.
5. Call `terminate(owner)` and wait for the receipt.

On `Terminal`, the gate and entry are removed and the id can spawn again. On failure the entry becomes `Unconfirmed`, the gate stays, and `get_or_spawn` for that id returns `SIDECAR_TERMINATING ... unconfirmed` until a retry succeeds.

`fence_sidecar_generation` retires only a stated generation and waits at most 5 seconds. Session lineage (`commands/session_lineage.rs`) uses it with `reserve_lineage_target`, a token-owned `LineageReserved` gate. If the source generation's death cannot be proven, the caller calls `quarantine`, and the target id stays fenced for the life of the app process.

## Sending to a registry host

### Queries

`commands/chat.rs::send_message` dispatches a query in this order:

1. `get_or_spawn_with_window(conversation_id, window)`.
2. `acquire_query_lease(conversation_id, request_id)`. A second request id on a host that already owns a lease fails with `QUERY_LEASE_CONFLICT`. The same request id again is idempotent and returns without sending.
3. Emit `orion://message/start`.
4. `reserve_query_command` reserves one slot on that host's channel before entering the synchronous profile and database section.
5. Build the `SidecarCommand::Query` payload and call `ReservedQueryCommand::send_if_pending`. If a cancel already arrived, the payload is dropped and the lease released.
6. Disarm the `QueryLeaseGuard`. From here the terminal event or a cancel releases the lease.

`chat_cancel` calls `cancel_owned_query(request_id)`. It finds the one handle whose lease has that query id (`QUERY_LEASE_STALE` if none, `QUERY_ID_AMBIGUOUS` if several). A query not yet dispatched is suppressed with no interrupt sent. A dispatched query gets `SidecarCommand::Interrupt` on a reserved slot. If the handle is gone or its command channel is closed, the cancel fails with `QUERY_UNAVAILABLE`.

### Control requests

`send_control_and_wait` (alias `send_command_with_response`) spawns the target if needed, registers a waiter keyed by the control request id, sends the command, and waits for the response or the deadline.

| Error | Cause |
| --- | --- |
| `CONTROL_DUPLICATE_IN_FLIGHT` / `CONTROL_ID_REUSE` | A waiter with that id already exists, with the same or a different payload. |
| `CONTROL_WAITERS_FULL` | The handle already has 256 waiters (`MAX_PENDING_CONTROL_RESPONSES`). |
| `CONTROL_UNAVAILABLE` | The command channel is closed or the deadline passed before dispatch. |
| `CONTROL_INDETERMINATE` | The command was sent but no response arrived before the deadline, or the waiter was dropped (for example by `kill`). |

`send_control_and_wait_attested` returns the same result plus the process generation that accepted the command, so a lineage caller can fence exactly that generation.

The stdout reader resolves a waiter with `SidecarHandle::route_response`. List the event types that do this with `rg -n "route_response\(" src-tauri/src/sidecar/registry/routing.rs`.

### Fire-and-forget

`send_command` writes to one host and fails with `No live sidecar for conversation` when the id is not in the map or its command channel is closed. It never spawns. `broadcast_command` and `broadcast_ipc` snapshot every handle in the map that still has a command channel, then send to each in turn (each send waits for channel space), log a failed send, and continue. They never reach the manager, cron or bot hosts.

## Registry stdout read path

`routing.rs::stdout_reader_for_conversation` runs one per registry host.

1. `await_validated_host_birth` consumes `hello` and `ready` and waits for the publication handoff. A rejected birth logs `event=startup_rejected` and returns.
2. Each later line is parsed with `serde_json::from_str::<SidecarEvent>`. A parse failure logs `event=parse_error` with the byte count, sends a Sentry warning, and skips the line. The host keeps running.
3. A late `hello` or `ready` is logged as `post_handoff_handshake_dropped` and skipped.
4. Every other event goes to `route_event_to_window`.

`route_event_to_window` sorts events into five classes:

| Class | What Rust does | Examples |
| --- | --- | --- |
| Control responses | `route_response` to the waiting command; never emitted | Plugin, autopilot, MCP OAuth status, canvas bridge, lineage and project-switch responses |
| App-wide events | `AppHandle::emit` to every webview | MCP, Anthropic and Codex OAuth progress; agents reloaded or migrated; BYOK failure; task-run created and status changed |
| Batched app-wide | Buffered per `runId`, flushed every 50 ms as one `orion://taskRun/messageAppended` | `taskRunMessageAppended` |
| Handled in Rust | Not emitted | `invokeMemoryRequest`; feedback and telemetry (logged); `cronRunEvent`, `mcpOAuthReset`, `pong`, `Unknown` (dropped) |
| Request-scoped | Emitted to the handle's window with `conversationId` | Text, tool, usage, permission, subagent, task and CLI events; `complete`, `error`, `cancelled` |

List every Tauri event name this file emits with `rg -n '"orion://' src-tauri/src/sidecar/registry/routing.rs`. The renderer side is in [ipc-event-reference.md](ipc-event-reference.md).

Rules for the request-scoped class:

- The handle must still be in the map with the reader's generation, and must have a window. Otherwise the event is logged (`No handle found`, `No window set`) and dropped. A reserved host has no window, so request-scoped events from it are dropped.
- A terminal event (`complete`, `error`, `cancelled`) must first claim the handle's lease for that exact request id and generation (`claim_terminal_route`). If the lease is gone, the event is logged as stale and dropped. The claim makes the real terminal and the synthetic `SIDECAR_KILLED` mutually exclusive, so the UI gets exactly one.

The OAuth events (MCP, Anthropic, Codex) and the task-run events use the `AppHandle` stored by `start_task_run_message_flusher` (`resolve_app_handle`), which `lib.rs` calls once in setup, so they reach the UI from `__system__`. `mcpToolsDiscovered`, `agentsReloaded`, `agentMigrationComplete`, `byokCredentialFailure` and `sessionBroadcast` instead borrow the `AppHandle` from any handle that has a window, so they are dropped when no conversation host has one.

### `invokeMemoryRequest`

The reader handles it on a spawned task and replies with `SidecarCommand::InvokeMemoryResult` on the originating host's own stdin sender, captured at spawn. The reply does not depend on the handle still being in the map. The whole call, including the queue wait, has an 8 second limit; a timeout replies with an error string, but blocking work already started keeps running to completion in the background. Commands that do local embedding work (`memory_invoke_needs_onnx`: search, store, embed-pending, update-chunk-text) share one semaphore permit. The command list is the `match` in `registry/memory_invoke.rs::handle_memory_invoke`.

### End of stdout

The read loop ends on EOF and on any read error. Then:

1. `mark_process_exited_for_generation` finds the handle only if its generation matches, records its active request and window, clears the lease and the command sender, drops pending control waiters if their lock is free, and marks it killed only if the supervisor already reports `Terminal`.
2. `fence_or_terminate_runtime_source` retires that exact generation through the registry. If the registry never claimed it (`NotClaimed`), the reader terminates it directly through its own `HostProcessControl`.
3. If a request was active and a window was set, the reader emits `orion://session/error` with `code: "SIDECAR_CRASHED"` and `recoverable: false`.

The next `get_or_spawn` for that id starts a new generation.

Stderr lines are never forwarded. `stderr_reader_for_conversation` logs only role, generation and byte count. The read-loop rules for the manager, cron and bot readers, which end the generation on a malformed line, are compared in [host-protocol.md](host-protocol.md#after-the-handoff-the-four-read-loops).

## Drains and shutdown

`drain_for_restart` serves the credential transition in `commands/auth.rs`. From `OPEN` it refuses while any `LineageReserved` or `LineageQuarantined` gate exists. Otherwise it sets `RESTART_FENCED` and bumps the epoch, so no in-flight spawn can publish. It retires every handle, waits for in-flight spawns to finish and for every termination receipt. If the registry is empty afterwards, it returns a single-use `RegistryRestartPermit`; otherwise it returns the list of what remained. `reopen_after(precommit)` runs a synchronous callback under the registry locks and sets `OPEN`. A dropped permit leaves the registry fenced until a new drain succeeds.

The credential transition runs in this order: emit `orion://credentials/sidecar-restarting`, drain the registry, drain local extractors, stop the legacy manager, shut down cron, shut down bot, apply the credential change, start the manager if signed in, prepare cron and bot when the profile DB is the active publication, commit the auth intent, activate cron and bot, then reopen the registry with a precommit that reopens the local extractors and emits the ready event. Full auth flow: [credentials-and-auth.md](credentials-and-auth.md).

`shutdown` sets `TERMINAL`, which no permit can reopen, and retires everything the same way. `lib.rs::run_shutdown` drains the local extractors first and calls it last, after cron, bot, PTY sessions and the legacy manager. Each step's failure is recorded in a `ShutdownReport`; later steps still run. The app-level sequence is in [app-lifecycle.md](app-lifecycle.md).

## Legacy SidecarManager

`manager.rs` runs one `sdk-runner.mjs` host with role `manager`.

- The credential transition stops it, and starts it again when signed in. This is the only production start path.
- `chat_ready` calls `start()` and then sends `Ping`, returning `true` when both succeed. Its wrapper `chatReady` in `src/lib/ipc/chat-commands.ts` has no caller outside test mocks (`rg -n "chatReady\(" src`).
- `start()` follows the birth sequence above, then waits for its startup gate to see the attested handshake. On Windows it also requires Git Bash (`verify_git_bash`), so a signed-in credential transition fails at the manager start when Git Bash is missing; the registry spawn path does not check for it.
- Its reader uses `HostRuntimeLifetimeValidator`. An unknown tag is skipped, and any malformed line or late handshake ends the generation.
- `route_event` emits only for requests in `active_requests`, which only `register_request` fills. Nothing calls `register_request` (`rg -n "\bregister_request\(" src-tauri/src` matches only its definition), so the manager's events reach no window.

A new variant in `SidecarEvent` still needs a match arm in `manager.rs`, because its matches are exhaustive.

## Cron service manager

`cron_service.rs` runs one `cron/cron-service.mjs` host. Rust does not schedule jobs. Node arms the timers; Rust writes job rows and sends commands.

### Start paths

| Trigger | Call | Condition |
| --- | --- | --- |
| Credential transition (`commands/auth.rs`) | `prepare_for_activation` then, after the auth intent is committed, `activate_prepared` | Signed in and `resolve_vault_db_path()` returns a path. It returns one only when the UID-derived profile DB is the active publication. |
| Vault activation (`commands/vault.rs`) | On a spawned task: `shutdown_managed` if running on another path, then `start_with_watchdog(new_db_path)`. A failure is logged and does not fail vault activation. | Signed in and the running host is absent or on a different DB path |

### Start sequence

1. `reserve_start` clears a terminal slot, refuses if a host is present, clears `intentional_shutdown` and bumps the manager's lifecycle epoch.
2. `prepare_launch` builds the command with `HostLaunchRole::Cron` (DB path, Node binary, project dir). On Windows it adds `CREATE_NO_WINDOW`.
3. Spawn under the manager lock if the reservation is still current, store the control as the candidate host, start the readers.
4. Wait up to 10 seconds for the attested `ready`.
5. `finish_managed_start` registers the activation request with the reader, writes `{"type":"activate",...}`, and waits up to 10 seconds for the correlated `ack`.
6. Under the manager lock: re-check the reservation, publish the host and stdin sender, arm the watchdog, and send the handoff. Only now does `send_command` work.

Any failure terminates the exact candidate and returns an error. If a shutdown overtook the start, the shutdown owns the single cleanup request and the start does not issue a second one.

### Commands Rust sends on stdin

| Command | Sender | Purpose |
| --- | --- | --- |
| `activate` | `finish_managed_start` | Activation gate (see [host-protocol.md](host-protocol.md)) |
| `sync` with `action` `create`, `update` or `delete` and `jobId` | `cron_add_job`, `cron_update_job`, `cron_remove_job` (`commands/cron.rs`) | On create and update of a non-trigger job whose `next_run_at` is null, Node computes it; then Node re-arms its timer |
| `runNow` with `jobId` | `cron_run_now` | Run a job now, subject to Node's in-flight and concurrency checks. A refusal (job not found, already running, concurrency cap) is an `error` event with no `requestId`, so it reaches the window as `orion://cron/update`; the Tauri command has already returned `Ok` |
| `cancelJob` with `jobId` | `cron_cancel_run` | Abort the job's running run and set it to `error` with `Cancelled by user` |
| `invokeMemoryResult` | The cron stdout reader | Reply to `invokeMemoryRequest` |
| `memoryReindex` | `memory_trigger_reindex` | No `case` handles it in `cron-service.mjs`; Node answers with an `error` event |
| `shutdown` | `begin_shutdown` | Best-effort; see Shutdown below |

List the commands Node handles with `rg -n 'case "' src-tauri/sidecar/cron/cron-service.mjs`. `activate` is not in that list because the activation gate consumes it before `processCommand`. `credentials_apply` is in the list, but nothing in `src-tauri/src` sends it to the cron host (`rg -n credentials_apply src-tauri/src` finds no sender).

`CronServiceManager::send_command` uses `try_send`: it never waits for channel space, because callers hold the manager mutex. It fails with `Cron service not running` before publication and with a send error when the 100-slot channel is full. The three job commands write SQLite first; a failed `sync` is logged and the command still succeeds. `cron_run_now` and `cron_cancel_run` return the send error.

`send_command_and_wait` adds a `requestId` and waits for an `ack` or `error` carrying it. Nothing calls it today: `rg -n "send_command_and_wait\(" src-tauri/src` matches only its definition, a doc comment in `cron_service.rs` and the bot manager's definition.

### Cron stdout

The reader runs `await_validated_host_activation`, then parses each line with `HostRuntimeLifetimeValidator::accept_json::<CronRuntimeEvent>`.

| Event | Rust action |
| --- | --- |
| `ack` or `error` with a `requestId` that has a waiter | Resolves the waiter; not emitted |
| `invokeMemoryRequest` | `handle_memory_invoke` on a blocking thread, reply `invokeMemoryResult` on the cron stdin. No timeout and no semaphore on this path. |
| `embeddingBackfillNeeded` | Never emitted. When `pendingCount > 0`, the embedding service is initialized and the DB path is known, runs `embed_pending_impl` on a blocking thread with a batch of at most 50 |
| Unknown tag | Logged as `unknown_event_ignored`, skipped |
| Any other typed event | Emitted unchanged as `orion://cron/update` to the stored window |
| Malformed line, or a known tag with bad fields | `runtime_lifetime_violation`; ends the read loop and runs the EOF cleanup |

### Watchdog and restart

When stdout ends (or after a violation), `handle_runtime_eof` acts only if the exact published control, sender and handoff still match and no shutdown is in progress. It drops the stdin sender, cancels the stability timer, clears pending waiters, and requests termination.

The watchdog task (`watchdog_loop`) waits on the published host's terminal watch.

1. On `Terminal` for the published generation, it clears the slot and increments `restart_count`.
2. `restart_backoff` gives 1, 5 then 30 seconds for counts 1 to 3 (`RESTART_BACKOFF_SECS`, `MAX_RESTARTS = 3`). A failed relaunch uses up an attempt and moves to the next delay.
3. On a successful restart it emits `orion://cron/update` with `type: "cronServiceRestarted"` and starts a 60 second timer. If the same host is still running when the timer fires, `restart_count` resets to 0.
4. When the attempts are used up it emits `orion://cron/update` with `type: "cronServiceFailed"`. The watchdog stays alive and waits for an explicit new start.

### Shutdown

`shutdown_managed` (app exit, credential transition, vault re-activation):

1. `begin_shutdown` sets `intentional_shutdown`, bumps the epoch, wakes and aborts the watchdog and the stability timer, takes the stdin sender and `try_send`s `{"type":"shutdown"}`, clears the DB path, and requests termination of the current control at once.
2. It waits for the receipt and clears the slot only on an exact `Terminal`.

Termination is requested right after the `shutdown` line is queued, with no wait between them, so Node's `shutdown` handler (which clears its timer and closes its DB connection) may never run. An unconfirmed termination returns an error and keeps the control fenced for a retry.

## Bot service manager

`bot_service.rs` follows the same pattern as cron: prepare and activate, a strict post-handoff reader, a watchdog, and `shutdown_managed`. Its commands, events, restart rules and settings surface are in [bot-service.md](bot-service.md).

## Changing this layer safely

- New `SidecarEvent` variant: follow the six-site checklist under **Add IPC Event Type** in [AGENTS.md](../../AGENTS.md). In `route_event_to_window`, choose its class on purpose. An event that must reach the UI from a reserved host has to use the `AppHandle`, because reserved hosts have no window. Add the arm in `manager.rs` too.
- New request and response command: give it a response event, add a `route_response` arm in `route_event_to_window`, and call `send_control_and_wait` with a unique id. Without the arm the caller waits until `CONTROL_INDETERMINATE`.
- New reserved host id: start it with `__`. Ids without the prefix are LRU-evictable and can be picked by `get_idle_chat_sidecar_id`.
- Never hold a registry lock across a window emit, a channel send that can wait, or a termination wait. The existing paths snapshot what they need, drop the lock, then act.
- New cron stdin command: add a `case` in `processCommand` in `cron-service.mjs` and send it with `send_command`. Do not await channel capacity while holding the manager mutex.
- New host role: add a `HostLaunchRole` and a `HostProtocolRole` variant, spawn through `spawn_supervised`, and read stdout through `host_protocol.rs`. A role that bypasses `configure_sidecar_env` gets no birth snapshot and fails the handshake.
- Shutdown order lives in `lib.rs::run_shutdown`. Each root terminates only the processes it spawned; the registry pass does not reach manager, cron or bot hosts. A new root needs its own step there.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/src/sidecar/registry/mod.rs` | `SidecarRegistry`: pool, gates, retirement, leases, drains |
| `src-tauri/src/sidecar/registry/handle.rs` | `SidecarHandle`, `QueryLease`, control waiters, `kill_confirmed` |
| `src-tauri/src/sidecar/registry/lifecycle.rs` | `spawn_sidecar` |
| `src-tauri/src/sidecar/registry/routing.rs` | Registry stdout and stderr readers, `route_event_to_window`, task-run batcher |
| `src-tauri/src/sidecar/registry/memory_invoke.rs` | `handle_memory_invoke` dispatch |
| `src-tauri/src/sidecar/host_process.rs` | `spawn_supervised`, supervisor actor, kill boundary |
| `src-tauri/src/sidecar/host_protocol.rs` | Birth, activation and post-handoff validators |
| `src-tauri/src/sidecar/config.rs` | `configure_sidecar_env`, `next_host_generation`, `HostBirthSnapshotV1`, Node and script resolution |
| `src-tauri/src/sidecar/manager.rs` | Legacy `SidecarManager` |
| `src-tauri/src/sidecar/cron_service.rs` | `CronServiceManager`, cron reader, watchdog, `memory_trigger_reindex` |
| `src-tauri/src/sidecar/types.rs`, `src-tauri/src/sidecar/events.rs` | Command and event wire types |
| `src-tauri/src/state.rs` | `AppState` holding the registry |
| `src-tauri/src/lib.rs` | Root construction, setup hook, `run_shutdown` |
| `src-tauri/src/commands/chat.rs` | `send_message`, `chat_cancel`, `chat_ready` |
| `src-tauri/src/commands/cron.rs` | Cron job CRUD and cron commands |
| `src-tauri/src/commands/auth.rs` | Credential transition: drain, stop, restart, reopen |

## Related docs

- [sidecar-overview.md](sidecar-overview.md): Node query lifecycle, pool sizing, reserved ids, routing table
- [host-protocol.md](host-protocol.md): handshake, activation gate, the four read loops
- [sidecar-command-reference.md](sidecar-command-reference.md): commands Node accepts on stdin
- [ipc-event-reference.md](ipc-event-reference.md): the `orion://` events the renderer receives
- [bot-service.md](bot-service.md): bot host
- [child-process-environment.md](child-process-environment.md): host environment
- [credentials-and-auth.md](credentials-and-auth.md): the credential transition
- [app-lifecycle.md](app-lifecycle.md): app startup and shutdown
