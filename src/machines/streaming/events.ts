/**
 * Streaming Machine Events
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Event type definitions for the streaming state machine.
 */

import type { ChatMessage } from "./types";
import type { ActivityItem } from "@/components/chat/activity-types";

// =============================================================================
// Event Types
// =============================================================================

export type StreamingEvent =
  | {
      type: "SEND";
      prompt: string;
      contentBlocks?: import("@/lib/sdk/content-blocks").ContentBlockParam[];
    }
  | { type: "STREAM_START"; requestId: string; messageId: string }
  // IMPL-2: parentToolUseId set when a Pi subagent session produced this chunk.
  // UI nests the streaming text under the outer spawn_subagent card.
  // Mirrors TOOL_START pattern below.
  | { type: "CHUNK"; text: string; parentToolUseId?: string | null }
  | { type: "THINKING"; text: string; parentToolUseId?: string | null }
  // TOOL_STARTING: Early tool detection from stream (before input complete)
  // Allows UI to show "Claude is using X..." immediately
  | {
      type: "TOOL_STARTING";
      toolId: string;
      name: string;
      parentToolUseId?: string | null;
    }
  | {
      type: "TOOL_START";
      toolId: string;
      name: string;
      input: unknown;
      parentToolUseId?: string | null;
    }
  | {
      type: "TOOL_COMPLETE";
      toolId: string;
      result: unknown;
      isError: boolean;
      parentToolUseId?: string | null;
    }
  | {
      type: "TOOL_PROGRESS";
      toolId: string;
      toolName: string;
      elapsedSeconds: number;
      parentToolUseId?: string | null;
    }
  // TOOL_INPUT_DELTA: IMPL-033 — a partial canvas tool-input JSON fragment from
  // the Claude engine's Anthropic input_json_delta deltas (IMPL-031). Drives the
  // html-stream action (accumulate -> extract -> beginHtmlStream/updateStreamingHtml).
  // toolName is carried for parity with TOOL_PROGRESS but the source IPC event
  // (ToolInputDeltaEvent) does not include it, so it is optional.
  | {
      type: "TOOL_INPUT_DELTA";
      toolId: string;
      toolName?: string;
      partialJson: string;
      parentToolUseId?: string | null;
    }
  // USAGE_UPDATE: Real-time token counts from stream
  // Allows UI to show token consumption as response streams
  | { type: "USAGE_UPDATE"; outputTokens: number }
  | {
      type: "COMPLETE";
      stopReason: string;
      /** Compatibility conversation ID. Never use as runtime identity. */
      sessionId: string;
      /** Real engine runtime identity. Omitted when a cached Pi session is reused. */
      runtimeSessionId?: string | null;
      costUsd: number;
      tokenCount: number;
      inputTokens: number;
      durationMs: number;
      cacheReadTokens?: number;
      cacheCreationTokens?: number;
      uncachedInputTokens?: number;
      outputTokens?: number;
      model?: string;
      systemPromptTokensEstimate?: number;
      /** Real engine context window for the live gauge (TASK-004, optional). */
      contextWindow?: number;
      traceId?: string | null;
    }
  | { type: "ERROR"; error: Error }
  | { type: "RETRY" }
  | { type: "RESET" }
  | { type: "CANCEL" }
  | { type: "SET_CONVERSATION_ID"; conversationId: string }
  | { type: "SET_SDK_SESSION_ID"; sdkSessionId: string }
  | { type: "SET_RUNTIME_SESSION_ID"; runtimeSessionId: string | null }
  | { type: "LOAD_MESSAGES"; messages: ChatMessage[] }
  // Permission events (Phase 5: Epic A2)
  | {
      type: "PERMISSION_REQUEST";
      requestId: string;
      toolId: string;
      /** #587 Phase C: local-filesystem obligations + offered scopes (path prompts only) */
      resourceObligations?: Array<{
        capability: "read" | "write" | "delete";
        presentedPath: string;
        resolvedPath: string;
        scopes: Array<"once" | "project" | "global">;
      }> | null;
      toolName: string;
      toolKey?: string;
      serverName?: string;
      projectPath?: string;
      /** Access profile the session was in when it asked (B6, #587) */
      accessMode?: "sandboxed" | "unrestricted";
      input: unknown;
      dangerLevel: "low" | "medium" | "high";
      dangerPatterns: string[];
      /** Conversation ID for filtering in FloatingPermissionOverlay */
      conversationId?: string;
    }
  | {
      type: "PERMISSION_RESPONDED";
      requestId: string;
      decision: "allow" | "deny";
      timestamp: number;
    }
  | {
      type: "PERMISSION_MEMORY_HIT";
      requestId: string;
      toolId: string;
      toolName: string;
      decision: "allow" | "deny";
      memorySource: "project" | "global";
      timestamp: number;
    }
  // Activity Stream persistence event (Epic: Activity Stream & Token Persistence)
  | { type: "RESTORE_ACTIVITY_STREAM"; items: ActivityItem[] }
  // Hook events (Epic A5: Hooks Integration)
  | {
      type: "HOOK_EVENT";
      hookName: string;
      hookEventType?: string;
      success: boolean;
      errorCode?: number;
      durationMs?: number;
      stderr?: string;
    }
  // Subagent events (Epic A5: Subagents Integration)
  | {
      type: "SUBAGENT_START";
      toolId: string;
      agentType: string;
      description: string;
      isBackground?: boolean;
    }
  | {
      type: "SUBAGENT_COMPLETE";
      toolId: string;
      agentId?: string;
      sessionId?: string;
      isError: boolean;
      durationMs?: number;
      cancelled?: boolean;
    }
  // Rate limit events (Phase 4: Agent Robustness)
  | {
      type: "RATE_LIMITED";
      status: "allowed_warning" | "rejected";
      resetsAt?: number;
      rateLimitType?: string;
      utilization?: number;
    }
  // Balance warning events (Phase 3: Billing Auto-Reload)
  | {
      type: "BALANCE_WARNING";
      level: "low" | "critical" | "exhausted";
      message: string;
      balance: number;
      included: number;
    }
  // Task progress events (Phase 3: Agent Robustness)
  | {
      type: "TASK_STARTED";
      taskId: string;
      toolUseId?: string;
      agentType?: string;
    }
  | {
      type: "TASK_PROGRESS";
      taskId: string;
      toolUseId?: string;
      toolUses?: number;
      durationMs?: number;
      summary?: string;
      lastToolName?: string;
    }
  | {
      type: "TASK_NOTIFICATION";
      taskId: string;
      toolUseId?: string;
      status: "completed" | "failed" | "stopped";
      summary: string;
      totalTokens?: number;
      toolUses?: number;
      durationMs?: number;
    }
  // Question events (AskUserQuestion Feature)
  | {
      type: "QUESTION_REQUEST";
      requestId: string;
      conversationId: string;
      questions: Array<{
        index: number;
        question: string;
        header: string;
        options: Array<{ value: string; label: string; description?: string }>;
        multiSelect: boolean;
      }>;
    }
  | {
      type: "QUESTION_ADVANCE";
      requestId: string;
      questionText: string;
      answerValue: string;
    }
  | {
      type: "QUESTION_RESPONSE";
      requestId: string;
      answers: Record<string, string>;
      skipped?: boolean;
    }
  | { type: "QUESTION_BACK" }
  | { type: "QUESTION_FORWARD" }
  // Message Queue events (Message Queue Feature)
  | { type: "CLEAR_QUEUE" }
  | { type: "REMOVE_FROM_QUEUE"; messageId: string }
  | { type: "REORDER_QUEUE"; messageId: string; newIndex: number }
  | { type: "CLEAR_DEQUEUED_CONTENT" }
  | {
      type: "REQUEUE_FAILED_MESSAGE";
      content: string;
      contentBlocks?: import("@/lib/sdk/content-blocks").ContentBlockParam[];
    }
  // Widget Render event (Story 4.7: Widget Render Pipeline)
  // Context Usage Bar (Phase 2.5): Restore persisted input token count on session switch
  | {
      type: "RESTORE_CONTEXT_TOKENS";
      inputTokens: number;
      breakdown?: {
        cacheReadTokens: number;
        cacheCreationTokens: number;
        uncachedInputTokens: number;
        outputTokens: number;
        costUsd: number;
        model: string | null;
        systemPromptTokensEstimate: number;
      };
    }
  // Context Usage Bar: Real-time update from message_start events during streaming
  | { type: "SET_CONTEXT_TOKENS"; inputTokens: number }
  // Compact Boundary (Phase 2: Session Resilience): Context compaction notification
  | { type: "COMPACT_BOUNDARY"; preTokens: number; trigger: string }
  // Compacting Status (Phase 2: Handle compacting status message)
  | { type: "COMPACTING" }
  // Phase 3: /clear async flow — mark that a /clear is awaiting SDK confirmation
  | { type: "SET_PENDING_CLEAR" }
  // CCW (Claude Code Workflows) events — generic payload, UI reads what it needs
  | { type: "CCW_FLOW_UPDATE"; status: string; [key: string]: unknown }
  | { type: "CCW_QUEUE_UPDATE"; [key: string]: unknown } // No top-level `status` — nested in state
  | { type: "CCW_LOOP_UPDATE"; [key: string]: unknown } // status OR finalStatus depending on action
  // Phase 3: CLI delegation output — completion summaries and streaming units
  | {
      type: "CCW_CLI_OUTPUT";
      tool?: string;
      status?: string;
      summary?: string;
      executionId?: string;
      durationMs?: number;
      [key: string]: unknown;
    }
  // Phase 4: Background delegation completion — may arrive after parent query ends
  | {
      type: "DELEGATION_COMPLETE";
      delegationId?: string;
      tool?: string;
      status?: string;
      summary?: string;
      executionId?: string;
      durationMs?: number;
      exitCode?: number;
      [key: string]: unknown;
    }
  // PARA Pipeline events (Plan F) — task pipeline stage changes, progress, queue updates
  | {
      type: "TASK_PIPELINE_UPDATE";
      taskId: string;
      stage: string;
      agentId?: string;
      timestamp?: string;
    }
  | {
      type: "PARA_TASK_PROGRESS";
      taskId: string;
      message?: string;
      filesChanged?: string[];
      testsPass?: boolean;
    }
  | {
      type: "QUEUE_UPDATE";
      queueId: string;
      status: string;
      tasksCompleted: number;
      tasksRemaining: number;
    };
