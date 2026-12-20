> Last verified against code: **2026-11-11**.

# Sidecar overview and query lifecycle

The sidecar is the Node.js process that hosts the Pi agent runtime. Rust starts it, writes JSON commands to its stdin and reads JSON events from its stdout, one object per line. This doc is the entry point for anyone changing the sidecar. It traces one chat query from the Rust send to the terminal event, then describes how many sidecar processes run and how Rust routes commands to them, then the safety nets that stop a crashed or orphaned process from hanging the UI. It ends with a map of the sidecar directories. Neighbouring subjects have their own docs: the `hello`/`ready` handshake and host roles in [host-protocol.md](host-protocol.md), the inbound command list in [sidecar-command-reference.md](sidecar-command-reference.md), the `query/` helpers in [query-helper-inventory.md](query-helper-inventory.md), the `engine/` modules in [engine-module-map.md](engine-module-map.md), and the Rust side in [rust-sidecar-layer.md](rust-sidecar-layer.md).

All sidecar paths below are relative to the repo root.

## Entry point

`src-tauri/sidecar/sdk-runner.mjs` is the chat host. It runs `main()` only when it is the process entry script (`isDirectExecution`). `main()` does the following, in order:

1. Starts the parent-PID watchdog when `ORION_PARENT_PID` is set (see [Lifecycle safety nets](#lifecycle-safety-nets)).
2. Arms the boot buffer, reads the birth attestation, writes `hello`, and initialises the active-database publication runtime. A poisoned publication calls `process.exit(1)`.
3. Resolves the continuity root once, configures conversation-context persistence under `ORION_APP_DATA_DIR` (falling back to `prompts/` under `CLAUDE_PROJECT_DIR` or the working directory), and removes stale context files.
4. Refreshes the MCP config snapshot and creates the process-wide MCP OAuth singleton (`getOAuthSingleton`).
5. Runs the legacy agent-folder migration (when `ORION_VAULT_ROOT` is set), the agents DB reconcile and the MCP index reconcile.
6. Attaches a `readline` reader to stdin. Each non-blank line goes to `processCommand`, which is not awaited, so commands run concurrently.
7. Writes `ready`, then flushes the boot buffer.

Steps 2 and 7 and the buffer are specified in [host-protocol.md](host-protocol.md). Anything written to stdout without `emit()` during boot breaks the handshake.

`processCommand` parses the line and switches on `command.type`. A line that fails to parse, or an unknown type, is logged to stderr and dropped; nothing is sent back. List the commands with:

```bash
rg -n '^\s+case "' src-tauri/sidecar/sdk-runner.mjs
```

The command contract (payloads, senders, replies) is in [sidecar-command-reference.md](sidecar-command-reference.md).

## Output channel

Every event goes through `emit()` in `src-tauri/sidecar/protocol/emit.mjs`, which writes `JSON.stringify(event) + "\n"` to stdout. `log()` writes to stderr. Two rules follow:

- Never write to stdout directly. Rust parses every stdout line as a `SidecarEvent`; on the chat path a line that fails to decode is logged as `event=parse_error` and dropped (see [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md)).
- Once stdout fails with `EPIPE`, `emit()` marks the pipe dead (`isPipeDead`) and becomes a no-op for the rest of the process.

## One query, end to end

The sequence below is an interactive chat turn. Background entrypoints (cron, autopilot, CCW sub-queries, subagents) skip steps 1 to 9 and call `runPiSession` (step 10) directly with their own entrypoint tag.

### Rust side: send

1. The webview calls the `send_message` Tauri command (`src-tauri/src/commands/chat.rs`).
2. `SidecarRegistry::get_or_spawn_with_window` (`src-tauri/src/sidecar/registry/mod.rs`) returns the live host for the conversation, or spawns one through `lifecycle::spawn_sidecar` (`registry/lifecycle.rs`), which runs `node sdk-runner.mjs` with role `registry`.
3. `acquire_query_lease` makes this request the conversation's only query owner. A repeat call with the same request id returns without sending again.
4. Rust emits `orion://message/start` to the window and reserves a slot on the host's command channel (`reserve_query_command`).
5. Under the active-database gate (`with_stable_active_connection_then`) Rust validates the project path, applies the Unrestricted consent gate, loads tool-access rules and path grants, and builds the `RunPolicyAuthority` and `QueryOptions`. It serializes `SidecarCommand::Query` (wire type `query`) and sends it only if the query was not cancelled in the meantime (`send_if_pending`).

### Node side: dispatch and setup

6. `processCommand` hands `query` to `dispatchQueryCommand` (`src-tauri/sidecar/query/query-profile-authority-ingress.mjs`). It binds the active-database authority from `options.activeDatabaseAuthority`, adopts the legacy-history profile authority, sets the Langfuse sample rate from the telemetry preference, and calls `handleQuery` without awaiting it. An authority or legacy-history failure here emits `error` with `recoverable: false`.
7. `handleQuery` (`query/handler.mjs`) binds the Rust-issued run policy (`bindRunPolicyContextOptions`, `permissions/run-policy-context.mjs`), maps capability preferences (`normalizeCapabilities`), and opens a Langfuse trace when tracing is enabled and sampled. It then calls `handleQueryInternal`.
8. `handleQueryInternal` takes the per-conversation lock (`acquireConversationLock` in `query/active-queries.mjs`, keyed by `conversationId`). It then builds, in this order:
   - `buildQueryContext`: paths, `process.env` setup, and the per-query `orion-cli-{id}.json` and `orion-media-creds-{id}.json` files.
   - `buildNeutralMcpCatalog`: the built-in, plugin, web and external MCP catalog ([builtin-mcp-servers.md](builtin-mcp-servers.md)).
   - `buildPostMcpContext`: the model route from `routeModel`, the active-sessions registry and the subagent JSONL writer.
   - `buildPermissionContext`: the per-query `canUseTool` closure, also registered for the canvas bridge (`registerBridgeCanUseTool`).

   The order is a contract; [query-helper-inventory.md](query-helper-inventory.md) explains why.

### Pi invocation

9. `runPiEngine` (`query/run-pi-engine.mjs`) runs the billing gate for pooled providers (`assertPiBillingGate`, `query/pi-billing-gate.mjs`, which returns without a Worker call when `ORION_DEVICE_ID` is unset, as it always is in an app-spawned sidecar: Rust stages `DEVICE_ID`), wraps `emit` in `createPiEmit` (model-switch tracking), runs the legacy-history classifier for unclassified conversations, and calls `runPiSession` with entrypoint `chat` and all three profiles set to `standard`.
10. `runPiSession` (`engine/pi-session-host.mjs`) checks that the run policy is trusted, that the entrypoint is one of `PI_SESSION_ENTRYPOINTS` (`chat`, `cron`, `autopilot`, `subagent`, `ccw`), and that the conversation id matches the entrypoint's namespace (`cron_`/`autopilot_` for background, `subagent_` for children, neither for `chat` and `ccw`). It takes a second lock keyed `pi:<conversationId>`, then:
    - tries `runPiEngineCached`, which reuses the cached Pi session only when the stored authority and execution fingerprints match this turn; any drift evicts the session and falls through;
    - otherwise runs `runPiEngineFresh`, which merges MCP servers, builds the custom tools (`buildPiCustomTools`), composes the tool middleware (`composePiToolMiddleware`), builds the system prompt (`buildOrionSystemPrompt`, unless the context carries `systemPromptOverride`) and the runtime loader (`buildOrionRuntimeLoader`).

    Subagent sessions skip the cache entirely. Cron and utility sessions are never stored (`isHostCacheableSession`).
11. Both paths call `runPiAgentQuery` (`engine/pi-query-lifecycle.mjs`). It creates an `AbortController`, registers `{ close: () => controller.abort() }` as the active query under the request id (`setActiveQuery`), emits `userMessageTracked`, creates or advances a task-run row when the query targets a PARA task, and calls `piAgentQuery` (`engine/pi-session.mjs`).
12. `piAgentQuery` reuses the cached `AgentSession` or calls `createAgentSession` from the Pi SDK, subscribes to the session, and calls `session.prompt`. The abort signal calls `session.abort()`.

### Streaming events

13. The `session.subscribe` callback in `piAgentQuery` translates Pi events and calls `emit`. The table lists the main mappings; `rg -n 'case "' src-tauri/sidecar/engine/pi-session.mjs` lists the `case` labels in that file, the subscribe callback's among them.

| Pi session event | IPC event(s) emitted |
| --- | --- |
| `message_update` (`text_delta`, `text_end`) | `text` |
| `message_update` (`thinking_delta`, `thinking_end`) | `thinking` |
| `message_end` | Any final text not yet streamed, as `text`; `usageUpdate` and `contextTokens` from session stats |
| `tool_execution_start` | `toolStart` |
| `tool_execution_end` | `toolComplete` |
| `compaction_start` / `compaction_end` | `toolStarting` / `toolComplete` (compaction card) |
| `auto_retry_start` / `auto_retry_end` | `toolStarting` / `toolComplete` (retry card, `__pi_retry__`) |

`engine/pi-events.mjs` exports `translatePiEvent`, but `piAgentQuery` does not use it; outside `pi-events.mjs` and `pi-events.d.mts` the sidecar only re-exports it from the `engine/index.mjs` barrel. Run `rg -n translatePiEvent src-tauri/sidecar` to check.

Rust's chat reader (`stdout_reader_for_conversation` in `registry/routing.rs`) routes each event to the conversation's window. Text and thinking become `orion://message/chunk`. The full event-to-window mapping is in [ipc-event-reference.md](ipc-event-reference.md); the frontend side is in [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md).

### Terminal events

14. `piAgentQuery` catches its own errors. Its `catch` emits `error` (`err.code`, else `PI_SESSION_ERROR`, `recoverable: false`), asks the host to evict a reused cached session (`evictOnError`), and returns a result that carries `errorCode` and whatever text streamed before the failure. `runPiAgentQuery` then picks one outcome:

| Outcome | Events emitted by the lifecycle, in order | Task-run status |
| --- | --- | --- |
| Pre-provider failure (`errorCode` is `CODEX_ROUTE_CONTAINED`, `PI_TOOL_SURFACE_MISMATCH` or starts with `PI_TOOL_REGISTRATION_`) | None; `piAgentQuery` already emitted the typed `error` | `failed` |
| Cancelled (`agentResult.cancelled`) | `cancelled` | `cancelled` |
| Empty result: no text, and neither a visible-artifact success nor a thinking-only success (both require no error fields) | `error` (`PROVIDER_ERROR` when the provider gave an error message, else `EMPTY_QUERY_RESULT`, `recoverable: true`), optional `byokCredentialFailure`, `usageUpdate` when output tokens are above 0, then `complete` with `stopReason: "error"` | `failed` |
| Success: visible text, a visible canvas artifact, or thinking only | Truncation notice (`toolStarting`/`toolComplete` named `__pi_truncation__`) when text streamed and the stop reason is `length`, `usageUpdate` when output tokens are above 0, then `complete` | `completed` |
| `piAgentQuery` rejects (an exception outside its own `catch`, or its dynamic import fails) | `error` (`err.code` or `PI_AGENT_ERROR`, `recoverable: false`), optional `byokCredentialFailure` | `failed` |

Any other `errorCode` from the `catch` in `piAgentQuery` falls into the empty-result row when no text streamed, or the success row when some did. Those rows emit further terminal events after the `error` that `piAgentQuery` already sent; Rust drops them (step 17).

The empty-result path also rolls the failed turn out of the Pi JSONL (`rollbackLastFailedTurn`). Pi stop reasons map to `stopReason` as `length` to `maxTokens`, `error` to `error`, anything else to `endTurn`.

15. The `finally` block removes the active query (`deleteActiveQuery`). The pre-provider-failure row and the rejection row return from inside the `try`, so nothing below runs for them. On the other rows the lifecycle then reports usage to the Worker when the result carries usage (`reportPiUsage`, skipped when `usageReportPrefix` is `false`), records a Langfuse span when tracing is enabled, starts title generation on the first turn, schedules memory enrichment after a clean success, and runs `checkBalanceWarning` (a no-op in an app-spawned sidecar, which has no `ORION_DEVICE_ID`).
16. `runPiSession` releases the `pi:` lock and, for sessions that are not cached, their lifecycle handlers. Back in `handleQueryInternal`, the inner `finally` drops the memory bridge and the canvas-bridge `canUseTool`; the outer `finally` deletes the two per-query temp files and releases the conversation lock.
17. In Rust, `complete`, `error` and `cancelled` are terminal. The reader claims the conversation's query lease (`claim_terminal_route`) before emitting `orion://session/complete`, `orion://session/error` or `orion://session/cancelled`, and clears pending permission prompts for the request. Only the first terminal event for a request is forwarded; a later one finds no lease and is logged as a stale terminal and dropped. On the empty-result path this means the `complete` that follows the `error` does not reach the window.

### Errors outside the lifecycle

`runPiAgentQuery` catches its own errors, so an exception reaching `handleQueryInternal` comes from setup: the catalog, the route, the permission context, the billing gate or `runPiSession` itself. The inner `catch` hands it to `handleEngineError` (`query/handle-engine-error.mjs`). It may first emit `byokCredentialFailure`, then emits one `error` event: a Worker billing code (`4002` to `4007`) with `recoverable: false`, or a scrubbed generic message whose `recoverable` is true only for network or rate-limit errors (`isNetworkOrRateLimit`).

Some failures happen outside that `catch`:

| Failure | What the sidecar does |
| --- | --- |
| The conversation lock cannot be acquired | Emits `error` `LOCK_ERROR`, `recoverable: true` |
| `buildQueryContext` throws (for example when neither `ORION_APP_DATA_DIR` nor `UV_CACHE_DIR` is set) | No `error` event. The rejection reaches the `.catch` in `dispatchQueryCommand`, which logs `Unhandled query error` |
| `bindRunPolicyContextOptions` throws (called in `handleQuery`, and again in `handleQueryInternal` before the lock) | Emits `error` only when the code is `BACKGROUND_RUN_POLICY_UNAVAILABLE` (a cron-typed query with no run policy); any other code is logged as `Unhandled query error` |

When no terminal event is emitted, the Rust lease stays with the request until the host exits or is killed (both covered below). Until then, every new `send_message` for that conversation fails with `QUERY_LEASE_CONFLICT` (`SidecarHandle::acquire_query_lease` in `registry/handle.rs`).

### Cancel

1. The webview calls `chat_cancel` (`commands/chat.rs`), which calls `SidecarRegistry::cancel_owned_query`.
2. If the query is still pending on the Rust side, Rust suppresses it and nothing reaches the sidecar. If it was dispatched, Rust sends `interrupt` (`SidecarCommand::Interrupt`) on the host's channel.
3. `handleInterrupt` (`query/interrupts.mjs`) cancels every pending permission prompt owned by that request, then calls `interrupt()` on the registered active query if the handle has one.

The `cancel` command (`handleCancel` in the same file) is a separate path: it cancels the owned permission prompts, calls `close()` on the handle, deletes it, and emits `cancelled`.

The handle `runPiAgentQuery` registers has `close()` and no `interrupt()`. `close()` aborts the controller, `piAgentQuery` returns with `cancelled: true`, and the lifecycle emits `cancelled`. Background callers pass an `abortSignal` to `runPiSession`, which calls the same `close()` when the signal fires.

No Rust code constructs `SidecarCommand::Cancel` (`rg -n "SidecarCommand::Cancel\b" src-tauri/src` prints nothing). For a chat turn, `chat_cancel` therefore reaches `handleInterrupt`, which sweeps the permission prompts, finds no `interrupt()` on the handle, and logs `No active query with id <id> to interrupt`. The Pi turn is not aborted by that path and ends through one of the outcomes above.

## Process topology

Rust runs several sidecar processes at once. The host roles, entry scripts and handshake readers are in [host-protocol.md](host-protocol.md). For routing, the processes are:

| Process | Entry script | Started by | How many |
| --- | --- | --- | --- |
| Conversation host (role `registry`) | `sdk-runner.mjs` | `SidecarRegistry::get_or_spawn` | One per conversation id, up to `max_sidecars` |
| Reserved control hosts (role `registry`) | `sdk-runner.mjs` | `get_or_spawn` on a reserved id | One per reserved id in use |
| Manager host (role `manager`) | `sdk-runner.mjs` | `SidecarManager::start` (`src-tauri/src/sidecar/manager.rs`) | At most one generation at a time |
| Cron host (role `cron`) | `cron/cron-service.mjs` | `CronServiceManager` (`cron_service.rs`) | Singleton; see [cron-engine-routing.md](cron-engine-routing.md) |
| Bot host (role `bot`) | `bot/bot-service.mjs` | `BotServiceManager` (`bot_service.rs`) | Singleton; see [bot-service.md](bot-service.md) |

### The registry pool

`SidecarRegistry` holds a map from conversation id to `SidecarHandle`. `AppState::new` (`src-tauri/src/state.rs`) sizes it with `calculate_max_sidecars()`: total RAM in GB, floored at 8 GB, minus 4 GB, divided by 0.2 GB, clamped to 5..=200. Because of the 8 GB floor the cap is never below 20.

When `get_or_spawn` finds the pool full, it first drops handles whose process is dead, then retires the least-recently-used host that has no active request and whose id does not start with `__`. If every host is busy or reserved, it returns `Maximum concurrent sessions reached (N)`. Spawning, terminating and quarantined slots count toward the cap (`capacity_in_use`).

Each host has its own command channel (capacity 100). Rust writes to stdin from a single writer task per host, so commands to one host arrive in send order.

### Reserved ids

Ids that start with `__` are hosts for control work, not conversations. List them with:

```bash
rg -n '"__(system|task)__"' src-tauri/src
```

- `__system__` is the control-plane host. `trigger_oauth_sidecar_prewarm_for_auth` (`commands/auth.rs`) spawns it in the background after a sign-in that changes the user id and waits up to 30 s for `ready`; a failed prewarm is logged and the host is spawned on demand later. Autopilot control commands always go to it (`AUTOPILOT_CONTROL_SIDECAR_ID` in `commands/autopilots.rs`).
- `__task__` is the fallback for `generate_task_prompt` (`commands/task.rs`).

Reserved hosts are never chosen by LRU eviction and never returned by `get_idle_chat_sidecar_id`.

### Routing rules

| Kind of command | Target | Rust call |
| --- | --- | --- |
| Query, interrupt and other conversation-bound commands | That conversation's host | `send_command`, `reserve_query_command`, `cancel_query` |
| MCP, Anthropic and Codex OAuth; plugin commands | The most recently active idle conversation host, else `__system__` | `get_idle_chat_sidecar_id` with fallback (`oauth_sidecar_id` in `commands/mcp_oauth.rs`, `commands/plugins.rs`, `commands/anthropic_oauth.rs`, `commands/codex_oauth.rs`) |
| Request and response control commands | The given id; spawns the host if absent | `send_control_and_wait` (alias `send_command_with_response`) |
| Cache invalidation and identity changes (`agents_reload`, `mcp_oauth_reset`) | Every host in the registry map | `broadcast_ipc` (`commands/auth.rs`, `commands/vault.rs`, `commands/agents.rs`) |
| Task-run fan-out (`cancelTaskRun`, `createTaskComment`) | Every host in the registry map | `broadcast_command` (`commands/task_runs.rs`, `commands/task_comments.rs`) |

`get_idle_chat_sidecar_id` skips hosts with an active request, because a command queued behind a streaming query can time out. `get_any_sidecar_id` falls back to busy hosts and then to reserved hosts. Broadcasts iterate only the registry map; they do not reach the manager, cron or bot hosts. A broadcast to one dead host is logged and does not stop the rest.

### Process-scoped state

Each sidecar process has its own module state: the active-query map, conversation locks, the Pi live-session cache, the MCP OAuth singleton and the Langfuse client. Nothing is shared between processes except the filesystem and the database. Two consequences:

- A Pi session cached in one conversation host is invisible to every other host. Eviction by Rust discards it.
- The MCP OAuth callback server binds the pinned port `127.0.0.1:19876` (`engine/mcp-oauth/callback-server.mjs`). If another process holds the port, binding fails with `OAUTH_CALLBACK_PORT_HELD`. Ownership rules are in [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md).

Every host is born with an environment built once by `configure_sidecar_env` (`src-tauri/src/sidecar/config.rs`). A change that must reach a running host either goes over stdin (a broadcast) or needs the host to be replaced. See [child-process-environment.md](child-process-environment.md) and [env-var-forwarding.md](env-var-forwarding.md).

## Lifecycle safety nets

### Parent watchdog

`configure_sidecar_env` sets `ORION_PARENT_PID` to the Tauri process id for every spawn site. `startParentWatch` (`src-tauri/sidecar/lib/parent-watch.mjs`) polls it every 5 s with `process.kill(pid, 0)`. On `ESRCH` it logs and exits with code 0. Other errors are logged and the watch continues. An invalid pid disables the watch with a log line. The timer is `unref`'d, so it never keeps the process alive on its own. `main()` arms it before anything else, so a failure later in boot still leaves it running.

### Crash guards and the crash sweep

`sdk-runner.mjs` installs `uncaughtException` and `unhandledRejection` handlers at module load. Neither exits the process.

1. An error whose code or message contains `EPIPE` is written to stderr and ignored, because emitting would fail again.
2. Any other error is sent to Sentry when `SENTRY_DSN` is set and `ORION_TELEMETRY_OPT_OUT` is not, logged, and passed to `performCrashSweep` (`src-tauri/sidecar/crash-sweep.mjs`) with code `SIDECAR_CRASHED`.

`performCrashSweep` runs each step in its own `try`, so one failing step does not skip the next:

1. Emits `error` (`SIDECAR_CRASHED`, `recoverable: false`) for every id in the active-query map.
2. Kills the CLI child processes tracked for those ids, then for any tracked id with no active query (`killQueryProcesses` in `ccw/cli/executor.mjs`).
3. Kills all CCW CLI runs (`killAllRuns`) and background delegations (`killAllDelegations`).
4. If none of the above found anything, emits one `error` with id `crash_guard`.

A module-level flag suppresses re-entry while a sweep runs. The sweep does not abort the running Pi turns. Their `error` event claims the Rust lease, so a later `complete` for the same request is dropped.

### Node shutdown order

Two handlers end the process with `process.exit(0)`:

| Trigger | Handler | Steps |
| --- | --- | --- |
| `SIGTERM`, `SIGINT`, and `SIGHUP` on Windows (`onShutdown` in `lib/process-utils.mjs`) | `gracefulShutdown` in `main()` | Stop the Langfuse flush timer; clear the tool-span interval; clear pending permission prompts (`cleanupPending`); flush conversation context; shut down the OAuth singleton; kill background delegations; flush the Langfuse processor and client |
| stdin closes (`rl.on("close")`) | Inline handler in `main()` | Flush conversation context; shut down the OAuth singleton; dispose every cached Pi session (`removeAllPiSessions("shutdown")`); kill background delegations; flush Langfuse |

Only the stdin-close path disposes cached Pi sessions.

### What Rust does

- **Host exit.** When a conversation host's stdout reaches EOF, the reader marks the handle dead, terminates and reaps that exact generation, and, if a request was still active on it, emits `orion://session/error` with `SIDECAR_CRASHED`.
- **Kill or eviction.** `SidecarHandle::kill_confirmed` (`registry/handle.rs`) takes the active query lease, drops the command sender, drains pending responses, emits `orion://session/error` with `SIDECAR_KILLED` for the active request, then terminates the process. Termination (`terminate_host_process_once` in `src-tauri/src/sidecar/host_process.rs`) sends `SIGKILL` to the host's process group on Unix and calls `TerminateJobObject` on Windows. Rust does not wait for the Node shutdown handlers.
- **App exit.** `run_shutdown` (`src-tauri/src/lib.rs`) calls `SidecarRegistry::shutdown`, which closes the lifecycle and drains every registry host. The full sequence is in [app-lifecycle.md](app-lifecycle.md).

`SIGKILL` and `TerminateJobObject` cannot be handled, so Rust's termination path gives the Node shutdown handlers no chance to run. They run only when the process gets `SIGTERM` or `SIGINT` from elsewhere, or when its stdin closes before termination. Do not rely on a shutdown handler alone for data that must survive.

### Lock safety timer

`acquireConversationLock` force-releases a lock after 120 s (`LOCK_TIMEOUT_MS`) so a turn that never unlocks cannot block its conversation for ever. The timer runs from acquisition, so it also releases the lock of a turn that is still running after 120 s; a waiting turn for the same key can then start. `pauseLockTimer` and `resumeLockTimer` stop and restart the clock while a permission prompt waits for the user (`permissions/canUseTool.mjs`, `engine/pi-permission-middleware.mjs`). Both the `conversationId` lock and the `pi:` lock use `acquireConversationLock`, but the pause callers pass the raw conversation id, so only the `conversationId` lock's timer pauses. For chat, the Rust query lease (step 3) still stops a second `send_message` for the conversation while the first turn holds it.

## Changing the sidecar safely

- **New command.** Add a `case` in `processCommand`, a `SidecarCommand` variant in `src-tauri/src/sidecar/types.rs` (the `type` tag defaults to `snake_case`; many variants override it with `#[serde(rename = ...)]`, so the `case` label must match the serialized tag), and a Rust sender. Follow [sidecar-command-reference.md](sidecar-command-reference.md). An unknown type is only logged, so a typo fails silently.
- **New event or field.** Follow the six-site checklist under **Add IPC Event Type** in [AGENTS.md](../../AGENTS.md) and [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md). Event names are camelCase.
- **Terminal events.** Every code path that ends a query must emit exactly one of `complete`, `error` or `cancelled` for that request id. Without one, the Rust lease and the UI stay on the request until the host dies. A second terminal event is dropped by Rust, so it cannot carry anything the frontend needs.
- **Boot work.** Anything added to `main()` before `ready` must emit through `emit()`. Keep the parent watchdog first.
- **Setup order.** Keep `buildNeutralMcpCatalog` before `buildPostMcpContext` and `buildPermissionContext` ([query-helper-inventory.md](query-helper-inventory.md)).
- **Pi sessions.** Construct sessions only through `runPiSession` or `runPiCompletion` in `engine/pi-session-host.mjs`, with an entrypoint from `PI_SESSION_ENTRYPOINTS` and a conversation id in the matching namespace; anything else throws `PiPackageContextError`.
- **Background entrypoints.** Cron, autopilot, CCW and subagents call `runPiSession` directly. Find them with `rg -n "runPiSession\(\{" src-tauri/sidecar`.
- **Pinned files.** `src-tauri/sidecar/sdk-runner.mjs` and `src-tauri/sidecar/query/query-profile-authority-ingress.mjs` carry a SHA-256 in `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json`, next to the active-database authority files, `src-tauri/src/sidecar/events.rs`, `src-tauri/src/sidecar/types.rs` and `src-tauri/tauri.conf.json` (list them with `rg -n '"path"' src-tauri/dormant-sidecar/active-database-dormancy-manifest.json`; see [active-database-authority.md](active-database-authority.md)). `npm run check:active-db-authority-dormancy` (run by `.github/workflows/test.yml`) fails with `hash-mismatch` on any byte change, comments included, until the manifest entry matches.

## Sidecar directories

Regenerate the list with `ls -d src-tauri/sidecar/*/`.

| Directory | What it holds | Deeper doc |
| --- | --- | --- |
| `agents/` | Agent folder loader, layer resolution, DB reconcile, archive cache, legacy migration | [agents-as-first-class-entities.md](agents-as-first-class-entities.md) |
| `autopilot/` | Autopilot runner, dispatcher (`runPiSession` entrypoint `autopilot`) and triggers | [task-runs.md](task-runs.md) |
| `bin/` | `orion` and `ccw` launcher scripts (POSIX and `.cmd`) | [orion-cli.md](orion-cli.md) |
| `bot/` | Bot host (`bot-service.mjs`), Telegram and Discord clients, pairing, token store, message queue | [bot-service.md](bot-service.md) |
| `canvas/` | Canvas MCP tools, bridge tool-call gate, screenshots and snapshots | [canvas-panel.md](canvas-panel.md), [canvas-bridge.md](canvas-bridge.md) |
| `ccw/` | CCW workflows, the `orion-tools` MCP server, CLI runner and delegation manager | [ccw.md](ccw.md) |
| `cli/` | The `orion` CLI implementation | [orion-cli.md](orion-cli.md) |
| `config/` | Constants, MCP config loading, snapshot, index and probes, env strip list | [mcp-config-pipeline.md](mcp-config-pipeline.md) |
| `continuity/` | Structured continuity records: schema, store, extractors, formatter | [continuity-store.md](continuity-store.md) |
| `cron/` | Cron host (`cron-service.mjs`), executor, dream cycle, memory distillation | [cron-engine-routing.md](cron-engine-routing.md) |
| `design-systems/` | Design-system import, inject, lint and loader tooling (no systems) | [design-systems-architecture.md](design-systems-architecture.md) |
| `design-templates/` | Design template loader (`loader.mjs`): runtime catalog, per-query selection, prompt section | [studio.md](studio.md), [design-systems-architecture.md](design-systems-architecture.md) |
| `engine/` | Pi session host, session, lifecycle, tools, MCP bridge, sandbox, model router | [engine-module-map.md](engine-module-map.md) |
| `events/` | In-process event bus, default subscribers, redaction | [task-runs.md](task-runs.md) |
| `hooks/` | Command hooks and the trusted evaluator service | [hooks.md](hooks.md) |
| `lib/` | Shared helpers: paths, preferences, active-database authority, parent watch, process utils | [active-database-authority.md](active-database-authority.md) |
| `memory/` | Memory MCP tools, invoke bridge, embed-after-store | [memory-runtime.md](memory-runtime.md) |
| `mentions/` | Mention parser for task comments | [task-runs.md](task-runs.md) |
| `observability/` | Langfuse init and helpers, feedback, datasets, access-policy diagnostics | [langfuse-tracing-architecture.md](langfuse-tracing-architecture.md) |
| `okf/` | OKF export | [vault-index.md](vault-index.md) |
| `onboarding/` | Agent-pack and skill-pack installers, CLI context generator | [onboarding.md](onboarding.md) |
| `orion-pi-runtime/` | The Pi package extension and its adapters | [orion-pi-runtime.md](orion-pi-runtime.md) |
| `para/` | PARA operations, manifests, status drift detection | [para-runtime.md](para-runtime.md) |
| `permissions/` | Run policy context, `canUseTool`, tool-access decisions, pending prompts | [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md) |
| `plugins/` | Plugin registry, loader, validator, marketplace sync, Pi contributions | [plugins-runtime.md](plugins-runtime.md) |
| `prompts/` | System prompt file loader | [prompt-source-parity.md](prompt-source-parity.md) |
| `protocol/` | `emit`/`log`, boot buffer, host birth, activation gate | [host-protocol.md](host-protocol.md) |
| `query/` | Query ingress, `handleQuery` and its helpers, interrupts, active-query registry | [query-helper-inventory.md](query-helper-inventory.md) |
| `scripts/` | Build and CI checks, including `verify-claude-sdk-absence.mjs` and the Pi smoke and canary scripts | [ci-pipeline.md](../development/ci-pipeline.md) |
| `sessions/` | Legacy-history bridge and resolver, lineage bridge, session queries, active-sessions registry | [sessions-runtime.md](sessions-runtime.md) |
| `subagent/` | Subagent detection and the subagent JSONL writer | [engine-module-map.md](engine-module-map.md) |
| `tasks/` | Task runs, run message log, task comments | [task-runs.md](task-runs.md) |
| `vault-index/` | Vault index scanner, reconcile queue, write guard, proposal runner | [vault-index.md](vault-index.md) |

Top-level files:

| File | Role |
| --- | --- |
| `sdk-runner.mjs` | Chat host entry point, command router, crash guards, shutdown |
| `crash-sweep.mjs` | `performCrashSweep` |
| `cleanup-conversation.mjs` | Handler for the `cleanup_conversation` command; its header states that no Rust code sends that command and that `cleanup_conversation_files` in `src-tauri/src/commands/conversation/crud.rs` is the live deletion path |
| `para-sync-handler.mjs` | Emits `paraSync` after a `Write`/`Edit` of a PARA manifest whose input carries `file_path`; Orion's Pi `write`/`edit` pass `path`, so in practice it does not fire (see [para-runtime.md](para-runtime.md#parasync-agent-manifest-edits-to-sqlite)) |
| `usage-reporter.mjs` | Posts token usage to the Worker `/usage/report` endpoint |
| `tool-naming.mjs` | Parses and formats `mcp__<server>__<tool>` names |

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/sdk-runner.mjs` | Boot order, `processCommand`, crash guards, shutdown handlers |
| `src-tauri/sidecar/protocol/emit.mjs` | `emit`, `log`, boot buffer, dead-pipe guard |
| `src-tauri/sidecar/query/query-profile-authority-ingress.mjs` | `dispatchQueryCommand`: authority binding before `handleQuery` |
| `src-tauri/sidecar/query/handler.mjs` | `handleQuery`, `handleQueryInternal`: setup order, locks, error hand-off |
| `src-tauri/sidecar/query/run-pi-engine.mjs` | `runPiEngine`: billing gate, legacy-history classifier, chat entry into the host |
| `src-tauri/sidecar/engine/pi-session-host.mjs` | `runPiSession`, cached and fresh paths, `removeAllPiSessions` |
| `src-tauri/sidecar/engine/pi-query-lifecycle.mjs` | `runPiAgentQuery`: active-query handle, terminal events, usage report |
| `src-tauri/sidecar/engine/pi-session.mjs` | `piAgentQuery`: Pi session, event subscription, abort |
| `src-tauri/sidecar/query/active-queries.mjs` | Active-query map, conversation locks, 120 s safety timer |
| `src-tauri/sidecar/query/interrupts.mjs` | `handleInterrupt`, `handleCancel`, `handleRewind` |
| `src-tauri/sidecar/crash-sweep.mjs` | Crash sweep |
| `src-tauri/sidecar/lib/parent-watch.mjs` | Parent-PID watchdog |
| `src-tauri/src/commands/chat.rs` | `send_message`, `chat_cancel` |
| `src-tauri/src/sidecar/registry/mod.rs` | Pool, cap, eviction, routing helpers, broadcasts, cancel |
| `src-tauri/src/sidecar/registry/routing.rs` | Chat stdout reader, event-to-window routing, terminal claim |
| `src-tauri/src/sidecar/registry/handle.rs` | Per-host handle, query lease, kill |
| `src-tauri/src/sidecar/host_process.rs` | Supervised spawn and termination |

## Related docs

- [host-protocol.md](host-protocol.md): handshake, host roles, activation gate, boot buffer
- [sidecar-command-reference.md](sidecar-command-reference.md): inbound commands
- [query-helper-inventory.md](query-helper-inventory.md): `query/` helpers and setup order
- [engine-module-map.md](engine-module-map.md): `engine/` modules
- [rust-sidecar-layer.md](rust-sidecar-layer.md): Rust registry, manager and readers
- [ipc-event-reference.md](ipc-event-reference.md): Rust-to-webview events
- [child-process-environment.md](child-process-environment.md): environment of hosts and their children
- [app-lifecycle.md](app-lifecycle.md): app startup and shutdown
