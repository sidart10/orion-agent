//! Search functions for hybrid memory retrieval.
//!
//! Phase 3 of Epic 6.
//!
//! Provides:
//! - `vector_search` -- queries sqlite-vec for nearest neighbors
//! - `fts_search` -- queries FTS5 for keyword matches
//! - `hybrid_search` -- combines vector + FTS5 via RRF merge
//! - `search_fts_only` -- fallback when embeddings unavailable

use rusqlite::Connection;

use crate::memory::embeddings::EmbeddingService;
use crate::memory::hybrid::{
    bm25_rank_to_score, build_fts_query, merge_hybrid_results, ConsolidationResult, HybridResult,
    KeywordResult, SearchFilters, VectorResult,
};

// ── Error type ───────────────────────────────────────────────────────

/// Errors from search operations.
#[derive(Debug)]
pub enum SearchError {
    /// Database error.
    Db(String),
    /// Embedding generation failed.
    Embedding(String),
    /// Invalid query (e.g., empty after tokenization).
    InvalidQuery(String),
}

impl std::fmt::Display for SearchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SearchError::Db(msg) => write!(f, "Search DB error: {}", msg),
            SearchError::Embedding(msg) => write!(f, "Search embedding error: {}", msg),
            SearchError::InvalidQuery(msg) => write!(f, "Invalid search query: {}", msg),
        }
    }
}

impl std::error::Error for SearchError {}

// ── Vector Search ────────────────────────────────────────────────────

/// Search memory_vec for nearest neighbors using cosine distance.
///
/// Queries sqlite-vec with a generous limit, then JOINs with memory_chunks
/// and filters in Rust (sqlite-vec MATCH doesn't support arbitrary WHERE on JOINed tables).
///
/// When `min_importance` is set, chunks with importance below the threshold are filtered out.
pub fn vector_search(
    conn: &Connection,
    query_embedding: &[f32],
    limit: usize,
    filters: &SearchFilters,
) -> Result<Vec<VectorResult>, SearchError> {
    // Convert f32 slice to byte vec for sqlite-vec
    let embedding_bytes: Vec<u8> = query_embedding
        .iter()
        .flat_map(|f| f.to_le_bytes())
        .collect();

    // Query with generous limit, filter in Rust
    let fetch_limit = (limit * 3).max(50); // Fetch more than needed to allow filtering

    let mut stmt = conn
        .prepare(
            r#"
            SELECT v.id, v.distance,
                   c.path, c.source, c.entity_id, c.entity_type,
                   c.text, c.start_line, c.end_line, c.importance, c.confidence
            FROM memory_vec v
            JOIN memory_chunks c ON c.id = v.id
            WHERE v.embedding MATCH ?1
            AND k = ?2
            "#,
        )
        .map_err(|e| SearchError::Db(format!("prepare vector_search: {}", e)))?;

    let rows = stmt
        .query_map(rusqlite::params![embedding_bytes, fetch_limit as i64], |row| {
            Ok((
                VectorResult {
                    chunk_id: row.get(0)?,
                    distance: row.get(1)?,
                    path: row.get(2)?,
                    source: row.get::<_, String>(3).unwrap_or_default(),
                    entity_id: row.get(4)?,
                    entity_type: row.get(5)?,
                    text: row.get::<_, String>(6).unwrap_or_default(),
                    start_line: row.get::<_, i64>(7).unwrap_or(0) as usize,
                    end_line: row.get::<_, i64>(8).unwrap_or(0) as usize,
                    // IMPL-007: propagate confidence for optional weighted ranking + UI.
                    confidence: row.get::<_, Option<f64>>(10).unwrap_or(None),
                },
                row.get::<_, Option<f64>>(9).unwrap_or(None), // importance
            ))
        })
        .map_err(|e| SearchError::Db(format!("query vector_search: {}", e)))?;

    let mut results: Vec<VectorResult> = Vec::new();
    for row in rows {
        match row {
            Ok((vr, importance)) => {
                // Apply filters in Rust
                if let Some(ref eid) = filters.entity_id {
                    if vr.entity_id.as_deref() != Some(eid) {
                        continue;
                    }
                }
                if let Some(ref etype) = filters.entity_type {
                    if vr.entity_type.as_deref() != Some(etype) {
                        continue;
                    }
                }
                if let Some(ref src) = filters.source {
                    if &vr.source != src {
                        continue;
                    }
                }
                // Importance filter: skip chunks below threshold
                if let Some(min_imp) = filters.min_importance {
                    let chunk_imp = importance.unwrap_or(0.0);
                    if chunk_imp < min_imp {
                        continue;
                    }
                }
                results.push(vr);
                if results.len() >= limit {
                    break;
                }
            }
            Err(e) => {
                eprintln!("[search] vector_search row error: {}", e);
            }
        }
    }

    Ok(results)
}

// ── FTS5 Search ──────────────────────────────────────────────────────

/// Search memory_fts for keyword matches using FTS5 MATCH.
///
/// Builds a quoted AND query from raw input. Returns empty vec if the query
/// produces no valid tokens.
///
/// When `min_importance` is set, results are post-filtered by joining with memory_chunks.
/// When `topics` is set, results with matching topics get a boosted rank (more negative = better).
pub fn fts_search(
    conn: &Connection,
    query: &str,
    limit: usize,
    filters: &SearchFilters,
) -> Result<Vec<KeywordResult>, SearchError> {
    let fts_query = match build_fts_query(query) {
        Some(q) => q,
        None => return Ok(Vec::new()), // Empty/invalid query
    };

    // Determine if we need importance, topic, or confidence data from memory_chunks.
    // IMPL-007: confidence_weighting forces the JOIN so `c.confidence` can be pulled —
    // without this the feature would silently degrade to None on the fast path.
    let needs_chunk_join = filters.min_importance.is_some()
        || filters.topics.is_some()
        || filters.confidence_weighting;

    let mut sql = if needs_chunk_join {
        // Join with memory_chunks to get importance + topics for filtering/boosting.
        // IMPL-007: also pull c.confidence for optional confidence-weighted ranking.
        String::from(
            r#"
            SELECT f.id, f.path, f.source, f.entity_id, f.entity_type,
                   f.text, bm25(memory_fts) as rank,
                   c.importance, c.topics, c.confidence
            FROM memory_fts f
            JOIN memory_chunks c ON c.id = f.id
            WHERE memory_fts MATCH ?1
            "#,
        )
    } else {
        String::from(
            r#"
            SELECT id, path, source, entity_id, entity_type,
                   text, bm25(memory_fts) as rank
            FROM memory_fts
            WHERE memory_fts MATCH ?1
            "#,
        )
    };

    let col_prefix = if needs_chunk_join { "f." } else { "" };
    let mut extra_params: Vec<String> = Vec::new();

    let filter_clauses: Vec<(&str, &str)> = [
        (filters.entity_id.as_deref(), "entity_id"),
        (filters.entity_type.as_deref(), "entity_type"),
        (filters.source.as_deref(), "source"),
    ]
    .iter()
    .filter_map(|(val, col)| val.map(|v| (v, *col)))
    .collect();

    for (val, col) in &filter_clauses {
        extra_params.push(val.to_string());
        sql.push_str(&format!(" AND {}{} = ?{}", col_prefix, col, extra_params.len() + 1));
    }

    // Fetch more when post-filtering (importance may reduce count)
    let fetch_limit = if needs_chunk_join { limit * 3 } else { limit };
    sql.push_str(&format!(" ORDER BY rank LIMIT {}", fetch_limit));

    // Build dynamic params
    let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
    params.push(Box::new(fts_query));
    for p in &extra_params {
        params.push(Box::new(p.clone()));
    }

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|p| p.as_ref()).collect();

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| SearchError::Db(format!("prepare fts_search: {}", e)))?;

    // Parse topic filter into a set for O(1) lookups
    let topic_filter_set: Option<std::collections::HashSet<String>> =
        filters.topics.as_ref().map(|topics| {
            topics.iter().map(|t| t.to_lowercase()).collect()
        });

    let mut results: Vec<KeywordResult> = Vec::new();

    if needs_chunk_join {
        let rows = stmt
            .query_map(param_refs.as_slice(), |row| {
                Ok((
                    KeywordResult {
                        chunk_id: row.get(0)?,
                        path: row.get(1)?,
                        source: row.get::<_, String>(2).unwrap_or_default(),
                        entity_id: row.get(3)?,
                        entity_type: row.get(4)?,
                        text: row.get::<_, String>(5).unwrap_or_default(),
                        rank: row.get(6)?,
                        // IMPL-007: confidence populated on chunk-join path.
                        confidence: row.get::<_, Option<f64>>(9).unwrap_or(None),
                    },
                    row.get::<_, Option<f64>>(7).unwrap_or(None), // importance
                    row.get::<_, Option<String>>(8).unwrap_or(None), // topics JSON
                ))
            })
            .map_err(|e| SearchError::Db(format!("query fts_search: {}", e)))?;

        for row in rows {
            match row {
                Ok((mut kr, importance, topics_json)) => {
                    // Importance filter
                    if let Some(min_imp) = filters.min_importance {
                        let chunk_imp = importance.unwrap_or(0.0);
                        if chunk_imp < min_imp {
                            continue;
                        }
                    }

                    // Topic boost: if chunk has matching topics, make rank more negative (= better)
                    if let (Some(ref filter_topics), Some(ref chunk_topics_json)) =
                        (&topic_filter_set, &topics_json)
                    {
                        if let Ok(chunk_topics) =
                            serde_json::from_str::<Vec<String>>(chunk_topics_json)
                        {
                            let has_match = chunk_topics.iter().any(|ct| {
                                filter_topics.contains(&ct.to_lowercase())
                            });
                            if has_match {
                                // Boost by making rank 50% more negative (better match)
                                kr.rank *= 1.5;
                            }
                        }
                    }

                    results.push(kr);
                    if results.len() >= limit {
                        break;
                    }
                }
                Err(e) => {
                    eprintln!("[search] fts_search row error: {}", e);
                }
            }
        }

        // Re-sort after topic boosting may have changed relative ranks
        if topic_filter_set.is_some() {
            results.sort_by(|a, b| {
                a.rank
                    .partial_cmp(&b.rank)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
        }
    } else {
        // Original path: no join needed.
        // IMPL-007: confidence defaults to None on this fast path — callers
        // that want confidence-weighted ranking will also have set
        // `min_importance` or `topics`, routing them through the chunk-join
        // branch above. This keeps the simple path truly "fast".
        let rows = stmt
            .query_map(param_refs.as_slice(), |row| {
                Ok(KeywordResult {
                    chunk_id: row.get(0)?,
                    path: row.get(1)?,
                    source: row.get::<_, String>(2).unwrap_or_default(),
                    entity_id: row.get(3)?,
                    entity_type: row.get(4)?,
                    text: row.get::<_, String>(5).unwrap_or_default(),
                    rank: row.get(6)?,
                    confidence: None,
                })
            })
            .map_err(|e| SearchError::Db(format!("query fts_search: {}", e)))?;

        for row in rows {
            match row {
                Ok(kr) => results.push(kr),
                Err(e) => {
                    eprintln!("[search] fts_search row error: {}", e);
                }
            }
        }
    }

    Ok(results)
}

// ── Consolidation Search ─────────────────────────────────────────────

/// Search memory_consolidations using FTS5 MATCH.
///
/// Queries via memory_consolidations_fts for efficient full-text search.
/// Falls back to LIKE if FTS table doesn't exist (pre-migration DBs).
pub fn search_consolidations(
    conn: &Connection,
    query: &str,
    limit: usize,
) -> Result<Vec<ConsolidationResult>, SearchError> {
    if query.trim().is_empty() {
        return Ok(Vec::new());
    }

    let tokens: Vec<&str> = query
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|t| !t.is_empty() && t.len() >= 3)
        .collect();

    if tokens.is_empty() {
        return Ok(Vec::new());
    }

    // Check if FTS table exists (backward compat for pre-v19 DBs)
    let fts_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name='memory_consolidations_fts'",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false);

    let mut results: Vec<ConsolidationResult> = if fts_exists {
        // FTS5 MATCH path — efficient
        let fts_query = tokens.join(" OR ");
        let sql = format!(
            "SELECT f.id, c.summary, c.insight, c.topics, rank \
             FROM memory_consolidations_fts f \
             JOIN memory_consolidations c ON c.id = f.id \
             WHERE memory_consolidations_fts MATCH ?1 \
             ORDER BY rank \
             LIMIT {}",
            limit
        );

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| SearchError::Db(format!("prepare search_consolidations fts: {}", e)))?;

        let rows = stmt
            .query_map(rusqlite::params![fts_query], |row| {
                Ok(ConsolidationResult {
                    id: row.get(0)?,
                    summary: row.get::<_, String>(1).unwrap_or_default(),
                    insight: row.get(2)?,
                    topics: row.get(3)?,
                    score: -row.get::<_, f64>(4).unwrap_or(0.0), // FTS5 rank is negative (lower = better)
                })
            })
            .map_err(|e| SearchError::Db(format!("query search_consolidations fts: {}", e)))?;

        rows.filter_map(|r| r.ok()).collect()
    } else {
        // LIKE fallback for pre-migration DBs
        let keywords: Vec<String> = tokens.iter().map(|t| format!("%{}%", t.to_lowercase())).collect();
        let mut all_results: std::collections::HashMap<String, ConsolidationResult> =
            std::collections::HashMap::new();

        for kw in &keywords {
            let sql = format!(
                "SELECT id, summary, insight, topics \
                 FROM memory_consolidations \
                 WHERE LOWER(summary) LIKE ?1 OR LOWER(COALESCE(insight, '')) LIKE ?1 \
                 ORDER BY created_at DESC \
                 LIMIT {}",
                limit * 2
            );

            let mut stmt = conn
                .prepare(&sql)
                .map_err(|e| SearchError::Db(format!("prepare search_consolidations: {}", e)))?;

            let rows = stmt
                .query_map(rusqlite::params![kw], |row| {
                    Ok(ConsolidationResult {
                        id: row.get(0)?,
                        summary: row.get::<_, String>(1).unwrap_or_default(),
                        insight: row.get(2)?,
                        topics: row.get(3)?,
                        score: 0.0,
                    })
                })
                .map_err(|e| SearchError::Db(format!("query search_consolidations: {}", e)))?;

            for row in rows {
                if let Ok(cr) = row {
                    let entry = all_results.entry(cr.id.clone()).or_insert(cr);
                    entry.score += 1.0;
                }
            }
        }

        let keyword_count = keywords.len() as f64;
        all_results
            .into_values()
            .map(|mut cr| {
                cr.score /= keyword_count;
                cr
            })
            .collect()
    };

    // Sort by score desc, then take top `limit`
    results.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    results.truncate(limit);

    Ok(results)
}

// ── Hybrid Search ────────────────────────────────────────────────────

/// Load chunks whose `entity_id` matches the given value.
///
/// IMPL-008 support: used by the `include_related` post-fusion stage to
/// materialize neighbor chunks discovered via `memory_edges`. Returns
/// `HybridResult` rows with score/vector_score/text_score initialized to
/// 0.0 — the caller sets `score` to the boosted value.
///
/// Scope: single entity lookup, LIMIT caps recall breadth. Each row already
/// carries `confidence` + `snippet`-ready `text`, so the caller can skip an
/// extra JOIN.
fn load_chunks_by_entity_id(
    conn: &Connection,
    entity_id: &str,
    limit: usize,
) -> Result<Vec<HybridResult>, SearchError> {
    let mut stmt = conn
        .prepare(
            r#"
            SELECT id, path, source, entity_id, entity_type,
                   text, start_line, end_line, confidence
            FROM memory_chunks
            WHERE entity_id = ?1
            LIMIT ?2
            "#,
        )
        .map_err(|e| SearchError::Db(format!("prepare load_chunks_by_entity_id: {}", e)))?;

    let rows = stmt
        .query_map(rusqlite::params![entity_id, limit as i64], |row| {
            let text: String = row.get::<_, String>(5).unwrap_or_default();
            // Snippet truncation matches merge_hybrid_results (500 char cap)
            let snippet = if text.len() > 500 {
                let mut end = 500;
                while end > 0 && !text.is_char_boundary(end) {
                    end -= 1;
                }
                let mut s = text[..end].to_string();
                s.push_str("...");
                s
            } else {
                text.clone()
            };
            Ok(HybridResult {
                chunk_id: row.get(0)?,
                path: row.get(1)?,
                source: row.get::<_, String>(2).unwrap_or_default(),
                entity_id: row.get(3)?,
                entity_type: row.get(4)?,
                snippet,
                start_line: row.get::<_, i64>(6).unwrap_or(0) as usize,
                end_line: row.get::<_, i64>(7).unwrap_or(0) as usize,
                score: 0.0,
                vector_score: 0.0,
                text_score: 0.0,
                confidence: row.get::<_, Option<f64>>(8).unwrap_or(None),
            })
        })
        .map_err(|e| SearchError::Db(format!("query load_chunks_by_entity_id: {}", e)))?;

    let mut out = Vec::new();
    for row in rows {
        match row {
            Ok(hr) => out.push(hr),
            Err(e) => {
                eprintln!("[search] load_chunks_by_entity_id row error: {}", e);
            }
        }
    }
    Ok(out)
}

/// Perform hybrid search combining vector similarity and FTS5 keyword matching.
///
/// Algorithm:
/// 1. Generate query embedding via EmbeddingService
/// 2. Vector search (top 20)
/// 3. FTS5 search (top 20)
/// 4. Merge with RRF (0.5 vector + 0.5 text -- balanced for memory recall)
/// 5. If include_consolidations, search consolidations and merge with 1.2x boost
/// 6. IMPL-008: if include_related AND top hit has entity_id, append 1-hop
///    edge neighbors (from `memory_edges`) with a 0.2x score boost. Append
///    only — no re-sort, so neighbors never outrank primary hits.
/// 7. Filter by min_score
/// 8. Limit to max_results
pub fn hybrid_search(
    conn: &Connection,
    embeddings: &EmbeddingService,
    query: &str,
    filters: SearchFilters,
) -> Result<Vec<HybridResult>, SearchError> {
    if query.trim().is_empty() {
        return Ok(Vec::new());
    }

    // 1. Generate query embedding
    let query_vec = embeddings
        .embed_query(query)
        .map_err(|e| SearchError::Embedding(format!("{}", e)))?;

    // 2. Vector search (top 20)
    let vector_results = vector_search(conn, &query_vec, 20, &filters)?;

    // 3. FTS5 search (top 20)
    let fts_results = fts_search(conn, query, 20, &filters)?;

    // 4. Merge with RRF (balanced 0.5/0.5 for memory recall).
    //    IMPL-007: pass the opt-in confidence_weighting flag through so
    //    `merge_hybrid_results` can apply the conservative confidence multiplier
    //    (0.5 + 0.5 * confidence.unwrap_or(0.5)) when the caller enabled it.
    let mut merged = merge_hybrid_results(
        vector_results,
        fts_results,
        0.5,
        0.5,
        filters.confidence_weighting,
    );

    // 5. Include consolidation results with 1.2x relevance boost
    if filters.include_consolidations {
        if let Ok(consolidations) = search_consolidations(conn, query, 5) {
            for cr in consolidations {
                if cr.score > 0.0 {
                    // Determine the highest chunk score for reference scaling
                    let max_chunk_score = merged.first().map(|r| r.score).unwrap_or(0.01);
                    // Scale consolidation score relative to top result, with 1.2x boost
                    let boosted_score = cr.score * max_chunk_score * 1.2;

                    merged.push(HybridResult {
                        chunk_id: cr.id,
                        path: None,
                        source: "consolidation".to_string(),
                        entity_id: None,
                        entity_type: None,
                        snippet: cr.insight.unwrap_or(cr.summary),
                        start_line: 0,
                        end_line: 0,
                        score: boosted_score,
                        vector_score: 0.0,
                        text_score: 0.0,
                        // Consolidation insights don't have a per-chunk enrichment confidence.
                        confidence: None,
                    });
                }
            }
            // Re-sort after adding consolidation results
            merged.sort_by(|a, b| {
                b.score
                    .partial_cmp(&a.score)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
        }
    }

    // 6. IMPL-008: opt-in 1-hop edge traversal.
    //    When the caller sets `include_related=true` AND the top fused hit has
    //    an `entity_id`, query `memory_edges` for neighbors (via
    //    `edge_query_impl` — the IMPL-006 canonical query: strength > 0.2,
    //    DESC, LIMIT 20) and load the neighbor chunks. Neighbors are APPENDED
    //    to the end of `merged` with `score = top.score * 0.2` — we do NOT
    //    re-sort, so neighbors always rank AFTER primary hits. De-dup by
    //    `chunk_id` against the existing merged list. When `include_related`
    //    is false, the top hit lacks an `entity_id`, or the neighbor lookup
    //    returns nothing, this stage is a no-op.
    if filters.include_related && !merged.is_empty() {
        // Guard both Option::None AND empty-string ("") — the indexer stores
        // unattached chunks as `entity_id = ""` rather than SQL NULL, so we
        // treat empty-string as "no linked entity" for this purpose.
        let top_entity_id_opt = merged[0]
            .entity_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        if let Some(top_entity_id) = top_entity_id_opt {
            let top_score = merged[0].score;
            let neighbor_boost = top_score * 0.2;

            // Track every chunk_id already in `merged` so dedup is O(1).
            let mut seen: std::collections::HashSet<String> =
                merged.iter().map(|h| h.chunk_id.clone()).collect();

            // `edge_query_impl` is the canonical 1-hop query — strength > 0.2,
            // ORDER BY strength DESC, LIMIT 20. Reusing it keeps edge-traversal
            // semantics identical between memory_edge_query (IMPL-006) and
            // memory_search include_related (IMPL-008).
            match crate::commands::memory::edge_query_impl(conn, &top_entity_id) {
                Ok(edges) => {
                    for edge in edges {
                        // 2e: `neighbor_id` is the neighbor entity_id, opposite
                        // the focus (handles reverse edges where `to_id ==
                        // top_entity_id`). Was `edge.to_id` (forward-only).
                        // Edges connect entities, not individual chunks; multiple
                        // chunks may share an entity_id, so we load a bounded
                        // handful per neighbor to keep recall proportional.
                        match load_chunks_by_entity_id(conn, &edge.neighbor_id, 5) {
                            Ok(neighbor_chunks) => {
                                for mut chunk in neighbor_chunks {
                                    if seen.insert(chunk.chunk_id.clone()) {
                                        chunk.score = neighbor_boost;
                                        merged.push(chunk);
                                    }
                                }
                            }
                            Err(e) => {
                                eprintln!(
                                    "[search] include_related: failed to load chunks for neighbor {}: {}",
                                    edge.neighbor_id, e
                                );
                            }
                        }
                    }
                }
                Err(e) => {
                    // Edge query failure degrades gracefully — primary results
                    // still returned. Common cause: memory_edges table missing
                    // on pre-v20 DBs.
                    eprintln!(
                        "[search] include_related: edge query failed for entity {}: {}",
                        top_entity_id, e
                    );
                }
            }
            // Intentionally NO re-sort — neighbors must rank AFTER primary hits.
        }
    }

    // 7. Filter by min_score
    merged.retain(|r| r.score >= filters.min_score);

    // 8. Limit results
    merged.truncate(filters.max_results);

    Ok(merged)
}

// ── FTS-Only Fallback ────────────────────────────────────────────────

/// Search using FTS5 only (fallback when embeddings are unavailable).
///
/// Scores are based solely on BM25 rank, converted to 0-1 range.
/// No vector component.
pub fn search_fts_only(
    conn: &Connection,
    query: &str,
    filters: SearchFilters,
) -> Result<Vec<HybridResult>, SearchError> {
    if query.trim().is_empty() {
        return Ok(Vec::new());
    }

    let keyword_results = fts_search(conn, query, filters.max_results * 2, &filters)?;

    let mut results: Vec<HybridResult> = keyword_results
        .iter()
        .map(|kr| {
            let text_score = bm25_rank_to_score(kr.rank);
            HybridResult {
                chunk_id: kr.chunk_id.clone(),
                path: kr.path.clone(),
                source: kr.source.clone(),
                entity_id: kr.entity_id.clone(),
                entity_type: kr.entity_type.clone(),
                snippet: if kr.text.len() > 500 {
                    // Find last char boundary at or before 500 bytes
                    let mut end = 500;
                    while end > 0 && !kr.text.is_char_boundary(end) {
                        end -= 1;
                    }
                    let mut s = kr.text[..end].to_string();
                    s.push_str("...");
                    s
                } else {
                    kr.text.clone()
                },
                start_line: 0,
                end_line: 0,
                score: text_score,
                vector_score: 0.0,
                text_score,
                // IMPL-007: propagate confidence from keyword result (populated
                // when needs_chunk_join is true — min_importance/topics/confidence_weighting).
                confidence: kr.confidence,
            }
        })
        .collect();

    // Filter by min_score
    results.retain(|r| r.score >= filters.min_score);

    // Sort by score desc (BM25 ordering might differ after score conversion)
    results.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));

    // Limit
    results.truncate(filters.max_results);

    Ok(results)
}
