> Last verified against code: **2026-11-11**.

# Sidecar sessions runtime

`src-tauri/sidecar/sessions/` holds four sidecar concerns: converting legacy conversations (from the
removed Claude Agent SDK runtime, ADR-008) to Pi on first resume, preparing Pi continuity for
fork and merge targets, the read-only session queries behind the CLI and the `orion` MCP tools, and
the in-memory active-session registry. Read this before changing resume classification, fork/merge,
`spawn_session`, or any session tool. Neighbouring subjects live elsewhere: storage laws in
[conversation-storage.md](conversation-storage.md), id shapes in
[session-id-management.md](session-id-management.md), table columns and the Rust journal rules in
[orion-session-tables.md](orion-session-tables.md), the stdin command switch in
[sidecar-command-reference.md](sidecar-command-reference.md), and the query flow in
[sidecar-overview.md](sidecar-overview.md). Paths that start with `sessions/`, `query/`, `engine/`,
`memory/` or `cli/` are relative to `src-tauri/sidecar/`.

## Module map

| File | Owns | Production callers |
|---|---|---|
| `sessions/legacy-session-bridge.mjs` | `preparePiConversation`: classify a conversation at resume; seed the first Pi session for a legacy row; roll back the attempt's files on failure | `query/run-pi-engine.mjs` (`runPiEngine`) |
| `sessions/legacy-history-resolver.mjs` | `resolveLegacyConversationHistory` (bounded seed turns for a recognised legacy identity), `classifyLegacyHistoryIdentity`, the one-shot resolution receipt, `adoptQueryProfileAuthority` | `query/run-pi-engine.mjs`, `engine/pi-session-host.mjs`, `query/query-profile-authority-ingress.mjs` |
| `sessions/legacy-transcript-reader.mjs` | Read-only, bounded parsing of a legacy JSONL transcript | `sessions/legacy-history-resolver.mjs` (only `readLegacyTranscriptSnapshotAtExactPath`) |
| `sessions/pi-lineage-bridge.mjs` | `preparePiLineage` / `preparePiLineageEvent`: idempotent Pi continuity for a fork or merge target | `sdk-runner.mjs` (`prepareSessionLineage` stdin command) |
| `sessions/queries.mjs` | Pure SQLite reads: `listSessions`, `sessionTranscript`, `sessionSummary`, `crossProjectFeed`, `peekSession`, `activeSessions` | `memory/tools.mjs`, `cli/commands/session.mjs`, `cli/commands/feed.mjs` |
| `sessions/registry.mjs` | Process-local active-session registry and the `sessionBroadcast` event | `query/build-query-context.mjs`, `query/build-permission-context.mjs`, `memory/tools.mjs`, `cli/commands/session.mjs` |

Each `.mjs` has a `.d.mts` type shim beside it for tests; `npm run generate:sidecar-dts`
(`scripts/generate-sidecar-dts.mjs`) regenerates the shims from the exports, so re-run it after
adding or renaming an export; CI runs `npm run generate:sidecar-dts:check`
(`.github/workflows/test.yml`) and fails on a stale shim. List the current exports with:

```bash
rg -n "^export" src-tauri/sidecar/sessions/*.mjs
```

## Legacy-to-Pi conversion

A legacy conversation has history from the removed Claude Agent SDK runtime (ADR-008) and no Pi
transcript yet. Conversion makes its first Pi session carry a bounded preamble of that history. The
legacy inputs (SQLite `messages` and the old JSONL under `sdk-sessions/`) are read, never written,
moved or deleted.

### Entry: the resume classifier in `runPiEngine`

`query/run-pi-engine.mjs` runs the classifier only when all of these hold: the query has a
`conversationId`, the options do not already carry `runtimeKind` `pi` or `legacy`, and the id does
not start with `cron_`, `autopilot_` or `subagent_`. Otherwise it dispatches straight to
`runPiSession` and the host decides (see the follow-up flow in
[conversation-storage.md](conversation-storage.md)).

1. **Probe.** `preparePiConversation` is called with no legacy inputs and a `createSession` that
   throws. If the conversation directory holds a `.jsonl`, it probes the header
   (`probePiSession`) and returns `action: 'resume'`; the query dispatches with no seed.
2. **No legacy evidence.** `classifyLegacyHistoryIdentity(options)` decides whether the row is
   legacy: `runtimeKind === 'legacy'`, or a `legacySdkSessionId` (or wire `sessionId`) that differs
   from the Pi `runtimeSessionId`. If not recognised, the query dispatches with no seed.
3. **Resolve.** `resolveLegacyConversationHistory` returns frozen turns plus evidence (see below).
4. **Convert.** `preparePiConversation` is called again with those turns. Its `createSession`
   callback stamps `options.runtimeKind = 'legacy'` and `options.legacySdkSessionId` first (so the
   `complete` event carries the classification), then runs the real dispatch with the turns as
   `conversationHistory` and the resolution receipt as `legacyHistoryResolution`.
5. **Persist.** The frontend stamps the classification through `update_runtime_identity`
   ([conversation-storage.md](conversation-storage.md), law 5).

Failure handling in `runPiEngine`: a failure after dispatch started, a `LEGACY_HISTORY_*` error, or
any failure for a recognised legacy identity propagates as the query error. Any other
classification failure (for example `PI_SESSION_STALE` from a corrupt transcript) degrades to a
plain dispatch, where the host's SQLite-tail reseed applies.

### `preparePiConversation` outcomes

| Condition | Result |
|---|---|
| `{appData}/pi-sessions/{conv}/` holds a `.jsonl` | `resume`; `runtimeKind` stays `legacy` for a legacy row, else `pi`. An invalid header throws `PiSessionStaleError`. |
| No Pi files, no transcript turns and no `legacySdkSessionId` | `fresh`, `runtimeKind: 'unknown'` |
| No Pi files and legacy inputs present | Calls `createSession`; reads the real id from the persisted header when the callback returns none; returns `converted`, `runtimeKind: 'legacy'`. No id at all throws. |
| Namespaced id (`cron_`, `autopilot_`, `subagent_`) or missing callback | `TypeError` |

On a `createSession` failure the bridge removes every file in the conversation directory that was
not in its pre-attempt listing, removes the directory only if no pre-existing file remains, logs,
and rethrows. A retry therefore converts again from scratch instead of resuming a half-written
session.

### Where the seed turns come from

`resolveLegacyConversationHistory` (`sessions/legacy-history-resolver.mjs`) picks the source in this
order and fails closed otherwise:

1. **Authority check first.** `databaseFallback` (the `legacyHistoryFallback` that `send_message`
   attaches) must be `identityStatus: 'authoritative'`, name the same conversation, carry an
   absolute `databasePath` equal to `dbPath`, and agree with the query's runtime identity fields.
   Any mismatch, or no fallback at all, throws `LEGACY_HISTORY_UNSAFE_PATH` before any directory
   is listed. A fallback with `databaseStatus: 'unavailable'` and no turns passes and contributes
   no SQLite turns.
2. **Exact legacy JSONL.** With a `legacySdkSessionId`, it looks for
   `sdk-sessions/{conv}/projects/*/{legacySdkSessionId}.jsonl` under two roots: the directory of
   the attested database path `dbPath` (`profile-jsonl`; both callers pass
   `legacyHistoryFallback.databasePath`, the parameter defaults to `ORION_DB_PATH`) and
   `ORION_APP_DATA_DIR` (`device-jsonl`). Symlinks and paths
   that escape the root throw `LEGACY_HISTORY_UNSAFE_PATH`. A `profile-jsonl` match is preferred.
   Candidates whose bytes differ throw `LEGACY_HISTORY_AMBIGUOUS`.
3. **SQLite tail.** Otherwise (no candidate, or the selected JSONL is unreadable or has no turns)
   the validated `databaseFallback.turns` (`databaseStatus: 'available'`) become the seed with
   `sourceKind: 'database'`.
4. Nothing usable throws `LEGACY_HISTORY_UNAVAILABLE`.

Bounds (constants at the top of the file): 20 turns, 1501 code points per turn, 64 tool names per
turn, 256 project directory entries, 16 exact candidates, 16 MiB per transcript and 32 MiB across
candidates. Seed turns read from a JSONL are cut to the turn, content and tool limits. Exceeding
the directory-entry, candidate or byte limits, or a SQLite tail of more than 20 turns, throws
`LEGACY_HISTORY_LIMIT_EXCEEDED`. A SQLite-tail turn that is empty, over 1501 code points or not
`user`/`assistant` throws `LEGACY_HISTORY_UNSAFE_PATH`. A conversation id or legacy id outside
`[a-zA-Z0-9_-]{1,200}` throws `LEGACY_HISTORY_INVALID_INPUT`, and a filesystem read error throws
`LEGACY_HISTORY_IO`.

The returned object is registered in a module `WeakMap` as a one-shot receipt.
`engine/pi-session-host.mjs` trusts caller-supplied turns for a legacy identity only through
`consumeDurableLegacyHistoryResolution`; a structural copy or a second use is rejected and the host
resolves again itself.

`adoptQueryProfileAuthority` runs at query ingress (`dispatchQueryCommand` in
`query/query-profile-authority-ingress.mjs`). For a query that carries a fallback or a recognised
legacy identity, it validates the same envelope and then sets `process.env.ORION_DB_PATH` to the
attested path, so step 2 reads the active profile's files. A recognised legacy identity with no
fallback throws; the ingress emits a non-recoverable `error` event and does not run the query.

## Fork and merge lineage

Fork creates one new session from one source. Merge creates one new session from 1 to 40 ordered
sources. Rust owns the SQLite rows and the journal; the sidecar owns only Pi files and the
conversation-context seed (`sessions/pi-lineage-bridge.mjs` says so in its header).

### Sequence

1. **Frontend.** `forkSession(parentConversationId, opts)` or `mergeSessions(ids, opts)` in
   `src/lib/ipc/session-lineage.ts` invokes `fork_session` / `merge_sessions`. Without caller ids
   it mints `orion-{mode}-{uuid}` and `conv_{mode}-{uuid}` from one `crypto.randomUUID()`. A
   rejection whose code contains `INDETERMINATE`, or a result that is not exactly the requested id
   pair, becomes `LineageIndeterminateError`; recovery is a retry with the same target ids.
   `rg -n "session-lineage" src` shows no caller in `src/` outside the IPC module and its
   re-export in `src/lib/sdk/session-lineage.ts`.
2. **Reserve the target (Rust).** `run_supervised_session_lineage_core`
   (`src-tauri/src/commands/session_lineage.rs`) validates ids, then
   `SidecarRegistry::reserve_lineage_target` (`src-tauri/src/sidecar/registry/mod.rs`) puts a
   `LineageReserved` gate on the target conversation. A live target fails `LINEAGE_TARGET_LIVE`; a
   spawning, terminating or already-reserved target fails `LINEAGE_PREPARATION_BUSY`; a fenced
   target fails `LINEAGE_TARGET_QUARANTINED`. While the gate stands, `get_or_spawn` refuses to start
   a sidecar for the target.
3. **Pending snapshot (Rust, `BEGIN IMMEDIATE`).** `prepare_database_phase` loads each source's
   `conversations` + `session_index` row, builds the bounded transcript (`build_transcript`),
   resolves the target cwd from the first source's project (`resolve_target_cwd`, falling back to
   the active vault root), and inserts a `pending` row in `session_lineage_operations` with
   `operation_id = target_session_id`. A journal row that already exists is replayed instead; an
   `adopted` row skips steps 4 to 6 and only re-validates the target rows.
4. **Control dispatch (Rust).** `dispatch_lineage_control` sends `prepareSessionLineage` to the
   sidecar of the **first source** conversation (spawning it if needed) through
   `send_control_and_wait_attested`, with the 45 s terminal deadline.
5. **Prepare (Node).** `sdk-runner.mjs` calls `preparePiLineageEvent(command)`, which runs
   `preparePiLineage` and emits exactly one `sessionLineagePrepared` event with the request `id`,
   the process's `ORION_BOUND_CONVERSATION_ID` and `ORION_PROCESS_GENERATION`, a `success` flag,
   and either `action`/`runtimeKind`/`runtimeSessionId`/`inputDigest` or `code`/`message`.
6. **Attest (Rust).** `decode_control_response` requires the exact key set, the matching request
   id, the expected execution owner, a valid process generation equal to the one the transport
   recorded, and an `inputDigest` equal to Rust's own `sidecar_input_digest`. A delivered response
   that fails any check, and any transport failure after the command was accepted, fence that
   sidecar generation (`fence_sidecar_generation`) before the error returns. A failed check returns
   `LINEAGE_CONTROL_INDETERMINATE`; an unconfirmed fence returns `LINEAGE_TARGET_QUARANTINED`. An
   attested failure response returns its own `code` with Rust's `retryable` value.
7. **Adopt (Rust, `BEGIN IMMEDIATE`).** `adopt_database_phase` re-reads the journal, requires it to
   match the snapshot, inserts `conversations` (`runtime_kind` and `runtime_session_id` from the
   sidecar receipt, `sdk_session_id` and `legacy_sdk_session_id` NULL) and `session_index`
   (`provider = 'pi'`, `transaction_id` NULL), and flips the journal row to `adopted` with the
   receipt.
8. **Release.** The supervisor releases the reservation, or quarantines it for the rest of the app
   process when the outcome is `LINEAGE_TARGET_QUARANTINED` or the supervisor panics. The caller
   waits at most 30 s (`LINEAGE_CALLER_TIMEOUT`); a slower result returns
   `LINEAGE_CONTROL_INDETERMINATE` while the supervisor keeps running to the 45 s deadline.

The row-level rules for steps 3 and 7 (replay, conflicts, parent ids for multi-source merges) are in
[orion-session-tables.md](orion-session-tables.md#forkmerge-operations).

### Transcript the sidecar receives

Rust reads at most 40 non-empty `user`/`assistant` messages per source. A fork (or a merge with one
source) takes that source's newest 40. A merge with several sources fails `INVALID_LINEAGE_INPUT`
if any source has no visible history; otherwise it keeps each source's newest message, fills the
remaining slots up to 40 by recency, orders the result by `created_at`, and prefixes each turn with
`[source:NN conversation:ID]`. Every turn is cut to 2000 UTF-16 units with the suffix
`... [truncated]`. The sidecar applies the same 40-turn and 2000-unit bounds again
(`normalizeTranscript`).

### What the sidecar does in `preparePiLineage`

1. **Validate input.** Mode `fork` or `merge`; `operationId`, `targetConversationId` and every
   source id match `[A-Za-z0-9_-]{1,128}`; `targetCwd` present. The first source id must equal both
   `executionOwnerConversationId` and the process's `ORION_BOUND_CONVERSATION_ID`
   (`LINEAGE_OWNER_MISMATCH`), and `ORION_PROCESS_GENERATION` must be a positive integer
   (`LINEAGE_PROCESS_GENERATION_MISSING`). `ORION_APP_DATA_DIR` unset fails `LINEAGE_UNAVAILABLE`.
2. **Digest.** SHA-256 of the normalised input without the process generation. Rust computes the
   same digest independently; the two must serialise identical JSON.
3. **Preflight.** With no claim on disk, any existing result, seed snapshot, reservation, conflict
   marker, Pi target directory or context file for the target fails `CORRUPT_LINEAGE_TARGET`.
4. **Claim.** Publishes `{target}.claim.json`. If a claim already exists it must carry the same
   digest, operation, mode, target and owner, else `LINEAGE_TARGET_CONFLICT`.
5. **Publication lock.** Hard-links `{target}.publication.lock`. A lock held by a live process is
   polled every 10 ms for up to 3000 attempts, then `LINEAGE_PREPARATION_BUSY`; a lock held by a
   dead pid is removed.
6. **Replay or resume.** A valid result manifest returns `action: 'existing'` after re-validating
   the artifact it points at. A clone reservation resumes the clone; a seed snapshot resumes the
   seed. Mixed clone and seed artifacts, a conflict marker, or a context file without a seed
   snapshot fail `CORRUPT_LINEAGE_TARGET`.
7. **Fresh work.**
   - **One source:** under the Pi conversation locks for source and target
     (`withPiConversationLocks`, the same sorted `pi:{conv}` locks live turns take), evict the
     source's cached session (`evictPiSession`, reason `lineage_prepare`), locate its newest JSONL
     (`locatePiSession`), and **clone** it. With no source JSONL, fall back to **seed**. With no
     JSONL and no transcript, fail `NO_CONTINUITY_SOURCE`.
   - **Several sources:** **seed** only, under the target lock. Source JSONL files are not read.
8. **Release the lock** and return the result.

**Clone** (`cloneOneSource`, `completeCloneReservation`):

1. Create the stage directory `{appData}/pi-sessions/.lineage-{target}-{attemptId}` (mode 0700).
2. `SessionManager.forkFrom(sourcePath, targetCwd, stageDir)` from `@earendil-works/pi-coding-agent`
   writes the new JSONL in the stage. Its header must be a `session` line whose `id` equals the new
   session id, whose `parentSession` is the source path and whose `cwd` is the target cwd, else
   `LINEAGE_CLONE_FAILED`.
3. Write `.orion-lineage-receipt.json` in the stage (source and target ids, prefix length and
   SHA-256 of the cloned bytes), then publish `{target}.clone-reservation.json`.
4. Create `{appData}/pi-sessions/{target}/` (mode 0700). If it already existed outside a recovery,
   publish `{target}.clone-conflict.json` and fail `CORRUPT_LINEAGE_TARGET`; a target with that
   marker never prepares again.
5. Hard-link the reservation into the target directory as `.orion-lineage-reservation.json`, then
   hard-link the staged JSONL and receipt into it, checking device and inode identity after each
   step.
6. Remove the in-target marker and the reservation, remove the stage directory, and publish the
   result: `action: 'cloned'`, `runtimeKind: 'pi'`, the new `runtimeSessionId`.

**Seed** (`seedTranscript`, `materializeSeedSnapshot`):

1. Publish `{target}.seed-snapshot.json` holding the turns and a seed receipt (claim id, input
   digest, execution owner, process generation, target id, turn count and SHA-256 of the turns).
   An empty transcript publishes nothing and the caller fails `NO_CONTINUITY_SOURCE`.
2. `persistConversationSeed` (`query/conversation-context.mjs`) writes
   `{appData}/context/{target}.json` as `{ turns, lineageReceipt }`.
3. Publish the result: `action: 'seeded'`, `runtimeKind: 'unknown'`, `runtimeSessionId: null`.

The claim, result, clone reservation and seed snapshot are published the same way
(`atomicPublishJson`): write `.{name}.{pid}.{attemptId}.{stage}.tmp` with exclusive create and mode
0600, fsync, hard-link to the final name, fsync the directory, read both back, remove the temp. A
losing racer sees `EEXIST`; its caller then validates the winner's claim, seed snapshot or result,
and a clone reservation that already exists fails `CORRUPT_LINEAGE_TARGET`. Temps left by dead
processes are removed on the next attempt (`cleanupStaleJsonTemps`, at most 32 per pass). The
in-stage clone receipt is written once with exclusive create (`writeJsonFlushedNew`).

### What is persisted where

| Store | Written by | Content |
|---|---|---|
| `session_lineage_operations` (SQLite) | Rust, steps 3 and 7 | Immutable request snapshot (`pending`), then the sidecar receipt (`adopted`) |
| `conversations`, `session_index` (SQLite) | Rust, step 7 | Target row pair; `parent_*` ids point at the first source, NULL when that source row no longer exists |
| `{appData}/pi-lineage/{target}.*` | Sidecar | `.claim.json`, `.result.json`, `.clone-reservation.json` or `.seed-snapshot.json`, `.clone-conflict.json`; `.publication.lock` while preparing |
| `{appData}/pi-sessions/{target}/` | Sidecar, clone only | Cloned JSONL and `.orion-lineage-receipt.json` |
| `{appData}/context/{target}.json` | Sidecar, seed only | `{ turns, lineageReceipt }` |

On the target's first turn, a clone target resumes its JSONL like any Pi conversation. A seed
target has no Pi files and no messages, so the host's fresh path in `engine/pi-session-host.mjs`
reads the context file through `hasContext` / `_getContext` and passes the turns as the
cross-engine preamble (only when no non-empty SQLite tail is attached).

Deleting a conversation does not remove `{appData}/pi-lineage/{target}.*` or the target's
`session_lineage_operations` row; for a seed target the seed snapshot and the journal's
`bounded_transcript_json` keep up to 40 transcript turns. `rg -l "pi-lineage|session_lineage_operations" src-tauri`
lists every file that reads or writes them.

### Failure codes from the sidecar

`preparePiLineageEvent` reports a `PiLineageError` code and message; any other exception collapses
to `LINEAGE_PREPARATION_FAILED`. Rust maps each code to `retryable` in
`attested_sidecar_failure_retryability`; an unlisted code makes the response unattested.

| Code | Meaning | Retryable |
|---|---|---|
| `LINEAGE_PREPARATION_BUSY` | Another attempt holds the target publication lock | yes |
| `LINEAGE_UNAVAILABLE` | `ORION_APP_DATA_DIR` unset | yes |
| `INVALID_LINEAGE_INPUT` | Bad mode, id, cwd, sources or attempt id | no |
| `LINEAGE_OWNER_MISMATCH` | Command reached a sidecar not bound to the first source | no |
| `LINEAGE_PROCESS_GENERATION_MISSING` | The sidecar has no valid `ORION_PROCESS_GENERATION` | no |
| `LINEAGE_TARGET_CONFLICT` | Target already claimed for different input | no |
| `CORRUPT_LINEAGE_TARGET` | Unreceipted, mixed, changed or colliding target state | no |
| `CORRUPT_PI_SOURCE`, `PI_RUNTIME_ID_MISMATCH` | Source JSONL unreadable, or its id differs from the snapshot | no |
| `LINEAGE_STAGE_UNAVAILABLE`, `LINEAGE_CLONE_FAILED` | Stage path taken or changed; clone failed validation | no |
| `NO_CONTINUITY_SOURCE` | No source JSONL and no transcript | no |
| `LINEAGE_PREPARATION_FAILED` | Any non-typed exception | no |

Rust adds its own codes (`session_lineage.rs`). Every rejection is a `LineageCommandError` with
`code`, `message`, `mode`, `targetSessionId`, `targetConversationId` and `retryable`:

| Code | Raised when | Retryable |
|---|---|---|
| `INVALID_LINEAGE_INPUT` | Unsafe or duplicate ids, wrong source count, a source equal to a target id, unknown source rows, an invalid stored runtime identity, an unresolvable target cwd, or a merge source with no visible history | no |
| `LINEAGE_CONFLICT` | Target rows already exist, or a journal row disagrees with the request | no |
| `LINEAGE_JOURNAL_CORRUPT` | The stored snapshot fails re-validation | no |
| `LINEAGE_DATABASE_ERROR` | SQLite unavailable or unreadable | yes |
| `LINEAGE_JOURNAL_INDETERMINATE` | The commit of the `pending` row did not confirm | yes |
| `LINEAGE_ADOPTION_INDETERMINATE` | A write or the commit in the adoption transaction failed after a sidecar receipt | yes |
| `LINEAGE_TARGET_LIVE`, `LINEAGE_PREPARATION_BUSY`, `LINEAGE_TARGET_QUARANTINED` | Target reservation refused (step 2), the first source is itself reserved for another lineage operation (`LINEAGE_PREPARATION_BUSY` from `get_or_spawn`), or a fence was not confirmed | yes |
| `LINEAGE_CONTROL_INDETERMINATE` | Response failed attestation, the response channel closed or the terminal deadline passed after dispatch, or the 30 s caller deadline passed | yes |
| `LINEAGE_SUPERVISOR_INDETERMINATE` | The supervisor task panicked or dropped its result | yes |
| `CONTROL_UNAVAILABLE` | Any other pre-dispatch transport failure (no sidecar, spawn failed, registry shutting down) | yes |

The frontend wraps a code containing `INDETERMINATE` in `LineageIndeterminateError`; any rejection
that is not this exact shape becomes `LINEAGE_COMMAND_FAILED`.

### What a failed attempt removes

The bridge deletes only what the same attempt created, after checking device and inode identity:
its temp files, its publication lock, the stage directory with its staged JSONL and receipt (only
when no clone reservation remains on disk), and the in-target marker plus the reservation on
success. When linking the in-target marker fails, it `rmdir`s the target directory only if this
attempt created it and it is empty. It never removes a source directory. Claims, results, seed
snapshots and conflict markers stay, so a retry with the same ids replays.

## Active-session registry

`sessions/registry.mjs` is an in-memory map keyed by session id, one per sidecar process
(`getRegistry()` singleton). Nothing is persisted.

- **Flag.** `ORION_ACTIVE_SESSIONS_REGISTRY=1` turns it on; it is read when the singleton is built.
  Off (the default; see [environment-variables.md](../development/environment-variables.md)), every
  method is a no-op that returns `null`, `[]`, `false` or `0`.
- **Entry.** `sessionId`, `conversationId`, `agentId`, `projectId`, `state` (`running`, `idle`,
  `blocked`, `completed`), `startedAt`, `lastMessageAt`, `currentTool`, `messageCount`,
  `spawnDepth`, `parentSessionId`. Creating an entry requires `sessionId`, `conversationId`,
  `agentId` and a valid `state`, else `upsert` throws; reads return clones.
- **Broadcast.** A new entry, a real state change in `upsert` or `updateState`, and `remove` (as
  `completed`) emit `sessionBroadcast` with `sessionId`, `conversationId`, `state`, `currentTool`,
  `at`. `setTool`/`clearTool` do not. Emit errors are swallowed. Rust re-emits the event to every
  window as `orion://sessions/broadcast` (`src-tauri/src/sidecar/registry/routing.rs`) and drops it
  when no window is registered. `rg -n "sessions/broadcast" src` finds no listener in the frontend.

Writers and readers:

| Site | Use |
|---|---|
| `spawn_session` tool (`memory/tools.mjs`) | Enforces the caps (5 active children, 10 spawns per 60 s per parent) with `countActiveChildren` / `countRecentSpawns`, writes the row pair, then `upsert`s the child as `running` with `spawnDepth` parent + 1 and `parentSessionId` = the caller's conversation id (the request id when there is none) |
| `orion session spawn` (`cli/commands/session.mjs`) | Same row pair, no caps; `upsert`s with `spawnDepth: 0` and `parentSessionId: null` into the CLI process's own registry, not the sidecar's. With the flag on, that upsert's `sessionBroadcast` line goes to the CLI's own stdout |
| `buildPostMcpContext` (`query/build-query-context.mjs`) | Keys the query as `options.conversationId \|\| command.id` (`registrySessionId`) |
| `boundCanUseTool` (`query/build-permission-context.mjs`) | Sets `blocked` during a permission decision and restores the prior state; a no-op when the key has no entry |
| `peek_session`, `orion session peek` | Read through `peekSession` |

`rg -n "registry\.(upsert|remove)\(" src-tauri/sidecar -g "!sessions/registry.mjs"` lists the
mutation sites. Interactive queries do not `upsert` an entry, and nothing calls `remove`, so the registry
holds only spawned children, which stay `running` for the life of the sidecar process. The
`spawn_session` tool is registered when `sessionType === 'chat'` and `spawnDepth === 0`
(`query/neutral-mcp-catalog.mjs`), independent of the flag; with the flag off the caps count zero.

## Session queries

`sessions/queries.mjs` functions take an open better-sqlite3 handle as the first argument, never
close it, never write to stdout, and return camelCase objects. Message content is passed through
`scrubSecrets` (`cli/lib/scrub.mjs`).

| Function | Reads | Exposed as |
|---|---|---|
| `listSessions` | `session_index` ⋈ `conversations`, `is_active = 1`, optional type and project filters | `list_sessions` tool; `orion session list` |
| `sessionTranscript` | Session metadata plus an offset window of `messages` | `session_transcript`; `orion session history` |
| `sessionSummary` | First and last user message, role counts, top 10 tool names | `session_summary`; `orion session context` |
| `peekSession` | Registry entry plus the last 3 messages; `null` only when neither knows the id | `peek_session`; `orion session peek` |
| `activeSessions` | `session_index` rows active within `freshnessMinutes` (default 30) merged with `registry.list()` | `orion session active` (passes `null`, so DB only) |
| `crossProjectFeed` | `para_tasks` activity, `session_index` and `cron_jobs` as one provenance-tagged timeline; `beforeTs` cursor | `cross_project_feed` tool; `orion feed` |

The tools are on the `orion` MCP server (exposed names per AGENTS.md Gotcha 9); the CLI wrappers
are described in [orion-cli.md](orion-cli.md). `listSessions` throws on a type outside
`VALID_SESSION_TYPES` (`daily`, `project`, `inbox`, `adhoc`) and does not filter on `is_archived`.
`crossProjectFeed` caches results for 30 s only when `ORION_CROSS_PROJECT_FEED=1`; no production
code calls `crossProjectFeed.invalidate()`.

## Changing this safely

- **Lineage digest.** `digestInput` (Node) and `sidecar_input_digest` (Rust) must serialise the same
  keys in the same order: `operationId`, `mode`, `sources` (`conversationId`, `runtimeKind`,
  `runtimeSessionId`), `targetConversationId`, `targetCwd`, `transcript`,
  `executionOwnerConversationId`. A drift makes every success response unattested: the source
  sidecar is fenced and every fork or merge the sidecar prepares fails `LINEAGE_CONTROL_INDETERMINATE`. `lineage_input_digest_test_vector` in
  `session_lineage.rs` pins the Rust side.
- **New sidecar failure code.** Add it to `attested_sidecar_failure_retryability`; an unknown code
  is treated as an unattested response.
- **Response shape.** `decode_control_response` demands the exact key set. Adding a field to
  `sessionLineagePrepared` without updating it breaks attestation; the event follows the six-site checklist under **Add IPC Event Type** in [AGENTS.md](../../AGENTS.md).
- **Transcript bounds.** The 40-turn and 2000-unit limits exist in both `session_lineage.rs` and
  `pi-lineage-bridge.mjs`. Change both, or the sidecar's normalised transcript stops matching the
  digest Rust expects.
- **File removal.** Any new delete under `pi-sessions/` must follow law 1 in
  [conversation-storage.md](conversation-storage.md); the lineage bridge removes only paths whose
  identity it recorded.
- **Legacy inputs.** Nothing in this directory may write, move or delete `sdk-sessions/` files or
  `messages` rows; they are the only full-fidelity record of legacy history.
- **Tests.** `tests/unit/sidecar/sessions/` covers every module here;
  `tests/unit/lib/ipc/session-lineage.spec.ts` covers the frontend wrapper.

## Key files

| Path | Owns |
|---|---|
| `src-tauri/sidecar/sessions/legacy-session-bridge.mjs` | Resume classification and legacy conversion with attempt rollback |
| `src-tauri/sidecar/sessions/legacy-history-resolver.mjs` | Legacy seed resolution, identity classification, profile authority adoption |
| `src-tauri/sidecar/sessions/legacy-transcript-reader.mjs` | Bounded read-only legacy JSONL parsing |
| `src-tauri/sidecar/sessions/pi-lineage-bridge.mjs` | Fork/merge Pi clone or seed, manifests, the `sessionLineagePrepared` response |
| `src-tauri/sidecar/sessions/queries.mjs` | Session read queries shared by tools and CLI |
| `src-tauri/sidecar/sessions/registry.mjs` | Active-session registry and `sessionBroadcast` |
| `src-tauri/sidecar/query/run-pi-engine.mjs` | Calls the resume classifier |
| `src-tauri/sidecar/query/conversation-context.mjs` | `persistConversationSeed` and the context mirror a seed target resumes from |
| `src-tauri/src/commands/session_lineage.rs` | `fork_session`, `merge_sessions`, journal, attestation, adoption |
| `src-tauri/src/sidecar/registry/mod.rs` | Target reservation, quarantine, attested control transport |
| `src/lib/ipc/session-lineage.ts` | Frontend wrapper and target id minting |

## Related docs

- [conversation-storage.md](conversation-storage.md): JSONL and SQLite storage laws, the follow-up flow
- [orion-session-tables.md](orion-session-tables.md): table columns, writers, journal rules
- [session-id-management.md](session-id-management.md): id shapes and runtime identity
- [sidecar-overview.md](sidecar-overview.md): query lifecycle
- [sidecar-command-reference.md](sidecar-command-reference.md): the `prepareSessionLineage` stdin command
- [orion-cli.md](orion-cli.md): `orion session` and `orion feed`
- [env-var-forwarding.md](env-var-forwarding.md): `ORION_APP_DATA_DIR` and the other env vars Rust sets
- [ADR-008](../adr/ADR-008-pi-only-runtime.md): the Pi-only runtime decision
