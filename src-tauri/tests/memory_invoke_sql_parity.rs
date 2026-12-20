//! SQL parity gate for ELEPHANT-1 (WFS-bg-services-phase-b-2026-05-03 IMPL-001).
//!
//! Asserts that the canonical `INSERT INTO memory_chunks` SQL in
//! `src-tauri/src/sidecar/registry/memory_invoke.rs` (Rust constant
//! `MEMORY_STORE_INSERT_SQL`) stays byte-identical to the constant
//! `MEMORY_STORE_INSERT_SQL` exported from
//! `src-tauri/sidecar/lib/memory-store-shared.mjs` (Node helper), modulo the
//! placeholder format: Rust uses `?1`..`?N`, Node uses bare `?`. We normalise
//! both sides to bare `?` before byte-comparison.
//!
//! If either side updates the SQL without updating the other, CI fails here.
//!
//! Run: `cargo test --test memory_invoke_sql_parity`

use std::fs;
use std::path::Path;

use orion_butler_lib::sidecar::registry::MEMORY_STORE_INSERT_SQL as RUST_SQL;

/// Strip numeric suffixes from rusqlite-style `?N` placeholders, leaving bare `?`.
/// This is the ONLY transformation applied before byte-compare.
fn normalize_placeholders(sql: &str) -> String {
    let bytes = sql.as_bytes();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        out.push(b as char);
        if b == b'?' {
            // skip any run of ASCII digits immediately after `?`
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
        } else {
            i += 1;
        }
    }
    out
}

/// Read `MEMORY_STORE_INSERT_SQL` from the Node helper at compile/runtime by
/// regex-extracting the string literal from the `.mjs` source. Kept as a small
/// hand-rolled parser to avoid an extra crate dep.
fn read_node_helper_sql() -> String {
    // Cargo runs `cargo test` from `src-tauri/`, so the helper lives at:
    //   ./sidecar/lib/memory-store-shared.mjs
    let candidate = Path::new("sidecar/lib/memory-store-shared.mjs");
    let path = if candidate.exists() {
        candidate.to_path_buf()
    } else {
        // Fallback for IDE / non-cwd invocations
        Path::new("../src-tauri/sidecar/lib/memory-store-shared.mjs").to_path_buf()
    };
    let src = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("read {}: {}", path.display(), e));

    // The export looks like:
    //   export const MEMORY_STORE_INSERT_SQL = "INSERT INTO ...";
    // Use the `export const` form as the anchor so we don't catch the same
    // identifier in the file's header docstring.
    let needle = "export const MEMORY_STORE_INSERT_SQL";
    let name_idx = src.find(needle)
        .unwrap_or_else(|| panic!("constant {} not found in helper", needle));
    let after = &src[name_idx + needle.len()..];
    let eq_idx = after.find('=').expect("`=` after constant name");
    let after_eq = &after[eq_idx + 1..];
    // Trim leading whitespace, expect a `"` opening the literal
    let trimmed = after_eq.trim_start();
    let bytes = trimmed.as_bytes();
    assert_eq!(bytes[0], b'"', "expected `\"` opening MEMORY_STORE_INSERT_SQL literal");
    // Read until the next unescaped `"` — the canonical SQL contains a single
    // quoted `datetime('now')` token but those use single quotes; no escape
    // sequences inside the literal.
    let mut i = 1;
    while i < bytes.len() && bytes[i] != b'"' {
        if bytes[i] == b'\\' {
            i += 2;
            continue;
        }
        i += 1;
    }
    assert!(i < bytes.len(), "unterminated string literal");
    std::str::from_utf8(&bytes[1..i]).expect("utf8").to_string()
}

#[test]
fn rust_and_node_insert_sql_byte_equal_after_placeholder_normalization() {
    let node_raw = read_node_helper_sql();
    let rust_norm = normalize_placeholders(RUST_SQL);
    let node_norm = normalize_placeholders(&node_raw);

    if rust_norm != node_norm {
        eprintln!("=== Rust SQL (raw) ===\n{}", RUST_SQL);
        eprintln!("=== Node SQL (raw) ===\n{}", node_raw);
        eprintln!("=== Rust SQL (normalized) ===\n{}", rust_norm);
        eprintln!("=== Node SQL (normalized) ===\n{}", node_norm);
    }
    assert_eq!(
        rust_norm, node_norm,
        "MEMORY_STORE_INSERT_SQL drifted between Rust and Node helper"
    );
}

#[test]
fn placeholder_normalization_strips_rusqlite_indices() {
    assert_eq!(normalize_placeholders("VALUES (?1, ?2, ?10)"), "VALUES (?, ?, ?)");
    assert_eq!(normalize_placeholders("? ? ?"), "? ? ?");
    assert_eq!(normalize_placeholders("(?1)"), "(?)");
}
