//! ipc_event_compat — F-003 IR Event Layer baseline regression gate.
//!
//! Locks the existing `SidecarEvent` variant shapes in place by deserializing
//! every fixture under `src-tauri/tests/fixtures/ipc_events/*.json` into the
//! enum at HEAD. Captured by IMPL-001 (R1 fixture-first ordering) BEFORE any
//! mutation to `events.rs`, this test is the regression gate that proves
//! subsequent F-003 tasks (especially IMPL-004 which adds 8 new variants +
//! 3 optional fields, and IMPL-006 which renames `CcwCliOutput` → `OrionCliOutput`
//! with a serde alias) do NOT break any existing variant on the wire.
//!
//! Strategy (per IMPL-002 plan + F.L2 plan-verify touch-up):
//!   1. Dynamically enumerate the fixtures directory so IMPL-007's +8 fixtures
//!      auto-extend coverage without test-code changes.
//!   2. For each fixture: read JSON, deserialize into `SidecarEvent`. On failure
//!      panic with the fixture filename so a future events.rs change is
//!      immediately attributable to a specific variant.
//!   3. Round-trip verification: re-serialize the deserialized value back to
//!      JSON and assert the `"type"` discriminator equals the filename stem.
//!      This proves variant identity (deserialized into the EXPECTED variant,
//!      not a fallback / wrong sibling) without maintaining a 72-entry
//!      filename→variant `matches!` table. The serde-tag is the canonical
//!      variant identity per `#[serde(tag = "type", rename_all = "camelCase")]`
//!      in `events.rs`.
//!   4. Sanity bound: assert fixture count is in the expected baseline range
//!      so an accidental empty-directory or partial-checkout state fails loud.
//!
//! Run via: `cargo test --test ipc_event_compat`
//!
//! History: during the F-003/F-003b 30-day alias window this file also carried
//! explicit dual-name alias tests (legacy `ccw*` tags deserializing into the
//! `Orion*` variants). The aliases, the legacy fixtures, and those tests were
//! removed 2026-06-11 (F-003 R3 + F-003b R3 cleanup) — only the canonical
//! `orion*` tags remain on the wire.

use orion_butler_lib::sidecar::events::SidecarEvent;
use std::fs;
use std::path::{Path, PathBuf};

/// Resolves the fixtures directory relative to the crate root via `CARGO_MANIFEST_DIR`,
/// which cargo sets to the package root (`src-tauri/`) when running tests.
fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("ipc_events")
}

/// Enumerate every `*.json` file in the fixtures directory.
/// Returns sorted (filename, full-path) pairs so test output is deterministic.
fn collect_fixtures() -> Vec<(String, PathBuf)> {
    let dir = fixtures_dir();
    let mut out: Vec<(String, PathBuf)> = fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("failed to read fixtures dir {}: {e}", dir.display()))
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                return None;
            }
            let stem = path.file_stem()?.to_str()?.to_string();
            Some((stem, path))
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

#[test]
fn baseline_variants_deserialize_unchanged() {
    let fixtures = collect_fixtures();

    // Sanity bound: IMPL-001 captured 72 baseline variants at HEAD (drift +1
    // from plan's 71 — `taskNotification` was added in SDK 0.2.76 between
    // spec authoring and capture). IMPL-007 will add 8 more (=80). Anything
    // below 72 or above 100 indicates a fixtures-directory pathology that
    // would make the regression gate silently underpowered.
    assert!(
        fixtures.len() >= 72,
        "expected at least 72 baseline fixtures under tests/fixtures/ipc_events/, found {}. \
         Did fixtures get deleted? Re-run IMPL-001 capture to rebuild the baseline.",
        fixtures.len()
    );
    assert!(
        fixtures.len() <= 100,
        "found {} fixtures — well above expected baseline+IMPL-007 ceiling of ~80. \
         If F-003b or another workflow added variants, raise this bound after review.",
        fixtures.len()
    );

    let mut failures: Vec<String> = Vec::new();

    for (stem, path) in &fixtures {
        let content = match fs::read_to_string(path) {
            Ok(c) => c,
            Err(e) => {
                failures.push(format!("[{stem}] failed to read fixture: {e}"));
                continue;
            }
        };

        // (1) Deserialize must succeed — proves the fixture's "type" tag
        // matches a registered SidecarEvent variant and all required fields
        // are present with compatible shapes.
        let event: SidecarEvent = match serde_json::from_str(&content) {
            Ok(v) => v,
            Err(e) => {
                failures.push(format!(
                    "[{stem}] deserialize FAILED: {e}\n  fixture path: {}",
                    path.display()
                ));
                continue;
            }
        };

        // (2) Variant-identity round-trip: re-serialize and assert the
        // emitted "type" field equals the filename stem. This proves the
        // fixture deserialized into the EXPECTED variant (not a wrong
        // sibling), without maintaining a per-filename `matches!` table.
        let reserialized = match serde_json::to_value(&event) {
            Ok(v) => v,
            Err(e) => {
                failures.push(format!("[{stem}] reserialize FAILED: {e}"));
                continue;
            }
        };

        let emitted_tag = reserialized
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("<missing>");

        if emitted_tag != stem.as_str() {
            failures.push(format!(
                "[{stem}] variant-identity mismatch: expected type=\"{stem}\", got type=\"{emitted_tag}\". \
                 Fixture deserialized into the WRONG SidecarEvent variant — a serde rename \
                 collision or shape ambiguity has been introduced."
            ));
        }
    }

    if !failures.is_empty() {
        panic!(
            "\n{} fixture(s) failed the F-003 baseline regression gate:\n{}\n\n\
             This means a structural change to `src-tauri/src/sidecar/events.rs` \
             broke wire compat with a pre-change variant shape. Inspect the named \
             variant(s) and confirm any field additions are `Option<T>` with \
             `#[serde(default)]`, or that any rename uses `#[serde(alias = ...)]` \
             to preserve the legacy tag.",
            failures.len(),
            failures.join("\n")
        );
    }
}
