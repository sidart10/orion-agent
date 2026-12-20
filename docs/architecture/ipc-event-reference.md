> Last verified against code: **2026-11-11**.

# Rust-to-webview event reference

This doc lists the Tauri events Rust emits to the webview: the channel name, the Rust code that emits it, the payload, and the TypeScript code that listens. It covers the per-conversation chat channels that carry sidecar output and the app-level channels (OAuth, credentials, agents, task runs, cron, bot, PTY, skills, onboarding). Read it before you add, rename or remove a channel, or when the UI misses an update that Rust logged as sent. The Node-to-Rust `SidecarEvent` enum and its casing rules are in [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md). Rust-to-Node stdin commands are in [sidecar-command-reference.md](sidecar-command-reference.md). The query flow that produces these events is in [sidecar-overview.md](sidecar-overview.md), and the frontend side of the chat stream is in [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md).

## How an event reaches the webview

Every channel is a Tauri event emitted from Rust with the `tauri::Emitter` trait. Rust emits in three ways:

| Emit form | Used for | Where the window comes from |
| --- | --- | --- |
| `window.emit(name, payload)` on a `tauri::Window` | Per-conversation chat channels; also `orion://task/changed` from the task commands | For chat channels, the window stored on the conversation's `SidecarHandle`: `send_message` (`src-tauri/src/commands/chat.rs`) passes its calling window to `get_or_spawn_with_window`, which stores it. The task commands in `src-tauri/src/commands/task.rs` use their own calling `Window`. |
| `app.emit(name, payload)` on a `tauri::AppHandle` | App-level channels | Either the process-global handle from `resolve_app_handle` (`src-tauri/src/sidecar/registry/routing.rs`), or the `AppHandle` of any registered sidecar handle that has a window, or the command's own `AppHandle`. |
| `win.emit(name, payload)` on a `tauri::WebviewWindow` | `orion://cron/update`, `orion://bot/update` | The `main` webview window, captured once in the `setup` hook of `run()` (`src-tauri/src/lib.rs`) with `app.get_webview_window("main")` and stored by `set_window` on `CronServiceManager` and `BotServiceManager`. |

List every emit site with:

```bash
rg -n "\.emit\(" src-tauri/src
rg -n "_EVENT: &str" src-tauri/src
```

The second command finds channel names held in constants (`CREDENTIALS_SIDECAR_*_EVENT` in `src-tauri/src/commands/auth.rs`, `ONBOARDING_STATE_EVENT` in `src-tauri/src/commands/onboarding.rs`).

## Per-conversation chat channels

### Sequence

1. `send_message` stores its calling window on the conversation's handle (each call replaces the stored window), takes the query lease, and emits `orion://message/start` on that window before it enqueues the query. If that emit fails, it releases the query lease and returns the error to the caller. A repeated call for a request that already holds the lease returns the request id without emitting anything.
2. Under the active-profile gate, `send_message` may emit `orion://project/path-invalidated` (the requested project path failed validation and a fallback was chosen) and `orion://access-mode/reduced` (`unrestricted_consent::gate_access_mode` reduced the requested access mode).
3. `stdout_reader_for_conversation` (`src-tauri/src/sidecar/registry/routing.rs`) decodes each stdout line of the conversation's host as a `SidecarEvent` and calls `route_event_to_window`. A line that fails to decode is logged as `event=parse_error`, reported to Sentry as a warning and skipped; the host keeps running. A `hello` or `ready` line after the handshake is logged and skipped. A line with an unrecognised `type` decodes to `SidecarEvent::Unknown`, and `route_event_to_window` returns on it without emitting or logging.
4. `route_event_to_window` first handles events that never reach the conversation's window: request/response replies (routed by id to `send_command_with_response` waiters), the memory invoke bridge, telemetry and feedback (logged), and the app-level broadcasts listed in the next section.
5. For the rest, it looks up the conversation's handle for the exact process generation and takes its window. Terminal events (`Complete`, `Error`, `Cancelled`) first claim the active query lease with `claim_terminal_route`; a terminal event for a request that no longer owns the lease is logged and dropped. If there is no handle or no window, the event is logged and dropped.
6. It emits a `json!` payload that always carries `conversationId` and `requestId` (the sidecar's `id`).
7. In the webview, `subscribeToChatEvents` (`src/lib/ipc/chat-subscription.ts`) registers one Tauri listener per value of `CHAT_EVENT_NAMES`. `routeEventToHandlers` reads `conversationId` from the payload. While at least one conversation has registered handlers, it delivers the event only to the handlers for that conversation, and logs `EVENT DROPPED` and drops it when that conversation has none. When the payload has no `conversationId` or no conversation handlers are registered, it falls back to `sessionId` routing and then to the default event buffer (`ChatEventBuffer` in `src/lib/ipc/event-buffer.ts`), which exists only after `subscribeToChatEvents` has been called without a conversation id. The only production caller, `setupTauriEventSubscription` (`src/lib/sdk/streaming-session/tauri-event-handlers.ts`), passes its conversation id. The buffer's own `deliver` handles only `message/start`, `message/chunk`, `tool/start`, `tool/complete`, `session/complete`, `session/error`, `hook/event` and `question/request`. `deliverEventToHandler` maps the channel name to a handler (`onMessageChunk`, `onToolStart`, and so on).

The payload interfaces for the chat channels are in `src/lib/ipc/chat-types.ts`.

### Channels fed by sidecar events

Every payload below also carries `conversationId` and `requestId`. "Chat subscription" means the channel is in `CHAT_EVENT_NAMES` and has a case in `deliverEventToHandler`.

| Channel | `SidecarEvent` variant | Other payload keys | TS listener |
| --- | --- | --- | --- |
| `orion://message/chunk` | `Text`, `Thinking` | `type` (`text` or `thinking`), `content`, `isPartial`, `parentToolUseId` | Chat subscription |
| `orion://tool/starting` | `ToolStarting` | `toolId`, `name`, `parentToolUseId` | Chat subscription |
| `orion://tool/start` | `ToolStart` | `toolId`, `name`, `input`, `parentToolUseId` | Chat subscription |
| `orion://tool/input-delta` | `ToolInputDelta` | `toolId`, `partialJson`, `parentToolUseId` | Chat subscription |
| `orion://tool/progress` | `ToolProgress` | `toolId`, `toolName`, `elapsedSeconds`, `parentToolUseId` | Chat subscription |
| `orion://tool/complete` | `ToolComplete` | `toolId`, `result`, `isError`, `parentToolUseId` | Chat subscription |
| `orion://usage/update` | `UsageUpdate` | `outputTokens` | Chat subscription |
| `orion://context/tokens` | `ContextTokens` | `inputTokens` | Chat subscription |
| `orion://session/complete` | `Complete` (terminal) | `sessionId`, `costUsd`, `tokenCount`, `durationMs`, `traceId`, `inputTokens`, `outputTokens`, `cacheCreationTokens`, `cacheReadTokens`, `stopReason`, `model`, `systemPromptTokensEstimate`, `contextWindow`, `runtimeSessionId`, `runtimeKind`, `legacySdkSessionId` | Chat subscription |
| `orion://session/cancelled` | `Cancelled` (terminal) | none | Chat subscription |
| `orion://session/error` | `Error` (terminal) | `code`, `message`, `recoverable`, `upstreamErrorMessage`, `upstreamErrorCode`, `provider`, `model`, `diagnostic` | Chat subscription; also `useNotificationListener` (`src/hooks/useNotificationListener.ts`), which acts only on `SIDECAR_CRASHED` |
| `orion://permission/request` | `PermissionRequest` | `permissionRequestId`, `toolId`, `toolName`, `toolKey`, `serverName`, `projectPath`, `accessMode`, `input`, `dangerLevel`, `dangerPatterns`, `resourceObligations` | Chat subscription |
| `orion://hook/event` | `HookError` | `hookName`, `success`, `errorCode`, `durationMs`, `stderr` | Chat subscription |
| `orion://subagent/start` | `SubagentStart` | `toolId`, `agentType`, `description`, `isBackground` | Chat subscription |
| `orion://subagent/complete` | `SubagentComplete` | `toolId`, `agentId`, `sessionId`, `result`, `isError`, `durationMs`, `cancelled` | Chat subscription |
| `orion://task/started` | `TaskStarted` | `taskId`, `toolUseId`, `description`, `taskType` | Chat subscription |
| `orion://task/progress` | `TaskProgress` | `taskId`, `toolUseId`, `description`, `totalTokens`, `toolUses`, `durationMs`, `lastToolName`, `summary` | Chat subscription |
| `orion://task/notification` | `TaskNotification` | `taskId`, `toolUseId`, `status`, `summary`, `outputFile`, `sessionId`, `totalTokens`, `toolUses`, `durationMs` | Chat subscription |
| `orion://session/rate-limited` | `RateLimited` | `status`, `resetsAt`, `rateLimitType`, `utilization` | Chat subscription |
| `orion://billing/balance-warning` | `BalanceWarning` | `level`, `message`, `balance`, `included` | Chat subscription |
| `orion://question/request` | `QuestionRequest` | `questionRequestId`, `questions` | Chat subscription |
| `orion://project/context-change` | `ProjectContextChange` | `projectPath`, `projectSlug`, `action` | Chat subscription |
| `orion://ccw/flow-update`, `orion://ccw/queue-update`, `orion://ccw/loop-update` | `OrionFlowUpdate`, `OrionQueueUpdate`, `OrionLoopUpdate` | The sidecar's `payload` object, with `conversationId` and `requestId` added | Chat subscription |
| `orion://delegation/complete` | `DelegationComplete` | Same merge of `payload` | Chat subscription |
| `orion://task/pipeline-update` | `TaskPipelineUpdate` | Same merge of `payload` | Chat subscription |
| `orion://task/para-progress` | `ParaTaskProgress` | Same merge of `payload` | Chat subscription |
| `orion://queue/update` | `QueueUpdate` | Same merge of `payload` | Chat subscription |
| `orion://cli/agent-message`, `orion://cli/thought`, `orion://cli/tool-call`, `orion://cli/tool-result`, `orion://cli/progress`, `orion://cli/metadata`, `orion://cli/stdout` | `OrionAgentMessage`, `OrionThought`, `OrionToolCall`, `OrionToolResult`, `OrionProgress`, `OrionMetadata`, `OrionStdout` | `tool`, `content`, `meta`, `timestamp`, `source`, `transactionId`, `subagentSessionId` | Chat subscription |
| `orion://cli/output` | `OrionCliOutput` | `tool`, `unit`, `source`, `transactionId`, `subagentSessionId` | Chat subscription |
| `orion://session/title-generated` | `TitleGenerated` | `title` | `useStreamingSession` (`src/hooks/useStreamingSession.ts`) |
| `orion://plugin/skills-discovered` | `PluginSkillsDiscovered` | `pluginSkills` | `useStreamingSession` |
| `orion://model/change` | `ModelChange` | `provider`, `modelId`, `modelName`, `previousProvider`, `previousModelId`, `source` | `useStreamingSession` |
| `orion://agent/bind-result` | `AgentBindResult` | `agentSlug`, `resolved`, `sourceLayer`, `reason` | `useStreamingSession` |
| `orion://para/sync` | `ParaSync` | `entityType`, `filePath`, `fileMtime` | `useParaSync` (`src/hooks/useParaSync.ts`) |
| `orion://task/changed` | `TaskDataChanged` | `action`, `taskId` | `useProjectTasks` (`src/hooks/useProjectTasks.ts`) |
| `orion://checkpoint/tracked` | `UserMessageTracked` | `userMessageId`, `timestamp` | `subscribeToCheckpointEvents` (`src/lib/ipc/checkpoint.ts`), started by `DatabaseProvider` |
| `orion://checkpoint/rewind-result` | `RewindResult` | `canRewind`, `error`, `filesChanged`, `insertions`, `deletions`, `dryRun` | `subscribeToCheckpointEvents` |
| `orion://notification` | `Notification` | `title`, `message`, `notificationType` | `useNotificationListener`, which shows a toast; it skips the toast only when there is an active session and `conversationId` differs from it |
| `context-summary-updated` | `ContextSummaryUpdated` | `summary`, `continuity` | `useNotificationListener` |
| `compact-boundary` | `CompactBoundary` | `preTokens`, `trigger` | `onCompactBoundary` (`src/lib/ipc/conversation.ts`), used by `src/lib/sdk/streaming-session/tauri-event-handlers.ts` |
| `compacting` | `Compacting` | none | `onCompacting` (`src/lib/ipc/conversation.ts`), same caller |
| `commands-discovered` | `CommandsDiscovered` | `commands` | None |
| `orion://agents/discovered` | `AgentsDiscovered` | `agents` | None |

Payload rules that differ from the table's default:

- `orion://permission/request`: the routed conversation id is authoritative. A `null` payload `conversationId` adopts it, an equal one confirms it, and a different one makes Rust drop the request without emitting. Rust also drops the request when `toolKey` is missing or malformed, or when `accessMode` is not `sandboxed` or `unrestricted`. Before emitting, Rust records the request in `AppState.pending_permissions`.
- `orion://session/complete`, `orion://session/error` and `orion://session/cancelled`: before emitting, Rust calls `clear_pending_permissions_for_owner` for the request. For an `Error` with `code` `PI_TOOL_SURFACE_MISMATCH` and a `diagnostic`, Rust also calls `crate::commands::audit::log_tool_surface_mismatch` before emitting.
- `orion://para/sync`: when the sidecar's `ParaSync` carries `error`, Rust logs it and emits nothing.
- `context-summary-updated`: `conversationId` is the value inside the sidecar event, not the routed conversation id.
- `orion://question/request`: the sidecar's own `conversationId` field is ignored; the routed id is sent.

### Channels emitted by `send_message` and by host loss

These are emitted on the conversation's window with `conversationId` and `requestId`, but they do not come from a sidecar event.

| Channel | Emitted by | Other payload keys | TS listener |
| --- | --- | --- | --- |
| `orion://message/start` | `send_message` (`src-tauri/src/commands/chat.rs`) | `messageId` (`msg_<uuid>`) | Chat subscription |
| `orion://project/path-invalidated` | `send_message` | `invalidPath`, `fallbackPath` | `useStreamingSession` |
| `orion://access-mode/reduced` | `send_message` | `requested`, `effective`, `reason` | `ModeControl` (`src/components/chat/ModeControl.tsx`, constant `ACCESS_MODE_REDUCED_EVENT`) |
| `orion://session/error` with `code: "SIDECAR_CRASHED"` | `stdout_reader_for_conversation` when the host's stdout ends while a request still holds the lease | `code`, `message`, `recoverable: false` | Chat subscription, `useNotificationListener` |
| `orion://session/error` with `code: "SIDECAR_KILLED"` | `SidecarHandle::emit_synthetic_terminal_notification` (`src-tauri/src/sidecar/registry/handle.rs`) when a kill takes the active query lease | `code`, `message`, `recoverable: false` | Chat subscription (`useNotificationListener` receives it and ignores it) |

A real terminal event and the kill path both have to take the query lease, and the EOF path emits `SIDECAR_CRASHED` only while a request still holds it, so one terminal event per request reaches the window. Neither synthetic error calls `clear_pending_permissions_for_owner`; only the three sidecar terminal arms in `route_event_to_window` do, so a permission request still open when the host dies or is killed stays in `AppState.pending_permissions` until a permission command removes it.

The five channels that `useStreamingSession` listens to directly (`TITLE_GENERATED`, `PLUGIN_SKILLS_DISCOVERED`, `MODEL_CHANGE`, `AGENT_BIND_RESULT`, `PROJECT_PATH_INVALIDATED`) are also in `CHAT_EVENT_NAMES`, so `subscribeToChatEvents` registers a listener for them too. `deliverEventToHandler` has no case for them, so that second listener does nothing.

## App-level channels

These payloads carry no routing key unless the table says so. A listener receives every emit.

### Re-emitted from sidecar events

All are handled in the first `match` of `route_event_to_window` and never reach the per-conversation path.

| Channel | `SidecarEvent` variant | Payload | Handle used | TS listener |
| --- | --- | --- | --- | --- |
| `orion://mcpOAuth/success` | `McpOAuthSuccess` | `{ server }` | `resolve_app_handle` | `subscribeOAuthEvents` (`src/lib/ipc/mcp.ts`) |
| `orion://mcpOAuth/error` | `McpOAuthError` without `id`; also `McpOAuthLaunchBrowser` when opening the browser fails (`code: "browser_launch_failed"`) | `{ server, code, message }` | `resolve_app_handle` | `subscribeOAuthEvents` |
| `orion://mcpOAuth/redirect` | `McpOAuthLaunchBrowser` (after Rust opens `auth_url` with the opener plugin), `McpOAuthRedirect` | `{ server }`; the auth URL is never sent | `resolve_app_handle` | `subscribeOAuthEvents` |
| `orion://codexOAuth/progress` | `CodexOAuthProgress` | `{ message }` | `resolve_app_handle` | `subscribeCodexOAuthEvents` (`src/lib/ipc/codex-oauth.ts`) |
| `orion://codexOAuth/complete` | `CodexOAuthComplete` | `{ success }` | `resolve_app_handle` | `subscribeCodexOAuthEvents` |
| `orion://codexOAuth/error` | `CodexOAuthError`; also `CodexOAuthLaunchBrowser` when opening the browser fails | `{ message, id }` (`{ message }` on browser failure) | `resolve_app_handle` | `subscribeCodexOAuthEvents` |
| `orion://codexOAuth/disconnected` | `CodexOAuthDisconnected` | `{ id, removed }` | `resolve_app_handle` | `subscribeCodexOAuthEvents` |
| `orion://anthropicOAuth/progress`, `/complete`, `/error`, `/disconnected` | `AnthropicOAuthProgress`, `AnthropicOAuthComplete`, `AnthropicOAuthError` (and `AnthropicOAuthLaunchBrowser` on browser failure), `AnthropicOAuthDisconnected` | Same shapes as the Codex channels | `resolve_app_handle` | `subscribeAnthropicOAuthEvents` (`src/lib/ipc/anthropic-oauth.ts`) |
| `orion://mcpToolsDiscovered` | `McpToolsDiscovered` | `{ server, tools }` | First sidecar window | `subscribeMcpToolsDiscovered` (`src/lib/ipc/mcp.ts`), used by `useTools` |
| `orion://agents/reloaded` | `AgentsReloaded` | `{ cause, scanned, inserted, replaced, deleted, total, errors, error }` | First sidecar window | `useAgents` (`src/hooks/useAgents.ts`) |
| `orion://agents/migrated` | `AgentMigrationComplete` | `{ cause, migrated, skipped, reason, backupDir, archiveDir, error }` | First sidecar window | None |
| `orion://credentials/byok-failure` | `ByokCredentialFailure` | `{ provider, reason }` | First sidecar window | `subscribeToByokCredentialFailure` (`src/lib/ipc/credentials.ts`), used by `ByokFailureBanner` |
| `orion://sessions/broadcast` | `SessionBroadcast` | `{ sessionId, conversationId, state, currentTool, at }` | First sidecar window | None |
| `orion://taskRun/created` | `TaskRunCreated` | `{ runId, taskId, agentId, createdAt, source }` | `resolve_app_handle` | `subscribeTaskRunEvents` (`src/lib/ipc/taskRuns.ts`) |
| `orion://taskRun/statusChanged` | `TaskRunStatusChanged` | `{ runId, status, previousStatus }` | `resolve_app_handle` | `subscribeTaskRunEvents` |
| `orion://taskRun/messageAppended` | `TaskRunMessageAppended`, batched | `{ runId, messages: [...] }` | Process-global handle | `subscribeTaskRunEvents` |

"First sidecar window" means Rust iterates the registry map and takes the `AppHandle` of the first conversation handle it finds with a window; the map is a `HashMap`, so which handle that is is unspecified. When no handle has a window, the event is dropped with no log line (except `orion://sessions/broadcast`, which logs the drop in verbose mode). `resolve_app_handle` prefers the handle that `start_task_run_message_flusher` stores at setup and only falls back to a sidecar window, so those channels work on the window-less `__system__` OAuth path.

`orion://taskRun/messageAppended` is not emitted per event. `enqueue_task_run_message` buffers messages per `runId`, and the flusher started by `start_task_run_message_flusher` (called from `run()` in `src-tauri/src/lib.rs`) drains the buffer every 50 ms (`TASK_RUN_FLUSH_MS`) and emits one event per run that has buffered messages. Task-run semantics are in [task-runs.md](task-runs.md).

### Emitted by Rust commands and services

| Channel | Emitted by | Payload | TS listener |
| --- | --- | --- | --- |
| `orion://credentials/sidecar-restarting` | Auth host transition in `src-tauri/src/commands/auth.rs` (`CREDENTIALS_SIDECAR_RESTARTING_EVENT`) | `{ generation }` | `subscribeToCredentialRestartEvents` (`src/lib/ipc/credentials.ts`), used by `StepConnectVerify` |
| `orion://credentials/sidecar-restarted` | Ready step of the auth host transition (`CREDENTIALS_SIDECAR_RESTARTED_EVENT`) | `{ generation }`; after forward recovery `{ generation, recoveredCommittedGeneration }`, plus `attemptId` and `requestedGeneration` when the attempt was correlated | `subscribeToCredentialRestartEvents`; `subscribeToAuthLifecycleRecoveryEvents`, used by `useAuth` |
| `orion://credentials/sidecar-recovery-required` | `schedule_auth_forward_recovery` when the one recovery attempt fails (`CREDENTIALS_SIDECAR_RECOVERY_REQUIRED_EVENT`) | `{ committedGeneration, degradation }`, plus `attemptId` and `requestedGeneration` when correlated; `degradation` is `AuthLifecycleDegradation` (`failedPhase`, `code`, `recoveryState`, `retryable`, `message`) | `subscribeToAuthLifecycleRecoveryEvents` |
| `orion://agents/reloaded` | `trigger_agents_reload` (`src-tauri/src/commands/agents.rs`), after agent CRUD | `{ cause: "crud", viaRust: true }` | `useAgents` |
| `orion://task/changed` | `create_task`, `update_task`, `complete_task`, `delete_task` (`src-tauri/src/commands/task.rs`) | `{ action, taskId }` with no `conversationId` | `useProjectTasks` |
| `skill-changed` | `create_user_skill`, `update_user_skill`, `delete_user_skill`, `write_user_skill_file`, `customize_builtin_skill`, `install_companion_skill` (`src-tauri/src/commands/skill.rs`) | `{ action, skill }` | `subscribeToSkillChangedEvents` (`src/lib/ipc/skills.ts`), started by `DatabaseProvider`; `SkillsTab` (`src/components/studio/SkillsTab.tsx`) |
| `cli-tool-install-progress` | `emit_progress` (`src-tauri/src/commands/cli_tools.rs`) during CLI tool installs | `ToolInstallProgress { slug, stage, percent, message }` | `cliToolStore` (`src/stores/cliToolStore.ts`) |
| `pty:data` | `pty_spawn` reader thread (`src-tauri/src/commands/pty.rs`) | `PtyDataPayload { id, data }` | `onPtyData` (`src/lib/terminal/pty-bridge.ts`), used by `useTerminal` and `useInlineTerminal` |
| `pty:exit` | `pty_spawn` reader thread, after the read hits EOF or an error | `PtyExitPayload { id, exitCode }`; `exitCode` is `0`, `1`, or `-1` when no exit status is available | `onPtyExit` (`src/lib/terminal/pty-bridge.ts`), used by `useTerminal`, `useInlineTerminal` and `inline-executor.ts` |
| `onboarding:state-changed` | `merge_onboarding_state_internal` (`src-tauri/src/commands/onboarding.rs`), reached from `merge_onboarding_state`, `persist_system_deps` and `persist_cli_tools` | The full onboarding state with keys converted to camelCase (`snake_to_camel_value`) | `subscribeToOnboardingState` (`src/lib/onboarding/state-events.ts`) is defined but has no caller |
| `orion://cron/update` | `CronServiceManager` (`src-tauri/src/sidecar/cron_service.rs`) | The cron host's JSON line unchanged (it carries its own `type`, for example `cronJobStarted`, `cronRunEvent`); or `{ type: "cronServiceRestarted", restartCount }` / `{ type: "cronServiceFailed", reason }` from the watchdog | `useCronEvents` (`src/hooks/useCronEvents.ts`), `cronRunEventsStore` (`src/stores/cronRunEventsStore.ts`) |
| `orion://bot/update` | `BotServiceManager` (`src-tauri/src/sidecar/bot_service.rs`) | The bot host's JSON line unchanged; or `{ type: "botServiceRestarted", restartCount }` / `{ type: "botServiceFailed", reason }` | `botStore` (`src/stores/botStore.ts`) |

The cron and bot readers do not forward every line. A line whose correlation request id matches a pending `send_command_and_wait` waiter resolves the waiter instead. The cron reader also keeps `invokeMemoryRequest` and `embeddingBackfillNeeded` in Rust. Unknown tags are logged and skipped. The bot host is covered in [bot-service.md](bot-service.md); cron routing in [cron-engine-routing.md](cron-engine-routing.md).

`src/lib/ipc/request-registry.ts` also listens to `tauri://close-requested`. That is a Tauri built-in window event; no Orion Rust code emits it.

## Channels with only one side

| Channel | Side present | Detail |
| --- | --- | --- |
| `commands-discovered` | Emitter only | No `listen` call in `src/` uses this name. |
| `orion://agents/discovered` | Emitter only | No listener in `src/`. |
| `orion://agents/migrated` | Emitter only | No listener in `src/`. |
| `orion://sessions/broadcast` | Emitter only | No listener in `src/`. |
| `onboarding:state-changed` | Emitter, plus a listener wrapper nobody calls | `subscribeToOnboardingState` has no caller in `src/`. |
| `orion://taskComment/created` | Listener only | `subscribeCommentEvents` (`src/lib/ipc/taskComments.ts`); no Rust emit, and no caller outside its module. |
| `orion://mention/created` | Listener only | `subscribeMentionEvents` (`src/lib/ipc/mentions.ts`); no Rust emit, and no caller outside its module. |
| `orion://autopilotRun/proposed`, `/accepted`, `/dismissed` | Listener only | `subscribeAutopilotEvents` (`src/lib/ipc/autopilots.ts`); no Rust emit, and no caller outside its module. The sidecar's `AutopilotFired`, `AutopilotProposalAccepted` and `AutopilotProposalDismissed` events are routed by id to the waiting command in `route_event_to_window`, not emitted. |

Re-check this table with:

```bash
rg -n "commands-discovered|agents/discovered|agents/migrated|sessions/broadcast|taskComment/created|mention/created|autopilotRun/" src src-tauri/src
rg -n "subscribeToOnboardingState|subscribeCommentEvents|subscribeMentionEvents|subscribeAutopilotEvents" src
```

## The legacy manager path

`SidecarManager` (`src-tauri/src/sidecar/manager.rs`) has its own `match` over `SidecarEvent` that emits the same channel names. It emits only for a request found in its `active_requests` map, and only `register_request` inserts into that map. `rg -n "\bregister_request\(" src-tauri/src` matches only the definition, so none of the manager's emits fire today. The registry path in `routing.rs` is the live one. `orion://permission/request` is emitted only by `routing.rs`.

## Failure behaviour

- **Name mismatch.** Rust and TypeScript spell each channel name separately; no constant is shared. A typo on either side means the listener never fires, and nothing logs it.
- **Emit errors.** Many emit sites discard the result (`let _ =`). The per-conversation path logs `Failed to emit event`; the app-level arms in `routing.rs` log `<variant> emit failed`. These sites turn an emit failure into a command error: `send_message` for `orion://message/start` (after releasing the query lease), every `skill-changed` emit in `skill.rs` (the emit runs after the skill files are written, so the command returns an error for a change that is already on disk), and the `orion://credentials/sidecar-restarting` and `sidecar-restarted` emits in the auth host transition in `auth.rs`.
- **Bad line on a cron or bot host.** The cron and bot readers validate each line with `HostRuntimeLifetimeValidator`. A malformed line ends that host generation (`handle_runtime_lifetime_violation`); a well-formed line with an unknown `type` is logged as `unknown_event_ignored` and skipped.
- **No window.** Per-conversation events for a handle with no window are logged and dropped. "First sidecar window" broadcasts are dropped when no conversation handle has a window. Cron and bot events are dropped when the `main` webview window did not exist at setup.
- **No handler.** In the webview, `routeEventToHandlers` drops a chat event whose `conversationId` has no registered handlers and logs `EVENT DROPPED`.
- **Stale terminal.** A terminal event whose request does not own the query lease is dropped, so a UI waiting on that request sees only the first terminal event.
- **Missing key.** `json!` bodies are not checked by the compiler. A field the sidecar sends but the `json!` body omits never reaches the webview.

## Changing a channel safely

1. For a new sidecar-derived chat channel, follow the six-site checklist under **Add IPC Event Type** in [AGENTS.md](../../AGENTS.md) and [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md). In `routing.rs`, add the variant to the request-id `match` and an emit arm in `route_event_to_window`, and include `conversationId` and `requestId` in the `json!` body.
2. In `src/lib/ipc/chat-subscription.ts`, add the name to `CHAT_EVENT_NAMES` and a case to `deliverEventToHandler`. A name without a case is listened to and then ignored.
3. For an app-level channel, use `resolve_app_handle` when the event must arrive with no conversation window (OAuth, task runs). The "first sidecar window" pattern drops the event when no conversation has a window.
4. `manager.rs` matches every `SidecarEvent` variant, so a new variant needs an arm there to compile, even though those emits do not fire.
5. Before you remove a channel, search both trees for the literal and for any constant that holds it (`rg -n "<name>" src src-tauri/src`), then re-run the one-sided check above.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/src/sidecar/registry/routing.rs` | `stdout_reader_for_conversation`, `route_event_to_window`, every sidecar-to-webview emit, the task-run batcher, `resolve_app_handle` |
| `src-tauri/src/sidecar/registry/handle.rs` | `emit_synthetic_terminal_notification` (`SIDECAR_KILLED`) |
| `src-tauri/src/commands/chat.rs` | `send_message` emits `orion://message/start`, `orion://project/path-invalidated`, `orion://access-mode/reduced` |
| `src-tauri/src/commands/auth.rs` | `orion://credentials/sidecar-*` constants and payload builders |
| `src-tauri/src/commands/agents.rs`, `task.rs`, `skill.rs`, `cli_tools.rs`, `pty.rs`, `onboarding.rs` | Command-side emits |
| `src-tauri/src/sidecar/cron_service.rs`, `bot_service.rs` | `orion://cron/update`, `orion://bot/update` |
| `src-tauri/src/sidecar/manager.rs` | Legacy emit path (inactive) |
| `src-tauri/src/sidecar/events.rs` | `SidecarEvent`, the source of each re-emitted event |
| `src/lib/ipc/chat-subscription.ts` | `CHAT_EVENT_NAMES`, `subscribeToChatEvents`, `routeEventToHandlers`, `deliverEventToHandler` |
| `src/lib/ipc/chat-types.ts` | TS payload types for the chat channels |
| `src/hooks/useStreamingSession.ts` | Direct listeners for title, plugin skills, model change, agent bind and path invalidation |
| `src/hooks/useNotificationListener.ts` | `orion://notification`, `context-summary-updated`, `SIDECAR_CRASHED` reset |
| `src/lib/ipc/*.ts` (`mcp`, `codex-oauth`, `anthropic-oauth`, `credentials`, `taskRuns`, `checkpoint`, `skills`, `conversation`) | Subscribe wrappers for the app-level channels |

## Related docs

- [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md): `SidecarEvent` casing and the add-an-event checklist
- [sidecar-command-reference.md](sidecar-command-reference.md): Rust-to-Node stdin commands
- [sidecar-overview.md](sidecar-overview.md): the query lifecycle that produces the chat events
- [rust-sidecar-layer.md](rust-sidecar-layer.md): registry, handles, query leases and the cron watchdog
- [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md): what the webview does with the chat events
- [session-id-management.md](session-id-management.md): `conversationId`, `requestId` and `messageId`
- [task-runs.md](task-runs.md): task-run channels
- [credentials-and-auth.md](credentials-and-auth.md): the auth host transition behind `orion://credentials/sidecar-*`
