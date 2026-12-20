//! Sidecar event types and helper functions
//!
//! Contains the SidecarEvent enum (75 variants) received from the Node.js sidecar,
//! and helper functions for building event payloads with conversationId.

use serde::{Deserialize, Serialize};

/// T3.1: Current supported protocol version — bump when IPC contract changes.
/// Protocol 3 (Ticket 3B atomic cutover): every host emits a birth-attested
/// hello followed by a matching ready; both boundaries reject a mixed
/// protocol-2/protocol-3 process pair.
pub const SUPPORTED_PROTOCOL_VERSION: u32 = 3;

/// IMPL-009 (WFS-harness-grade-continuity-2026-05-27): UI-friendly snapshot of
/// the structured continuity record. Carried as an optional field on
/// `ContextSummaryUpdated`. Field shape is a SUBSET of the full continuity
/// record (defined in `src-tauri/sidecar/continuity/schema.mjs`) — the fields
/// the UI may render. Nested arrays are typed as `serde_json::Value` so the
/// Rust layer stays loose about entry shape (entry shape is owned by the JS
/// schema and may evolve without touching this enum).
///
/// Wire shape is camelCase (sdk-ipc-naming-convention.md). Absent/empty fields
/// are skipped on serialize so old consumers see byte-identical payloads when
/// the snapshot is omitted entirely.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContinuitySnapshot {
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub current_objective: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub user_directives: Vec<String>,
    /// Pass-through `serde_json::Value` preserves the IMPL-001/IMPL-007 entry
    /// shape without coupling Rust to JS schema churn.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub decisions: Vec<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pending_actions: Vec<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub open_questions: Vec<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files_touched: Vec<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub verification: Vec<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub compact_summaries: Vec<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub compact_events: Vec<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub updated_at: Option<String>,
}

/// Sanitized evidence emitted when Pi's requested tool surface does not match
/// the surface that the SDK actually registered. This deliberately carries
/// names and counts only: tool arguments, schemas, credentials, account IDs,
/// and vault paths must never cross this diagnostic boundary.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ToolSurfaceDiagnostic {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub registration_version: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_family: Option<String>,
    pub expected_tool_count: usize,
    pub registered_tool_count: usize,
    pub active_tool_count: usize,
    pub sdk_tool_count: usize,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub tool_name_fingerprint: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tool_names: Vec<String>,
    pub cache_reuse: bool,
}

/// #587 Phase C (D2): one local-filesystem obligation a permission prompt
/// covers — the exact operation capability, the path as presented by the
/// tool call, its canonical resolution, and the finite persistence scopes the
/// runtime OFFERS for it. The pending-permission registry stores these so a
/// response can only select an offered scope (Phase C1 offers `once` only).
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResourceObligation {
    pub capability: String,
    pub presented_path: String,
    pub resolved_path: String,
    /// `file` | `directory`, observed by the sidecar at assess time. Rust
    /// never stats the path again (#587 C2 review: click-time `is_dir`
    /// followed a symlink planted while the prompt was open).
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub scopes: Vec<String>,
    /// Grant targets the runtime OFFERS (`file` | `directory`); a response may
    /// only select one of these. Empty = no durable path grant for this entry.
    #[serde(default)]
    pub targets: Vec<String>,
}

/// Events received from the sidecar
/// Note: The sidecar outputs JSON with camelCase field names (JavaScript convention)
/// so we use rename_all = "camelCase" to deserialize them properly
#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SidecarEvent {
    Text {
        id: String,
        content: String,
        #[serde(rename = "isPartial")]
        is_partial: bool,
        /// IMPL-2: When set, this text delta was produced by a nested Pi
        /// subagent session. The UI nests it under the parent's activity card
        /// (mirrors the existing parentToolUseId pattern on tool events).
        #[serde(
            rename = "parentToolUseId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        parent_tool_use_id: Option<String>,
    },
    Thinking {
        id: String,
        content: String,
        #[serde(rename = "isPartial")]
        is_partial: bool,
        /// IMPL-2: See Text::parent_tool_use_id.
        #[serde(
            rename = "parentToolUseId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        parent_tool_use_id: Option<String>,
    },
    /// Streaming tool detection - emitted as soon as Claude starts generating a tool call
    #[serde(rename = "toolStarting")]
    ToolStarting {
        id: String,
        #[serde(rename = "toolId")]
        tool_id: String,
        name: String,
        #[serde(
            rename = "parentToolUseId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        parent_tool_use_id: Option<String>,
    },
    #[serde(rename = "toolStart")]
    ToolStart {
        id: String,
        #[serde(rename = "toolId")]
        tool_id: String,
        name: String,
        input: serde_json::Value,
        #[serde(
            rename = "parentToolUseId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        parent_tool_use_id: Option<String>,
    },
    /// IMPL-031 (canvas HTML streaming): partial tool-input JSON fragments
    /// forwarded from Anthropic input_json_delta content-block deltas.
    /// Claude-engine only, gated to mcp__canvas__* tools at the sidecar to
    /// keep IPC volume down. Non-terminal (does not resolve the request).
    #[serde(rename = "toolInputDelta")]
    ToolInputDelta {
        id: String,
        #[serde(rename = "toolId")]
        tool_id: String,
        #[serde(rename = "partialJson")]
        partial_json: String,
        #[serde(
            rename = "parentToolUseId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        parent_tool_use_id: Option<String>,
    },
    #[serde(rename = "toolComplete")]
    ToolComplete {
        id: String,
        #[serde(rename = "toolId")]
        tool_id: String,
        result: serde_json::Value,
        #[serde(rename = "isError")]
        is_error: bool,
        #[serde(
            rename = "parentToolUseId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        parent_tool_use_id: Option<String>,
    },
    /// SDK 0.2.42: Tool progress update during long-running tool calls
    #[serde(rename = "toolProgress")]
    ToolProgress {
        id: String,
        #[serde(rename = "toolId")]
        tool_id: String,
        #[serde(rename = "toolName")]
        tool_name: String,
        #[serde(rename = "elapsedSeconds")]
        elapsed_seconds: f64,
        #[serde(
            rename = "parentToolUseId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        parent_tool_use_id: Option<String>,
    },
    /// Real-time token usage update from stream
    #[serde(rename = "usageUpdate")]
    UsageUpdate {
        id: String,
        #[serde(rename = "outputTokens")]
        output_tokens: u64,
    },
    /// Real-time context window token update (from message_start events)
    #[serde(rename = "contextTokens")]
    ContextTokens {
        id: String,
        #[serde(rename = "inputTokens")]
        input_tokens: i64,
    },
    #[serde(rename = "complete")]
    Complete {
        id: String,
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "costUsd")]
        cost_usd: f64,
        #[serde(rename = "tokenCount")]
        token_count: u64,
        #[serde(rename = "durationMs")]
        duration_ms: u64,
        #[serde(rename = "traceId")]
        trace_id: Option<String>,
        #[serde(rename = "inputTokens", default)]
        input_tokens: Option<i64>,
        #[serde(rename = "outputTokens", default)]
        output_tokens: Option<i64>,
        #[serde(rename = "cacheCreationTokens", default)]
        cache_creation_tokens: Option<i64>,
        #[serde(rename = "cacheReadTokens", default)]
        cache_read_tokens: Option<i64>,
        #[serde(rename = "stopReason", default)]
        stop_reason: Option<String>,
        #[serde(rename = "model", default)]
        model: Option<String>,
        #[serde(rename = "systemPromptTokensEstimate", default)]
        system_prompt_tokens_estimate: Option<i64>,
        /// Real context window (tokens) the Pi runtime used, resolved from the
        /// provider/model catalog or Orion's Anthropic transport constants at
        /// emit time. Optional so an older `complete` event without it still
        /// deserializes (default = None).
        #[serde(
            rename = "contextWindow",
            skip_serializing_if = "Option::is_none",
            default
        )]
        context_window: Option<i64>,
        /// Spec 7 (B3/M4): the REAL Pi runtime session id (JSONL header
        /// identity) — stamps conversations.runtime_session_id frontend-side.
        /// None on Claude-engine completes (rows stay 'unknown', adaptation 6)
        /// and on Pi reuse turns (already stamped by the fresh turn).
        #[serde(rename = "runtimeSessionId", default)]
        runtime_session_id: Option<String>,
        /// Spec 7 (B4): resume-classifier output — 'legacy' on converted
        /// conversations (the frontend stamper preserves the legacy sdk id).
        #[serde(rename = "runtimeKind", default)]
        runtime_kind: Option<String>,
        #[serde(rename = "legacySdkSessionId", default)]
        legacy_sdk_session_id: Option<String>,
    },
    /// SDK 0.2.15: Query was forcefully cancelled via close()
    #[serde(rename = "cancelled")]
    Cancelled { id: String },
    #[serde(rename = "error")]
    Error {
        id: String,
        code: String,
        message: String,
        recoverable: bool,
        /// ISS-20260424-001 (Tier 1): Raw upstream provider error string from
        /// Pi's AssistantMessage.errorMessage. Optional because not every Pi
        /// provider failure supplies an upstream message.
        #[serde(
            rename = "upstreamErrorMessage",
            skip_serializing_if = "Option::is_none",
            default
        )]
        upstream_error_message: Option<String>,
        /// ISS-20260424-001 (Tier 1, D1): Classified error bucket produced by
        /// pi-session.mjs::classifyErrorCode — one of AUTH_ERROR / SAFETY_FILTER
        /// / RATE_LIMIT / PROVIDER_ERROR. Optional for compatibility with older
        /// events and Pi failures that cannot be classified.
        #[serde(
            rename = "upstreamErrorCode",
            skip_serializing_if = "Option::is_none",
            default
        )]
        upstream_error_code: Option<String>,
        /// ISS-20260424-001 (Tier 1): Provider name (e.g. "google", "xai") for
        /// Pi engine errors. Optional — only populated on the Pi path.
        #[serde(rename = "provider", skip_serializing_if = "Option::is_none", default)]
        provider: Option<String>,
        /// ISS-20260424-001 (Tier 1): Model identifier for Pi engine errors.
        /// Optional — only populated on the Pi path.
        #[serde(rename = "model", skip_serializing_if = "Option::is_none", default)]
        model: Option<String>,
        /// Production-safe registration evidence for PI_TOOL_SURFACE_MISMATCH.
        /// Optional so all existing Claude and provider error payloads remain
        /// wire-compatible.
        #[serde(skip_serializing_if = "Option::is_none", default)]
        diagnostic: Option<ToolSurfaceDiagnostic>,
    },
    #[serde(rename = "permissionRequest")]
    PermissionRequest {
        id: String,
        #[serde(rename = "requestId")]
        request_id: String,
        /// B5 (#587 Phase A): the Pi tool-call id of the execution raising
        /// the prompt, so the transcript card can show "awaiting permission".
        /// Additive; `None` for genuinely uncorrelated prompts.
        #[serde(rename = "toolId", default)]
        tool_id: Option<String>,
        #[serde(rename = "toolName")]
        tool_name: String,
        #[serde(rename = "toolKey", default)]
        tool_key: Option<String>,
        #[serde(rename = "serverName", default)]
        server_name: Option<String>,
        #[serde(rename = "projectPath", default)]
        project_path: Option<String>,
        #[serde(rename = "accessMode", default)]
        access_mode: Option<String>,
        input: serde_json::Value,
        #[serde(rename = "dangerLevel")]
        danger_level: String,
        #[serde(rename = "dangerPatterns")]
        danger_patterns: Vec<String>,
        /// B7 (#587 Phase A): the sidecar emits `null` for conversation-less
        /// queries. A bare `String` here silently dropped the whole event at
        /// deserialize. Routing (`registry/routing.rs`) normalizes this
        /// against the registry's authoritative routed conversation id.
        #[serde(rename = "conversationId", default)]
        conversation_id: Option<String>,
        /// #587 Phase C (D2): the ordered local-filesystem obligations this
        /// prompt covers (path + exact operation capability + the persistence
        /// scopes the user may select). `None` for non-path prompts. A
        /// response may only select an offered scope — Phase C1 offers
        /// `once` only, so `respond_to_permission` rejects `always` here.
        #[serde(rename = "resourceObligations", default)]
        resource_obligations: Option<Vec<ResourceObligation>>,
    },
    #[serde(rename = "permissionPrepared")]
    PermissionPrepared {
        id: String,
        accepted: bool,
        #[serde(rename = "prepareToken", default)]
        prepare_token: Option<String>,
    },
    #[serde(rename = "accessPolicyDiagnostics")]
    AccessPolicyDiagnostics {
        id: String,
        diagnostics: serde_json::Value,
    },
    #[serde(rename = "hookError")]
    HookError {
        id: String,
        #[serde(rename = "hookName")]
        hook_name: String,
        #[serde(rename = "errorCode")]
        error_code: Option<i32>,
        #[serde(rename = "durationMs")]
        duration_ms: Option<u64>,
        stderr: Option<String>,
    },
    #[serde(rename = "subagentStart")]
    SubagentStart {
        id: String,
        #[serde(rename = "toolId")]
        tool_id: String,
        #[serde(rename = "agentType")]
        agent_type: String,
        description: String,
        #[serde(rename = "isBackground", default)]
        is_background: bool,
    },
    #[serde(rename = "subagentComplete")]
    SubagentComplete {
        id: String,
        #[serde(rename = "toolId")]
        tool_id: String,
        #[serde(rename = "agentId")]
        agent_id: Option<String>,
        #[serde(rename = "sessionId")]
        session_id: Option<String>,
        result: serde_json::Value,
        #[serde(rename = "isError")]
        is_error: bool,
        #[serde(rename = "durationMs")]
        duration_ms: Option<u64>,
        #[serde(rename = "cancelled", default)]
        cancelled: bool,
    },
    #[serde(rename = "paraSync")]
    ParaSync {
        id: String,
        #[serde(rename = "entityType")]
        entity_type: String,
        #[serde(rename = "filePath")]
        file_path: String,
        #[serde(rename = "fileMtime")]
        file_mtime: i64,
        #[serde(default)]
        error: Option<String>,
    },
    /// Direct notification when task data changes in SQLite (Phase 3A).
    /// Replaces the YAML-based paraSync round-trip for tasks.
    #[serde(rename = "taskDataChanged")]
    TaskDataChanged {
        id: String,
        /// "created" | "updated" | "deleted" | "completed" | "note_added"
        action: String,
        /// The task ID that changed
        #[serde(rename = "taskId")]
        task_id: String,
    },
    #[serde(rename = "commandsDiscovered")]
    CommandsDiscovered { id: String, commands: Vec<String> },
    /// Phase 4: Plugin skills discovered for autocomplete
    #[serde(rename = "pluginSkillsDiscovered")]
    PluginSkillsDiscovered {
        id: String,
        #[serde(rename = "pluginSkills")]
        plugin_skills: serde_json::Value,
    },
    #[serde(rename = "compactBoundary")]
    CompactBoundary {
        id: String,
        #[serde(rename = "preTokens")]
        pre_tokens: u64,
        trigger: String,
    },
    /// SDK status: compaction in progress
    #[serde(rename = "compacting")]
    Compacting { id: String },
    #[serde(rename = "userMessageTracked")]
    UserMessageTracked {
        id: String,
        #[serde(rename = "userMessageId")]
        user_message_id: String,
        timestamp: i64,
    },
    #[serde(rename = "rewindResult")]
    RewindResult {
        id: String,
        #[serde(rename = "canRewind")]
        can_rewind: bool,
        #[serde(default)]
        error: Option<String>,
        #[serde(rename = "filesChanged", default)]
        files_changed: Option<Vec<String>>,
        #[serde(default)]
        insertions: Option<i32>,
        #[serde(default)]
        deletions: Option<i32>,
        #[serde(rename = "dryRun")]
        dry_run: bool,
    },
    #[serde(rename = "questionRequest")]
    QuestionRequest {
        id: String,
        #[serde(rename = "requestId")]
        request_id: String,
        #[serde(rename = "conversationId")]
        conversation_id: String,
        questions: Vec<serde_json::Value>,
    },
    /// Epic 6: Memory invoke bridge request from sidecar MCP tools.
    /// Intercepted by Rust — NOT forwarded to frontend.
    #[serde(rename = "invokeMemoryRequest")]
    InvokeMemoryRequest {
        id: String,
        command: String,
        #[serde(default)]
        args: serde_json::Value,
    },
    /// Phase 5: Auto-select project when the agent creates/modifies/selects a
    /// PARA project. Emitted by FOUR producers, all of which must use this
    /// exact FLAT shape (fields are non-optional — a nested or renamed field
    /// fails `from_str` in manager.rs and the event is silently dropped):
    ///   - hooks/project-detect-hook.mjs      (Claude, action: created|updated)
    ///   - hooks/project-auto-detect-hook.mjs (Claude, action: detected)
    ///   - memory/tools.mjs select_project    (both,   action: selected)
    ///   - engine/pi-hooks.mjs                (Pi,     action: created|updated)
    #[serde(rename = "projectContextChange")]
    ProjectContextChange {
        id: String,
        #[serde(rename = "projectPath")]
        project_path: String,
        #[serde(rename = "projectSlug")]
        project_slug: String,
        action: String,
    },
    /// T3.1: Protocol version handshake — emitted by sidecar on startup.
    /// Protocol 3: the birth-attestation fields are REQUIRED on the wire;
    /// a hello without them fails to parse (fail-closed against protocol-2
    /// hosts). `host_protocol.rs` validates the values against the exact
    /// Rust-staged birth snapshot.
    #[serde(rename = "hello")]
    Hello {
        #[serde(rename = "protocolVersion")]
        protocol_version: u32,
        #[serde(rename = "processGeneration")]
        process_generation: u64,
        #[serde(rename = "profileGeneration")]
        profile_generation: String,
        #[serde(rename = "hostRole")]
        host_role: String,
        #[serde(rename = "activeDatabasePublicationDigest")]
        active_database_publication_digest: String,
        #[serde(rename = "sdkVersion")]
        sdk_version: String,
        #[serde(rename = "sidecarVersion")]
        sidecar_version: String,
    },
    /// Protocol 3 birth attestation — emitted only after a matching hello.
    #[serde(rename = "ready")]
    Ready {
        #[serde(rename = "protocolVersion")]
        protocol_version: u32,
        #[serde(rename = "processGeneration")]
        process_generation: u64,
        #[serde(rename = "profileGeneration")]
        profile_generation: String,
        #[serde(rename = "hostRole")]
        host_role: String,
        #[serde(rename = "activeDatabasePublicationDigest")]
        active_database_publication_digest: String,
    },
    /// Langfuse feedback acknowledgment — emitted after feedback score creation
    #[serde(rename = "feedbackCreated")]
    FeedbackCreated {
        #[serde(default)]
        id: String,
        #[serde(rename = "traceId")]
        trace_id: String,
        rating: f64,
        success: bool,
    },
    /// Langfuse feedback error — emitted when feedback creation fails
    #[serde(rename = "feedbackError")]
    FeedbackError { message: String },
    /// AI-generated session title (after first exchange)
    #[serde(rename = "titleGenerated")]
    TitleGenerated { id: String, title: String },
    /// Plugin management command results (routed via route_response, not emitted to window)
    #[serde(rename = "pluginResult")]
    PluginResult {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        plugin: Option<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        plugins: Option<serde_json::Value>,
        #[serde(rename = "syncError", skip_serializing_if = "Option::is_none")]
        sync_error: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        integrity: Option<serde_json::Value>,
        #[serde(default)]
        success: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Internal control acknowledgment for a manual autopilot fire. Routed to
    /// the waiting Tauri command and never emitted to a frontend window.
    #[serde(rename = "autopilotFired")]
    AutopilotFired {
        id: String,
        success: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Internal control acknowledgment for accepting an autopilot proposal.
    #[serde(rename = "autopilotProposalAccepted")]
    AutopilotProposalAccepted {
        id: String,
        success: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Internal control acknowledgment for dismissing an autopilot proposal.
    #[serde(rename = "autopilotProposalDismissed")]
    AutopilotProposalDismissed {
        id: String,
        success: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    #[serde(rename = "mcpOAuthFlowStarted")]
    McpOAuthFlowStarted {
        id: String,
        server: String,
        #[serde(default)]
        status: String,
    },
    #[serde(rename = "mcpOAuthDisconnected")]
    McpOAuthDisconnected { id: String, server: String },
    #[serde(rename = "mcpOAuthReset")]
    McpOAuthReset {
        #[serde(default)]
        id: Option<String>,
    },
    #[serde(rename = "mcpOAuthSuccess")]
    McpOAuthSuccess { server: String },
    #[serde(rename = "mcpOAuthError")]
    McpOAuthError {
        #[serde(default)]
        id: Option<String>,
        #[serde(default)]
        server: Option<String>,
        code: String,
        message: String,
    },
    /// Internal-only OAuth browser launch event. Carries the full auth URL to
    /// the Rust routing handler (`registry/routing.rs`), which owns
    /// `app.opener().open_url(auth_url, None::<&str>)` and then emits the windowed redirect
    /// event with `{server}` only. The auth URL carries `state` and
    /// `code_challenge`, so it must never be broadcast to all windows.
    #[serde(rename = "mcpOAuthLaunchBrowser")]
    McpOAuthLaunchBrowser {
        server: String,
        #[serde(rename = "authUrl")]
        auth_url: String,
    },
    /// Emitted when an MCP OAuth flow needs the user to authenticate.
    /// Frontend uses `server` to drive the "authenticating" UI phase. Browser
    /// launch is owned by the Rust `shell.open()` path in `routing.rs`; the
    /// frontend does NOT receive the auth URL across IPC because it carries
    /// sensitive `state` + `code_challenge` query parameters.
    #[serde(rename = "mcpOAuthRedirect")]
    McpOAuthRedirect { server: String },
    /// IMPL-006 + P5.1: Response to `mcp_oauth_list_status` — full snapshot
    /// of all known servers' OAuth status. Values are produced by the
    /// sidecar's `collectOAuthStatuses` (engine/mcp-oauth/status-snapshot.mjs):
    /// tokens-on-disk base merged with the OAuth singleton's pending-flow
    /// registry (`authenticating`) and its Pi-manager-sourced status overlay
    /// (`error | needs_auth | unreachable`) — NOT a direct read of the
    /// per-turn `ExternalMcpManager.getOAuthStatus()` map. Possible values:
    /// `connected | needs_auth | authenticating | error | unreachable`.
    #[serde(rename = "mcpOAuthStatusList")]
    McpOAuthStatusList {
        id: String,
        statuses: serde_json::Value,
    },
    /// IMPL-006: Response to `mcp_oauth_get_status` — single server snapshot.
    #[serde(rename = "mcpOAuthStatus")]
    McpOAuthStatus {
        id: String,
        status: serde_json::Value,
    },
    /// VAL-003: Codex ("Sign in with ChatGPT") OAuth — internal-only browser
    /// launch event. The sidecar (engine/codex-oauth.mjs) drives
    /// pi-coding-agent's `AuthStorage.login('openai-codex', ...)` PKCE flow with
    /// its own localhost callback server and emits this with the full auth URL.
    /// The Rust routing handler (`registry/routing.rs`) owns
    /// `app.opener().open_url(url, None::<&str>)`. The URL carries `state` + `code_challenge`
    /// so it is opened in Rust and NEVER forwarded across IPC to the frontend.
    #[serde(rename = "codexOAuthLaunchBrowser")]
    CodexOAuthLaunchBrowser { url: String },
    /// VAL-003: Codex OAuth progress message — forwarded to the frontend on
    /// `orion://codexOAuth/progress` for the "authenticating" UI phase.
    #[serde(rename = "codexOAuthProgress")]
    CodexOAuthProgress { message: String },
    /// VAL-003: Codex OAuth completed successfully — forwarded to the frontend
    /// on `orion://codexOAuth/complete`.
    #[serde(rename = "codexOAuthComplete")]
    CodexOAuthComplete {
        #[serde(default)]
        success: bool,
    },
    /// VAL-003: Codex OAuth failed / was cancelled — forwarded to the frontend
    /// on `orion://codexOAuth/error`.
    #[serde(rename = "codexOAuthError")]
    CodexOAuthError {
        message: String,
        #[serde(default)]
        id: Option<String>,
    },
    /// VAL-003: Codex OAuth disconnected (token file removed) — forwarded to the
    /// frontend on `orion://codexOAuth/disconnected`.
    #[serde(rename = "codexOAuthDisconnected")]
    CodexOAuthDisconnected {
        #[serde(default)]
        id: Option<String>,
        #[serde(default)]
        removed: bool,
    },
    /// Anthropic ("Claude Pro/Max") OAuth browser launch. The sidecar drives
    /// pi-coding-agent's `AuthStorage.login('anthropic', ...)` PKCE flow and
    /// Rust owns `app.opener().open_url(url, None::<&str>)`.
    #[serde(rename = "anthropicOAuthLaunchBrowser")]
    AnthropicOAuthLaunchBrowser { url: String },
    /// Anthropic OAuth progress message — forwarded to the frontend on
    /// `orion://anthropicOAuth/progress`.
    #[serde(rename = "anthropicOAuthProgress")]
    AnthropicOAuthProgress { message: String },
    /// Anthropic OAuth completed successfully — forwarded to the frontend on
    /// `orion://anthropicOAuth/complete`.
    #[serde(rename = "anthropicOAuthComplete")]
    AnthropicOAuthComplete {
        #[serde(default)]
        success: bool,
    },
    /// Anthropic OAuth failed / was cancelled — forwarded to the frontend on
    /// `orion://anthropicOAuth/error`.
    #[serde(rename = "anthropicOAuthError")]
    AnthropicOAuthError {
        message: String,
        #[serde(default)]
        id: Option<String>,
    },
    /// Anthropic OAuth disconnected — forwarded to the frontend on
    /// `orion://anthropicOAuth/disconnected`.
    #[serde(rename = "anthropicOAuthDisconnected")]
    AnthropicOAuthDisconnected {
        #[serde(default)]
        id: Option<String>,
        #[serde(default)]
        removed: bool,
    },
    /// P5.2 (G8): emitted by the sidecar's `ExternalMcpManager` after every
    /// successful `listTools` discovery (Pi-runtime path + the short-lived
    /// `list_mcp_server_tools` enumeration). Carries tool NAMES only. The
    /// routing handler seeds candidate rows into `mcp_tool_permissions`
    /// (INSERT OR IGNORE at permission='ask' — no runtime behavior change;
    /// the user decides) and broadcasts `orion://mcpToolsDiscovered`.
    #[serde(rename = "mcpToolsDiscovered")]
    McpToolsDiscovered { server: String, tools: Vec<String> },
    /// P5.2 (G8): id-keyed response to `list_mcp_server_tools` — routed back
    /// to the awaiting `send_command_with_response` future (never windowed).
    #[serde(rename = "mcpServerToolsList")]
    McpServerToolsList {
        id: String,
        server: String,
        tools: Vec<String>,
    },
    /// Phase 4: AI-generated task execution prompt
    #[serde(rename = "taskPromptGenerated")]
    TaskPromptGenerated { id: String, prompt: String },
    /// Internal response to `prepareSessionLineage`. Routed through the
    /// registry control waiter; never broadcast to a frontend window.
    #[serde(rename = "sessionLineagePrepared")]
    SessionLineagePrepared {
        id: String,
        success: bool,
        #[serde(rename = "executionOwnerConversationId")]
        execution_owner_conversation_id: String,
        #[serde(rename = "processGeneration")]
        process_generation: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        action: Option<String>,
        #[serde(
            rename = "runtimeKind",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        runtime_kind: Option<String>,
        #[serde(
            rename = "runtimeSessionId",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        runtime_session_id: Option<String>,
        #[serde(
            rename = "inputDigest",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        input_digest: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    /// Internal response to `archivePiProjectSwitch`. Routed through the
    /// registry control waiter; never broadcast to a frontend window.
    #[serde(rename = "piProjectSwitchArchived")]
    PiProjectSwitchArchived {
        id: String,
        success: bool,
        #[serde(rename = "conversationId")]
        conversation_id: String,
        #[serde(rename = "executionOwnerConversationId")]
        execution_owner_conversation_id: String,
        #[serde(rename = "processGeneration")]
        process_generation: String,
        #[serde(rename = "inputDigest")]
        input_digest: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        action: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    /// IMPL-019c: OrionBridge tools.invoke result (routed via route_response,
    /// NOT emitted to the window). `ok` carries the canUseTool decision: on
    /// allow, `result` is the approval payload; on deny / lookup-miss, `code` +
    /// `message` describe the refusal. A lookup-miss is an explicit error
    /// (`code: "no_active_canusetool"`) — NEVER a silent default-allow.
    #[serde(rename = "canvasBridgeToolResult")]
    CanvasBridgeToolResult {
        id: String,
        #[serde(default)]
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        result: Option<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        code: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    /// SDK 0.2.45: Subagent task registered
    #[serde(rename = "taskStarted")]
    TaskStarted {
        id: String,
        #[serde(rename = "taskId")]
        task_id: String,
        #[serde(rename = "toolUseId", skip_serializing_if = "Option::is_none", default)]
        tool_use_id: Option<String>,
        #[serde(default)]
        description: String,
        #[serde(rename = "taskType", skip_serializing_if = "Option::is_none", default)]
        task_type: Option<String>,
    },
    /// SDK 0.2.51: Real-time background agent progress
    #[serde(rename = "taskProgress")]
    TaskProgress {
        id: String,
        #[serde(rename = "taskId")]
        task_id: String,
        #[serde(rename = "toolUseId", skip_serializing_if = "Option::is_none", default)]
        tool_use_id: Option<String>,
        #[serde(default)]
        description: String,
        #[serde(rename = "totalTokens", default)]
        total_tokens: u64,
        #[serde(rename = "toolUses", default)]
        tool_uses: u32,
        #[serde(rename = "durationMs", default)]
        duration_ms: u64,
        #[serde(
            rename = "lastToolName",
            skip_serializing_if = "Option::is_none",
            default
        )]
        last_tool_name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        summary: Option<String>,
    },
    /// SDK 0.2.76: Background task completed/failed/stopped
    #[serde(rename = "taskNotification")]
    TaskNotification {
        id: String,
        #[serde(rename = "taskId")]
        task_id: String,
        #[serde(rename = "toolUseId", skip_serializing_if = "Option::is_none", default)]
        tool_use_id: Option<String>,
        #[serde(default)]
        status: String,
        #[serde(default)]
        summary: String,
        #[serde(
            rename = "outputFile",
            skip_serializing_if = "Option::is_none",
            default
        )]
        output_file: Option<String>,
        #[serde(rename = "sessionId", skip_serializing_if = "Option::is_none", default)]
        session_id: Option<String>,
        #[serde(rename = "totalTokens", default)]
        total_tokens: u64,
        #[serde(rename = "toolUses", default)]
        tool_uses: u32,
        #[serde(rename = "durationMs", default)]
        duration_ms: u64,
    },
    /// SDK 0.2.63: Runtime agent discovery results
    #[serde(rename = "agentsDiscovered")]
    AgentsDiscovered {
        id: String,
        agents: Vec<serde_json::Value>,
    },
    /// WFS-agent-folder-unification IMPL-005/IMPL-012: Emitted by the sidecar
    /// after every `initLoader` reconcile (boot + auth-change). Window-broadcast
    /// (no conversationId scope) so the frontend `useAgents` hook can refresh
    /// the agents list without polling. Fields mirror initLoader's
    /// reconciliation summary. `errors` is a JSON array of `{slug, error}`
    /// shapes — opaque to Rust, decoded by the frontend.
    #[serde(rename = "agentsReloaded")]
    AgentsReloaded {
        /// 'boot' | 'auth_change' — telemetry only.
        #[serde(default)]
        cause: Option<String>,
        #[serde(default)]
        scanned: u32,
        #[serde(default)]
        inserted: u32,
        #[serde(default)]
        replaced: u32,
        #[serde(default)]
        deleted: u32,
        #[serde(default)]
        total: u32,
        /// Optional opaque list of `{slug, error}` from the sidecar.
        #[serde(default)]
        errors: Option<serde_json::Value>,
        /// Set when the reconcile threw before producing a summary.
        #[serde(default)]
        error: Option<String>,
    },
    /// WFS-agent-folder-unification IMPL-009: Emitted by the sidecar after the
    /// runtime auto-migration upgrades a legacy `<vault>/.orion/agents/*.md`
    /// layout to the canonical `<vault>/agents/<slug>/` folder layout. Window-
    /// broadcast (no conversationId scope) so the frontend can surface a toast
    /// indicating the migration outcome. Fires on boot AND on auth-change when
    /// the migration produces work or hits an error.
    ///
    /// Emit sites: `src-tauri/sidecar/sdk-runner.mjs:599` (auth-change) and
    /// `src-tauri/sidecar/sdk-runner.mjs:1293` (boot).
    #[serde(rename = "agentMigrationComplete")]
    AgentMigrationComplete {
        /// 'boot' | 'auth_change' — telemetry only.
        #[serde(default)]
        cause: Option<String>,
        #[serde(default)]
        migrated: u32,
        #[serde(default)]
        skipped: u32,
        /// 'migrated' | 'marker_present' | 'dry_run' | 'disabled' | 'error' | 'no_legacy'.
        #[serde(default)]
        reason: Option<String>,
        /// Path to the pre-migration backup directory (when one was created).
        #[serde(default, rename = "backupDir")]
        backup_dir: Option<String>,
        /// Path to the post-migration archive directory (when one was created).
        #[serde(default, rename = "archiveDir")]
        archive_dir: Option<String>,
        /// Set when migration threw or returned `reason: "error"`.
        #[serde(default)]
        error: Option<String>,
    },
    /// VAL-031 (PLAN-byok-credentials phase3-cost-safety): emitted by the
    /// sidecar when a query fails with an auth (401/403/invalid-key) or quota
    /// (quota-exceeded/rate-limit) error AND the failing provider was in BYOK
    /// mode. Window-broadcast (no conversationId scope) so the frontend can
    /// render an in-app banner offering a one-click "use Orion Credits as
    /// fallback for the rest of this session". Detection only — the sidecar
    /// never auto-falls-back (AI-WITH-YOU gate: the banner is the user seam).
    ///
    /// Emitted by `src-tauri/sidecar/engine/pi-query-lifecycle.mjs` for Pi
    /// providers through the shared `query/byok-failure.mjs` classifier.
    #[serde(rename = "byokCredentialFailure")]
    ByokCredentialFailure {
        /// Provider slug whose BYOK key failed (e.g. `"anthropic"`, `"openai"`).
        provider: String,
        /// `"auth"` (401/403/invalid-key) or `"quota"` (quota/rate-limit).
        reason: String,
    },
    /// SDK 0.2.45: Rate limit event — 'rejected' means actually blocked, 'allowed_warning' = close to limit
    #[serde(rename = "rateLimited")]
    RateLimited {
        id: String,
        /// 'allowed_warning' or 'rejected' (we filter out 'allowed' in sidecar)
        #[serde(default)]
        status: Option<String>,
        /// Unix timestamp (SECONDS, not ms!) when rate limit resets
        #[serde(rename = "resetsAt", default)]
        resets_at: Option<f64>,
        /// Type of rate limit hit (five_hour, seven_day, overage, etc.)
        #[serde(rename = "rateLimitType", default)]
        rate_limit_type: Option<String>,
        /// Current utilization fraction (0.0 - 1.0)
        #[serde(default)]
        utilization: Option<f64>,
    },
    // ── CCW (Claude Code Workflows) Events ─────────────────────────────
    // F-003b: Ccw{Flow,Queue,Loop}Update variants renamed to Orion*Update.
    // The 30-day legacy-tag compat aliases were removed 2026-06-11 (F-003b
    // R3 cleanup) — only the canonical `orion*Update` JSON tags deserialize.
    /// CCW flow execution progress update (generic payload — JS shape varies)
    #[serde(rename = "orionFlowUpdate")]
    OrionFlowUpdate {
        id: String,
        #[serde(flatten)]
        payload: serde_json::Value,
    },
    /// CCW queue scheduler progress update (generic payload — JS shape varies)
    #[serde(rename = "orionQueueUpdate")]
    OrionQueueUpdate {
        id: String,
        #[serde(flatten)]
        payload: serde_json::Value,
    },
    /// CCW loop execution progress update (generic payload — JS shape varies)
    #[serde(rename = "orionLoopUpdate")]
    OrionLoopUpdate {
        id: String,
        #[serde(flatten)]
        payload: serde_json::Value,
    },
    /// Background delegation completion (Phase 4: Unified Delegation Pipeline)
    #[serde(rename = "delegationComplete")]
    DelegationComplete {
        id: String,
        #[serde(flatten)]
        payload: serde_json::Value,
    },
    // ── PARA Pipeline Events (Plan F) ───────────────────────────────────
    /// PARA task pipeline stage change (todo→analyzed→planned→executing→reviewing→completed)
    #[serde(rename = "taskPipelineUpdate")]
    TaskPipelineUpdate {
        id: String,
        #[serde(flatten)]
        payload: serde_json::Value,
    },
    /// PARA task incremental progress during execution
    #[serde(rename = "paraTaskProgress")]
    ParaTaskProgress {
        id: String,
        #[serde(flatten)]
        payload: serde_json::Value,
    },
    /// PARA queue scheduler state change
    #[serde(rename = "queueUpdate")]
    QueueUpdate {
        id: String,
        #[serde(flatten)]
        payload: serde_json::Value,
    },
    /// Phase 3 (Billing): Balance warning from Worker post-query check
    #[serde(rename = "balanceWarning")]
    BalanceWarning {
        id: String,
        level: String,
        message: String,
        #[serde(default)]
        balance: Option<i64>,
        #[serde(default)]
        included: Option<i64>,
    },
    /// IMPL-4: Per-run event from a Pi cron job (tool_start, tool_complete,
    /// text_delta, thinking_delta, etc). Emitted by the Pi branch of
    /// cron/executor.mjs via createCronEmit. Forwarded to the frontend over
    /// the `orion://cron/update` channel so CronRunHistory can show a live
    /// event timeline. The `event` field carries the raw SidecarEvent-shaped
    /// payload the Pi SDK emitted; the frontend cronRunEventsStore parses it.
    #[serde(rename = "cronRunEvent")]
    CronRunEvent {
        #[serde(rename = "runId")]
        run_id: String,
        event: serde_json::Value,
    },
    #[serde(rename = "pong")]
    Pong,
    /// Telemetry events from the sidecar (stale session tracking, etc.)
    /// Fire-and-forget — logged but not forwarded to frontend.
    #[serde(rename = "telemetry")]
    Telemetry {
        #[serde(flatten)]
        payload: serde_json::Value,
    },
    /// PostCompact hook result — context summary stored after compaction.
    ///
    /// IMPL-009 (WFS-harness-grade-continuity-2026-05-27): carries an OPTIONAL
    /// structured `continuity` field alongside the existing `summary` string.
    /// The field is gated on the sidecar having both `deps.getContinuityRoot()`
    /// and a persisted record at load time; absent payloads (old shape) keep
    /// working unchanged. Frontend listener tolerates the optional field —
    /// today's `updateContextSummary(conversationId, summary)` IPC remains the
    /// canonical DB-write path. Structured UI rendering of `continuity` is
    /// gated on a future task (post-mockup-approval).
    #[serde(rename = "contextSummaryUpdated")]
    ContextSummaryUpdated {
        id: String,
        #[serde(rename = "conversationId")]
        conversation_id: String,
        summary: String,
        /// IMPL-009: optional structured snapshot of the continuity record
        /// at PostCompact time. UI consumers that don't know about this field
        /// must ignore extra JSON keys (the existing `useNotificationListener`
        /// destructure does — `{conversationId, summary}` ignores extras).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        continuity: Option<ContinuitySnapshot>,
    },
    /// Notification hook — forwarded from SDK Notification hook to frontend
    #[serde(rename = "notification")]
    Notification {
        id: String,
        title: String,
        message: String,
        #[serde(rename = "notificationType")]
        notification_type: String,
    },
    /// Pi model switch event — emitted by switch_model tool
    #[serde(rename = "modelChange")]
    ModelChange {
        id: String,
        provider: String,
        #[serde(rename = "modelId")]
        model_id: String,
        #[serde(rename = "modelName")]
        model_name: String,
        #[serde(
            rename = "previousProvider",
            skip_serializing_if = "Option::is_none",
            default
        )]
        previous_provider: Option<String>,
        #[serde(
            rename = "previousModelId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        previous_model_id: Option<String>,
        source: String,
    },
    /// Agent-bind resolution outcome (Stage D, PLAN-agent-picker-selection-fix).
    /// Emitted by the Pi session host whenever options.agentSlug is set:
    /// resolved=true on a successful bind, resolved=false when the sidecar
    /// silently fell back to the default Orion prompt (unresolved slug, empty
    /// body, or throw).
    #[serde(rename = "agentBindResult")]
    AgentBindResult {
        id: String,
        #[serde(rename = "agentSlug")]
        agent_slug: String,
        resolved: bool,
        #[serde(
            rename = "sourceLayer",
            skip_serializing_if = "Option::is_none",
            default
        )]
        source_layer: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        reason: Option<String>,
    },
    /// IMPL-007: Active-session registry state transition broadcast.
    /// Emitted by the sidecar's `sessions/registry.mjs` whenever a session
    /// transitions between states (running ↔ idle ↔ blocked, plus initial
    /// upsert and remove). NOT emitted on intra-state changes (currentTool
    /// set/clear within the same state — those are too high-frequency to be
    /// worth broadcasting).
    ///
    /// Routed via `broadcast_session_event()` to ALL active windows on the
    /// `orion://sessions/broadcast` channel — this is the cross-conversation
    /// fan-out that powers Command Center's live session rail. Distinct from
    /// `route_event_to_window`, which targets one conversation's window.
    ///
    /// Payload contains only IDs + state + currentTool; never message content.
    #[serde(rename = "sessionBroadcast")]
    SessionBroadcast {
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "conversationId")]
        conversation_id: String,
        /// 'running' | 'idle' | 'blocked' | 'completed'
        state: String,
        /// Current in-flight tool name when state == 'running' (Bash, Read, etc.).
        /// May be null even in 'running' state (between tool calls).
        #[serde(
            rename = "currentTool",
            skip_serializing_if = "Option::is_none",
            default
        )]
        current_tool: Option<String>,
        /// Epoch ms at the time of the state transition.
        at: i64,
    },

    // ── Multica backend port (IMPL-002) ─────────────────────────────────
    /// A new para_task_run row was created. Emitted by the sidecar's
    /// `tasks/runs.mjs::createRun()` via the events bus. Low-frequency —
    /// forwarded to the frontend immediately (no batching).
    ///
    /// Broadcast to ALL windows on `orion://taskRun/created` because a run
    /// is scoped to a task (and task panels can live in any window), not
    /// to a single conversation.
    #[serde(rename = "taskRunCreated")]
    TaskRunCreated {
        #[serde(rename = "runId")]
        run_id: String,
        #[serde(rename = "taskId")]
        task_id: String,
        #[serde(rename = "agentId")]
        agent_id: String,
        /// ISO-8601 when the row was inserted. Populated by the sidecar
        /// so the UI can sort by creation without an extra DB fetch.
        #[serde(skip_serializing_if = "Option::is_none", default)]
        #[serde(rename = "createdAt")]
        created_at: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        source: Option<String>,
    },

    /// A run transitioned from one status to another. Emitted by
    /// `tasks/runs.mjs::updateStatus()` after a successful DB write.
    /// Low-frequency — forwarded immediately (no batching).
    ///
    /// Broadcast to ALL windows on `orion://taskRun/statusChanged`.
    #[serde(rename = "taskRunStatusChanged")]
    TaskRunStatusChanged {
        #[serde(rename = "runId")]
        run_id: String,
        /// 'queued' | 'dispatched' | 'running' | 'completed' | 'failed' | 'cancelled'
        status: String,
        /// Optional previous status for UI animation hints.
        #[serde(skip_serializing_if = "Option::is_none", default)]
        #[serde(rename = "previousStatus")]
        previous_status: Option<String>,
    },

    /// A transcript message was appended to a run. Emitted by
    /// `tasks/message-log.mjs::appendMessage()` on every tool step, thinking
    /// block, text delta, or error.
    ///
    /// HIGH-frequency — dense tool loops can fire 50+ per second. Rust
    /// routing.rs BATCHES these in a 50ms window per run_id and emits
    /// `orion://taskRun/messageAppended` with `{runId, messages: [...]}`
    /// to reduce IPC chatter (plan pre-mortem #5 mitigation).
    ///
    /// Broadcast to ALL windows.
    ///
    /// NOTE: JS field is `type` but serde-internal-tag `tag = "type"` forbids
    /// a variant-field named `type`. The sidecar (sdk-runner.mjs) renames
    /// the inner field to `messageType` when it forwards the bus payload via
    /// `emit()` — see sdk-runner.mjs task-run bridge.
    #[serde(rename = "taskRunMessageAppended")]
    TaskRunMessageAppended {
        #[serde(rename = "runId")]
        run_id: String,
        seq: i64,
        #[serde(rename = "messageType")]
        message_type: String,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        tool: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        #[serde(rename = "inputJson")]
        input_json: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        #[serde(rename = "outputJson")]
        output_json: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        content: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        #[serde(rename = "isError")]
        is_error: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        #[serde(rename = "createdAt")]
        created_at: Option<String>,
    },

    // ── F-003 IR Event Layer (IMPL-004) ─────────────────────────────────
    //
    // These 8 variants receive the normalized payloads produced by
    // `src-tauri/sidecar/engine/event-normalizer.mjs::normalizeCliUnit()`
    // (IMPL-003). They replace the legacy generic-flatten ccw CLI-output
    // payload with typed-per-unit-kind variants so the frontend can route
    // CLI activity (gemini / codex / claude / qwen / opencode) into the
    // right activity-feed lane without parsing the inner `unit` blob.
    //
    // Each variant carries the same three optional context fields:
    //   - `source`             — which CLI produced the unit
    //   - `transactionId`      — correlate with session lineage (G6 columns)
    //   - `subagentSessionId`  — when emitted from a subagent dispatch path
    //
    // Emit wiring: IMPL-005 wraps `executor.mjs` (throttledEmit / flushEmit).
    // Routing: IMPL-004 also adds matching broadcast arms in
    // `registry/routing.rs` on `orion://cli/*` channels.
    //
    // History: F-003 IMPL-006 deleted the legacy `CcwCliOutput` Rust variant
    // (delete-and-alias); the temporary legacy-tag serde alias was removed
    // 2026-06-11 (F-003 R3 cleanup) — only `orionCliOutput` deserializes.
    /// CLI agent text message (final, non-streaming).
    /// Maps from `CliOutputUnit { type: 'agent_message' }`.
    #[serde(rename = "orionAgentMessage")]
    OrionAgentMessage {
        id: String,
        tool: String,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        content: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        meta: Option<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        timestamp: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        source: Option<String>,
        #[serde(
            rename = "transactionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        transaction_id: Option<String>,
        #[serde(
            rename = "subagentSessionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        subagent_session_id: Option<String>,
    },

    /// CLI agent thinking / reasoning trace.
    /// Maps from `CliOutputUnit { type: 'thought' }`.
    #[serde(rename = "orionThought")]
    OrionThought {
        id: String,
        tool: String,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        content: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        meta: Option<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        timestamp: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        source: Option<String>,
        #[serde(
            rename = "transactionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        transaction_id: Option<String>,
        #[serde(
            rename = "subagentSessionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        subagent_session_id: Option<String>,
    },

    /// CLI-internal tool invocation (distinct from SDK `ToolStart` —
    /// this is the external CLI calling its own internal tool).
    /// Maps from `CliOutputUnit { type: 'tool_call' }`.
    #[serde(rename = "orionToolCall")]
    OrionToolCall {
        id: String,
        tool: String,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        content: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        meta: Option<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        timestamp: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        source: Option<String>,
        #[serde(
            rename = "transactionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        transaction_id: Option<String>,
        #[serde(
            rename = "subagentSessionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        subagent_session_id: Option<String>,
    },

    /// CLI-internal tool result.
    /// Maps from `CliOutputUnit { type: 'tool_result' }`.
    #[serde(rename = "orionToolResult")]
    OrionToolResult {
        id: String,
        tool: String,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        content: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        meta: Option<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        timestamp: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        source: Option<String>,
        #[serde(
            rename = "transactionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        transaction_id: Option<String>,
        #[serde(
            rename = "subagentSessionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        subagent_session_id: Option<String>,
    },

    /// CLI progress / status tick (long-running operation heartbeat).
    /// Maps from `CliOutputUnit { type: 'progress' }`.
    #[serde(rename = "orionProgress")]
    OrionProgress {
        id: String,
        tool: String,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        content: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        meta: Option<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        timestamp: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        source: Option<String>,
        #[serde(
            rename = "transactionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        transaction_id: Option<String>,
        #[serde(
            rename = "subagentSessionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        subagent_session_id: Option<String>,
    },

    /// CLI metadata (run-level provenance, model/version banners, etc.).
    /// Maps from `CliOutputUnit { type: 'metadata' }`.
    #[serde(rename = "orionMetadata")]
    OrionMetadata {
        id: String,
        tool: String,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        content: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        meta: Option<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        timestamp: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        source: Option<String>,
        #[serde(
            rename = "transactionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        transaction_id: Option<String>,
        #[serde(
            rename = "subagentSessionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        subagent_session_id: Option<String>,
    },

    /// Raw stdout passthrough — unstructured CLI text that did not match
    /// any other typed unit kind.
    /// Maps from `CliOutputUnit { type: 'stdout' }`.
    #[serde(rename = "orionStdout")]
    OrionStdout {
        id: String,
        tool: String,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        content: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        meta: Option<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        timestamp: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        source: Option<String>,
        #[serde(
            rename = "transactionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        transaction_id: Option<String>,
        #[serde(
            rename = "subagentSessionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        subagent_session_id: Option<String>,
    },

    /// Generic-fallback wrap for unknown / future `CliOutputUnit.type`
    /// values. Carries the full `unit` payload nested (not spread) so
    /// the frontend can render unknown kinds without losing fidelity.
    ///
    /// History: F-003 IMPL-006 deleted the legacy `CcwCliOutput` Rust
    /// variant (delete-and-alias); the temporary legacy-tag serde alias
    /// was removed 2026-06-11 (F-003 R3 cleanup).
    ///
    /// Field shape: `tool` is Optional to accept the older flatten-payload
    /// shape used by IMPL-001 baseline. New emits from IMPL-005's
    /// normalizer always populate `tool`. Unknown extra JSON fields are
    /// ignored (no `#[serde(deny_unknown_fields)]`), which preserves
    /// forward-compat with arbitrary extra keys (e.g. the status/summary
    /// emits from cli-runner.mjs / delegation-manager.mjs).
    #[serde(rename = "orionCliOutput")]
    OrionCliOutput {
        id: String,
        /// Tool name (e.g. "gemini", "codex"). Optional to accept the
        /// legacy `{type, id}` bare fixture from IMPL-001 baseline; new
        /// emits from the IMPL-003 normalizer always populate this.
        #[serde(skip_serializing_if = "Option::is_none", default)]
        tool: Option<String>,
        /// Full nested `CliOutputUnit` object (or any future shape).
        /// Opaque to Rust — decoded by the frontend.
        #[serde(skip_serializing_if = "Option::is_none", default)]
        unit: Option<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none", default)]
        source: Option<String>,
        #[serde(
            rename = "transactionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        transaction_id: Option<String>,
        #[serde(
            rename = "subagentSessionId",
            skip_serializing_if = "Option::is_none",
            default
        )]
        subagent_session_id: Option<String>,
    },
    /// Forward-compatible sentinel for a future event tag unknown to this
    /// Orion build. Readers must consume this before routing or serialization;
    /// known event tags still deserialize through their strict typed fields.
    #[serde(other)]
    Unknown,
}

// =============================================================================
// Event helpers with conversationId (TIGER-7)
// =============================================================================

/// Helper to create event payload with conversationId
#[allow(dead_code)]
pub fn event_payload_with_conversation_id(
    conversation_id: &str,
    payload: serde_json::Value,
) -> serde_json::Value {
    let mut obj = payload.as_object().cloned().unwrap_or_default();
    obj.insert(
        "conversationId".to_string(),
        serde_json::json!(conversation_id),
    );
    serde_json::Value::Object(obj)
}

/// Build a text event payload with conversationId
#[allow(dead_code)]
pub fn text_event_payload(
    conversation_id: &str,
    request_id: &str,
    text: &str,
) -> serde_json::Value {
    serde_json::json!({
        "conversationId": conversation_id,
        "requestId": request_id,
        "text": text
    })
}

/// Build a toolStart event payload with conversationId
#[allow(dead_code)]
pub fn tool_start_event_payload(
    conversation_id: &str,
    request_id: &str,
    tool_name: &str,
    tool_id: &str,
) -> serde_json::Value {
    serde_json::json!({
        "conversationId": conversation_id,
        "requestId": request_id,
        "toolName": tool_name,
        "toolId": tool_id
    })
}

/// Build a toolComplete event payload with conversationId
#[allow(dead_code)]
pub fn tool_complete_event_payload(
    conversation_id: &str,
    request_id: &str,
    tool_id: &str,
    is_error: bool,
) -> serde_json::Value {
    serde_json::json!({
        "conversationId": conversation_id,
        "requestId": request_id,
        "toolId": tool_id,
        "isError": is_error
    })
}

/// Build a complete event payload with conversationId
#[allow(dead_code)]
pub fn complete_event_payload(conversation_id: &str, request_id: &str) -> serde_json::Value {
    serde_json::json!({
        "conversationId": conversation_id,
        "requestId": request_id
    })
}

/// Build an error event payload with conversationId
#[allow(dead_code)]
pub fn error_event_payload(
    conversation_id: &str,
    request_id: &str,
    error: &str,
) -> serde_json::Value {
    serde_json::json!({
        "conversationId": conversation_id,
        "requestId": request_id,
        "error": error
    })
}

// =============================================================================
// T3.1: Protocol Versioning Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_event_deserializes_from_json() {
        let json = r#"{"type":"hello","protocolVersion":3,"processGeneration":42,"profileGeneration":"17","hostRole":"registry","activeDatabasePublicationDigest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sdkVersion":"0.2.37","sidecarVersion":"1.0.0"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::Hello {
                protocol_version,
                process_generation,
                profile_generation,
                host_role,
                active_database_publication_digest,
                sdk_version,
                sidecar_version,
            } => {
                assert_eq!(protocol_version, 3);
                assert_eq!(process_generation, 42);
                assert_eq!(profile_generation, "17");
                assert_eq!(host_role, "registry");
                assert_eq!(
                    active_database_publication_digest,
                    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                );
                assert_eq!(sdk_version, "0.2.37");
                assert_eq!(sidecar_version, "1.0.0");
            }
            _ => panic!("Expected Hello variant"),
        }
    }

    #[test]
    fn ready_event_deserializes_from_json() {
        let json = r#"{"type":"ready","protocolVersion":3,"processGeneration":42,"profileGeneration":"17","hostRole":"registry","activeDatabasePublicationDigest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::Ready {
                protocol_version,
                process_generation,
                profile_generation,
                host_role,
                active_database_publication_digest,
            } => {
                assert_eq!(protocol_version, 3);
                assert_eq!(process_generation, 42);
                assert_eq!(profile_generation, "17");
                assert_eq!(host_role, "registry");
                assert_eq!(
                    active_database_publication_digest,
                    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                );
            }
            _ => panic!("Expected Ready variant"),
        }
    }

    #[test]
    fn sidecar_lineage_prepared_deserializes_from_camel_case_json() {
        let json = r#"{"type":"sessionLineagePrepared","id":"control-1","success":true,"executionOwnerConversationId":"source-conversation","processGeneration":"17","action":"cloned","runtimeKind":"pi","runtimeSessionId":"pi-new","inputDigest":"abc123"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::SessionLineagePrepared {
                id,
                success,
                execution_owner_conversation_id,
                process_generation,
                action,
                runtime_kind,
                runtime_session_id,
                input_digest,
                code,
                message,
            } => {
                assert_eq!(id, "control-1");
                assert!(success);
                assert_eq!(execution_owner_conversation_id, "source-conversation");
                assert_eq!(process_generation, "17");
                assert_eq!(action.as_deref(), Some("cloned"));
                assert_eq!(runtime_kind.as_deref(), Some("pi"));
                assert_eq!(runtime_session_id.as_deref(), Some("pi-new"));
                assert_eq!(input_digest.as_deref(), Some("abc123"));
                assert_eq!(code, None);
                assert_eq!(message, None);
            }
            _ => panic!("Expected SessionLineagePrepared"),
        }
    }

    #[test]
    fn sidecar_lineage_error_requires_and_deserializes_execution_binding() {
        let json = r#"{"type":"sessionLineagePrepared","id":"control-2","success":false,"executionOwnerConversationId":"source-conversation","processGeneration":"17","code":"LINEAGE_CONFLICT","message":"Lineage target conflicts with the requested operation"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::SessionLineagePrepared {
                id,
                success,
                execution_owner_conversation_id,
                process_generation,
                code,
                message,
                ..
            } => {
                assert_eq!(id, "control-2");
                assert!(!success);
                assert_eq!(execution_owner_conversation_id, "source-conversation");
                assert_eq!(process_generation, "17");
                assert_eq!(code.as_deref(), Some("LINEAGE_CONFLICT"));
                assert_eq!(
                    message.as_deref(),
                    Some("Lineage target conflicts with the requested operation")
                );
            }
            _ => panic!("Expected SessionLineagePrepared"),
        }

        for missing_binding in [
            r#"{"type":"sessionLineagePrepared","id":"control-2","success":false,"processGeneration":"17","code":"LINEAGE_CONFLICT","message":"conflict"}"#,
            r#"{"type":"sessionLineagePrepared","id":"control-2","success":false,"executionOwnerConversationId":"source-conversation","code":"LINEAGE_CONFLICT","message":"conflict"}"#,
        ] {
            assert!(
                serde_json::from_str::<SidecarEvent>(missing_binding).is_err(),
                "lineage responses must fail closed without both execution binding fields"
            );
        }
    }

    #[test]
    fn sidecar_project_switch_archived_deserializes_from_camel_case_json() {
        let json = r#"{"type":"piProjectSwitchArchived","id":"project-switch-1","success":true,"conversationId":"source-conversation","executionOwnerConversationId":"source-conversation","processGeneration":"17","inputDigest":"abc123","action":"archived"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::PiProjectSwitchArchived {
                id,
                success,
                conversation_id,
                execution_owner_conversation_id,
                process_generation,
                input_digest,
                action,
                code,
                message,
            } => {
                assert_eq!(id, "project-switch-1");
                assert!(success);
                assert_eq!(conversation_id, "source-conversation");
                assert_eq!(execution_owner_conversation_id, "source-conversation");
                assert_eq!(process_generation, "17");
                assert_eq!(input_digest, "abc123");
                assert_eq!(action.as_deref(), Some("archived"));
                assert_eq!(code, None);
                assert_eq!(message, None);
            }
            _ => panic!("Expected PiProjectSwitchArchived"),
        }
    }

    #[test]
    fn sidecar_project_switch_error_requires_exact_attestation_bindings() {
        let json = r#"{"type":"piProjectSwitchArchived","id":"project-switch-2","success":false,"conversationId":"source-conversation","executionOwnerConversationId":"source-conversation","processGeneration":"17","inputDigest":"abc123","code":"PI_PROJECT_SWITCH_BUSY","message":"project switch is busy"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::PiProjectSwitchArchived {
                id,
                success,
                conversation_id,
                execution_owner_conversation_id,
                process_generation,
                input_digest,
                code,
                message,
                ..
            } => {
                assert_eq!(id, "project-switch-2");
                assert!(!success);
                assert_eq!(conversation_id, "source-conversation");
                assert_eq!(execution_owner_conversation_id, "source-conversation");
                assert_eq!(process_generation, "17");
                assert_eq!(input_digest, "abc123");
                assert_eq!(code.as_deref(), Some("PI_PROJECT_SWITCH_BUSY"));
                assert_eq!(message.as_deref(), Some("project switch is busy"));
            }
            _ => panic!("Expected PiProjectSwitchArchived"),
        }

        for missing_binding in [
            r#"{"type":"piProjectSwitchArchived","id":"project-switch-2","success":false,"executionOwnerConversationId":"source-conversation","processGeneration":"17","inputDigest":"abc123","code":"PI_PROJECT_SWITCH_BUSY","message":"busy"}"#,
            r#"{"type":"piProjectSwitchArchived","id":"project-switch-2","success":false,"conversationId":"source-conversation","processGeneration":"17","inputDigest":"abc123","code":"PI_PROJECT_SWITCH_BUSY","message":"busy"}"#,
            r#"{"type":"piProjectSwitchArchived","id":"project-switch-2","success":false,"conversationId":"source-conversation","executionOwnerConversationId":"source-conversation","inputDigest":"abc123","code":"PI_PROJECT_SWITCH_BUSY","message":"busy"}"#,
        ] {
            assert!(
                serde_json::from_str::<SidecarEvent>(missing_binding).is_err(),
                "project-switch responses must fail closed without full attestation bindings"
            );
        }
    }

    #[test]
    fn hello_event_version_mismatch_still_parses() {
        let json = r#"{"type":"hello","protocolVersion":99,"processGeneration":42,"profileGeneration":"17","hostRole":"registry","activeDatabasePublicationDigest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sdkVersion":"9.9.9","sidecarVersion":"2.0.0"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::Hello {
                protocol_version, ..
            } => {
                assert_eq!(protocol_version, 99);
                assert_ne!(protocol_version, SUPPORTED_PROTOCOL_VERSION);
            }
            _ => panic!("Expected Hello variant"),
        }
    }

    #[test]
    fn hello_event_with_missing_fields_fails() {
        let json = r#"{"type":"hello","protocolVersion":3,"processGeneration":42,"profileGeneration":"17","hostRole":"registry","activeDatabasePublicationDigest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sdkVersion":"0.2.37"}"#;
        let result: Result<SidecarEvent, _> = serde_json::from_str(json);
        assert!(
            result.is_err(),
            "Missing sidecarVersion should fail deserialization"
        );
    }

    #[test]
    fn autopilot_control_acknowledgments_deserialize_with_extra_metadata() {
        let cases = [
            (
                r#"{"type":"autopilotFired","id":"ctl_fire","success":true,"autopilotId":"auto_1","autopilotRunId":"arun_1","status":"proposed"}"#,
                "fire",
            ),
            (
                r#"{"type":"autopilotProposalAccepted","id":"ctl_accept","success":true,"autopilotRunId":"arun_1","taskId":"task_1","taskRunId":"run_1"}"#,
                "accept",
            ),
            (
                r#"{"type":"autopilotProposalDismissed","id":"ctl_dismiss","success":true,"autopilotRunId":"arun_2"}"#,
                "dismiss",
            ),
        ];

        for (json, expected) in cases {
            let event: SidecarEvent = serde_json::from_str(json).unwrap();
            match (expected, event) {
                ("fire", SidecarEvent::AutopilotFired { id, success, error }) => {
                    assert_eq!(id, "ctl_fire");
                    assert!(success);
                    assert!(error.is_none());
                }
                ("accept", SidecarEvent::AutopilotProposalAccepted { id, success, error }) => {
                    assert_eq!(id, "ctl_accept");
                    assert!(success);
                    assert!(error.is_none());
                }
                ("dismiss", SidecarEvent::AutopilotProposalDismissed { id, success, error }) => {
                    assert_eq!(id, "ctl_dismiss");
                    assert!(success);
                    assert!(error.is_none());
                }
                _ => panic!("unexpected autopilot acknowledgment variant"),
            }
        }
    }

    #[test]
    fn autopilot_control_failure_acknowledgment_preserves_error() {
        let json = r#"{"type":"autopilotProposalAccepted","id":"ctl_fail","success":false,"error":"proposal not found","autopilotRunId":"missing"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::AutopilotProposalAccepted { id, success, error } => {
                assert_eq!(id, "ctl_fail");
                assert!(!success);
                assert_eq!(error.as_deref(), Some("proposal not found"));
            }
            _ => panic!("Expected AutopilotProposalAccepted variant"),
        }
    }

    #[test]
    fn autopilot_control_acknowledgment_requires_success_field() {
        let json = r#"{"type":"autopilotFired","id":"ctl_missing"}"#;
        let result: Result<SidecarEvent, _> = serde_json::from_str(json);
        assert!(result.is_err(), "Missing success must fail deserialization");
    }

    #[test]
    fn supported_protocol_version_is_3() {
        assert_eq!(SUPPORTED_PROTOCOL_VERSION, 3);
    }

    #[test]
    fn agent_bind_result_deserializes_from_sidecar_json() {
        // Stage D (PLAN-agent-picker-selection-fix): exact Pi bind-result shape.
        let json = r#"{"type":"agentBindResult","id":"req_1","agentSlug":"librarian","resolved":false,"sourceLayer":null,"reason":"not found in builtin layer; vault layer unavailable (ORION_VAULT_ROOT unset)"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::AgentBindResult {
                id,
                agent_slug,
                resolved,
                source_layer,
                reason,
            } => {
                assert_eq!(id, "req_1");
                assert_eq!(agent_slug, "librarian");
                assert!(!resolved);
                assert_eq!(source_layer, None);
                assert!(reason.unwrap().contains("not found in builtin layer"));
            }
            _ => panic!("Expected AgentBindResult"),
        }
    }

    #[test]
    fn agent_bind_result_success_omits_optional_fields() {
        // Success emission carries nulls for sourceLayer/reason or omits them;
        // serde `default` must tolerate both.
        let json = r#"{"type":"agentBindResult","id":"req_2","agentSlug":"scribe","resolved":true,"sourceLayer":"vault"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::AgentBindResult {
                resolved,
                source_layer,
                reason,
                ..
            } => {
                assert!(resolved);
                assert_eq!(source_layer.as_deref(), Some("vault"));
                assert_eq!(reason, None);
            }
            _ => panic!("Expected AgentBindResult"),
        }
    }

    #[test]
    fn project_context_change_created_deserializes_from_pi_emit() {
        // Regression: the Pi producer (engine/pi-hooks.mjs) emitted a NESTED
        // `{ project: { slug, name, path } }`, which failed to deserialize —
        // manager.rs logged "Failed to parse event" and dropped it, so the UI
        // stopped auto-switching to the project the agent just created.
        // This is the EXACT shape createProjectDetectMiddleware now emits.
        let json = r#"{"type":"projectContextChange","id":"req_1","conversationId":"conv_1","projectPath":"/Users/x/Orion/vaults/uid/Projects/my-proj","projectSlug":"my-proj","projectName":"My Project","action":"created"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::ProjectContextChange {
                id,
                project_path,
                project_slug,
                action,
            } => {
                assert_eq!(id, "req_1");
                assert_eq!(project_path, "/Users/x/Orion/vaults/uid/Projects/my-proj");
                assert_eq!(project_slug, "my-proj");
                assert_eq!(action, "created");
            }
            _ => panic!("Expected ProjectContextChange"),
        }
    }

    #[test]
    fn project_context_change_deserializes_from_pi_emit() {
        // engine/pi-hooks.mjs emits this flat field set for Rust routing.
        let json = r#"{"type":"projectContextChange","id":"req_2","conversationId":"conv_2","projectPath":"/vault/Projects/other","projectSlug":"other","action":"updated"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::ProjectContextChange {
                project_slug,
                action,
                ..
            } => {
                assert_eq!(project_slug, "other");
                assert_eq!(action, "updated");
            }
            _ => panic!("Expected ProjectContextChange"),
        }
    }

    #[test]
    fn project_context_change_nested_project_shape_fails() {
        // Locks the bug shut: the pre-fix Pi payload MUST NOT deserialize.
        // If this ever starts passing, the flat-field contract was weakened
        // (e.g. someone added #[serde(default)]) and the silent-drop failure
        // mode is back.
        let json = r#"{"type":"projectContextChange","id":"req_3","project":{"slug":"my-proj","name":"My Project","path":"/vault/Projects/my-proj"}}"#;
        let result: Result<SidecarEvent, _> = serde_json::from_str(json);
        assert!(
            result.is_err(),
            "Nested `project` payload must fail — it is the silent-drop regression"
        );
    }

    #[test]
    fn test_agents_discovered_deserialization() {
        let json = r#"{"type":"agentsDiscovered","id":"req_1","agents":[{"name":"analyst","description":"Data analysis"}]}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::AgentsDiscovered { id, agents } => {
                assert_eq!(id, "req_1");
                assert_eq!(agents.len(), 1);
            }
            _ => panic!("Expected AgentsDiscovered"),
        }
    }

    #[test]
    fn test_agents_discovered_empty_agents_list() {
        let json = r#"{"type":"agentsDiscovered","id":"req_2","agents":[]}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::AgentsDiscovered { id, agents } => {
                assert_eq!(id, "req_2");
                assert!(agents.is_empty());
            }
            _ => panic!("Expected AgentsDiscovered"),
        }
    }

    #[test]
    fn test_agents_discovered_multiple_agents() {
        let json = r#"{"type":"agentsDiscovered","id":"req_3","agents":[{"name":"analyst","description":"Data analysis"},{"name":"coder","description":"Writes code"},{"name":"reviewer","description":""}]}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::AgentsDiscovered { id, agents } => {
                assert_eq!(id, "req_3");
                assert_eq!(agents.len(), 3);
            }
            _ => panic!("Expected AgentsDiscovered"),
        }
    }

    // IMPL-012 (WFS-agent-folder-unification): AgentsReloaded variant tests.
    // The sidecar emits this on every initLoader reconcile (boot + auth-change)
    // and routing.rs broadcasts it to ALL windows on `orion://agents/reloaded`.
    #[test]
    fn test_agents_reloaded_full_deserialization() {
        let json = r#"{"type":"agentsReloaded","cause":"boot","scanned":35,"inserted":35,"replaced":0,"deleted":0,"total":35,"errors":[]}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::AgentsReloaded {
                cause,
                scanned,
                inserted,
                replaced,
                deleted,
                total,
                errors,
                error,
            } => {
                assert_eq!(cause, Some("boot".to_string()));
                assert_eq!(scanned, 35);
                assert_eq!(inserted, 35);
                assert_eq!(replaced, 0);
                assert_eq!(deleted, 0);
                assert_eq!(total, 35);
                assert!(errors.is_some());
                assert!(error.is_none());
            }
            _ => panic!("Expected AgentsReloaded"),
        }
    }

    #[test]
    fn test_agents_reloaded_minimal_deserialization() {
        // Sidecar emits a minimal payload when neither built-in nor vault dir
        // is present (no-op reconcile).
        let json = r#"{"type":"agentsReloaded","cause":"boot","scanned":0,"inserted":0,"replaced":0,"deleted":0,"errors":[]}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::AgentsReloaded {
                cause,
                scanned,
                total,
                ..
            } => {
                assert_eq!(cause, Some("boot".to_string()));
                assert_eq!(scanned, 0);
                assert_eq!(total, 0); // defaulted
            }
            _ => panic!("Expected AgentsReloaded"),
        }
    }

    #[test]
    fn test_agents_reloaded_error_path() {
        // Sidecar emits this shape when the reconcile throws.
        let json = r#"{"type":"agentsReloaded","cause":"auth_change","error":"DB locked"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::AgentsReloaded {
                cause,
                error,
                scanned,
                ..
            } => {
                assert_eq!(cause, Some("auth_change".to_string()));
                assert_eq!(error, Some("DB locked".to_string()));
                assert_eq!(scanned, 0); // defaulted on error path
            }
            _ => panic!("Expected AgentsReloaded"),
        }
    }

    // TASK-004 (model-catalog-sot): the `complete` event carries an OPTIONAL
    // contextWindow so the live gauge matches the Pi route that actually ran.
    #[test]
    fn test_complete_event_with_context_window_round_trips() {
        let json = r#"{"type":"complete","id":"req_1","sessionId":"s1","costUsd":0.1,"tokenCount":1000,"durationMs":500,"traceId":null,"model":"openai/gpt-5.4","contextWindow":1050000}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::Complete {
                ref context_window,
                ref model,
                ..
            } => {
                assert_eq!(*context_window, Some(1_050_000));
                assert_eq!(*model, Some("openai/gpt-5.4".to_string()));
            }
            _ => panic!("Expected Complete variant"),
        }
        // Re-serialize and confirm the camelCase wire key is present.
        let value = serde_json::to_value(&event).unwrap();
        assert_eq!(value["contextWindow"], serde_json::json!(1_050_000));
    }

    #[test]
    fn test_complete_event_without_context_window_still_deserializes() {
        // An older sidecar (or any non-emitting path) omits contextWindow — the
        // Option<i64> field defaults to None, NOT a deserialization failure.
        let json = r#"{"type":"complete","id":"req_2","sessionId":"s2","costUsd":0.0,"tokenCount":0,"durationMs":1,"traceId":null}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::Complete { context_window, .. } => {
                assert_eq!(context_window, None);
            }
            _ => panic!("Expected Complete variant"),
        }
        // skip_serializing_if = Option::is_none → the key is absent when None.
        let value = serde_json::to_value(&event).unwrap();
        assert!(
            value.get("contextWindow").is_none(),
            "contextWindow must be omitted when None"
        );
    }

    // arch-001 fix: AgentMigrationComplete variant tests.
    // The sidecar emits this on first-boot legacy `<vault>/.orion/agents/*.md`
    // upgrade and on auth-change. routing.rs broadcasts on `orion://agents/migrated`.
    #[test]
    fn test_agent_migration_complete_full_deserialization() {
        let json = r#"{"type":"agentMigrationComplete","cause":"boot","migrated":3,"skipped":0,"reason":"migrated","backupDir":"/tmp/v/.orion/agents/.backup-2026-04-30T11-50-00Z","archiveDir":"/tmp/v/.orion/agents/.archived-pre-migration/2026-04-30T11-50-00Z"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::AgentMigrationComplete {
                cause,
                migrated,
                skipped,
                reason,
                backup_dir,
                archive_dir,
                error,
            } => {
                assert_eq!(cause, Some("boot".to_string()));
                assert_eq!(migrated, 3);
                assert_eq!(skipped, 0);
                assert_eq!(reason, Some("migrated".to_string()));
                assert!(backup_dir.is_some());
                assert!(archive_dir.is_some());
                assert!(error.is_none());
            }
            _ => panic!("Expected AgentMigrationComplete"),
        }
    }

    #[test]
    fn test_agent_migration_complete_error_path() {
        // Sidecar emits this shape when migration throws.
        let json = r#"{"type":"agentMigrationComplete","cause":"auth_change","reason":"error","error":"copyFile EACCES"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::AgentMigrationComplete {
                cause,
                migrated,
                skipped,
                reason,
                backup_dir,
                archive_dir,
                error,
            } => {
                assert_eq!(cause, Some("auth_change".to_string()));
                assert_eq!(migrated, 0); // defaulted
                assert_eq!(skipped, 0);
                assert_eq!(reason, Some("error".to_string()));
                assert!(backup_dir.is_none());
                assert!(archive_dir.is_none());
                assert_eq!(error, Some("copyFile EACCES".to_string()));
            }
            _ => panic!("Expected AgentMigrationComplete"),
        }
    }

    #[test]
    fn test_rate_limited_deserialization() {
        let json = r#"{"type":"rateLimited","id":"req_1","status":"rejected","resetsAt":1741900000.0,"rateLimitType":"five_hour","utilization":1.0}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::RateLimited {
                id,
                status,
                resets_at,
                rate_limit_type,
                utilization,
            } => {
                assert_eq!(id, "req_1");
                assert_eq!(status, Some("rejected".to_string()));
                assert!(resets_at.unwrap() > 1_000_000_000.0);
                assert_eq!(rate_limit_type, Some("five_hour".to_string()));
                assert!((utilization.unwrap() - 1.0).abs() < f64::EPSILON);
            }
            _ => panic!("Expected RateLimited"),
        }
    }

    #[test]
    fn test_rate_limited_minimal_deserialization() {
        let json = r#"{"type":"rateLimited","id":"req_2"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::RateLimited {
                id,
                status,
                resets_at,
                ..
            } => {
                assert_eq!(id, "req_2");
                assert!(status.is_none());
                assert!(resets_at.is_none());
            }
            _ => panic!("Expected RateLimited"),
        }
    }

    #[test]
    fn test_rate_limited_allowed_warning_deserialization() {
        let json = r#"{"type":"rateLimited","id":"req_4","status":"allowed_warning","utilization":0.85,"rateLimitType":"seven_day"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::RateLimited {
                id,
                status,
                resets_at,
                rate_limit_type,
                utilization,
            } => {
                assert_eq!(id, "req_4");
                assert_eq!(status, Some("allowed_warning".to_string()));
                assert!(resets_at.is_none());
                assert_eq!(rate_limit_type, Some("seven_day".to_string()));
                assert!((utilization.unwrap() - 0.85).abs() < f64::EPSILON);
            }
            _ => panic!("Expected RateLimited"),
        }
    }

    #[test]
    fn test_balance_warning_deserialization() {
        let json = r#"{"type":"balanceWarning","id":"req_5","level":"critical","message":"Only 50 credits remaining.","balance":50,"included":5000}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::BalanceWarning {
                id,
                level,
                message,
                balance,
                included,
            } => {
                assert_eq!(id, "req_5");
                assert_eq!(level, "critical");
                assert_eq!(message, "Only 50 credits remaining.");
                assert_eq!(balance, Some(50));
                assert_eq!(included, Some(5000));
            }
            _ => panic!("Expected BalanceWarning"),
        }
    }

    #[test]
    fn test_balance_warning_without_optional_fields() {
        let json = r#"{"type":"balanceWarning","id":"req_6","level":"exhausted","message":"Credits exhausted."}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::BalanceWarning {
                id,
                level,
                message,
                balance,
                included,
            } => {
                assert_eq!(id, "req_6");
                assert_eq!(level, "exhausted");
                assert_eq!(message, "Credits exhausted.");
                assert!(balance.is_none());
                assert!(included.is_none());
            }
            _ => panic!("Expected BalanceWarning"),
        }
    }

    // ── IMPL-007: SessionBroadcast deserialization tests ─────────────────

    #[test]
    fn test_session_broadcast_full() {
        let json = r#"{"type":"sessionBroadcast","sessionId":"sess_abc","conversationId":"conv_xyz","state":"running","currentTool":"Bash","at":1734567890000}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::SessionBroadcast {
                session_id,
                conversation_id,
                state,
                current_tool,
                at,
            } => {
                assert_eq!(session_id, "sess_abc");
                assert_eq!(conversation_id, "conv_xyz");
                assert_eq!(state, "running");
                assert_eq!(current_tool, Some("Bash".to_string()));
                assert_eq!(at, 1734567890000);
            }
            _ => panic!("Expected SessionBroadcast"),
        }
    }

    #[test]
    fn test_session_broadcast_without_current_tool() {
        // currentTool is optional — registry sends null (or omits) when no tool
        // is in flight or when state is idle/blocked.
        let json = r#"{"type":"sessionBroadcast","sessionId":"sess_abc","conversationId":"conv_xyz","state":"idle","at":1734567890000}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::SessionBroadcast {
                state,
                current_tool,
                ..
            } => {
                assert_eq!(state, "idle");
                assert!(current_tool.is_none());
            }
            _ => panic!("Expected SessionBroadcast"),
        }
    }

    #[test]
    fn test_session_broadcast_serializes_to_camel_case() {
        // Symmetry check: serialize emits camelCase keys (matches sidecar IPC
        // naming convention rule).
        let event = SidecarEvent::SessionBroadcast {
            session_id: "s1".to_string(),
            conversation_id: "c1".to_string(),
            state: "blocked".to_string(),
            current_tool: None,
            at: 1_000_000_000,
        };
        let json = serde_json::to_string(&event).unwrap();
        assert!(json.contains(r#""type":"sessionBroadcast""#));
        assert!(json.contains(r#""sessionId":"s1""#));
        assert!(json.contains(r#""conversationId":"c1""#));
        assert!(json.contains(r#""state":"blocked""#));
        // currentTool is None → skipped
        assert!(!json.contains(r#""currentTool""#));
    }

    // ── ISS-20260424-001 (Tier 1): Error variant upstream fields ──────────

    #[test]
    fn sidecar_events_error_serde_pi_path_roundtrip() {
        // Pi engine emits upstream fields — they must round-trip through
        // serde with camelCase keys on the wire and snake_case field access
        // in Rust.
        let event = SidecarEvent::Error {
            id: "req_42".to_string(),
            code: "PROVIDER_ERROR".to_string(),
            message: "Provider error (google/gemini-3.1-pro): Invalid JSON payload".to_string(),
            recoverable: true,
            upstream_error_message: Some(
                "Invalid JSON payload received. Unknown name \"$ref\"".to_string(),
            ),
            upstream_error_code: Some("PROVIDER_ERROR".to_string()),
            provider: Some("google".to_string()),
            model: Some("gemini-3.1-pro-preview".to_string()),
            diagnostic: Some(ToolSurfaceDiagnostic {
                registration_version: Some(1),
                stage: Some("pi-session:fresh".to_string()),
                route: Some("google/gemini-3.1-pro-preview".to_string()),
                api_family: Some("google-generative-ai".to_string()),
                expected_tool_count: 2,
                registered_tool_count: 0,
                active_tool_count: 0,
                sdk_tool_count: 0,
                tool_name_fingerprint: "abc123".to_string(),
                tool_names: vec!["read".to_string(), "mcp__orion__query_para".to_string()],
                cache_reuse: false,
            }),
        };

        // Serialize — verify camelCase keys on the wire.
        let json = serde_json::to_string(&event).unwrap();
        assert!(json.contains(r#""type":"error""#));
        assert!(json.contains(r#""upstreamErrorMessage":"#));
        assert!(json.contains(r#""upstreamErrorCode":"PROVIDER_ERROR""#));
        assert!(json.contains(r#""provider":"google""#));
        assert!(json.contains(r#""model":"gemini-3.1-pro-preview""#));

        // Round-trip — deserialize the emitted JSON back into the variant.
        let parsed: SidecarEvent = serde_json::from_str(&json).unwrap();
        match parsed {
            SidecarEvent::Error {
                id,
                code,
                message,
                recoverable,
                upstream_error_message,
                upstream_error_code,
                provider,
                model,
                diagnostic,
            } => {
                assert_eq!(id, "req_42");
                assert_eq!(code, "PROVIDER_ERROR");
                assert!(message.contains("Invalid JSON payload"));
                assert!(recoverable);
                assert_eq!(
                    upstream_error_message.as_deref(),
                    Some("Invalid JSON payload received. Unknown name \"$ref\"")
                );
                assert_eq!(upstream_error_code.as_deref(), Some("PROVIDER_ERROR"));
                assert_eq!(provider.as_deref(), Some("google"));
                assert_eq!(model.as_deref(), Some("gemini-3.1-pro-preview"));
                assert_eq!(diagnostic.unwrap().expected_tool_count, 2);
            }
            _ => panic!("Expected SidecarEvent::Error variant"),
        }
    }

    #[test]
    fn sidecar_events_error_serde_claude_path_no_upstream_fields() {
        // Claude SDK error path does NOT populate upstream fields — the JSON
        // on the wire omits them entirely and deserialization must succeed.
        let json = r#"{"type":"error","id":"req_1","code":"PI_AGENT_ERROR","message":"boom","recoverable":false}"#;
        let parsed: SidecarEvent = serde_json::from_str(json).unwrap();
        match parsed {
            SidecarEvent::Error {
                id,
                code,
                message,
                recoverable,
                upstream_error_message,
                upstream_error_code,
                provider,
                model,
                diagnostic,
            } => {
                assert_eq!(id, "req_1");
                assert_eq!(code, "PI_AGENT_ERROR");
                assert_eq!(message, "boom");
                assert!(!recoverable);
                assert!(upstream_error_message.is_none());
                assert!(upstream_error_code.is_none());
                assert!(provider.is_none());
                assert!(model.is_none());
                assert!(diagnostic.is_none());
            }
            _ => panic!("Expected SidecarEvent::Error variant"),
        }
    }

    #[test]
    fn permission_request_preserves_canonical_pi_identity_and_scope() {
        let json = r#"{
            "type":"permissionRequest",
            "id":"req-pi",
            "requestId":"perm-pi",
            "toolName":"mcp__slack__send_message",
            "toolKey":"mcp__slack__send_message",
            "serverName":"slack",
            "projectPath":"/workspace/project",
            "accessMode":"sandboxed",
            "input":{"channel":"general"},
            "dangerLevel":"high",
            "dangerPatterns":[],
            "conversationId":"conv-pi"
        }"#;
        let parsed: SidecarEvent = serde_json::from_str(json).unwrap();
        match parsed {
            SidecarEvent::PermissionRequest {
                tool_name,
                tool_key,
                server_name,
                project_path,
                access_mode,
                ..
            } => {
                assert_eq!(tool_name, "mcp__slack__send_message");
                assert_eq!(tool_key.as_deref(), Some("mcp__slack__send_message"));
                assert_eq!(server_name.as_deref(), Some("slack"));
                assert_eq!(project_path.as_deref(), Some("/workspace/project"));
                assert_eq!(access_mode.as_deref(), Some("sandboxed"));
            }
            _ => panic!("Expected PermissionRequest"),
        }
    }

    #[test]
    fn sidecar_events_error_serde_skips_none_upstream_on_serialize() {
        // When the upstream fields are None, they MUST be skipped on
        // serialize — guarded by #[serde(skip_serializing_if = "Option::is_none")].
        // This prevents noise on the Claude error path's wire payload.
        let event = SidecarEvent::Error {
            id: "req_2".to_string(),
            code: "CLAUDE_ERROR".to_string(),
            message: "claude boom".to_string(),
            recoverable: false,
            upstream_error_message: None,
            upstream_error_code: None,
            provider: None,
            model: None,
            diagnostic: None,
        };
        let json = serde_json::to_string(&event).unwrap();
        assert!(!json.contains("upstreamErrorMessage"));
        assert!(!json.contains("upstreamErrorCode"));
        assert!(!json.contains(r#""provider""#));
        assert!(!json.contains(r#""model""#));
    }

    // ── IMPL-009: ContextSummaryUpdated optional `continuity` field ───────
    // (WFS-harness-grade-continuity-2026-05-27)

    #[test]
    fn context_summary_updated_old_payload_no_continuity_deserializes() {
        // Old shape (no `continuity` field) must deserialize cleanly — back-compat
        // with every sidecar that hasn't been upgraded to emit the structured
        // snapshot. The default-skip serde attribute makes `continuity` optional.
        let json = r#"{"type":"contextSummaryUpdated","id":"req_1","conversationId":"conv_1","summary":"hello"}"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::ContextSummaryUpdated {
                id,
                conversation_id,
                summary,
                continuity,
            } => {
                assert_eq!(id, "req_1");
                assert_eq!(conversation_id, "conv_1");
                assert_eq!(summary, "hello");
                assert!(continuity.is_none());
            }
            _ => panic!("Expected ContextSummaryUpdated"),
        }
    }

    #[test]
    fn context_summary_updated_new_payload_with_continuity_deserializes() {
        // New shape — full structured snapshot. Field names are camelCase on
        // the wire per sdk-ipc-naming-convention.md.
        let json = r#"{
            "type":"contextSummaryUpdated",
            "id":"req_2",
            "conversationId":"conv_2",
            "summary":"hello",
            "continuity":{
                "currentObjective":"Ship IMPL-009",
                "userDirectives":["Persist before emit","Keep payload back-compat"],
                "decisions":[{"id":"d-1","text":"Use Option<T>","source":"assistant","ts":"2026-05-27T00:00:00Z"}],
                "pendingActions":[{"id":"a-1","text":"Write tests","owner":"agent","status":"in_progress"}],
                "openQuestions":[],
                "filesTouched":[{"path":"src-tauri/src/sidecar/events.rs","operations":["edit"],"lastTouchedAt":"2026-05-27T00:00:00Z"}],
                "verification":[{"command":"cargo check","status":"passed","ts":"2026-05-27T00:00:00Z"}],
                "compactSummaries":[{"trigger":"auto","engine":"claude","summary":"prior turn","ts":"2026-05-27T00:00:00Z"}],
                "compactEvents":[{"phase":"start","engine":"claude","trigger":"auto","ts":"2026-05-27T00:00:00Z"}],
                "updatedAt":"2026-05-27T00:00:00Z"
            }
        }"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::ContextSummaryUpdated {
                id,
                conversation_id,
                summary,
                continuity,
            } => {
                assert_eq!(id, "req_2");
                assert_eq!(conversation_id, "conv_2");
                assert_eq!(summary, "hello");
                let snap = continuity.expect("continuity should be Some");
                assert_eq!(snap.current_objective.as_deref(), Some("Ship IMPL-009"));
                assert_eq!(snap.user_directives.len(), 2);
                assert_eq!(snap.decisions.len(), 1);
                assert_eq!(snap.pending_actions.len(), 1);
                assert!(snap.open_questions.is_empty());
                assert_eq!(snap.files_touched.len(), 1);
                assert_eq!(snap.verification.len(), 1);
                assert_eq!(snap.compact_summaries.len(), 1);
                assert_eq!(snap.compact_events.len(), 1);
                assert_eq!(snap.updated_at.as_deref(), Some("2026-05-27T00:00:00Z"));
            }
            _ => panic!("Expected ContextSummaryUpdated"),
        }
    }

    #[test]
    fn context_summary_updated_partial_continuity_deserializes() {
        // Realistic partial-snapshot path: PostCompact emit may include only the
        // fields that have values. Empty arrays + missing optionals must default.
        let json = r#"{
            "type":"contextSummaryUpdated",
            "id":"req_3",
            "conversationId":"conv_3",
            "summary":"hi",
            "continuity":{"currentObjective":"Test partials"}
        }"#;
        let event: SidecarEvent = serde_json::from_str(json).unwrap();
        match event {
            SidecarEvent::ContextSummaryUpdated { continuity, .. } => {
                let snap = continuity.expect("continuity should be Some");
                assert_eq!(snap.current_objective.as_deref(), Some("Test partials"));
                assert!(snap.user_directives.is_empty());
                assert!(snap.decisions.is_empty());
                assert!(snap.updated_at.is_none());
            }
            _ => panic!("Expected ContextSummaryUpdated"),
        }
    }

    #[test]
    fn context_summary_updated_serializes_without_continuity_when_none() {
        // When continuity is None, the field MUST be skipped on serialize so the
        // wire payload is byte-identical to the pre-IMPL-009 shape. Old consumers
        // pattern-match on `{summary}` alone — extra fields are tolerated but
        // omission is the strongest back-compat signal.
        let event = SidecarEvent::ContextSummaryUpdated {
            id: "req_4".to_string(),
            conversation_id: "conv_4".to_string(),
            summary: "no-continuity".to_string(),
            continuity: None,
        };
        let json = serde_json::to_string(&event).unwrap();
        assert!(json.contains(r#""type":"contextSummaryUpdated""#));
        assert!(json.contains(r#""id":"req_4""#));
        assert!(json.contains(r#""conversationId":"conv_4""#));
        assert!(json.contains(r#""summary":"no-continuity""#));
        assert!(!json.contains(r#""continuity""#));
    }

    #[test]
    fn context_summary_updated_serializes_continuity_with_camel_case() {
        // Serialize emits camelCase keys for the snapshot (mirrors sdk-ipc
        // naming convention). Empty arrays/None options are skipped.
        let snap = ContinuitySnapshot {
            current_objective: Some("Verify snake→camel rename".to_string()),
            user_directives: vec!["one".to_string()],
            decisions: vec![],
            pending_actions: vec![],
            open_questions: vec![],
            files_touched: vec![serde_json::json!({"path":"foo.rs","operations":["edit"]})],
            verification: vec![],
            compact_summaries: vec![],
            compact_events: vec![],
            updated_at: Some("2026-05-27T00:00:00Z".to_string()),
        };
        let event = SidecarEvent::ContextSummaryUpdated {
            id: "req_5".to_string(),
            conversation_id: "conv_5".to_string(),
            summary: "with-snap".to_string(),
            continuity: Some(snap),
        };
        let json = serde_json::to_string(&event).unwrap();
        assert!(json.contains(r#""currentObjective":"Verify snake→camel rename""#));
        assert!(json.contains(r#""userDirectives":["one"]"#));
        assert!(json.contains(r#""filesTouched""#));
        assert!(json.contains(r#""updatedAt":"2026-05-27T00:00:00Z""#));
        // Defaulted/empty fields must be skipped.
        assert!(!json.contains(r#""decisions""#));
        assert!(!json.contains(r#""pendingActions""#));
        assert!(!json.contains(r#""openQuestions""#));
        assert!(!json.contains(r#""verification""#));
        assert!(!json.contains(r#""compactSummaries""#));
        assert!(!json.contains(r#""compactEvents""#));
    }

    #[test]
    fn context_summary_updated_round_trip_through_serde_preserves_snapshot() {
        let snap = ContinuitySnapshot {
            current_objective: Some("Round trip".to_string()),
            user_directives: vec!["d1".to_string(), "d2".to_string()],
            decisions: vec![serde_json::json!({"text":"choice","source":"system"})],
            pending_actions: vec![],
            open_questions: vec![],
            files_touched: vec![],
            verification: vec![],
            compact_summaries: vec![],
            compact_events: vec![],
            updated_at: None,
        };
        let event = SidecarEvent::ContextSummaryUpdated {
            id: "req_6".to_string(),
            conversation_id: "conv_6".to_string(),
            summary: "rt".to_string(),
            continuity: Some(snap),
        };
        let json = serde_json::to_string(&event).unwrap();
        let parsed: SidecarEvent = serde_json::from_str(&json).unwrap();
        match parsed {
            SidecarEvent::ContextSummaryUpdated { continuity, .. } => {
                let s = continuity.expect("Some");
                assert_eq!(s.current_objective.as_deref(), Some("Round trip"));
                assert_eq!(s.user_directives, vec!["d1".to_string(), "d2".to_string()]);
                assert_eq!(s.decisions.len(), 1);
            }
            _ => panic!("Expected ContextSummaryUpdated"),
        }
    }
}
