//! IPC Types for sidecar communication
//!
//! Contains all serializable types used in the JSON-line protocol between
//! the Rust host and Node.js sidecar process.
//!
//! CRITICAL: SidecarEvent type names must be camelCase for IPC compatibility.
//! SidecarCommand type names use snake_case.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolAccessRuleSnapshot {
    pub tool_key: String,
    pub decision: String,
    pub scope_kind: String,
    pub project_path: String,
}

/// #587 Phase C2 (D2): one active, operation-bound path grant in the query
/// authority. Field ORDER is part of the rule-generation digest — the sidecar
/// re-serializes `{resourcePath, capability, kind, recursive, scopeKind,
/// projectPath}` in exactly this order to verify the generation.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PathGrantSnapshot {
    pub resource_path: String,
    pub capability: String,
    pub kind: String,
    pub recursive: bool,
    pub scope_kind: String,
    pub project_path: String,
}

/// Schema version of `RunPolicyAuthority` / the sidecar `RunPolicyContext`.
/// v2 (#587 Phase C2) adds `path_grants`; both sides move together.
pub const RUN_POLICY_SCHEMA_VERSION: u32 = 2;

/// Nonsecret, host-bound policy authority for one interactive query.
/// Constructed only after acquiring the conversation's QueryLease.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RunPolicyAuthority {
    pub schema_version: u32,
    pub process_generation: u64,
    pub access_mode: String,
    pub workspace_root: String,
    pub containment_root: String,
    pub project_path: String,
    pub rule_revision: u32,
    pub rule_generation: String,
    pub security_revision: u32,
    pub active_rules: Vec<ToolAccessRuleSnapshot>,
    /// #587 Phase C2: active path grants (project rows first, then global),
    /// folded into `rule_generation` so a committed grant changes the policy
    /// identity and evicts cached sessions.
    #[serde(default)]
    pub path_grants: Vec<PathGrantSnapshot>,
    pub user_available: bool,
}

// =============================================================================
// Observability Config (fetched from proxy)
// =============================================================================

/// Langfuse configuration from proxy /config endpoint
#[derive(Debug, Clone, Default, Deserialize)]
pub struct LangfuseConfig {
    #[serde(rename = "publicKey")]
    pub public_key: Option<String>,
    #[serde(rename = "secretKey")]
    pub secret_key: Option<String>,
    #[serde(rename = "baseUrl")]
    pub base_url: Option<String>,
}

/// Simple API key config from proxy (Exa, Firecrawl, etc.)
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ApiKeyConfig {
    #[serde(rename = "apiKey")]
    pub api_key: Option<String>,
}

/// Pi AI provider keys from proxy /config (IMPL-004)
/// Keys are keyed by provider name: { "openai": "sk-...", "groq": "gsk_..." }
#[derive(Debug, Clone, Default, Deserialize)]
pub struct PiProviderKeys {
    pub openai: Option<String>,
    pub groq: Option<String>,
    pub xai: Option<String>,
    pub openrouter: Option<String>,
    pub mistral: Option<String>,
    pub cerebras: Option<String>,
    pub deepseek: Option<String>,
    pub minimax: Option<String>,
    pub gemini: Option<String>,
    pub zai: Option<String>,
    #[serde(rename = "azure-openai")]
    pub azure_openai: Option<String>,
    #[serde(rename = "vercel-ai-gateway")]
    pub vercel_ai_gateway: Option<String>,
}

/// Server-driven model picker catalog from proxy /config (`modelCatalog`).
/// Passed through to the frontend untouched — semantics live in
/// src/lib/model-catalog.ts (offered = hard trim, defaultEnabled = recommended
/// set, defaultModel = fresh-install default only).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCatalog {
    pub offered: Option<Vec<String>>,
    pub default_enabled: Option<Vec<String>>,
    pub default_model: Option<String>,
}

/// Config response from proxy /config endpoint
#[derive(Debug, Deserialize)]
pub(crate) struct ProxyConfigResponse {
    pub langfuse: Option<LangfuseConfig>,
    pub kill_switch: Option<bool>,
    pub min_version: Option<String>,
    pub sentry_dsn: Option<String>,
    // Web search enhancement
    pub exa: Option<ApiKeyConfig>,
    pub firecrawl: Option<ApiKeyConfig>,
    // Pi AI multi-model provider keys (IMPL-004)
    #[serde(rename = "piProviderKeys")]
    pub pi_provider_keys: Option<PiProviderKeys>,
    // Server-driven model picker catalog (absent on older Workers)
    #[serde(rename = "modelCatalog")]
    pub model_catalog: Option<ModelCatalog>,
    // Phase 2 Pi proxy (PLAN-billing-enforcement-hardening §7 2.6): pooled Pi
    // providers whose traffic routes through the Worker /pi/:provider proxy.
    // Absent/empty = no provider proxied (clients stay direct).
    #[serde(rename = "piProxyProviders")]
    pub pi_proxy_providers: Option<Vec<String>>,
}

/// App config status returned to frontend via check_app_config command
#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AppConfigStatus {
    pub kill_switch: bool,
    pub min_version: Option<String>,
    pub current_version: String,
    pub update_required: bool,
    /// Pi AI provider names that have API keys configured (IMPL-005)
    pub configured_providers: Vec<String>,
    /// Server-driven model picker catalog (None on older Workers — frontend
    /// falls back to its built-in defaults)
    pub model_catalog: Option<ModelCatalog>,
}

// =============================================================================
// Commands sent to the sidecar
// =============================================================================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PiLineageSource {
    pub conversation_id: String,
    pub runtime_kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PiLineageTranscriptTurn {
    pub role: String,
    pub content: String,
}

/// Commands sent to the sidecar
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SidecarCommand {
    Query {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        prompt: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        content_blocks: Option<Vec<ContentBlock>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        options: Option<QueryOptions>,
    },
    Interrupt {
        id: String,
    },
    /// SDK 0.2.15: Force-terminate a query via close()
    #[allow(dead_code)]
    Cancel {
        id: String,
    },
    /// Phase 6: Stop a running background SDK sub-agent
    StopTask {
        id: String,
        #[serde(rename = "taskId")]
        task_id: String,
    },
    /// Task 8: Rewind files to a previous state (file checkpointing)
    Rewind {
        id: String,
        #[serde(rename = "userMessageId")]
        user_message_id: String,
        #[serde(rename = "dryRun")]
        dry_run: bool,
    },
    /// Gap 2: User feedback for Langfuse quality tracking
    Feedback {
        #[serde(rename = "traceId")]
        trace_id: String,
        rating: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        comment: Option<String>,
        #[serde(rename = "conversationId", skip_serializing_if = "Option::is_none")]
        conversation_id: Option<String>,
    },
    /// Gap 6: Dataset integration for training data collection
    #[serde(rename = "addToDataset")]
    AddToDataset {
        #[serde(rename = "datasetName")]
        dataset_name: String,
        input: serde_json::Value,
        #[serde(rename = "expectedOutput", skip_serializing_if = "Option::is_none")]
        expected_output: Option<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        metadata: Option<serde_json::Value>,
        #[serde(rename = "traceId", skip_serializing_if = "Option::is_none")]
        trace_id: Option<String>,
    },
    /// Phase 0: Permission response (user decision)
    #[serde(rename = "permissionResponse")]
    PermissionResponse {
        #[serde(rename = "requestId")]
        request_id: String,
        allowed: bool,
        message: Option<String>,
    },
    #[serde(rename = "permissionPrepare")]
    PermissionPrepare {
        #[serde(rename = "requestId")]
        request_id: String,
        id: String,
    },
    /// Release an exact durable-response claim without consuming its waiter.
    #[serde(rename = "permissionAbort")]
    PermissionAbort {
        #[serde(rename = "requestId")]
        request_id: String,
        id: String,
        #[serde(rename = "prepareToken")]
        prepare_token: String,
    },
    /// Token-bound final response for a durable grant. The sidecar only
    /// consumes the waiter claimed by the matching PermissionPrepare.
    #[serde(rename = "permissionCommit")]
    PermissionCommit {
        #[serde(rename = "requestId")]
        request_id: String,
        allowed: bool,
        message: Option<String>,
        id: String,
        #[serde(rename = "prepareToken")]
        prepare_token: String,
    },
    #[serde(rename = "accessPolicyDiagnostics")]
    AccessPolicyDiagnostics {
        id: String,
    },
    /// AskUserQuestion response (user's answer to question)
    #[serde(rename = "questionResponse")]
    QuestionResponse {
        #[serde(rename = "requestId")]
        request_id: String,
        /// Map of question text -> selected label(s)
        answers: HashMap<String, String>,
    },
    /// Epic 6: Memory invoke bridge result sent back to sidecar MCP tools
    #[serde(rename = "invokeMemoryResult")]
    InvokeMemoryResult {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        result: Option<serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Plugin management commands (Phase 0)
    #[serde(rename = "plugin_install")]
    PluginInstall {
        id: String,
        #[serde(rename = "sourcePath")]
        source_path: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        scope: Option<String>,
        /// P4-c: explicit opt-in to install an UNVERIFIED source (local path).
        /// The sidecar gate rejects an unverified install when this is not true.
        #[serde(
            rename = "allowUnverifiedSource",
            skip_serializing_if = "Option::is_none"
        )]
        allow_unverified_source: Option<bool>,
    },
    #[serde(rename = "plugin_install_github")]
    PluginInstallGithub {
        id: String,
        repo: String,
        #[serde(rename = "gitRef", skip_serializing_if = "Option::is_none")]
        git_ref: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        scope: Option<String>,
        /// P4-c: explicit opt-in to install an UNVERIFIED source (arbitrary github).
        #[serde(
            rename = "allowUnverifiedSource",
            skip_serializing_if = "Option::is_none"
        )]
        allow_unverified_source: Option<bool>,
    },
    #[serde(rename = "plugin_install_marketplace")]
    PluginInstallMarketplace {
        id: String,
        marketplace: String,
        #[serde(rename = "pluginDirName")]
        plugin_dir_name: String,
    },
    #[serde(rename = "plugin_list_marketplace")]
    PluginListMarketplace {
        id: String,
        marketplace: String,
    },
    #[serde(rename = "plugin_uninstall")]
    PluginUninstall {
        id: String,
        name: String,
    },
    #[serde(rename = "plugin_update")]
    PluginUpdate {
        id: String,
        name: String,
        /// P4-b: opt-in to ADVANCE an unverified github plugin to the branch HEAD.
        /// Without it, a github update only reports `updateAvailable` (no install).
        #[serde(rename = "confirmAdvance", skip_serializing_if = "Option::is_none")]
        confirm_advance: Option<bool>,
    },
    #[serde(rename = "plugin_verify")]
    PluginVerify {
        id: String,
        name: String,
    },
    #[serde(rename = "plugin_toggle")]
    PluginToggle {
        id: String,
        name: String,
        enabled: bool,
    },
    #[serde(rename = "mcp_oauth_start_flow")]
    McpOauthStartFlow {
        id: String,
        #[serde(rename = "server_name")]
        server_name: String,
    },
    #[serde(rename = "mcp_oauth_disconnect")]
    McpOauthDisconnect {
        id: String,
        #[serde(rename = "server_name")]
        server_name: String,
        /// IMPL-006 D7 RFC 7009: when true, the sidecar attempts to call the
        /// authorization server's revocation endpoint BEFORE clearing local
        /// tokens. When false (or omitted), tokens are cleared locally only.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        revoke: Option<bool>,
    },
    #[serde(rename = "mcp_oauth_reset")]
    McpOauthReset {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(rename = "new_vault_root", skip_serializing_if = "Option::is_none")]
        new_vault_root: Option<String>,
    },
    /// WFS-agent-folder-unification IMPL-005: re-run the in-process agents
    /// loader against the new vault root. Mirrors the soft-reset shape of
    /// `mcp_oauth_reset` — broadcast from auth.rs on sign-in / sign-out so the
    /// sidecar's `agents` table reconciles with the post-auth filesystem.
    /// Only sent today via `broadcast_ipc` (raw JSON), but the typed variant
    /// is kept for protocol completeness and future typed callers.
    #[allow(dead_code)]
    #[serde(rename = "agents_reload")]
    AgentsReload {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(rename = "new_vault_root", skip_serializing_if = "Option::is_none")]
        new_vault_root: Option<String>,
        /// Authoritative active profile DB path, forwarded by
        /// `set_active_vault` after `ACTIVE_DB_PATH` is live. The sidecar adopts
        /// it as the reconcile target so a `__system__` sidecar prewarmed before
        /// vault activation does not write agent rows to the stale top-level DB.
        #[serde(rename = "new_db_path", skip_serializing_if = "Option::is_none")]
        new_db_path: Option<String>,
    },
    /// IMPL-006: Settings UI queries process-scoped OAuth status for ALL
    /// known servers. Sidecar replies with `mcpOAuthStatusList { id, statuses }`.
    #[serde(rename = "mcp_oauth_list_status")]
    McpOauthListStatus {
        id: String,
    },
    /// IMPL-006: Settings UI queries OAuth status for a single server.
    /// Sidecar replies with `mcpOAuthStatus { id, status }`.
    #[serde(rename = "mcp_oauth_get_status")]
    McpOauthGetStatus {
        id: String,
        #[serde(rename = "server_name")]
        server_name: String,
    },
    /// VAL-003: Codex ("Sign in with ChatGPT") interactive OAuth login. The
    /// sidecar (engine/codex-oauth.mjs) starts pi-coding-agent's
    /// `AuthStorage.login('openai-codex', ...)` PKCE flow FIRE-AND-FORGET and
    /// drives the UI entirely through emitted `codexOAuth*` events (the login
    /// can take up to 5 min — the message loop must not block on it).
    #[serde(rename = "codex_oauth_login")]
    CodexOauthLogin,
    /// VAL-003: Cancel an in-flight Codex OAuth login. Fire-and-forget.
    #[serde(rename = "codex_oauth_cancel")]
    CodexOauthCancel,
    /// VAL-003: Disconnect Codex — the sidecar removes the token file and resets
    /// its cached Pi model registry, then emits `codexOAuthDisconnected
    /// { id, removed }` (or `codexOAuthError { id, message }`).
    #[serde(rename = "codex_oauth_disconnect")]
    CodexOauthDisconnect {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
    /// Anthropic ("Claude Pro/Max") interactive OAuth login. The sidecar
    /// starts pi-coding-agent's `AuthStorage.login('anthropic', ...)` flow
    /// fire-and-forget and drives the UI through emitted `anthropicOAuth*`
    /// events.
    #[serde(rename = "anthropic_oauth_login")]
    AnthropicOauthLogin,
    /// Cancel an in-flight Anthropic OAuth login. Fire-and-forget.
    #[serde(rename = "anthropic_oauth_cancel")]
    AnthropicOauthCancel,
    /// Disconnect Anthropic — the sidecar removes only the `anthropic`
    /// credential from the shared Pi OAuth auth file and resets its cached
    /// model registry.
    #[serde(rename = "anthropic_oauth_disconnect")]
    AnthropicOauthDisconnect {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
    /// P5.2 (G8): on-demand tool enumeration for the ToolPermissions UI.
    /// Sidecar connects via a short-lived ExternalMcpManager (reusing the
    /// process-scoped OAuth singleton; transport-only teardown) and replies
    /// with `mcpServerToolsList { id, server, tools }`.
    #[serde(rename = "list_mcp_server_tools")]
    ListMcpServerTools {
        id: String,
        #[serde(rename = "server_name")]
        server_name: String,
    },
    /// Phase 4: Generate task execution prompt via LLM
    #[serde(rename = "generateTaskPrompt")]
    GenerateTaskPrompt {
        id: String,
        task: serde_json::Value,
        #[serde(rename = "claudeMd", skip_serializing_if = "Option::is_none")]
        claude_md: Option<String>,
    },
    /// Internal id-correlated Pi lineage preparation. The response is routed
    /// to the waiting Rust control caller and is never emitted to a window.
    #[serde(rename = "prepareSessionLineage")]
    PrepareSessionLineage {
        id: String,
        #[serde(rename = "executionOwnerConversationId")]
        execution_owner_conversation_id: String,
        #[serde(rename = "operationId")]
        operation_id: String,
        mode: String,
        sources: Vec<PiLineageSource>,
        #[serde(rename = "targetConversationId")]
        target_conversation_id: String,
        #[serde(rename = "targetCwd")]
        target_cwd: String,
        transcript: Vec<PiLineageTranscriptTurn>,
    },
    /// Internal id-correlated Pi project-switch archive control. The response
    /// is routed to the waiting Rust control caller and is never emitted to a
    /// frontend window.
    #[serde(rename = "archivePiProjectSwitch")]
    ArchivePiProjectSwitch {
        id: String,
        #[serde(rename = "conversationId")]
        conversation_id: String,
        #[serde(rename = "executionOwnerConversationId")]
        execution_owner_conversation_id: String,
        #[serde(
            rename = "expectedRuntimeSessionId",
            skip_serializing_if = "Option::is_none"
        )]
        expected_runtime_session_id: Option<String>,
        #[serde(rename = "inputDigest")]
        input_digest: String,
    },
    /// IMPL-019c: OrionBridge `tools.invoke` round-trip. Forwarded by the
    /// `canvas_bridge_tool_call` Tauri command over the per-conversation sidecar
    /// channel. The sidecar resolves the active query's bound canUseTool by
    /// `conversationId` and gates the tool call through it (FIND-001 / Codex
    /// #4152 — same permission path as the SDK query, never a parallel one).
    /// Replies with `canvasBridgeToolResult { id, ok, ... }`.
    #[serde(rename = "canvasBridgeToolCall")]
    CanvasBridgeToolCall {
        id: String,
        tool: String,
        args: serde_json::Value,
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "conversationId")]
        conversation_id: String,
    },
    /// Multica backend port (IMPL-002): Cancel a task run from the Rust side.
    /// The sidecar's stdin handler calls tasks/runs.mjs updateStatus(runId, 'cancelled')
    /// and aborts any in-flight SDK query tied to this run.
    #[serde(rename = "cancelTaskRun")]
    CancelTaskRun {
        #[serde(rename = "runId")]
        run_id: String,
    },
    /// Multica backend port (IMPL-008.6): Cancel an in-flight autopilot
    /// dispatcher without changing the existing Rust API surface for task-run
    /// cancellation. Kept as a first-class command for protocol completeness.
    #[serde(rename = "cancelAutopilotDispatch")]
    CancelAutopilotDispatch {
        #[serde(rename = "runId")]
        run_id: String,
    },
    /// Multica backend port (IMPL-003): Create a task comment.
    /// The sidecar's stdin handler calls tasks/comments.mjs createComment(...)
    /// which publishes 'comment:created' on the bus so the mention-parser
    /// subscriber can extract @user / @agent:slug references into the
    /// `mentions` inbox.
    ///
    /// Flat-comments-v1 (locked decision #5): there is deliberately NO
    /// `parent_id` field on this variant. Threading is deferred to v2.
    #[serde(rename = "createTaskComment")]
    CreateTaskComment {
        #[serde(rename = "taskId")]
        task_id: String,
        #[serde(rename = "authorType")]
        author_type: String,
        #[serde(rename = "authorId", skip_serializing_if = "Option::is_none")]
        author_id: Option<String>,
        #[serde(rename = "bodyMd")]
        body_md: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        kind: Option<String>,
        #[serde(rename = "taskRunId", skip_serializing_if = "Option::is_none")]
        task_run_id: Option<String>,
    },
    /// Multica backend port (IMPL-004): Manually fire an autopilot. The
    /// sidecar's stdin handler calls autopilot/runner.mjs::fireAutopilot
    /// with the supplied source (default 'manual' from fire_autopilot_now).
    ///
    /// AI-WITH-YOU (locked decision #4): the runner honors the autopilot's
    /// acceptance_mode — 'suggest' still produces a proposal for the user to
    /// accept. Only autopilots with acceptance_mode='auto' (and per-autopilot
    /// opt-in) dispatch a run immediately.
    #[serde(rename = "fireAutopilot")]
    FireAutopilot {
        id: String,
        #[serde(rename = "autopilotId")]
        autopilot_id: String,
        /// 'schedule' | 'manual' | 'webhook' | 'api' | 'mention' — default 'manual'.
        source: String,
    },
    /// Multica backend port (IMPL-004): Accept a proposed autopilot_runs row.
    /// The sidecar calls autopilot/runner.mjs::acceptProposal which inserts
    /// para_tasks + para_task_runs atomically and publishes bus events.
    #[serde(rename = "acceptAutopilotProposal")]
    AcceptAutopilotProposal {
        id: String,
        #[serde(rename = "autopilotRunId")]
        autopilot_run_id: String,
    },
    /// Multica backend port (IMPL-004): Dismiss a proposed autopilot_runs row.
    /// No para_tasks side-effects — just marks the row 'dismissed'.
    #[serde(rename = "dismissAutopilotProposal")]
    DismissAutopilotProposal {
        id: String,
        #[serde(rename = "autopilotRunId")]
        autopilot_run_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    Ping,
}

/// Query options (subset for IPC)
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LegacyHistoryTurn {
    pub role: String,
    pub content: String,
}

/// Rust-minted authority envelope for release-critical legacy-history reads.
///
/// The raw runtime identifiers are intentionally preserved so the Node
/// resolver can re-run its single legacy classifier. `database_path` comes
/// from the locked rusqlite handle, never from the frontend or a Node reopen.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LegacyHistoryFallback {
    pub conversation_id: String,
    /// Present only when the exact locked active DB contains this conversation.
    pub identity_status: String,
    /// Canonical persisted runtime classification from `conversations`.
    pub runtime_kind: String,
    /// Canonical compatibility identity retained by migration 0061.
    pub sdk_session_id: Option<String>,
    /// Canonical wire alias (`runtime_session_id` first, then `sdk_session_id`).
    pub session_id: Option<String>,
    pub runtime_session_id: Option<String>,
    pub legacy_sdk_session_id: Option<String>,
    pub database_path: String,
    pub database_status: String,
    pub turns: Vec<LegacyHistoryTurn>,
}

/// File identity serialized as decimal strings so JavaScript never rounds a
/// 64-bit value. Unix publishes the full device/inode tuple. Windows publishes
/// the full NTFS volume-serial/file-index tuple and fails closed on ReFS or an
/// unknown filesystem whose identity may exceed the legacy 64-bit file index.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseFileIdentityV1 {
    pub kind: String,
    pub dev: String,
    pub ino: String,
}

/// Host-published authority for the exact logical SQLite database used to
/// prepare a query. Rust mints this from one retained file handle plus the
/// immutable migration-0063 database instance ID.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ActiveDatabaseAuthority {
    pub schema_version: u32,
    pub database_path: String,
    pub file_identity: DatabaseFileIdentityV1,
    pub database_instance_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct QueryOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// Spec 7 (F2): resume-classifier inputs — serialized camelCase to the
    /// sidecar (run-pi-engine.mjs probe/bridge short-circuit).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub legacy_sdk_session_id: Option<String>,
    /// Host-authoritative, identity-bound fallback. Interactive Rust ingress
    /// mints this for persisted conversations from the locked DbState
    /// connection; a first-turn ephemeral chat intentionally carries none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub legacy_history_fallback: Option<LegacyHistoryFallback>,
    /// Generic active-database authority. Every interactive query, including a
    /// fresh Pi session, carries this independently of legacy fallback data.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_database_authority: Option<ActiveDatabaseAuthority>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_turns: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_budget_usd: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_thinking_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fork_session: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    /// Public engine-neutral access profile. Interactive queries always emit it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access_mode: Option<String>,
    /// Active rules only, ordered exact-project before global.
    pub tool_access_rules: Vec<ToolAccessRuleSnapshot>,
    /// Trusted per-query authority, bound to the live sidecar process lease.
    /// Interactive Node ingress must reject a missing or malformed value.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_policy_context: Option<RunPolicyAuthority>,
    /// Timeout tier: quick (60-120s), standard (2-5min), agentic (5-15min)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_tier: Option<String>,
    /// Conversation ID for permission event routing (TIGER-10 fix)
    #[serde(rename = "conversationId", skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
    /// Absolute path to user's project directory for SDK cwd (from PARA project selection).
    /// Must be within ~/Orion/ — validated in send_message command.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_path: Option<String>,
    /// Capability preferences from user_preferences table (passed to sidecar for enforcement).
    /// Keys are snake_case (web_search_enabled, file_edit_mode, code_execution_mode).
    /// NOTE: HashMap keys are NOT affected by serde rename_all — they stay as-is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preferences: Option<HashMap<String, String>>,
    /// Per-query auth token for proxy authentication.
    /// Firebase JWT when available, device UUID as fallback.
    /// Sidecar sets process.env.ANTHROPIC_AUTH_TOKEN from this before each SDK query.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_token: Option<String>,
    /// Firebase UID for per-query identity injection.
    /// Used by CLI config + media credentials.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub firebase_uid: Option<String>,
    /// Effort level for model response depth: "low", "medium", "high"
    /// Required since SDK 0.2.68 changed default from "high" to "medium" for Opus 4.6
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// Session type for capture-evaluator hook branching: "daily", "project", "inbox", "adhoc"
    /// Forwarded to sidecar as process.env.ORION_SESSION_TYPE for Stop hooks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_type: Option<String>,
    /// Active project display name for capture-evaluator hook task creation hints.
    /// Forwarded to sidecar as process.env.ORION_ACTIVE_PROJECT_NAME for Stop hooks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_project_name: Option<String>,
    /// Onboarding display name for context injection (Plan D Phase 5B).
    /// Forwarded to sidecar as process.env.ORION_ONBOARDING_NAME.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub onboarding_display_name: Option<String>,
    /// Onboarding completed step IDs, comma-separated (Plan D Phase 5B).
    /// Forwarded to sidecar as process.env.ORION_ONBOARDING_STEPS.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub onboarding_completed_steps: Option<String>,
    /// VAL-A5: Agent slug for top-level agent identity binding.
    /// When set, handler.mjs resolves the agent via resolveTopLevelAgentBody()
    /// and injects its AGENTS+SOUL+MEMORY body into the system prompt for
    /// both Claude SDK and Pi engine paths. None means no agent binding
    /// (use default Orion system prompt).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_slug: Option<String>,
}

// =============================================================================
// Content blocks for multi-modal messages (images, PDFs)
// =============================================================================

/// Content block for multi-modal messages.
/// Matches Claude API ContentBlockParam structure.
/// Serialized as JSON to sidecar — JS handler reads `command.content_blocks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum ContentBlock {
    #[serde(rename = "text")]
    Text { text: String },
    #[serde(rename = "image")]
    Image { source: MediaSource },
    #[serde(rename = "document")]
    Document { source: MediaSource },
}

/// Source for image/document content blocks.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum MediaSource {
    #[serde(rename = "base64")]
    Base64 { media_type: String, data: String },
    #[serde(rename = "url")]
    Url { url: String },
}

// BF-3: MIME type allow-lists
const ALLOWED_IMAGE_TYPES: &[&str] = &["image/jpeg", "image/png", "image/gif", "image/webp"];
const ALLOWED_DOCUMENT_TYPES: &[&str] = &["application/pdf"];

/// BF-4: Max base64 payload size (~33MB decoded = 32MB PDF * 4/3)
const MAX_BASE64_SIZE: usize = 45_000_000;

/// H-4: Allowed URL schemes for URL-source content blocks
const ALLOWED_URL_SCHEMES: &[&str] = &["https://"];

/// H-6: Validate that a string contains only valid base64 characters
fn is_valid_base64(data: &str) -> bool {
    // Base64 alphabet: A-Z, a-z, 0-9, +, /, = (padding)
    // Also allow whitespace which some encoders insert
    data.bytes().all(|b| {
        b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=' || b.is_ascii_whitespace()
    })
}

impl ContentBlock {
    /// BF-3 + BF-4 + H-4 + H-6: Validate MIME type, size, URL scheme, and base64 encoding.
    pub fn validate(&self) -> Result<(), String> {
        match self {
            ContentBlock::Image { source } => {
                match source {
                    MediaSource::Base64 { media_type, data } => {
                        if !ALLOWED_IMAGE_TYPES.contains(&media_type.as_str()) {
                            return Err(format!(
                                "Unsupported image type: {}",
                                &media_type[..media_type.len().min(64)]
                            ));
                        }
                        if data.len() > MAX_BASE64_SIZE {
                            return Err(format!(
                                "Image data too large: {} bytes (max {})",
                                data.len(),
                                MAX_BASE64_SIZE
                            ));
                        }
                        // H-6: Spot-check base64 encoding (check first 1KB to avoid O(n) on large payloads)
                        let check_len = data.len().min(1024);
                        if !data.is_empty() && !is_valid_base64(&data[..check_len]) {
                            return Err("Image data contains invalid base64 characters".to_string());
                        }
                    }
                    MediaSource::Url { url } => {
                        // H-4: Only allow HTTPS URLs to prevent SSRF
                        if !ALLOWED_URL_SCHEMES
                            .iter()
                            .any(|scheme| url.starts_with(scheme))
                        {
                            return Err(format!(
                                "Only HTTPS URLs are allowed, got: {}",
                                &url[..url.len().min(64)]
                            ));
                        }
                    }
                }
                Ok(())
            }
            ContentBlock::Document { source } => {
                match source {
                    MediaSource::Base64 { media_type, data } => {
                        if !ALLOWED_DOCUMENT_TYPES.contains(&media_type.as_str()) {
                            return Err(format!(
                                "Unsupported document type: {}",
                                &media_type[..media_type.len().min(64)]
                            ));
                        }
                        if data.len() > MAX_BASE64_SIZE {
                            return Err(format!(
                                "Document data too large: {} bytes (max {})",
                                data.len(),
                                MAX_BASE64_SIZE
                            ));
                        }
                        let check_len = data.len().min(1024);
                        if !data.is_empty() && !is_valid_base64(&data[..check_len]) {
                            return Err(
                                "Document data contains invalid base64 characters".to_string()
                            );
                        }
                    }
                    MediaSource::Url { url } => {
                        if !ALLOWED_URL_SCHEMES
                            .iter()
                            .any(|scheme| url.starts_with(scheme))
                        {
                            return Err(format!(
                                "Only HTTPS URLs are allowed, got: {}",
                                &url[..url.len().min(64)]
                            ));
                        }
                    }
                }
                Ok(())
            }
            ContentBlock::Text { .. } => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_image(media_type: &str, data_len: usize) -> ContentBlock {
        ContentBlock::Image {
            source: MediaSource::Base64 {
                media_type: media_type.to_string(),
                data: "A".repeat(data_len),
            },
        }
    }

    fn make_document(media_type: &str, data_len: usize) -> ContentBlock {
        ContentBlock::Document {
            source: MediaSource::Base64 {
                media_type: media_type.to_string(),
                data: "A".repeat(data_len),
            },
        }
    }

    // BF-3: MIME type validation
    #[test]
    fn bf3_001_accepts_jpeg() {
        assert!(make_image("image/jpeg", 100).validate().is_ok());
    }

    #[test]
    fn bf3_002_accepts_png() {
        assert!(make_image("image/png", 100).validate().is_ok());
    }

    #[test]
    fn bf3_003_accepts_gif() {
        assert!(make_image("image/gif", 100).validate().is_ok());
    }

    #[test]
    fn bf3_004_accepts_webp() {
        assert!(make_image("image/webp", 100).validate().is_ok());
    }

    #[test]
    fn bf3_005_rejects_unsupported_image_type() {
        let result = make_image("image/bmp", 100).validate();
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Unsupported image type"));
    }

    #[test]
    fn bf3_006_rejects_unsupported_document_type() {
        let result = make_document("application/docx", 100).validate();
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Unsupported document type"));
    }

    // BF-4: Size limits
    #[test]
    fn bf4_001_rejects_oversized_image() {
        let result = make_image("image/png", MAX_BASE64_SIZE + 1).validate();
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("too large"));
    }

    #[test]
    fn bf4_002_rejects_oversized_document() {
        let result = make_document("application/pdf", MAX_BASE64_SIZE + 1).validate();
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("too large"));
    }

    #[test]
    fn bf4_003_accepts_within_limit() {
        assert!(make_image("image/png", MAX_BASE64_SIZE).validate().is_ok());
        assert!(make_document("application/pdf", MAX_BASE64_SIZE)
            .validate()
            .is_ok());
    }

    // Text blocks always pass
    #[test]
    fn text_block_always_valid() {
        let block = ContentBlock::Text {
            text: "hello".to_string(),
        };
        assert!(block.validate().is_ok());
    }

    // H-4: URL source validation
    #[test]
    fn h4_001_accepts_https_url() {
        let block = ContentBlock::Image {
            source: MediaSource::Url {
                url: "https://example.com/img.png".to_string(),
            },
        };
        assert!(block.validate().is_ok());
    }

    #[test]
    fn h4_002_rejects_http_url() {
        let block = ContentBlock::Image {
            source: MediaSource::Url {
                url: "http://example.com/img.png".to_string(),
            },
        };
        let result = block.validate();
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Only HTTPS"));
    }

    #[test]
    fn h4_003_rejects_file_url() {
        let block = ContentBlock::Image {
            source: MediaSource::Url {
                url: "file:///etc/passwd".to_string(),
            },
        };
        assert!(block.validate().is_err());
    }

    #[test]
    fn h4_004_rejects_data_url() {
        let block = ContentBlock::Document {
            source: MediaSource::Url {
                url: "data:text/html,<script>alert(1)</script>".to_string(),
            },
        };
        assert!(block.validate().is_err());
    }

    // H-6: Base64 character validation
    #[test]
    fn h6_001_rejects_invalid_base64_image() {
        let block = ContentBlock::Image {
            source: MediaSource::Base64 {
                media_type: "image/png".to_string(),
                data: "not!valid@base64#data".to_string(),
            },
        };
        let result = block.validate();
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("invalid base64"));
    }

    #[test]
    fn h6_002_accepts_valid_base64() {
        let block = ContentBlock::Image {
            source: MediaSource::Base64 {
                media_type: "image/png".to_string(),
                data: "iVBORw0KGgoAAAANSUhEUg==".to_string(),
            },
        };
        assert!(block.validate().is_ok());
    }

    #[test]
    fn h6_003_accepts_empty_data() {
        // Empty data passes base64 check (content correctness is Claude API's concern)
        let block = ContentBlock::Image {
            source: MediaSource::Base64 {
                media_type: "image/png".to_string(),
                data: "".to_string(),
            },
        };
        assert!(block.validate().is_ok());
    }

    // Capability Preferences: QueryOptions serialization tests

    #[test]
    fn query_options_serializes_explicit_access_profile_and_empty_rule_snapshot() {
        let opts = QueryOptions {
            access_mode: Some("sandboxed".to_string()),
            tool_access_rules: Vec::new(),
            ..Default::default()
        };
        let json = serde_json::to_value(&opts).unwrap();
        assert_eq!(json["accessMode"], "sandboxed");
        assert_eq!(json["toolAccessRules"], serde_json::json!([]));
        assert!(json.get("permissionMode").is_none());
    }

    #[test]
    fn query_options_serializes_legacy_history_authority_in_camel_case() {
        let opts = QueryOptions {
            legacy_history_fallback: Some(LegacyHistoryFallback {
                conversation_id: "conv-legacy".to_string(),
                identity_status: "authoritative".to_string(),
                runtime_kind: "unknown".to_string(),
                sdk_session_id: None,
                session_id: None,
                runtime_session_id: None,
                legacy_sdk_session_id: None,
                database_path: "/tmp/orion.db".to_string(),
                database_status: "unavailable".to_string(),
                turns: Vec::new(),
            }),
            ..Default::default()
        };

        assert_eq!(
            serde_json::to_value(&opts).unwrap()["legacyHistoryFallback"],
            serde_json::json!({
                "conversationId": "conv-legacy",
                "identityStatus": "authoritative",
                "runtimeKind": "unknown",
                "sdkSessionId": null,
                "sessionId": null,
                "runtimeSessionId": null,
                "legacySdkSessionId": null,
                "databasePath": "/tmp/orion.db",
                "databaseStatus": "unavailable",
                "turns": [],
            })
        );
    }

    #[test]
    fn query_options_serializes_active_database_authority_losslessly() {
        let opts = QueryOptions {
            active_database_authority: Some(ActiveDatabaseAuthority {
                schema_version: 1,
                database_path: "/Users/example/Orion/vaults/user/orion.db".to_string(),
                file_identity: DatabaseFileIdentityV1 {
                    kind: "node-stat-v1".to_string(),
                    dev: "18446744073709551615".to_string(),
                    ino: "9007199254740993".to_string(),
                },
                database_instance_id: "a".repeat(64),
            }),
            ..Default::default()
        };

        let query_json = serde_json::to_value(&opts).unwrap();
        assert_eq!(
            query_json["activeDatabaseAuthority"],
            serde_json::json!({
                "schemaVersion": 1,
                "databasePath": "/Users/example/Orion/vaults/user/orion.db",
                "fileIdentity": {
                    "kind": "node-stat-v1",
                    "dev": "18446744073709551615",
                    "ino": "9007199254740993",
                },
                "databaseInstanceId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            })
        );
        assert!(query_json.get("activeDatabasePublication").is_none());
    }

    #[test]
    fn permission_abort_serializes_exact_request_and_prepare_token() {
        let command = SidecarCommand::PermissionAbort {
            request_id: "permission-1".to_string(),
            id: "abort-1".to_string(),
            prepare_token: "prepare-1".to_string(),
        };

        assert_eq!(
            serde_json::to_value(command).unwrap(),
            serde_json::json!({
                "type": "permissionAbort",
                "requestId": "permission-1",
                "id": "abort-1",
                "prepareToken": "prepare-1",
            })
        );
    }

    #[test]
    fn sidecar_lineage_command_serializes_exact_camel_case_payload() {
        let command = SidecarCommand::PrepareSessionLineage {
            id: "control-1".to_string(),
            execution_owner_conversation_id: "source-conversation".to_string(),
            operation_id: "fork-op".to_string(),
            mode: "fork".to_string(),
            sources: vec![PiLineageSource {
                conversation_id: "source-conversation".to_string(),
                runtime_kind: "pi".to_string(),
                runtime_session_id: Some("pi-runtime".to_string()),
            }],
            target_conversation_id: "target-conversation".to_string(),
            target_cwd: "/target/cwd".to_string(),
            transcript: vec![PiLineageTranscriptTurn {
                role: "user".to_string(),
                content: "hello".to_string(),
            }],
        };

        assert_eq!(
            serde_json::to_value(command).unwrap(),
            serde_json::json!({
                "type": "prepareSessionLineage",
                "id": "control-1",
                "executionOwnerConversationId": "source-conversation",
                "operationId": "fork-op",
                "mode": "fork",
                "sources": [{
                    "conversationId": "source-conversation",
                    "runtimeKind": "pi",
                    "runtimeSessionId": "pi-runtime"
                }],
                "targetConversationId": "target-conversation",
                "targetCwd": "/target/cwd",
                "transcript": [{"role": "user", "content": "hello"}]
            })
        );
    }

    #[test]
    fn sidecar_project_switch_command_serializes_exact_camel_case_payload() {
        let command = SidecarCommand::ArchivePiProjectSwitch {
            id: "project-switch-1".to_string(),
            conversation_id: "source-conversation".to_string(),
            execution_owner_conversation_id: "source-conversation".to_string(),
            expected_runtime_session_id: Some("pi-runtime".to_string()),
            input_digest: "ab".repeat(32),
        };

        assert_eq!(
            serde_json::to_value(command).unwrap(),
            serde_json::json!({
                "type": "archivePiProjectSwitch",
                "id": "project-switch-1",
                "conversationId": "source-conversation",
                "executionOwnerConversationId": "source-conversation",
                "expectedRuntimeSessionId": "pi-runtime",
                "inputDigest": "abababababababababababababababababababababababababababababababab"
            })
        );
    }

    #[test]
    fn query_options_serializes_complete_run_policy_authority_in_camel_case() {
        let rule = ToolAccessRuleSnapshot {
            tool_key: "builtin::Read".to_string(),
            decision: "block".to_string(),
            scope_kind: "project".to_string(),
            project_path: "/vault/project".to_string(),
        };
        let grant = PathGrantSnapshot {
            resource_path: "/Users/me/Pictures".to_string(),
            capability: "write".to_string(),
            kind: "directory".to_string(),
            recursive: true,
            scope_kind: "global".to_string(),
            project_path: "__global__".to_string(),
        };
        let opts = QueryOptions {
            run_policy_context: Some(RunPolicyAuthority {
                schema_version: RUN_POLICY_SCHEMA_VERSION,
                process_generation: 42,
                access_mode: "sandboxed".to_string(),
                workspace_root: "/vault/project".to_string(),
                containment_root: "/vault/project".to_string(),
                project_path: "/vault/project".to_string(),
                rule_revision: 1,
                rule_generation: "ab".repeat(32),
                security_revision: 7,
                active_rules: vec![rule],
                path_grants: vec![grant],
                user_available: true,
            }),
            ..Default::default()
        };

        let json = serde_json::to_value(&opts).unwrap();
        let authority = &json["runPolicyContext"];
        assert_eq!(authority["schemaVersion"], 2);
        // #587 Phase C2: the grant key ORDER is part of the digest contract
        // (struct serialization — `Value` objects re-sort their keys).
        assert_eq!(
            serde_json::to_string(&opts.run_policy_context.as_ref().unwrap().path_grants[0]).unwrap(),
            r#"{"resourcePath":"/Users/me/Pictures","capability":"write","kind":"directory","recursive":true,"scopeKind":"global","projectPath":"__global__"}"#
        );
        assert_eq!(authority["processGeneration"], 42);
        assert_eq!(authority["accessMode"], "sandboxed");
        assert_eq!(authority["workspaceRoot"], "/vault/project");
        assert_eq!(authority["containmentRoot"], "/vault/project");
        assert_eq!(authority["projectPath"], "/vault/project");
        assert_eq!(authority["ruleRevision"], 1);
        assert_eq!(authority["ruleGeneration"], "ab".repeat(32));
        assert_eq!(authority["securityRevision"], 7);
        assert_eq!(authority["activeRules"][0]["toolKey"], "builtin::Read");
        assert_eq!(authority["userAvailable"], true);
        assert!(authority.get("process_generation").is_none());
    }

    #[test]
    fn query_options_serializes_without_preferences() {
        let opts = QueryOptions::default();
        let json = serde_json::to_value(&opts).unwrap();
        // preferences should be omitted when None (skip_serializing_if)
        assert!(json.get("preferences").is_none());
    }

    #[test]
    fn query_options_serializes_with_preferences() {
        let mut prefs = HashMap::new();
        prefs.insert("web_search_enabled".to_string(), "disabled".to_string());
        prefs.insert("file_edit_mode".to_string(), "read_only".to_string());
        prefs.insert("code_execution_mode".to_string(), "sandboxed".to_string());

        let opts = QueryOptions {
            preferences: Some(prefs),
            ..Default::default()
        };
        let json = serde_json::to_value(&opts).unwrap();

        // preferences field should be present with snake_case keys
        // (HashMap keys are NOT affected by rename_all = "camelCase")
        let prefs_json = json
            .get("preferences")
            .expect("preferences should be present");
        assert_eq!(prefs_json["web_search_enabled"], "disabled");
        assert_eq!(prefs_json["file_edit_mode"], "read_only");
        assert_eq!(prefs_json["code_execution_mode"], "sandboxed");
    }

    #[test]
    fn query_options_preferences_keys_stay_snake_case() {
        let mut prefs = HashMap::new();
        prefs.insert("web_search_enabled".to_string(), "enabled".to_string());

        let opts = QueryOptions {
            preferences: Some(prefs),
            ..Default::default()
        };
        let json_str = serde_json::to_string(&opts).unwrap();

        // Key must be snake_case, NOT camelCase (HashMap keys bypass rename_all)
        assert!(json_str.contains("web_search_enabled"));
        assert!(!json_str.contains("webSearchEnabled"));
    }

    #[test]
    fn query_options_command_includes_preferences() {
        let mut prefs = HashMap::new();
        prefs.insert("web_search_enabled".to_string(), "disabled".to_string());

        let opts = QueryOptions {
            session_id: Some("sess_123".to_string()),
            preferences: Some(prefs),
            ..Default::default()
        };

        let cmd = SidecarCommand::Query {
            id: "req_test".to_string(),
            prompt: Some("test".to_string()),
            content_blocks: None,
            options: Some(opts),
        };

        let json = serde_json::to_value(&cmd).unwrap();
        let options = &json["options"];
        assert_eq!(options["sessionId"], "sess_123");
        let prefs_json = options.get("preferences").expect("preferences in options");
        assert_eq!(prefs_json["web_search_enabled"], "disabled");
    }

    // Session type plumbing: QueryOptions fields for capture-evaluator hook

    #[test]
    fn query_options_serializes_without_session_type() {
        let opts = QueryOptions::default();
        let json = serde_json::to_value(&opts).unwrap();
        // session_type should be omitted when None (skip_serializing_if)
        assert!(json.get("sessionType").is_none());
    }

    #[test]
    fn query_options_serializes_with_session_type() {
        let opts = QueryOptions {
            session_type: Some("project".to_string()),
            ..Default::default()
        };
        let json = serde_json::to_value(&opts).unwrap();

        // Field name should be camelCase (rename_all on struct)
        assert_eq!(json["sessionType"], "project");
    }

    #[test]
    fn query_options_session_type_field_is_camel_case() {
        let opts = QueryOptions {
            session_type: Some("daily".to_string()),
            ..Default::default()
        };
        let json_str = serde_json::to_string(&opts).unwrap();

        // Must serialize as camelCase "sessionType"
        assert!(json_str.contains("sessionType"));
        // Must NOT contain snake_case
        assert!(!json_str.contains("session_type"));
    }

    #[test]
    fn query_options_serializes_without_active_project_name() {
        let opts = QueryOptions::default();
        let json = serde_json::to_value(&opts).unwrap();
        // active_project_name should be omitted when None
        assert!(json.get("activeProjectName").is_none());
    }

    #[test]
    fn query_options_serializes_with_active_project_name() {
        let opts = QueryOptions {
            active_project_name: Some("My Website".to_string()),
            ..Default::default()
        };
        let json = serde_json::to_value(&opts).unwrap();

        assert_eq!(json["activeProjectName"], "My Website");
    }

    #[test]
    fn query_options_command_includes_session_type_and_project_name() {
        let opts = QueryOptions {
            session_id: Some("sess_789".to_string()),
            session_type: Some("project".to_string()),
            active_project_name: Some("Website Redesign".to_string()),
            ..Default::default()
        };

        let cmd = SidecarCommand::Query {
            id: "req_st_test".to_string(),
            prompt: Some("test session type".to_string()),
            content_blocks: None,
            options: Some(opts),
        };

        let json = serde_json::to_value(&cmd).unwrap();
        let options = &json["options"];
        assert_eq!(options["sessionId"], "sess_789");
        assert_eq!(options["sessionType"], "project");
        assert_eq!(options["activeProjectName"], "Website Redesign");
    }
}
