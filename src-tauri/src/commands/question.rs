//! Question Commands
//!
//! Tauri IPC commands for user question responses.
//! Part of AskUserQuestion feature.
//!
//! Commands:
//! - respond_to_question: Send user's answer to sidecar

use crate::sidecar::SidecarCommand;
use crate::state::AppState;
use std::collections::HashMap;
use tauri::State;

/// Send question response to sidecar
///
/// Called by frontend after user answers questions.
/// Sends the responses to the sidecar to resume SDK execution.
///
/// # Arguments
/// * `conversation_id` - The conversation context
/// * `request_id` - Unique ID from the questionRequest event
/// * `answers` - Map of question text -> selected label(s)
///              Multi-select: "Label1, Label2" (comma-joined)
#[tauri::command]
pub async fn respond_to_question(
    app_state: State<'_, AppState>,
    conversation_id: String,
    request_id: String,
    answers: HashMap<String, String>,
) -> Result<(), String> {
    eprintln!(
        "[question] Sending question response: conversation={}, request={}, answers={}",
        conversation_id, request_id, answers.len()
    );

    // Build the command (SDK expects { answers: { questionText: label } })
    let command = SidecarCommand::QuestionResponse {
        request_id,
        answers,
    };

    // Send to the conversation's sidecar
    app_state
        .sidecar_registry
        .send_command(&conversation_id, command)
        .await
        .map_err(|e| format!("Failed to send question response: {}", e))?;

    Ok(())
}
