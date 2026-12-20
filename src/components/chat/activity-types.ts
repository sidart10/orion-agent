/**
 * Shared Activity Types
 * Plan B Cleanup: Extracted from ActivityStream V2 for shared use
 *
 * These types are used by ActivityStreamV3 and any components that need
 * to work with activity stream data (e.g., AgentMessage, ChatColumn).
 */

// =============================================================================
// Subagent Types (relocated from SubAgentPanel/types.ts — Phase 5)
// =============================================================================

export type SubAgentStatus =
  | "running"
  | "complete"
  | "error"
  | "cancelled"
  | "interrupted";

export interface SubAgentInfo {
  /** Unique identifier (from Task tool_use_id) */
  id: string;
  /** Agent type (e.g., 'researcher', 'writer', 'planner') */
  agentType: string;
  /** Short description of what the agent is doing */
  description: string;
  /** Current status */
  status: SubAgentStatus;
  /** Whether the agent encountered an error */
  isError?: boolean;
  /** Timestamp when agent started (ms since epoch) */
  startedAt?: number;
  /** Timestamp when agent completed (ms since epoch) */
  completedAt?: number;
  /** Duration in milliseconds */
  durationMs?: number;
  /** Whether running in background */
  isBackground?: boolean;

  // === Task Progress Fields (SDK 0.2.45+) ===

  /** SDK task_id (from task_notification events) */
  taskId?: string;
  /** Number of tools the subagent has called so far */
  toolUses?: number;
  /** AI-generated progress summary (SDK 0.2.72) */
  progressSummary?: string;

  // === A5.11 Resumption Fields ===

  /** Agent ID extracted from message content for resumption prompt */
  agentId?: string;
  /** SDK session ID required for resume option */
  sessionId?: string;
}

// =============================================================================
// Item Types
// =============================================================================

export type ActivityItemType =
  | "thinking"
  | "tool"
  | "permission"
  | "text"
  | "hook"
  | "subagent"
  | "question"
  | "delegation";

export type ToolStatus =
  | "pending"
  | "running"
  | "complete"
  | "error"
  | "cancelled"
  | "interrupted";

export type DangerLevel = "low" | "medium" | "high";

// =============================================================================
// Activity Items
// =============================================================================

export interface BaseActivityItem {
  id: string;
  type: ActivityItemType;
  timestamp: number;
}

export interface ThinkingItem extends BaseActivityItem {
  type: "thinking";
  content: string;
  isStreaming?: boolean;
}

export interface ToolItem extends BaseActivityItem {
  type: "tool";
  name: string;
  args?: string;
  rawInput?: unknown; // Full tool input (args is truncated for display)
  status: ToolStatus;
  result?: unknown;
  isError?: boolean;
  startedAt?: number;
  completedAt?: number;
  /** Server-reported elapsed time (from SDK tool_progress events) */
  elapsedSeconds?: number;
  /** Whether this tool was auto-allowed via permission memory */
  wasAutoAllowed?: boolean;
  /** If this tool belongs to a sub-agent, the subagent's activity item ID */
  parentSubagentId?: string;
}

export interface PermissionResolution {
  decision: "allow" | "deny";
  timestamp: number;
}

export interface PermissionItem extends BaseActivityItem {
  type: "permission";
  requestId: string;
  toolName: string;
  input: unknown;
  dangerLevel: DangerLevel;
  resolution?: PermissionResolution;
}

export interface TextItem extends BaseActivityItem {
  type: "text";
  content: string;
  isPartial?: boolean;
}

/**
 * HookItem - Hook execution in the activity stream
 * Epic A5: Hooks Integration
 */
export interface HookItem extends BaseActivityItem {
  type: "hook";
  /** Hook name (e.g., 'memory-awareness.mjs') */
  name: string;
  /** Hook event type (e.g., 'UserPromptSubmit', 'PreToolUse') */
  hookEventType?: string;
  /** Whether hook succeeded */
  success: boolean;
  /** Duration in milliseconds */
  durationMs?: number;
  /** Error message if failed */
  error?: string;
}

/**
 * SubagentItem - Subagent execution in the activity stream
 * Epic A5: Subagents Integration
 */
export interface SubagentItem extends BaseActivityItem {
  type: "subagent";
  /** Agent type (e.g., 'researcher', 'analyst', 'designer') */
  agentType: string;
  /** Short description of what the agent is doing */
  description: string;
  /** Current status */
  status: "running" | "complete" | "error" | "cancelled" | "interrupted";
  /** Whether the agent encountered an error */
  isError?: boolean;
  /** Timestamp when agent started (ms since epoch) */
  startedAt?: number;
  /** Timestamp when agent completed (ms since epoch) */
  completedAt?: number;
  /** Duration in milliseconds */
  durationMs?: number;
  /** Total tokens consumed by the subagent (V3 requirement) */
  tokensUsed?: number;
  /** AI-generated progress summary (from SDK task_progress events) */
  progressSummary?: string;
  /** Tool use count from task_progress */
  toolUses?: number;
  /** Tool calls that this sub-agent executed (nested hierarchy) */
  nestedTools?: NestedToolInfo[];
  /** Whether running in background */
  isBackground?: boolean;
}

/** Lightweight tool info for nested display under a sub-agent */
export interface NestedToolInfo {
  id: string;
  name: string;
  status: ToolStatus;
  args?: string;
  result?: unknown;
  isError?: boolean;
  startedAt?: number;
  completedAt?: number;
  /** Server-reported elapsed time (from SDK tool_progress events) */
  elapsedSeconds?: number;
  /**
   * IMPL-2: Display-only streaming text from inner subagent text_delta
   * events while status === 'running'. Cleared on completion.
   */
  streamingText?: string;
  /** IMPL-2: Display-only streaming thinking content. See streamingText. */
  streamingThinking?: string;
}

/**
 * QuestionItem - AskUserQuestion in the activity stream
 * Epic: AskUserQuestion Feature
 */
export interface QuestionOption {
  value: string;
  label: string;
  description?: string;
}

/**
 * Response payload sent when user answers a question
 */
export interface QuestionResponse {
  /** The request ID being responded to */
  requestId: string;
  /** Array of selected option values */
  selectedValues: string[];
  /** Custom text value if user selected "Something else" */
  customValue?: string;
  /** Whether the user explicitly skipped the question */
  skipped?: boolean;
}

export interface QuestionData {
  index: number;
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

export interface QuestionItem extends BaseActivityItem {
  type: "question";
  /** Unique request ID for correlating response */
  requestId: string;
  /** The questions to ask (may be multiple) */
  questions: QuestionData[];
  /** Current question index for multi-question flow */
  currentIndex: number;
  /** Accumulated answers */
  answers: Record<string, string>;
  /** Status of the question */
  status: "pending" | "completed" | "skipped";
}

/**
 * DelegationItem - CLI delegation result in the activity stream
 * Phase 3: Unified Delegation Pipeline
 */
export interface DelegationItem extends BaseActivityItem {
  type: "delegation";
  /** Unique delegation ID */
  delegationId: string;
  /** CLI tool used (gemini, codex, claude, qwen, opencode) */
  tool: string;
  /** Short description of the delegation task */
  description: string;
  /** Current status */
  status: "running" | "completed" | "failed" | "stopped";
  /** Full result text (may be large, collapsible) */
  result?: string;
  /** Duration in milliseconds */
  durationMs?: number;
  /** Total tokens consumed */
  totalTokens?: number;
  /** Execution ID from the CLI executor */
  executionId?: string;
  /** Exit code from the CLI process */
  exitCode?: number;
  /** Model used */
  model?: string;
}

// Union type for all activity items
export type ActivityItem =
  | ThinkingItem
  | ToolItem
  | PermissionItem
  | TextItem
  | HookItem
  | SubagentItem
  | QuestionItem
  | DelegationItem;

// =============================================================================
// Permission Response Types (for callbacks)
// =============================================================================

export interface PermissionResponse {
  requestId: string;
  decision: "allow" | "deny";
  persistence: 'once';
  reason?: string;
}
