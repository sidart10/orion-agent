> Last verified against code: **2026-11-11**.

# Memory runtime (sidecar side)

This doc covers the Node half of Orion memory: the memory tools on the `orion` MCP server, the invoke bridge that carries their calls to Rust, the per-agent `remember` store, the episodic journal and the passive signal capture that feeds it, the nightly dream cycle and memory distillation jobs, and the per-turn recall that reaches the prompt. Read it before you add a memory tool, change a memory file layout, or touch the dream cycle. Embedding, indexing, vector search and ranking in Rust are in [rust-memory-search.md](rust-memory-search.md). The Memory and Explore screens are in [memory-ui.md](memory-ui.md). The full `orion` tool list and the spawn gate are in [builtin-mcp-servers.md](builtin-mcp-servers.md). The on-disk `.orion/` inventory is in [vault-directory-conventions.md](vault-directory-conventions.md).

## Storage at a glance

| Store | Location | Written by (Node) | Read by |
|---|---|---|---|
| Knowledge chunks | `memory_chunks` + `memory_fts` in the profile SQLite DB | `storeChunk` in `src-tauri/sidecar/lib/memory-store-shared.mjs` (CLI `orion knowledge store`, `learnPreference` in `cli/lib/para-capture.mjs`, signal capture); Rust `memory_store` and the Rust indexer | `memory_search` (Rust); `hooks/context/memory-recall.mjs` (direct FTS, which gets no database path in the hook child; see [Per-turn recall](#per-turn-recall-into-the-prompt)) |
| Per-agent memory | `<vault>/.orion/agent-memory/<slug>/MEMORY.md` | `appendAgentMemory` (`agents/agent-memory.mjs`) via `remember`; `cron/memory-distillation.mjs` | `buildAgentMemorySection` (top-level system prompt); Rust indexer as `source = 'agent-memory'` |
| Journal | `<vault>/.orion/journal/<YYYY-MM-DD>.md` | `appendJournalEntry` (`agents/agent-memory.mjs`) via `remember` with `kind: "episode"` and via signal capture | Dream cycle; Rust indexer as `source = 'journal'` |
| Reflection candidates | `<vault>/.orion/reflections/<date>-<hash10>.md` | `synthesize` in `cron/dream-cycle.mjs` | Dream cycle pattern phase; Rust indexer as `source = 'reflection'` |
| Pattern candidates | `<vault>/.orion/patterns/<slug>-<id8>.md` plus a `memory_consolidations` row | `runPatterns` in `cron/dream-cycle.mjs` | Rust indexer as `source = 'pattern'`; `includeConsolidations` searches |
| Verdict cache | `dream_verdicts` table (migration 0058) | `saveDreamVerdict` in `cron/dream-cycle.mjs` | `getCachedDreamVerdict` in the same file |
| Dream-cycle state | `<vault>/.orion/dream-cycle/state.json` | `runDreamCycle` | `runDreamCycle` (cooldown) |
| Semantic graph | `memory_edges` | Rust `memory_edge_upsert` (called by `knowledge_graph` `op='link'`); `orion knowledge graph link` (`cli/commands/knowledge.mjs`), which runs its own upsert SQL with `source = 'agent'`; `autoLinkReferencedEntities` in `hooks/para-context-hook.mjs`, which on every `UserPromptSubmit` tries to write `related_to` edges (strength 0.4, `source = 'inferred'`, at most 10 pairs per turn) between PARA entities named in the prompt, through its own SQL (`linkKnowledgeGraphDirect`) that never downgrades an existing `user`, `agent` or `yaml_sync` edge. The hook child has no `ORION_DB_PATH`, so each attempt throws `ORION_DB_PATH unavailable for auto-edge write`, is logged, and writes nothing | Rust `memory_edge_query`; `orion knowledge graph query` |

Every `<vault>` above is `ORION_VAULT_ROOT` (read by `requireVaultRoot()` in `src-tauri/sidecar/lib/paths.mjs`) unless the caller passes a vault root explicitly. When it is unset, every vault-file writer in this doc skips and reports why instead of throwing.

## The invoke bridge

Most memory tools do no SQL in Node. They call Rust through a request/response pair on the sidecar's own stdout and stdin.

1. A tool handler calls `invoke(command, args)` from `createInvokeBridge` (`src-tauri/sidecar/memory/invoke.mjs`). The bridge creates an id `inv_<uuid>`, stores a pending promise and emits `{ type: 'invokeMemoryRequest', id, command, args }`.
2. Rust decodes it as `SidecarEvent::InvokeMemoryRequest`. On the chat path, `registry/routing.rs` handles it and never forwards it to the webview. It runs `memory_invoke::handle_memory_invoke` in `spawn_blocking` under an 8 s `timeout`. Commands that need local embedding work (`memory_invoke_needs_onnx`) first wait on `MEMORY_SEMAPHORE`; the 8 s covers that wait too.
3. Rust writes `SidecarCommand::InvokeMemoryResult { id, result, error }` to the stdin channel of the sidecar that sent the request. A Rust timeout comes back as the error string `Memory invoke timed out after 8s (command: <name>)`.
4. `sdk-runner.mjs` receives `invokeMemoryResult` and calls `handleInvokeMemoryResult` (`query/handler.mjs`), which passes it to every bridge in `_activeMemoryBridges` and every bridge retained by `query/memory-enrichment.mjs` (`forwardMemoryEnrichmentResult`). A bridge ignores ids it does not own.
5. The owning bridge resolves the promise with `result`, or rejects with `error`.

Contract and failure behaviour:

- The JS deadline defaults to 15 s (`timeoutMs`), deliberately above the Rust 8 s ceiling so the structured Rust error wins. `buildNeutralMcpCatalog` sets it to 15000 explicitly. If you lower it to 8 s or less, users see the opaque `Invoke timeout: <command> (no reply after …ms; Rust ceiling is 8s — reply likely dropped)` instead of the real cause.
- A reply that arrives after the JS deadline is logged to stderr as `[memory-invoke] LATE reply …` (the last 50 timed-out ids are remembered), so "Rust was slow" can be told apart from "reply lost". Timeouts are always logged to stderr, with or without a logger.
- Each chat query gets its own bridge. `buildNeutralMcpCatalog` puts it in the caller's `activeMemoryBridges` map under the request id, and `handleQueryInternal` deletes it in its `finally`.
- The cron host has its own path. Rust `cron_service.rs` handles `InvokeMemoryRequest` without the 8 s timeout or the semaphore and replies with `{"type":"invokeMemoryResult",…}`. In Node, `CronService` routes `invokeMemoryResult` only to its own `_invokeBridge.handleResult`. `executePiIsolated` (`cron/executor.mjs`) builds the cron catalog with a fresh `activeMemoryBridges: new Map()`, and no code forwards `invokeMemoryResult` into that map. A bridged memory call made by a cron Pi run's `orion` tools therefore gets no reply in Node and rejects with the JS `Invoke timeout` error after 15 s. The direct-SQL PARA reads below do not use the bridge and are unaffected.
- Autopilot runs have the same gap in the main sidecar. `autopilot/dispatcher.mjs` builds its catalog with its own `activeMemoryBridges: new Map()`, and `handleInvokeMemoryResult` only walks `_activeMemoryBridges` in `query/handler.mjs` and the retained enrichment bridges. The Rust reply arrives, no bridge in those sets owns the id, and the autopilot's call times out after 15 s.
- Unknown commands fail in Rust with `Unknown memory command: <name>`. List the commands Rust accepts with `rg -n '^        "[a-z_]+" \| "[a-zA-Z]+" =>' src-tauri/src/sidecar/registry/memory_invoke.rs`. Each accepts a snake_case and a camelCase spelling.

### Direct-SQL PARA reads

`createParaRead(invoke)` (`memory/para-direct.mjs`) runs three read commands in-process instead of over the bridge: `task_list`, `para_list_entities` and `para_list_inbox`. It opens `ORION_DB_PATH` with `node:sqlite`, sets `PRAGMA busy_timeout = 2000; PRAGMA query_only = ON;`, and calls `listTasks` / `listEntities` / `listInbox` from `cli/lib/para-db.mjs` (the same module the `orion para` CLI uses). Any error (no `ORION_DB_PATH`, a lock past the busy timeout, schema drift, filter validation) is logged as `[para-direct] … falling back to IPC invoke` and the call goes over the bridge. Every other command passes straight to `invoke`. The PARA tools themselves are in [para-runtime.md](para-runtime.md).

### The single Node chunk writer

`src-tauri/sidecar/lib/memory-store-shared.mjs` is the only Node module that inserts into or deletes from `memory_chunks`. `storeChunk` skips the write when a row with the same `hash` exists (returns `{ inserted: false, existingId }`); otherwise it inserts the chunk and the `memory_fts` mirror inside one `BEGIN IMMEDIATE` transaction. A missing `memory_fts` table is tolerated; any other FTS error rolls back. `deleteChunk` is the symmetric delete.

`MEMORY_STORE_INSERT_SQL` must stay byte-equal (after placeholder normalisation) to the Rust constant of the same name in `src-tauri/src/sidecar/registry/memory_invoke.rs`. The cargo test `rust_and_node_insert_sql_byte_equal_after_placeholder_normalization` in `src-tauri/tests/memory_invoke_sql_parity.rs` fails when one side changes alone. Its callers today: `rg -l "memory-store-shared" src-tauri/sidecar`.

## Memory tools on the `orion` server

`createMemoryMcpServer` in `src-tauri/sidecar/memory/tools.mjs` defines every tool on the `orion` server. `buildMemoryToolDefs` wraps it into engine-neutral raw defs `{ name, description, schema, handler, annotations? }`; its callers are `query/neutral-mcp-catalog.mjs` and `engine/mcp-bridge.mjs`. `createSdkMcpServer` and `tool` here are injected capture shims, not an SDK. The full tool list is in the log line the factory writes: `rg -n 'Orion tools:' src-tauri/sidecar/memory/tools.mjs`.

The server mixes memory, PARA, session and task-run tools. The memory tools are:

| Tool | Reads / writes | Bridge commands | Notes |
|---|---|---|---|
| `knowledge_search` | read | `memory_search` | Forwards `query`, `maxResults` (default 5), `source` (`"all"` is sent as unset), `entityId`, `minImportance`, `topics`, `includeConsolidations`, `includeRelated`. Result paths are passed through `normalizeMemoryPath` for display, which remaps a legacy `~/Orion/` prefix onto the current Orion home. Sources `consolidation` and `agent-memory` are labelled `insight` and `memory`. |
| `remember` | write (files) | `index_path` (fire-and-forget) | See [The `remember` tool](#the-remember-tool). |
| `reindex` | write (queue) | `index_path` | Enqueues one path. `scope: 'file'` (default) sends the path as-is with `source: 'capture'`. `scope: 'entity'` strips a trailing `_meta.yaml` or `index.md` (`bundleDirForReindex`) and sends the bundle directory with `source: 'para'`. Both send `entityType: 'resource'`. With no invoke function it returns an error result without enqueueing. A failed enqueue returns an error result that says the file is saved and will be indexed later. |
| `user_profile` | read | `memory_get_by_type` (`USER_PREFERENCE`, 20), `memory_search` (`source: 'learning'`, 10) | Formats both into a `## User Profile` block (`formatUserProfile`). |
| `knowledge_graph` | read (`op='query'`), write (`op='link'`) | `memory_edge_query`, `memory_edge_upsert` | `link` requires `from_id`, `to_id`, `edge_type`, `strength`, and always writes `source: 'agent'`. `query` is 1-hop in Rust; `depth: 2` re-queries each neighbour in JS and dedupes by `(fromId, toId, edgeType)`. When the seed id has no edges, it is resolved against PARA entities (`listGraphEntities` + `resolveEntityCandidate`: exact id, slug, name, then substring) and re-queried; an empty result returns a hint with up to 15 candidate ids. |
| `proactive_context` | read | `memory_search` (with `includeConsolidations: true`), `memory_edge_query` | Tokenises `context` with a small stopword list (`tokenizeProactiveContext`), up to 10 keywords. `timeHint` is forwarded as-is. With `includeRelated: true` it adds the top hit's 1-hop edges; an edge-query failure is logged and the primary hits are still returned. |

Each of these handlers catches its own errors and returns an MCP error result (`isError: true`) rather than throwing.

`engine/pi-tools.mjs` also defines a direct Pi tool named `knowledge_search` (`createKnowledgeSearchTool`, added by `createOrionTools` when an invoke function exists). It sends only `query` and `maxResults` to `memory_search`. Which of the two a session exposes is covered in [cron-engine-routing.md](cron-engine-routing.md) (known constraint 2).

`tools.mjs` also exports `getMemoryContext` and `extractPromptKeywords` (re-exported by `memory/index.mjs`). Only unit tests import them; the per-turn recall hook uses the different `getMemoryContext` in `hooks/context/memory-recall.mjs` (see below).

## The `remember` tool

`remember` takes `content` (markdown), optional `kind` (`fact` default, or `episode`) and optional `tags`. The vault root is the `vaultRoot` threaded into the factory (`process.env.ORION_VAULT_ROOT` in `buildNeutralMcpCatalog`), else `requireVaultRoot()`. The agent slug is `options.agentSlug`.

- **`kind: 'fact'`** calls `appendAgentMemory` and writes `<vault>/.orion/agent-memory/<slug>/MEMORY.md`.
- **`kind: 'episode'`** calls `appendJournalEntry` with `source: 'journal'` and writes today's journal file instead. It never touches `MEMORY.md`.

`appendAgentMemory` (`agents/agent-memory.mjs`):

1. Rejects empty content (`reason: 'empty content'`) and returns `reason: 'no vault root'` when there is no vault. The tool turns the latter into `Memory not saved: no active vault yet. Try again once signed in.`
2. Resolves the slug with `safeAgentMemorySlug`: empty, or containing `/`, `\` or `..`, falls back to `orion` (`DEFAULT_AGENT_MEMORY_SLUG`).
3. Formats one entry with `formatAgentMemoryEntry`: a `- [kind: … · date: YYYY-MM-DD · source: … · session: … · tags: …]` line with the content indented beneath it. A new file starts with `# Agent Memory`.
4. Enforces the caps with `enforceAgentMemoryCap`: `AUTO_MEMORY_MAX_LINES` (200) and `AUTO_MEMORY_MAX_BYTES` (50 KB). Oldest body lines are dropped first, the header is kept, and the marker `<!-- older entries trimmed to stay within the memory cap -->` is inserted. The tool tells the model when trimming happened.
5. Writes the file with plain `fs` in the sidecar process, so the write is not subject to the tool sandbox.
6. Fires `index_path` with `{ path, source: 'agent-memory', entityType: 'document' }` without awaiting it. A failed signal is swallowed; the file write already succeeded.

It never writes to `memory_chunks`. The Rust indexer turns the file into chunks. `buildAgentMemorySection` reads the file back into the top-level system prompt under `# Accumulated Agent Memory`, applying the same caps with a visible truncation line. `engine/pi-session-host.mjs` passes that section to `buildOrionSystemPrompt` only when the run has no `systemPromptOverride`. Cron Pi runs (`cron/executor.mjs`) and autopilot runs (`autopilot/dispatcher.mjs`) set an override, so they do not receive it. Subagent runs (`engine/pi-subagent-runner.mjs`, `sessionType: 'subagent'`) take the separate child construction path in `pi-session-host.mjs`, which uses only the runner's prompt, so they do not receive it either. The agent-memory design (static seed vs accumulating store, D8/D9) is in [agents-as-first-class-entities.md](agents-as-first-class-entities.md).

## The journal and passive signal capture

`appendJournalEntry` writes `<vault>/.orion/journal/<YYYY-MM-DD>.md` (UTC date from `toISOString`). A new file starts with `# Journal - <date>`. Entries use the same format as agent memory. The journal is append-only: there is no cap and no trimming. After the write it fires `index_path` with `source: 'journal'` when an invoke function is passed.

Two writers feed it: `remember` with `kind: 'episode'`, and the signal detector.

`prompts/settings.json` registers `node "$ORION_SIDECAR_DIR/hooks/signal-detector-hook.mjs"` as a `UserPromptSubmit` command hook. `engine/pi-hook-adapter.mjs` (`EVALUATOR_SCRIPT_METHODS`, `matchEvaluatorMethod`) does not spawn it. When the resolved script path is exactly `<ORION_SIDECAR_DIR>/hooks/signal-detector-hook.mjs`, the adapter calls `detectSignals` on the in-process `TrustedEvaluatorService` (`hooks/trusted-evaluator-service.mjs`). The script's own `main()` reads stdin and prints `{}`; it does no capture. Hook dispatch in general is in [hooks.md](hooks.md).

`handleSignalDetectorHook` (`hooks/signal-detector-hook.mjs`):

1. Skips prompts under 35 characters and operational prompts (`shouldSkipPrompt`: acknowledgements, slash commands, run/fix/commit-style commands).
2. Extracts `{ ideas, entities }`. The service binds `extractSignalsViaComplete` (`hooks/signal-detector-core.mjs`) to `runPiCompletion` with the model `claude-haiku-4-5-20251001` (resolved by `resolvePiModelRoute`) and a 2.5 s timeout (`SIGNAL_EXTRACTION_TIMEOUT_MS`). Any failure, unparseable JSON or missing binding falls back to `extractSignalsDeterministic`. Results are capped at 5 ideas and 6 entities (`normalizeSignals`).
3. Returns `skipped: 'no-signals'` when both lists are empty, and `skipped: 'no-vault'` when `requireVaultRoot()` is null.
4. Computes `signalHash` (16 hex chars over prompt and signals) and returns `skipped: 'duplicate'` when today's journal already contains `captureHash: <hash>`.
5. Appends a journal entry (`kind: 'episode'`, `source: 'signal-detector'`, tags `passive-capture` plus `idea` or `entity`). The entry body (`formatSignalJournalEntry`) holds the `captureHash:` line, the extracted ideas and entities, and the full raw prompt as a blockquote. It passes no invoke function, so no `index_path` signal is sent.
6. On success, calls `storeSignalsSearchable`, which writes a chunk through `storeChunk` with id `chk_signal_<hash>`, `source: 'journal'`, `memoryType: 'OBSERVATION'`, using `openDb(false)` from `cli/db.mjs`. A failure here is swallowed; the journal file is the source.

Every prompt that passes the prefilter is therefore sent to the evaluator model, and the raw prompt lands on disk in the journal (and later reaches the dream-cycle filter model). The model id is a bare `claude-*` id, so `resolvePiModelRoute` sends it to the `orion-anthropic` transport. The evaluator completion runs with a utility policy minted by `mintBackgroundRunPolicyContext` (`entrypoint: 'evaluator'`); see [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md) for background policy.

## Per-turn recall into the prompt

Two mechanisms are written to put memory into a chat turn without a tool call. Both are read by `hooks/para-context-hook.mjs`, a `UserPromptSubmit` command hook that `engine/pi-hook-adapter.mjs` runs as a child process (`spawnHookScript`) with the environment `buildSafeChildEnv('pi-hook')`: a fixed `PATH` and locale, no `ORION_DB_PATH`, no `ORION_VAULT_ROOT`. The hook payload carries `hook_event_name`, `prompt` and `session_id`, with no `conversationId` or `cwd`. Neither mechanism reaches the prompt today:

- **FTS recall.** The hook calls `getMemoryContext(prompt, activeProjectDir)` from `hooks/context/memory-recall.mjs`, which opens `ORION_DB_PATH` read-only with `node:sqlite` and runs a `bm25(memory_fts)` match (plus a `LIKE` lookup over `memory_consolidations`). Without `ORION_DB_PATH` in the child it returns nothing.
- **Prior-turn enrichment.** After a turn that was not cancelled and did not end in an error, and that has a prompt and a conversation id, `engine/pi-query-lifecycle.mjs` calls `scheduleMemoryEnrichment` (skipped for `subagent` and `utility` sessions). After 0–2 s of jitter, `triggerMemoryEnrichment` (`query/memory-enrichment.mjs`) sends `memory_search` (up to 8 keywords of 3+ characters, 5 results) over the bridge and writes `<getOrionHome()>/.cache/memory-enrichment/<conversationId>.json` from the sidecar process. The bridge stays registered in `retainedMemoryBridges` until the call settles, so the reply still reaches it after the query ends. The reader, `getEnrichmentFromPriorTurn` (ignores files older than 2 minutes and returns a `<memory-enrichment source="hybrid">` block), is called with `input.conversationId`, which the hook payload does not carry, so it returns nothing. The file is written on every eligible turn and not read.

The same child-environment gap applies to the other database-backed and vault-backed parts of `para-context-hook.mjs`; the full list is in [hooks.md](hooks.md).

## Embedding after a CLI store

`orion knowledge store` (`cli/commands/knowledge.mjs`, `handleStore`) writes a `source: 'learning'` chunk directly through `storeChunk`, so it is FTS-searchable at once but has no embedding. When a Pi `bash` tool call succeeds and its command matches `isKnowledgeStoreCommand` (`memory/embed-after-store.mjs`: `orion knowledge store` at the start of the command or after `;`, `&` or `|`), `runPiToolCompleteSideEffects` (`engine/pi-tool-complete-side-effects.mjs`) calls `triggerEmbedPending`. That sends `memory_embed_pending` with `batchSize: 5` and logs the result. It never throws, and it is skipped when no invoke function was passed.

## The nightly dream cycle

### Schedule and dispatch

`CronService._seedDreamCycleJob` (`cron/cron-service.mjs`) inserts the row `cjob_builtin_dream_cycle` with `INSERT OR IGNORE` on every cron start. Its values:

| Field | Value |
|---|---|
| Schedule | `schedule_kind = 'cron'`, `{"expr":"0 5 * * *"}` |
| Timeout | `timeout_seconds = 900` |
| Other | `created_by = 'agent'`, `permission_mode = 'restricted'`, `max_consecutive_errors = 10` |
| Payload | `type: 'dream-cycle'`, `filterModel: 'google/gemini-2.5-flash'`, `synthModel: 'anthropic/claude-sonnet-4-6'`, `maxUsd: 2`, `cooldownHours: 12`, `excludePatterns: ['medical', 'therapy']` |

Because the insert never updates an existing row, user edits to the payload survive restarts. The seed also rewrites a `synthModel` or `patternModel` equal to `claude-sonnet-4-6` to `anthropic/claude-sonnet-4-6`. Only when it made that rewrite, and the job is disabled with a `last_error` matching `timed out`, does it re-enable the job and reset `consecutive_errors`.

`executeIsolated` (`cron/executor.mjs`) sends `payload.type === 'dream-cycle'` to `executeDreamCycle` before payload validation and model routing. The job returns `{ sessionId: null, costUsd, inputTokens, outputTokens, responseText: <summary> }`. The cron service passes `db` (its own SQLite handle) and `log` in `deps`, but not `invoke`. Cron dispatch in general is in [cron-engine-routing.md](cron-engine-routing.md).

### Run sequence

`runDreamCycle(payload, deps)` in `src-tauri/sidecar/cron/dream-cycle.mjs`:

1. Resolves the vault (`deps.vaultRoot` or `requireVaultRoot()`). None: returns `skipped: 'no-vault-root'`.
2. Reads `.orion/dream-cycle/state.json`. When fewer than `cooldownHours` (default 12) have passed since `lastSuccessAt`, returns `skipped: 'cooldown'`.
3. Creates a cost tracker capped at `maxUsd` (default 2).
4. **Significance filter** (`significanceFilter`). Lists journal files named `YYYY-MM-DD.md` dated from `lookbackDays` (default 7) days ago through yesterday (UTC), oldest first. For each non-empty day:
   - drops it when it matches any `excludePatterns` entry as a whole word, case-insensitive (`exclude-pattern`);
   - hashes the content (SHA-256) and reuses a cached `dream_verdicts` row for `(file_path, content_hash)` when one exists;
   - otherwise stops the loop when the estimate (`filterEstimateUsd`, default 0.002) would exceed the budget, scores the day, and saves the verdict with `INSERT OR REPLACE`.
   Scoring (`defaultScoreJournalDay`) sends up to 24,000 characters to `filterModel` and expects `{"verdict":"worth|routine","reason":…}`. A route that does not resolve, a failed or timed-out call, or unparseable output falls back to `heuristicVerdict`, a keyword regex (`decided`, `learned`, `risk`, `pricing`, …). A fallback verdict is saved to `dream_verdicts` like a model verdict, with the configured `filterModel` in the `model` column, so that day is not re-scored by the model until its content changes.
5. **Synthesis** (`synthesize`). Takes the `worth` days oldest first, at most `maxSynthDays` (default 3) per run; the rest are reported as `deferred`. The cap is applied before the reflection-exists check, so worth days that already have a reflection still take slots: a deferred day is reached only after the older worth days leave the `lookbackDays` window. For each day in the slice it skips when the reflection file already exists, stops on budget (`synthEstimateUsd`, default 0.04), and asks `synthModel` (up to 48,000 characters) for a markdown reflection. A failure falls back to `fallbackReflectionBody`, which quotes up to six journal lines verbatim. The template file has the same name a model reflection would have, so it blocks a model reflection for that content on later runs. The file gets frontmatter `kind: reflection`, `date`, `source: dream-cycle`, `status: candidate`, `sourceJournal`, `contentHash`, `model`, `createdAt`.
6. **Patterns** (`patterns` → `runPatterns`). Reads `.orion/reflections/*.md` from the last `patternLookbackDays` (default 30) with `status: candidate`. Builds clusters from `[[wikilinks]]`, `#hashtags` and words of 5+ letters, linking two reflections at Jaccard similarity of at least 0.3, and keeps connected components with at least `minEvidence` (default 3) members. When clusters exist, one budget check against `patternEstimateUsd` (default 0.08) runs before any model call; if it fails the phase writes nothing. Each cluster goes to `patternModel` (default `anthropic/claude-sonnet-4-6`) for `{summary, insight, entities, topics}`, with `fallbackPatternForCluster` on failure. Each new pattern is written to `.orion/patterns/` (frontmatter `kind: pattern`, `status: candidate`, `evidence` paths) and stored as a `memory_consolidations` row by `storeConsolidation`: a `ctx.storeConsolidation` hook when one is set (`runDreamCycle` never sets it), else `memory_store_consolidation` over `ctx.invoke`, else `storeConsolidationDirect` (`INSERT OR IGNORE` into `memory_consolidations` and `memory_consolidations_fts` on `deps.db`). On the cron path neither hook nor invoke is set, so the direct insert runs; with no `db` it writes no row and the pattern file is the only output. Pattern ids are `pat_` plus 16 hex chars of a hash over summary, insight and evidence.
7. Writes `lastSuccessAt` and `lastSummaryAt` to `state.json` and returns a summary line (`Dream-cycle: N journal day(s) scored, …`).

### Rails

- **Writes stay in `.orion/`.** `writeOrionTextFile` rejects any path outside `<vault>/.orion` (`assertOrionWritePath`) and refuses empty text. An existing file is copied to `.backup-<timestamp>.md` in the same directory first.
- **Every model call is bounded.** `runDreamCompletion` calls `runPiCompletion` (`engine/pi-session-host.mjs`) with a utility policy from `mintBackgroundRunPolicyContext` (memoised per process) and aborts after `DEFAULT_DREAM_LLM_TIMEOUT_MS` (60 s). Routes come from `resolvePiModelRoute`; a failure logs `[dream-cycle] <phase>: model "…" is not a provider/model route` and the phase uses its template.
- **Cooldown is written only on success.** An exception in any phase propagates to the cron service and leaves `state.json` unchanged, so the next fire retries.
- **Idempotent files.** Reflection names are `<date>-<first 10 hex of content hash>`, so an unchanged day is never synthesised twice and a changed day gets a new candidate. Pattern names derive from the model's `summary` and `insight` plus the evidence paths, and existing pattern files are skipped. Because reflections stay `candidate`, every run re-clusters the last 30 days and sends each cluster to `patternModel` again; when the model words a summary differently, a new pattern file and `memory_consolidations` row are written for the same evidence.
- **No index signal on the cron path.** `synthesize` and `runPatterns` fire `index_path` (`source: 'reflection'` / `'pattern'`) only when `ctx.invoke` is set. The cron service does not set it. `MemoryIndexer` in `src-tauri/src/memory/indexer.rs` walks `.orion/agent-memory`, `.orion/memory`, `.orion/journal`, `.orion/reflections` and `.orion/patterns` during its memory-dir indexing; see [rust-memory-search.md](rust-memory-search.md).

### Candidates and acceptance

Reflections and patterns are staged with `status: candidate` and their bodies tell the reader to review before promoting anything. No code in the tree changes that status or promotes a candidate; the pattern phase reads only `candidate` files. Check with `rg -n "status: accepted|status: candidate" src-tauri src`.

## Nightly memory distillation

`cron/memory-distillation.mjs` compacts per-agent `MEMORY.md` bundles. It is seeded as a built-in `0 4 * * *` job (`_seedMemoryDistillationJob`: id `cjob_builtin_memory_distillation`, `timeout_seconds = 300`, payload `model: 'google/gemini-2.5-flash'`) and dispatched on `payload.type === 'memory-distillation'`. It enumerates bundles with `listAgentMemoryBundles`, selects those with at least `DISTILL_MIN_EPISODES` (8) `kind: episode` entries or within 90% of either cap, and asks a model to merge episodes into facts under `DISTILLATION_GUARDRAIL`. The output is validated in code (`stripDontCapture`, the caps, and a must-be-smaller check in `validateDistilled`); on failure the original bundle is kept. A `.backup-<stamp>.md` is written next to the bundle before any write-back, and the write-back is skipped when the backup fails. It writes files only, never the DB.

## Changing this safely

- **New memory tool.** Add it inside `createMemoryMcpServer`, push it onto `gatedTools`, and add its name to the `Orion tools:` log line. Name it bare in prompts and agent configs (see [skill-authoring.md](skill-authoring.md)). Return `textResult(…, true)` on failure rather than throwing. Regenerate `src/lib/generated/tools-catalog.json` and `src/lib/generated/cross-engine-tools.json` with `npm run generate:tools` (`scripts/generate-tools-catalog.mjs`); the prompt lint rejects a `tools` entry that is missing from `cross-engine-tools.json`.
- **New Rust command.** Add the arm in `handle_memory_invoke` (`src-tauri/src/sidecar/registry/memory_invoke.rs`). Keep it fast: the chat path gives it 8 s including any semaphore wait. Indexing work goes through `index_path`, which only enqueues.
- **Changing the chunk INSERT.** Change `MEMORY_STORE_INSERT_SQL` in both `lib/memory-store-shared.mjs` and `memory_invoke.rs`, or the parity test fails.
- **Changing file layouts.** The Rust indexer, `listAgentMemoryBundles`, `listJournalDayFiles` (expects `YYYY-MM-DD.md`) and `listReflectionFiles` (reads `date:` and `status:` frontmatter) all depend on the paths and formats above. A journal file with another name is invisible to the dream cycle.
- **Dream-cycle models.** Use `provider/model` strings in the payload. `resolvePiModelRoute` also accepts a bare `claude-*` id and sends it to the `orion-anthropic` transport, while `anthropic/<id>` uses the `anthropic` transport. An unroutable value does not fail the job; the affected phase falls back to its template or heuristic, and the only trace is the `[dream-cycle] … is not a provider/model route` line in the cron log.
- **Timeouts.** Keep the JS bridge deadline above 8 s and the dream per-call timeout well under the 900 s job timeout.

## Key files

| Path | Owns |
|---|---|
| `src-tauri/sidecar/memory/tools.mjs` | `createMemoryMcpServer`, `buildMemoryToolDefs`: every tool on the `orion` server |
| `src-tauri/sidecar/memory/invoke.mjs` | `createInvokeBridge`: request ids, 15 s deadline, late-reply logging |
| `src-tauri/sidecar/memory/para-direct.mjs` | `createParaRead`: in-process PARA reads with bridge fallback |
| `src-tauri/sidecar/memory/embed-after-store.mjs` | `isKnowledgeStoreCommand`, `triggerEmbedPending` |
| `src-tauri/sidecar/memory/extract.mjs` | PDF and HTML text extraction subprocess run by the Rust indexer (argv paths in, one JSON array out) |
| `src-tauri/sidecar/agents/agent-memory.mjs` | Agent memory and journal writers, caps, `buildAgentMemorySection`, `listAgentMemoryBundles` |
| `src-tauri/sidecar/lib/memory-store-shared.mjs` | `storeChunk`, `deleteChunk`, `MEMORY_STORE_INSERT_SQL` |
| `src-tauri/sidecar/hooks/signal-detector-hook.mjs` | Passive capture: prefilter, dedupe, journal write, searchable chunk |
| `src-tauri/sidecar/hooks/signal-detector-core.mjs` | Model leg of signal extraction (2.5 s) |
| `src-tauri/sidecar/hooks/trusted-evaluator-service.mjs` | In-process evaluator binding to `runPiCompletion` |
| `src-tauri/sidecar/hooks/context/memory-recall.mjs` | Per-turn FTS recall and prior-turn enrichment reader |
| `src-tauri/sidecar/query/memory-enrichment.mjs` | Post-turn enrichment write, retained bridges, result fan-out |
| `src-tauri/sidecar/query/neutral-mcp-catalog.mjs` | Per-query bridge creation and `orion` tool group registration |
| `src-tauri/sidecar/cron/dream-cycle.mjs` | Dream cycle phases, verdict cache, rails |
| `src-tauri/sidecar/cron/memory-distillation.mjs` | Nightly bundle compaction |
| `src-tauri/sidecar/cron/cron-service.mjs` | Built-in job seeds; cron-host `invokeMemoryResult` routing |
| `src-tauri/src/sidecar/registry/routing.rs` | Chat-path `InvokeMemoryRequest` handling, 8 s ceiling |
| `src-tauri/src/sidecar/registry/memory_invoke.rs` | `handle_memory_invoke` command table, Rust `MEMORY_STORE_INSERT_SQL` |
| `src-tauri/tests/memory_invoke_sql_parity.rs` | Node/Rust INSERT parity test |
| `src/db/migrations/runner.ts` (`applyMigration0058`) | `dream_verdicts` table |

## Related docs

- [rust-memory-search.md](rust-memory-search.md): indexing, embeddings, hybrid search and ranking in Rust
- [memory-ui.md](memory-ui.md): Memory and Explore screens
- [builtin-mcp-servers.md](builtin-mcp-servers.md): the four internal servers and the spawn gate
- [para-runtime.md](para-runtime.md): the PARA tools on the same server
- [agents-as-first-class-entities.md](agents-as-first-class-entities.md): static agent memory vs the accumulating store
- [hooks.md](hooks.md): hook dispatch and the trusted evaluator
- [cron-engine-routing.md](cron-engine-routing.md): cron dispatch and the `knowledge_search` name collision
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): background run policy
