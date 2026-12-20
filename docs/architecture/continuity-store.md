> Last verified against code: **2026-11-11**.

# Continuity record store

`src-tauri/sidecar/continuity/` keeps one structured JSON record per conversation (objective, directives, decisions, pending actions, compaction summaries, recent exchange) on disk, and renders it into a prompt block when a fresh Pi session is built. This doc covers the record shape, where records live, who writes and reads them, how they reach the system prompt, retention, deletion and failure behaviour. Read it before changing anything under `continuity/` or any caller that passes `getContinuityRoot`. The Pi JSONL transcript and the SQLite rows are separate stores with their own laws: see [conversation-storage.md](conversation-storage.md). The per-query flow that hosts these calls is in [sidecar-overview.md](sidecar-overview.md); Pi session construction (`engine/pi-session-host.mjs`) is in [engine-module-map.md](engine-module-map.md); legacy history resolution is in [sessions-runtime.md](sessions-runtime.md); hooks are in [hooks.md](hooks.md).

The continuity record is recovery context only. It is not the model's memory (that is the Pi JSONL) and not the app's record of the conversation (that is SQLite).

## Modules

| File | Owns |
| --- | --- |
| `continuity/schema.mjs` | `SCHEMA_VERSION`, the `CAP_*` limits, `emptyRecord()`, `normalize()`. Pure, no I/O. |
| `continuity/store.mjs` | Root resolution, id validation, file paths, `loadContinuity`, `saveContinuity`, `mergeContinuity`, `updateContinuity`, `recordCompactSummary`, `recordCompactEvent`, `recordSubagentContinuity`, `deleteContinuity`, `pruneCompactEvents`, `pruneSubagents`. |
| `continuity/extractors.mjs` | `extractFromTranscript(turns)`: heuristic extraction of decisions, actions, questions, directives, files and verification commands from transcript turns. Pure. |
| `continuity/formatter.mjs` | `formatContinuityPrompt(record, { mode })` and `isEmptyContinuity(record)`. Pure. |

List every module outside the folder that imports it:

```bash
rg -n "continuity/(store|formatter|extractors|schema)\.mjs" src-tauri/sidecar -g '!continuity/**' -g '!node_modules'
```

## Root resolution

The sidecar resolves the root once at boot. `main()` in `sdk-runner.mjs` sets the module-level `continuityRoot` from `resolveContinuityRootFromEnv()` (`cleanup-conversation.mjs`) and passes it to `configureConversationContext` (the `_configure` export of `query/conversation-context.mjs`). The closure `getContinuityRoot` returns that value and is threaded into every chat query.

`resolveContinuityRootFromEnv()` resolves in this order:

1. `ORION_CONTINUITY_ROOT`, returned verbatim when non-empty. It is not passed through `assertSafeRoot`.
2. `ORION_APP_DATA_DIR`, passed to `resolveContinuityRoot({ appDataDir })`, which returns `<appDataDir>/continuity`.
3. Neither set: `null`. Every consumer treats `null` as "continuity off" and does nothing.

`resolveContinuityRoot` (`store.mjs`) throws `ContinuityRootError` when the root resolves inside `process.cwd()` or contains a path segment named `thoughts`, `.workflow` or `prompts`. `resolveContinuityRootFromEnv` catches that and returns `null`, so a bad root disables continuity silently. `resolveContinuityRoot` also accepts a `profileRoot` (preferred over `appDataDir`), but no production caller passes one, so records are not profile-scoped.

The Rust spawn path sets `ORION_APP_DATA_DIR` to `dirs::data_dir()/com.orionagent.app` (`src-tauri/src/sidecar/config.rs`), so the production root is `{appData}/continuity`. The host environment is cleared and rebuilt from `NONSECRET_HOST_FIELDS` and `SECRET_HOST_FIELDS` in the same file; `ORION_CONTINUITY_ROOT` is in neither list, so a Rust-launched sidecar never sees it. The Rust delete path does read it (see Deletion). Setting it therefore makes the writer and the deleter use different directories. Variable details: [environment-variables.md](../development/environment-variables.md).

Which entrypoints get a root:

| Entrypoint | `getContinuityRoot` |
| --- | --- |
| Every `query` stdin command (`dispatchQueryCommand` in `sdk-runner.mjs`, then `handleQueryInternal` in `query/handler.mjs`) | The shared closure from `sdk-runner.mjs` |
| Cron (`cron/executor.mjs`), autopilot (`autopilot/dispatcher.mjs`), CCW subqueries (`ccw/services/ccw-subquery.mjs`) | `null` |

Regenerate the `null` list with `rg -n "getContinuityRoot: null" src-tauri/sidecar`.

The per-query closure gates injection and compaction persistence only. The transcript mirror uses the module-level root set by `configureConversationContext` and is gated separately (see Writers).

## On-disk layout

| Path under the root | Content | Written by |
| --- | --- | --- |
| `conversations/{conversationId}.json` | The conversation record | `saveContinuity` (via `updateContinuity`) |
| `subagents/{conversationId}/{subagentRunId}.json` | One child record per subagent run | `recordSubagentContinuity` (not reached in production; see Writers) |
| `tmp/{conversationId}.{16 hex}.json` | Staging file for a parent write | `saveContinuity` |
| `tmp/sub-{conversationId}-{subagentRunId}.{16 hex}.json` | Staging file for a child write | `recordSubagentContinuity` |

Every write goes to `tmp/` first and is then renamed into place. If the write or rename fails, the staging file is unlinked (best effort) and the error propagates.

Ids pass `validateId` before any path is built: a string of 1 to 128 characters matching `[A-Za-z0-9][A-Za-z0-9._-]*`, with no `..`. A failing id throws `ContinuityIdError`. `assertChildOf` then rejects any path that escapes the root.

## Record shape

`emptyRecord()` in `schema.mjs` is the canonical shape. Files are compact JSON (`JSON.stringify` with no indent). `normalize()` runs on every load and every save: it drops malformed entries, coerces enums to defaults, caps strings and arrays, and enforces the total-size cap.

| Field | Entry shape | Array cap | Defaults on coercion |
| --- | --- | --- | --- |
| `schemaVersion` | number | | `SCHEMA_VERSION` (1) |
| `conversationId` | string or null | | forced to the requested id on load and save |
| `sdkSessionId` | string or null | | no current writer |
| `createdAt`, `updatedAt` | ISO string | | `updatedAt` is reset on every save |
| `engines` | `'claude'` or `'pi'` | | other values dropped |
| `currentObjective` | string | | |
| `userDirectives` | string | 16 | |
| `sourceOfTruth` | `{ kind, path }` | 16 | `kind` defaults to `doc` |
| `decisions` | `{ id, text, source, ts }` | 32 | `source` in user, assistant, compact, system; default `system` |
| `filesTouched` | `{ path, operations, lastTouchedAt }` | 64 | `operations` subset of read, write, edit |
| `artifacts` | `{ path, kind, status }` | 32 | `kind` default `doc`, `status` default `draft` |
| `pendingActions` | `{ id, text, owner, status }` | 32 | `owner` default `agent`, `status` default `pending` |
| `openQuestions` | `{ id, text, blocking }` | 16 | |
| `verification` | `{ command, status, ts }` | 32 | `status` in passed, failed, not_run; default `not_run` |
| `compactSummaries` | `{ trigger, engine, summary, ts }` | 8 | `trigger` default `auto`, `engine` default `claude` |
| `compactEvents` | `{ phase, engine, trigger, ts }` | 32 | entry dropped unless `phase` is start or end and `engine` is claude or pi; `trigger` default `unknown` |
| `recentExchange` | `{ role, content, ts }` | 16 | `role` default `assistant` |

String caps: `CAP_STRING` (200 characters) for ids, paths, timestamps and the objective; `CAP_BODY` (4000 characters) for text bodies, directives, commands and summaries. Array overflow keeps the newest entries (trims from the front).

`CAP_TOTAL_BYTES` is 256 KB. When the serialized record is larger, `enforceTotalSize` removes the oldest entry of the first non-empty array in this order until it fits: `recentExchange`, `compactEvents`, `compactSummaries`, `decisions`, `filesTouched`, `verification`.

`engines` and `compactSummaries` still accept `'claude'` on read so records written before the Pi-only runtime keep their entries. Narrowing `VALID_ENGINES` would drop `compactEvents` entries and `engines` values from existing records on their next write ([ADR-008](../adr/ADR-008-pi-only-runtime.md)).

Child records written by `recordSubagentContinuity` use the same shape, with `conversationId` set to the parent id and an extra `subagentRunId` field set on every write.

## Write path

### Serialization and merge

All parent writes go through `updateContinuity(root, conversationId, mutator)`:

1. Validate the id.
2. Queue behind the previous write for the key `${root}::${conversationId}` (an in-process promise chain in `_chains`).
3. `loadContinuity` the current record.
4. Call `mutator(base)`. It returns a patch or a full record.
5. `mergeContinuity(base, patch)`, then `saveContinuity`.
6. Release the chain and drop the map entry if this write was the tail.

`mergeContinuity` rules:

| Fields | Merge |
| --- | --- |
| `currentObjective` | patch wins when non-empty |
| `conversationId`, `sdkSessionId` | patch wins when truthy |
| `createdAt` | base wins |
| `engines`, `userDirectives` | string union |
| `decisions`, `pendingActions`, `openQuestions` | keyed by `id`; entries without an id are keyed by `text` plus `ts`; on a duplicate key the later `ts` wins |
| `verification` | as above, fallback key `command` plus `ts` |
| `filesTouched` | keyed by `path`; operations unioned; later `lastTouchedAt` wins |
| `sourceOfTruth`, `artifacts` | keyed by `path`; patch wins |
| `compactSummaries`, `compactEvents`, `recentExchange` | appended (base then patch), then capped by `normalize` |

Because the three append fields concatenate, a mutator that wants to append returns only the new entries. Returning the base array again duplicates it. To replace an append field, mutate `base` inside the mutator and return an empty array for that field; `pruneCompactEvents` does this.

The mutex is per process. Subagent child records use a separate chain map (`_subagentChains`, key `${root}::sub::${parentId}::${runId}`), so child writes never wait on parent writes. Nothing serializes writes across processes.

### Writers

| Writer | Trigger | What it writes |
| --- | --- | --- |
| `_mirrorToContinuity` (`query/conversation-context.mjs`) | End of `recordPiCompletedTurn` once the turn is recorded (a duplicate request id returns `'duplicate'` before the mirror), which `engine/pi-query-lifecycle.mjs` calls after a successful interactive chat turn (`shouldMirrorPiTurn`: chat entrypoint, user available, not a `NON_INTERACTIVE_PI_SESSION_TYPES` session, no error) | `extractFromTranscript` over the whole in-memory turn list, plus `'pi'` added to `engines` |
| `persistPiCompactEvent` (`engine/pi-session.mjs`) | Pi `compaction_start` and `compaction_end` events | One `compactEvents` entry via `recordCompactEvent`, `engine: 'pi'` |
| `persistPiCompactSummary` (`engine/pi-session.mjs`) | Pi `compaction_end` when not aborted and the trimmed `result.summary` is non-empty | One `compactSummaries` entry via `recordCompactSummary`, `engine: 'pi'` |
| `persistSubagentContinuity` (`engine/pi-subagent-runner.mjs`) | End of `runSubagent`, when `options.getContinuityRoot` returns a root and both `conversationId` and `toolId` are set. No `runSubagent` caller passes `getContinuityRoot` (`sharedOpts` in `engine/pi-tools.mjs`, and the option objects in `engine/pi-chain-executor.mjs` and `engine/pi-parallel-executor.mjs`), so this writer returns early today and no `subagents/` records are created. | A child record (objective `Subagent {agent}: {task}`, one result decision) and one parent decision with id `subagent-{toolId}` |

`recordUserMessage`, `recordAssistantMessage` and `recordToolResult` in `query/conversation-context.mjs` also call `_mirrorToContinuity`, but no production module calls them.

`recordCompactEvent` and `recordCompactSummary` map any trigger outside `manual`, `auto`, `provider` to `'unknown'`. The Pi handlers pass `event.reason` as the trigger.

Every writer is fire-and-forget. The mirror runs in a detached async block; the Pi handlers chain `.catch` on the store import. A failed write logs a warning and never blocks the turn, the UI event or the transcript mirror.

What the extractor finds (`extractors.mjs`):

| Field | Source |
| --- | --- |
| `decisions` | Lines starting `DECISION:`, or containing "we will", "decided", "agreed to" |
| `pendingActions` | Lines starting `TODO:`, `Next:`, `Follow-up:`, or an unchecked `- [ ]` item |
| `openQuestions` | Lines starting `QUESTION:`, or a user line ending in `?` |
| `userDirectives` | User lines containing must, never, always, don't |
| `filesTouched` | `tools[]` entries named `Read`, `Edit`, `Write` with `input.file_path` |
| `verification` | `tools[]` entries named `Bash` whose `input.command` matches a test or check pattern (vitest, npm test, jest, pytest, tsc, cargo test/check/clippy, eslint) |
| `recentExchange` | Every turn with a string `role` and `content` |

The extractor always returns `currentObjective: null`, empty `artifacts` and empty `compactSummaries`. It never marks an action done: a checked `- [x]` line is skipped, and an earlier pending entry with the same text stays in the record until the cap trims it. Turns written by `recordPiCompletedTurn` carry tool entries with `name`, `result` and `isError` only (`normalizeToolUses`), so the `filesTouched` and `verification` rules find nothing on the live mirror path. No production writer sets `currentObjective` on a parent record, `sourceOfTruth`, `artifacts` or `sdkSessionId`.

The mirror re-extracts the whole in-memory turn list on every recorded turn and returns it as the patch. Extracted decisions carry `id: null` and the turn timestamp; extracted actions and questions carry `id: null` and no `ts`. In both cases the `text` plus `ts` fallback key is stable across mirrors, so repeats collapse. `recentExchange` is an append field, so each mirror appends the earlier turns again; the record holds repeated exchange entries until `CAP_RECENT_EXCHANGE` (16) trims them, and those repeats are rendered into the prompt block.

## Read path: injection into a query

The only production reader that injects a record is `runPiEngineFresh` in `engine/pi-session-host.mjs`, which builds a new Pi session. It chooses the `crossEngineContext` passed to `buildOrionSystemPrompt`:

1. A project-switch seed payload, if present, wins and continuity is not read.
2. A recognized legacy conversation with no usable Pi session files resolves durable legacy history; the turns are rendered with `buildCrossEngineContext` (`engine/pi-session-manager.mjs`) and continuity is not read.
3. Otherwise, when `deps.getContinuityRoot()` returns a root, it calls `loadContinuity(root, piConversationId)`. A record that is not empty per `isEmptyContinuity` is rendered with `formatContinuityPrompt(record, { mode: 'pi-cross-engine' })` and used. The log line is `[pi][cross-engine] Using structured continuity`.
4. If nothing was chosen and the host has conversation history, it falls back to `buildCrossEngineContext(conversationHistory)`.

Step 3 does not check whether a usable Pi JSONL exists for the conversation, so a resumed Pi session also receives the block. When the JSONL is missing or unusable for a non-legacy conversation, `runPiEngineFresh` first reseeds `conversationHistory` from the SQLite tail (`legacyHistoryFallback`) or the conversation-context cache; a non-empty continuity record still wins over that history in step 3, so the model sees the record (at most 16 `recentExchange` entries) instead of the reseeded turns. A warm session reused from the live-session cache does not go through `runPiEngineFresh` and is not re-injected. The `pi-cross-engine` header text always states that the conversation was started in a different engine, whatever its history. When the query carries a system-prompt override, `buildOrionSystemPrompt` is not called and the block is not used. A load or render failure logs `Structured continuity load failed (falling back)` and continues to step 4.

`isEmptyContinuity` ignores `engines` and `compactEvents`. A record holding only compaction lifecycle events counts as empty and is not injected.

### Formatter modes

| Mode | Layout | Production caller |
| --- | --- | --- |
| `pi-cross-engine` | Plain-text sections between `---` rules, headed "Previous Conversation Context (cross-engine)". Omits `sourceOfTruth` and `artifacts`. | `runPiEngineFresh` |
| `claude-stale-session` | `<continuity reason="stale-session-recovery">` block with one tag per section. Also the default for an unknown mode. | `buildContextSummary` (`query/conversation-context.mjs`), which has no production caller |
| `claude-session-start` | Same layout, `reason="session-start"` | `createSessionStartHook` (`hooks/lifecycle-hooks.mjs`), which nothing imports |

Output is capped at `FORMATTER_OUTPUT_CAP_BYTES` (16 KB). An oversize render is cut at a line boundary and ends with `... (truncated)`; it is not re-rendered, so the cut falls on the last sections rendered (compact summaries and recent exchange). An empty record renders `''`, and callers must not inject a placeholder.

### Readers that do not inject

- `ContextSummaryUpdated` in `src-tauri/src/sidecar/events.rs` carries an optional `ContinuitySnapshot`, and `src/lib/ipc/session.ts` types it. No sidecar module emits `contextSummaryUpdated` (`rg -n "contextSummaryUpdated" src-tauri/sidecar`), and `src/hooks/useNotificationListener.ts` ignores the field. Event details: [ipc-event-reference.md](ipc-event-reference.md).
- `hooks/lifecycle-hooks.mjs` reads and writes continuity in `createSessionStartHook` and `createPreCompactHook`, but no production module imports it.

## Retention

- Per-field array caps and the 256 KB total cap apply on every write (see Record shape). There is no time-based expiry.
- `pruneCompactEvents` (defaults `DEFAULT_COMPACT_EVENTS_MAX_COUNT` 50, `DEFAULT_COMPACT_EVENTS_MAX_BYTES` 256 KB) and `pruneSubagents` (defaults `DEFAULT_SUBAGENT_MAX_CHILDREN` 20, `DEFAULT_SUBAGENT_MAX_BYTES` 1 MB, oldest by mtime first) exist and are tested, but nothing in production calls them. The schema cap of 32 `compactEvents` is the bound that applies today.
- A record lives until its conversation is deleted.

## Deletion

The live path is Rust. `delete_conversation` (`src-tauri/src/commands/conversation/crud.rs`) kills the conversation's sidecar, deletes the database rows, then calls `cleanup_conversation_files`. That function uses `ORION_CONTINUITY_ROOT` from the app's own environment when set, else `vault::paths::app_data_dir()/continuity`, and removes:

1. `conversations/{conv}.json`
2. `subagents/{conv}/` recursively
3. every `tmp/` file whose name starts with `{conv}.` or `sub-{conv}-`

It skips cleanup for an empty id or one with any byte outside ASCII letters, digits, `-` and `_`. That is narrower than `validateId`, which also allows `.`. Every removal is best effort and logged; failures never fail the delete. The deletion law itself is in [conversation-storage.md](conversation-storage.md).

`deleteContinuity` in `store.mjs` removes the same three sets and clears the conversation's entries from both mutex maps. Its only caller is `cleanupConversation` (`cleanup-conversation.mjs`), reached from the `cleanup_conversation` stdin case in `sdk-runner.mjs`, which nothing in Rust or the frontend sends. Keep the Rust function and `deleteContinuity` covering the same paths.

## Failure behaviour

| Operation | On failure |
| --- | --- |
| `loadContinuity` | Never throws. Missing file, bad JSON or invalid id returns `emptyRecord(conversationId)`; non-ENOENT failures go to the optional logger, which no production caller passes, so a corrupt file is treated as empty without a log line. The next `updateContinuity` then overwrites the corrupt file with the empty record plus its patch. |
| `saveContinuity` | Throws on an invalid id or file-system error. The staging file is unlinked. |
| `updateContinuity` | Throws `ContinuityIdError` on an invalid id, and rethrows mutator or save errors after releasing the chain. |
| `recordCompactSummary`, `recordCompactEvent`, `recordSubagentContinuity` | Throw `TypeError` on bad arguments, `ContinuityIdError` on an invalid id, and propagate store errors. `recordSubagentContinuity` returns `null` without writing when either id is missing. |
| `deleteContinuity` | Throws only on a bad root or id; per-file errors are collected in `errors[]`. |
| `pruneCompactEvents`, `pruneSubagents` | Never throw; they log and return counts. |
| `resolveContinuityRoot` | Throws `ContinuityRootError`; the env resolver turns that into `null`. |

Every production caller catches and logs, so a broken continuity store degrades to the legacy context paths and never fails a query.

## Changing the store safely

- Add a field in three places: `emptyRecord`, a coercer in `normalize`, and `mergeContinuity`. A field missing from `normalize` is dropped on the next save.
- Add a renderable field to `isEmptyContinuity` as well, or a record holding only that field is never injected.
- If the UI should see the field, update `ContinuitySnapshot` in `src-tauri/src/sidecar/events.rs` and the TS type in `src/lib/ipc/session.ts`. `events.rs` is SHA-256 pinned in `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json` (checked by `src-tauri/sidecar/scripts/verify-active-db-authority-dormancy.mjs`), so that change needs its own reviewed update.
- Do not narrow `VALID_ENGINES` or `VALID_COMPACT_TRIGGERS`; existing records would lose entries on their next write.
- Append-field mutators return only new entries (see Serialization and merge).
- A new on-disk path must also be removed by `cleanup_conversation_files` in `crud.rs` and by `deleteContinuity`, or deleted conversations leave data behind.
- A new entrypoint that should read or write continuity must receive the shared `getContinuityRoot` closure rather than resolving its own root.
- Run `npm run harness:check` (`scripts/check-harness-continuity.mjs`). It requires Node 22 and runs the Vitest gates listed in its `GATES` array: `tests/unit/sidecar/continuity/` plus the conversation-context, lifecycle-hook, Pi session, Pi session-manager, run-pi-engine, subagent-runner, cleanup and `useNotificationListener` specs. Every gate runs; on any failure it exits 1 and names the first failing gate on the last stdout line.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/continuity/schema.mjs` | Record shape, caps, `normalize` |
| `src-tauri/sidecar/continuity/store.mjs` | Root, paths, load, save, merge, mutex, record helpers, delete, prune |
| `src-tauri/sidecar/continuity/extractors.mjs` | Transcript heuristics |
| `src-tauri/sidecar/continuity/formatter.mjs` | Prompt rendering, `isEmptyContinuity` |
| `src-tauri/sidecar/cleanup-conversation.mjs` | `resolveContinuityRootFromEnv`, `cleanupConversation` |
| `src-tauri/sidecar/sdk-runner.mjs` | Boot-time root resolution, `getContinuityRoot` closure |
| `src-tauri/sidecar/query/conversation-context.mjs` | `_mirrorToContinuity`, `buildContextSummary` |
| `src-tauri/sidecar/engine/pi-session.mjs` | `persistPiCompactEvent`, `persistPiCompactSummary` |
| `src-tauri/sidecar/engine/pi-session-host.mjs` | Injection in `runPiEngineFresh` |
| `src-tauri/sidecar/engine/pi-subagent-runner.mjs` | `persistSubagentContinuity` |
| `src-tauri/src/commands/conversation/crud.rs` | `cleanup_conversation_files` (live deletion) |
| `scripts/check-harness-continuity.mjs` | `npm run harness:check` gate runner |

## Related docs

- [conversation-storage.md](conversation-storage.md): Pi JSONL versus SQLite, and the deletion law
- [sidecar-overview.md](sidecar-overview.md): query lifecycle
- [engine-module-map.md](engine-module-map.md): Pi session construction and the live-session cache
- [sessions-runtime.md](sessions-runtime.md): legacy history resolution
- [hooks.md](hooks.md): hook inventory, including the unregistered `lifecycle-hooks.mjs`
- [ipc-event-reference.md](ipc-event-reference.md): `contextSummaryUpdated`
- [environment-variables.md](../development/environment-variables.md): `ORION_APP_DATA_DIR`, `ORION_CONTINUITY_ROOT`
- [ADR-008](../adr/ADR-008-pi-only-runtime.md): why `'claude'` stays readable
