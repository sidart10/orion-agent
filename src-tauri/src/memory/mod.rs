//! Memory Infrastructure Module (Epic 6)
//!
//! Provides hybrid memory system with:
//! - Layer 1: file-based memory under the vault: PARA files plus
//!   `.orion/agent-memory`, `.orion/memory`, `.orion/journal`,
//!   `.orion/reflections` and `.orion/patterns` (see `indexer.rs`)
//! - Layer 2: Semantic Search (sqlite-vec + FTS5) over those files

pub mod chunker;
pub mod doctor;
pub mod edges_audit;
pub mod embeddings;
pub mod embeddings_cloud;
pub mod hybrid;
pub mod indexer;
pub mod normalize;
pub mod pdf_rasterizer;
pub mod query_composer;
pub mod reindex_queue;
pub mod schema;
pub mod search;
pub mod session_indexer;
pub mod store;
