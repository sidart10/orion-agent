use std::sync::{Arc, Mutex};
use serde_json::json;

/// Handle `session_list` / `sessionList` command.
///
/// Returns an array of recent sessions with metadata.
/// SEC-2: Validates type against known enum, clamps limit to [1, 50].
/// SEC-3: Sanitized error messages via eprintln! + generic IPC errors.
pub fn handle_session_list(
    conn: &Arc<Mutex<rusqlite::Connection>>,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(20)
        .clamp(1, 50) as i32;

    let session_type = args.get("type").and_then(|v| v.as_str());
    let project_id = args.get("projectId").and_then(|v| v.as_str());

    // SEC-2: Validate session type against known enum
    if let Some(t) = session_type {
        if !["daily", "project", "inbox", "adhoc"].contains(&t) {
            return Err(format!("Invalid session type: {}", t));
        }
    }

    let db = conn.lock().map_err(|e| {
        eprintln!("[session_list] DB lock error: {}", e);
        "Database unavailable".to_string()
    })?;

    // Build query dynamically based on filters (parameterized — SQL injection safe)
    let mut sql = String::from(
        r#"
        SELECT
            si.id,
            si.conversation_id,
            si.display_name,
            c.title,
            si.type,
            si.last_active,
            COALESCE(c.message_count, 0) as message_count,
            c.project_id,
            c.started_at
        FROM session_index si
        INNER JOIN conversations c ON c.id = si.conversation_id
        WHERE si.is_active = 1 AND si.is_archived = 0
    "#,
    );
    let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(t) = session_type {
        sql.push_str(" AND si.type = ?");
        params.push(Box::new(t.to_string()));
    }
    if let Some(pid) = project_id {
        sql.push_str(" AND c.project_id = ?");
        params.push(Box::new(pid.to_string()));
    }
    sql.push_str(" ORDER BY si.last_active DESC LIMIT ?");
    params.push(Box::new(limit));

    let mut stmt = db.prepare(&sql).map_err(|e| {
        eprintln!("[session_list] Query prep error: {}", e);
        "Query failed".to_string()
    })?;

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|p| p.as_ref()).collect();
    let rows = stmt
        .query_map(param_refs.as_slice(), |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "conversationId": row.get::<_, String>(1)?,
                "displayName": row.get::<_, String>(2)?,
                "title": row.get::<_, Option<String>>(3)?,
                "type": row.get::<_, String>(4)?,
                "lastActive": row.get::<_, String>(5)?,
                "messageCount": row.get::<_, i32>(6)?,
                "projectId": row.get::<_, Option<String>>(7)?,
                "startedAt": row.get::<_, Option<String>>(8)?,
            }))
        })
        .map_err(|e| {
            eprintln!("[session_list] Query error: {}", e);
            "Query failed".to_string()
        })?;

    let results: Vec<serde_json::Value> = rows.filter_map(|r| r.ok()).collect();

    serde_json::to_value(results).map_err(|e| e.to_string())
}

/// Handle `session_history` / `sessionHistory` command.
///
/// Returns session metadata + paginated messages with tool call counts.
/// SEC-2: Clamps limit to [1, 100], caps offset at 10,000.
/// SEC-3: Sanitized error messages.
pub fn handle_session_history(
    conn: &Arc<Mutex<rusqlite::Connection>>,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let session_id = args
        .get("sessionId")
        .and_then(|v| v.as_str())
        .ok_or("sessionId required")?;
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(50)
        .clamp(1, 100) as i32;
    let offset = args
        .get("offset")
        .and_then(|v| v.as_u64())
        .unwrap_or(0)
        .min(10000) as i32;

    let db = conn.lock().map_err(|e| {
        eprintln!("[session_history] DB lock error: {}", e);
        "Database unavailable".to_string()
    })?;

    // Step 1: Get session metadata + conversation_id
    let meta: serde_json::Value = db
        .query_row(
            r#"
        SELECT
            si.id, si.display_name, c.title, si.type,
            si.last_active, COALESCE(c.message_count, 0),
            c.project_id, si.conversation_id, c.started_at
        FROM session_index si
        INNER JOIN conversations c ON c.id = si.conversation_id
        WHERE si.id = ?
        "#,
            [session_id],
            |row| {
                Ok(json!({
                    "id": row.get::<_, String>(0)?,
                    "displayName": row.get::<_, String>(1)?,
                    "title": row.get::<_, Option<String>>(2)?,
                    "type": row.get::<_, String>(3)?,
                    "lastActive": row.get::<_, String>(4)?,
                    "messageCount": row.get::<_, i32>(5)?,
                    "projectId": row.get::<_, Option<String>>(6)?,
                    "conversationId": row.get::<_, String>(7)?,
                    "startedAt": row.get::<_, Option<String>>(8)?,
                }))
            },
        )
        .map_err(|_| format!("Session not found: {}", session_id))?;

    let conversation_id = meta
        .get("conversationId")
        .and_then(|v| v.as_str())
        .ok_or("No conversationId in metadata")?;
    let total_messages = meta
        .get("messageCount")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    // Step 2: Get messages with pagination
    let mut msg_stmt = db
        .prepare(
            r#"
        SELECT id, role, content, created_at, tool_calls
        FROM messages
        WHERE conversation_id = ?
        ORDER BY created_at ASC
        LIMIT ? OFFSET ?
        "#,
        )
        .map_err(|e| {
            eprintln!("[session_history] Message query error: {}", e);
            "Query failed".to_string()
        })?;

    let messages: Vec<serde_json::Value> = msg_stmt
        .query_map(
            rusqlite::params![conversation_id, limit, offset],
            |row| {
                let tool_calls_json: Option<String> = row.get(4)?;
                let tool_call_count = tool_calls_json
                    .as_ref()
                    .and_then(|s| serde_json::from_str::<Vec<serde_json::Value>>(s).ok())
                    .map(|v| v.len())
                    .unwrap_or(0);
                Ok(json!({
                    "id": row.get::<_, String>(0)?,
                    "role": row.get::<_, String>(1)?,
                    "content": row.get::<_, String>(2)?,
                    "createdAt": row.get::<_, String>(3)?,
                    "toolCallCount": tool_call_count as i32,
                }))
            },
        )
        .map_err(|e| {
            eprintln!("[session_history] Message fetch error: {}", e);
            "Query failed".to_string()
        })?
        .filter_map(|r| r.ok())
        .collect();

    let has_more = (offset as i64 + messages.len() as i64) < total_messages;

    Ok(json!({
        "metadata": meta,
        "messages": messages,
        "totalMessages": total_messages,
        "hasMore": has_more,
        "nextOffset": offset as i64 + messages.len() as i64,
    }))
}

/// Handle `session_context` / `sessionContext` command.
///
/// Returns session metadata, first/last user messages, role counts, and top tools.
/// SEC-3: Sanitized error messages, logs malformed JSON warnings.
pub fn handle_session_context(
    conn: &Arc<Mutex<rusqlite::Connection>>,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let session_id = args
        .get("sessionId")
        .and_then(|v| v.as_str())
        .ok_or("sessionId required")?;

    let db = conn.lock().map_err(|e| {
        eprintln!("[session_context] DB lock error: {}", e);
        "Database unavailable".to_string()
    })?;

    // Step 1: Get session metadata
    let (meta, conversation_id): (serde_json::Value, String) = db
        .query_row(
            r#"
        SELECT
            si.id, si.display_name, c.title, si.type,
            si.last_active, COALESCE(c.message_count, 0),
            c.project_id, si.conversation_id, c.started_at
        FROM session_index si
        INNER JOIN conversations c ON c.id = si.conversation_id
        WHERE si.id = ?
        "#,
            [session_id],
            |row| {
                let conv_id: String = row.get(7)?;
                Ok((
                    json!({
                        "id": row.get::<_, String>(0)?,
                        "displayName": row.get::<_, String>(1)?,
                        "title": row.get::<_, Option<String>>(2)?,
                        "type": row.get::<_, String>(3)?,
                        "lastActive": row.get::<_, String>(4)?,
                        "messageCount": row.get::<_, i32>(5)?,
                        "projectId": row.get::<_, Option<String>>(6)?,
                        "startedAt": row.get::<_, Option<String>>(8)?,
                    }),
                    conv_id,
                ))
            },
        )
        .map_err(|_| format!("Session not found: {}", session_id))?;

    // Step 2: Get first user message
    let first_user_msg: Option<String> = db
        .query_row(
            r#"
        SELECT content FROM messages
        WHERE conversation_id = ? AND role = 'user'
        ORDER BY created_at ASC LIMIT 1
        "#,
            [&conversation_id],
            |row| row.get(0),
        )
        .ok();

    // Step 3: Get last user message
    let last_user_msg: Option<String> = db
        .query_row(
            r#"
        SELECT content FROM messages
        WHERE conversation_id = ? AND role = 'user'
        ORDER BY created_at DESC LIMIT 1
        "#,
            [&conversation_id],
            |row| row.get(0),
        )
        .ok();

    // Step 4: Count by role
    let mut count_stmt = db
        .prepare("SELECT role, COUNT(*) FROM messages WHERE conversation_id = ? GROUP BY role")
        .map_err(|e| {
            eprintln!("[session_context] Count query error: {}", e);
            "Query failed".to_string()
        })?;
    let mut user_count = 0i32;
    let mut assistant_count = 0i32;
    let counts = count_stmt
        .query_map([&conversation_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)?))
        })
        .map_err(|e| {
            eprintln!("[session_context] Count fetch error: {}", e);
            "Query failed".to_string()
        })?;
    for c in counts.flatten() {
        match c.0.as_str() {
            "user" => user_count = c.1,
            "assistant" => assistant_count = c.1,
            _ => {}
        }
    }

    // Step 5: Get top tool names (from messages with tool_calls JSON)
    let mut tool_stmt = db
        .prepare(
            r#"
        SELECT tool_calls FROM messages
        WHERE conversation_id = ? AND tool_calls IS NOT NULL AND tool_calls != ''
        "#,
        )
        .map_err(|e| {
            eprintln!("[session_context] Tool query error: {}", e);
            "Query failed".to_string()
        })?;
    let tool_rows: Vec<String> = tool_stmt
        .query_map([&conversation_id], |row| row.get(0))
        .map_err(|e| {
            eprintln!("[session_context] Tool fetch error: {}", e);
            "Query failed".to_string()
        })?
        .filter_map(|r| r.ok())
        .collect();

    // Parse tool names and count frequency
    let mut tool_counts: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    for tc_json in &tool_rows {
        if let Ok(calls) = serde_json::from_str::<Vec<serde_json::Value>>(tc_json) {
            for call in calls {
                if let Some(name) = call
                    .get("name")
                    .or(call.get("tool_name"))
                    .and_then(|n| n.as_str())
                {
                    *tool_counts.entry(name.to_string()).or_insert(0) += 1;
                }
            }
        } else {
            eprintln!(
                "[session_context] Malformed tool_calls JSON, skipping row"
            );
        }
    }
    let mut sorted_tools: Vec<(String, usize)> = tool_counts.into_iter().collect();
    sorted_tools.sort_by(|a, b| b.1.cmp(&a.1));
    let top_tools: Vec<String> = sorted_tools
        .into_iter()
        .take(10)
        .map(|(name, count)| format!("{} ({}x)", name, count))
        .collect();

    Ok(json!({
        "metadata": meta,
        "firstUserMessage": first_user_msg,
        "lastUserMessage": last_user_msg,
        "messageCount": user_count + assistant_count,
        "userMessageCount": user_count,
        "assistantMessageCount": assistant_count,
        "topToolNames": top_tools,
    }))
}
