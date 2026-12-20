//! Integration tests for the PDF rasterizer pipeline (ISS-20260418-003).
//!
//! All test functions are gated on `#[cfg(feature = "pdf_rasterization")]` so
//! the binary still compiles — and runs as a no-op — when the feature is off.
//! CI can safely invoke `cargo test --test memory_pdf_rasterizer` in either
//! configuration.
//!
//! Run:
//!   cargo test --test memory_pdf_rasterizer --features pdf_rasterization
//!   cargo test --test memory_pdf_rasterizer                              # no-op

#![allow(clippy::bool_assert_comparison)]

// ══════════════════════════════════════════════════════════════════════
// Feature-enabled tests
// ══════════════════════════════════════════════════════════════════════

#[cfg(feature = "pdf_rasterization")]
mod feature_on {
    use orion_butler_lib::memory::embeddings::{
        EmbeddingError, EmbeddingProvider, EmbeddingService, hash_text,
    };
    use orion_butler_lib::memory::embeddings_cloud::GeminiMultimodalProvider;
    use orion_butler_lib::memory::indexer::{
        detect_media_kind, MediaKind, MemoryIndexer, PDF_MAX_PAGES_V1,
    };
    use orion_butler_lib::memory::pdf_rasterizer::{rasterize_first_page, PdfRasterError};
    use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};

    use rusqlite::Connection;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    // ─── Helpers (mirror memory_indexer.rs t25/t26 setup) ──────────────

    fn init_sqlite_vec() {
        use std::sync::Once;
        static INIT: Once = Once::new();
        INIT.call_once(|| {
            register_sqlite_vec();
        });
    }

    fn setup_test_db() -> Connection {
        init_sqlite_vec();
        let conn = Connection::open_in_memory().expect("Failed to open in-memory DB");
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            [],
        )
        .unwrap();
        conn.execute(
            "CREATE TABLE IF NOT EXISTS tool_permission_memory (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tool_name TEXT NOT NULL,
                input_pattern TEXT,
                decision TEXT NOT NULL,
                scope TEXT NOT NULL,
                session_id TEXT,
                created_at TEXT DEFAULT (datetime('now')),
                updated_at TEXT DEFAULT (datetime('now')),
                UNIQUE(tool_name, scope, session_id)
            )",
            [],
        )
        .unwrap();
        ensure_memory_tables(&conn).expect("ensure_memory_tables failed");
        conn
    }

    /// Mock text-embedding provider — identical to memory_indexer.rs's MockProvider.
    /// The media path must never call this; we assert call_count stays 0.
    struct MockProvider {
        call_count: Arc<AtomicUsize>,
    }

    impl MockProvider {
        fn new(call_count: Arc<AtomicUsize>) -> Self {
            Self { call_count }
        }
        fn deterministic_embedding(text: &str) -> Vec<f32> {
            let hash = hash_text(text);
            let seed = hash.as_bytes();
            let raw: Vec<f32> = (0..384)
                .map(|i| {
                    let b = seed[i % seed.len()] as f32;
                    ((b + i as f32) * 0.01).sin()
                })
                .collect();
            let norm: f32 = raw.iter().map(|x| x * x).sum::<f32>().sqrt();
            if norm > f32::EPSILON {
                raw.iter().map(|x| x / norm).collect()
            } else {
                raw
            }
        }
    }

    impl EmbeddingProvider for MockProvider {
        fn id(&self) -> &str {
            "mock"
        }
        fn model(&self) -> &str {
            "mock-384"
        }
        fn dims(&self) -> usize {
            384
        }
        fn embed_query(&self, text: &str) -> Result<Vec<f32>, EmbeddingError> {
            self.call_count.fetch_add(1, Ordering::SeqCst);
            Ok(Self::deterministic_embedding(text))
        }
        fn embed_batch(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, EmbeddingError> {
            self.call_count.fetch_add(1, Ordering::SeqCst);
            Ok(texts
                .iter()
                .map(|t| Self::deterministic_embedding(t))
                .collect())
        }
    }

    fn mock_embedding_service(
        conn: Arc<Mutex<Connection>>,
        call_count: Arc<AtomicUsize>,
    ) -> EmbeddingService {
        let providers: Vec<Box<dyn EmbeddingProvider>> =
            vec![Box::new(MockProvider::new(call_count))];
        EmbeddingService::with_providers(providers, conn)
    }

    /// Absolute path to the fixture PDF used by these tests.
    fn fixture_pdf_path() -> PathBuf {
        let manifest_dir = env!("CARGO_MANIFEST_DIR");
        PathBuf::from(manifest_dir)
            .join("tests")
            .join("fixtures")
            .join("tiny_1page.pdf")
    }

    // ══════════════════════════════════════════════════════════════════
    // Case 1: raw rasterizer — happy path returns valid PNG bytes.
    // ══════════════════════════════════════════════════════════════════

    #[test]
    fn rasterize_first_page_produces_valid_png() {
        let pdf_path = fixture_pdf_path();
        assert!(
            pdf_path.exists(),
            "fixture missing: {} — run the regeneration snippet in tests/fixtures/README.md",
            pdf_path.display()
        );

        let pdf_bytes = std::fs::read(&pdf_path).expect("read fixture");
        assert!(pdf_bytes.starts_with(b"%PDF-"), "fixture is not a valid PDF");

        let png_bytes = rasterize_first_page(&pdf_bytes).expect("rasterize succeeded");

        // PNG magic: 89 50 4E 47 0D 0A 1A 0A
        assert_eq!(
            &png_bytes[..8],
            &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A],
            "output does not carry PNG magic bytes"
        );
        assert!(
            png_bytes.len() > 64,
            "PNG output suspiciously small: {} bytes",
            png_bytes.len()
        );

        // Constant still locked at v1 scope.
        assert_eq!(PDF_MAX_PAGES_V1, 1, "v1 scope = first page only");

        eprintln!(
            "[case1] rasterized fixture → {} bytes PNG (PDF was {} bytes)",
            png_bytes.len(),
            pdf_bytes.len()
        );
    }

    // ══════════════════════════════════════════════════════════════════
    // Case 2: end-to-end — PDF → rasterize → multimodal proxy → one chunk.
    // Mirrors the t26 end-to-end wiring test but starts from a PDF.
    // ══════════════════════════════════════════════════════════════════

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn index_pdf_through_multimodal_provider_writes_one_chunk() {
        // Stand up a mockito proxy returning a canned 768-float embedding.
        let mut server = mockito::Server::new_async().await;
        let native_embedding: Vec<f32> =
            (0..768).map(|i| ((i as f32) * 0.007).sin()).collect();
        let response_body =
            serde_json::json!({ "embedding": { "values": native_embedding } });

        let mock = server
            .mock(
                "POST",
                "/gemini/v1beta/models/gemini-embedding-001:embedContent",
            )
            .match_header("x-goog-api-key", "device-uuid-pdf-test")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(response_body.to_string())
            .expect(1)
            .create_async()
            .await;

        let provider = Arc::new(GeminiMultimodalProvider::new(
            server.url(),
            "device-uuid-pdf-test".to_string(),
            "gemini-embedding-001".to_string(),
        ));

        let conn = setup_test_db();
        let conn = Arc::new(Mutex::new(conn));
        let call_count = Arc::new(AtomicUsize::new(0));
        let service = Arc::new(mock_embedding_service(
            Arc::clone(&conn),
            Arc::clone(&call_count),
        ));
        let indexer = MemoryIndexer::new(Arc::clone(&conn), Arc::clone(&service))
            .with_multimodal_provider(Arc::clone(&provider));

        // Copy the fixture into a tempdir so we don't race with other tests.
        let dir = tempfile::tempdir().unwrap();
        let fixture_src = fixture_pdf_path();
        let pdf_bytes = std::fs::read(&fixture_src).expect("read fixture");
        let pdf_path = dir.path().join("tiny_1page.pdf");
        std::fs::write(&pdf_path, &pdf_bytes).unwrap();
        let pdf_path_str = pdf_path.to_str().unwrap();

        // Sanity — detect_media_kind says PDF.
        assert_eq!(
            detect_media_kind(Path::new(pdf_path_str)),
            Some(MediaKind::Pdf)
        );

        let result = indexer
            .index_file(pdf_path_str, None, "resource", "para")
            .expect("PDF index should succeed when feature is ON");

        mock.assert_async().await;

        assert!(
            !result.skipped,
            "PDF should not be skipped when rasterizer + provider are wired"
        );
        assert_eq!(result.chunks_created, 1, "exactly one chunk per PDF in v1");

        // Row assertions.
        {
            let db = conn.lock().unwrap();
            let (src, path, text): (String, String, String) = db
                .query_row(
                    "SELECT embedding_source, path, text FROM memory_chunks WHERE path = ?1 LIMIT 1",
                    [pdf_path_str],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .expect("memory_chunks row should exist for rasterized PDF");
            assert_eq!(
                src, "gemini-multimodal",
                "PDF chunk must be tagged gemini-multimodal"
            );
            assert_eq!(path, pdf_path_str);
            assert_eq!(
                text, "tiny_1page.pdf",
                "fts_text should be the basename (keyword-searchable)"
            );

            // memory_vec row at canonical width.
            let vec_count: i64 = db
                .query_row(
                    "SELECT COUNT(*) FROM memory_vec WHERE id IN (SELECT id FROM memory_chunks WHERE path = ?1)",
                    [pdf_path_str],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(vec_count, 1, "memory_vec should carry exactly one row");

            // memory_files.hash tracks the ORIGINAL PDF bytes (not the PNG) so
            // delta detection stays stable across feature-flag toggles.
            let expected_hash = hash_text(&String::from_utf8_lossy(&pdf_bytes));
            let stored_hash: String = db
                .query_row(
                    "SELECT hash FROM memory_files WHERE path = ?1",
                    [pdf_path_str],
                    |row| row.get(0),
                )
                .expect("memory_files row should exist for rasterized PDF");
            assert_eq!(
                stored_hash, expected_hash,
                "memory_files.hash must match sha256 of the ORIGINAL PDF bytes"
            );
        }

        // Media path must not touch fastembed.
        assert_eq!(
            call_count.load(Ordering::SeqCst),
            0,
            "PDF/rasterize path must NOT invoke fastembed"
        );

        eprintln!(
            "[case2] PDF → rasterize → mocked multimodal proxy → 1 chunk + 1 vec row + memory_files.hash = sha256(pdf bytes)"
        );
    }

    // ══════════════════════════════════════════════════════════════════
    // Case 3: no multimodal provider wired → PDF skips gracefully.
    // Confirms the existing no-provider skip-with-warn still applies.
    // ══════════════════════════════════════════════════════════════════

    #[test]
    fn no_multimodal_provider_skips_gracefully() {
        let conn = setup_test_db();
        let conn = Arc::new(Mutex::new(conn));
        let call_count = Arc::new(AtomicUsize::new(0));
        let service = Arc::new(mock_embedding_service(
            Arc::clone(&conn),
            Arc::clone(&call_count),
        ));
        let indexer = MemoryIndexer::new(Arc::clone(&conn), service); // no provider

        let dir = tempfile::tempdir().unwrap();
        let pdf_path = dir.path().join("nop.pdf");
        std::fs::write(&pdf_path, std::fs::read(fixture_pdf_path()).unwrap()).unwrap();
        let pdf_path_str = pdf_path.to_str().unwrap();

        let result = indexer
            .index_file(pdf_path_str, None, "resource", "para")
            .expect("no-provider PDF must return Ok (graceful skip)");
        assert!(result.skipped, "PDF without provider should skip");
        assert_eq!(result.chunks_created, 0);

        let db = conn.lock().unwrap();
        let chunks: i64 = db
            .query_row("SELECT COUNT(*) FROM memory_chunks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(chunks, 0, "no chunk row for skipped PDF");

        eprintln!(
            "[case3] PDF + no provider → skipped gracefully (no chunk row, no panic)"
        );
    }

    // ══════════════════════════════════════════════════════════════════
    // Case 4: invalid PDF bytes → rasterize Err (no panic); indexer path
    // turns the same failure mode into a graceful skip.
    // ══════════════════════════════════════════════════════════════════

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn invalid_pdf_bytes_skips_gracefully() {
        // Raw rasterizer rejects garbage.
        let garbage = b"this is not a PDF, just some random bytes\n";
        let err = rasterize_first_page(garbage).expect_err("garbage must not parse as PDF");
        match err {
            PdfRasterError::InvalidPdf(_) | PdfRasterError::EmptyPdf => {}
            other => panic!("expected InvalidPdf/EmptyPdf, got {:?}", other),
        }

        // Indexer path: set up provider but feed a .pdf file whose bytes are garbage.
        // Expect a graceful skip (no crash, no row, no proxy call).
        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock(
                "POST",
                "/gemini/v1beta/models/gemini-embedding-001:embedContent",
            )
            .expect(0) // must NOT be called
            .create_async()
            .await;
        let provider = Arc::new(GeminiMultimodalProvider::new(
            server.url(),
            "device-uuid-invalid-test".to_string(),
            "gemini-embedding-001".to_string(),
        ));

        let conn = setup_test_db();
        let conn = Arc::new(Mutex::new(conn));
        let call_count = Arc::new(AtomicUsize::new(0));
        let service = Arc::new(mock_embedding_service(
            Arc::clone(&conn),
            Arc::clone(&call_count),
        ));
        let indexer = MemoryIndexer::new(Arc::clone(&conn), service)
            .with_multimodal_provider(provider);

        let dir = tempfile::tempdir().unwrap();
        let bad_pdf = dir.path().join("not_really.pdf");
        std::fs::write(&bad_pdf, garbage).unwrap();

        let result = indexer
            .index_file(bad_pdf.to_str().unwrap(), None, "resource", "para")
            .expect("invalid PDF must degrade to Ok(skipped)");
        assert!(result.skipped, "invalid PDF should skip gracefully");
        assert_eq!(result.chunks_created, 0);
        mock.assert_async().await; // proxy never hit

        let db = conn.lock().unwrap();
        let chunks: i64 = db
            .query_row("SELECT COUNT(*) FROM memory_chunks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(chunks, 0, "no rows for invalid PDF");

        eprintln!(
            "[case4] garbage PDF bytes → rasterize Err → skip-with-warn (no panic, no proxy call, no row)"
        );
    }
}

// ══════════════════════════════════════════════════════════════════════
// Feature-OFF no-op: guarantee the binary still builds and runs when the
// feature is disabled. Runs as a single empty test so the test harness
// reports success.
// ══════════════════════════════════════════════════════════════════════

#[cfg(not(feature = "pdf_rasterization"))]
#[test]
fn pdf_rasterizer_tests_noop_without_feature() {
    use orion_butler_lib::memory::pdf_rasterizer::{rasterize_first_page, PdfRasterError};
    // The stub must return FeatureDisabled — no panic.
    let err = rasterize_first_page(b"anything").expect_err("stub must error");
    assert!(
        matches!(err, PdfRasterError::FeatureDisabled),
        "stub should return FeatureDisabled"
    );
    eprintln!(
        "[noop] pdf_rasterization feature disabled — stub returned FeatureDisabled; \
         feature-gated tests skipped"
    );
}
