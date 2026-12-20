//! Canvas Bridge Tool-Call Command (P7c-3 / IMPL-019c)
//!
//! The Tauri end of the OrionBridge `tools.invoke` round-trip. The bridge runs
//! in the React renderer; the `canUseTool` permission factory runs in the
//! Node.js sidecar. This thin command forwards a `canvasBridgeToolCall` over the
//! per-conversation sidecar IPC channel and awaits the matching
//! `canvasBridgeToolResult` by request id.
//!
//! CRITICAL ARCHITECTURE (FIND-001 + Codex bug #4152 lesson):
//!   The sidecar resolves the active query's bound canUseTool by
//!   `conversation_id` and gates the tool call through THAT exact function — the
//!   SAME one the SDK query uses, never a parallel permission path. This command
//!   carries `conversation_id` so the request routes to the conversation's own
//!   sidecar (where the bound reference was registered by `query/handler.mjs`).
//!
//! Round-trip latency budget: <50ms p95 (Renderer -> Tauri invoke -> sidecar
//! JSON IPC -> canUseTool decision -> response back). The timeout below is the
//! HARD ceiling (the bound canUseTool may prompt the user, so it is generous);
//! the p95 budget applies to the auto-approved / cached-decision path.
//!
//! camelCase IPC fields per `docs/architecture/sdk-ipc-naming-convention.md`.

use serde::Deserialize;
use tauri::State;

use crate::sidecar::SidecarCommand;
use crate::state::AppState;

/// The `canvasBridgeToolResult` response variant, decoded from the sidecar.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum CanvasBridgeResponse {
    CanvasBridgeToolResult {
        #[allow(dead_code)]
        id: String,
        #[serde(default)]
        ok: bool,
        #[serde(default)]
        result: Option<serde_json::Value>,
        #[serde(default)]
        code: Option<String>,
        #[serde(default)]
        message: Option<String>,
    },
}

/// Forward an OrionBridge `tools.invoke` to the active query's bound canUseTool.
///
/// Routes to the sidecar bound to `conversation_id`, where `query/handler.mjs`
/// registered the bound canUseTool under that key. On allow, returns the result
/// payload. On deny / lookup-miss, returns `Err` with the explicit message — a
/// lookup-miss is NEVER a silent default-allow (the Codex #4152 mitigation).
#[tauri::command]
pub async fn canvas_bridge_tool_call(
    app_state: State<'_, AppState>,
    tool: String,
    args: serde_json::Value,
    session_id: String,
    conversation_id: String,
) -> Result<serde_json::Value, String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cmd = SidecarCommand::CanvasBridgeToolCall {
        id: rid.clone(),
        tool,
        args,
        session_id,
        conversation_id: conversation_id.clone(),
    };

    let response = app_state
        .sidecar_registry
        .send_command_with_response(
            &conversation_id,
            cmd,
            &rid,
            // Generous ceiling: the bound canUseTool may prompt the user. The
            // <50ms p95 budget applies to the auto-approved path, not this cap.
            std::time::Duration::from_secs(300),
        )
        .await
        .map_err(|e| format!("canvas bridge tool call failed: {}", e))?;

    match serde_json::from_value::<CanvasBridgeResponse>(response).map_err(|e| e.to_string())? {
        CanvasBridgeResponse::CanvasBridgeToolResult {
            ok,
            result,
            code,
            message,
            ..
        } => {
            if ok {
                Ok(result.unwrap_or(serde_json::Value::Null))
            } else {
                let code = code.unwrap_or_else(|| "internal".to_string());
                let message = message.unwrap_or_else(|| "tool call failed".to_string());
                Err(format!("[{}] {}", code, message))
            }
        }
    }
}
