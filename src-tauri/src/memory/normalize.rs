//! Text sanitization and vector normalization for the embedding pipeline.
//!
//! These are pure functions with no external dependencies.
//! Called before hashing (for cache lookups) and before/after embedding generation.

/// Sanitize text for embedding: remove null bytes, normalize whitespace, trim.
///
/// This runs before both hashing (cache key) and embedding generation,
/// ensuring identical semantic content produces identical hashes and vectors.
pub fn sanitize_and_normalize(text: &str) -> String {
    // 1. Remove null bytes
    let without_nulls: String = text.chars().filter(|c| *c != '\0').collect();

    // 2. Normalize whitespace: replace all whitespace sequences with a single space
    let normalized: String = without_nulls
        .split_whitespace()
        .collect::<Vec<&str>>()
        .join(" ");

    normalized
}

/// Truncate a vector to `target_dims` dimensions and L2-normalize.
///
/// Used when cloud providers return embeddings with more dimensions than
/// our storage format (384). Takes the first N dimensions and re-normalizes.
///
/// Handles edge cases:
/// - NaN/Infinity values are replaced with 0.0 before normalization
/// - Zero vectors are returned as-is (no division by zero)
/// - Already-correct-length vectors are just L2-normalized
pub fn truncate_to_dims(vec: &[f32], target_dims: usize) -> Vec<f32> {
    // 1. Take first target_dims elements (or all if already <= target)
    let prefix: Vec<f32> = vec.iter()
        .take(target_dims)
        .map(|&v| if v.is_finite() { v } else { 0.0 })
        .collect();

    // 2. Pad with zeros if input is shorter than target (shouldn't happen in practice)
    let mut result = prefix;
    result.resize(target_dims, 0.0);

    // 3. L2-normalize
    let norm: f32 = result.iter().map(|x| x * x).sum::<f32>().sqrt();

    if norm > f32::EPSILON {
        for val in result.iter_mut() {
            *val /= norm;
        }
    }
    // If norm is ~0, return the zero vector as-is

    result
}
