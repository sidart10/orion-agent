//! PARA filesystem helpers (Projects / Areas / Resources / Archive / Inbox).
//!
//! Home for the `_meta.yaml` -> `index.md` manifest migration. Holds the block-aware
//! frontmatter splitter; commands/para.rs, commands/archive.rs,
//! sidecar/registry/task_invoke.rs and memory/indexer.rs route through it.

pub mod frontmatter;
