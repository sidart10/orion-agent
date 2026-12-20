> Last verified against code: **2026-11-11**.

# Frontend streaming pipeline

This doc follows one chat turn through the webview: the send, the window-event listener, the XState streaming machine, the activity stream that the chat renders, permission and question prompts, the three terminal outcomes, and how the turn is saved. Read it before you change `src/machines/streaming/`, `src/lib/sdk/streaming-session*`, `src/hooks/useStreamingSession.ts` or the chat event wiring. The `orion://` channel names and payloads are in [ipc-event-reference.md](ipc-event-reference.md), and the casing rules are in [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md). How the four ids relate (session, conversation, request, runtime session) is in [session-id-management.md](session-id-management.md). Hot, warm and cold session tiers are in [frontend-session-lifecycle.md](frontend-session-lifecycle.md). The rules for the two conversation stores are in [conversation-storage.md](conversation-storage.md). How the chat looks is in [chat-stream-and-composer.md](../design/reference/chat-stream-and-composer.md).

## Layers

| Layer | File and symbol | Owns |
|---|---|---|
| Provider | `src/components/providers/StreamingProvider.tsx` `StreamingProvider` | Mounted in `src/app/layout.tsx`, so the streaming hook survives route changes. Exposes the same value in two ways: `useStreamingContext()` (the consumer re-renders on every machine tick) and `useStreamingStore()` / `useStreamingSelector()` (the consumer re-renders only when its slice changes). |
| Composed hook | `src/hooks/useStreamingMachineWrapper.ts` `useStreamingMachineWrapper` | Flattens the machine snapshot into `UseStreamingMachineReturn` (state value, messages, activity stream, queue, tokens, question, permissions) plus the action callbacks. |
| Lifecycle hook | `src/hooks/useStreamingSession.ts` `useStreamingSession` | Gets or creates the `StreamingSession` for `activeSession`, subscribes to it, loads stored messages, and listens for side-channel events (title, plugin skills, model change, agent bind, project path invalidated). |
| Action hook | `src/hooks/useSessionIPC.ts` `useSessionIPC` | `send`, `cancel`, `retry`, `reset`, queue edits, `respondToPermission`, `respondToQuestion`, question navigation. |
| Session cache | `src/lib/sdk/session-manager.ts` `SessionManager.getOrCreateStreamingSession` | One `StreamingSession` per session id. Reached through the module singleton `getSessionManager()` in `useStreamingSession.ts`. |
| Session | `src/lib/sdk/streaming-session.ts` `StreamingSession` | The XState actor, the current `requestId`, the runtime identity, per-turn options, the IPC send, and the turn saves. |
| Event handlers | `src/lib/sdk/streaming-session/tauri-event-handlers.ts` `setupTauriEventSubscription` | Turns window events into machine events, filters out stale requests, runs terminal-event teardown, and applies deferred project switches. |
| Subscription | `src/lib/ipc/chat-subscription.ts` `subscribeToChatEvents` | One Tauri listener per `CHAT_EVENT_NAMES` value, and per-conversation routing to handler sets. |
| Machine | `src/machines/streaming/machine.ts` `streamingMachine` | States, transitions, guards, and the action map. Context is in `context.ts`, events are in `events.ts`, and actions are in `actions/`. |

`src/machines/streamingMachine.ts` is a re-export barrel of `src/machines/streaming/`. Most consumers still import from it. Its own header asks new code to import from `@/machines/streaming`.

`ChatColumnHost` in `src/components/layout/AppShell.tsx` is the only caller of `useStreamingContext()`. It passes the whole value to `ChatColumn`. `StreamingSideEffectsHost` in the same file renders `null` and uses `useStreamingSelector` to feed `activityStream` to `useCanvasToolInterceptor` (see [canvas-panel.md](canvas-panel.md)). To find every reader, run `rg -n "useStreamingSelector\(|useStreamingContext\(\)" src`. Outside the chat subtree, use a selector. A `useStreamingContext()` consumer re-renders on every animation frame while a turn streams.

## Sending a message

1. `ChatColumn.handleSend` (`src/components/chat/ChatColumn.tsx`) checks readiness. If the streaming session is not ready for the current `activeSession` (`isSessionReady` together with `readySessionId === activeSession.id`), or if `useComposerQueueStore` already holds messages, it puts the message in `useComposerQueueStore` and returns. That queue is separate from the machine's queue. A delivery effect in `ChatColumn` sends the queued messages later.
2. If the message is a slash command, `executeCommand` (`src/lib/slash-commands/executor.ts`) runs first. When the result has `requiresConfirmation`, `setPendingClear()` sends `SET_PENDING_CLEAR` to the machine. When the result has `passToSdk`, the text, or `effectiveInput`, then goes through `send` like any other message.
3. `useSessionIPC.send` copies the access mode, model, effort and selected agent slug from `useChatSettingsStore` onto the session. On the first message of a conversation it sets a heuristic title right away with `extractTitle`. It skips the database write of that title for an ephemeral session.
4. `StreamingSession.send` takes one of two paths:
   - If a request is already in flight and `FEATURES.ENABLE_MESSAGE_QUEUE` is on (default `true` in `src/lib/feature-flags.ts`), it sends `SEND` to the actor, which queues the message. It returns a `queued_…` id and sends no IPC.
   - Otherwise it creates a `requestId` with `crypto.randomUUID()`. It records the pending user message, marks the conversation active in `useSessionStore` (`setActiveRequest`), and registers the request in `requestRegistry` (`src/lib/ipc/request-registry.ts`), which writes `active_request_id` behind a short batch timer. It then sends `SEND` to the actor (`idle`/`complete`/`cancelled`/`error` go to `sending`) and calls `sendMessage` (`src/lib/ipc/chat-commands.ts`), which invokes the Tauri command `send_message`.
5. `sendMessage` always sends `accessMode`, which defaults to `sandboxed`. It adds the other options only when they are defined: runtime identity (`sessionId`, `runtimeKind`, `runtimeSessionId`, `legacySdkSessionId`), `model`, `maxThinkingTokens`, `projectPath`, `contentBlocks`, `effort`, `sessionType`, `activeProjectName`, onboarding context and `agentSlug`. The Rust side of the command is covered in [tauri-command-surface.md](tauri-command-surface.md). The access decision is in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md).
6. If the invoke throws, `send` clears `currentRequestId`, clears the active-request flag, sends `ERROR` to the actor and rethrows. It does not call `requestRegistry.unregister`. `ChatColumn` catches the rejection and puts the original text back in the composer. If `currentRequestId` were not cleared here, every later `send` would take the queue path into a machine that never receives events.

`send_message` (`src-tauri/src/commands/chat.rs`) emits `orion://message/start` with a fresh `messageId` once it holds the query lease, before it dispatches the query to the sidecar. That event becomes `STREAM_START`.

## From window event to machine event

`StreamingSession`'s constructor creates and starts the actor. It then calls `setupTauriEventSubscription`, which calls `subscribeToChatEvents(handlers, conversationId)`. `setupTauriEventSubscription` returns without subscribing when `window.__TAURI__` is absent, which depends on `"withGlobalTauri": true` in `src-tauri/tauri.conf.json`. Outside the Tauri webview (a plain browser or a test without that global) the actor receives no events.

- **Listener set.** The first call registers one `listen()` per `CHAT_EVENT_NAMES` value and keeps the result in a module-level promise. Later calls reuse that promise and increase a reference count. When you change the set, update `TOTAL_EVENT_LISTENERS` in the specs the code comment names. To count the set, run `rg -c "^  [A-Z_]+: 'orion://" src/lib/ipc/chat-subscription.ts`.
- **Routing is by `conversationId`.** `routeEventToHandlers` looks up the handler set registered for the payload's `conversationId`. An event for a conversation with no registered handlers is logged as `EVENT DROPPED` and discarded. A payload without `conversationId` never reaches a `StreamingSession`: it falls through to the legacy `sessionId` map (keyed by the same conversation ids) or is dropped. When the last subscription is released (reference count 0), the Tauri listeners are removed and every registered handler set is cleared. Each conversation id holds one handler set, and a second subscription with the same id replaces the first. `deliverEventToHandler` maps the channel name to a handler method. A channel in `CHAT_EVENT_NAMES` with no `case` there is received and ignored.
- **`requestId` is a staleness guard.** Most handlers in `tauri-event-handlers.ts` start with `isStaleRequestId(name, event.requestId, ctx.getCurrentRequestId())`. A dropped event leaves a debug log and a Sentry breadcrumb (`ipc.stale-event`). These handlers have no guard on purpose: `onPermissionRequest`, `onQuestionRequest`, `onBalanceWarning` (it can arrive after the request is cleared), `onDelegationComplete` (it can arrive after a newer request starts) and `onProjectContextChange` (it checks `conversationId` instead).
- **No pre-subscription buffer on this path.** `ChatEventBuffer` (`src/lib/ipc/event-buffer.ts`) is used only when `subscribeToChatEvents` is called without an id. The only production caller passes a conversation id, so no default buffer is created. `StreamingSession` still calls `setCurrentRequest`, `setReady` and `reset` on the `chatEventBuffer` singleton. Nothing pushes events into that singleton.
- **Compaction events** do not use the chat subscription. `onCompactBoundary` and `onCompacting` (`src/lib/ipc/conversation.ts`) listen on the bare channels `compact-boundary` and `compacting`. The handler filters by `conversationId` and sends `COMPACT_BOUNDARY` or `COMPACTING` to the machine.

What each handler sends:

| Handler | Machine event | Notes |
|---|---|---|
| `onMessageStart` | `STREAM_START` | Starts the 30 s intermediate-save timer. |
| `onMessageChunk` | `CHUNK` or `THINKING` (by `type`) | Measures first-token latency once per request. Promotes an ephemeral session on the first delta (see below). Drops any chunk that has `parentToolUseId`, so a nested subagent's text and thinking never reach the top-level stream. |
| `onToolStarting` / `onToolStart` / `onToolComplete` / `onToolProgress` | `TOOL_STARTING` / `TOOL_START` / `TOOL_COMPLETE` / `TOOL_PROGRESS` | `TOOL_COMPLETE` also asks for a milestone save. |
| `onToolInputDelta` | `TOOL_INPUT_DELTA` | A delta without a `requestId` counts as stale. |
| `onUsageUpdate` / `onContextTokens` | `USAGE_UPDATE` / `SET_CONTEXT_TOKENS` | |
| `onSubagentStart` / `onSubagentComplete` | `SUBAGENT_START` / `SUBAGENT_COMPLETE` | `SUBAGENT_COMPLETE` also asks for a milestone save. |
| `onTaskStarted` / `onTaskProgress` / `onTaskNotification` | `TASK_STARTED` / `TASK_PROGRESS` / `TASK_NOTIFICATION` | |
| `onRateLimited` / `onBalanceWarning` | `RATE_LIMITED` / `BALANCE_WARNING` | |
| `onOrionFlowUpdate` / `onOrionQueueUpdate` / `onOrionLoopUpdate` / `onOrionCliOutput` | `CCW_FLOW_UPDATE` / `CCW_QUEUE_UPDATE` / `CCW_LOOP_UPDATE` / `CCW_CLI_OUTPUT` | Payload is forwarded without `requestId` and `conversationId`. See [ccw.md](ccw.md). |
| `onDelegationComplete` | `DELEGATION_COMPLETE` | If the machine is `idle` or `complete` and the status is not `stopped`, it calls `send()` again after 600 ms with the delegation summary, cut to 4,000 characters. |
| `onPermissionRequest` | `PERMISSION_REQUEST` | Uses `permissionRequestId` as the machine's `requestId`. |
| `onQuestionRequest` | `QUESTION_REQUEST` | Uses `questionRequestId`. Also adds the first question to `useCommandCenterStore` (`addAskUser`). |
| `onProjectContextChange` | none | Queues a deferred project switch (see Completion). |
| `onTaskPipelineUpdate` / `onParaTaskProgress` / `onQueueUpdate` | `TASK_PIPELINE_UPDATE` / `PARA_TASK_PROGRESS` / `QUEUE_UPDATE` | `machine.ts` has no handler for these three in any state, so they change nothing. |
| `onSessionComplete` / `onSessionCancelled` / `onError` | `COMPLETE` / `CANCEL` / `ERROR` | Terminal. See below. |

## The machine

The machine is created with `input: { conversationId }`. Its context factory adds `sdkSessionId`, `runtimeSessionId` and `maxQueueSize` (default 5) to `initialContext` (`src/machines/streaming/context.ts`). The state value is a plain string, and the wrapper derives `isStreaming` and `isSending` from it.

| State | Leaves on | To |
|---|---|---|
| `idle` | `SEND` | `sending` (`addUserMessage`) |
| | `ERROR` | `error` (an error can arrive here before any stream starts) |
| `sending` | `STREAM_START` | `streaming` (`setRequestId`, `startAssistantMessage`, `resetRetry`, `initHtmlStream`) |
| | `CANCEL` / `ERROR` | `cancelled` / `error` |
| | `LOAD_MESSAGES` | `idle` |
| `streaming` | `COMPLETE` | `idle` if `hasPendingClear`. Otherwise `sending` if `hasQueuedMessages` (`dequeueMessage`). Otherwise `complete`. The guards are checked in that order. |
| | `CANCEL` / `ERROR` | `cancelled` / `error` |
| | `LOAD_MESSAGES` | `idle` |
| `complete`, `cancelled` | `SEND` | `sending` |
| | `RESET` / `LOAD_MESSAGES` | `idle` |
| `error` | `RETRY` | `sending` (`incrementRetry`) |
| | `SEND` | `sending` (`clearError`, `resetRetry`) |
| | `RESET` / `LOAD_MESSAGES` | `idle` |

Some events are accepted in every state through the machine's root `on` block: `RESTORE_ACTIVITY_STREAM`, the five `QUESTION_*` events, the queue edits (`CLEAR_QUEUE`, `REMOVE_FROM_QUEUE`, `REORDER_QUEUE`, `CLEAR_DEQUEUED_CONTENT`, `REQUEUE_FAILED_MESSAGE`), `RESTORE_CONTEXT_TOKENS`, `SET_CONTEXT_TOKENS`, `COMPACT_BOUNDARY`, `COMPACTING`, `SET_PENDING_CLEAR` and `SET_RUNTIME_SESSION_ID`. `DELEGATION_COMPLETE` is handled in all six states. `BALANCE_WARNING` is handled in `idle`, `sending`, `streaming` and `complete`, and ignored in `cancelled` and `error`.

The machine accepts content events in a limited set of states. An event sent in a state without a handler for it has no effect.

- In `sending` and `streaming`: `CHUNK`, `THINKING`, `TOOL_STARTING`, `TOOL_START`, `TOOL_PROGRESS`, `TOOL_INPUT_DELTA`, `USAGE_UPDATE`, subagent and task events, `RATE_LIMITED` and the CCW events. In `sending`, `SEND` queues the message instead of changing state.
- In `streaming` only: `TOOL_COMPLETE`, `PERMISSION_REQUEST`, `PERMISSION_RESPONDED`, `PERMISSION_MEMORY_HIT` and `HOOK_EVENT`.

`HOOK_EVENT`, `PERMISSION_MEMORY_HIT`, `SET_SDK_SESSION_ID`, `SET_CONVERSATION_ID` and `REORDER_QUEUE` have handlers but nothing in production `src` sends them. To check, run `rg -n "type: '(HOOK_EVENT|PERMISSION_MEMORY_HIT)'" src`. `onHookEvent` is a valid key of `ChatEventHandlers`, but `tauri-event-handlers.ts` does not supply it.

To list the event union, run `rg -o 'type: "[A-Z_]+"' src/machines/streaming/events.ts`. To list the registered actions, read the `actions` object passed to `setup()` in `machine.ts`.

### Action modules

| Module (`src/machines/streaming/actions/`) | What it changes |
|---|---|
| `messages.ts` | Adds the user message. Opens the assistant message on `STREAM_START` with `isStreaming: true`. Appends text with `appendWithSpacing`, which adds a space when one chunk ends with `.`, `!` or `?` and the next starts with a capital letter. Appends thinking. `finalizeMessage` copies the live `activityStream` into the last assistant message, so the stream survives the next send. |
| `activity-stream.ts` | Builds the activity timeline. Merges consecutive thinking. Closes partial text when thinking or a tool starts. Upgrades a `TOOL_STARTING` placeholder to a running tool on `TOOL_START`. Nests subagent child tools under `subagent_<parentToolUseId>`. Marks open tools errored or cancelled on a terminal event. `normalizeRestoredItems` marks running or pending tools and subagents as `interrupted` when stored history is loaded. |
| `tools.ts` | The older `toolUses` list on the context and on the last assistant message. This is what `saveConversationTurnToDb` writes as `toolCalls` and `toolResults`. |
| `permissions.ts` | The `pendingPermissions` map keyed by permission request id, the tool's `awaitingPermission` status, and `permissionHistory`. |
| `questions.ts` | `activeQuestion` and the matching `question` activity item. |
| `queue.ts` | The `pendingMessages` FIFO, `queueOverflow`, `_dequeuedContent` and `queuePreservedOnError`. A `SEND` that arrives when the queue already holds `maxQueueSize` messages is not stored; only `queueOverflow` is set. |
| `session.ts` | `session`, runtime id, context-token breakdown, `lastTraceId`, error, retry count, compaction flags, `/clear` reset, rate-limit and balance warnings. |
| `subagents.ts`, `delegations.ts`, `ccw.ts` | Subagent and task items, CLI delegation items, `lastCcwEvent`. |
| `html-stream.ts` | Side-effect actions, not `assign`. They collect `TOOL_INPUT_DELTA` fragments per `toolId`, and for the canvas `html` action they call `useCanvasStore.beginHtmlStream` and `updateStreamingHtml`. `abortHtmlStream` runs on `CANCEL` and `ERROR` only. The buffers live at module level and are shared by every actor. No sidecar module emits `toolInputDelta` today, so this path does not run (`rg -n toolInputDelta src-tauri/sidecar --glob '!**/node_modules/**'` prints nothing); see the streaming sink in [canvas-panel.md](canvas-panel.md). |

The activity item types are the `ActivityItem` union in `src/components/chat/activity-types.ts`: `thinking`, `tool`, `permission`, `text`, `hook`, `subagent`, `question`, `delegation`.

## From machine state to the screen

1. `useStreamingSession` subscribes to the session. A change to `activeQuestion` sets React state at once. Every other change is batched to at most one `setSnapshot` per animation frame. Each callback also records the time for the inactivity watchdog: while the state is `streaming`, a 30 s interval shows `showInactivityWarning` once five minutes pass with no machine change.
2. When a snapshot carries a new `context.runtimeSessionId`, the hook mirrors it onto the session with `setRuntimeSessionId`. Durable runtime-identity writes happen only in the completion handler.
3. `ChatColumn` maps `messages`. User messages render as `UserMessage`. Assistant messages render as `AgentMessage`. The last assistant message gets the live `activityStream` from context. Older ones get the `activityStream` stored on the message.
4. `AgentMessage` splits the stream with `segmentActivityStream` (`src/components/chat/ActivityStreamV3/utils/segmentStream.ts`). A text segment renders as plain wrapped text with a cursor while it is partial, and as Markdown once it is closed. Every other segment renders through `ActivityStreamV3`. A message with an empty activity stream renders its `content` as Markdown instead.
5. `useStreamingSession` also builds the todo list from the activity stream. It uses the last `TodoWrite` tool input, or `TaskCreate` and `TaskUpdate` inputs if there is no `TodoWrite`, and writes the result to `useTodoStore`.

## Permission prompts

1. `PERMISSION_REQUEST` (in `streaming` only) adds an entry to `pendingPermissions`. It marks the tool `awaitingPermission` and adds a `permission` activity item.
2. `useSessionIPC` turns the map into the `pendingPermissions` array. With `FEATURES.ENABLE_FLOATING_PERMISSIONS` on (default `true`, resolved by `getEnvFlag` in `src/lib/feature-flags.ts`), `ChatColumn` renders `FloatingPermissionOverlay`. The overlay shows the entries whose `conversationId` matches the active session, plus entries that have no `conversationId`. With the flag off, the streaming `AgentMessage` gets the permissions instead.
3. `respondToPermission` first invokes `respond_to_permission` with `conversationId`, `requestId` (the permission request id), `decision`, `persistence`, `scope` and `message` (`src/lib/ipc/permission.ts`). Only after that call succeeds does it send `PERMISSION_RESPONDED`, which sets the tool to `running` or `cancelled`, adds a history entry and removes the map entry. If the IPC call throws, the prompt stays.

What a decision means to the runtime is covered in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md).

## Questions and the A2UI surface

The agent's question tool reaches the webview as `orion://question/request` with `questionRequestId` and a `questions` array. Each question has `question`, `header`, `options` (`value`, `label`, optional `description`) and `multiSelect`.

1. `QUESTION_REQUEST` sets `activeQuestion` (`currentIndex: 0`, `answers: {}`, `status: 'pending'`) and adds a `question` activity item. `QuestionItemV3` (`src/components/chat/ActivityStreamV3/QuestionItemV3.tsx`) renders that item as a status row only.
2. While `activeQuestion.status === 'pending'`, `ChatColumn` renders `A2UIQuestionSurface` (`src/components/chat/A2UIQuestionSurface.tsx`) in place of the composer. It is keyed by request id and question index.
3. `buildQuestionSurface` (`src/lib/a2ui/surface-builder.ts`) turns the current question into an A2UI `SurfaceUpdate`. It contains a `Text` prompt, a `ChoicePicker` bound to `/selections` (`maxAllowedSelections: 1` unless `multiSelect`), a `TextField` labelled "Something else" bound to `/customValue`, and `Submit` (`confirm`) and `Skip` (`skip`) buttons. A question with fewer than two options gets two fallback options, `retry_with_options` and `skip_question`.
4. `A2UIRenderer` (`src/packages/a2ui-runtime/renderer/A2UIRenderer.tsx`, imported through the `@a2ui-runtime/*` path alias in `tsconfig.json`) keeps the surface state, looks up each component in `a2uiRegistry`, and skips any type it does not find. To list the registered types, run `rg -n "a2uiRegistry.register\(" src/packages/a2ui-runtime`. A single-select click only sets the selection. Submitting takes an explicit `Submit` click, or Enter in the text field when it holds text.
5. `handleQuestionAction` (`src/lib/a2ui/action-handler.ts`) maps `confirm`, `skip` and `back` to callbacks and ignores any other action. Escape anywhere skips the question, unless the surface is hidden, or focus is in an `input` or `textarea` while the "Something else" field (`/customValue`) holds text (then Escape only blurs the focused field).
6. `useSessionIPC.respondToQuestion` reads the latest `activeQuestion` from the actor:
   - **Not the last question.** It sends `QUESTION_ADVANCE`, which stores the answer under the question text and increases `currentIndex`. No IPC is sent.
   - **Last question.** It invokes `respond_to_question` once with all answers (`respondToQuestionBatch` in `src/lib/ipc/question.ts`). Then it sends `QUESTION_RESPONSE` (`status: 'completed'`) and removes the Command Center entry.
   - **Skip.** It sends every remaining question with an empty answer, then sends `QUESTION_RESPONSE` with `skipped: true`.

   An answer is the option labels joined with `", "`, or the custom text. A selected value with no matching option is sent as the raw value, which is what happens to the two fallback options.

   If `respond_to_question` throws, `QUESTION_RESPONSE` is not sent and the Command Center entry stays, so the surface remains on screen. `A2UIQuestionSurface` calls `onSubmit` without awaiting or catching it, so the rejection is unhandled and the user sees no error.

`QUESTION_BACK` and `QUESTION_FORWARD` change `currentIndex` without IPC. `ChatColumn` passes `onBack` and `onNext`. The surface does not use `onNext`, and no surface component emits a `back` action.

## Completion, cancel and error

All three terminal handlers check for a stale request first. They then call `teardownRequest`, which runs six steps in this order: clear the conversation's Command Center questions, stop the intermediate-save timer, `requestRegistry.unregister`, clear `currentRequestId`, clear the performance marks, clear the active-request flag.

**Complete** (`onSessionComplete`):

1. Sends `COMPLETE`. `inputTokens` is uncached + cache-creation + cache-read tokens, and the breakdown is kept for the context gauge. In `streaming`, the first `COMPLETE` branch whose guard passes runs. Every branch closes thinking and text, then runs `finalizeMessage` and `setSession`, then its own actions (`resetOnClearComplete`, `dequeueMessage` or `clearDequeuedContent`).
2. Awaits `saveConversationTurn` with the token usage. A failure is logged as non-fatal.
3. Calls `maybeStampRuntimeIdentityFromComplete` (`src/lib/ipc/conversation.ts`). It invokes `update_runtime_identity` only when the event carries `runtimeSessionId`. Only an identity that the command returns is copied into the session (`setRuntimeIdentity`). Copying the raw event instead lets memory get ahead of the database, and the next `send_message` then fails closed (see [session-id-management.md](session-id-management.md)).
4. Calls `applyPendingProjectAssignment`. During the turn, `onProjectContextChange` finds the project in `useProjectStore` (it retries after 200, 500 and 1000 ms, then waits up to 30 s for a `para-entity-synced` window event). If the project is not the conversation's current one, it records a pending switch. At completion, `switchConversationProject` invokes `switch_conversation_project`. The pending entry is removed on success or on a non-retryable `ProjectSwitchError`, and kept on a retryable one. Neither the in-memory runtime identity nor the project path changes.

If `COMPLETE` dequeues a queued message, the session's state subscription sees `sending` with `_dequeuedContent`. It clears the content and calls `sendDequeued` in a microtask, which sends the IPC without sending `SEND` again. If that send fails, the message goes back to the front of the queue and the machine receives `ERROR`. If `/clear` was pending, `resetOnClearComplete` resets the context and keeps the conversation and runtime ids. That reset also empties `pendingMessages`.

**User cancel** (`StreamingSession.cancel`) saves the partial turn, reading the activity stream from context. It invokes `chat_cancel`, clears the active-request flag and `currentRequestId`, and sends `CANCEL`. Because `currentRequestId` is cleared here, a later `orion://session/cancelled` for that request fails the stale check and is dropped. A backend-initiated `onSessionCancelled` runs the teardown, sends `CANCEL` and applies any pending project switch.

**Error** (`onError`):

1. If `code === 'AUTH_ERROR'` and the message contains `setting up` or `DEVICE_NOT_LINKED`, it calls `linkDeviceAndMarkLinked`. If that returns `true`, the handler calls `onDeviceRelinked` and returns: the machine receives no `ERROR`, the ephemeral cleanup and the pending project switch below do not run. `onDeviceRelinked` sends the pending user message again after 500 ms, but only while `deviceRelinkRetryCount` is 0; any `saveConversationTurn` call resets the count. If relinking fails, the handler falls through to the steps below.
2. Otherwise it picks the message text. `BILLING_ERROR` and codes in `BILLING_ERROR_MESSAGES` (`src/lib/billing/error-codes.ts`) use the billing copy. Otherwise it uses `upstreamErrorMessage` with the provider and model when present, or `[code] message` when not.
3. It reports to Sentry with `buildStreamingErrorTelemetry`, except for code `4004`. For `4004` it switches the selected model to `claude-sonnet-4-6` instead.
4. It sends `ERROR`. In `sending` or `streaming` this marks open tools errored, keeps the queue (`queuePreservedOnError`), clears a pending `/clear` and aborts any canvas HTML stream.
5. If the active session is still ephemeral and the machine has no messages, it drops the session from the store and invokes `delete_empty_session_row`.
6. It applies any pending project switch.

The error path does not save the turn. Only intermediate saves made before the error are stored.

A crashed sidecar reaches this same handler. `src-tauri/src/sidecar/registry/routing.rs` emits `orion://session/error` with `code: "SIDECAR_CRASHED"` for the request that was in flight. `useNotificationListener` also listens for that code and calls `_resetAutoAssignState`.

`retry()` sends only `RETRY`. That moves the machine from `error` to `sending` and sends no IPC, so no request is in flight and no `orion://message/start` follows.

## Ephemeral sessions

A session started from the launchpad has `ephemeral: true` and no database row. On the first `orion://message/chunk` that passes the stale check, `promoteEphemeralOnFirstDelta` invokes `ensure_session_row` (through `ensureSessionRow`) and then `promoteEphemeral`. A per-conversation set stops a second call while one is in flight. A failure leaves the session ephemeral, and the next chunk tries again. Both the promotion and the error-path drop read `useSessionStore.activeSession` and do nothing unless it is this conversation, so a launchpad session the user has switched away from is not promoted by its chunks. The error path drops an ephemeral session (and invokes `delete_empty_session_row`) only when the machine holds zero messages. `addUserMessage` adds the user message on `SEND`, before `send_message` is invoked, so after an ordinary send that condition is false and the session stays in the store as ephemeral. No row exists for it unless a chunk already promoted it.

## Saving the turn

`saveConversationTurnToDb` (`src/lib/sdk/streaming-session/conversation-persistence.ts`) invokes `save_conversation_turn` with the pending user message and the last assistant message. The saved fields are `toolCalls`, `toolResults`, `activityStream`, token counts, cost, duration and `stopReason`. It tries up to 3 times, waiting 200 ms × attempt between tries. It treats a `UNIQUE constraint` error as success. It returns `false` when there is no pending user message or no assistant message. After the third failed attempt it logs the error and returns `false`; it does not throw, so callers do not see the failure and the turn stays only in the actor's memory. `pendingUserMessage` is cleared only after a save returns `true`. The "Conversation not saved" banner in `ChatColumn` reads `saveError`, which nothing in `src` sets to a non-null value.

| Save | Trigger | Activity stream source | Token usage |
|---|---|---|---|
| Final | `onSessionComplete` | The finalized assistant message | Yes |
| Cancel | `StreamingSession.cancel` | Live context | No |
| Intermediate | 30 s timer from `STREAM_START`, and milestones after `TOOL_COMPLETE` and `SUBAGENT_COMPLETE` | Live context | No (`stopReason` stays unset) |

Intermediate saves skip when the final save has started, when there is no pending user message, when another intermediate save is in flight, when the last one ran less than 10 s ago, when the state is not `sending` or `streaming`, or when there is no assistant message or it has no content and no tools yet. `truncateActivityStream` (`activity-stream-guard.ts`) applies when the serialized stream is over `MAX_ACTIVITY_STREAM_SIZE` (50 KB). It replaces tool results longer than 1,000 characters with a placeholder and cuts thinking to 5,000 characters. If the stream is still too large, it replaces every tool result.

When a session is opened again, `useStreamingSession` parses the stored `toolCalls`, `toolResults`, `activityStream` and `contentBlocks` into `ChatMessage`s. If the actor is in `sending` or `streaming`, it skips the load, because the actor already holds newer data than the database. Otherwise it sends `LOAD_MESSAGES`, then `RESTORE_ACTIVITY_STREAM` from the last assistant message, then `RESTORE_CONTEXT_TOKENS`.

## Strict mode and double initialisation

Under React Strict Mode, effects mount, unmount and mount again. The pipeline avoids a second actor or a second set of listeners as follows:

- **No component owns the actor.** `StreamingSession` creates it, and `SessionManager` caches the session by session id. `getOrCreateStreamingSession` returns the cached session, or the in-flight creation promise from `streamingSessionLocks`, so a repeated effect gets the same session.
- **Effect cleanup does not stop the actor.** The `useStreamingSession` effect sets a `cancelled` flag. Its cleanup removes the React subscription, cancels the pending animation frame, clears `sessionRef` and resets the ready flags (`isSessionReady`, `readySessionId`). The actor and its Tauri handlers keep running, which is how a session goes on streaming in the background after the user switches away. An actor stops in only two places: `StreamingSession.destroy()`, which `SessionManager` calls when it demotes, trims or explicitly destroys a session (it skips sessions with an active request unless forced), and `StreamingSession.restore()`, which replaces the default actor with a restored one when a warm session is promoted.
- **Listeners are registered once.** `subscribeToChatEvents` reference-counts a single listener set. The cleanup returned to the first subscriber removes the handler set registered under its conversation id at once, even if a later subscription has replaced it. The cleanup returned to a later subscriber (one that reused the existing listener set) defers removal with `setTimeout(0)` and removes the set only if it has not been replaced. Removing the handlers at once would drop events, terminal events included, that arrive between unmount and remount, and the machine would stay in `streaming`. An `import.meta.hot.dispose` hook tears the subscription down during development hot reload.
- **`assign` callbacks stay pure.** Anything with a side effect is a plain action function, as in `html-stream.ts`, whose comment gives the reason: `assign` factories can run twice under Strict Mode.

Rules: never call `createActor` or `listen()` in a component effect without a guard like these. Keep `assign` callbacks free of side effects. Do not stop or reset the actor in an effect cleanup.

`next.config.ts` does not set `reactStrictMode`, so the Next.js default applies.

## Changing the pipeline safely

**Adding a streamed event.** Follow the six-site checklist under **Add IPC Event Type** in [AGENTS.md](../../AGENTS.md) and [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md). These are the frontend steps:

1. Add the payload type and a handler key on `ChatEventHandlers` in `src/lib/ipc/chat-types.ts`.
2. Add the channel to `CHAT_EVENT_NAMES` and a `case` to `deliverEventToHandler` in `src/lib/ipc/chat-subscription.ts`. Update `TOTAL_EVENT_LISTENERS` in the specs the code comment lists.
3. Add the handler in `tauri-event-handlers.ts`. Start it with `isStaleRequestId` unless the event must outlive its request.
4. Add the event to the `StreamingEvent` union in `events.ts`. Add an `on` entry in every state where it can arrive, at least `sending` and `streaming` for mid-turn events. Add the action and register it in `setup({ actions })`.
5. If the UI needs the new context field, add it to `UseStreamingMachineReturn`, to `DEFAULT_STATE` in `useStreamingSession.ts` and to the wrapper's return value.

**Things that break silently:**

- A handler missing from `tauri-event-handlers.ts` drops the event without a log.
- A missing `on` entry ignores the event in that state.
- A state change that does not go through `LOAD_MESSAGES` leaves the previous session's permissions, queue and tools in context. `loadMessagesWithCleanup` is what clears them.
- A new path that ends a request without `teardownRequest` leaves the running indicator on, and every later `send` takes the queue path.

## Key files

| Path | Owns |
|---|---|
| `src/components/providers/StreamingProvider.tsx` | Provider, per-tick context, selector store |
| `src/hooks/useStreamingMachineWrapper.ts` | Public return shape for chat components |
| `src/hooks/useStreamingSession.ts` | Session binding, snapshot throttling, history load, side-channel listeners, todo derivation, inactivity watchdog |
| `src/hooks/useSessionIPC.ts` | Send, cancel, retry, permission and question responses |
| `src/lib/sdk/streaming-session.ts` | `StreamingSession`: actor, request id, send and dequeue, cancel, intermediate saves, serialize and restore |
| `src/lib/sdk/streaming-session/tauri-event-handlers.ts` | Event-to-machine mapping, stale guard, terminal teardown, ephemeral promotion, deferred project switch |
| `src/lib/sdk/streaming-session/conversation-persistence.ts` | `saveConversationTurnToDb` |
| `src/lib/sdk/streaming-session/activity-stream-guard.ts` | `truncateActivityStream` |
| `src/lib/sdk/session-manager.ts` | Streaming session cache (see [frontend-session-lifecycle.md](frontend-session-lifecycle.md)) |
| `src/lib/ipc/chat-subscription.ts` | `CHAT_EVENT_NAMES`, listener set, conversation routing |
| `src/lib/ipc/chat-commands.ts` | `sendMessage`, `chatCancel`, `stopBackgroundTask` |
| `src/lib/ipc/chat-types.ts` | Event payload types, `ChatEventHandlers` |
| `src/lib/ipc/request-registry.ts` | In-flight request map and `active_request_id` writes |
| `src/lib/ipc/event-buffer.ts` | `ChatEventBuffer` (used only without a conversation id) |
| `src/lib/ipc/permission.ts`, `src/lib/ipc/question.ts` | `respond_to_permission`, `respond_to_question` |
| `src/machines/streaming/` | Machine, context, events, actions |
| `src/components/chat/ChatColumn.tsx`, `AgentMessage.tsx` | Message list, prompts, question surface placement, segment rendering |
| `src/components/chat/A2UIQuestionSurface.tsx` | Question card, Escape handling |
| `src/lib/a2ui/surface-builder.ts`, `src/lib/a2ui/action-handler.ts` | Question to A2UI surface, and A2UI action to response |
| `src/packages/a2ui-runtime/` | A2UI types, registry, renderer and components |

## Related docs

- [ipc-event-reference.md](ipc-event-reference.md): every `orion://` channel and its payload
- [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md): event casing and the add-an-event checklist
- [session-id-management.md](session-id-management.md): the ids and the send-time identity gate
- [conversation-storage.md](conversation-storage.md): Pi JSONL versus SQLite
- [frontend-session-lifecycle.md](frontend-session-lifecycle.md): session tiers, loading and switching
- [frontend-stores.md](frontend-stores.md): `sessionStore`, `commandCenterStore`, `composerQueueStore`, `todoStore`
- [canvas-panel.md](canvas-panel.md): the canvas that `html-stream.ts` and `useCanvasToolInterceptor` drive
- [ADR-002](../adr/ADR-002-xstate-v5-for-streaming-state.md): why XState
