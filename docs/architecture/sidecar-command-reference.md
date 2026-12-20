> Last verified against code: **2026-11-11**.

# Sidecar inbound command reference

This doc lists every command Rust writes to a Node sidecar host on stdin: the `type` string, the Rust sender, the payload, the Node handler, the reply, and whether the command goes to one host or to all of them. Read it before you add, rename or remove a command, or when a Tauri command "succeeds" but nothing happens in Node. Events flowing the other way (Node stdout to Rust) are covered in [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md); the `orion://` channels Rust re-emits to the webview are in [ipc-event-reference.md](ipc-event-reference.md). The `hello`/`ready` birth pair and the `activate` gate are in [host-protocol.md](host-protocol.md). Process hosting on the Rust side is in [rust-sidecar-layer.md](rust-sidecar-layer.md); the query lifecycle once `query` arrives is in [sidecar-overview.md](sidecar-overview.md).

Paths below are repo-relative. Node paths under `src-tauri/sidecar/` are written from that folder when the context is clear (for example `query/handler.mjs`).

## Hosts and their stdin readers

Three Node host programs read commands. Each reads stdin with `readline` and parses every non-empty line as one JSON object whose `type` field selects the handler.

| Host | Entry and dispatcher | Rust writer | Ordering | Bad input |
| --- | --- | --- | --- | --- |
| Chat host, one process per conversation id (including the window-less `__system__` id) | `processCommand` in `src-tauri/sidecar/sdk-runner.mjs` | `SidecarRegistry` (`src-tauri/src/sidecar/registry/mod.rs`) and, for one command, the legacy `SidecarManager` (`src-tauri/src/sidecar/manager.rs`) | The `line` handler calls `processCommand(line)` without awaiting it, so commands run concurrently | One `try`/`catch` wraps the whole dispatcher, so a JSON parse error and any exception an arm throws are both logged as `Error parsing command: <message>`; an unknown `type` is logged (`Unknown command type`). No event is emitted and the host keeps running |
| Cron host (singleton) | `main` in `src-tauri/sidecar/cron/cron-service.mjs` → `createCronCommandIngress` → host controller `handleCommand` → activation gate → `CronService.processCommand` | `CronServiceManager` (`src-tauri/src/sidecar/cron_service.rs`) | Serialized through one promise chain, except `cancelJob` and `invokeMemoryResult`, which bypass the chain once the host is activated (`OUT_OF_BAND_CRON_COMMANDS`) | Malformed JSON shuts the host down with exit code 1. An unknown `type` returns an `error` event (`unknown command type: <type>`) |
| Bot host (singleton) | `main` in `src-tauri/sidecar/bot/bot-service.mjs` → host controller `handleCommand` → activation gate → `processCommand` | `BotServiceManager` (`src-tauri/src/sidecar/bot_service.rs`) | Serialized through one promise chain | Malformed JSON shuts the host down with exit code 1. An unknown `type` is logged and answered with an `error` event (`Unknown command: <type>`) |

The cron and bot hosts sit behind the activation gate (`protocol/host-activation-gate.mjs`); the chat host does not import it. On a gated host any command other than `activate` or `shutdown` that arrives before activation fails with `COMMAND_BEFORE_ACTIVATION`, which is terminal: the host shuts down with exit code 1. `shutdown` must be exactly `{"type":"shutdown"}`; any extra key fails with `SHUTDOWN_COMMAND_MALFORMED`. The gate's full contract is in [host-protocol.md](host-protocol.md).

## How Rust writes a command

Chat-host commands are values of `SidecarCommand` in `src-tauri/src/sidecar/types.rs`, serialized with `serde_json::to_string`, except the two broadcast types `mcp_oauth_reset` and `agents_reload`, which are raw JSON lines built with `json!` (see Broadcast resets). Cron and bot commands are always raw `serde_json::Value` objects.

| Transport | Defined in | Target | Spawns a host? | Reply handling |
| --- | --- | --- | --- | --- |
| `SidecarRegistry::send_command(conversation_id, cmd)` | `registry/mod.rs` | One conversation's host | No. Fails with `No live sidecar for conversation: <id>` | None. Fire and forget |
| `SidecarRegistry::send_command_with_response` / `send_control_and_wait` | `registry/mod.rs`, `ControlTransport` in `registry/handle.rs` | One conversation's host | Yes, `get_or_spawn` first | Registers a waiter keyed by the command's id and waits up to the caller's timeout. `routing.rs` hands the matching event to `SidecarHandle::route_response` and does not emit it to a window |
| `SidecarRegistry::send_control_and_wait_attested` | `registry/mod.rs` | One conversation's host | Yes | As above, plus the response is bound to the exact process generation |
| `SidecarRegistry::reserve_query_command` | `registry/mod.rs` | The host holding the query lease | No | Reserves channel capacity so the `query` line keeps FIFO order with later commands to the same host |
| `SidecarRegistry::broadcast_command(cmd)` / `broadcast_ipc(line)` | `registry/mod.rs` | Every registry host that still has a command channel | No | None. A send failure to one host is logged and skipped. With no live host the command goes nowhere |
| `SidecarManager::send_command(cmd)` | `manager.rs` | The legacy single host | No | None. `try_send`, so a full channel is an error |
| `CronServiceManager::send_command(value)` / `BotServiceManager::send_command(value)` | `cron_service.rs`, `bot_service.rs` | The singleton | No. Fails with `Cron service not running` / `Bot service not running` | None. `try_send`. Both managers also define `send_command_and_wait`, which injects a `requestId`; neither has a production caller (`rg -n "send_command_and_wait\(" src-tauri/src`) |

Idle-or-system targeting: several control commands pick their host with `get_idle_chat_sidecar_id()` and fall back to `__system__` when no idle chat host exists (`oauth_sidecar_id` in `commands/mcp_oauth.rs`, `plugin_sidecar_id` in `commands/plugins.rs`, `codex_sidecar_id` in `commands/codex_oauth.rs`, and the same pattern in `commands/anthropic_oauth.rs`). `generate_task_prompt` falls back to the id `__task__` instead. Autopilot controls always use `__system__` (`AUTOPILOT_CONTROL_SIDECAR_ID` in `commands/autopilots.rs`) and wait for `await_ready` first.

## Serialization rule: tags versus fields

`SidecarCommand` is declared `#[serde(tag = "type", rename_all = "snake_case")]`. `rename_all` on an enum renames the variant tags only. So:

- Variants without an explicit rename get a snake_case tag: `query`, `interrupt`, `cancel`, `stop_task`, `rewind`, `feedback`, `ping`.
- Every other variant carries an explicit `#[serde(rename = "...")]`, and those are mixed: camelCase (`permissionResponse`, `invokeMemoryResult`, `canvasBridgeToolCall`, ...) and snake_case (`plugin_install`, `mcp_oauth_start_flow`, `agents_reload`, ...).
- Field names are the Rust field names unless a field has its own `rename`. `query` therefore sends `content_blocks` in snake_case (and `query/handler.mjs` reads `command.content_blocks`), while the nested `options` object is `QueryOptions`, which is `rename_all = "camelCase"`.

Node destructures fields by name and never validates the shape. A field name that does not match is read as `undefined` with no error. `stop_task` is the live example: Rust renames `task_id` to `taskId`, and the handler reads `task_id`.

Regenerate the typed vocabulary (tags and variants) from the enum:

```bash
sed -n '/^pub enum SidecarCommand/,/^}/p' src-tauri/src/sidecar/types.rs | rg '^    (#\[serde\(rename = "|[A-Z])'
```

## Chat host commands

Regenerate the dispatcher's list of arms:

```bash
rg -n '^      case "' src-tauri/sidecar/sdk-runner.mjs
```

Find every typed construction site (test modules included; check the line against the file's `#[cfg(test)]` boundary):

```bash
rg -n 'SidecarCommand::[A-Za-z]+' src-tauri/src
```

In the tables, "Wait" is the timeout the Rust caller passes to the response transport.

### Query lifecycle and feedback

| `type` | Rust sender | Transport | Payload | Node handler | Reply |
| --- | --- | --- | --- | --- | --- |
| `query` | `send_message` (`commands/chat.rs`) | Reserved query permit on the leased host | `id`, `prompt?`, `content_blocks?`, `options` (`QueryOptions`) | `dispatchQueryCommand` (`query/query-profile-authority-ingress.mjs`) → `handleQuery` (`query/handler.mjs`) | The streaming events of the run. A failure to bind the active-database or profile authority emits `error` with the query `id` and `recoverable: false`, and the query does not start. If `handleQuery` rejects, `dispatchQueryCommand` emits `error` only for the background-run-policy code (`BACKGROUND_RUN_POLICY_UNAVAILABLE_CODE`); any other rejection is only logged (`Unhandled query error`) |
| `interrupt` | `SidecarRegistry::cancel_query` (`registry/mod.rs`), reached from `chat_cancel` (`commands/chat.rs`) through `cancel_owned_query` | Reserved permit on the owning host. Not sent when the query was still pending and is suppressed instead | `id` | `handleInterrupt` (`query/interrupts.mjs`) | None directly. Cancels the query's pending permission prompts, then calls `interrupt()` on the active query |
| `rewind` | `chat_rewind` (`commands/chat.rs`); returns an error first if the conversation has no host | `send_command` | `id`, `userMessageId`, `dryRun` | `handleRewind` (`query/interrupts.mjs`) | `rewindResult`, or `error` code `1001` when there is no active query, the query has no `rewindFiles`, or `rewindFiles` throws |
| `stop_task` | `stop_background_task` (`commands/chat.rs`) | `send_command` | `id`, `taskId` | Inline arm in `processCommand` | None. The arm reads `task_id` and imports `cancelTask` from `query/active-queries.mjs`, which does not export it, so the arm logs `cancelTask not available` and returns |
| `cancel` | No sender (`#[allow(dead_code)]` on the variant) | — | `id` | `handleCancel` (`query/interrupts.mjs`) | `cancelled` when the query has `close()` |
| `ping` | `chat_ready` (`commands/chat.rs`) through the legacy `SidecarManager` | `SidecarManager::send_command` | none | Inline | `pong` |
| `feedback` | `send_feedback` (`commands/chat.rs`); rejects a rating outside 0.0 to 1.0 and returns `Ok` without sending when the conversation has no host | `send_command` | `traceId`, `rating`, `comment?`, `conversationId?` | `handleFeedback` (`observability/feedback.mjs`) with the Langfuse client | `feedbackCreated`, or `feedbackError` when Langfuse is disabled, `traceId` is missing or the call fails. `routing.rs` only logs both; neither reaches a window |
| `addToDataset` | `add_to_dataset` (`commands/chat.rs`) | `send_command` | `datasetName`, `input`, `expectedOutput?`, `metadata?`, `traceId?` | `handleAddToDataset` (`observability/dataset.mjs`) | `datasetItemCreated`, or `datasetError`. `SidecarEvent` has no variant for either, so Rust drops them (see Reply routing) |

### Permissions, questions and memory results

| `type` | Rust sender | Transport (Wait) | Payload | Node handler | Reply |
| --- | --- | --- | --- | --- | --- |
| `permissionResponse` | `respond_to_permission` (`commands/permission.rs`), for a one-time decision | `send_command` | `requestId`, `allowed`, `message` | `handlePermissionResponse` (`permissions/index.mjs`) | None |
| `permissionPrepare` | `respond_to_permission` (`commands/permission.rs`), for a durable grant; path grants go through its private helper `respond_with_path_grants` | Response (2 s) | `requestId`, `id` | `preparePermissionResponse` | `permissionPrepared` `{ id, accepted, prepareToken }` |
| `permissionCommit` | Same callers, after the staged rule is activated | Response (2 s) | `requestId`, `allowed`, `message`, `id`, `prepareToken` | `handlePermissionResponse` | `permissionPrepared` `{ id, accepted }` |
| `permissionAbort` | `abort_prepared_permission` (`commands/permission.rs`), a private helper reached from `respond_to_permission` when a durable attempt is abandoned after a successful prepare | Response (2 s) | `requestId`, `id`, `prepareToken` | `abortPermissionResponse` | `permissionPrepared` `{ id, accepted }` |
| `accessPolicyDiagnostics` | `get_access_policy_diagnostics` (`commands/audit.rs`) | Response (2 s) | `id` | `getAccessPolicyDiagnostics` (`observability/access-policy-diagnostics.mjs`) | `accessPolicyDiagnostics` `{ id, diagnostics }` |
| `questionResponse` | `respond_to_question` (`commands/question.rs`) | `send_command` | `requestId`, `answers` (map of question text to label) | `handleQuestionResponse` (`permissions/index.mjs`) | None |
| `invokeMemoryResult` | The `InvokeMemoryRequest` arm of the stdout reader in `registry/routing.rs` | Written on the originating host's own stdin sender, not through the registry map | `id`, `result?`, `error?` | `handleInvokeMemoryResult` (`query/handler.mjs`) | None. This command is itself the reply to an `invokeMemoryRequest` event; when the Rust memory call exceeds 8 s it is sent with `error` set to a timeout message |
| `canvasBridgeToolCall` | `canvas_bridge_tool_call` (`commands/canvas_bridge.rs`) | Response (300 s) | `id`, `tool`, `args`, `sessionId`, `conversationId` | `handleCanvasBridgeToolCall` (`canvas/canvas-bridge-tool-call.mjs`) | `canvasBridgeToolResult` `{ id, ok, ... }` |

The durable-grant sequence, the staged rules and what each `accepted` value means belong to [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md).

### Control plane: OAuth, MCP and task prompts

| `type` | Rust sender | Transport (Wait) | Payload | Node handler | Reply |
| --- | --- | --- | --- | --- | --- |
| `mcp_oauth_start_flow` | `start_oauth_flow` (`commands/mcp_oauth.rs`), after `get_or_spawn` and `await_ready` (30 s) | Response (45 s) | `id`, `server_name` | Inline; `oauthSingleton.startFlow` | `mcpOAuthFlowStarted` `{ id, server, status }` or `mcpOAuthError` code `start_flow_failed` |
| `mcp_oauth_disconnect` | `disconnect_mcp_oauth` (`commands/mcp_oauth.rs`), after `get_or_spawn` and `await_ready` (30 s); Rust always sends `revoke`, defaulting it to `true` | Response (45 s) | `id`, `server_name`, `revoke?` | Inline; optional `revokeTokens`, then `unregisterServer` | `mcpOAuthDisconnected` or `mcpOAuthError` code `disconnect_failed` |
| `mcp_oauth_list_status` | `list_oauth_status` (`commands/mcp_oauth.rs`). With no idle chat host and no live `__system__` host, Rust answers from tokens on disk and sends nothing | Response (10 s) | `id` | Inline; `collectOAuthStatuses` | `mcpOAuthStatusList` `{ id, statuses }` or `mcpOAuthError` |
| `mcp_oauth_get_status` | `get_oauth_status_for_server` (`commands/mcp_oauth.rs`), same disk fallback | Response (10 s) | `id`, `server_name` | Inline | `mcpOAuthStatus` `{ id, status }` or `mcpOAuthError` |
| `list_mcp_server_tools` | `list_mcp_server_tools` (`commands/mcp.rs`) | Response (30 s) | `id`, `server_name` | Inline; short-lived `ExternalMcpManager` that reuses the OAuth singleton | `mcpServerToolsList` `{ id, server, tools }` or `mcpOAuthError` code `list_tools_failed` |
| `codex_oauth_login` | `codex_oauth_login` (`commands/codex_oauth.rs`). All three Codex senders go through `forward_fire_and_forget`: `get_or_spawn`, `await_ready` (30 s), then `send_command` | `send_command` | none | `startCodexLogin` (`engine/codex-oauth.mjs`), not awaited | `codexOAuth*` events, which go to windows |
| `codex_oauth_cancel` | `codex_oauth_cancel` | `send_command` | none | `cancelCodexLogin` | None |
| `codex_oauth_disconnect` | `codex_oauth_disconnect` | `send_command` | `id` | `disconnectCodex` | `codexOAuthDisconnected` `{ id, removed }` or `codexOAuthError` |
| `anthropic_oauth_login` | `anthropic_oauth_login` (`commands/anthropic_oauth.rs`). All three Anthropic senders use the same `forward_fire_and_forget` sequence | `send_command` | none | `startAnthropicLogin` (`engine/anthropic-oauth.mjs`), not awaited | `anthropicOAuth*` events |
| `anthropic_oauth_cancel` | `anthropic_oauth_cancel` | `send_command` | none | `cancelAnthropicLogin` | None |
| `anthropic_oauth_disconnect` | `anthropic_oauth_disconnect` | `send_command` | `id` | `disconnectAnthropic` | `anthropicOAuthDisconnected` `{ id, removed }` or `anthropicOAuthError` |
| `generateTaskPrompt` | `generate_task_prompt` (`commands/task.rs`) | Response (45 s) | `id`, `task`, `claudeMd?` | `generateTaskPrompt` (`query/task-prompt-generator.mjs`) | `taskPromptGenerated` `{ id, prompt }`. On failure the arm still replies, with a fallback prompt built from the task title |
| `prepareSessionLineage` | `fork_session` and `merge_sessions` (`commands/session_lineage.rs`), sent to the first source conversation's host | Attested response, bounded by the lineage deadline | `id`, `executionOwnerConversationId`, `operationId`, `mode`, `sources`, `targetConversationId`, `targetCwd`, `transcript` | `preparePiLineageEvent` (`sessions/pi-lineage-bridge.mjs`) | `sessionLineagePrepared`. `routing.rs` routes it only when its conversation and process generation match the reading host |

The OAuth singleton these arms call is described in [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md). The canvas bridge round trip is in [canvas-bridge.md](canvas-bridge.md).

### Plugins

All plugin commands go to `plugin_sidecar_id` (idle chat host, else `__system__`) through the response transport. Every arm replies with `pluginResult` `{ id, success, ... }`; on failure it carries `error`. Where the table lists an agents reconcile (`runAgentsReconcile` with cause `plugin_change`), the arm emits `pluginResult` first and runs the reconcile afterwards, so the Rust caller returns before the plugin's agents are indexed.

| `type` | Rust sender (`commands/plugins.rs`) | Wait | Payload | Node call | Extra effect |
| --- | --- | --- | --- | --- | --- |
| `plugin_install` | `plugin_install_local` | 60 s | `id`, `sourcePath`, `scope?`, `allowUnverifiedSource?` | `installPlugin` (`plugins/plugin-registry.mjs`); rejected unless `allowUnverifiedSource` is true | Agents reconcile, cause `plugin_change` |
| `plugin_install_github` | `plugin_install_github` | 120 s | `id`, `repo`, `gitRef?`, `scope?`, `allowUnverifiedSource?` | `installFromGithub`; same opt-in rule | Agents reconcile |
| `plugin_install_marketplace` | `plugin_install_marketplace` | 120 s | `id`, `marketplace`, `pluginDirName` | `syncMarketplace` then `installFromMarketplace` | Agents reconcile |
| `plugin_list_marketplace` | `plugin_list_marketplace` | 120 s | `id`, `marketplace` | `syncMarketplaceIfStale` then `listMarketplacePlugins`; a sync failure is reported as `syncError` and the listing still returns | None |
| `plugin_uninstall` | `plugin_uninstall` | 30 s | `id`, `name` | `uninstallPlugin` | Agents reconcile. After a successful reply, Rust also calls `revoke_plugin_clis` (`commands/cli_tools.rs`) |
| `plugin_update` | `plugin_update` | 60 s | `id`, `name`, `confirmAdvance?` | `updatePlugin` | Agents reconcile |
| `plugin_verify` | `plugin_verify_integrity` | 30 s | `id`, `name` | `verifyIntegrity` | None |
| `plugin_toggle` | `plugin_toggle` | 15 s | `id`, `name`, `enabled` | `setPluginEnabled` | Agents reconcile |

### Tasks, comments and autopilots

| `type` | Rust sender | Transport (Wait) | Payload | Node handler | Reply |
| --- | --- | --- | --- | --- | --- |
| `fireAutopilot` | `fire_autopilot_now` (`commands/autopilots.rs`); `source` is always `manual` | Response to `__system__` (10 s, after a 30 s ready wait) | `id`, `autopilotId`, `source` | `fireAutopilot` (`autopilot/runner.mjs`) | `autopilotFired` `{ id, success, autopilotRunId?, status?, error? }` |
| `acceptAutopilotProposal` | `accept_autopilot_proposal` | Same | `id`, `autopilotRunId` | `acceptProposal` | `autopilotProposalAccepted` `{ id, success, taskId?, taskRunId? }` |
| `dismissAutopilotProposal` | `dismiss_autopilot_proposal` | Same | `id`, `autopilotRunId`, `reason?` | `dismissProposal` | `autopilotProposalDismissed` `{ id, success }` |
| `cancelTaskRun` | `cancel_task_run` (`commands/task_runs.rs`) | `broadcast_command` | `runId` | `updateStatus(runId, "cancelled")` (`tasks/runs.mjs`), then `cancelAutopilotDispatch(runId)` (`autopilot/dispatcher.mjs`) | None. Hosts that do not own the run log the error and continue. The Tauri command returns `Ok` even when no host is live |
| `createTaskComment` | `create_task_comment` (`commands/task_comments.rs`); rejects an `authorType` other than `user`, `agent`, `system` and a `kind` other than `comment`, `status_change`, `run_summary`, `system` before sending | `broadcast_command` | `taskId`, `authorType`, `authorId?`, `bodyMd`, `kind?`, `taskRunId?` (no `id`) | `createComment` (`tasks/comments.mjs`), which generates a fresh comment id per call | `taskCommentCreated` `{ id: null, commentId, taskId }` (or `{ id: null, error }`); `SidecarEvent` has no variant for it, so Rust drops it. Every live host that receives the broadcast inserts its own comment row; with no live host nothing is written and the Tauri command still returns `Ok` |
| `cancelAutopilotDispatch` | No sender | — | `runId`, `id?` | `cancelAutopilotDispatch` | `autopilotDispatchCancelled` `{ id, runId, aborted }` (no `SidecarEvent` variant) |

Task-run and autopilot state is covered in [task-runs.md](task-runs.md).

### Broadcast resets

These two command types are written as raw JSON with `json!` and sent through `broadcast_ipc`, so they reach only the registry hosts that are live at that moment. The typed `McpOauthReset` and `AgentsReload` variants exist in `types.rs` but no production code constructs them.

| `type` | Rust sender | Payload | Node handler | Reply |
| --- | --- | --- | --- | --- |
| `mcp_oauth_reset` | `trigger_mcp_oauth_reset_for_auth` (`commands/auth.rs`), called from `set_firebase_auth` and `clear_firebase_auth` | `new_vault_root` (null when signed out) | Inline; `oauthSingleton.reset` | `mcpOAuthReset` or `mcpOAuthError` code `reset_failed` |
| `agents_reload` | `trigger_agents_reload_for_auth` (`commands/auth.rs`, same two callers); `trigger_agents_reload` (`commands/agents.rs`, called by `create_agent`, `update_agent`, `archive_agent`, `delete_agent`); `set_active_vault` (`commands/vault.rs`) | `new_vault_root`; `new_db_path` only from `set_active_vault` | Inline: `runAgentsRuntimeMigration`, `runAgentsReconcile` (adopts `new_db_path` as `ORION_DB_PATH` when it differs), `runMcpIndexReconcile`, `runManifestMigration`, `detectStatusDrift` | `agentsReloaded`, and `agentMigrationComplete` when the migration moved something or failed |

`trigger_agents_reload` in `commands/agents.rs` also emits `orion://agents/reloaded` to the windows directly, so the UI refreshes even when no host receives the broadcast.

Regenerate the raw broadcast sites:

```bash
rg -n 'broadcast_ipc\(' src-tauri/src
```

### Handled in Node, never sent by Rust

| `type` | Node handler | Status in code |
| --- | --- | --- |
| `credentials_apply` | `applyCredentialHotswap` (`engine/pi-model-registry.mjs`), also handled by the cron host; the bot host's spelling is `credentialsApply` | No Rust sender and no `SidecarCommand` variant. `src-tauri/tests/credential_hotswap_disabled.rs` asserts the producer is absent from `commands/auth.rs`, `commands/credentials.rs` and `commands/openrouter_oauth.rs`. Credential changes restart the hosts instead; see [credentials-and-auth.md](credentials-and-auth.md) |
| `cleanup_conversation` | `cleanupConversation` (`cleanup-conversation.mjs`) | No sender and no variant. Conversation files are removed in Rust by `cleanup_conversation_files` (`commands/conversation/crud.rs`); see [conversation-storage.md](conversation-storage.md) |
| `archivePiProjectSwitch` | `preparePiProjectSwitchArchivedEvent` (`engine/pi-project-switch-control.mjs`) | The variant exists, but only test modules construct it. `run_project_switch_core` (`commands/conversation/project_switch.rs`) does not dispatch it |
| `cancel`, `cancelAutopilotDispatch` | See the tables above | Variants exist, no production constructor |

`SidecarCommand::PermissionResponse` is also built by `IncomingHandler` in `src-tauri/src/sync/incoming/mod.rs` for mobile permission replies, but nothing outside `src-tauri/src/sync/incoming/` uses `IncomingHandler`, so that command never reaches a host. The same handler rejects mobile `user_message` input with `PolicyAuthorityUnavailable` instead of building a `query`.

## Cron host commands

Regenerate: `rg -n '^      case "' src-tauri/sidecar/cron/cron-service.mjs`. Rust-side senders: `rg -n '"type": "' src-tauri/src/commands/cron.rs src-tauri/src/sidecar/cron_service.rs` (both files also contain test modules).

| `type` | Rust sender | Payload | Node behaviour | Reply |
| --- | --- | --- | --- | --- |
| `activate` | `HostActivationRequest::command_json` (`sidecar/host_protocol.rs`), sent by `CronServiceManager` during start | `requestId`, `processGeneration` | Activation gate | `ack` `{ command: "activate", requestId, ok, processGeneration }` |
| `sync` | `cron_add_job`, `cron_update_job`, `cron_remove_job` (`commands/cron.rs`), after the DB write. A send failure (host not running, full channel) is logged as `[cron] sync command failed` and the Tauri command still returns `Ok` | `action` (`create`, `update`, `delete`), `jobId` | For `create`/`update`, computes `next_run_at` when the row has none and is not a trigger job; then re-arms the timer | None |
| `runNow` | `cron_run_now` (`commands/cron.rs`) | `jobId` | Runs the job now, unless it is already running or the concurrency cap is reached | `error` on refusal or unknown job; otherwise the run's own events |
| `cancelJob` | `cron_cancel_run` (`commands/cron.rs`) | `jobId` | Aborts the latest running run of the job and marks it `error` / `Cancelled by user` | `ack` `{ command: "cancelJob" }` or `error` |
| `invokeMemoryResult` | The `InvokeMemoryRequest` arm of the cron stdout reader (`cron_service.rs`), which calls `SidecarRegistry::handle_memory_invoke`. Unlike the chat path, the cron path sets no Rust-side timeout | `id`, `result`, `error` | `_invokeBridge.handleResult` | None |
| `shutdown` | `try_send_graceful_shutdown` (`cron_service.rs`) | none | `main` routes it to the activation gate, whose shutdown callback cleans up the runtime; it never reaches the ingress chain | None; the process exits |
| `memoryReindex` | `send_memory_reindex` (`cron_service.rs`), called only by the Tauri command `memory_trigger_reindex` | none | No arm | `error` `unknown command type: memoryReindex` |
| `credentials_apply` | None | — | `applyCredentialHotswap` | `ack` |

How cron jobs run once dispatched is in [cron-engine-routing.md](cron-engine-routing.md).

## Bot host commands

Regenerate: `rg -n "^    case '[a-zA-Z]+': \{" src-tauri/sidecar/bot/bot-service.mjs`. The full table (senders, events, the absent `configure` command) is in [bot-service.md](bot-service.md). In short: `activate` (gate), `confirmPairing` and `revokePairing` and `getPairings` (sent by `bot_confirm_pairing`, `bot_revoke_pairing`, `bot_get_pairings` in `commands/bot.rs`), `status` (sent only by Rust unit tests), `credentialsApply` (no sender) and `shutdown`.

## Reply routing

Replies come back as stdout events. On the chat host, `stdout_reader_for_conversation` in `registry/routing.rs` passes each decoded event to `route_event_to_window`, whose early match catches these event types, hands them to `SidecarHandle::route_response` by `id`, and never emits them to a window: `taskPromptGenerated`, `pluginResult`, `autopilotFired`, `autopilotProposalAccepted`, `autopilotProposalDismissed`, `permissionPrepared`, `sessionLineagePrepared`, `piProjectSwitchArchived`, `accessPolicyDiagnostics`, `canvasBridgeToolResult`, `mcpOAuthFlowStarted`, `mcpOAuthDisconnected`, `mcpOAuthError` (only when it carries an `id`), `mcpOAuthStatusList`, `mcpOAuthStatus`, `mcpServerToolsList`. Each arm routes only when the reading host's process generation matches the registry handle.

What breaks:

- A reply whose `id` does not match a waiter is dropped (most arms log `had no waiting receiver`). The Rust caller then times out with its own error.
- A reply type that `SidecarEvent` (`src-tauri/src/sidecar/events.rs`) does not know decodes as `Unknown` and is ignored, so a waiter for it also times out. Today `datasetItemCreated`, `datasetError`, `taskCommentCreated` and `autopilotDispatchCancelled` are in this state: Node emits them, Rust drops them. Check with `rg -n -i 'datasetItemCreated|taskCommentCreated|autopilotDispatchCancelled' src-tauri/src/sidecar/events.rs`.
- A command sent with `send_command` to a conversation with no live host fails at once; the same command through the response transport spawns a host first and may take a cold boot.

## Adding or changing a command

1. Add the variant to `SidecarCommand` in `src-tauri/src/sidecar/types.rs` with an explicit `#[serde(rename = "...")]` tag, and rename every multi-word field explicitly. Do not rely on `rename_all`: it does not touch fields.
2. Add the arm to `processCommand` in `src-tauri/sidecar/sdk-runner.mjs` (or to `CronService.processCommand` / the bot `processCommand`). Read each field by the exact serialized name. Emit a reply with the command's `id` when Rust will wait for it.
3. If Rust waits for a reply, add the reply variant to `SidecarEvent` in `events.rs` and an early `route_response` arm in `registry/routing.rs`; follow the six-site checklist under **Add IPC Event Type** in [AGENTS.md](../../AGENTS.md) for the rest of the event path.
4. Pick the transport deliberately. Use `send_command` only when the host must already exist. Use the response transport when the caller needs an answer, and pass a timeout. Use a broadcast only for commands that are safe to run once per live host and harmless when no host is live.
5. `sdk-runner.mjs`, `types.rs` and `events.rs` are SHA-256 pinned in `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json`. `npm run check:active-db-authority-dormancy` (`src-tauri/sidecar/scripts/verify-active-db-authority-dormancy.mjs`, run in `.github/workflows/test.yml`) reports a `hash-mismatch` when a pinned file changes without its manifest entry.
6. Removing a command: delete the variant, its constructors, the Node arm, the reply event and its routing arm together, and grep both names (`rg -n '<tag>' src-tauri src`).

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/src/sidecar/types.rs` | `SidecarCommand` (chat-host command vocabulary) and `QueryOptions` |
| `src-tauri/sidecar/sdk-runner.mjs` | Chat-host stdin loop and `processCommand` dispatcher |
| `src-tauri/src/sidecar/registry/mod.rs` | `send_command`, `send_command_with_response`, `send_control_and_wait(_attested)`, `reserve_query_command`, `cancel_query`, `broadcast_command`, `broadcast_ipc` |
| `src-tauri/src/sidecar/registry/handle.rs` | Per-host command channel, `ControlTransport`, `route_response` |
| `src-tauri/src/sidecar/registry/routing.rs` | Reply routing to waiters and the `invokeMemoryResult` reply |
| `src-tauri/src/sidecar/manager.rs` | Legacy `SidecarManager::send_command` (used by `chat_ready`) |
| `src-tauri/src/sidecar/cron_service.rs`, `src-tauri/sidecar/cron/cron-service.mjs` | Cron host commands, ingress ordering and `processCommand` |
| `src-tauri/src/sidecar/bot_service.rs`, `src-tauri/sidecar/bot/bot-service.mjs` | Bot host commands and `processCommand` |
| `src-tauri/src/sidecar/host_protocol.rs`, `src-tauri/sidecar/protocol/host-activation-gate.mjs` | `activate` command and the gate |
| `src-tauri/src/commands/*.rs` | The Tauri commands that send each command (see the tables) |

## Related docs

- [host-protocol.md](host-protocol.md): birth handshake, host roles, activation gate
- [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md): stdout event naming and decoding
- [ipc-event-reference.md](ipc-event-reference.md): `orion://` channels to the webview
- [rust-sidecar-layer.md](rust-sidecar-layer.md): registry, leases and host lifecycle in Rust
- [sidecar-overview.md](sidecar-overview.md): what happens after `query`
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): permission prepare/commit semantics
- [cron-engine-routing.md](cron-engine-routing.md): what the cron host does with `runNow` and `sync`
- [bot-service.md](bot-service.md): the bot host commands in full
