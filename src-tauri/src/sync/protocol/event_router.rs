//! EventRouter: SidecarEvent → RawRecord wire format converter.
//!
//! Stateful router that converts a stream of SidecarEvents into RawRecord JSON
//! envelopes for the mobile app. Handles UUID generation, turn-based buffering,
//! tool_id-to-parentUuid tracking, and partial-event filtering.

use std::collections::HashMap;
use serde_json::{json, Value};

use crate::sidecar::events::SidecarEvent;
use super::raw_record;

/// Converts SidecarEvent stream into RawRecord JSON envelopes.
pub struct EventRouter {
    conversation_id: String,
    turn_counter: u32,
    buffer: Vec<Value>,
    tool_id_to_turn_uuid: HashMap<String, String>,
}

impl EventRouter {
    pub fn new(conversation_id: &str) -> Self {
        Self {
            conversation_id: conversation_id.to_string(),
            turn_counter: 1,
            buffer: Vec::new(),
            tool_id_to_turn_uuid: HashMap::new(),
        }
    }

    /// Process a single SidecarEvent, returning 0..N RawRecord Values.
    ///
    /// Returns:
    /// - Empty vec for ignored events (partials, Complete, UsageUpdate, etc.)
    /// - 1 item for most events (buffered, flushed on explicit flush())
    /// - 2 items for ToolComplete (flushes buffer as assistant msg + emits tool_result)
    pub fn process(&mut self, event: &SidecarEvent) -> Vec<Value> {
        match event {
            // 0. Unknown future event tag -> nothing to record
            SidecarEvent::Unknown => vec![],

            // 1. Partial text -> ignore
            SidecarEvent::Text { is_partial: true, .. } => vec![],

            // 2. Partial thinking -> ignore
            SidecarEvent::Thinking { is_partial: true, .. } => vec![],

            // 3. Final text -> buffer
            SidecarEvent::Text { content, is_partial: false, .. } => {
                self.buffer.push(raw_record::text_block(content));
                vec![]
            }

            // 4. Final thinking -> buffer
            SidecarEvent::Thinking { content, is_partial: false, .. } => {
                self.buffer.push(raw_record::thinking_block(content));
                vec![]
            }

            // 5. ToolStart -> buffer tool_use block, register tool_id
            SidecarEvent::ToolStart { tool_id, name, input, .. } => {
                self.buffer.push(raw_record::tool_use_block(tool_id, name, input));
                self.tool_id_to_turn_uuid.insert(tool_id.clone(), self.current_uuid());
                vec![]
            }

            // 6. ToolComplete -> flush buffer (if any) + emit tool_result
            SidecarEvent::ToolComplete { tool_id, result, is_error, .. } => {
                let mut records = Vec::new();

                // First: flush any buffered blocks as an assistant message
                if let Some(assistant_record) = self.flush() {
                    records.push(assistant_record);
                }

                // Build tool_result at the current turn UUID, then advance
                let result_uuid = self.current_uuid();
                let parent_uuid = self.tool_id_to_turn_uuid.get(tool_id).cloned();

                let record = match &parent_uuid {
                    Some(parent) => raw_record::tool_result_message(
                        &result_uuid,
                        Some(parent),
                        tool_id,
                        result,
                        *is_error,
                    ),
                    None => raw_record::tool_result_message(
                        &result_uuid,
                        None,
                        tool_id,
                        result,
                        *is_error,
                    ),
                };

                records.push(record);
                // Advance turn counter past this tool_result
                self.next_turn();
                records
            }

            // 7. Error -> flush pending text, then emit error immediately
            SidecarEvent::Error { message, .. } => {
                let mut records = Vec::new();
                // 1. Flush any pending text so it appears BEFORE the error
                if let Some(assistant_record) = self.flush() {
                    records.push(assistant_record);
                }
                // 2. Buffer the error text, then flush it too (emit immediately)
                self.buffer.push(raw_record::text_block(&format!("[Error] {}", message)));
                if let Some(error_record) = self.flush() {
                    records.push(error_record);
                }
                records
            }

            // 8. ToolStarting -> ignore (no input yet, not a valid tool_use)
            SidecarEvent::ToolStarting { .. } => vec![],

            // 9. Control signals — no RawRecord output
            SidecarEvent::Complete { .. } => vec![],
            SidecarEvent::UsageUpdate { .. } => vec![],
            SidecarEvent::Cancelled { .. } => vec![],

            // 10. Permission flow — handled via agentState, not message stream
            SidecarEvent::PermissionRequest { .. } => vec![],
            SidecarEvent::PermissionPrepared { .. } => vec![],
            SidecarEvent::AccessPolicyDiagnostics { .. } => vec![],

            // 11. Subagent events — ignored for now (no ToolStart registers their tool_id,
            //     so SubagentComplete can't link parentUuid). Revisit when mobile UI
            //     needs to display subagent activity. (Open decision #4)
            SidecarEvent::SubagentStart { .. } => vec![],
            SidecarEvent::SubagentComplete { .. } => vec![],

            // 12. Internal/desktop-only events — never forwarded to mobile
            // IMPL-031: ToolInputDelta is a partial canvas tool-input stream —
            // desktop-only (drives the live HTML preview). Like the other
            // partial-stream events, it is never mirrored to mobile.
            SidecarEvent::ToolInputDelta { .. }
            | SidecarEvent::HookError { .. }
            | SidecarEvent::ParaSync { .. }
            | SidecarEvent::CommandsDiscovered { .. }
            | SidecarEvent::PluginSkillsDiscovered { .. }
            | SidecarEvent::CompactBoundary { .. }
            | SidecarEvent::Compacting { .. }
            | SidecarEvent::UserMessageTracked { .. }
            | SidecarEvent::RewindResult { .. }
            | SidecarEvent::QuestionRequest { .. }
            | SidecarEvent::ProjectContextChange { .. }
            | SidecarEvent::InvokeMemoryRequest { .. }
            | SidecarEvent::ContextTokens { .. }
            | SidecarEvent::ToolProgress { .. }
            | SidecarEvent::Hello { .. }
            | SidecarEvent::Ready { .. }
            | SidecarEvent::FeedbackCreated { .. }
            | SidecarEvent::FeedbackError { .. }
            | SidecarEvent::PluginResult { .. }
            | SidecarEvent::McpOAuthFlowStarted { .. }
            | SidecarEvent::McpOAuthDisconnected { .. }
            | SidecarEvent::McpOAuthReset { .. }
            | SidecarEvent::McpOAuthSuccess { .. }
            | SidecarEvent::McpOAuthError { .. }
            | SidecarEvent::McpOAuthLaunchBrowser { .. }
            | SidecarEvent::McpOAuthRedirect { .. }
            | SidecarEvent::McpOAuthStatusList { .. }
            | SidecarEvent::McpOAuthStatus { .. }
            // VAL-003: Codex OAuth — desktop-only (browser-opened / window-broadcast
            // by registry routing); not part of the mobile message stream.
            | SidecarEvent::CodexOAuthLaunchBrowser { .. }
            | SidecarEvent::CodexOAuthProgress { .. }
            | SidecarEvent::CodexOAuthComplete { .. }
            | SidecarEvent::CodexOAuthError { .. }
            | SidecarEvent::CodexOAuthDisconnected { .. }
            | SidecarEvent::AnthropicOAuthLaunchBrowser { .. }
            | SidecarEvent::AnthropicOAuthProgress { .. }
            | SidecarEvent::AnthropicOAuthComplete { .. }
            | SidecarEvent::AnthropicOAuthError { .. }
            | SidecarEvent::AnthropicOAuthDisconnected { .. }
            // P5.2 (G8): desktop-only — seeded + broadcast by registry
            // routing; not part of the mobile message stream.
            | SidecarEvent::McpToolsDiscovered { .. }
            | SidecarEvent::McpServerToolsList { .. }
            | SidecarEvent::TitleGenerated { .. }
            | SidecarEvent::TaskPromptGenerated { .. }
            // IMPL-019c: OrionBridge tools.invoke result — desktop-only (routed
            // by registry routing to the awaiting command). Not part of the
            // mobile message stream.
            | SidecarEvent::CanvasBridgeToolResult { .. }
            | SidecarEvent::TaskStarted { .. }
            | SidecarEvent::TaskProgress { .. }
            | SidecarEvent::AgentsDiscovered { .. }
            | SidecarEvent::RateLimited { .. }
            | SidecarEvent::BalanceWarning { .. }
            | SidecarEvent::TaskDataChanged { .. }
            | SidecarEvent::OrionFlowUpdate { .. }
            | SidecarEvent::OrionQueueUpdate { .. }
            | SidecarEvent::OrionLoopUpdate { .. }
            // F-003 IMPL-006: legacy `CcwCliOutput` deleted; CLI output
            // arrives as `OrionCliOutput` (already covered below in the
            // F-003 IR Event Layer block).
            | SidecarEvent::DelegationComplete { .. }
            | SidecarEvent::TaskPipelineUpdate { .. }
            | SidecarEvent::ParaTaskProgress { .. }
            | SidecarEvent::QueueUpdate { .. }
            | SidecarEvent::Pong
            | SidecarEvent::Telemetry { .. }
            | SidecarEvent::ContextSummaryUpdated { .. }
            | SidecarEvent::Notification { .. }
            | SidecarEvent::TaskNotification { .. }
            | SidecarEvent::ModelChange { .. }
            // Stage D (PLAN-agent-picker-selection-fix): agent-bind feedback
            // is a desktop-only UI affordance (toast + pill provenance), not
            // part of the mobile sync message stream.
            | SidecarEvent::AgentBindResult { .. }
            // IMPL-007: Active-session registry broadcast — desktop-only
            // (Command Center rail). Not part of the mobile message stream.
            | SidecarEvent::SessionBroadcast { .. }
            // IMPL-4: CronRunEvent is desktop-only (Run History UI). Cron
            // runs are not replayed to mobile. Never reached via the mobile
            // sync path, but must be covered for exhaustive matching.
            | SidecarEvent::CronRunEvent { .. }
            // IMPL-002 (WFS-multica-backend-port): Task-run events are
            // desktop-only broadcasts to all windows (not part of the
            // mobile sync message stream). Covered for exhaustive match.
            | SidecarEvent::TaskRunCreated { .. }
            | SidecarEvent::TaskRunStatusChanged { .. }
            | SidecarEvent::TaskRunMessageAppended { .. }
            // Internal autopilot control acknowledgments are consumed by the
            // desktop registry and never enter the mobile transcript stream.
            | SidecarEvent::AutopilotFired { .. }
            | SidecarEvent::AutopilotProposalAccepted { .. }
            | SidecarEvent::AutopilotProposalDismissed { .. }
            // IMPL-012 (WFS-agent-folder-unification): AgentsReloaded is a
            // desktop-only broadcast to refresh agent picker UIs. Not part
            // of the mobile sync message stream.
            | SidecarEvent::AgentsReloaded { .. }
            // arch-001 fix: AgentMigrationComplete is also desktop-only.
            | SidecarEvent::AgentMigrationComplete { .. }
            // VAL-031: ByokCredentialFailure is a desktop-only broadcast that
            // drives the in-app fallback banner. Not part of the mobile sync
            // message stream.
            | SidecarEvent::ByokCredentialFailure { .. }
            // F-003 IR Event Layer (IMPL-004): typed CLI output variants
            // are desktop-only — they drive the desktop activity-feed
            // CLI lane. Not part of the mobile sync message stream.
            // (Mobile receives transcripts via Text/Thinking/ToolStart/
            // ToolComplete; CLI activity is not mirrored on mobile yet.)
            | SidecarEvent::OrionAgentMessage { .. }
            | SidecarEvent::OrionThought { .. }
            | SidecarEvent::OrionToolCall { .. }
            | SidecarEvent::OrionToolResult { .. }
            | SidecarEvent::OrionProgress { .. }
            | SidecarEvent::OrionMetadata { .. }
            | SidecarEvent::OrionStdout { .. }
            | SidecarEvent::OrionCliOutput { .. }
            // Internal id-correlated control responses; never forwarded to mobile.
            | SidecarEvent::SessionLineagePrepared { .. }
            | SidecarEvent::PiProjectSwitchArchived { .. } => vec![],
        }
    }

    /// Force-emit any buffered content blocks as a single assistant RawRecord.
    /// Returns None if buffer is empty.
    pub fn flush(&mut self) -> Option<Value> {
        if self.buffer.is_empty() {
            return None;
        }

        let uuid = self.current_uuid();
        let blocks: Vec<Value> = self.buffer.drain(..).collect();
        let record = raw_record::assistant_message(&uuid, blocks);
        self.next_turn();
        Some(record)
    }

    /// Current turn's UUID (format: orion-{conversation_id}-{turn_counter}).
    fn current_uuid(&self) -> String {
        format!("orion-{}-{}", self.conversation_id, self.turn_counter)
    }

    /// Advance to next turn, returning the new UUID.
    fn next_turn(&mut self) -> String {
        self.turn_counter += 1;
        self.current_uuid()
    }
}

/// Build an AgentState object for the permission flow.
///
/// Both maps are keyed by permission ID strings.
pub fn build_agent_state(
    requests: Option<&HashMap<String, PermissionRequest>>,
    completed: Option<&HashMap<String, CompletedRequest>>,
) -> Value {
    let mut state = json!({});

    if let Some(reqs) = requests {
        let mut map = json!({});
        for (id, req) in reqs {
            map[id] = json!({
                "tool": req.tool,
                "arguments": req.arguments,
                "createdAt": req.created_at
            });
        }
        state["requests"] = map;
    }

    if let Some(comps) = completed {
        let mut map = json!({});
        for (id, comp) in comps {
            map[id] = json!({
                "tool": comp.tool,
                "arguments": comp.arguments,
                "createdAt": comp.created_at,
                "completedAt": comp.completed_at,
                "status": comp.status,
                "decision": comp.decision,
                "reason": comp.reason,
                "mode": comp.mode,
                "allowedTools": comp.allowed_tools,
            });
        }
        state["completedRequests"] = map;
    }

    state
}

/// A pending permission request (maps to agentState.requests[id]).
#[derive(Debug, Clone)]
pub struct PermissionRequest {
    pub tool: String,
    pub arguments: Value,
    pub created_at: Option<u64>,
}

/// A resolved permission request (maps to agentState.completedRequests[id]).
#[derive(Debug, Clone)]
pub struct CompletedRequest {
    pub tool: String,
    pub arguments: Value,
    pub created_at: Option<u64>,
    pub completed_at: Option<u64>,
    pub status: String,
    pub decision: Option<String>,
    pub reason: Option<String>,
    pub mode: Option<String>,
    pub allowed_tools: Option<Vec<String>>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // =========================================================================
    // Helper: build SidecarEvent variants for tests
    // =========================================================================

    fn text_event(id: &str, content: &str, is_partial: bool) -> SidecarEvent {
        SidecarEvent::Text {
            id: id.to_string(),
            content: content.to_string(),
            is_partial,
            parent_tool_use_id: None,
        }
    }

    fn thinking_event(id: &str, content: &str, is_partial: bool) -> SidecarEvent {
        SidecarEvent::Thinking {
            id: id.to_string(),
            content: content.to_string(),
            is_partial,
            parent_tool_use_id: None,
        }
    }

    fn tool_start_event(id: &str, tool_id: &str, name: &str, input: Value) -> SidecarEvent {
        SidecarEvent::ToolStart {
            id: id.to_string(),
            tool_id: tool_id.to_string(),
            name: name.to_string(),
            input,
            parent_tool_use_id: None,
        }
    }

    fn tool_complete_event(id: &str, tool_id: &str, result: Value, is_error: bool) -> SidecarEvent {
        SidecarEvent::ToolComplete {
            id: id.to_string(),
            tool_id: tool_id.to_string(),
            result,
            is_error,
            parent_tool_use_id: None,
        }
    }

    fn error_event(id: &str, code: &str, message: &str) -> SidecarEvent {
        SidecarEvent::Error {
            id: id.to_string(),
            code: code.to_string(),
            message: message.to_string(),
            recoverable: true,
            // ISS-20260424-001 (Tier 1): upstream fields are None on the
            // legacy Claude error path covered by this test helper.
            upstream_error_message: None,
            upstream_error_code: None,
            provider: None,
            model: None,
            diagnostic: None,
        }
    }

    fn complete_event(id: &str) -> SidecarEvent {
        SidecarEvent::Complete {
            id: id.to_string(),
            session_id: "sess-1".to_string(),
            cost_usd: 0.05,
            token_count: 1000,
            duration_ms: 5000,
            trace_id: None,
            input_tokens: Some(500),
            output_tokens: Some(500),
            cache_creation_tokens: None,
            cache_read_tokens: None,
            stop_reason: Some("end_turn".to_string()),
            model: None,
            system_prompt_tokens_estimate: None,
            context_window: None,
            runtime_session_id: None,
            runtime_kind: None,
            legacy_sdk_session_id: None,
        }
    }

    fn tool_starting_event(id: &str, tool_id: &str, name: &str) -> SidecarEvent {
        SidecarEvent::ToolStarting {
            id: id.to_string(),
            tool_id: tool_id.to_string(),
            name: name.to_string(),
            parent_tool_use_id: None,
        }
    }

    fn usage_update_event(id: &str) -> SidecarEvent {
        SidecarEvent::UsageUpdate {
            id: id.to_string(),
            output_tokens: 500,
        }
    }

    fn cancelled_event(id: &str) -> SidecarEvent {
        SidecarEvent::Cancelled {
            id: id.to_string(),
        }
    }

    fn permission_request_event(id: &str, tool_name: &str, input: Value) -> SidecarEvent {
        SidecarEvent::PermissionRequest {
            id: id.to_string(),
            request_id: format!("perm-{}", id),
            tool_id: None,
            tool_name: tool_name.to_string(),
            tool_key: None,
            server_name: None,
            project_path: None,
            access_mode: None,
            input,
            danger_level: "high".to_string(),
            danger_patterns: vec![],
            conversation_id: Some("conv-1".to_string()),
            resource_obligations: None,
        }
    }

    fn subagent_start_event(id: &str, tool_id: &str, agent_type: &str) -> SidecarEvent {
        SidecarEvent::SubagentStart {
            id: id.to_string(),
            tool_id: tool_id.to_string(),
            agent_type: agent_type.to_string(),
            description: "test subagent".to_string(),
            is_background: false,
        }
    }

    fn subagent_complete_event(id: &str, tool_id: &str, result: Value, is_error: bool) -> SidecarEvent {
        SidecarEvent::SubagentComplete {
            id: id.to_string(),
            tool_id: tool_id.to_string(),
            agent_id: None,
            session_id: None,
            result,
            is_error,
            duration_ms: Some(1000),
            cancelled: false,
        }
    }

    // =========================================================================
    // Group 1: Construction and UUID Generation
    // =========================================================================

    #[test]
    fn g1_1_new_router_starts_at_turn_1() {
        let router = EventRouter::new("conv-abc");
        assert_eq!(router.current_uuid(), "orion-conv-abc-1");
    }

    #[test]
    fn g1_2_uuid_increments_on_next_turn() {
        let mut router = EventRouter::new("conv-abc");
        router.next_turn();
        assert_eq!(router.current_uuid(), "orion-conv-abc-2");
        router.next_turn();
        assert_eq!(router.current_uuid(), "orion-conv-abc-3");
    }

    #[test]
    fn g1_3_conversation_id_with_special_chars() {
        let router = EventRouter::new("sess-123-abc");
        assert_eq!(router.current_uuid(), "orion-sess-123-abc-1");
    }

    #[test]
    fn g1_4_empty_conversation_id() {
        let router = EventRouter::new("");
        assert_eq!(router.current_uuid(), "orion--1");
    }

    #[test]
    fn g1_5_uuid_format_in_wire_output() {
        let mut router = EventRouter::new("conv-1");
        router.process(&text_event("1", "Hello", false));
        let record = router.flush().expect("should have buffered content");
        let uuid = record["content"]["data"]["uuid"].as_str().unwrap();
        assert!(
            uuid.starts_with("orion-") && uuid.contains("conv-1"),
            "UUID should match orion-{{conv}}-{{N}} format, got: {}",
            uuid
        );
    }

    // =========================================================================
    // Group 2: Single Event to RawRecord
    // =========================================================================

    #[test]
    fn g2_1_text_event_produces_assistant_message() {
        let mut router = EventRouter::new("conv-1");
        router.process(&text_event("1", "Hello world", false));
        let record = router.flush().unwrap();

        assert_eq!(record["role"], "agent");
        assert_eq!(record["content"]["type"], "output");
        assert_eq!(record["content"]["data"]["type"], "assistant");
        assert_eq!(record["content"]["data"]["message"]["role"], "assistant");
        assert!(record["content"]["data"]["message"]["model"].is_string());

        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0]["type"], "text");
        assert_eq!(blocks[0]["text"], "Hello world");
    }

    #[test]
    fn g2_2_thinking_event_produces_thinking_block() {
        let mut router = EventRouter::new("conv-1");
        router.process(&thinking_event("1", "Let me consider...", false));
        let record = router.flush().unwrap();

        assert_eq!(record["content"]["data"]["type"], "assistant");
        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks[0]["type"], "thinking");
        assert_eq!(blocks[0]["thinking"], "Let me consider...");
    }

    #[test]
    fn g2_3_tool_start_produces_tool_use_block() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_start_event(
            "1",
            "toolu_abc",
            "Read",
            json!({"file_path": "/etc/hosts"}),
        ));
        let record = router.flush().unwrap();

        assert_eq!(record["content"]["data"]["type"], "assistant");
        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks[0]["type"], "tool_use");
        assert_eq!(blocks[0]["id"], "toolu_abc");
        assert_eq!(blocks[0]["name"], "Read");
        assert_eq!(blocks[0]["input"]["file_path"], "/etc/hosts");
    }

    #[test]
    fn g2_4_tool_complete_produces_user_message() {
        let mut router = EventRouter::new("conv-1");
        // Must register tool_id first
        router.process(&tool_start_event("1", "toolu_abc", "Read", json!({"file_path": "/etc/hosts"})));
        router.flush(); // emit assistant message

        let results = router.process(&tool_complete_event("2", "toolu_abc", json!("file contents"), false));
        assert!(!results.is_empty(), "ToolComplete should produce a RawRecord");

        let record = results.last().unwrap();
        assert_eq!(record["content"]["data"]["type"], "user");
        assert_eq!(record["content"]["data"]["message"]["role"], "user");

        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks[0]["type"], "tool_result");
        assert_eq!(blocks[0]["tool_use_id"], "toolu_abc");
        // Tiger #5: content MUST be string, not array
        assert!(blocks[0]["content"].is_string(), "tool_result content must be a string");
    }

    #[test]
    fn g2_5_tool_complete_links_parent_uuid() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_start_event("1", "toolu_abc", "Read", json!({})));
        let assistant_record = router.flush().unwrap();
        let assistant_uuid = assistant_record["content"]["data"]["uuid"].as_str().unwrap().to_string();

        let results = router.process(&tool_complete_event("2", "toolu_abc", json!("result"), false));
        let tool_record = results.last().unwrap();
        assert_eq!(
            tool_record["content"]["data"]["parentUuid"].as_str().unwrap(),
            assistant_uuid,
            "tool_result parentUuid must match the assistant message UUID"
        );
    }

    #[test]
    fn g2_6_error_event_produces_error_text() {
        let mut router = EventRouter::new("conv-1");
        // Fix 2.5: Error events now flush immediately (not deferred)
        let results = router.process(&error_event("1", "rate_limit", "API rate limit exceeded"));
        assert!(!results.is_empty(), "Error should produce immediate records");
        let record = &results[0];

        assert_eq!(record["content"]["data"]["type"], "assistant");
        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks[0]["type"], "text");
        assert_eq!(blocks[0]["text"], "[Error] API rate limit exceeded");
        // Buffer should be empty after immediate flush
        assert!(router.flush().is_none(), "Buffer should be empty after error flush");
    }

    #[test]
    fn g2_7_complete_event_produces_nothing() {
        let mut router = EventRouter::new("conv-1");
        let results = router.process(&complete_event("1"));
        assert!(results.is_empty(), "Complete should produce no RawRecords");
        assert!(router.flush().is_none(), "Buffer should be empty after Complete");
    }

    // =========================================================================
    // Group 3: Partial Event Filtering
    // =========================================================================

    #[test]
    fn g3_1_partial_text_is_ignored() {
        let mut router = EventRouter::new("conv-1");
        let r1 = router.process(&text_event("1", "He", true));
        let r2 = router.process(&text_event("1", "Hello", true));
        assert!(r1.is_empty());
        assert!(r2.is_empty());

        router.process(&text_event("1", "Hello world", false));
        let record = router.flush().unwrap();
        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0]["text"], "Hello world");
    }

    #[test]
    fn g3_2_partial_thinking_is_ignored() {
        let mut router = EventRouter::new("conv-1");
        let r = router.process(&thinking_event("1", "Let me...", true));
        assert!(r.is_empty());

        router.process(&thinking_event("1", "Let me think about this", false));
        let record = router.flush().unwrap();
        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks[0]["thinking"], "Let me think about this");
    }

    #[test]
    fn g3_3_only_final_partial_matters() {
        let mut router = EventRouter::new("conv-1");
        // 5 partials
        for i in 1..=5 {
            let partial = format!("chunk-{}", i);
            router.process(&text_event("1", &partial, true));
        }
        // 1 final
        router.process(&text_event("1", "final content", false));
        let record = router.flush().unwrap();
        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 1, "only the final text should be buffered");
        assert_eq!(blocks[0]["text"], "final content");
    }

    #[test]
    fn g3_4_partial_events_do_not_advance_turn() {
        let mut router = EventRouter::new("conv-1");
        let initial_uuid = router.current_uuid();
        router.process(&text_event("1", "partial", true));
        router.process(&text_event("1", "partial2", true));
        router.process(&thinking_event("1", "partial", true));
        assert_eq!(router.current_uuid(), initial_uuid, "partials must not advance turn");
    }

    // =========================================================================
    // Group 4: Turn Buffering and Batching
    // =========================================================================

    #[test]
    fn g4_1_text_and_thinking_batch_into_one_message() {
        let mut router = EventRouter::new("conv-1");
        router.process(&thinking_event("1", "Let me think...", false));
        router.process(&text_event("1", "Here's my answer.", false));
        let record = router.flush().unwrap();

        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0]["type"], "thinking");
        assert_eq!(blocks[1]["type"], "text");
    }

    #[test]
    fn g4_2_text_and_tool_start_batch_into_one_message() {
        let mut router = EventRouter::new("conv-1");
        router.process(&text_event("1", "Let me read that file.", false));
        router.process(&tool_start_event("1", "toolu_abc", "Read", json!({"file_path": "/etc/hosts"})));
        let record = router.flush().unwrap();

        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0]["type"], "text");
        assert_eq!(blocks[0]["text"], "Let me read that file.");
        assert_eq!(blocks[1]["type"], "tool_use");
        assert_eq!(blocks[1]["id"], "toolu_abc");
    }

    #[test]
    fn g4_3_thinking_text_toolstart_all_batch() {
        let mut router = EventRouter::new("conv-1");
        router.process(&thinking_event("1", "thinking...", false));
        router.process(&text_event("1", "text...", false));
        router.process(&tool_start_event("1", "toolu_1", "Bash", json!({"command": "ls"})));
        let record = router.flush().unwrap();

        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 3);
        assert_eq!(blocks[0]["type"], "thinking");
        assert_eq!(blocks[1]["type"], "text");
        assert_eq!(blocks[2]["type"], "tool_use");
    }

    #[test]
    fn g4_4_tool_complete_flushes_buffer_first() {
        let mut router = EventRouter::new("conv-1");
        router.process(&text_event("1", "Let me do X", false));
        router.process(&tool_start_event("1", "toolu_1", "Read", json!({})));

        // ToolComplete should return 2 records: flushed assistant + tool_result
        let results = router.process(&tool_complete_event("2", "toolu_1", json!("result"), false));
        assert_eq!(results.len(), 2, "ToolComplete should flush buffer + emit tool_result");

        // First: assistant with [text, tool_use]
        assert_eq!(results[0]["content"]["data"]["type"], "assistant");
        let blocks = results[0]["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0]["type"], "text");
        assert_eq!(blocks[1]["type"], "tool_use");

        // Second: user with tool_result
        assert_eq!(results[1]["content"]["data"]["type"], "user");
        let tr_blocks = results[1]["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(tr_blocks[0]["type"], "tool_result");
    }

    #[test]
    fn g4_5_flush_returns_none_when_buffer_empty() {
        let router = EventRouter::new("conv-1");
        // Flush needs &mut but tests current_uuid with &self — make it mut
        let mut router = router;
        assert!(router.flush().is_none());
    }

    #[test]
    fn g4_6_flush_clears_buffer() {
        let mut router = EventRouter::new("conv-1");
        router.process(&text_event("1", "hello", false));
        assert!(router.flush().is_some());
        assert!(router.flush().is_none(), "second flush should be None");
    }

    #[test]
    fn g4_7_multiple_text_blocks_in_same_turn() {
        let mut router = EventRouter::new("conv-1");
        router.process(&text_event("1", "first", false));
        router.process(&text_event("2", "second", false));
        let record = router.flush().unwrap();

        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0]["text"], "first");
        assert_eq!(blocks[1]["text"], "second");
    }

    #[test]
    fn g4_8_new_turn_after_flush() {
        let mut router = EventRouter::new("conv-1");
        router.process(&text_event("1", "turn 1", false));
        let r1 = router.flush().unwrap();

        router.process(&text_event("2", "turn 2", false));
        let r2 = router.flush().unwrap();

        let uuid1 = r1["content"]["data"]["uuid"].as_str().unwrap();
        let uuid2 = r2["content"]["data"]["uuid"].as_str().unwrap();
        assert_ne!(uuid1, uuid2, "turns must have different UUIDs");
        // uuid2 should have a higher counter
        assert!(uuid2.ends_with("-2"), "second turn should be orion-conv-1-2, got: {}", uuid2);
    }

    // =========================================================================
    // Group 5: Tool ID Tracking
    // =========================================================================

    #[test]
    fn g5_1_tool_id_registered_on_tool_start() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_start_event("1", "toolu_abc", "Read", json!({})));
        let assistant = router.flush().unwrap();
        let assistant_uuid = assistant["content"]["data"]["uuid"].as_str().unwrap().to_string();

        let results = router.process(&tool_complete_event("2", "toolu_abc", json!("ok"), false));
        let tool_record = results.last().unwrap();
        assert_eq!(
            tool_record["content"]["data"]["parentUuid"].as_str().unwrap(),
            assistant_uuid
        );
    }

    #[test]
    fn g5_2_multiple_tools_in_same_turn() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_start_event("1", "toolu_1", "Read", json!({})));
        router.process(&tool_start_event("1", "toolu_2", "Write", json!({})));
        let assistant = router.flush().unwrap();
        let shared_uuid = assistant["content"]["data"]["uuid"].as_str().unwrap().to_string();

        // Both tool results should link to the same assistant uuid
        let r1 = router.process(&tool_complete_event("2", "toolu_1", json!("ok"), false));
        let r2 = router.process(&tool_complete_event("3", "toolu_2", json!("ok"), false));
        assert_eq!(r1.last().unwrap()["content"]["data"]["parentUuid"], shared_uuid);
        assert_eq!(r2.last().unwrap()["content"]["data"]["parentUuid"], shared_uuid);
    }

    #[test]
    fn g5_3_tool_complete_without_tool_start_graceful() {
        let mut router = EventRouter::new("conv-1");
        // No prior ToolStart for toolu_unknown
        let results = router.process(&tool_complete_event("1", "toolu_unknown", json!("orphan"), false));
        // Graceful: emit with parentUuid null (not panic)
        assert!(!results.is_empty(), "orphan ToolComplete should still emit");
        let record = results.last().unwrap();
        assert!(
            record["content"]["data"]["parentUuid"].is_null(),
            "orphan tool_result should have null parentUuid"
        );
    }

    #[test]
    fn g5_4_tool_ids_across_turns() {
        let mut router = EventRouter::new("conv-1");

        // Turn 1
        router.process(&tool_start_event("1", "toolu_1", "Read", json!({})));
        let a1 = router.flush().unwrap();
        let uuid1 = a1["content"]["data"]["uuid"].as_str().unwrap().to_string();

        // Turn 2
        router.process(&tool_start_event("2", "toolu_2", "Write", json!({})));
        let a2 = router.flush().unwrap();
        let uuid2 = a2["content"]["data"]["uuid"].as_str().unwrap().to_string();

        // Results should link to correct turns
        let r1 = router.process(&tool_complete_event("3", "toolu_1", json!("r1"), false));
        let r2 = router.process(&tool_complete_event("4", "toolu_2", json!("r2"), false));
        assert_eq!(r1.last().unwrap()["content"]["data"]["parentUuid"], uuid1);
        assert_eq!(r2.last().unwrap()["content"]["data"]["parentUuid"], uuid2);
    }

    #[test]
    fn g5_5_tool_result_uuid_is_unique() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_start_event("1", "toolu_abc", "Read", json!({})));
        let assistant = router.flush().unwrap();
        let assistant_uuid = assistant["content"]["data"]["uuid"].as_str().unwrap();

        let results = router.process(&tool_complete_event("2", "toolu_abc", json!("ok"), false));
        let tool_uuid = results.last().unwrap()["content"]["data"]["uuid"].as_str().unwrap();
        assert_ne!(
            tool_uuid, assistant_uuid,
            "tool_result must have its own unique UUID"
        );
    }

    #[test]
    fn g5_6_tool_complete_empty_buffer_uuid_sequence() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_start_event("1", "toolu_1", "Read", json!({})));
        let assistant = router.flush().unwrap(); // turn 1 used, advances to 2
        let assistant_uuid = assistant["content"]["data"]["uuid"].as_str().unwrap();
        assert_eq!(assistant_uuid, "orion-conv-1-1");

        // ToolComplete with empty buffer — flush() returns None, no turn advance from flush
        let results = router.process(&tool_complete_event("2", "toolu_1", json!("ok"), false));
        assert_eq!(results.len(), 1, "empty buffer means only tool_result emitted");

        let tool_uuid = results[0]["content"]["data"]["uuid"].as_str().unwrap();
        let parent_uuid = results[0]["content"]["data"]["parentUuid"].as_str().unwrap();

        // Tool result gets turn 2, parent is turn 1, next available turn is 3
        assert_eq!(tool_uuid, "orion-conv-1-2");
        assert_eq!(parent_uuid, "orion-conv-1-1");
        assert_eq!(router.current_uuid(), "orion-conv-1-3");
    }

    // =========================================================================
    // Group 6: Tool Result Wire Format Compliance
    // =========================================================================

    #[test]
    fn g6_1_tool_result_content_is_string() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_start_event("1", "toolu_1", "Read", json!({})));
        router.flush();
        let results = router.process(&tool_complete_event("2", "toolu_1", json!("plain string"), false));
        let content = &results.last().unwrap()["content"]["data"]["message"]["content"][0]["content"];
        assert!(content.is_string(), "tool_result content must be string, got: {:?}", content);
    }

    #[test]
    fn g6_2_tool_result_json_object_stringified() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_start_event("1", "toolu_1", "Read", json!({})));
        router.flush();

        let obj = json!({"files": ["a.rs"], "count": 1});
        let results = router.process(&tool_complete_event("2", "toolu_1", obj.clone(), false));
        let content_str = results.last().unwrap()["content"]["data"]["message"]["content"][0]["content"]
            .as_str()
            .unwrap();
        // Should parse back to original
        let parsed: Value = serde_json::from_str(content_str).unwrap();
        assert_eq!(parsed["count"], 1);
        assert_eq!(parsed["files"][0], "a.rs");
    }

    #[test]
    fn g6_3_tool_result_is_error_flag() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_start_event("1", "toolu_1", "Bash", json!({})));
        router.flush();
        let results = router.process(&tool_complete_event("2", "toolu_1", json!("Permission denied"), true));
        let is_error = &results.last().unwrap()["content"]["data"]["message"]["content"][0]["is_error"];
        assert_eq!(*is_error, json!(true));
    }

    #[test]
    fn g6_4_tool_result_data_type_is_user() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_start_event("1", "toolu_1", "Read", json!({})));
        router.flush();
        let results = router.process(&tool_complete_event("2", "toolu_1", json!("ok"), false));
        let record = results.last().unwrap();
        assert_eq!(record["content"]["data"]["type"], "user");
        assert_eq!(record["content"]["data"]["message"]["role"], "user");
    }

    // =========================================================================
    // Group 7: ToolStarting Event Handling
    // =========================================================================

    #[test]
    fn g7_1_tool_starting_is_ignored() {
        let mut router = EventRouter::new("conv-1");
        let results = router.process(&tool_starting_event("1", "toolu_abc", "Read"));
        assert!(results.is_empty(), "ToolStarting should produce no output");
        assert!(router.flush().is_none(), "ToolStarting should not buffer anything");
    }

    #[test]
    fn g7_2_tool_starting_does_not_register_tool_id() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_starting_event("1", "toolu_abc", "Read"));
        // ToolComplete without proper ToolStart — should be orphan
        let results = router.process(&tool_complete_event("2", "toolu_abc", json!("result"), false));
        let record = results.last().unwrap();
        assert!(
            record["content"]["data"]["parentUuid"].is_null(),
            "ToolStarting should not register tool_id for parentUuid mapping"
        );
    }

    // =========================================================================
    // Group 8: Events That Produce No RawRecord
    // =========================================================================

    #[test]
    fn g8_1_complete_returns_empty() {
        let mut router = EventRouter::new("conv-1");
        let results = router.process(&complete_event("1"));
        assert!(results.is_empty());
    }

    #[test]
    fn g8_2_usage_update_returns_empty() {
        let mut router = EventRouter::new("conv-1");
        let results = router.process(&usage_update_event("1"));
        assert!(results.is_empty());
    }

    #[test]
    fn g8_3_cancelled_returns_empty() {
        let mut router = EventRouter::new("conv-1");
        let results = router.process(&cancelled_event("1"));
        assert!(results.is_empty());
    }

    // =========================================================================
    // Group 9: Permission Events
    // =========================================================================

    #[test]
    fn g9_1_permission_request_returns_empty() {
        let mut router = EventRouter::new("conv-1");
        let results = router.process(&permission_request_event("1", "Bash", json!({"command": "rm -rf /tmp"})));
        assert!(results.is_empty(), "PermissionRequest should flow through agentState, not RawRecords");
    }

    #[test]
    fn g9_3_subagent_events_return_empty() {
        // SubagentStart/Complete are ignored because they don't have a corresponding
        // ToolStart to register tool_id for parentUuid linking. (Open decision #4)
        let mut router = EventRouter::new("conv-1");

        let r1 = router.process(&subagent_start_event("1", "toolu_sub1", "scout"));
        assert!(r1.is_empty(), "SubagentStart should produce no RawRecords");
        assert!(router.flush().is_none(), "SubagentStart should not buffer anything");

        let r2 = router.process(&subagent_complete_event("2", "toolu_sub1", json!("done"), false));
        assert!(r2.is_empty(), "SubagentComplete should produce no RawRecords");
    }

    // =========================================================================
    // Group 10: Full Conversation Sequences
    // =========================================================================

    #[test]
    fn g10_1_simple_text_response() {
        let mut router = EventRouter::new("conv-1");

        // Partial streaming
        router.process(&text_event("1", "He", true));
        router.process(&text_event("1", "Hello", true));
        router.process(&text_event("1", "Hello world", true));

        // Final
        router.process(&text_event("1", "Hello world!", false));
        router.process(&complete_event("1"));

        let record = router.flush().unwrap();
        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0]["text"], "Hello world!");
        assert_eq!(record["content"]["data"]["uuid"], "orion-conv-1-1");
    }

    #[test]
    fn g10_2_text_plus_tool_call_and_result() {
        let mut router = EventRouter::new("conv-1");

        // Partial text (ignored)
        router.process(&text_event("1", "Let me", true));
        router.process(&text_event("1", "Let me read", true));

        // Final text
        router.process(&text_event("1", "Let me read that file.", false));

        // Tool call
        router.process(&tool_start_event("1", "toolu_abc", "Read", json!({"file_path": "/etc/hosts"})));

        // Tool result triggers flush
        let results = router.process(&tool_complete_event("2", "toolu_abc", json!("127.0.0.1 localhost"), false));
        assert_eq!(results.len(), 2);

        // RR1: assistant with [text, tool_use]
        let rr1 = &results[0];
        assert_eq!(rr1["content"]["data"]["type"], "assistant");
        assert_eq!(rr1["content"]["data"]["uuid"], "orion-conv-1-1");
        let blocks1 = rr1["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks1.len(), 2);
        assert_eq!(blocks1[0]["text"], "Let me read that file.");
        assert_eq!(blocks1[1]["id"], "toolu_abc");

        // RR2: user with tool_result
        let rr2 = &results[1];
        assert_eq!(rr2["content"]["data"]["type"], "user");
        assert_eq!(rr2["content"]["data"]["parentUuid"], "orion-conv-1-1");

        // After-tool text (new turn)
        router.process(&text_event("3", "The file contains...", false));
        router.process(&complete_event("3"));
        let rr3 = router.flush().unwrap();
        assert_eq!(rr3["content"]["data"]["uuid"], "orion-conv-1-3");
        let blocks3 = rr3["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks3[0]["text"], "The file contains...");
    }

    #[test]
    fn g10_3_multi_tool_turn() {
        let mut router = EventRouter::new("conv-1");

        // Turn 1: thinking + text + 2 tool calls
        router.process(&thinking_event("1", "I need to read two files", false));
        router.process(&text_event("1", "Let me check both files", false));
        router.process(&tool_start_event("1", "toolu_1", "Read", json!({"file_path": "/a"})));
        router.process(&tool_start_event("1", "toolu_2", "Read", json!({"file_path": "/b"})));

        // First tool complete flushes the buffer
        let r1 = router.process(&tool_complete_event("2", "toolu_1", json!("contents of a"), false));
        assert_eq!(r1.len(), 2, "first ToolComplete: flush buffer + tool_result");

        // Verify the flushed assistant message
        let assistant = &r1[0];
        let blocks = assistant["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 4, "should have [thinking, text, tool_use, tool_use]");
        assert_eq!(blocks[0]["type"], "thinking");
        assert_eq!(blocks[1]["type"], "text");
        assert_eq!(blocks[2]["type"], "tool_use");
        assert_eq!(blocks[3]["type"], "tool_use");

        // Second tool complete — buffer is already flushed
        let r2 = router.process(&tool_complete_event("3", "toolu_2", json!("contents of b"), false));
        assert_eq!(r2.len(), 1, "second ToolComplete: just tool_result (buffer was empty)");

        // Both tool results should link to same assistant uuid
        let assistant_uuid = assistant["content"]["data"]["uuid"].as_str().unwrap();
        assert_eq!(r1[1]["content"]["data"]["parentUuid"], assistant_uuid);
        assert_eq!(r2[0]["content"]["data"]["parentUuid"], assistant_uuid);

        // Follow-up text (new turn)
        router.process(&text_event("4", "Both files contain...", false));
        let final_msg = router.flush().unwrap();
        assert_ne!(
            final_msg["content"]["data"]["uuid"].as_str().unwrap(),
            assistant_uuid,
            "follow-up must be a new turn"
        );
    }

    // =========================================================================
    // Group 11: AgentState Builder
    // =========================================================================

    #[test]
    fn g11_1_build_empty_agent_state() {
        let state = build_agent_state(None, None);
        assert!(state.is_object());
    }

    #[test]
    fn g11_2_build_agent_state_with_pending_request() {
        let mut requests = HashMap::new();
        requests.insert("perm-1".to_string(), PermissionRequest {
            tool: "Bash".to_string(),
            arguments: json!({"command": "ls"}),
            created_at: Some(1707800000000),
        });

        let state = build_agent_state(Some(&requests), None);
        let req = &state["requests"]["perm-1"];
        assert_eq!(req["tool"], "Bash");
        assert_eq!(req["arguments"]["command"], "ls");
        assert_eq!(req["createdAt"], 1707800000000u64);
    }

    #[test]
    fn g11_3_build_agent_state_with_completed_request() {
        let mut completed = HashMap::new();
        completed.insert("perm-1".to_string(), CompletedRequest {
            tool: "Bash".to_string(),
            arguments: json!({"command": "ls"}),
            created_at: Some(1707800000000),
            completed_at: Some(1707800005000),
            status: "approved".to_string(),
            decision: Some("approved_for_session".to_string()),
            reason: None,
            mode: None,
            allowed_tools: None,
        });

        let state = build_agent_state(None, Some(&completed));
        let req = &state["completedRequests"]["perm-1"];
        assert_eq!(req["status"], "approved");
        assert_eq!(req["decision"], "approved_for_session");
        assert_eq!(req["completedAt"], 1707800005000u64);
    }

    #[test]
    fn g11_4_build_agent_state_with_both() {
        let mut requests = HashMap::new();
        requests.insert("perm-pending".to_string(), PermissionRequest {
            tool: "Write".to_string(),
            arguments: json!({}),
            created_at: Some(1707800010000),
        });

        let mut completed = HashMap::new();
        completed.insert("perm-done".to_string(), CompletedRequest {
            tool: "Read".to_string(),
            arguments: json!({}),
            created_at: Some(1707800000000),
            completed_at: Some(1707800001000),
            status: "approved".to_string(),
            decision: Some("approved".to_string()),
            reason: None,
            mode: None,
            allowed_tools: None,
        });

        let state = build_agent_state(Some(&requests), Some(&completed));
        assert!(state["requests"]["perm-pending"].is_object());
        assert!(state["completedRequests"]["perm-done"].is_object());
    }

    #[test]
    fn g11_5_agent_state_timestamps_are_millis() {
        let mut requests = HashMap::new();
        requests.insert("perm-1".to_string(), PermissionRequest {
            tool: "Bash".to_string(),
            arguments: json!({}),
            created_at: Some(1707800000000), // ms, not seconds
        });

        let state = build_agent_state(Some(&requests), None);
        let ts = state["requests"]["perm-1"]["createdAt"].as_u64().unwrap();
        // Must be in milliseconds (> 1 billion = after year 2001 in seconds, so > 1 trillion in ms)
        assert!(ts > 1_000_000_000_000, "timestamp must be in milliseconds, got: {}", ts);
    }

    // =========================================================================
    // Group 12: Edge Cases
    // =========================================================================

    #[test]
    fn g12_1_empty_text_content() {
        let mut router = EventRouter::new("conv-1");
        router.process(&text_event("1", "", false));
        let record = router.flush().unwrap();
        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks[0]["text"], "");
    }

    #[test]
    fn g12_2_special_characters_in_text() {
        let mut router = EventRouter::new("conv-1");
        let special = "Hello \"world\" 🌍\nnewline\ttab\0null";
        router.process(&text_event("1", special, false));
        let record = router.flush().unwrap();
        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks[0]["text"], special);
    }

    #[test]
    fn g12_3_tool_input_with_nested_json() {
        let mut router = EventRouter::new("conv-1");
        let nested = json!({"a": {"b": {"c": [1, 2, 3]}}});
        router.process(&tool_start_event("1", "toolu_1", "Write", nested.clone()));
        let record = router.flush().unwrap();
        let blocks = record["content"]["data"]["message"]["content"].as_array().unwrap();
        assert_eq!(blocks[0]["input"], nested);
    }

    #[test]
    fn g12_4_concurrent_conversation_ids() {
        let mut r1 = EventRouter::new("conv-alpha");
        let mut r2 = EventRouter::new("conv-beta");

        r1.process(&text_event("1", "from alpha", false));
        r2.process(&text_event("1", "from beta", false));

        let rec1 = r1.flush().unwrap();
        let rec2 = r2.flush().unwrap();

        let uuid1 = rec1["content"]["data"]["uuid"].as_str().unwrap();
        let uuid2 = rec2["content"]["data"]["uuid"].as_str().unwrap();
        assert_ne!(uuid1, uuid2);
        assert!(uuid1.contains("conv-alpha"));
        assert!(uuid2.contains("conv-beta"));
    }

    #[test]
    fn g12_5_flush_after_tool_complete_with_empty_buffer() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_start_event("1", "toolu_1", "Read", json!({})));
        router.flush(); // explicit flush of assistant message
        router.process(&tool_complete_event("2", "toolu_1", json!("ok"), false));
        // Buffer should be empty after ToolComplete
        assert!(router.flush().is_none());
    }

    // =========================================================================
    // Group 13: Model Field Compliance (Tiger #2)
    // =========================================================================

    #[test]
    fn g13_1_assistant_message_always_has_model() {
        let mut router = EventRouter::new("conv-1");
        router.process(&text_event("1", "test", false));
        let record = router.flush().unwrap();

        let model = &record["content"]["data"]["message"]["model"];
        assert!(model.is_string(), "model field must be present");
        assert!(!model.as_str().unwrap().is_empty(), "model field must not be empty");
    }

    #[test]
    fn g13_2_user_message_no_model_requirement() {
        let mut router = EventRouter::new("conv-1");
        router.process(&tool_start_event("1", "toolu_1", "Read", json!({})));
        router.flush();
        let results = router.process(&tool_complete_event("2", "toolu_1", json!("ok"), false));
        let record = results.last().unwrap();
        // User messages don't need model field — just verify it's a valid user message
        assert_eq!(record["content"]["data"]["type"], "user");
        assert_eq!(record["content"]["data"]["message"]["role"], "user");
    }

    #[test]
    fn session_lineage_prepared_produces_no_mobile_record_or_buffered_flush() {
        let mut router = EventRouter::new("source-conversation");
        let before_uuid = router.current_uuid();
        let event = SidecarEvent::SessionLineagePrepared {
            id: "control-1".to_string(),
            success: true,
            execution_owner_conversation_id: "source-conversation".to_string(),
            process_generation: "17".to_string(),
            action: Some("seeded".to_string()),
            runtime_kind: Some("unknown".to_string()),
            runtime_session_id: None,
            input_digest: Some("digest".to_string()),
            code: None,
            message: None,
        };

        assert!(router.process(&event).is_empty());
        assert!(router.flush().is_none());
        assert_eq!(router.current_uuid(), before_uuid);
    }
}
