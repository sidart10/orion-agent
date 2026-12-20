> Last verified against code: **2026-11-11**.

# Rust memory and search pipeline

This doc covers the Rust half of Orion memory in `src-tauri/src/memory/`: the local embedding model, the memory tables and the vector and full-text indexes, file ingestion and chunking, the reindex queue, hybrid search and ranking, the edge graph and its audits, and the commands that expose all of it to the webview and to the sidecar. Read it before you change a memory table, the chunker, the ranking, or any `memory_*` command. The Node side (memory tools, the invoke bridge from the JS end, the dream cycle) is in [memory-runtime.md](memory-runtime.md). The Memory and Explore screens are in [memory-ui.md](memory-ui.md). What leaves the device is in [outbound-data-flows.md](outbound-data-flows.md).

## Boot: what gets built and when

The order is fixed in `run` and its `setup` closure in `src-tauri/src/lib.rs`.

1. `memory::schema::register_sqlite_vec` registers the sqlite-vec extension through `sqlite3_auto_extension`, before any connection opens. Every later `rusqlite` connection in the process gets `vec0`.
2. `DbState::new` (`src-tauri/src/db/mod.rs`) opens the root database (`<app_data_dir>/orion.db`) at boot and calls `schema::ensure_memory_tables`; the profile database replaces it when `set_active_vault` calls `DbState::reconnect`, which calls `ensure_memory_tables` again after the new connection is published. A failure in `ensure_memory_tables` is logged (`[DB] Memory tables init failed (non-fatal)` at boot, `[DB] Memory tables init failed during reconnect (non-fatal)` on a vault switch) and boot or the switch continues.
3. `LocalProvider::new(Some(<app_data_dir>/fastembed))` loads the embedding model. On success, `EmbeddingService::with_providers(vec![local], <DbState connection>)` is stored in `AppState.embedding_service`.
4. On failure the app runs in FTS-only mode: `embedding_service` stays empty, the log says `Running in FTS-only mode`, and a Sentry warning `Embedding service unavailable: …` is sent. Keyword search keeps working: webview `memory_search` falls back to `search_fts_only`. `memory_embed`, `memory_index_file`, `memory_index_all` and `memory_index_sessions` return `Embedding service not initialized`.
5. `memory::reindex_queue::init` runs in both modes. It receives the embedding service (or `None`), the `AppState.multimodal_provider` slot (always empty, see below) and a closure that re-reads the vault root at drain time.

Steps 3 to 5 run only inside the `Ok` branch of `DbState::new`. When `DbState::new` fails, boot logs `[DB] rusqlite init deferred`, and neither the embedding service nor the reindex queue is created for that process.

The app data directory per OS, and the profile database path, are in [vault-path-model.md](vault-path-model.md). The full boot sequence is in [app-lifecycle.md](app-lifecycle.md).

## Embeddings

`src-tauri/src/memory/embeddings.rs` defines the provider trait and the only working provider.

| Item | What it does |
|---|---|
| `EmbeddingProvider` | Trait: `id`, `model`, `dims`, `embed_query`, `embed_batch`. |
| `LocalProvider` | fastembed `EmbeddingModel::MultilingualE5Small`, id `local`, model `multilingual-e5-small`, 384 dimensions. The ONNX model sits behind a `Mutex` because fastembed's `embed` needs `&mut self`. |
| `EmbeddingService` | Tries providers in order and caches results in `memory_embedding_cache`. |
| `hash_text` | SHA-256 hex. Used for cache keys, chunk hashes, chunk ids and file delta hashes. |
| `normalize::sanitize_and_normalize` | Drops NUL bytes and collapses all whitespace to single spaces. Runs before hashing and before embedding. |

`EmbeddingService::embed_query` flow:

1. Sanitize the text, hash it.
2. Look up `memory_embedding_cache` by `hash` only (`SELECT embedding … WHERE hash = ?1 LIMIT 1`). A hit returns the cached vector, stored as JSON text. A cache query or JSON parse error fails the call; it does not fall through to the provider.
3. On a miss, call each provider in order. The first success is cached with `INSERT OR REPLACE` and returned. A cache write failure is ignored.
4. If every provider fails, `is_available()` turns false and the call returns `All N providers failed`.

`is_available()` starts false and turns true only after a provider call succeeds (a cache hit does not set it). `memory_status` and `memory_embedding_probe` read it, so they report no provider until the first uncached embed of the process.

The text is embedded as given. No `query:` or `passage:` prefix is added.

### The retired remote lane

`src-tauri/src/memory/embeddings_cloud.rs` keeps `CloudProvider` and `GeminiMultimodalProvider` as typed-unavailable shims. Every embedding method (`embed_query`, `embed_batch`, the async variants and `embed_multimodal`) returns `EmbedError("remote cloud and multimodal embeddings are unavailable; use the local embedding provider")` before reading its input. Constructors discard keys and URLs. `remote_embedding_audit_snapshot` returns zero for credential reads, remote calls, payload disclosures and request constructions.

Nothing constructs a remote provider. `AppState.multimodal_provider` (`src-tauri/src/state.rs`) is created as `None` and no code writes it. `MemoryIndexer::with_multimodal_provider` ignores its argument and returns `self`. To list the remaining call sites: `rg -n "GeminiMultimodalProvider|CloudProvider|multimodal_provider" src-tauri/src`.

### Two model instances

The sidecar bridge does not use `AppState.embedding_service`. `src-tauri/src/sidecar/registry/memory_invoke.rs` holds its own `LOCAL_PROVIDER: OnceLock<Option<LocalProvider>>`, loaded on the first bridge call that needs it, from the same `<app_data_dir>/fastembed` cache. A process that serves both the webview and the sidecar holds two copies of the model. The bridge builds a fresh `EmbeddingService` per call over that singleton and a separate pooled cache connection (`CACHE_CONN`).

### Lock contract

The boot-time `EmbeddingService` is built over `Arc::clone(&db_state.conn)`, the same `std::sync::Mutex<Connection>` that `DbState` hands to Tauri commands. `embed_query` locks that mutex for the cache lookup and the cache write. A caller that already holds `db_state.conn` must not call `embed_query` on this service: `std::sync::Mutex` is not re-entrant. `MemoryIndexer` and `SessionIndexer` release their DB guard before each `embed_query` call. The bridge is not affected because its service uses `CACHE_CONN`.

Three webview commands in `src-tauri/src/commands/memory.rs` call `embed_query` on this service while they hold the `db_state.conn` guard: `memory_search` (its `hybrid_search` branch), `memory_store` and `memory_update_chunk_text`. On a process where the embedding service exists, those calls re-lock a mutex the same thread already holds. In FTS-only mode they skip `embed_query` and are unaffected.

## Tables

`schema::ensure_memory_tables` creates everything with `IF NOT EXISTS` (or a `sqlite_master` check for the virtual tables) and is safe to run on every boot and vault switch. List the tables it expects with `rg -n -A14 "pub const MEMORY_TABLES" src-tauri/src/memory/schema.rs`; `memory_consolidations_fts` is created but not in that list.

| Table | Kind | Key | Holds |
|---|---|---|---|
| `memory_chunks` | table | `id` | One row per chunk: text, `hash`, `source`, `path`, line range, `entity_id`/`entity_type`, `memory_type`, `tags`, `conversation_id`, `model`, `embedding_source`, `embedding_json`, and enrichment columns (`summary`, `extracted_entities`, `topics`, `importance`, `confidence`, `connections`, `enrichment_model`, `enriched_at`). |
| `memory_vec` | `vec0` | `id` | `embedding float[384]`, little-endian f32 blob. Same `id` as the chunk. |
| `memory_fts` | `fts5`, `porter` tokenizer | none | Indexed `text`; unindexed `id`, `path`, `source`, `entity_id`, `entity_type`, `memory_type`. |
| `memory_embedding_cache` | table | `(provider, model, hash)` | Embedding JSON per sanitized-text hash. |
| `memory_files` | table | `path` | Delta state per source file: `hash`, `mtime` (ms), `size`, `chunk_count`. |
| `memory_sync_state` | table | `key` | Progress keys, for example `last_session_message_id`. |
| `jobs` | table | `(kind, job_key)` | Lease-based job rows (status, lease, retry, watermarks). |
| `stage1_outputs` | table | `thread_id` | Intermediate extraction output. |
| `memory_consolidations` | table | `id`, unique `source_chunk_ids` | Cross-chunk summaries and insights. |
| `memory_consolidations_fts` | `fts5`, `porter` | none | `summary`, `insight`; unindexed `id`, `topics`. |
| `memory_edges` | table | `(from_id, to_id, edge_type)` | Typed, weighted edges. No foreign keys. |
| `entity_changes` | table | `id` | Append-only PARA field changelog. |
| `page_versions` | table | `id` | Hash trail per path with a diff snippet. |
| `extracted_text_cache` | table | `content_hash` | Extracted PDF/HTML body text keyed by the source-bytes hash. |

`memory_vec` and `memory_fts` have no foreign key to `memory_chunks`. Every writer keeps the three in step by id (or by `path` for FTS deletes). A chunk without an FTS row is invisible to keyword search; a chunk without a `memory_vec` row is invisible to vector search.

### Versioning and one-shot markers

The memory schema shares the `schema_migrations` table with the TypeScript migration chain (`src/db/migrations/runner.ts`). `ensure_memory_tables` writes these rows with `INSERT OR IGNORE`:

| Version | Constant | Meaning |
|---|---|---|
| 23 | `MEMORY_SCHEMA_VERSION` | Memory schema level. Nothing reads it back to decide an upgrade; columns are added by a `PRAGMA table_info` check. |
| 9009 | `ONE_TIME_WIPE_MARKER_VERSION` | `attempt_one_time_wipe` has run on this database. |
| 9010 | `ENTITY_ID_BACKFILL_MARKER_VERSION` | `indexer::backfill_entity_ids` has run on this database. |

Do not reuse 9009 or 9010 for a TypeScript migration. The TS runner does not trust `MAX(version)` alone; see `applyMigrations` and [migrations-log.md](migrations-log.md).

`attempt_one_time_wipe` inserts the 9009 marker and, only when the insert is new, deletes all rows of `memory_vec`, `memory_fts`, `memory_chunks` and `extracted_text_cache` and runs `indexer::reconcile_orphans`, all in one transaction. Source files are not touched. When it returns `true`, `ensure_memory_tables` calls `reindex_queue::enqueue_full_rebuild`. When the marker already exists, `needs_derived_index_repair` checks for the state where `memory_files` claims chunks but `memory_chunks` or `memory_fts` is empty, and enqueues a full rebuild if so. Errors in both are logged and boot continues.

Every call of `ensure_memory_tables` also rewrites `memory_type = 'PREFERENCE'` to `'USER_PREFERENCE'` in `memory_chunks` and `memory_fts` (a no-op once no such rows remain). Each boot also logs the blank-`entity_id` ratio among PARA chunks (`report_entity_id_completeness`) and warns above `ENTITY_ID_BLANK_WARN_RATIO`.

## Ingestion

### What gets indexed

`MemoryIndexer::index_all_para_with_root` (`src-tauri/src/memory/indexer.rs`) walks, in order:

1. `Projects/`, `Areas/` and `Resources/` under the vault root (`entity_type` `project`, `area`, `resource`; `source = 'para'`). `Archive/` and `Inbox/` are not walked. Each entity directory gets its `entity_id` from its manifest (`extract_entity_id_from_meta`). `collect_indexable_files` recurses the bundle, skipping dot-entries and the directories in `STRUCTURAL_SKIP_DIRS` (`session-logs`).
2. `index_memory_dirs` under `<root>/.orion/`: `agent-memory/<slug>/MEMORY.md` (`source` and `entity_type` `agent-memory`, `entity_id` = slug), and the top level `*.md` of `memory/`, `journal/`, `reflections/` and `patterns/` (`source` `memory`, `journal`, `reflection`, `pattern`).
3. Garbage collection: `gc_orphaned_chunks(root)` drops rows for paths under the root whose file is gone (decided per path by `reconcile_decision`: only `NotFound` or "no longer a regular file" deletes) and rows under a structural-skip directory. A second pass in `index_all_para_with_root` then deletes every row whose path is under the legacy flat `~/Orion` but not under the current root.
4. Edge reconcile: `reconcile_para_edges`, `reconcile_wikilink_edges`, `reconcile_orphans` (see Edges). Their errors go into the batch result; they do not stop the run.

A file qualifies when `is_text_bearing` (`.md`, `.markdown`, `.txt`, `.text`, `.json`, `.yaml`, `.yml`, except files named `_meta.yaml` and `log.md`), `detect_doc_kind` (`.pdf`, `.html`, `.htm`, `.xhtml`) or `detect_media_kind` (image and video extensions) accepts it.

### Per-file dispatch

`MemoryIndexer::index_file(path, entity_id, entity_type, source)`:

| File kind | Path taken | Result |
|---|---|---|
| PDF or HTML | `index_extracted_file` | Body text from the Node helper, then the text pipeline. `embedding_source = 'fastembed'`. |
| Image or video | `index_media_file` | Skipped with `no multimodal provider configured`, because no provider is ever installed. |
| Anything else | `index_text_file` | Read as UTF-8, chunked, embedded locally. |

`index_extracted_file` hashes the raw bytes (`hash_text` over a UTF-8-lossy view), skips if unchanged, then calls `get_extracted_text`: a hit in `extracted_text_cache` avoids the subprocess; a miss runs `spawn_node_extractor` on `src-tauri/sidecar/memory/extract.mjs` (resolved by `resolve_extract_helper_path`) and caches the text, including an empty string. Limits are constants at the top of `indexer.rs` (`EXTRACTOR_TIMEOUT`, `EXTRACTOR_MAX_CONCURRENCY`, byte caps). An extraction failure for one file, or an unavailable Node runtime, logs and returns `skipped`; the indexer does not fail. The extractor process lifecycle (generation fence, drain on auth change and shutdown) is driven from `commands/auth.rs` and `lib.rs` through `fence_advance_and_drain_node_extractors` and `reopen_node_extractors_after`.

The `pdf_rasterization` Cargo feature (off by default; `src-tauri/Cargo.toml`) compiles `memory/pdf_rasterizer.rs` into `index_media_file`. PDFs are routed to extraction before media dispatch, so that branch is not reached for `.pdf` paths.

### The text pipeline

`index_text_file` and the tail of `index_extracted_file` do the same steps:

1. Delta check. Skip when `memory_files.hash` equals the new content hash and `has_derived_index_rows` confirms chunk, FTS and vector rows still exist for the path (vector rows count must reach the chunk count). A matching hash alone does not skip, so a wiped index is rebuilt.
2. Chunk with `chunk_for_indexing`.
3. Delete the path's old rows from `memory_vec` (by chunk id), `memory_fts` (by path) and `memory_chunks` (by path).
4. For each chunk: `embed_query`, then insert into `memory_chunks`, `memory_vec` and `memory_fts`. The chunk id is `chk_` plus the first 12 hex chars of `hash_text("<path>:<chunk hash>")`.
5. Upsert `memory_files` with hash, mtime, size and chunk count.

These steps are not one transaction. If an embed fails part way, the error is returned, the old rows are already gone, and `memory_files` still holds the previous hash and chunk count. The next run re-indexes the file, because either the hash differs or `has_derived_index_rows` fails.

The chunk id depends only on the path and the chunk text, and the insert is a plain `INSERT`. Two chunks with identical text in one file (for example two identical sections) produce the same id, the second insert fails with a primary-key error, and the file is left in the half-indexed state above on every run until its text changes.

When chunking yields no chunks (an empty or whitespace-only text file), `index_text_file` returns before step 3: the path's old rows stay and `memory_files` is not updated. `index_extracted_file` instead upserts `memory_files` with a chunk count of 0 for an empty extraction.

### Chunking

`src-tauri/src/memory/chunker.rs`, default `ChunkConfig` 512 tokens with 50 tokens of overlap, where a token is estimated as 4 bytes.

- `chunk_markdown` packs whole lines until the budget is reached, then starts the next chunk with trailing lines worth up to the overlap.
- `chunk_markdown_headings` starts a new section at every ATX heading line (`#` to `######` after optional leading whitespace, followed by a space, a tab or end of line; fenced code blocks are not recognised, so a `# ` line inside one also starts a section), keeps any preamble as its own section, and sub-splits a section over budget with `chunk_markdown`, re-mapping line numbers to the file.
- `chunk_for_indexing` uses `chunk_markdown` for manifest files (`index.md`, `claude.md`, `notes.md`, case-insensitive) and `chunk_markdown_headings` for everything else. For `index.md` the `---` frontmatter is removed first with `para::frontmatter::split_frontmatter`, so YAML keys are not indexed as prose.

Whitespace-only chunks are dropped. Line numbers are 1-indexed; for `index.md` they count from the first line after the stripped frontmatter, not from the top of the file.

### FTS-only indexing

`FtsOnlyIndexer` has the same delta check (without the vector requirement), chunking and cleanup, writes `model = 'none'` and no `memory_vec` rows. It reads every file with `read_to_string` and has no extraction or media branch, but it walks the same file set (`collect_indexable_files`): `.html`, `.htm` and `.xhtml` files are indexed as raw markup, and PDFs and media files fail the UTF-8 read and are recorded as per-file errors. Its `index_all_para_with_root` walks PARA and `.orion/` and runs the three edge reconcilers, but has no garbage-collection pass: neither `gc_orphaned_chunks` nor the legacy `~/Orion` cleanup runs, so rows for deleted files stay until a path job for them reaches `prune_under_prefix` or `index_dir`, or a full rebuild runs with a model loaded.

### Session transcripts

`SessionIndexer::index_new_messages` (`memory/session_indexer.rs`), reached only through the `memory_index_sessions` command:

1. Read `last_session_message_id` from `memory_sync_state`.
2. Select `messages` rows with `id > last_id` and role `user` or `assistant`, ordered by `created_at`.
3. Group by conversation, strip ```` ```tool_call ```` blocks, prefix `[User]` or `[Assistant]`, join, and chunk with `chunk_markdown`.
4. Insert each chunk with id `ses_<chunk hash prefix>`, `source = 'session'` and the `conversation_id`, plus vector and FTS rows.
5. Store the id of the last selected row (in `created_at` order) as the new watermark.

`id > last_id` compares the message ids as text. The chunk insert is a plain `INSERT`, so a chunk whose `ses_` id already exists (the same chunk text indexed before) raises a primary-key error; any error returns before step 5 and the watermark does not advance. Chunks inserted before the error stay, so the next run selects the same messages, rebuilds the same leading chunks and stops on the same primary-key error.

## The reindex queue

`src-tauri/src/memory/reindex_queue.rs` is the only place indexing runs outside a user command. It exists because the chat-path bridge gives a memory call 8 seconds; indexing a document or a whole vault takes longer.

- **Singleton.** `QUEUE: OnceLock<ReindexQueue>` holds the sender. `init` is idempotent and spawns the thread `orion-reindex-queue`. Callers use the free functions `enqueue_path(path, source, entity_type)` and `enqueue_full_rebuild()`, which need no `AppState`.
- **Pre-init buffer.** A job sent before `init` goes into `PENDING` and is replayed by `init`. This is how the full rebuild enqueued from `DbState::new` survives boot. Both enqueue functions return `false` only when the worker channel is closed.
- **Debounce.** Path jobs are buffered; each new path resets a `DEBOUNCE_MS` (500 ms) deadline. When it expires, `coalesce_buffer` de-duplicates by path (the last source and entity type win) and `drain_and_index` processes each path once.
- **Full rebuild.** A `FullRebuild` job first flushes buffered paths, then runs `index_all_para_with_root` on the vault root returned by the resolver at that moment.
- **Fresh connection per drain.** `build_worker_indexer` opens `crate::db::get_active_db_path()` with `open_with_pragmas` on every drain, so a vault switch is followed. If no path is published yet, buffered paths are kept for the next drain; a `FullRebuild` received at that moment is not kept.
- **Worker variant.** `select_worker_indexer` picks `WorkerIndexer::Full` (a `MemoryIndexer`) when an embedding service was passed to `init`, else `WorkerIndexer::FtsOnly`. The choice is made once per process.

`index_one_path` handles three cases: an existing directory is indexed with `index_dir` (same walk as the full rebuild, entity id from the directory's manifest, plus orphan cleanup inside it), an existing file with `index_file` and no entity id (its chunks get a blank `entity_id`), and a missing path is removed with `prune_under_prefix`. Defaults are `source = 'para'` and `entity_type = 'document'`. A path job does not run the edge reconcilers; only a full rebuild does.

Who enqueues: the bridge op `index_path` (`index_path_op` in `memory_invoke.rs`), PARA writes (`para_invoke.rs`, through `bundle_dir_for_reindex`), `memory_reindex_now`, and the wipe and repair paths in `schema.rs`. List them with `rg -n "reindex_queue::enqueue" src-tauri/src`.

## Search

### Entry points

| Caller | Function | Defaults |
|---|---|---|
| Webview `memory_search` (`commands/memory.rs`) | `hybrid_search` when `AppState.embedding_service` is set, else `search_fts_only` | `min_score` 0.35, `max_results` 6, `confidence_weighting` false |
| Sidecar `memory_search` (bridge) | `hybrid_search` when the bridge's `LOCAL_PROVIDER` loaded, else `search_fts_only` | `minScore` 0.0, `maxResults` 6; also reads `confidenceWeighting` |

Both accept `entityId`, `entityType`, `source`, `minImportance`, `topics`, `includeConsolidations` and `includeRelated`. `SearchFilters.conversation_id` exists but neither search function reads it. `search_fts_only` ignores `includeConsolidations` and `includeRelated`, and it does not apply confidence weighting, so in FTS-only mode those options have no effect on the result.

### Hybrid flow

`search::hybrid_search` (`src-tauri/src/memory/search.rs`):

1. Return empty for a blank query. Embed the query; an embedding error fails the whole search.
2. `vector_search`, top 20. sqlite-vec KNN (`embedding MATCH ?1 AND k = ?2`) with `k = max(limit * 3, 50)`, joined to `memory_chunks`. The entity, type, source and `min_importance` filters are applied in Rust after the KNN, because the KNN cannot take them. A missing `importance` counts as 0.
3. `fts_search`, top 20. `hybrid::build_fts_query` splits the query on characters that are not alphanumeric or `_`, quotes each token and joins them with `OR`. The entity, type and source filters go into SQL. When `min_importance`, `topics` or `confidence_weighting` is set, the query joins `memory_chunks`, fetches `limit * 3`, filters importance, and multiplies the bm25 rank by 1.5 for chunks whose `topics` JSON shares a topic (case-insensitive), then re-sorts.
4. `merge_hybrid_results` with weights 0.5 and 0.5 (Reciprocal Rank Fusion, see below).
5. `include_consolidations`: up to 5 hits from `search_consolidations` are added with `score = consolidation score * top score * 1.2`, `source = 'consolidation'`, then the list is re-sorted.
6. `include_related`: when the top result has a non-empty `entity_id`, `edge_query_impl` gives its neighbours, `load_chunks_by_entity_id` loads up to 5 chunks per neighbour, and new chunk ids are appended with `score = top score * 0.2`. There is no re-sort, so neighbours always rank after primary hits. An edge query error is logged and ignored.
7. Drop results below `min_score`, then truncate to `max_results`.

`search_fts_only` runs `fts_search` for `max_results * 2`, converts each bm25 rank with `bm25_rank_to_score` (`1 / (1 + |rank|)`, non-finite treated as 999), filters `min_score`, sorts by score descending and truncates. FTS5 `bm25()` is more negative for a stronger match, so this mapping gives a stronger match a lower score: after the sort, the weakest of the fetched matches come first, and a `min_score` threshold removes the strongest ones.

`search_consolidations` keeps tokens of 3 or more characters, joins them with `OR` and queries `memory_consolidations_fts`; without that table it falls back to `LIKE` per keyword and scores by the fraction of keywords matched.

### Ranking and score ranges

`merge_hybrid_results` (`src-tauri/src/memory/hybrid.rs`):

- Each list contributes `1 / (RRF_K + position)` with `RRF_K = 60.0` and position starting at 0.
- A chunk's base score is `vector_weight * vector_rrf + text_weight * text_rrf`. A chunk in both lists adds both.
- With `confidence_weighting`, the base is multiplied by `0.5 + 0.5 * confidence`, with a missing confidence treated as 0.5.
- Results are sorted by score, descending. Snippets are cut to 500 bytes on a char boundary with `...` appended.

The score scale depends on the mode, and `min_score` compares against the raw value:

| Mode | Score range |
|---|---|
| Hybrid, chunk rows | At most `0.5/60 + 0.5/60`, about 0.0167, for a chunk ranked first in both lists. Related-neighbour rows get 0.2 of the top score. |
| Hybrid, consolidation rows | Consolidation score (the negated FTS5 rank, unbounded above) times the top chunk score times 1.2, so it can exceed the chunk-row maximum. |
| FTS-only | `(0, 1]` from `bm25_rank_to_score`. |

A threshold chosen for one mode is not meaningful in the other. The webview `memory_search` default `min_score` of 0.35 is above the hybrid chunk-row maximum, so in hybrid mode that default removes every chunk row; only consolidation rows can pass it. The bridge default of 0.0 keeps everything. Test any change to `min_score` defaults in both modes.

## Edges

`memory_edges` holds typed edges between ids. The endpoints are PARA entity ids (`proj_*`, `area_*`, `res_*`, `task_*`), agent-chosen ids, or raw wikilink text; they are not chunk ids.

### Writers

| Writer | Values | On conflict |
|---|---|---|
| `edge_upsert_impl` (`commands/memory.rs`), used by `memory_edge_upsert`, the bridge op and `para_invoke.rs` | Caller's type, strength, source | `DO UPDATE` strength, source, `updated_at`; keeps `created_at` |
| `reconcile_para_edges` (`indexer.rs`) | From `para_projects.area_id`, `para_tasks.project_id`, `para_resource_projects`, `para_resource_areas`; types `belongs_to`, `uses`, `references`; strength 0.5; source `yaml_sync` | `DO NOTHING`. Both endpoints must exist. |
| `reconcile_wikilink_edges` (`indexer.rs`) | `[[link]]` targets: `references` at 0.5, or `unresolved_wikilink` at 0.0 with the lowercased target text as `to_id`; source `wikilink` | Deletes the source entity's previous `source = 'wikilink'` edges first, then re-inserts |

### Readers

- `edge_query_impl(conn, focus)`: forward and reverse edges of `focus` with `strength > 0.2`, no self-loops, `ORDER BY strength DESC LIMIT 20`. Each row carries `neighbor_id`, the end opposite the focus. Read `neighbor_id`, not `to_id`, to get the neighbour. Used by `memory_edge_query`, `include_related`, and `memory_surrounding_neighborhood`. `unresolved_wikilink` rows (strength 0.0) never pass the floor.
- `memory_node_degree`: count of edges touching the id with `strength > 0.2`.
- `query_composer::compose_edge_query` (`memory_edge_query_composed`): AND-s up to five facets from `MemoryQueryDto` (the Rust twin of `src/lib/memory/MemoryQuery.ts`): `para`, `edgeType`, `timeWindow` (`7d`, `30d`, `90d`, `all`), `source`, `minStrength`. Every `para`, `edgeType`, `timeWindow` and `source` value is checked against a whitelist, and every value is bound as a parameter; an unknown enum value returns an error. The whitelists do not include the `wikilink` source or the `unresolved_wikilink` type, so those cannot be selected as filters. Results are capped at 100. Endpoint type and path hints come from `LEFT JOIN memory_chunks ON memory_chunks.id = edge endpoint`; for PARA-id endpoints those joins return NULL, and a `para` facet filters on that joined `entity_type`.
- `memory_graph_snapshot_impl`: builds nodes from the endpoints of the filtered edge set (default 200 edges, at most 200 nodes), resolving names from `para_projects`, `para_areas`, `para_resources` (`name`) and `para_tasks` (`title`), else a humanized id.

### Pruning

- `reconcile_orphans`: deletes edges whose `proj_`/`area_`/`res_`/`task_` endpoint (matched with `GLOB`, so `_` is literal) has no `para_*` row, and clears `para_tasks.project_id` values that point at a missing project. Archived entities keep their rows, so their edges stay.
- `dream_prune_impl`: deletes `source = 'inferred'` edges older than 180 days.

### Audits

| Tool | Entry | Behaviour |
|---|---|---|
| Index doctor | `memory_index_doctor` → `doctor::index_doctor_with_root` | Read-only. Reports orphaned chunks (file gone or no `memory_files` parent), `memory_vec`/`memory_fts` rows with no chunk, stale text files whose hash changed, PDFs stored both as `gemini-multimodal` and `fastembed`, link coverage and unresolved wikilinks. The command passes the active vault root so the doctor can also list PARA entity directories that have no `index.md`. Only `SELECT` statements and file reads. |
| Edges audit | `memory_edges_audit` → `edges_audit::run_audit` + `to_markdown` | Returns `Err` unless the process env has `ORION_ENABLE_EDGES_AUDIT=1`. Reads only, then writes `memory-edges-audit-<timestamp>.md` under `<current working directory>/.workflow/reports/` and returns that path with `totalEdges` and `resolvablePct`. |
| Dream census | `memory_dream_orient` → `dream_orient_impl` | Counts chunks (total and by source), orphan chunks (a non-empty `path` with no `memory_files` row), stale inferred edges, `memory_vec` rows. |
| Dream prune | `memory_dream_prune` → `dream_prune_impl` | One `BEGIN IMMEDIATE` transaction: orphan chunks (same definition) with their vec and FTS rows, `memory_vec` rows with no chunk, inferred edges over 180 days, cache rows over 30 days. Rolls back on any error. |

## Command surface

### Webview commands

Regenerate the registered list with:

```bash
rg -n "commands::(memory_|entity_change_|page_version_)|memory_trigger_reindex" src-tauri/src/lib.rs
```

All are synchronous `#[tauri::command]` functions in `src-tauri/src/commands/memory.rs`, except `memory_trigger_reindex`, an `async` command in `src-tauri/src/sidecar/cron_service.rs`. Argument names are camelCase at the JS boundary; result structs use `rename_all = "camelCase"`.

| Group | Commands | Notes |
|---|---|---|
| Model | `memory_embedding_probe`, `memory_embed`, `memory_status` | `memory_embedding_probe` never errors; `memory_status` errors only on a poisoned DB lock; `memory_embed` errors in FTS-only mode, on empty text, or when `embed_query` fails. |
| Indexing | `memory_index_file`, `memory_index_all`, `memory_index_sessions`, `memory_reindex_now` | The first three index inline on the command thread and need the embedding service. `memory_reindex_now` only enqueues a full rebuild and errors only when the queue was never initialized. |
| Search | `memory_search` | See Search. |
| Chunks | `memory_store`, `memory_get_by_type`, `memory_delete`, `memory_update_chunk_text`, `memory_enrich_chunk`, `memory_pin_surrounding_prose` | Write paths are described below. |
| Graph | `memory_edge_upsert`, `memory_edge_query`, `memory_node_degree`, `memory_edge_query_composed`, `memory_graph_snapshot`, `memory_surrounding_neighborhood`, `memory_vec_cosine`, `memory_cooccurrence_count` | `memory_vec_cosine` returns `None` if either vector is missing or empty, dimensions differ or a norm is zero, else cosine clamped to `[0, 1]`. `memory_cooccurrence_count` counts chunks whose `connections` text contains both ids within `within_days`, clamped to 1 to 365. |
| Diagnostics | `memory_index_doctor`, `memory_edges_audit`, `memory_dream_orient`, `memory_dream_prune` | See Audits. |
| Changelog | `entity_change_insert`, `entity_change_query_by_entity`, `page_version_insert`, `page_version_latest_hash`, `page_version_query_by_path` | Query limits default to 100, capped at 1000. `page_version_insert` ignores a duplicate `id`. |
| Cron | `memory_trigger_reindex` | Sends `{"type":"memoryReindex"}` to the cron host. |

To see which of these the webview actually invokes: `rg -n "\"(memory_[a-z_]+|entity_change_[a-z_]+|page_version_[a-z_]+)\"" src --glob "*.ts" --glob "*.tsx"`. `memory_trigger_reindex` has no webview caller, and `rg -n "memoryReindex" src-tauri/sidecar` finds no handler for the command it sends. The full command map is in [tauri-command-surface.md](tauri-command-surface.md).

### Chunk write paths

| Path | Chunk id | `source` | Writes |
|---|---|---|---|
| Webview `memory_store` | `mem_` + 12 hex of the content hash | `learning` | Chunk, vector (if the embed succeeds), FTS, in one transaction. Returns the existing id if any chunk has the same `hash`. |
| Bridge `memory_store` with a model (`store::memory_store_impl`) | `chk_` + 12 hex | `learning` | Same three tables, same dedup. |
| Bridge `memory_store` without a model | `chk_` + 12 hex | `learning` | Chunk with `model = 'none'` and FTS, using `MEMORY_STORE_INSERT_SQL`. |
| `memory_update_chunk_text` (webview and bridge) | unchanged | unchanged | New text and hash; FTS row replaced; vector replaced only when the embed succeeds. |
| `memory_pin_surrounding_prose` | `pinned-surrounding-<entity>-<unix ts>` | `user_pinned_surrounding` | `memory_chunks` only, `model = 'pinned'`. No FTS or vector row is written. |
| `store::embed_pending_impl` (bridge `memory_embed_pending`, cron `EmbeddingBackfillNeeded`) | n/a | n/a | For chunks with no `embedding_json` and no vector, sets `embedding_json`, `model = 'multilingual-e5-small'`, and inserts the vector, one savepoint per chunk. |

`MEMORY_STORE_INSERT_SQL` must match, apart from the placeholder style, the Node constant in `src-tauri/sidecar/lib/memory-store-shared.mjs`; `src-tauri/tests/memory_invoke_sql_parity.rs` enforces it. See [memory-runtime.md](memory-runtime.md).

### Sidecar bridge

Sidecar memory tools reach Rust through `invokeMemoryRequest` and `handle_memory_invoke` in `src-tauri/src/sidecar/registry/memory_invoke.rs`. The request and reply protocol, the 8-second chat-path ceiling, the single-permit `MEMORY_SEMAPHORE` for embedding commands (`memory_invoke_needs_onnx`) and the cron host's separate path without either are in [memory-runtime.md](memory-runtime.md). List the operations with:

```bash
rg -n '^        "[a-z_]+" \| "[a-zA-Z]+" =>' src-tauri/src/sidecar/registry/memory_invoke.rs
```

Rust-side facts that matter when you add an operation:

- The bridge keeps pooled connections `DB_CONN` and `CACHE_CONN`, opened lazily from `get_active_db_path`. `set_active_vault` (`commands/vault.rs`) calls `reset_connections` after `DbState::reconnect`, so the next call opens the new profile database.
- Operations that call `edge_upsert_impl`, `edge_query_impl`, `enrich_chunk_impl`, `dream_*_impl`, `entity_change_*_impl` and `page_version_*_impl` share those functions with the webview commands. Change the `_impl` function, not the wrapper.
- `index_path` only enqueues (`index_path_op`). Never index inline in a bridge operation.

## Failure behaviour

| Condition | Result |
|---|---|
| Model cannot load at boot | FTS-only mode for the process. Webview search uses `search_fts_only`; the reindex worker is `FtsOnly`. A later launch where the model loads, plus a reindex, adds vectors. |
| Bridge model cannot load | `LOCAL_PROVIDER` stores `None` for the process; bridge search is FTS-only and `memory_embed_pending` returns `skipped: true`. |
| Query embed fails during hybrid search | The search returns `Search embedding error`; it does not fall back to FTS. |
| `ensure_memory_tables` fails | Logged; boot and vault switch continue without the memory tables being guaranteed. |
| Node extractor missing or failing | That document is skipped; the batch continues. |
| Media file | Skipped with a log line. |
| No active DB path in the reindex worker | Buffered paths wait for the next drain. |

## Changing it safely

- **Embedding model or dimensions.** `memory_vec` is `float[384]`, `MEMORY_VEC_DIMS` is 384, `memory_embedding_probe` reports a literal 384, and inserts write the literal model name `multilingual-e5-small`. `memory_vec` is only created when absent, so a new width needs a migration that drops and rebuilds it, plus a full reindex. The embedding cache lookup ignores provider and model, so clear `memory_embedding_cache` too.
- **New table or column.** Add it to `ensure_memory_tables` with an idempotent create or a `PRAGMA table_info` check, add the table to `MEMORY_TABLES`, bump `MEMORY_SCHEMA_VERSION` and the header comment. Never write a destructive statement outside a one-shot marker like `attempt_one_time_wipe`.
- **New chunk writer.** Write all three of `memory_chunks`, `memory_fts` (all seven columns) and, when a model is available, `memory_vec`, with the same id. A chunk without an FTS row is not found by keyword search; `embed_pending_impl` can add a missing vector later but nothing adds a missing FTS row except a reindex of its path.
- **Ranking.** Keep `merge_hybrid_results` and the `bm25_rank_to_score` scale in mind when choosing `min_score` defaults; see the score table above. Unit tests sit in `hybrid.rs`; integration tests in `src-tauri/tests/memory_search.rs`.
- **New edge type or source.** Update the `memory_edges` comment in `schema.rs`, the whitelists in `query_composer.rs` and `memory_graph_snapshot_impl`, and the TS twin `src/lib/memory/MemoryQuery.ts`.
- **Long work from the sidecar.** Add a `ReindexJob` path or reuse `enqueue_path`; the bridge reply must come back inside 8 seconds.
- **Holding the DB lock.** Do not call `EmbeddingService::embed_query` on `AppState.embedding_service` while holding `db_state.conn`; see Lock contract.

## Key files

| Path | Owns |
|---|---|
| `src-tauri/src/memory/schema.rs` | Table DDL, sqlite-vec registration, version and marker rows, one-time wipe, repair check |
| `src-tauri/src/memory/embeddings.rs` | Provider trait, `LocalProvider`, `EmbeddingService`, `hash_text` |
| `src-tauri/src/memory/embeddings_cloud.rs` | Typed-unavailable remote provider shims |
| `src-tauri/src/memory/normalize.rs` | Text sanitizing, vector truncate and L2-normalize |
| `src-tauri/src/memory/chunker.rs` | Size-based and heading-aware chunkers |
| `src-tauri/src/memory/indexer.rs` | `MemoryIndexer`, `FtsOnlyIndexer`, file walk, Node extractor lifecycle, GC, edge reconcilers, entity-id backfill |
| `src-tauri/src/memory/reindex_queue.rs` | Process-global debounced reindex worker |
| `src-tauri/src/memory/session_indexer.rs` | Conversation transcript indexing |
| `src-tauri/src/memory/store.rs` | Bridge store, get-by-type, embed-pending, delete implementations |
| `src-tauri/src/memory/search.rs` | Vector, FTS, consolidation, hybrid and FTS-only search |
| `src-tauri/src/memory/hybrid.rs` | `SearchFilters`, FTS query builder, bm25 normalization, RRF merge |
| `src-tauri/src/memory/query_composer.rs` | Whitelisted faceted edge query |
| `src-tauri/src/memory/doctor.rs` | Read-only index doctor |
| `src-tauri/src/memory/edges_audit.rs` | Read-only edge audit and markdown report |
| `src-tauri/src/memory/pdf_rasterizer.rs` | Feature-gated PDF first-page rasterizer |
| `src-tauri/src/commands/memory.rs` | Webview commands and the shared `_impl` functions |
| `src-tauri/src/sidecar/registry/memory_invoke.rs` | Sidecar bridge operations, pooled connections, bridge model singleton |
| `src-tauri/src/sidecar/registry/routing.rs` | Chat-path bridge timeout and `MEMORY_SEMAPHORE` |
| `src-tauri/src/lib.rs` | Boot wiring: sqlite-vec, embedding service, reindex queue init, command registration |
| `src-tauri/sidecar/memory/extract.mjs` | PDF and HTML text extraction subprocess |

## Related docs

- [memory-runtime.md](memory-runtime.md): Node memory tools, the invoke bridge from the JS side, the dream cycle
- [memory-ui.md](memory-ui.md): Memory and Explore screens
- [outbound-data-flows.md](outbound-data-flows.md): what leaves the device, including the model download
- [tauri-command-surface.md](tauri-command-surface.md): every Tauri command by module
- [rust-sidecar-layer.md](rust-sidecar-layer.md): the sidecar registry and event routing
- [app-lifecycle.md](app-lifecycle.md): boot and shutdown order
- [vault-path-model.md](vault-path-model.md): app data, vault and profile paths
- [active-database-authority.md](active-database-authority.md): which database is active and how it is published
