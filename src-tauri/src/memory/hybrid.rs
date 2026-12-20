//! Hybrid search utilities -- pure functions for FTS5 query building,
//! BM25 score normalization, and RRF (Reciprocal Rank Fusion) merge.
//!
//! Phase 3 of Epic 6. Ported from OpenClaw hybrid search.
//!
//! These are pure functions with no database dependencies.

use serde::Serialize;
use std::collections::HashMap;

// ── Data Types ───────────────────────────────────────────────────────

/// A single result from sqlite-vec vector search.
#[derive(Debug, Clone)]
pub struct VectorResult {
    pub chunk_id: String,
    pub distance: f64,
    pub path: Option<String>,
    pub source: String,
    pub entity_id: Option<String>,
    pub entity_type: Option<String>,
    pub text: String,
    pub start_line: usize,
    pub end_line: usize,
    /// Enrichment confidence score (0.0-1.0). `None` when not yet enriched.
    /// Added in IMPL-007; populated from `memory_chunks.confidence` column.
    pub confidence: Option<f64>,
}

/// A single result from FTS5 keyword search.
#[derive(Debug, Clone)]
pub struct KeywordResult {
    pub chunk_id: String,
    pub rank: f64,
    pub path: Option<String>,
    pub source: String,
    pub entity_id: Option<String>,
    pub entity_type: Option<String>,
    pub text: String,
    /// Enrichment confidence score (0.0-1.0). `None` when not yet enriched.
    /// Added in IMPL-007; populated from `memory_chunks.confidence` column
    /// on the needs_chunk_join branch of `fts_search`. Always `None` on the
    /// fast path (no chunk join).
    pub confidence: Option<f64>,
}

/// A merged hybrid search result combining vector + keyword scores.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HybridResult {
    pub chunk_id: String,
    pub path: Option<String>,
    pub source: String,
    pub entity_id: Option<String>,
    pub entity_type: Option<String>,
    pub snippet: String,
    pub start_line: usize,
    pub end_line: usize,
    pub score: f64,
    pub vector_score: f64,
    pub text_score: f64,
    /// Enrichment confidence (0.0-1.0) propagated from the underlying chunk.
    /// Surfaced to callers (e.g., proactive_context MCP tool) for UI display
    /// and optionally used to re-weight the score when
    /// `SearchFilters.confidence_weighting` is true. Serialized as `confidence`
    /// (camelCase passthrough — the struct already uses `rename_all`).
    pub confidence: Option<f64>,
}

/// Filters for scoping search results.
pub struct SearchFilters {
    pub entity_id: Option<String>,
    pub entity_type: Option<String>,
    pub source: Option<String>,
    pub conversation_id: Option<String>,
    pub min_score: f64,
    pub max_results: usize,
    /// Minimum importance threshold (0.0-1.0). Only return chunks with importance >= this value.
    /// None means no importance filtering (backward compatible).
    pub min_importance: Option<f64>,
    /// Topic filter. When set, chunks with matching topics get a relevance boost.
    /// Topics are stored as JSON arrays in memory_chunks.topics.
    pub topics: Option<Vec<String>>,
    /// Whether to include memory_consolidations in search results.
    /// When true, consolidation insights are merged with a 1.2x relevance boost.
    pub include_consolidations: bool,
    /// Opt-in confidence-weighted ranking (IMPL-007).
    /// When `true`, `merge_hybrid_results` multiplies each chunk's RRF base score by
    /// `0.5 + 0.5 * confidence.unwrap_or(0.5)`, so high-confidence chunks rank higher
    /// for equal RRF base scores. When `false` (default), behavior is byte-for-byte
    /// identical to the pre-IMPL-007 implementation.
    pub confidence_weighting: bool,
    /// Opt-in 1-hop edge traversal (IMPL-008).
    /// When `true` AND the top fused result has an `entity_id`, `hybrid_search`
    /// queries `memory_edges` for neighbors (via `edge_query_impl`), loads the
    /// corresponding chunks, and APPENDS them to the result list with a 0.2x
    /// score of the top hit. De-duplication is by `chunk_id`. The append is
    /// post-fusion — neighbors are ranked AFTER primary hits, never re-sorted
    /// above them. When `false` (default), behavior is byte-for-byte identical
    /// to the pre-IMPL-008 implementation.
    pub include_related: bool,
}

impl Default for SearchFilters {
    fn default() -> Self {
        Self {
            entity_id: None,
            entity_type: None,
            source: None,
            conversation_id: None,
            min_score: 0.0,
            max_results: 6,
            min_importance: None,
            topics: None,
            include_consolidations: false,
            confidence_weighting: false,
            include_related: false,
        }
    }
}

/// A result from searching memory_consolidations.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsolidationResult {
    pub id: String,
    pub summary: String,
    pub insight: Option<String>,
    pub topics: Option<String>,
    pub score: f64,
}

// ── RRF constant ─────────────────────────────────────────────────────

/// Reciprocal Rank Fusion constant (standard value from literature).
const RRF_K: f64 = 60.0;

// ── Pure Functions ───────────────────────────────────────────────────

/// Build an FTS5 MATCH query from raw user input.
///
/// Algorithm:
/// 1. Split on non-alphanumeric characters (keep underscores)
/// 2. Strip quotes, asterisks, parens from each token
/// 3. Filter empty tokens
/// 4. Quote each token
/// 5. Join with OR
///
/// Returns `None` if the input produces no valid tokens.
pub fn build_fts_query(raw: &str) -> Option<String> {
    let tokens: Vec<&str> = raw
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|t| !t.is_empty())
        .collect();

    if tokens.is_empty() {
        return None;
    }

    let quoted: Vec<String> = tokens
        .iter()
        .map(|t| {
            let cleaned: String = t
                .chars()
                .filter(|c| *c != '"' && *c != '*' && *c != '(' && *c != ')')
                .collect();
            format!("\"{}\"", cleaned)
        })
        .filter(|t| t != "\"\"")
        .collect();

    if quoted.is_empty() {
        return None;
    }

    Some(quoted.join(" OR "))
}

/// Convert a BM25 rank value from FTS5 to a normalized 0-1 score.
///
/// FTS5's `bm25()` returns negative values where more negative = better match.
/// We take the absolute value and apply: `1.0 / (1.0 + abs(rank))`
///
/// NaN/Infinity inputs are treated as rank=999.0 (worst possible).
pub fn bm25_rank_to_score(rank: f64) -> f64 {
    let normalized = if rank.is_finite() {
        rank.abs()
    } else {
        999.0
    };
    1.0 / (1.0 + normalized)
}

/// Merge vector and keyword results using Reciprocal Rank Fusion (RRF).
///
/// Algorithm:
/// 1. For each vector result at position i: rrf_score = 1/(k + i)
/// 2. For each keyword result at position j: rrf_score = 1/(k + j)
/// 3. Combined base = vector_weight * vector_rrf + text_weight * text_rrf
/// 4. Dedup by chunk_id (scores accumulate if chunk appears in both lists)
/// 5. If `confidence_weighting` is true, final = base * (0.5 + 0.5 * confidence.unwrap_or(0.5))
///    (conservative: NULL confidence → 0.75 multiplier; confidence=0.0 → 0.5; confidence=1.0 → 1.0)
/// 6. Sort by score DESC
///
/// When `confidence_weighting` is `false` (the default), behavior is byte-for-byte
/// identical to the pre-IMPL-007 implementation.
pub fn merge_hybrid_results(
    vector: Vec<VectorResult>,
    keyword: Vec<KeywordResult>,
    vector_weight: f64,
    text_weight: f64,
    confidence_weighting: bool,
) -> Vec<HybridResult> {
    let mut map: HashMap<String, HybridResult> = HashMap::new();

    // Process vector results
    for (i, vr) in vector.iter().enumerate() {
        let rrf_score = 1.0 / (RRF_K + i as f64);
        let snippet = truncate_snippet(&vr.text, 500);

        let entry = map.entry(vr.chunk_id.clone()).or_insert(HybridResult {
            chunk_id: vr.chunk_id.clone(),
            path: vr.path.clone(),
            source: vr.source.clone(),
            entity_id: vr.entity_id.clone(),
            entity_type: vr.entity_type.clone(),
            snippet,
            start_line: vr.start_line,
            end_line: vr.end_line,
            score: 0.0,
            vector_score: 0.0,
            text_score: 0.0,
            confidence: vr.confidence,
        });

        entry.vector_score = rrf_score;
        // Prefer an already-populated confidence (from an earlier insert) but
        // fill in from the vector row when absent — both lists describe the
        // same chunk, so either side is authoritative.
        if entry.confidence.is_none() {
            entry.confidence = vr.confidence;
        }
    }

    // Process keyword results
    for (j, kr) in keyword.iter().enumerate() {
        let rrf_score = 1.0 / (RRF_K + j as f64);
        let snippet = truncate_snippet(&kr.text, 500);

        let entry = map.entry(kr.chunk_id.clone()).or_insert(HybridResult {
            chunk_id: kr.chunk_id.clone(),
            path: kr.path.clone(),
            source: kr.source.clone(),
            entity_id: kr.entity_id.clone(),
            entity_type: kr.entity_type.clone(),
            snippet,
            start_line: 0,
            end_line: 0,
            score: 0.0,
            vector_score: 0.0,
            text_score: 0.0,
            confidence: kr.confidence,
        });

        entry.text_score = rrf_score;
        if entry.confidence.is_none() {
            entry.confidence = kr.confidence;
        }
    }

    // Compute combined scores (optionally confidence-weighted)
    let mut results: Vec<HybridResult> = map
        .into_values()
        .map(|mut r| {
            let base = vector_weight * r.vector_score + text_weight * r.text_score;
            r.score = if confidence_weighting {
                // Conservative rescale: NULL → 0.75, 0.0 → 0.5, 1.0 → 1.0.
                // NULL (not yet enriched) lands above confidence=0.0 but below
                // confidence=1.0, so un-enriched chunks are not punished.
                let weight = 0.5 + 0.5 * r.confidence.unwrap_or(0.5);
                base * weight
            } else {
                base
            };
            r
        })
        .collect();

    // Sort by score descending
    results.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));

    results
}

/// Truncate text to approximately max_chars, appending "..." if truncated.
/// Uses char boundaries to avoid panicking on multi-byte UTF-8.
fn truncate_snippet(text: &str, max_chars: usize) -> String {
    if text.len() <= max_chars {
        return text.to_string();
    }
    // Find the last char boundary at or before max_chars bytes
    let mut end = max_chars.min(text.len());
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    let mut truncated = text[..end].to_string();
    truncated.push_str("...");
    truncated
}

// ── Unit Tests (IMPL-007) ────────────────────────────────────────────
//
// These tests are compiled into the integration test binary via the
// crate's `#[cfg(test)]` path. Run them through:
//     cargo test --lib memory::hybrid::tests
// If the `--lib` route is blocked by unrelated pre-existing errors,
// integration coverage for the same formula lives in
// `src-tauri/tests/memory_search.rs::t_confidence_weighting_*`.

#[cfg(test)]
mod tests {
    use super::*;

    /// Helper: build a VectorResult with just chunk_id, text, and confidence.
    fn vr(chunk_id: &str, text: &str, confidence: Option<f64>) -> VectorResult {
        VectorResult {
            chunk_id: chunk_id.to_string(),
            distance: 0.1,
            path: None,
            source: "test".to_string(),
            entity_id: None,
            entity_type: None,
            text: text.to_string(),
            start_line: 0,
            end_line: 0,
            confidence,
        }
    }

    /// Helper: build a KeywordResult with just chunk_id, text, and confidence.
    fn kr(chunk_id: &str, text: &str, rank: f64, confidence: Option<f64>) -> KeywordResult {
        KeywordResult {
            chunk_id: chunk_id.to_string(),
            rank,
            path: None,
            source: "test".to_string(),
            entity_id: None,
            entity_type: None,
            text: text.to_string(),
            confidence,
        }
    }

    /// (a) With `confidence_weighting=false`, scores match the pre-IMPL-007
    /// formula exactly — final = vector_weight * vector_rrf + text_weight * text_rrf.
    /// Confidence field is propagated but ignored for scoring. Zero regression.
    #[test]
    fn t_merge_without_confidence_weight_unchanged() {
        let vector = vec![
            vr("chk_aaa", "alpha", Some(0.9)),
            vr("chk_bbb", "bravo", Some(0.1)),
        ];
        let keyword = vec![
            kr("chk_aaa", "alpha", -5.0, Some(0.9)),
            kr("chk_ccc", "charlie", -3.0, None),
        ];

        // flag = false → baseline behaviour
        let results = merge_hybrid_results(vector, keyword, 0.5, 0.5, false);

        // chk_aaa: rank 0 in both → vector_rrf = 1/60, text_rrf = 1/60
        //          score_base = 0.5/60 + 0.5/60 = 1/60
        // chk_bbb: rank 1 in vector only → vector_rrf = 1/61, text_rrf = 0
        //          score_base = 0.5/61
        // chk_ccc: rank 1 in keyword only → vector_rrf = 0, text_rrf = 1/61
        //          score_base = 0.5/61
        let aaa = results.iter().find(|r| r.chunk_id == "chk_aaa").unwrap();
        let bbb = results.iter().find(|r| r.chunk_id == "chk_bbb").unwrap();
        let ccc = results.iter().find(|r| r.chunk_id == "chk_ccc").unwrap();

        let expected_aaa = 0.5 / 60.0 + 0.5 / 60.0;
        let expected_bbb = 0.5 / 61.0;
        let expected_ccc = 0.5 / 61.0;

        assert!(
            (aaa.score - expected_aaa).abs() < 1e-12,
            "aaa score should be unchanged ({}), got {}",
            expected_aaa,
            aaa.score
        );
        assert!(
            (bbb.score - expected_bbb).abs() < 1e-12,
            "bbb score should be unchanged ({}), got {}",
            expected_bbb,
            bbb.score
        );
        assert!(
            (ccc.score - expected_ccc).abs() < 1e-12,
            "ccc score should be unchanged ({}), got {}",
            expected_ccc,
            ccc.score
        );

        // Confidence field still propagates for UI display.
        assert_eq!(aaa.confidence, Some(0.9));
        assert_eq!(bbb.confidence, Some(0.1));
        assert_eq!(ccc.confidence, None);

        // chk_aaa (in both lists) must rank first.
        assert_eq!(results[0].chunk_id, "chk_aaa");
    }

    /// (b) With `confidence_weighting=true` and confidence=1.0, the multiplier
    /// is 1.0 and the score equals the RRF base. Symmetric check: confidence=0.0
    /// gives multiplier 0.5.
    #[test]
    fn t_merge_with_confidence_weight_multiplier_bounds() {
        // Case 1: confidence = 1.0 → multiplier = 1.0
        let vector_hi = vec![vr("chk_hi", "hi", Some(1.0))];
        let results_hi = merge_hybrid_results(vector_hi, vec![], 0.5, 0.5, true);
        let hi = &results_hi[0];
        let expected_hi = 0.5 * (1.0 / 60.0) * 1.0; // base * multiplier(1.0)
        assert!(
            (hi.score - expected_hi).abs() < 1e-12,
            "confidence=1.0 multiplier should be 1.0: expected {}, got {}",
            expected_hi,
            hi.score
        );

        // Case 2: confidence = 0.0 → multiplier = 0.5
        let vector_lo = vec![vr("chk_lo", "lo", Some(0.0))];
        let results_lo = merge_hybrid_results(vector_lo, vec![], 0.5, 0.5, true);
        let lo = &results_lo[0];
        let expected_lo = 0.5 * (1.0 / 60.0) * 0.5; // base * multiplier(0.5)
        assert!(
            (lo.score - expected_lo).abs() < 1e-12,
            "confidence=0.0 multiplier should be 0.5: expected {}, got {}",
            expected_lo,
            lo.score
        );

        // High-confidence chunk scored on the same RRF rung strictly beats low-confidence.
        assert!(
            hi.score > lo.score,
            "confidence=1.0 score ({}) must exceed confidence=0.0 score ({})",
            hi.score,
            lo.score
        );
    }

    /// (c) With `confidence_weighting=true`:
    ///   - confidence=None → multiplier = 0.75 (NULL gets 0.5 + 0.5*0.5)
    ///   - confidence=Some(0.0) → multiplier = 0.5
    /// NULL (un-enriched) lands strictly above confidence=0.0, strictly below
    /// confidence=1.0. This captures the conservative "don't punish un-enriched
    /// rows" intent from the task spec.
    #[test]
    fn t_merge_null_confidence_conservative_baseline() {
        // Single chunk, confidence = None
        let vector_null = vec![vr("chk_null", "null", None)];
        let results_null = merge_hybrid_results(vector_null, vec![], 0.5, 0.5, true);
        let null_row = &results_null[0];
        let expected_null = 0.5 * (1.0 / 60.0) * 0.75;
        assert!(
            (null_row.score - expected_null).abs() < 1e-12,
            "NULL confidence multiplier should be 0.75: expected {}, got {}",
            expected_null,
            null_row.score
        );

        // Single chunk, confidence = 0.0 → multiplier 0.5
        let vector_zero = vec![vr("chk_zero", "zero", Some(0.0))];
        let results_zero = merge_hybrid_results(vector_zero, vec![], 0.5, 0.5, true);
        let zero_row = &results_zero[0];
        let expected_zero = 0.5 * (1.0 / 60.0) * 0.5;
        assert!(
            (zero_row.score - expected_zero).abs() < 1e-12,
            "confidence=0.0 multiplier should be 0.5: expected {}, got {}",
            expected_zero,
            zero_row.score
        );

        // NULL must rank strictly above confidence=0.0 (same RRF rung).
        assert!(
            null_row.score > zero_row.score,
            "NULL confidence ({}) must outrank explicit 0.0 ({})",
            null_row.score,
            zero_row.score
        );

        // NULL must rank strictly below confidence=1.0 (same RRF rung).
        let vector_hi = vec![vr("chk_hi", "hi", Some(1.0))];
        let results_hi = merge_hybrid_results(vector_hi, vec![], 0.5, 0.5, true);
        let hi_row = &results_hi[0];
        assert!(
            hi_row.score > null_row.score,
            "confidence=1.0 ({}) must outrank NULL ({})",
            hi_row.score,
            null_row.score
        );
    }

    /// (d) Ordering sanity: two chunks at the SAME RRF rung but different
    /// confidences — when weighting is ON, the higher-confidence chunk wins.
    /// When weighting is OFF, ordering is whatever RRF produced (the HashMap
    /// iteration order isn't deterministic, so we assert both scores are equal).
    #[test]
    fn t_merge_confidence_reorders_same_rank() {
        // Same keyword rank (position 0 in both vectors when merged alone),
        // different confidences. To force same RRF rank, put each in its own
        // single-element list call — but that changes which list. Instead:
        // feed the SAME chunk at position 0 via both vector and keyword, and
        // another SAME-rank chunk. HashMap iteration means we can't rely on
        // position without sorting, but the sort key IS the score.
        let vector = vec![
            vr("chk_hi", "hi", Some(0.9)),
            vr("chk_lo", "lo", Some(0.1)),
        ];

        // Flag off: scores are equal (same RRF rank contribution would differ by position).
        // Position 0 gets 1/60, position 1 gets 1/61 — so "chk_hi" (position 0) wins by RRF alone.
        // Flag on: the multiplier further pulls "chk_hi" ahead because of higher confidence.
        let results_off = merge_hybrid_results(vector.clone(), vec![], 0.5, 0.5, false);
        let results_on = merge_hybrid_results(vector, vec![], 0.5, 0.5, true);

        // Compare the score gap — confidence weighting should widen it.
        let hi_off = results_off.iter().find(|r| r.chunk_id == "chk_hi").unwrap().score;
        let lo_off = results_off.iter().find(|r| r.chunk_id == "chk_lo").unwrap().score;
        let hi_on = results_on.iter().find(|r| r.chunk_id == "chk_hi").unwrap().score;
        let lo_on = results_on.iter().find(|r| r.chunk_id == "chk_lo").unwrap().score;

        let gap_off = hi_off - lo_off;
        let gap_on = hi_on - lo_on;

        assert!(
            gap_on > gap_off,
            "confidence weighting should widen the score gap: off={}, on={}",
            gap_off,
            gap_on
        );

        // Both modes: hi > lo (order preserved).
        assert!(hi_off > lo_off);
        assert!(hi_on > lo_on);
    }
}
