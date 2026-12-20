//! Memory invoke bridge - handles memory commands from the sidecar
//!
//! Reuses pooled DB connections and dispatches to the appropriate
//! memory function. Runs on a blocking thread.
//!
//! Connection pooling (Phase 1A): DB_CONN and CACHE_CONN are lazily opened
//! and reused across calls. `reset_connections()` clears them on vault switch.

#[cfg(not(test))]
use std::sync::{Arc, LazyLock, Mutex, OnceLock};

#[cfg(not(test))]
use rusqlite::{Connection, OptionalExtension};

#[cfg(not(test))]
use crate::memory::embeddings::LocalProvider;

/// Singleton for the local embedding provider.
/// Initialized once on first use, reused across all subsequent calls.
/// Contains `None` if initialization failed (falls back to FTS-only).
#[cfg(not(test))]
static LOCAL_PROVIDER: OnceLock<Option<LocalProvider>> = OnceLock::new();

/// Pooled main DB connection wrapped in `Arc<Mutex<Connection>>`.
/// Uses `Mutex<Option<Arc<Mutex<Connection>>>>` (not `OnceLock`) so it can be
/// reset on vault switch via `reset_connections()`.
/// The `Arc<Mutex<Connection>>` shape matches what downstream APIs expect.
#[cfg(not(test))]
static DB_CONN: LazyLock<Mutex<Option<Arc<Mutex<Connection>>>>> =
    LazyLock::new(|| Mutex::new(None));

/// Pooled embedding cache DB connection. Same reset semantics as DB_CONN.
#[cfg(not(test))]
static CACHE_CONN: LazyLock<Mutex<Option<Arc<Mutex<Connection>>>>> =
    LazyLock::new(|| Mutex::new(None));

/// Canonical INSERT for memory_chunks. MUST stay byte-equal (modulo `?` vs `?N`
/// placeholder format) to `MEMORY_STORE_INSERT_SQL` in
/// `src-tauri/sidecar/lib/memory-store-shared.mjs`. The cargo integration test
/// `memory_invoke_sql_parity` enforces this; CI fails if either side drifts.
pub const MEMORY_STORE_INSERT_SQL: &str = "INSERT INTO memory_chunks (id, entity_id, entity_type, source, path, text, hash, memory_type, tags, model, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, datetime('now'), datetime('now'))";

/// Get or lazily open the main DB connection as `Arc<Mutex<Connection>>`.
/// Reused across calls. Reset on vault switch.
#[cfg(not(test))]
fn get_or_open_db() -> Result<Arc<Mutex<Connection>>, String> {
    let mut guard = DB_CONN.lock().map_err(|e| format!("DB pool lock: {}", e))?;
    if let Some(ref conn) = *guard {
        return Ok(Arc::clone(conn));
    }
    let db_path = crate::db::get_active_db_path()?;
    let conn = crate::db::open_with_pragmas(&db_path).map_err(|e| format!("DB open: {}", e))?;
    eprintln!("[memory-invoke] Opened pooled DB connection");
    let arc = Arc::new(Mutex::new(conn));
    *guard = Some(Arc::clone(&arc));
    Ok(arc)
}

/// Get or lazily open the embedding cache DB connection as `Arc<Mutex<Connection>>`.
#[cfg(not(test))]
fn get_or_open_cache() -> Result<Arc<Mutex<Connection>>, String> {
    let mut guard = CACHE_CONN
        .lock()
        .map_err(|e| format!("Cache pool lock: {}", e))?;
    if let Some(ref conn) = *guard {
        return Ok(Arc::clone(conn));
    }
    let db_path = crate::db::get_active_db_path()?;
    let conn =
        crate::db::open_with_pragmas(&db_path).map_err(|e| format!("DB open for cache: {}", e))?;
    eprintln!("[memory-invoke] Opened pooled cache connection");
    let arc = Arc::new(Mutex::new(conn));
    *guard = Some(Arc::clone(&arc));
    Ok(arc)
}

/// Reset pooled connections. Called on vault switch so stale connections
/// to the old vault's DB are dropped and new ones opened lazily.
#[cfg(not(test))]
pub(crate) fn reset_connections() {
    if let Ok(mut guard) = DB_CONN.lock() {
        *guard = None;
    }
    if let Ok(mut guard) = CACHE_CONN.lock() {
        *guard = None;
    }
    eprintln!("[memory-invoke] Pooled connections reset (vault switch)");
}

/// Get or initialize the singleton LocalProvider.
///
/// `fastembed_cache` is only used on the FIRST call (to initialize the ONNX model).
/// Subsequent calls ignore this parameter and return the cached provider.
/// Returns `None` if initialization failed.
#[cfg(not(test))]
fn get_local_provider(
    fastembed_cache: Option<std::path::PathBuf>,
) -> Option<&'static LocalProvider> {
    LOCAL_PROVIDER
        .get_or_init(|| match LocalProvider::new(fastembed_cache) {
            Ok(provider) => {
                eprintln!("[memory-invoke] LocalProvider initialized successfully (singleton)");
                Some(provider)
            }
            Err(e) => {
                eprintln!(
                    "[memory-invoke] LocalProvider init failed (FTS-only fallback): {}",
                    e
                );
                None
            }
        })
        .as_ref()
}

/// Wrapper that delegates EmbeddingProvider trait calls to a &'static LocalProvider.
///
/// This allows creating a `Box<dyn EmbeddingProvider>` for `EmbeddingService::with_providers`
/// without moving the singleton LocalProvider out of the OnceLock.
#[cfg(not(test))]
struct SingletonProviderRef {
    inner: &'static LocalProvider,
}

#[cfg(not(test))]
impl crate::memory::embeddings::EmbeddingProvider for SingletonProviderRef {
    fn id(&self) -> &str {
        self.inner.id()
    }
    fn model(&self) -> &str {
        self.inner.model()
    }
    fn dims(&self) -> usize {
        self.inner.dims()
    }
    fn embed_query(
        &self,
        text: &str,
    ) -> Result<Vec<f32>, crate::memory::embeddings::EmbeddingError> {
        self.inner.embed_query(text)
    }
    fn embed_batch(
        &self,
        texts: &[&str],
    ) -> Result<Vec<Vec<f32>>, crate::memory::embeddings::EmbeddingError> {
        self.inner.embed_batch(texts)
    }
}

/// VAL-003: pure core of the `index_path` bridge op. ENQUEUE-ONLY (AD1).
///
/// The bridge handler runs inside an 8s `timeout(spawn_blocking)` + semaphore
/// (`routing.rs`), so this MUST only ENQUEUE the explicit path onto the VAL-001
/// reindex queue and return immediately — NEVER index inline (that would blow
/// the ceiling and starve concurrent memory_search/PARA calls). The actual
/// indexing is done off-thread by the queue worker.
///
/// Args: `{ path (required), source?, entityType? }`. `entity_type` (snake_case)
/// is accepted as an alias for `entityType`. `enqueue_fn` is injected so the op
/// is unit-testable without the process-global queue singleton; production
/// passes `crate::memory::reindex_queue::enqueue_path`. The returned ack
/// (`{ enqueued, path }`) does no DB work — it is the only side effect besides
/// the single enqueue.
pub(crate) fn index_path_op<F>(
    args: &serde_json::Value,
    enqueue_fn: F,
) -> Result<serde_json::Value, String>
where
    F: Fn(String, Option<String>, Option<String>) -> bool,
{
    let path = args
        .get("path")
        .and_then(|v| v.as_str())
        .ok_or("path required")?
        .to_string();
    let source = args
        .get("source")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    // Accept camelCase `entityType` (JS boundary) OR snake_case `entity_type`.
    let entity_type = args
        .get("entityType")
        .and_then(|v| v.as_str())
        .or_else(|| args.get("entity_type").and_then(|v| v.as_str()))
        .map(|s| s.to_string());

    let enqueued = enqueue_fn(path.clone(), source, entity_type);

    Ok(serde_json::json!({
        "enqueued": enqueued,
        "path": path,
    }))
}

/// Handle a memory invoke request from the sidecar.
///
/// Uses pooled DB connections (Phase 1A) instead of opening fresh ones.
/// Dispatches to the appropriate memory function. Runs on a blocking thread.
///
/// Uses a singleton `LocalProvider` (via `OnceLock`) so the ONNX model
/// is loaded at most once per app lifetime.
#[cfg(not(test))]
pub(crate) fn handle_memory_invoke(
    command: &str,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    use crate::memory::{
        embeddings::{EmbeddingProvider, EmbeddingService},
        hybrid::SearchFilters,
        search, store,
    };

    // Use shared app-data-level fastembed cache (not per-profile).
    // Matches config.rs:671 and lib.rs:153 which both use app_data.join("fastembed").
    let fastembed_cache = crate::vault::paths::app_data_dir().map(|p| p.join("fastembed"));

    // Phase 1A: Use pooled connections — lazily opened, reused across calls.
    // Both return Arc<Mutex<Connection>> which is what downstream APIs expect.
    let conn = get_or_open_db()?;

    match command {
        "memory_search" | "memorySearch" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
            let topics: Option<Vec<String>> = args.get("topics").and_then(|v| {
                v.as_array().map(|arr| {
                    arr.iter()
                        .filter_map(|t| t.as_str().map(|s| s.to_string()))
                        .collect()
                })
            });
            let filters = SearchFilters {
                entity_id: args
                    .get("entityId")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                entity_type: args
                    .get("entityType")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                source: args
                    .get("source")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                conversation_id: None,
                min_score: args.get("minScore").and_then(|v| v.as_f64()).unwrap_or(0.0),
                max_results: args.get("maxResults").and_then(|v| v.as_u64()).unwrap_or(6) as usize,
                min_importance: args.get("minImportance").and_then(|v| v.as_f64()),
                topics,
                include_consolidations: args
                    .get("includeConsolidations")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                // IMPL-007: opt-in confidence-weighted ranking. Read from args to let
                // the sidecar/MCP pass it through; defaults to false (backward compatible).
                confidence_weighting: args
                    .get("confidenceWeighting")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                // IMPL-008: opt-in 1-hop edge traversal (camelCase at JS boundary,
                // snake_case in Rust — see sdk-ipc-naming-convention.md). When true,
                // `hybrid_search` appends 1-hop neighbors of the top hit's entity_id
                // with a 0.2x score boost. Defaults to false for zero regression.
                include_related: args
                    .get("includeRelated")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
            };

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

            // Try hybrid search with singleton local embeddings, fall back to FTS-only
            match get_local_provider(fastembed_cache.clone()) {
                Some(provider) => {
                    let wrapper = SingletonProviderRef { inner: provider };
                    let providers: Vec<Box<dyn EmbeddingProvider>> = vec![Box::new(wrapper)];
                    let cache_arc = get_or_open_cache()?;
                    let service = EmbeddingService::with_providers(providers, cache_arc);
                    let results = search::hybrid_search(&db, &service, query, filters)
                        .map_err(|e| e.to_string())?;
                    serde_json::to_value(results).map_err(|e| e.to_string())
                }
                None => {
                    let results =
                        search::search_fts_only(&db, query, filters).map_err(|e| e.to_string())?;
                    serde_json::to_value(results).map_err(|e| e.to_string())
                }
            }
        }
        "memory_store" | "memoryStore" => {
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or("content required")?;
            let memory_type = args
                .get("memoryType")
                .and_then(|v| v.as_str())
                .ok_or("memoryType required")?;
            let tags = args
                .get("tags")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let entity_id = args
                .get("entityId")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let entity_type = args
                .get("entityType")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            // Try to create embedding service using singleton provider for vector storage
            let embedding_service = match get_local_provider(fastembed_cache.clone()) {
                Some(provider) => {
                    let wrapper = SingletonProviderRef { inner: provider };
                    let providers: Vec<Box<dyn EmbeddingProvider>> = vec![Box::new(wrapper)];
                    let cache_arc = get_or_open_cache()?;
                    Some(Arc::new(EmbeddingService::with_providers(
                        providers, cache_arc,
                    )))
                }
                None => None,
            };

            match embedding_service {
                Some(ref service) => {
                    let result = store::memory_store_impl(
                        &conn,
                        service,
                        content,
                        memory_type,
                        tags.as_deref(),
                        entity_id.as_deref(),
                        entity_type.as_deref(),
                    )
                    .map_err(|e: String| e)?;
                    Ok(serde_json::json!({ "chunkId": result.chunk_id }))
                }
                None => {
                    // FTS-only fallback: store into memory_chunks + memory_fts without vectors
                    use crate::memory::embeddings::hash_text;

                    let hash = hash_text(content);
                    let chunk_id = format!("chk_{}", &hash[..12]);

                    let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

                    // Dedup check — single query instead of EXISTS + SELECT
                    let existing_id: Option<String> = db
                        .query_row(
                            "SELECT id FROM memory_chunks WHERE hash = ?1",
                            rusqlite::params![hash],
                            |row| row.get(0),
                        )
                        .optional()
                        .map_err(|e| format!("query existing: {}", e))?;

                    if let Some(id) = existing_id {
                        return Ok(serde_json::json!({ "chunkId": id }));
                    }

                    db.execute_batch("BEGIN IMMEDIATE")
                        .map_err(|e| format!("begin: {}", e))?;

                    let result = (|| -> Result<(), String> {
                        // Canonical INSERT — bound params for source/path/model preserve byte-equality
                        // with the Node helper at src-tauri/sidecar/lib/memory-store-shared.mjs.
                        // Source = 'learning', path = NULL, model = 'none' — the values previously
                        // hardcoded in the SQL string are now bound at the call site.
                        let none_path: Option<&str> = None;
                        db.execute(
                            MEMORY_STORE_INSERT_SQL,
                            rusqlite::params![
                                chunk_id,
                                entity_id,
                                entity_type,
                                "learning",
                                none_path,
                                content,
                                hash,
                                memory_type,
                                tags,
                                "none",
                            ],
                        )
                        .map_err(|e| format!("insert memory_chunks: {}", e))?;

                        db.execute(
                            "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type)
                             VALUES (?1, ?2, NULL, 'learning', ?3, ?4, ?5)",
                            rusqlite::params![content, chunk_id, entity_id, entity_type, memory_type],
                        ).map_err(|e| format!("insert memory_fts: {}", e))?;

                        Ok(())
                    })();

                    match result {
                        Ok(()) => {
                            db.execute_batch("COMMIT")
                                .map_err(|e| format!("commit: {}", e))?;
                            Ok(serde_json::json!({ "chunkId": chunk_id }))
                        }
                        Err(e) => {
                            let _ = db.execute_batch("ROLLBACK");
                            Err(e)
                        }
                    }
                }
            }
        }
        "memory_embed_pending" | "memoryEmbedPending" => {
            let batch_size = args.get("batchSize").and_then(|v| v.as_u64()).unwrap_or(20) as usize;

            match get_local_provider(fastembed_cache.clone()) {
                Some(provider) => {
                    let wrapper = SingletonProviderRef { inner: provider };
                    let providers: Vec<Box<dyn EmbeddingProvider>> = vec![Box::new(wrapper)];
                    let cache_arc = get_or_open_cache()?;
                    let service = Arc::new(EmbeddingService::with_providers(providers, cache_arc));

                    let result = store::embed_pending_impl(&conn, &service, batch_size)
                        .map_err(|e: String| e)?;

                    Ok(serde_json::json!({
                        "embedded": result.embedded,
                        "totalPending": result.total_pending,
                    }))
                }
                None => {
                    // fastembed not available -- return gracefully, don't error
                    Ok(serde_json::json!({
                        "embedded": 0,
                        "totalPending": 0,
                        "skipped": true,
                        "reason": "fastembed not available"
                    }))
                }
            }
        }
        "memory_get_by_type" | "memoryGetByType" => {
            let memory_type = args
                .get("memoryType")
                .and_then(|v| v.as_str())
                .ok_or("memoryType required")?;
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(20) as usize;

            let results = store::memory_get_by_type_impl(&conn, memory_type, Some(limit))
                .map_err(|e: String| e)?;
            serde_json::to_value(results).map_err(|e| e.to_string())
        }
        // VAL-003: ENQUEUE-ONLY reindex signal (AD1). Targets an EXPLICIT path —
        // used by the `remember` write (the per-agent
        // `.orion/agent-memory/<slug>/MEMORY.md`, source='agent-memory') and CLI
        // file writes, both of which live OUTSIDE the PARA body-walk so they
        // would otherwise never be indexed. Returns immediately (no DB, no inline
        // indexing); the VAL-001 queue worker does the actual indexing off-thread.
        "index_path" | "indexPath" => {
            index_path_op(args, crate::memory::reindex_queue::enqueue_path)
        }
        "session_list" | "sessionList" => {
            crate::sidecar::session_tools::handle_session_list(&conn, args)
        }
        "session_history" | "sessionHistory" => {
            crate::sidecar::session_tools::handle_session_history(&conn, args)
        }
        "session_context" | "sessionContext" => {
            crate::sidecar::session_tools::handle_session_context(&conn, args)
        }
        // Task CRUD commands
        "task_create" | "taskCreate" => super::task_invoke::handle_task_create(args),
        "task_list" | "taskList" => super::task_invoke::handle_task_list(args),
        "task_update" | "taskUpdate" => super::task_invoke::handle_task_update(args),
        "task_complete" | "taskComplete" => super::task_invoke::handle_task_complete(args),
        "task_delete" | "taskDelete" => super::task_invoke::handle_task_delete(args),
        "task_add_note" | "taskAddNote" => super::task_invoke::handle_task_add_note(args),
        "task_add_activity" | "taskAddActivity" => {
            super::task_invoke::handle_task_add_activity(args)
        }
        // PARA entity operations
        "para_list_entities" | "paraListEntities" => super::para_invoke::handle_list_entities(args),
        "para_upsert_entity" | "paraUpsertEntity" => super::para_invoke::handle_upsert_entity(args),
        "para_update_entity" | "paraUpdateEntity" => super::para_invoke::handle_update_entity(args),
        "para_archive_entity" | "paraArchiveEntity" => {
            super::para_invoke::handle_archive_entity(args)
        }
        "para_archive_entity_fs" | "paraArchiveEntityFs" => {
            super::para_invoke::handle_archive_entity_fs(args)
        }
        "para_upsert_contact" | "paraUpsertContact" => {
            super::para_invoke::handle_upsert_contact(args)
        }
        "para_link_entities" | "paraLinkEntities" => super::para_invoke::handle_link_entities(args),
        // Inbox operations
        "para_add_inbox" | "paraAddInbox" => super::para_invoke::handle_add_inbox_item(args),
        "para_list_inbox" | "paraListInbox" => super::para_invoke::handle_list_inbox(args),
        "para_process_inbox" | "paraProcessInbox" => {
            super::para_invoke::handle_process_inbox_item(args)
        }
        // Enrichment pipeline commands (IMPL-004)
        "memory_enrich_chunk" | "memoryEnrichChunk" => {
            let chunk_id = args
                .get("chunkId")
                .and_then(|v| v.as_str())
                .ok_or("chunkId required")?;
            let summary = args.get("summary").and_then(|v| v.as_str());
            let entities = args.get("entities").and_then(|v| v.as_str());
            let topics = args.get("topics").and_then(|v| v.as_str());
            let importance = args.get("importance").and_then(|v| v.as_f64());
            // IMPL-004: confidence is epistemic certainty (0-1), distinct from importance.
            let confidence = args.get("confidence").and_then(|v| v.as_f64());
            let connections = args.get("connections").and_then(|v| v.as_str());
            let model = args.get("model").and_then(|v| v.as_str());

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

            crate::commands::memory::enrich_chunk_impl(
                &db,
                chunk_id,
                summary,
                entities,
                topics,
                importance,
                confidence,
                connections,
                model,
            )?;

            Ok(serde_json::json!({ "chunkId": chunk_id, "enriched": true }))
        }
        // IMPL-004: Route LLM-suggested connections into memory_edges.
        // Composite PK (from_id, to_id, edge_type) handles the upsert.
        "memory_edge_upsert" | "memoryEdgeUpsert" => {
            let from_id = args
                .get("fromId")
                .and_then(|v| v.as_str())
                .ok_or("fromId required")?;
            let to_id = args
                .get("toId")
                .and_then(|v| v.as_str())
                .ok_or("toId required")?;
            let edge_type = args
                .get("edgeType")
                .and_then(|v| v.as_str())
                .ok_or("edgeType required")?;
            let strength = args
                .get("strength")
                .and_then(|v| v.as_f64())
                .ok_or("strength required (f64)")?;
            let source = args
                .get("source")
                .and_then(|v| v.as_str())
                .ok_or("source required")?;
            let conversation_id = args.get("conversationId").and_then(|v| v.as_str());

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

            crate::commands::memory::edge_upsert_impl(
                &db,
                from_id,
                to_id,
                edge_type,
                strength,
                source,
                conversation_id,
            )?;

            Ok(serde_json::json!({
                "fromId": from_id,
                "toId": to_id,
                "edgeType": edge_type,
                "upserted": true,
            }))
        }
        // IMPL-006: 1-hop neighbor lookup for proactive_context MCP tool.
        // Accepts `entityId` (camelCase at JS boundary) — the convention the
        // proactive_context handler invokes with. Also accepts `fromId` as an
        // alias so future callers (e.g. Rust-side tests via invoke) can use
        // the same shape as memory_edge_upsert.
        "memory_edge_query" | "memoryEdgeQuery" => {
            let from_id = args
                .get("entityId")
                .and_then(|v| v.as_str())
                .or_else(|| args.get("fromId").and_then(|v| v.as_str()))
                .ok_or("entityId (or fromId) required")?;

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

            let edges = crate::commands::memory::edge_query_impl(&db, from_id)?;

            serde_json::to_value(edges).map_err(|e| format!("serialize edges: {}", e))
        }
        // IMPL-W1-D: append-only entity_changes log. Writer (W2-B, memory-indexer)
        // uses `entity_change_insert`; Dream Orient (W3-A) uses
        // `entity_change_query_by_entity`. `old_value`/`new_value` are
        // JSON-encoded by the caller — we pass them through as TEXT unchanged.
        "entity_change_insert" | "entityChangeInsert" => {
            let id = args
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or("id required")?;
            let entity_id = args
                .get("entityId")
                .and_then(|v| v.as_str())
                .ok_or("entityId required")?;
            let entity_type = args
                .get("entityType")
                .and_then(|v| v.as_str())
                .ok_or("entityType required")?;
            let change_type = args
                .get("changeType")
                .and_then(|v| v.as_str())
                .ok_or("changeType required")?;
            let source = args
                .get("source")
                .and_then(|v| v.as_str())
                .unwrap_or("system");
            let field_name = args.get("fieldName").and_then(|v| v.as_str());
            let old_value = args.get("oldValue").and_then(|v| v.as_str());
            let new_value = args.get("newValue").and_then(|v| v.as_str());
            let conversation_id = args.get("conversationId").and_then(|v| v.as_str());

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

            crate::commands::memory::entity_change_insert_impl(
                &db,
                id,
                entity_id,
                entity_type,
                change_type,
                field_name,
                old_value,
                new_value,
                source,
                conversation_id,
            )?;

            Ok(serde_json::json!({ "id": id, "inserted": true }))
        }
        "entity_change_query_by_entity" | "entityChangeQueryByEntity" => {
            let entity_id = args
                .get("entityId")
                .and_then(|v| v.as_str())
                .ok_or("entityId required")?;
            let since_iso = args.get("sinceIso").and_then(|v| v.as_str());
            let limit = args.get("limit").and_then(|v| v.as_u64()).map(|n| n as u32);

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

            let rows = crate::commands::memory::entity_change_query_by_entity_impl(
                &db, entity_id, since_iso, limit,
            )?;

            serde_json::to_value(rows).map_err(|e| format!("serialize entity_changes: {}", e))
        }
        // IMPL-W2-C: CLAUDE.md page version trail. JS boundary stays camelCase.
        "page_version_insert" | "pageVersionInsert" => {
            let id = args
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or("id required")?;
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or("path required")?;
            let hash = args
                .get("hash")
                .and_then(|v| v.as_str())
                .ok_or("hash required")?;
            let diff_snippet = args.get("diffSnippet").and_then(|v| v.as_str());

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

            crate::commands::memory::page_version_insert_impl(&db, id, path, hash, diff_snippet)?;

            Ok(serde_json::json!({ "id": id, "inserted": true }))
        }
        "page_version_latest_hash" | "pageVersionLatestHash" => {
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or("path required")?;

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;
            let hash = crate::commands::memory::page_version_latest_hash_impl(&db, path)?;

            serde_json::to_value(hash)
                .map_err(|e| format!("serialize latest page_versions hash: {}", e))
        }
        "page_version_query_by_path" | "pageVersionQueryByPath" => {
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or("path required")?;
            let limit = args.get("limit").and_then(|v| v.as_u64()).map(|n| n as u32);

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;
            let rows = crate::commands::memory::page_version_query_by_path_impl(&db, path, limit)?;

            serde_json::to_value(rows).map_err(|e| format!("serialize page_versions: {}", e))
        }
        "memory_update_chunk_text" | "memoryUpdateChunkText" => {
            let chunk_id = args
                .get("chunkId")
                .and_then(|v| v.as_str())
                .ok_or("chunkId required")?
                .to_string();
            let new_text = args
                .get("newText")
                .and_then(|v| v.as_str())
                .ok_or("newText required")?
                .to_string();

            if new_text.is_empty() {
                return Err("Cannot update chunk with empty text".to_string());
            }

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

            // Get chunk metadata for FTS re-insertion
            let chunk_meta: (String, Option<String>, Option<String>, Option<String>, Option<String>) = db
                .query_row(
                    "SELECT source, path, entity_id, entity_type, memory_type FROM memory_chunks WHERE id = ?1",
                    rusqlite::params![chunk_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, Option<String>>(1)?,
                            row.get::<_, Option<String>>(2)?,
                            row.get::<_, Option<String>>(3)?,
                            row.get::<_, Option<String>>(4)?,
                        ))
                    },
                )
                .map_err(|e| match e {
                    rusqlite::Error::QueryReturnedNoRows => format!("Chunk '{}' not found", chunk_id),
                    _ => format!("query chunk: {}", e),
                })?;

            let new_hash = crate::memory::embeddings::hash_text(&new_text);

            db.execute_batch("BEGIN IMMEDIATE")
                .map_err(|e| format!("begin transaction: {}", e))?;

            let mut re_embedded = false;

            let result = (|| -> Result<(), String> {
                // 1. Update text and hash
                db.execute(
                    "UPDATE memory_chunks SET text = ?1, hash = ?2, updated_at = datetime('now') WHERE id = ?3",
                    rusqlite::params![new_text, new_hash, chunk_id],
                )
                .map_err(|e| format!("update memory_chunks: {}", e))?;

                // 2. Re-generate embedding if provider available
                if let Some(provider) = get_local_provider(
                    crate::vault::paths::app_data_dir().map(|p| p.join("fastembed")),
                ) {
                    match provider.embed_query(&new_text) {
                        Ok(embedding) => {
                            let embedding_bytes: Vec<u8> =
                                embedding.iter().flat_map(|f| f.to_le_bytes()).collect();

                            db.execute(
                                "DELETE FROM memory_vec WHERE id = ?1",
                                rusqlite::params![chunk_id],
                            )
                            .map_err(|e| format!("delete memory_vec: {}", e))?;

                            db.execute(
                                "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
                                rusqlite::params![chunk_id, embedding_bytes],
                            )
                            .map_err(|e| format!("insert memory_vec: {}", e))?;

                            re_embedded = true;
                        }
                        Err(e) => {
                            eprintln!(
                                "[memory_update_chunk_text] Embedding failed (FTS-only): {}",
                                e
                            );
                        }
                    }
                }

                // 3. Refresh FTS
                db.execute(
                    "DELETE FROM memory_fts WHERE id = ?1",
                    rusqlite::params![chunk_id],
                )
                .map_err(|e| format!("delete memory_fts: {}", e))?;

                db.execute(
                    "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    rusqlite::params![
                        new_text,
                        chunk_id,
                        chunk_meta.1,
                        chunk_meta.0,
                        chunk_meta.2,
                        chunk_meta.3,
                        chunk_meta.4,
                    ],
                )
                .map_err(|e| format!("insert memory_fts: {}", e))?;

                Ok(())
            })();

            match result {
                Ok(()) => {
                    db.execute_batch("COMMIT")
                        .map_err(|e| format!("commit: {}", e))?;
                    Ok(serde_json::json!({
                        "chunkId": chunk_id,
                        "reEmbedded": re_embedded,
                    }))
                }
                Err(e) => {
                    let _ = db.execute_batch("ROLLBACK");
                    Err(e)
                }
            }
        }
        // Query unenriched chunks for the enrichment pipeline
        "memory_get_unenriched" | "memoryGetUnenriched" => {
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(20) as usize;
            let media_only = args
                .get("mediaOnly")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

            let query = if media_only {
                // Media chunks: path ends with media extensions
                "SELECT id, entity_id, entity_type, path, text, source FROM memory_chunks
                 WHERE enriched_at IS NULL
                   AND path IS NOT NULL
                   AND (path LIKE '%.png' OR path LIKE '%.jpg' OR path LIKE '%.jpeg'
                     OR path LIKE '%.webp' OR path LIKE '%.gif' OR path LIKE '%.svg'
                     OR path LIKE '%.mp4' OR path LIKE '%.mov' OR path LIKE '%.webm'
                     OR path LIKE '%.mp3' OR path LIKE '%.wav' OR path LIKE '%.m4a'
                     OR path LIKE '%.flac' OR path LIKE '%.ogg'
                     OR path LIKE '%.pdf')
                 ORDER BY created_at ASC
                 LIMIT ?1"
            } else {
                // Text chunks: not media extensions
                "SELECT id, entity_id, entity_type, path, text, source FROM memory_chunks
                 WHERE enriched_at IS NULL
                   AND (path IS NULL
                     OR NOT (path LIKE '%.png' OR path LIKE '%.jpg' OR path LIKE '%.jpeg'
                          OR path LIKE '%.webp' OR path LIKE '%.gif' OR path LIKE '%.svg'
                          OR path LIKE '%.mp4' OR path LIKE '%.mov' OR path LIKE '%.webm'
                          OR path LIKE '%.mp3' OR path LIKE '%.wav' OR path LIKE '%.m4a'
                          OR path LIKE '%.flac' OR path LIKE '%.ogg'
                          OR path LIKE '%.pdf'))
                 ORDER BY created_at ASC
                 LIMIT ?1"
            };

            let mut stmt = db
                .prepare(query)
                .map_err(|e| format!("prepare query: {}", e))?;

            let rows = stmt
                .query_map(rusqlite::params![limit as i64], |row| {
                    Ok(serde_json::json!({
                        "id": row.get::<_, String>(0)?,
                        "entityId": row.get::<_, Option<String>>(1)?,
                        "entityType": row.get::<_, Option<String>>(2)?,
                        "path": row.get::<_, Option<String>>(3)?,
                        "text": row.get::<_, String>(4)?,
                        "source": row.get::<_, String>(5)?,
                    }))
                })
                .map_err(|e| format!("query rows: {}", e))?;

            let mut chunks = Vec::new();
            for row in rows {
                if let Ok(val) = row {
                    chunks.push(val);
                }
            }

            Ok(serde_json::json!({ "chunks": chunks }))
        }
        // Consolidation engine commands (IMPL-005)
        "memory_get_enriched_chunks" | "memoryGetEnrichedChunks" => {
            let window_days = args.get("windowDays").and_then(|v| v.as_u64()).unwrap_or(7) as i64;

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

            let interval = format!("-{} days", window_days);
            let mut stmt = db
                .prepare(
                    "SELECT id, entity_id, entity_type, path, text, source, summary, \
                        extracted_entities, topics, importance, connections \
                 FROM memory_chunks \
                 WHERE enriched_at IS NOT NULL \
                   AND enriched_at >= datetime('now', ?1) \
                 ORDER BY enriched_at DESC",
                )
                .map_err(|e| format!("prepare query: {}", e))?;

            let rows = stmt
                .query_map(rusqlite::params![interval], |row| {
                    Ok(serde_json::json!({
                        "id": row.get::<_, String>(0)?,
                        "entityId": row.get::<_, Option<String>>(1)?,
                        "entityType": row.get::<_, Option<String>>(2)?,
                        "path": row.get::<_, Option<String>>(3)?,
                        "text": row.get::<_, String>(4)?,
                        "source": row.get::<_, String>(5)?,
                        "summary": row.get::<_, Option<String>>(6)?,
                        "extractedEntities": row.get::<_, Option<String>>(7)?,
                        "topics": row.get::<_, Option<String>>(8)?,
                        "importance": row.get::<_, Option<f64>>(9)?,
                        "connections": row.get::<_, Option<String>>(10)?,
                    }))
                })
                .map_err(|e| format!("query rows: {}", e))?;

            let mut chunks = Vec::new();
            for row in rows {
                if let Ok(val) = row {
                    chunks.push(val);
                }
            }

            Ok(serde_json::json!({ "chunks": chunks }))
        }
        "memory_store_consolidation" | "memoryStoreConsolidation" => {
            let id = args
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or("id required")?
                .to_string();
            let source_chunk_ids = args
                .get("sourceChunkIds")
                .and_then(|v| v.as_str())
                .ok_or("sourceChunkIds required")?
                .to_string();
            let summary = args
                .get("summary")
                .and_then(|v| v.as_str())
                .ok_or("summary required")?
                .to_string();
            let insight = args
                .get("insight")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let entities = args
                .get("entities")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let topics = args
                .get("topics")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

            db.execute(
                "INSERT OR IGNORE INTO memory_consolidations (id, source_chunk_ids, summary, insight, entities, topics) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                rusqlite::params![id, source_chunk_ids, summary, insight, entities, topics],
            )
            .map_err(|e| format!("insert consolidation: {}", e))?;

            // Mirror into FTS5 for efficient search (avoids LIKE scans)
            db.execute(
                "INSERT OR IGNORE INTO memory_consolidations_fts (id, summary, insight, topics) \
                 VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![id, summary, insight, topics],
            )
            .map_err(|e| format!("insert consolidation fts: {}", e))?;

            Ok(serde_json::json!({ "id": id, "stored": true }))
        }
        // IMPL-005: Dream Orient — read-only census for the DreamConsolidator.
        // Node never writes to the vault DB directly; it goes through these
        // invoke branches. Args payload is empty (census covers the whole DB).
        "memory_dream_orient" | "memoryDreamOrient" => {
            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;
            let census = crate::commands::memory::dream_orient_impl(&db)?;
            serde_json::to_value(census).map_err(|e| format!("serialize census: {}", e))
        }
        // IMPL-005: Dream Prune — selective deletes (orphan chunks, orphan vec
        // rows, stale inferred edges, old embedding cache). Single BEGIN
        // IMMEDIATE transaction; all-or-nothing.
        "memory_dream_prune" | "memoryDreamPrune" => {
            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;
            let stats = crate::commands::memory::dream_prune_impl(&db)?;
            serde_json::to_value(stats).map_err(|e| format!("serialize prune stats: {}", e))
        }
        // IMPL-006: Search consolidations for knowledge_insights tool
        "memory_search_consolidations" | "memorySearchConsolidations" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(5) as usize;

            let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

            let results = search::search_consolidations(&db, query, limit)
                .map_err(|e| format!("search_consolidations: {}", e))?;

            let json_results: Vec<serde_json::Value> = results
                .iter()
                .map(|cr| {
                    serde_json::json!({
                        "id": cr.id,
                        "summary": cr.summary,
                        "insight": cr.insight,
                        "topics": cr.topics,
                        "score": cr.score,
                    })
                })
                .collect();

            Ok(serde_json::json!({ "results": json_results }))
        }
        _ => Err(format!("Unknown memory command: {}", command)),
    }
}

/// Test stub for handle_memory_invoke (real impl requires DB + embeddings)
#[cfg(test)]
pub(crate) fn handle_memory_invoke(
    command: &str,
    _args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    Err(format!(
        "Test stub: {} not available in test builds",
        command
    ))
}

/// Test stub for reset_connections — the real impl is `#[cfg(not(test))]`
/// because it touches the production pooled-connection statics. In test
/// builds there is no pool to reset, so this is a no-op that exists only so
/// callers (e.g. `commands::vault::set_active_vault`) still compile.
#[cfg(test)]
pub(crate) fn reset_connections() {}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    // ── VAL-003: `index_path` bridge op = ENQUEUE-ONLY (AD1) ───────────────
    //
    // The bridge handler runs inside an 8s `timeout(spawn_blocking)` + semaphore
    // (routing.rs). So `index_path` MUST only ENQUEUE onto the VAL-001 queue and
    // return immediately — NEVER index inline. `index_path_op` is the pure,
    // cfg-agnostic core: it parses args and calls the injected `enqueue_fn`
    // (production passes `reindex_queue::enqueue_path`). Because it does NO DB
    // work, NO indexing, and NO MemoryIndexer construction, "enqueue-only +
    // returns fast" is provable by construction here — the only side effect is
    // the single `enqueue_fn` call.

    #[test]
    fn index_path_parses_args_and_enqueues_once() {
        let calls: RefCell<Vec<(String, Option<String>, Option<String>)>> =
            RefCell::new(Vec::new());

        let args = serde_json::json!({
            "path": "/vault/.orion/agent-memory/orion/MEMORY.md",
            "source": "agent-memory",
            "entityType": "document",
        });

        let result = index_path_op(&args, |p, s, et| {
            calls.borrow_mut().push((p, s, et));
            true
        })
        .expect("index_path_op should succeed");

        // Exactly one enqueue, with the explicit path + source + entity_type.
        let recorded = calls.into_inner();
        assert_eq!(recorded.len(), 1, "enqueue must be called exactly once");
        assert_eq!(
            recorded[0],
            (
                "/vault/.orion/agent-memory/orion/MEMORY.md".to_string(),
                Some("agent-memory".to_string()),
                Some("document".to_string()),
            )
        );

        // Ack shape: enqueued=true, echoes the path. No chunks, no indexing —
        // the op does no DB work at all.
        assert_eq!(result["enqueued"], serde_json::Value::Bool(true));
        assert_eq!(result["path"], "/vault/.orion/agent-memory/orion/MEMORY.md");
    }

    #[test]
    fn index_path_accepts_snake_case_entity_type_alias() {
        let calls: RefCell<Vec<(String, Option<String>, Option<String>)>> =
            RefCell::new(Vec::new());

        // snake_case `entity_type` (Rust-side / cron-style) must also parse.
        let args = serde_json::json!({
            "path": "/vault/Resources/decisions/2026-06-19-x.md",
            "source": "para",
            "entity_type": "decision",
        });

        index_path_op(&args, |p, s, et| {
            calls.borrow_mut().push((p, s, et));
            true
        })
        .expect("index_path_op should succeed");

        let recorded = calls.into_inner();
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].2, Some("decision".to_string()));
    }

    #[test]
    fn index_path_requires_path() {
        let args = serde_json::json!({ "source": "agent-memory" });
        let err = index_path_op(&args, |_, _, _| true).unwrap_err();
        assert!(
            err.contains("path"),
            "error must mention the missing path: {err}"
        );
    }

    #[test]
    fn index_path_reports_queue_not_ready_without_inline_index() {
        // When the queue is not yet initialized (boot race) `enqueue_fn` returns
        // false. The op still returns Ok with enqueued=false — it NEVER falls
        // back to inline indexing (which would blow the 8s ceiling).
        let args = serde_json::json!({ "path": "/vault/Inbox/x.md" });
        let result = index_path_op(&args, |_, _, _| false).expect("ok even when not enqueued");
        assert_eq!(result["enqueued"], serde_json::Value::Bool(false));
        assert_eq!(result["path"], "/vault/Inbox/x.md");
    }
}
