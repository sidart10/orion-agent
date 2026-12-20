//! Session indexer -- extracts and indexes conversation transcripts.
//!
//! Phase 2 Group 3 of Epic 6.
//!
//! Provides:
//! - `extract_message_text` -- strips tool calls, preserves natural language
//! - `SessionIndexer` -- incrementally indexes new messages from the messages table

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use rusqlite::Connection;

use crate::memory::chunker::{chunk_markdown, ChunkConfig};
use crate::memory::embeddings::EmbeddingService;

/// Result of indexing new session messages.
pub struct SessionIndexResult {
    /// Number of chunks created.
    pub chunks_created: usize,
    /// Number of conversations processed.
    pub conversations_processed: usize,
    /// Number of messages processed.
    pub messages_processed: usize,
    /// Last message ID processed (for progress tracking).
    pub last_message_id: Option<String>,
}

/// Indexes new messages from conversations into the memory tables.
///
/// Reads messages incrementally (tracking progress in memory_sync_state),
/// groups by conversation, chunks, embeds, and inserts.
pub struct SessionIndexer {
    db: Arc<Mutex<Connection>>,
    embeddings: Arc<EmbeddingService>,
}

impl SessionIndexer {
    /// Create a new SessionIndexer.
    pub fn new(db: Arc<Mutex<Connection>>, embeddings: Arc<EmbeddingService>) -> Self {
        Self { db, embeddings }
    }

    /// Index new messages since the last sync checkpoint.
    ///
    /// Algorithm:
    /// 1. Get last_session_message_id from memory_sync_state
    /// 2. Query messages newer than that ID
    /// 3. Group by conversation_id
    /// 4. For each conversation: extract text, chunk, embed, insert
    /// 5. Update memory_sync_state with last processed ID
    pub fn index_new_messages(&self) -> Result<SessionIndexResult, String> {
        // 1. Get the last processed message ID
        let last_id = {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            conn.query_row(
                "SELECT value FROM memory_sync_state WHERE key = 'last_session_message_id'",
                [],
                |row| row.get::<_, String>(0),
            )
            .unwrap_or_default()
        };

        // 2. Query new messages
        let messages: Vec<(String, String, String, String, String)> = {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            let mut stmt = conn
                .prepare(
                    "SELECT id, conversation_id, role, content, created_at
                     FROM messages
                     WHERE id > ?1 AND role IN ('user', 'assistant')
                     ORDER BY created_at ASC",
                )
                .map_err(|e| format!("prepare: {}", e))?;

            let rows = stmt.query_map([&last_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })
            .map_err(|e| format!("query: {}", e))?;

            let collected: Vec<_> = rows.filter_map(|r| r.ok()).collect();
            collected
        };

        if messages.is_empty() {
            return Ok(SessionIndexResult {
                chunks_created: 0,
                conversations_processed: 0,
                messages_processed: 0,
                last_message_id: if last_id.is_empty() {
                    None
                } else {
                    Some(last_id)
                },
            });
        }

        // 3. Group messages by conversation_id
        let mut grouped: HashMap<String, Vec<(String, String, String)>> = HashMap::new();
        let mut last_message_id = String::new();
        let total_messages = messages.len();

        for (id, conv_id, role, content, _created_at) in &messages {
            grouped
                .entry(conv_id.clone())
                .or_default()
                .push((role.clone(), content.clone(), id.clone()));
            last_message_id = id.clone();
        }

        // 4. For each conversation: extract text, chunk, embed, insert
        let mut total_chunks = 0;

        for (conv_id, conv_messages) in &grouped {
            // Extract and join message texts
            let texts: Vec<String> = conv_messages
                .iter()
                .filter_map(|(role, content, _id)| {
                    let text = extract_message_text(role, content);
                    if text.is_empty() {
                        None
                    } else {
                        Some(text)
                    }
                })
                .collect();

            if texts.is_empty() {
                continue;
            }

            let combined = texts.join("\n\n");

            // Chunk the combined text
            let config = ChunkConfig::default();
            let chunks = chunk_markdown(&combined, &config);

            if chunks.is_empty() {
                continue;
            }

            // For each chunk: embed and insert
            for chunk in &chunks {
                // Session chunk ID: ses_{sha256_first12}
                let chunk_id = format!("ses_{}", &chunk.hash[..12]);

                // Generate embedding
                let embedding = self
                    .embeddings
                    .embed_query(&chunk.text)
                    .map_err(|e| format!("embed: {}", e))?;

                let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;

                // Insert into memory_chunks with source='session' and conversation_id
                conn.execute(
                    "INSERT INTO memory_chunks (id, entity_id, entity_type, source, path, start_line, end_line, text, hash, model, conversation_id, created_at, updated_at)
                     VALUES (?1, ?2, ?3, 'session', NULL, ?4, ?5, ?6, ?7, 'multilingual-e5-small', ?8, datetime('now'), datetime('now'))",
                    rusqlite::params![
                        chunk_id,
                        rusqlite::types::Null,
                        rusqlite::types::Null,
                        chunk.start_line as i64,
                        chunk.end_line as i64,
                        chunk.text,
                        chunk.hash,
                        conv_id,
                    ],
                )
                .map_err(|e| format!("insert chunk: {}", e))?;

                // Insert into memory_vec
                let embedding_bytes: Vec<u8> =
                    embedding.iter().flat_map(|f| f.to_le_bytes()).collect();
                conn.execute(
                    "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
                    rusqlite::params![chunk_id, embedding_bytes],
                )
                .map_err(|e| format!("insert vec: {}", e))?;

                // Insert into memory_fts with source='session'
                conn.execute(
                    "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    rusqlite::params![
                        chunk.text,
                        chunk_id,
                        rusqlite::types::Null,
                        "session",
                        rusqlite::types::Null,
                        rusqlite::types::Null,
                        rusqlite::types::Null,
                    ],
                )
                .map_err(|e| format!("insert fts: {}", e))?;

                total_chunks += 1;
            }
        }

        // 5. Update memory_sync_state with last processed message ID
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            conn.execute(
                "INSERT OR REPLACE INTO memory_sync_state (key, value, updated_at)
                 VALUES ('last_session_message_id', ?1, datetime('now'))",
                [&last_message_id],
            )
            .map_err(|e| format!("update sync state: {}", e))?;
        }

        Ok(SessionIndexResult {
            chunks_created: total_chunks,
            conversations_processed: grouped.len(),
            messages_processed: total_messages,
            last_message_id: Some(last_message_id),
        })
    }
}

/// Extract plain text from a message, stripping tool calls.
///
/// Returns empty string for empty/whitespace-only content.
/// Prefixes with [User] or [Assistant] based on role.
///
/// Tool call blocks (```tool_call ... ```) are stripped as they contain
/// structured JSON, not natural language. Regular code blocks are preserved.
pub fn extract_message_text(role: &str, content: &str) -> String {
    // Handle empty/whitespace
    if content.trim().is_empty() {
        return String::new();
    }

    // Strip tool_call code blocks
    let mut result = String::new();
    let mut in_tool_call = false;

    for line in content.lines() {
        if line.trim() == "```tool_call" {
            in_tool_call = true;
            continue;
        }
        if in_tool_call {
            if line.trim() == "```" {
                in_tool_call = false;
            }
            continue;
        }
        result.push_str(line);
        result.push('\n');
    }

    // Clean up: trim trailing newline, collapse multiple blank lines
    let cleaned = collapse_blank_lines(result.trim());

    if cleaned.is_empty() {
        return String::new();
    }

    // Prefix with role
    let prefix = match role {
        "user" => "[User]",
        "assistant" => "[Assistant]",
        _ => "[System]",
    };

    format!("{} {}", prefix, cleaned)
}

/// Collapse multiple consecutive blank lines into a single blank line.
fn collapse_blank_lines(text: &str) -> String {
    let mut result = String::new();
    let mut prev_blank = false;

    for line in text.lines() {
        let is_blank = line.trim().is_empty();
        if is_blank && prev_blank {
            continue;
        }
        if !result.is_empty() {
            result.push('\n');
        }
        result.push_str(line);
        prev_blank = is_blank;
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_basic_user_message() {
        let result = extract_message_text("user", "Hello world");
        assert_eq!(result, "[User] Hello world");
    }

    #[test]
    fn extract_basic_assistant_message() {
        let result = extract_message_text("assistant", "Sure, I can help.");
        assert_eq!(result, "[Assistant] Sure, I can help.");
    }

    #[test]
    fn extract_empty_returns_empty() {
        assert_eq!(extract_message_text("user", ""), "");
        assert_eq!(extract_message_text("user", "   \n  "), "");
    }

    #[test]
    fn strips_tool_call_blocks() {
        let content = "Before.\n\n```tool_call\n{\"name\": \"Read\"}\n```\n\nAfter.";
        let result = extract_message_text("assistant", content);
        assert!(!result.contains("tool_call"));
        assert!(result.contains("Before."));
        assert!(result.contains("After."));
    }

    #[test]
    fn preserves_regular_code_blocks() {
        let content = "Code:\n\n```rust\nfn main() {}\n```\n\nDone.";
        let result = extract_message_text("user", content);
        assert!(result.contains("fn main()"));
    }

    #[test]
    fn collapse_blank_lines_works() {
        assert_eq!(collapse_blank_lines("a\n\n\n\nb"), "a\n\nb");
        assert_eq!(collapse_blank_lines("a\nb"), "a\nb");
    }
}
