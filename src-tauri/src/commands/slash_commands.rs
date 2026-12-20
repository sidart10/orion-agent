//! Slash Command Registry Commands
//!
//! Tauri IPC commands for managing slash commands in SQLite.
//! Epic A5.7: Slash Command Registry

use crate::db::DbState;
use serde::{Deserialize, Serialize};
use tauri::State;

// =============================================================================
// Types
// =============================================================================

/// Slash command record from database
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlashCommandRecord {
    pub id: i64,
    pub name: String,
    pub description: Option<String>,
    pub source: String,
    pub category: String,
    pub priority: i64,
    pub is_enabled: bool,
    pub skill_path: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// Input for upserting commands
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCommandInput {
    pub name: String,
    pub description: Option<String>,
    pub source: String,
    pub category: Option<String>,
    pub priority: Option<i64>,
}

// =============================================================================
// Commands
// =============================================================================

/// Get all enabled slash commands (for autocomplete)
#[tauri::command]
pub fn get_enabled_commands(db: State<'_, DbState>) -> Result<Vec<SlashCommandRecord>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = conn
        .prepare(
            r#"
            SELECT id, name, description, source, category, priority, is_enabled, skill_path, created_at, updated_at
            FROM slash_commands
            WHERE is_enabled = 1
            ORDER BY priority ASC, name ASC
            "#,
        )
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let commands = stmt
        .query_map([], |row| {
            Ok(SlashCommandRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
                source: row.get(3)?,
                category: row.get(4)?,
                priority: row.get(5)?,
                is_enabled: row.get(6)?,
                skill_path: row.get(7)?,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })
        .map_err(|e| format!("Failed to query commands: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to collect commands: {}", e))?;

    Ok(commands)
}

/// Get all slash commands (including disabled, for settings UI)
#[tauri::command]
pub fn get_all_commands(db: State<'_, DbState>) -> Result<Vec<SlashCommandRecord>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = conn
        .prepare(
            r#"
            SELECT id, name, description, source, category, priority, is_enabled, skill_path, created_at, updated_at
            FROM slash_commands
            ORDER BY priority ASC, name ASC
            "#,
        )
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let commands = stmt
        .query_map([], |row| {
            Ok(SlashCommandRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
                source: row.get(3)?,
                category: row.get(4)?,
                priority: row.get(5)?,
                is_enabled: row.get(6)?,
                skill_path: row.get(7)?,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })
        .map_err(|e| format!("Failed to query commands: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to collect commands: {}", e))?;

    Ok(commands)
}

/// Upsert multiple commands (batch insert/update)
/// Used when SDK emits commandsDiscovered event
#[tauri::command]
pub fn upsert_commands(
    db: State<'_, DbState>,
    commands: Vec<UpsertCommandInput>,
) -> Result<Vec<SlashCommandRecord>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    for cmd in &commands {
        // Skip builtin commands - they're seeded by migration and shouldn't be overwritten
        if cmd.source == "builtin" {
            continue;
        }

        let category = cmd.category.as_deref().unwrap_or("custom");
        let priority = cmd.priority.unwrap_or(100);

        conn.execute(
            r#"
            INSERT INTO slash_commands (name, description, source, category, priority, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
            ON CONFLICT(name) DO UPDATE SET
                description = COALESCE(excluded.description, slash_commands.description),
                updated_at = datetime('now')
            WHERE slash_commands.source != 'builtin'
            "#,
            rusqlite::params![
                &cmd.name,
                &cmd.description,
                &cmd.source,
                category,
                priority,
                &now
            ],
        )
        .map_err(|e| format!("Failed to upsert command {}: {}", cmd.name, e))?;
    }

    // Return all enabled commands after upsert
    drop(conn); // Release lock before calling get_enabled_commands
    get_enabled_commands(db)
}

/// Toggle command visibility (enable/disable)
#[tauri::command]
pub fn toggle_command(db: State<'_, DbState>, id: i64, is_enabled: bool) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    conn.execute(
        r#"
        UPDATE slash_commands
        SET is_enabled = ?1, updated_at = datetime('now')
        WHERE id = ?2
        "#,
        rusqlite::params![is_enabled, id],
    )
    .map_err(|e| format!("Failed to toggle command: {}", e))?;

    Ok(())
}

/// Update command metadata (description, category, priority)
#[tauri::command]
pub fn update_command(
    db: State<'_, DbState>,
    id: i64,
    description: Option<String>,
    category: Option<String>,
    priority: Option<i64>,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Build dynamic update query based on provided fields
    let mut updates = vec!["updated_at = datetime('now')"];
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = vec![];

    if let Some(ref desc) = description {
        updates.push("description = ?");
        params.push(Box::new(desc.clone()));
    }
    if let Some(ref cat) = category {
        updates.push("category = ?");
        params.push(Box::new(cat.clone()));
    }
    if let Some(prio) = priority {
        updates.push("priority = ?");
        params.push(Box::new(prio));
    }

    params.push(Box::new(id));

    let sql = format!(
        "UPDATE slash_commands SET {} WHERE id = ?",
        updates.join(", ")
    );

    conn.execute(&sql, rusqlite::params_from_iter(params.iter().map(|p| p.as_ref())))
        .map_err(|e| format!("Failed to update command: {}", e))?;

    Ok(())
}

/// Delete a command by ID.
/// Used by the purge-stale-commands logic to clean up SDK-discovered entries.
#[tauri::command]
pub fn delete_command(db: State<'_, DbState>, id: i64) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let affected = conn
        .execute(
            r#"
            DELETE FROM slash_commands
            WHERE id = ?1
            "#,
            rusqlite::params![id],
        )
        .map_err(|e| format!("Failed to delete command: {}", e))?;

    if affected == 0 {
        return Err("Command not found".to_string());
    }

    Ok(())
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_slash_command_record_serializes_to_camel_case() {
        let record = SlashCommandRecord {
            id: 1,
            name: "/clear".to_string(),
            description: Some("Clear conversation history".to_string()),
            source: "builtin".to_string(),
            category: "conversation".to_string(),
            priority: 10,
            is_enabled: true,
            skill_path: None,
            created_at: "2026-02-04T10:00:00Z".to_string(),
            updated_at: "2026-02-04T10:00:00Z".to_string(),
        };

        let json = serde_json::to_string(&record).unwrap();

        assert!(json.contains("\"isEnabled\""), "expected camelCase isEnabled");
        assert!(json.contains("\"skillPath\""), "expected camelCase skillPath");
        assert!(json.contains("\"createdAt\""), "expected camelCase createdAt");
        assert!(json.contains("\"updatedAt\""), "expected camelCase updatedAt");
    }

    #[test]
    fn test_upsert_command_input_deserializes_from_camel_case() {
        let json = r#"{"name":"/test","description":"Test command","source":"custom","category":"testing","priority":50}"#;
        let input: UpsertCommandInput = serde_json::from_str(json).unwrap();

        assert_eq!(input.name, "/test");
        assert_eq!(input.description, Some("Test command".to_string()));
        assert_eq!(input.source, "custom");
        assert_eq!(input.category, Some("testing".to_string()));
        assert_eq!(input.priority, Some(50));
    }

    #[test]
    fn test_upsert_command_input_handles_optional_fields() {
        let json = r#"{"name":"/minimal","source":"sdk"}"#;
        let input: UpsertCommandInput = serde_json::from_str(json).unwrap();

        assert_eq!(input.name, "/minimal");
        assert_eq!(input.source, "sdk");
        assert!(input.description.is_none());
        assert!(input.category.is_none());
        assert!(input.priority.is_none());
    }
}
