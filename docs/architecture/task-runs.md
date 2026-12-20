> Last verified against code: **2026-11-11**.

# Task runs, comments, mentions and autopilots

This doc is the contract for background work tied to a PARA task: the `para_task_runs` row and its transcript, task comments and the mentions they produce, and autopilots that propose or start runs. It covers the tables, the run state machine, the in-process event bus, the sidecar commands, the Tauri commands, the window events and the frontend code that listens. Read it before you add a writer, a status, an event or a UI surface for any of these. Agent folders and the `agents` table are in [agents-as-first-class-entities.md](agents-as-first-class-entities.md). The cron dispatcher that fires scheduled autopilots is in [cron-engine-routing.md](cron-engine-routing.md). The AI-with-you rules behind the suggest/auto gate are in [ai-with-you-gate.md](../design/reference/ai-with-you-gate.md).

## Where runs come from

Today a `para_task_runs` row is created on two production paths, both inside `src-tauri/sidecar/autopilot/runner.mjs`:

| Path | Function | Run `source` |
| --- | --- | --- |
| User accepts a proposal | `acceptProposal` | `autopilot` |
| An autopilot with `acceptance_mode = 'auto'` fires | `_fireAutoPath` (called by `fireAutopilot`) | `autopilot` |

Two other hooks exist but nothing feeds them:

- `runPiAgentQuery` in `src-tauri/sidecar/engine/pi-query-lifecycle.mjs` creates a run when `paraTaskId` is set and `preCreatedTaskRunId` is not. The Pi host passes `ctx.options.paraTaskId`, but the Rust `QueryOptions` struct in `src-tauri/src/sidecar/types.rs` has no such field, so chat queries never set it.
- `executePiIsolated` in `src-tauri/sidecar/cron/executor.mjs` forwards `payload.taskRunId` as `preCreatedTaskRunId`. No code writes `taskRunId` into a cron payload.

Agents can also inspect and cancel runs, and post comments, through the `orion` MCP server tools `manage_task_run` and `create_task_comment` (`src-tauri/sidecar/memory/tools.mjs`). See [builtin-mcp-servers.md](builtin-mcp-servers.md) for how those tools are exposed.

## Tables

All seven tables live in the vault database. The executed DDL is in `src/db/migrations/runner.ts` (`applyMigration0045`, `applyMigration0046`, `applyMigration0051`); the history is in [migrations-log.md](migrations-log.md). Drizzle mirrors are in `src/db/schema/`.

| Table | Holds | Writers |
| --- | --- | --- |
| `para_task_runs` | One row per task, agent and invocation. `status`, `source`, `error`, `result_json`, `sdk_session_id`, `conversation_id`, and the `dispatched_at` / `started_at` / `completed_at` stamps. FK to `para_tasks` (cascade) and `agents` (restrict). | `tasks/runs.mjs` only |
| `task_run_messages` | The persisted transcript of a run. `type` is one of `tool_use`, `tool_result`, `thinking`, `text`, `error`. `UNIQUE(task_run_id, seq)`. | `tasks/message-log.mjs` only |
| `para_task_comments` | Flat comments on a task. `author_type` is `user`, `agent` or `system`; `kind` is `comment`, `status_change`, `run_summary` or `system`. `parent_id` exists but is always `NULL`. | `tasks/comments.mjs` only |
| `mentions` | Inbox rows derived from comments. DB columns `mentioned_type` / `mentioned_id`; the IPC layer renames them `recipientType` / `recipientId`. | Inserted only by `events/subscribers.mjs`; `mark_mention_read` (`src-tauri/src/commands/mentions.rs`) sets `is_read = 1` |
| `autopilots` | An autopilot definition: agent, project, `task_title_template`, `priority` (1 to 5), `status` (`active`, `paused`, `archived`), `acceptance_mode` (`suggest`, `auto`, default `suggest`), `concurrency_policy` (`skip`, `queue`, `replace`, default `skip`), `kind` (default `task`). | `src-tauri/src/commands/autopilots.rs`, `src-tauri/src/commands/archive.rs` |
| `autopilot_triggers` | When an autopilot fires: `kind` (`schedule`, `webhook`, `mention`, `api`), `cron_expression`, `timezone`, `enabled`, `last_fired_at`. | `fireAutopilot` updates `last_fired_at`; see "Triggers" for creation |
| `autopilot_runs` | One row per fire: the proposal and its decision. `status` is `proposed`, `accepted`, `dismissed`, `auto_enqueued`, `running`, `completed`, `failed` or `skipped`. Links to the created `task_id` and `task_run_id`. | `autopilot/runner.mjs`, `cron/stale-detection.mjs` |

Run this to list every SQL writer of these tables:

```bash
rg -n -i "(insert into|update|delete from)\s+(task_run_messages|para_task_runs|para_task_comments|mentions|autopilot_runs|autopilot_triggers)\b" src-tauri src -g '!**/tests/**' -g '!**/node_modules/**'
```

Activity has no table. `list_activity` (`src-tauri/src/commands/activity.rs`) derives a timeline at read time from `para_task_runs` (`runStarted` when `started_at` is set, `runCompleted` when `completed_at` is set) and `para_task_comments` rows with `kind = 'run_summary'`.

`autopilots` rows with `kind = 'archive'` are auto-archive rules, and `autopilot_runs` rows with the `archive_entity_*` columns set are archive candidates written by the nightly stale-detection sweep (`src-tauri/sidecar/cron/stale-detection.mjs`). They share these tables but are read through `get_stale_candidates` and `get_auto_archive_rules` in `src-tauri/src/commands/archive.rs`. `list_autopilots` and `list_autopilot_proposals` do not filter on `kind`, so they return archive rules and archive candidates too.

## Run state machine

`ALLOWED_TRANSITIONS` in `src-tauri/sidecar/tasks/runs.mjs` is the whitelist. `assertValidTransition` throws on anything else.

| From | Allowed to |
| --- | --- |
| `queued` | `dispatched`, `running`, `completed`, `failed`, `cancelled` |
| `dispatched` | `running`, `completed`, `failed`, `cancelled` |
| `running` | `completed`, `failed`, `cancelled` |
| `completed`, `failed`, `cancelled` | nothing (final) |

The helpers:

- `createRun({ taskId, agentId, source, conversationId, workDir })` inserts at `queued` with id `run_<millis>_<12 hex>`. `source` must be `manual`, `autopilot`, `mention`, `webhook` or `api`. It publishes `taskRunCreated`.
- `updateStatus(runId, newStatus, { error })` reads the current status, returns without writing if it is already `newStatus`, otherwise validates the transition. It sets `dispatched_at` for `dispatched`, `started_at` for `running` and `completed_at` for any terminal state. `error` is stored only when the target is `failed`. It publishes `taskRunStatusChanged` with `{ runId, status, previousStatus }`.
- `completeRun(runId, { status, finalOutput, error })` accepts only a terminal status, calls `updateStatus`, then writes `finalOutput` as `result_json`.
- `setSessionId` writes `sdk_session_id`. `getRun` and `listRuns` read.

Every helper opens its own `node:sqlite` handle on `ORION_DB_PATH` unless the caller passes `opts.db`, and throws when `ORION_DB_PATH` is unset. A direct `UPDATE` of `para_task_runs.status` that skips `updateStatus` emits no event, writes no run-summary comment and can break the state machine.

No production code moves a run to `dispatched`. Runs go `queued` to `running` to a terminal state, or straight from `queued` to `failed` or `cancelled` when the dispatch fails or is cancelled before the Pi lifecycle starts.

### Who drives the transitions

`runPiAgentQuery` (`src-tauri/sidecar/engine/pi-query-lifecycle.mjs`) owns the run once it has an id:

1. With `preCreatedTaskRunId`, it calls `updateStatus(id, 'running')` and keeps the id for cleanup. If that throws, it logs and drops the id, and the run is never finalized by the lifecycle.
2. It passes `taskRunId` into `piAgentQuery` (`engine/pi-session.mjs`), which appends transcript rows (see the next section).
3. It finalizes through `completeRun`:

| Outcome | Status | `error` / `result_json` |
| --- | --- | --- |
| Pre-provider terminal error (`CODEX_ROUTE_CONTAINED`, `PI_TOOL_REGISTRATION_*`, `PI_TOOL_SURFACE_MISMATCH`) | `failed` | `error` = the error code |
| Empty result | `failed` | `error` = `EMPTY_QUERY_RESULT` |
| Cancelled | `cancelled` | none |
| Visible text, an artifact-only result or a thinking-only result | `completed` | `setSessionId` to the conversation id first; `result_json` = `{ sessionId, costUsd, inputTokens, outputTokens }` |
| Unhandled throw | `failed` | `error` = the error message |

Every finalize call is wrapped in `try`/`catch`; a failure is logged as non-fatal.

`handleEngineError` in `src-tauri/sidecar/query/handle-engine-error.mjs` can also fail a run, but `query/handler.mjs` passes it a cleanup getter that always returns `null`.

## Transcript: `task_run_messages`

`appendMessage({ taskRunId, type, tool, input, output, content, isError })` in `src-tauri/sidecar/tasks/message-log.mjs` is the only writer.

1. It validates `type` against the five values the table's `CHECK` allows and throws otherwise.
2. It allocates `seq` from an in-memory per-run counter. On first use for a run it seeds the counter from `MAX(seq)` in the database, so a restarted sidecar continues the sequence.
3. It scrubs `input` and `output` with `scrubToJson` and `content` with `scrub` (`src-tauri/sidecar/events/redact.mjs`). The scrubber masks AWS keys, PEM private keys, GitHub, GitLab and Slack tokens, `sk-` API keys, JWTs, `Bearer` values, connection strings with passwords, common `KEY=value` secret names, and the local home directory's username.
4. It pushes the row to a pending buffer and publishes `taskRunMessageAppended`. It returns `{ id, seq }` before the row is on disk.
5. `flush()` drains the buffer in one transaction. A failing row is logged and skipped; the rest of the batch is kept. With no database path the whole batch is dropped and logged.

`configure()` starts the flush timer (`FLUSH_INTERVAL_MS = 50`). `sdk-runner.mjs` calls it at boot. Without `configure()` no timer runs and rows stay in memory until something calls `flush()`, `getMessages()` or `shutdown()`. `sdk-runner.mjs` does not call `shutdown()`. `forgetRun()` clears a run's counter; only `handleEngineError` calls it, and `query/handler.mjs` hands that function a cleanup getter that always returns `null`, so per-run counters are never cleared during the process lifetime.

Because `seq` is allocated in one place per process, the allocated sequence starts at 1 and has no gaps per run, and the live `taskRunMessageAppended` stream carries every allocated `seq`. The persisted rows can still have gaps: a row whose insert fails, or a batch dropped for lack of a database path, never reaches disk. The frontend's gap detection depends on the live stream having no gaps (see "Frontend").

What gets appended today:

| Writer | Rows |
| --- | --- |
| `engine/pi-session.mjs` | `tool_use` on tool start (a `Skill` row for skill reads), `tool_result` on tool end. Tool names starting with `__pi_` are skipped. |
| `autopilot/dispatcher.mjs` `finalizeDispatchError` | One `error` row when a dispatch fails for a reason other than abort. |

`translatePiEvent` in `src-tauri/sidecar/engine/pi-events.mjs` buffers text and thinking deltas and appends `text`, `thinking` and `error` rows, but no production code calls it; `engine/index.mjs` only re-exports it. So runs on the Pi path carry tool rows and no `text` or `thinking` rows.

## Comments and mentions

### Creating a comment

`createComment({ taskId, authorType, authorId, bodyMd, kind, taskRunId })` in `src-tauri/sidecar/tasks/comments.mjs`:

1. Throws if the params object has a `parent_id` or `parentId` key. Comments are flat.
2. Validates `authorType` and `kind` (default `comment`) and requires a non-empty `bodyMd`.
3. Scrubs `bodyMd` with `scrub` and inserts with id `cmt_<millis>_<12 hex>`.
4. Publishes `comment:created` with the scrubbed body.

Callers:

| Caller | `authorType` / `kind` |
| --- | --- |
| Tauri `create_task_comment` via the sidecar `createTaskComment` command | from the request |
| `orion` MCP tool `create_task_comment` | `agent`; `authorId` is the conversation id, or `agent` |
| `handleTaskRunStatusChanged` in `events/subscribers.mjs` | `system` / `run_summary` |
| `insertDispatchComment` in `autopilot/dispatcher.mjs` | `system` / `system`, body `Dispatched by autopilot <name> via <source>` |

### Run-summary comments

`handleTaskRunStatusChanged` listens to `taskRunStatusChanged`. For a terminal status it reads the run's `task_id`, `started_at` and `completed_at` and writes one comment `Run <runId> <status> (started …, completed …)` with `kind = 'run_summary'`, `authorType = 'system'` and `authorId = 'system'`. A run that never reached `running` has no `started_at`, so its body is `Run <runId> <status> (completed …)`. The comment goes through `createComment`, so it also publishes `comment:created`. Non-terminal transitions are ignored. Failures are logged and swallowed.

### Mentions

`handleCommentCreated` listens to `comment:created`:

1. `parseMentions(bodyMd)` (`src-tauri/sidecar/mentions/parser.mjs`) blanks fenced code, inline code and URLs (`http://`, `https://`, `www.`) with same-length spaces, then matches `@handle` and `@agent:slug`. A match counts only at the start of the text or after whitespace or one of the punctuation characters in `ALLOWED_PREV_CHARS`, and not after a backslash. That rejects email addresses.
2. `resolveMention` maps a user mention to `('user', handle)` with no lookup. It maps an agent mention to `('agent', agents.id)` by `agents.slug`; an unknown slug yields no row. `@agent` with no slug, and `@name:other`, are user mentions of `agent` and `name`. Mentions are not de-duplicated: the same handle written twice in one comment produces two rows.
3. All resolved mentions are inserted in one `BEGIN IMMEDIATE` transaction with `source_type = 'comment'`, `is_read = 0` and id `mnt_<millis>_<12 hex>`. Any insert error rolls back every mention for that comment.
4. After commit it publishes `mention:created` for each row.

Mentions do not start runs or fire autopilots. `triggerKindTodo('mention')` in `autopilot/triggers.mjs` reports mention triggers as unsupported.

## Autopilots

### Fire

`fireAutopilot(autopilotId, { triggerId, source, extraVars })` in `src-tauri/sidecar/autopilot/runner.mjs`. `source` must be `schedule`, `manual`, `webhook`, `api` or `mention`.

1. Load the autopilot. Missing: throw.
2. Status not `active`: insert a `skipped` row, publish `autopilotRunSkipped`, return.
3. Concurrency. "Live" rows are `proposed`, `accepted`, `auto_enqueued` and `running`. With live rows present:
   - `skip`: insert a `skipped` row, publish `autopilotRunSkipped`, return.
   - `replace`: mark every live row `skipped` with `error = 'replaced by newer fire'` and continue. In-flight task runs are not cancelled. This update is not inside a transaction and runs before step 4, so if the agent then fails to resolve, the replaced rows stay `skipped` and no new row is written.
   - `queue`: continue.
4. Resolve the agent with `resolveAgentById` (`agents/resolver.mjs`). Unresolved: throw.
5. Render `task_title_template`. Only `{{var}}` substitution; unknown variables stay as written. Variables: `date`, `time` (UTC `HH:MM`), `datetime`, `day`, `project`, plus `extraVars`.
6. `acceptance_mode = 'auto'`: run the auto path. Anything else: run the suggest path.
7. In a `finally`, when a `triggerId` was given, set `autopilot_triggers.last_fired_at`.

Hard errors throw; policy outcomes return a `FireResult` (`autopilotRunId`, `status`, and `title`, `taskId`, `taskRunId` or `skippedReason`).

Nothing moves an `autopilot_runs` row out of `accepted` or `auto_enqueued`, and nothing sets `running`, `completed` or `failed`. Because `accepted` and `auto_enqueued` count as live, an autopilot with the default `skip` policy writes a `skipped` row on every fire after its first accepted or auto-enqueued run.

### Suggest path (default)

`_fireSuggestPath` inserts one `proposed` row with the rendered title and publishes `autopilotRunProposed`. It touches no task and no run.

- **Accept:** `acceptProposal(autopilotRunId)` throws unless the row is `proposed` and its autopilot still exists. In one `BEGIN IMMEDIATE` transaction it inserts a `para_tasks` row (status `queued`, the autopilot's priority and project, `source_path` and `created_by` = `autopilot:<id>`, tags `["autopilot", "autopilot:<id>"]`), calls `createRun` with source `autopilot`, and sets the autopilot run to `accepted` with `task_id` and `task_run_id`. After commit it schedules the dispatch and publishes `autopilotRunAccepted`.
- **Dismiss:** `dismissProposal(autopilotRunId, { reason })` throws unless the row is `proposed`, then sets `dismissed` with `error = reason` and publishes `autopilotRunDismissed`. No task is touched.

### Auto path (opt-in)

`_fireAutoPath` does the same inserts as accept in one transaction, but writes the autopilot run directly as `auto_enqueued`. After commit it schedules the dispatch and publishes `autopilotRunAutoEnqueued`.

`createRun` publishes `taskRunCreated` as soon as its `INSERT` runs. On both the accept and the auto path that is inside the open transaction, before `COMMIT`.

### The suggest/auto gate

`acceptance_mode` is enforced in three places:

1. **DDL:** `CHECK (acceptance_mode IN ('suggest', 'auto'))` with `DEFAULT 'suggest'`.
2. **Rust:** `assert_auto_opt_in` in `src-tauri/src/commands/autopilots.rs` rejects `auto` on `create_autopilot`, and on `update_autopilot` when the request sets `acceptance_mode`, unless `explicitUserOptIn` is `true`. `save_auto_archive_rule` in `archive.rs` applies the same check.
3. **Runtime:** only `acceptance_mode = 'auto'` reaches `_fireAutoPath`. A suggest fire never writes `para_tasks`.

A new path that creates `para_tasks` from an autopilot fire must go through `fireAutopilot` or `acceptProposal`. Skipping them skips the gate.

### Dispatch

`_scheduleAutopilotDispatch` queues a microtask that imports `autopilot/dispatcher.mjs` and calls `dispatchAutopilotRun({ taskRunId, taskId, autopilotId, agentSlug, prompt, source })`. `agentSlug` is the autopilot's `agent_id`; the dispatcher strips a leading `agent_` before `resolveAgent`. Dispatcher rejections are swallowed by the scheduler.

`dispatchAutopilotRun`:

1. Registers an `AbortController` under the task run id.
2. Resolves the agent. Model: the `model` argument, else the agent's configured `model`, else the constant `BACKGROUND_MODEL_DEFAULTS.cron_default_model` in `config/constants.mjs`, else `DEFAULT_MODEL`. It routes the model with `routeModel`. It does not read the `cron_default_model` user preference.
3. Builds the prompt: the trimmed rendered title, else the agent's description or name, else `<prompt or "Autopilot task"> - triggered <source> at <ISO time>`.
4. Loads the background rule and path-grant snapshots and writes the "Dispatched by autopilot" system comment (failure ignored).
5. Calls `runPiSession` with `entrypoint: 'autopilot'`, `sessionType: 'cron'`, `userAvailable: false` and the dispatcher's abort signal. The context it passes in `deps.ctx` sets `options.effort: 'low'` and `options.preCreatedTaskRunId`, which is how `runPiAgentQuery` picks up the run. The request and conversation id are `autopilot_<taskRunId>`. Permissions come from `mintBackgroundRunPolicyContext` with the vault root as containment; see [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md). External MCP servers go through `filterCronUnsafeServers` first. The dispatcher builds its catalog with its own empty `activeMemoryBridges` map, so bridged memory calls from the run time out after 15 s ([memory-runtime.md](memory-runtime.md)).
6. On error, `finalizeDispatchError` returns if the run is already terminal. An abort, or a run already `cancelled`, becomes `cancelled`. `isAbortError` also counts any error named `AbortError` or whose message matches `/abort|cancel/i`, so such a failure is recorded as `cancelled`, not `failed`. Anything else becomes `failed` plus one `error` transcript row. The error is then rethrown to the scheduler.

`cancelAutopilotDispatch(taskRunId)` aborts the controller and returns whether one existed.

### Triggers

`registerSchedule` in `src-tauri/sidecar/autopilot/triggers.mjs` upserts a `cron_jobs` row with id `cron_autopilot_<triggerId>` and payload `{ type: 'autopilot', autopilotId, triggerId }`. No production code calls it, and no Tauri command creates `autopilot_triggers` rows; `list_autopilot_triggers` only reads them. The only rows that exist are the ones migration 0046 copied from the pre-split `autopilots` columns (`MIGRATION_0046_DATA_MIGRATE_TRIGGERS` in `src/db/migrations/runner.ts`, ids `atrig_<autopilot id>`). `registerWebhook` returns `{ ok: false }`. No code path in this tree writes a `cron_jobs` row with an `autopilot` payload, so a scheduled fire happens only if such a row already exists in the database.

When a cron job with an `autopilot` payload fires, `executeAutopilotIsolated` in `src-tauri/sidecar/cron/executor.mjs` calls `fireAutopilot(autopilotId, { triggerId, source: 'schedule' })` and returns a zero-cost result whose `result` JSON carries `autopilotRunId`, `status` and `title`. That runs in the cron host (`cron/cron-service.mjs`), which does not load `sdk-runner.mjs`. In that process no bus bridge, no default subscribers and no `message-log` `configure()` are registered, and the Rust cron reader ignores unknown event types (`CronRuntimeEvent::Unknown` in `src-tauri/src/sidecar/cron_service.rs`).

## The event bus

`src-tauri/sidecar/events/bus.mjs` is a synchronous, in-process pub/sub. `publish` calls each topic handler, then each wildcard handler, each in its own `try`/`catch`; a throwing handler is logged to stderr and does not stop the others or the publisher. Every publisher in `tasks/`, `events/` and `autopilot/` also wraps `publish` in `_publishSafe`, so a bus failure never breaks a database write. Nothing is persisted or replayed.

To list every publish site:

```bash
rg -n '_publishSafe\("' src-tauri/sidecar/tasks src-tauri/sidecar/events src-tauri/sidecar/autopilot
```

| Topic | Published by | Subscribers |
| --- | --- | --- |
| `taskRunCreated` | `createRun` | `sdk-runner.mjs` bridge |
| `taskRunStatusChanged` | `updateStatus` | `sdk-runner.mjs` bridge; `handleTaskRunStatusChanged` (run summary); `ensureTerminalSubscription` in `engine/pi-host-services.mjs` (terminal only, feeds the `lifecycle-ipc` adapter, whose `ipc.emit` is a diagnostic no-op) |
| `taskRunMessageAppended` | `appendMessage` | `sdk-runner.mjs` bridge |
| `comment:created` | `createComment` | `handleCommentCreated` (mentions) |
| `mention:created` | `handleCommentCreated` | none |
| `autopilotRunProposed`, `autopilotRunAutoEnqueued`, `autopilotRunAccepted`, `autopilotRunDismissed`, `autopilotRunSkipped` | `autopilot/runner.mjs` | none |

`sdk-runner.mjs` registers the default subscribers (`initDefaultSubscribers` in `events/subscribers.mjs`, idempotent) and the three bridge subscriptions at module load. The bridge forwards each task-run payload to stdout as `{ type: <topic>, ...payload }`. For `taskRunMessageAppended` it renames the inner `type` field to `messageType`, because `type` is the outer tag of `SidecarEvent`.

## Rust side

### Sidecar commands

Rust sends these `SidecarCommand` variants (`src-tauri/src/sidecar/types.rs`); `sdk-runner.mjs` handles them. Full inbound inventory: [sidecar-command-reference.md](sidecar-command-reference.md).

| Command | Sent by | Target | Sidecar handler does | Reply |
| --- | --- | --- | --- | --- |
| `cancelTaskRun { runId }` | `cancel_task_run` | every registry sidecar (`broadcast_command`) | `updateStatus(runId, 'cancelled')`, then `cancelAutopilotDispatch(runId)`; errors are logged | none |
| `createTaskComment { taskId, authorType, authorId?, bodyMd, kind?, taskRunId? }` | `create_task_comment` | every registry sidecar | `createComment(...)` | `taskCommentCreated` (no `SidecarEvent` variant; ignored by Rust) |
| `fireAutopilot { id, autopilotId, source }` | `fire_autopilot_now` (`source = 'manual'`) | `__system__` sidecar | `fireAutopilot` | `autopilotFired { id, success, error? }` |
| `acceptAutopilotProposal { id, autopilotRunId }` | `accept_autopilot_proposal` | `__system__` sidecar | `acceptProposal` | `autopilotProposalAccepted { id, success, error? }` |
| `dismissAutopilotProposal { id, autopilotRunId, reason? }` | `dismiss_autopilot_proposal` | `__system__` sidecar | `dismissProposal` | `autopilotProposalDismissed { id, success, error? }` |
| `cancelAutopilotDispatch { runId }` | nothing in Rust | none | `cancelAutopilotDispatch` | `autopilotDispatchCancelled` (no `SidecarEvent` variant) |

`broadcast_command` (`src-tauri/src/sidecar/registry/mod.rs`) sends the line to every registered sidecar that has a command channel. For `create_task_comment` every receiving sidecar runs `createComment`, so each live sidecar inserts its own copy of the comment and its mentions. For `cancel_task_run` the first sidecar to run `updateStatus` writes `cancelled`; the others find the run already `cancelled` and return without writing. The cron host is not in the registry, so `cancel_task_run` cannot abort a dispatch running there (an `auto` autopilot fired on schedule); it only marks the row `cancelled`, and the lifecycle's later `completeRun` fails the transition check and is logged.

The three autopilot commands go through `forward_autopilot_request_with_timeouts` in `autopilots.rs`: `get_or_spawn("__system__")`, wait up to 30 s for ready, then `send_command_with_response` with a 10 s timeout. The acknowledgment must carry the same request id and the expected `type`, and `success: true`; anything else becomes an `Err` string. A transport result of `CONTROL_INDETERMINATE:` or a closed response channel becomes "Autopilot command outcome is unknown … Refresh the run list before retrying." `routing.rs` routes the three acknowledgments to the waiting command and never emits them to a window. The acknowledgment comes after the synchronous database work; the agent dispatch runs afterwards.

### Tauri commands

All are registered in `src-tauri/src/lib.rs`. Read commands return an empty list (or `None`) when the table does not exist yet. Full command inventory: [tauri-command-surface.md](tauri-command-surface.md).

| Command | File | Does |
| --- | --- | --- |
| `list_task_runs(taskId)` | `commands/task_runs.rs` | All runs for a task, newest first |
| `get_active_task_runs(taskId)` | `commands/task_runs.rs` | Runs in `queued`, `dispatched`, `running` |
| `list_task_run_messages(runId, sinceSeq?)` | `commands/task_runs.rs` | Transcript rows with `seq > sinceSeq` (default `-1`), ascending |
| `cancel_task_run(runId)` | `commands/task_runs.rs` | Broadcasts `cancelTaskRun`; always returns `Ok` |
| `list_task_comments(taskId)` | `commands/task_comments.rs` | Comments ascending by `created_at` |
| `create_task_comment(taskId, authorType, authorId?, bodyMd, kind?, taskRunId?)` | `commands/task_comments.rs` | Validates, then broadcasts `createTaskComment`. Has no `parentId` parameter. Writes nothing itself and returns `Ok` without waiting for the sidecar |
| `list_activity(taskId)` | `commands/activity.rs` | Derived timeline, newest first |
| `list_mentions(recipientType, recipientId)` | `commands/mentions.rs` | Unread first, then newest first |
| `mark_mention_read(id)` | `commands/mentions.rs` | Sets `is_read = 1` |
| `list_autopilots(projectId?, includeArchived?)`, `get_autopilot(id)`, `list_autopilot_triggers(autopilotId)`, `list_autopilot_proposals()` | `commands/autopilots.rs` | Direct reads |
| `create_autopilot(req)`, `update_autopilot(id, req)` | `commands/autopilots.rs` | Direct writes with validation and the opt-in gate |
| `pause_autopilot(id)`, `archive_autopilot(id)` | `commands/autopilots.rs` | Set `status` to `paused` / `archived`. There is no hard delete |
| `fire_autopilot_now(autopilotId)`, `accept_autopilot_proposal(autopilotRunId)`, `dismiss_autopilot_proposal(autopilotRunId, reason?)` | `commands/autopilots.rs` | Forward to `__system__` and wait for the acknowledgment |

`list_task_run_messages` maps column 8 (`is_error`) and column 9 (`created_at`) to the opposite fields in `row_to_task_run_message`. Every row fails to parse, is logged as `Row parse error` and is dropped, so the command returns an empty list.

### Window events

`route_event_to_window` in `src-tauri/src/sidecar/registry/routing.rs` handles the three task-run variants before per-conversation routing and broadcasts them to all windows through the stored `AppHandle`:

| `SidecarEvent` | Window channel | Payload |
| --- | --- | --- |
| `TaskRunCreated` | `orion://taskRun/created` | `{ runId, taskId, agentId, createdAt, source }`, emitted at once |
| `TaskRunStatusChanged` | `orion://taskRun/statusChanged` | `{ runId, status, previousStatus }`, emitted at once |
| `TaskRunMessageAppended` | `orion://taskRun/messageAppended` | `{ runId, messages: [{ seq, type, tool, inputJson, outputJson, content, isError, createdAt }] }`, batched |

The batcher keeps a per-run buffer. `start_task_run_message_flusher`, started once from `lib.rs`, drains it every 50 ms (`TASK_RUN_FLUSH_MS`) and emits one event per run. Runs are never merged into one event. The batched message uses `type` again, not `messageType`.

Only sidecars in the registry reach this code. The cron host has its own reader (see "Triggers"). The full window-event inventory is in [ipc-event-reference.md](ipc-event-reference.md).

The frontend wrappers also define listeners for `orion://taskComment/created`, `orion://mention/created` and `orion://autopilotRun/{proposed,accepted,dismissed}`. No Rust code emits those channels. Check with:

```bash
rg -n "taskComment/created|mention/created|autopilotRun/" src-tauri src
```

## Frontend

| File | Role |
| --- | --- |
| `src/lib/ipc/taskRuns.ts` | Typed wrappers for the four task-run commands, `TASK_RUN_EVENT_NAMES`, and `subscribeTaskRunEvents({ onCreated, onStatusChanged, onMessageAppended })` |
| `src/components/canvas/background-tasks/useBackgroundRuns.ts` | Builds the Background tasks rail from `created` and `statusChanged` events received while mounted. It does not load earlier runs. A `statusChanged` for an unknown run inserts a minimal record. Agent name and provider come from `useAgents`, matching `agentId` by id, by slug, or as `agent_<id>` |
| `src/hooks/useDedupedMessages.ts` | For one run: hydrates with `listTaskRunMessages`, merges live `messageAppended` batches keyed by `seq`, lets a persisted row replace a live one, and refetches when a batch skips a `seq`. `frozen: true` skips the live subscription |
| `src/components/canvas/background-tasks/RunActivityView.tsx`, `taskRunActivityAdapter.ts` | Render the merged transcript in the panel |
| `src/components/canvas/background-tasks/BackgroundTasksPanel.tsx` | The panel, rendered by `src/components/canvas/ToolPanelView.tsx` |
| `src/lib/ipc/taskComments.ts`, `mentions.ts`, `autopilots.ts`, `activity.ts` | Typed wrappers and listener helpers for the comment, mention, autopilot and activity commands |

No component imports `taskComments.ts`, `mentions.ts`, `autopilots.ts` or `activity.ts`, and no component calls `cancelTaskRun`. Check with:

```bash
rg -n "ipc/(taskComments|mentions|autopilots|activity)|cancelTaskRun\(" src -g '!src/lib/ipc/**'
```

## Failure behaviour

| Situation | What happens |
| --- | --- |
| Invalid run transition | `updateStatus` throws. Lifecycle and dispatcher callers catch and log it |
| Bus subscriber throws | Logged to stderr; other subscribers and the database write are unaffected |
| `ORION_DB_PATH` unset | `runs.mjs`, `comments.mjs`, `runner.mjs` and `triggers.mjs` throw. `message-log.mjs` drops the batch. `subscribers.mjs` logs and returns |
| Sidecar exits with rows still buffered | Rows appended in the last flush interval are lost; `sdk-runner.mjs` does not call `shutdown()` |
| Missed live batch in the UI | `useDedupedMessages` sees a `seq` jump and refetches through `list_task_run_messages`, which currently returns an empty list (see "Tauri commands"), so the missed rows are not recovered |
| Comment with `parentId` | `createComment` throws; the Tauri command has no such parameter |
| `cancel_task_run` with no live sidecar | No-op; still returns `Ok` |
| `create_task_comment` with no live sidecar | The broadcast reaches nobody, nothing is written, and the command still returns `Ok` |
| Opening a run's transcript after rows were streamed | Hydration goes through `list_task_run_messages`, which returns an empty list, so only batches that arrive while the view is mounted are shown |
| `manage_task_run` `cancel` (MCP tool) | `completeRun(runId, { status: 'cancelled' })` only; it does not abort an autopilot dispatch |
| Autopilot command times out or the channel closes | The command returns an "outcome is unknown" error |

## Changing this safely

- **New run writer or status change:** call `createRun`, `updateStatus` or `completeRun`. They publish the events and the run-summary comment depends on them.
- **New transcript writer:** call `appendMessage`. Keep `type` inside the table's `CHECK`. Never insert into `task_run_messages` directly; a second `seq` source breaks the no-gap rule and makes the UI refetch on every batch.
- **New status or source value:** change the migration `CHECK`, `ALL_STATES` / `ALL_SOURCES` and `ALLOWED_TRANSITIONS` in `runs.mjs`, the Rust structs, and the TS unions in `src/lib/ipc/taskRuns.ts` together.
- **New window event from a bus topic:** add a bridge subscription in `sdk-runner.mjs`, a `SidecarEvent` variant, a `routing.rs` arm, the exhaustive match in `src-tauri/src/sync/protocol/event_router.rs` and the arms in `manager.rs`. `events.rs` and `sdk-runner.mjs` are SHA-256 pinned files. Naming rules: [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md).
- **New autopilot entry point:** go through `fireAutopilot` or `acceptProposal`, so the suggest/auto gate and the concurrency policy apply.
- **Threaded comments:** `parent_id` exists in the schema, but `createComment`, the sidecar command and the Tauri command all reject or omit it.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/tasks/runs.mjs` | Run rows and the state machine |
| `src-tauri/sidecar/tasks/message-log.mjs` | Transcript `seq` allocation, batching and flush |
| `src-tauri/sidecar/tasks/comments.mjs` | Comment rows |
| `src-tauri/sidecar/events/bus.mjs` | In-process pub/sub |
| `src-tauri/sidecar/events/subscribers.mjs` | Mention extraction and run-summary comments |
| `src-tauri/sidecar/events/redact.mjs` | Secret and home-path scrubbing |
| `src-tauri/sidecar/mentions/parser.mjs` | `@user` / `@agent:slug` parsing and resolution |
| `src-tauri/sidecar/autopilot/runner.mjs` | Fire, accept, dismiss, concurrency, suggest/auto paths |
| `src-tauri/sidecar/autopilot/dispatcher.mjs` | Running an accepted or auto-enqueued run on Pi |
| `src-tauri/sidecar/autopilot/triggers.mjs` | Schedule-trigger to `cron_jobs` helpers |
| `src-tauri/sidecar/engine/pi-query-lifecycle.mjs` | Moving a run to `running` and finalizing it |
| `src-tauri/sidecar/engine/pi-session.mjs` | Tool transcript rows |
| `src-tauri/sidecar/sdk-runner.mjs` | Bus bridge and the stdin command handlers |
| `src-tauri/sidecar/memory/tools.mjs` | `manage_task_run` and `create_task_comment` MCP tools |
| `src-tauri/src/commands/task_runs.rs`, `task_comments.rs`, `mentions.rs`, `activity.rs`, `autopilots.rs` | Tauri commands |
| `src-tauri/src/sidecar/registry/routing.rs` | Window broadcast and the 50 ms message batcher |
| `src/db/migrations/runner.ts` | Executed DDL (0045, 0046, 0051) |
| `src/lib/ipc/taskRuns.ts`, `src/hooks/useDedupedMessages.ts`, `src/components/canvas/background-tasks/` | Frontend listeners and the Background tasks panel |

## Related docs

- [agents-as-first-class-entities.md](agents-as-first-class-entities.md): agent folders, the `agents` table, `agents/resolver.mjs`
- [cron-engine-routing.md](cron-engine-routing.md): cron dispatch, including the `autopilot` payload branch
- [ai-with-you-gate.md](../design/reference/ai-with-you-gate.md): the rules behind `acceptance_mode`
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): background run policy for autopilot dispatch
- [sidecar-overview.md](sidecar-overview.md): the sidecar process and query lifecycle
- [sidecar-command-reference.md](sidecar-command-reference.md), [tauri-command-surface.md](tauri-command-surface.md), [ipc-event-reference.md](ipc-event-reference.md): full command and event inventories
