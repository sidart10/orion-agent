//! Task CRUD Tauri commands
//!
//! Thin wrappers around sidecar::registry::task_invoke handlers,
//! exposed as #[tauri::command] for frontend IPC.

use serde::Deserialize;
use serde_json::json;
use tauri::{Emitter, State, Window};

use crate::sidecar::registry::task_invoke;
use crate::sidecar::SidecarCommand;
use crate::state::AppState;

/// Create a new task.
///
/// `title` and `entity_path` are required. All other fields are optional.
#[tauri::command]
pub async fn create_task(
    window: Window,
    title: String,
    entity_path: String,
    project_id: Option<String>,
    priority: Option<i64>,
    status: Option<String>,
    due_date: Option<String>,
    notes: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut args = json!({
        "title": title,
        "entityPath": entity_path,
    });

    if let Some(pid) = project_id {
        args["projectId"] = json!(pid);
    }
    if let Some(p) = priority {
        args["priority"] = json!(p);
    }
    if let Some(s) = status {
        args["status"] = json!(s);
    }
    if let Some(d) = due_date {
        args["dueDate"] = json!(d);
    }
    if let Some(n) = notes {
        args["notes"] = json!(n);
    }

    let result = task_invoke::handle_task_create(&args)?;

    // Extract the generated task ID from the result
    let task_id = result.get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown");

    let _ = window.emit("orion://task/changed", json!({
        "action": "created",
        "taskId": task_id,
    }));

    Ok(result)
}

/// Update fields on an existing task.
///
/// `task_id` is required. `updates` is a JSON object of fields to change.
#[tauri::command]
pub async fn update_task(
    window: Window,
    task_id: String,
    updates: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let mut args = updates.clone();
    if let Some(obj) = args.as_object_mut() {
        obj.insert("taskId".into(), json!(task_id));
    } else {
        return Err("updates must be a JSON object".into());
    }

    let result = task_invoke::handle_task_update(&args)?;

    let _ = window.emit("orion://task/changed", json!({
        "action": "updated",
        "taskId": task_id,
    }));

    Ok(result)
}

/// Mark a task as done.
#[tauri::command]
pub async fn complete_task(
    window: Window,
    task_id: String,
    completed_by: Option<String>,
) -> Result<serde_json::Value, String> {
    let args = json!({
        "taskId": task_id,
        "completedBy": completed_by.unwrap_or_else(|| "user".into()),
    });

    let result = task_invoke::handle_task_complete(&args)?;

    let _ = window.emit("orion://task/changed", json!({
        "action": "completed",
        "taskId": task_id,
    }));

    Ok(result)
}

/// Delete a task row from para_tasks (tasks are SQLite-only) and prune its memory_edges.
#[tauri::command]
pub async fn delete_task(
    window: Window,
    task_id: String,
) -> Result<serde_json::Value, String> {
    let args = json!({
        "taskId": task_id,
    });

    let result = task_invoke::handle_task_delete(&args)?;

    let _ = window.emit("orion://task/changed", json!({
        "action": "deleted",
        "taskId": task_id,
    }));

    Ok(result)
}

/// Phase 4: Generate a task execution prompt via LLM.
///
/// Sends a `generateTaskPrompt` command to the sidecar and waits for
/// a `taskPromptGenerated` response. Returns the generated prompt string.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskPromptGeneratedResponse {
    #[serde(rename = "type")]
    #[allow(dead_code)]
    event_type: String,
    #[allow(dead_code)]
    id: String,
    prompt: String,
}

#[tauri::command]
pub async fn generate_task_prompt(
    app_state: State<'_, AppState>,
    task: serde_json::Value,
    claude_md: Option<String>,
) -> Result<String, String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cid = app_state
        .sidecar_registry
        .get_idle_chat_sidecar_id()
        .await
        .unwrap_or_else(|| "__task__".to_string());

    // Clone task before moving into command — fallback needs it on timeout
    let task_ref = task.clone();
    let cmd = SidecarCommand::GenerateTaskPrompt {
        id: rid.clone(),
        task,
        claude_md,
    };

    let resp = app_state
        .sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, std::time::Duration::from_secs(45))
        .await;

    match resp {
        Ok(v) => {
            let r: TaskPromptGeneratedResponse =
                serde_json::from_value(v).map_err(|e| e.to_string())?;
            Ok(r.prompt)
        }
        Err(e) => {
            // Fallback: build a template prompt from task fields so the user
            // isn't blocked by sidecar cold-start or LLM timeouts
            eprintln!("[task] Prompt generation failed ({}), using template fallback", e);
            let title = task_ref.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled task");
            let mut prompt = format!("Complete the following task: {}", title);
            if let Some(notes) = task_ref.get("notes").and_then(|v| v.as_str()) {
                if !notes.is_empty() {
                    prompt.push_str(&format!("\n\nNotes: {}", notes));
                }
            }
            if let Some(url) = task_ref.get("url").and_then(|v| v.as_str()) {
                if !url.is_empty() {
                    prompt.push_str(&format!("\n\nReference: {}", url));
                }
            }
            if let Some(project) = task_ref.get("projectName").and_then(|v| v.as_str()) {
                if !project.is_empty() {
                    prompt.push_str(&format!("\n\nProject context: {}", project));
                }
            }
            Ok(prompt)
        }
    }
}
