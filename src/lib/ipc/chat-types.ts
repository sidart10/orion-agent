/**
 * Chat IPC Type Definitions
 *
 * All event interfaces and option types for the Tauri IPC chat protocol.
 * Extracted from chat.ts for maintainability (pure types, zero runtime code).
 *
 * Event naming follows orion:// namespace
 */

import type { ContentBlockParam } from "@/lib/sdk/content-blocks";
import type { AccessMode } from '@/lib/access-mode';

// =============================================================================
// Event Types (orion:// namespace)
// =============================================================================

export interface MessageStartEvent {
  requestId: string;
  messageId: string;
}

export interface MessageChunkEvent {
  requestId: string;
  type: "text" | "thinking";
  content: string;
  isPartial: boolean;
  /**
   * IMPL-2: SDK parent_tool_use_id analogue.
   * Set when this chunk was produced by a nested Pi subagent session —
   * the activity renderer nests streaming text under the outer spawn_subagent entry.
   * Null/undefined = top-level stream (handled by the main chat store).
   */
  parentToolUseId?: string | null;
}

/**
 * Early tool-card signal (sent before a tool result exists).
 * The Pi engine emits it for synthetic lifecycle strips named `__pi_*`
 * (`__pi_compaction__`, `__pi_retry__` in pi-session.mjs,
 * `__pi_truncation__` in pi-query-lifecycle.mjs).
 */
export interface ToolStartingEvent {
  requestId: string;
  toolId: string;
  name: string;
  /** SDK parent_tool_use_id: set when this tool belongs to a sub-agent */
  parentToolUseId?: string | null;
}

export interface ToolStartEvent {
  requestId: string;
  toolId: string;
  name: string;
  input: unknown;
  /** SDK parent_tool_use_id: set when this tool belongs to a sub-agent */
  parentToolUseId?: string | null;
}

export interface ToolCompleteEvent {
  requestId: string;
  toolId: string;
  result: unknown;
  isError: boolean;
  /** SDK parent_tool_use_id: set when this tool belongs to a sub-agent */
  parentToolUseId?: string | null;
}

/**
 * SDK 0.2.42: Progress update for long-running tool calls.
 * Provides server-side elapsed time (more accurate than client-side timer).
 */
export interface ToolProgressEvent {
  requestId: string;
  toolId: string;
  toolName: string;
  elapsedSeconds: number;
  parentToolUseId?: string | null;
}

/**
 * IMPL-031: Partial canvas tool-input JSON fragment (HTML streaming source).
 *
 * No current emitter: the former Claude engine (removed, ADR-008) produced it;
 * Pi delivers tool input atomically. The type, the orion://tool/input-delta
 * window channel and the onToolInputDelta handler in ChatEventHandlers (this
 * same file) remain.
 */
export interface ToolInputDeltaEvent {
  type: "toolInputDelta";
  conversationId?: string;
  requestId?: string;
  id?: string;
  toolId: string;
  partialJson: string;
  parentToolUseId?: string | null;
}

export interface SessionCompleteEvent {
  requestId: string;
  sessionId: string;
  costUsd: number;
  tokenCount: number;
  durationMs: number;
  /** Langfuse trace ID for feedback UI (null if Langfuse disabled) */
  traceId: string | null;
  inputTokens?: number;
  outputTokens?: number;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  /** SDK 0.2.31: Why Claude stopped (end_turn, tool_use, max_tokens, etc.) */
  stopReason?: string;
  /** Context tooltip: Model identifier (e.g., claude-sonnet-4-5-20250929) */
  model?: string;
  /** Context tooltip: Estimated system prompt tokens (chars/4 heuristic) */
  systemPromptTokensEstimate?: number;
  /** Real context window (tokens) the engine ran with — resolved at emit time
   *  (getModel().contextWindow, or the [1m]/base constant on the
   *  orion-anthropic route; pi-query-lifecycle.mjs). Lets the live gauge
   *  match the engine. Optional (TASK-004). */
  contextWindow?: number;
  /** Spec 7 (B3/B4, migration 0061): the REAL Pi runtime session id (JSONL
   *  header identity), stamped by pi-query-lifecycle.mjs on complete. */
  runtimeSessionId?: string | null;
  /** Spec 7 (B4): resume-classifier output — 'legacy' on converted rows. */
  runtimeKind?: string | null;
  legacySdkSessionId?: string | null;
}

export interface SessionErrorEvent {
  requestId: string;
  code: string;
  message: string;
  recoverable: boolean;
  retryAfterMs?: number;
  /**
   * ISS-20260424-001 (Tier 1): Raw upstream provider error string forwarded
   * from the Pi engine's AssistantMessage.errorMessage. Absent / null when
   * the engine did not supply an upstream error. UI error banners
   * should prefer this over `message` when present.
   */
  upstreamErrorMessage?: string | null;
  /**
   * ISS-20260424-001 (Tier 1, D1): Classified bucket produced by
   * pi-session.mjs::classifyErrorCode. One of 'AUTH_ERROR' | 'SAFETY_FILTER'
   * | 'RATE_LIMIT' | 'PROVIDER_ERROR'. Null when the upstream error could
   * not be classified.
   */
  upstreamErrorCode?: string | null;
  /**
   * ISS-20260424-001 (Tier 1): Pi provider name ("google", "xai", "openai",
   * etc.) for context on the error banner. Absent when the emitter does not
   * set it.
   */
  provider?: string;
  /**
   * ISS-20260424-001 (Tier 1): Model identifier for Pi engine errors.
   * Absent when the emitter does not set it.
   */
  model?: string;
  /** Redacted Pi registration evidence. Present only when Orion fails closed
   * before model execution because the active SDK tool surface is incomplete. */
  diagnostic?: {
    registrationVersion?: number;
    stage?: string;
    route?: string;
    apiFamily?: string;
    expectedToolCount: number;
    registeredToolCount: number;
    activeToolCount: number;
    sdkToolCount: number;
    toolNameFingerprint?: string;
    toolNames?: string[];
    cacheReuse: boolean;
  } | null;
}

/** SDK 0.2.15: Query was forcefully cancelled via close() */
export interface SessionCancelledEvent {
  requestId: string;
}

/**
 * Real-time token usage update from stream (message_delta event).
 * Allows UI to show token consumption as response streams.
 */
export interface UsageUpdateEvent {
  requestId: string;
  outputTokens: number;
}

/**
 * Real-time context window token update from message_start events.
 * Allows context usage bar to update mid-turn during agentic tool loops.
 */
export interface ContextTokensEvent {
  requestId: string;
  inputTokens: number;
}

// =============================================================================
// Plugin Skill Discovery (Phase 4: Skills Architecture v2)
// =============================================================================

/**
 * Event emitted when plugins with skill directories are discovered.
 * Maps plugin name to an array of skill directory names.
 */
export interface PluginSkillsDiscoveredEvent {
  pluginSkills: Record<string, string[]>;
}

// =============================================================================
// Permission Event Types (Phase 6: Epic A2)
// =============================================================================

/**
 * Event emitted when a tool requests permission
 *
 * Note: toolId may be undefined when Rust sidecar emits events without it.
 * Use requestId as fallback when toolId is not available.
 */
/**
 * #587 Phase C (D2): one local-filesystem obligation a permission prompt
 * covers. `scopes` is the finite set of persistence scopes the runtime
 * offers for THIS resource — Phase C1 offers `once` only, so no
 * "Always allow" is rendered for path prompts.
 */
export interface ResourceObligation {
  capability: "read" | "write" | "delete";
  presentedPath: string;
  resolvedPath: string;
  scopes: Array<"once" | "project" | "global">;
}

export interface PermissionRequestEvent {
  requestId: string;
  /** The permission-specific UUID that SDK expects in the response */
  permissionRequestId: string;
  toolId?: string;
  /** #587 Phase C: present only for local-filesystem prompts. */
  resourceObligations?: ResourceObligation[] | null;
  toolName: string;
  toolKey?: string;
  serverName?: string;
  projectPath?: string;
  accessMode?: AccessMode;
  input: unknown;
  dangerLevel: "low" | "medium" | "high";
  dangerPatterns: string[];
  conversationId?: string;
}

// =============================================================================
// Hook Event Types (Epic A5: Hooks Integration)
// =============================================================================

/**
 * Event emitted when a hook executes (success or error)
 *
 * Hooks are shell commands that run at specific lifecycle points:
 * - UserPromptSubmit: Before processing user input (e.g., memory-awareness)
 * - PreToolUse: Before tool execution (e.g., file-claims)
 * - SessionStart: When session begins (e.g., session-register)
 * - SessionEnd: When session ends (e.g., session-end-cleanup)
 */
export interface HookEvent {
  requestId: string;
  /** Hook name (e.g., 'memory-awareness.mjs') */
  hookName: string;
  /** Hook event type (e.g., 'UserPromptSubmit', 'PreToolUse') */
  hookEventType?: string;
  /** Whether hook succeeded */
  success: boolean;
  /** Exit code (0 = success) */
  errorCode?: number;
  /** Duration in milliseconds */
  durationMs?: number;
  /** Stderr output if error (truncated to 500 chars) */
  stderr?: string;
}

// =============================================================================
// Subagent Event Types (Epic A5: Subagents Integration)
// =============================================================================

/**
 * Event emitted when a subagent starts (Task tool invocation detected)
 *
 * Subagents are spawned via the Task tool and run with isolated context.
 * Emitted by emitSubagentStart in engine/pi-subagent-runner.mjs when a
 * subagent run starts.
 */
export interface SubagentStartEvent {
  requestId: string;
  /** Conversation ID for multi-sidecar routing (TIGER-7) */
  conversationId?: string;
  /** Task tool_use_id - unique identifier for this subagent invocation */
  toolId: string;
  /** Agent type (e.g., 'researcher', 'writer', 'general-purpose') */
  agentType: string;
  /** Short description of what the agent will do */
  description: string;
  /** Whether this agent was spawned with run_in_background: true */
  isBackground?: boolean;
}

/**
 * Event emitted when a subagent completes (Task tool result received)
 *
 * Contains the agentId and sessionId required for A5.11 resumption.
 */
export interface SubagentCompleteEvent {
  requestId: string;
  /** Conversation ID for multi-sidecar routing (TIGER-7) */
  conversationId?: string;
  /** Task tool_use_id - matches the toolId from SubagentStartEvent */
  toolId: string;
  /** Agent ID extracted from message content for resumption prompt */
  agentId?: string;
  /** SDK session ID required for resume option */
  sessionId?: string;
  /** Result from the subagent (may be truncated) */
  result?: unknown;
  /** Whether the subagent encountered an error */
  isError: boolean;
  /** Duration in milliseconds */
  durationMs?: number;
  /** Whether the subagent was cancelled (Pi-only producer); takes precedence over isError */
  cancelled?: boolean;
}

// =============================================================================
// Task Progress Event Types (Phase 3: Agent Robustness)
// =============================================================================

/** SDK 0.2.45+0.2.47: Task started with correlation ID */
export interface TaskStartedEvent {
  requestId: string;
  conversationId?: string;
  taskId: string;
  /** tool_use_id that spawned this task -- matches SubagentStartEvent.toolId */
  toolUseId?: string;
  agentType?: string;
}

/** SDK 0.2.51+0.2.72: Task progress update */
export interface TaskProgressEvent {
  requestId: string;
  conversationId?: string;
  taskId: string;
  /** tool_use_id for correlation */
  toolUseId?: string;
  /** Agent description */
  description?: string;
  /** Cumulative tokens used */
  /** Spec 7 (F11): for Pi SUBAGENT runs, mid-run values are cumulative
   *  OUTPUT tokens only (harvested from usageUpdate); the final
   *  taskNotification reports exact input+output. Display-only. */
  totalTokens?: number;
  toolUses?: number;
  durationMs?: number;
  /** AI-generated progress summary */
  summary?: string;
  /** Most recently used tool name */
  lastToolName?: string;
}

/** SDK 0.2.76: Background task completed/failed/stopped notification */
export interface TaskNotificationEvent {
  requestId: string;
  conversationId?: string;
  taskId: string;
  toolUseId?: string;
  status: "completed" | "failed" | "stopped";
  summary: string;
  outputFile?: string;
  sessionId?: string;
  totalTokens?: number;
  toolUses?: number;
  durationMs?: number;
}

// =============================================================================
// Rate Limit Event Types (Phase 4: Agent Robustness)
// =============================================================================

/** SDK 0.2.45: Rate limit event */
export interface RateLimitedEvent {
  requestId: string;
  conversationId?: string;
  /** 'allowed_warning' = close to limit, 'rejected' = actually blocked */
  status: "allowed_warning" | "rejected";
  /** Unix timestamp (SECONDS) when limit resets */
  resetsAt?: number;
  rateLimitType?: string;
  utilization?: number;
}

// =============================================================================
// Balance Warning Event Types (Phase 3: Billing Auto-Reload)
// =============================================================================

/** Post-query balance warning from Worker /billing/balance-warning check */
export interface BalanceWarningEvent {
  requestId: string;
  conversationId?: string;
  /** Warning severity: low (~15%), critical (~5%), exhausted (0) */
  level: "low" | "critical" | "exhausted";
  message: string;
  balance?: number;
  included?: number;
}

// =============================================================================
// Task 8: File Checkpointing Types
// =============================================================================

/**
 * Event emitted when a user message UUID is tracked (for rewind)
 */
export interface UserMessageTrackedEvent {
  id: string;
  userMessageId: string;
  timestamp: number;
}

/**
 * Result of a rewind operation
 */
export interface RewindResult {
  /** Whether the rewind can be performed */
  canRewind: boolean;
  /** Error message if canRewind is false */
  error?: string;
  /** List of files that were/would be changed */
  filesChanged?: string[];
  /** Number of lines inserted */
  insertions?: number;
  /** Number of lines deleted */
  deletions?: number;
  /** Whether this was a dry-run (preview only) */
  dryRun: boolean;
}

/**
 * Event emitted with rewind results
 */
export interface RewindResultEvent {
  id: string;
  canRewind: boolean;
  error?: string;
  filesChanged?: string[];
  insertions?: number;
  deletions?: number;
  dryRun: boolean;
}

// =============================================================================
// Task 9: Question Events (AskUserQuestion feature)
// =============================================================================

/**
 * Question request event (AskUserQuestion tool)
 *
 * Note: Uses same pattern as PermissionRequestEvent with two IDs:
 * - requestId: The streaming request ID (for filtering stale events)
 * - questionRequestId: The UUID that SDK expects in the response
 */
export interface QuestionRequestEvent {
  requestId: string;
  /** The question-specific UUID that SDK expects in the response */
  questionRequestId: string;
  conversationId: string;
  questions: Array<{
    index: number;
    question: string;
    header: string;
    options: Array<{
      value: string;
      label: string;
      description?: string;
    }>;
    multiSelect: boolean;
  }>;
}

/**
 * Event emitted when a PARA project is created or modified via chat.
 * Triggers auto-selection of the project in the sidebar.
 */
export interface ProjectContextChangeEvent {
  requestId: string;
  conversationId: string;
  projectPath: string;
  projectSlug: string;
  /**
   * How the project surfaced. One value per producer:
   *   created/updated — a file tool or the `orion para create-entity` CLI
   *                     touched the project (pi-hooks.mjs
   *                     createProjectDetectMiddleware)
   *   detected        — keyword-matched from the user's message; its only
   *                     producer, hooks/project-auto-detect-hook.mjs, is not
   *                     called today
   *   selected        — the agent called select_project (memory/tools.mjs)
   */
  action: "created" | "updated" | "detected" | "selected";
}

// =============================================================================
// Project Path Invalidation (archived/deleted project fallback)
// =============================================================================

/** Event emitted when a project path no longer exists (archived/deleted) */
export interface ProjectPathInvalidatedEvent {
  conversationId: string;
  requestId: string;
  invalidPath: string;
  fallbackPath: string;
}

// =============================================================================
// CCW (Claude Code Workflows) Events
// =============================================================================
// F-003b: the legacy `Ccw*UpdateEvent` interfaces (and the `onCcw*Update`
// handler keys + dispatcher dual-fire branches) were removed 2026-06-11
// (F-003b R3 cleanup). Only the canonical `Orion*UpdateEvent` interfaces
// remain. The Tauri channels `orion://ccw/{flow,queue,loop}-update` are
// UNCHANGED per clarification #4.

/**
 * F-003b: canonical Orion CCW Flow update event. Mirror of the renamed Rust
 * variant `SidecarEvent::OrionFlowUpdate` (events.rs), JSON tag
 * `orionFlowUpdate`. The Tauri channel `orion://ccw/flow-update` is UNCHANGED.
 */
export interface OrionFlowUpdateEvent {
  conversationId: string;
  requestId: string;
  /** Generic payload — JS shape varies by action */
  [key: string]: unknown;
}

/**
 * F-003b: canonical Orion CCW Queue update event. Mirror of the renamed Rust
 * variant `SidecarEvent::OrionQueueUpdate` (events.rs), JSON tag
 * `orionQueueUpdate`. The Tauri channel `orion://ccw/queue-update` is UNCHANGED.
 */
export interface OrionQueueUpdateEvent {
  conversationId: string;
  requestId: string;
  /** Generic payload — JS shape varies by action */
  [key: string]: unknown;
}

/**
 * F-003b: canonical Orion CCW Loop update event. Mirror of the renamed Rust
 * variant `SidecarEvent::OrionLoopUpdate` (events.rs), JSON tag
 * `orionLoopUpdate`. The Tauri channel `orion://ccw/loop-update` is UNCHANGED.
 */
export interface OrionLoopUpdateEvent {
  conversationId: string;
  requestId: string;
  /** Generic payload — JS shape varies by action */
  [key: string]: unknown;
}

// =============================================================================
// F-003 IR Event Layer — Orion CLI Typed Events
//
// Eight new event interfaces mirror the Rust `OrionAgentMessage` /
// `OrionThought` / `OrionToolCall` / `OrionToolResult` / `OrionProgress` /
// `OrionMetadata` / `OrionStdout` / `OrionCliOutput` variants added in
// IMPL-004. All eight ride dedicated `orion://cli/*` Tauri channels emitted
// by `registry/routing.rs` (see IMPL-004 summary). Shape mirrors the Rust
// struct: `id` is forwarded as `requestId` on the wire; `tool` is widened to
// `Option<String>` post-IMPL-006 reconciliation.
// =============================================================================

/** Source CLI tool that produced an Orion CLI event. */
export type OrionCliSource =
  | "gemini"
  | "codex"
  | "claude"
  | "qwen"
  | "opencode";

/** F-003: Agent message (assistant text content) emitted from a CLI tool. */
export interface OrionAgentMessageEvent {
  conversationId: string;
  requestId: string;
  /** CLI tool that produced this unit (gemini, codex, claude, qwen, opencode) */
  tool?: string;
  /** Message text content */
  content?: string;
  /** Arbitrary payload metadata from the upstream parser */
  meta?: unknown;
  /** ISO 8601 timestamp from the upstream parser */
  timestamp?: string;
  /** Originating CLI source (mirrors `tool` for downstream routers) */
  source?: OrionCliSource | string;
  /** Session-lineage transaction ID (G6 columns) */
  transactionId?: string;
  /** Set when emitted from a nested subagent dispatch path */
  subagentSessionId?: string;
  /** Generic payload fields */
  [key: string]: unknown;
}

/** F-003: CLI reasoning/thought unit (visible thinking block). */
export interface OrionThoughtEvent {
  conversationId: string;
  requestId: string;
  tool?: string;
  content?: string;
  meta?: unknown;
  timestamp?: string;
  source?: OrionCliSource | string;
  transactionId?: string;
  subagentSessionId?: string;
  [key: string]: unknown;
}

/**
 * F-003: CLI-internal tool call (distinct from the `ToolStart` event, which
 * describes tools invoked by the Pi agent rather than the CLI's own
 * tool-call surface).
 */
export interface OrionToolCallEvent {
  conversationId: string;
  requestId: string;
  tool?: string;
  content?: string;
  meta?: unknown;
  timestamp?: string;
  source?: OrionCliSource | string;
  transactionId?: string;
  subagentSessionId?: string;
  [key: string]: unknown;
}

/** F-003: CLI-internal tool result emitted by the CLI parser. */
export interface OrionToolResultEvent {
  conversationId: string;
  requestId: string;
  tool?: string;
  content?: string;
  meta?: unknown;
  timestamp?: string;
  source?: OrionCliSource | string;
  transactionId?: string;
  subagentSessionId?: string;
  [key: string]: unknown;
}

/** F-003: CLI progress update (long-running operation heartbeat). */
export interface OrionProgressEvent {
  conversationId: string;
  requestId: string;
  tool?: string;
  content?: string;
  meta?: unknown;
  timestamp?: string;
  source?: OrionCliSource | string;
  transactionId?: string;
  subagentSessionId?: string;
  [key: string]: unknown;
}

/** F-003: Structured metadata from the CLI parser (model/version/etc.). */
export interface OrionMetadataEvent {
  conversationId: string;
  requestId: string;
  tool?: string;
  content?: string;
  meta?: unknown;
  timestamp?: string;
  source?: OrionCliSource | string;
  transactionId?: string;
  subagentSessionId?: string;
  [key: string]: unknown;
}

/** F-003: Raw stdout passthrough from the CLI (unparsed lines). */
export interface OrionStdoutEvent {
  conversationId: string;
  requestId: string;
  tool?: string;
  content?: string;
  meta?: unknown;
  timestamp?: string;
  source?: OrionCliSource | string;
  transactionId?: string;
  subagentSessionId?: string;
  [key: string]: unknown;
}

/**
 * F-003: Generic CLI output event — fallback for unknown unit types. The
 * Rust `OrionCliOutput` variant decodes into this shape and emits on
 * `orion://cli/output`.
 */
export interface OrionCliOutputEvent {
  conversationId: string;
  requestId: string;
  /** CLI tool (gemini, codex, claude, qwen, opencode) */
  tool?: string;
  /** Streaming output unit from executor */
  unit?: unknown;
  /** Originating CLI source (mirrors `tool` for downstream routers) */
  source?: OrionCliSource | string;
  /** Session-lineage transaction ID (G6 columns) */
  transactionId?: string;
  /** Set when emitted from a nested subagent dispatch path */
  subagentSessionId?: string;
  /** Generic payload fields */
  [key: string]: unknown;
}

/** Background delegation completion event (Phase 4: Unified Delegation Pipeline) */
export interface DelegationCompleteEvent {
  conversationId: string;
  requestId: string;
  delegationId?: string;
  tool?: string;
  status?: "completed" | "failed" | "stopped";
  summary?: string;
  executionId?: string;
  durationMs?: number;
  exitCode?: number;
  [key: string]: unknown;
}

// =============================================================================
// PARA Pipeline Events (Plan F)
// =============================================================================

export interface TaskPipelineUpdateEvent {
  conversationId: string;
  requestId: string;
  taskId: string;
  stage: string;
  agentId?: string;
  timestamp?: string;
}

export interface ParaTaskProgressEvent {
  conversationId: string;
  requestId: string;
  taskId: string;
  message?: string;
  filesChanged?: string[];
  testsPass?: boolean;
}

export interface QueueUpdateEvent {
  conversationId: string;
  requestId: string;
  queueId: string;
  status: string;
  tasksCompleted: number;
  tasksRemaining: number;
}

// =============================================================================
// Query Options
// =============================================================================

export interface ChatQueryOptions {
  /** Session ID for resuming conversation */
  sessionId?: string;
  /** Model to use */
  model?: string;
  /** Maximum conversation turns */
  maxTurns?: number;
  /** Maximum budget in USD */
  maxBudgetUsd?: number;
  /** Versioned, engine-neutral access profile. */
  accessMode?: AccessMode;
  /** Client-generated request ID (prevents race condition with early events) */
  requestId?: string;
  /** Timeout tier: quick (60-120s), standard (2-5min), agentic (5-15min) */
  timeoutTier?: "quick" | "standard" | "agentic";
  /** Maximum tokens for extended thinking (minimum 1024, enables Claude to think through complex problems) */
  maxThinkingTokens?: number;
  /** Content blocks (images, PDFs) to attach to the message */
  contentBlocks?: ContentBlockParam[];
  /** Effort level: 'low' | 'medium' | 'high'. Default: 'high' for agentic sessions */
  effort?: "low" | "medium" | "high" | "max";
}

// =============================================================================
// Event Handlers
// =============================================================================

export interface ChatEventHandlers {
  onMessageStart?: (event: MessageStartEvent) => void;
  onMessageChunk?: (event: MessageChunkEvent) => void;
  // Early tool detection from stream (content_block_start)
  onToolStarting?: (event: ToolStartingEvent) => void;
  onToolStart?: (event: ToolStartEvent) => void;
  onToolComplete?: (event: ToolCompleteEvent) => void;
  // Tool progress updates (SDK 0.2.42: long-running tool elapsed time)
  onToolProgress?: (event: ToolProgressEvent) => void;
  // IMPL-033: partial canvas tool-input JSON fragments (HTML streaming source)
  onToolInputDelta?: (event: ToolInputDeltaEvent) => void;
  // Real-time token counts from stream (message_delta)
  onUsageUpdate?: (event: UsageUpdateEvent) => void;
  // Real-time context window update from message_start
  onContextTokens?: (event: ContextTokensEvent) => void;
  onSessionComplete?: (event: SessionCompleteEvent) => void;
  onSessionCancelled?: (event: SessionCancelledEvent) => void;
  onError?: (event: SessionErrorEvent) => void;
  // Permission handlers (Phase 6: Epic A2)
  onPermissionRequest?: (event: PermissionRequestEvent) => void;
  // Hook handlers (Epic A5: Hooks Integration)
  onHookEvent?: (event: HookEvent) => void;
  // Subagent handlers (Epic A5: Subagents Integration)
  onSubagentStart?: (event: SubagentStartEvent) => void;
  onSubagentComplete?: (event: SubagentCompleteEvent) => void;
  // Task progress handlers (Phase 3: Agent Robustness)
  onTaskStarted?: (event: TaskStartedEvent) => void;
  onTaskProgress?: (event: TaskProgressEvent) => void;
  onTaskNotification?: (event: TaskNotificationEvent) => void;
  // Rate limit handler (Phase 4: Agent Robustness)
  onRateLimited?: (event: RateLimitedEvent) => void;
  // Balance warning handler (Phase 3: Billing Auto-Reload)
  onBalanceWarning?: (event: BalanceWarningEvent) => void;
  // Question handlers (AskUserQuestion feature)
  onQuestionRequest?: (event: QuestionRequestEvent) => void;
  // Project context change (Phase 5: auto-select project from chat)
  onProjectContextChange?: (event: ProjectContextChangeEvent) => void;
  // CCW (Claude Code Workflows) event handlers
  // F-003b: canonical Orion CCW update handlers (mirror Rust OrionFlowUpdate,
  // OrionQueueUpdate, OrionLoopUpdate variants — see IMPL-001 events.rs rename).
  onOrionFlowUpdate?: (event: OrionFlowUpdateEvent) => void;
  onOrionQueueUpdate?: (event: OrionQueueUpdateEvent) => void;
  onOrionLoopUpdate?: (event: OrionLoopUpdateEvent) => void;
  // F-003: Orion CLI typed event handlers (mirror Rust OrionAgentMessage,
  // OrionThought, OrionToolCall, OrionToolResult, OrionProgress, OrionMetadata,
  // OrionStdout, OrionCliOutput variants added in IMPL-004)
  onOrionAgentMessage?: (event: OrionAgentMessageEvent) => void;
  onOrionThought?: (event: OrionThoughtEvent) => void;
  onOrionToolCall?: (event: OrionToolCallEvent) => void;
  onOrionToolResult?: (event: OrionToolResultEvent) => void;
  onOrionProgress?: (event: OrionProgressEvent) => void;
  onOrionMetadata?: (event: OrionMetadataEvent) => void;
  onOrionStdout?: (event: OrionStdoutEvent) => void;
  /** F-003: Canonical CLI output handler. */
  onOrionCliOutput?: (event: OrionCliOutputEvent) => void;
  // Phase 4: Background delegation completion
  onDelegationComplete?: (event: DelegationCompleteEvent) => void;
  // PARA Pipeline event handlers (Plan F)
  onTaskPipelineUpdate?: (event: TaskPipelineUpdateEvent) => void;
  onParaTaskProgress?: (event: ParaTaskProgressEvent) => void;
  onQueueUpdate?: (event: QueueUpdateEvent) => void;
}

// =============================================================================
// IPC Command Options
// =============================================================================

/**
 * Options for sendMessage (TIGER-5 compliant)
 */
export interface SendMessageOptions {
  sessionId?: string;
  model?: string;
  maxTurns?: number;
  /** Explicit for every interactive query. */
  accessMode?: AccessMode;
  /** Timeout tier: quick (60-120s), standard (2-5min), agentic (5-15min) */
  timeoutTier?: "quick" | "standard" | "agentic";
  /** Maximum tokens for extended thinking (minimum 1024, enables Claude to think through complex problems) */
  maxThinkingTokens?: number;
  /** Absolute path to project directory for agent working directory (from PARA metadata, stripped of /_meta.yaml) */
  projectPath?: string;
  /** Content blocks for multi-modal messages (images, PDFs, text) */
  contentBlocks?: ContentBlockParam[];
  /** Effort level for model response depth */
  effort?: "low" | "medium" | "high" | "max";
  /** Session type for capture-evaluator hook branching (daily, project, inbox, adhoc) */
  sessionType?: string;
  /** Active project display name for capture-evaluator hook task creation hints */
  activeProjectName?: string;
  /** Onboarding display name for AI context (Phase 5B) */
  onboardingDisplayName?: string;
  /** Comma-separated completed step IDs for AI context (Phase 5B) */
  onboardingCompletedSteps?: string;
  /**
   * VAL-A5: Agent slug to bind this query to a specific agent identity.
   * When set, the sidecar resolves the agent via resolveTopLevelAgentBody
   * and injects AGENTS+SOUL+MEMORY into the system prompt. Sourced from
   * chatSettingsStore
   * (selectedAgentSlug — set by LaunchpadView pill or composer agent
   * prefix pill). Undefined means no agent binding (default Orion voice).
   */
  agentSlug?: string;
  /** Spec 7 (B4): resume-classifier inputs (run-pi-engine.mjs) — the
   *  sidecar bridge classifies interactive conversations from these. */
  runtimeKind?: 'unknown' | 'legacy' | 'pi' | null;
  runtimeSessionId?: string | null;
  legacySdkSessionId?: string | null;
}
