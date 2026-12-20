/**
 * useTaskExecution Hook
 *
 * Phase B2: Execute Task Flow (reordered for instant feedback)
 *
 * When a user clicks Execute on a task:
 * 1. Create session + streaming session (instant)
 * 2. Update task status to "in_progress" with session link (instant — card moves to In Progress)
 * 3. Load session into sidebar + show toast (instant — user sees feedback)
 * 4. Generate prompt via LLM (SLOW: 2-12s, but user already has visual feedback)
 * 5. Send prompt via StreamingSession (agent starts executing)
 *
 * If step 4 or 5 fails, task is rolled back to "todo" with null sessionId.
 *
 * IMPORTANT: Messages must be sent through StreamingSession.send(), NOT raw IPC.
 * StreamingSession captures the user message, subscribes to sidecar events, and
 * persists both user + assistant messages to the DB on completion.
 */

import { useState, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { createSession } from '@/lib/ipc/conversation';
import { updateTask } from '@/lib/ipc/task-commands';
import { getSessionManager } from '@/hooks/useStreamingSession';
import { RECENT_SESSIONS_LIMIT } from '@/hooks/useSessionLoader';
import { useSessionStore, type Session, type SessionMetadata } from '@/stores/sessionStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { extractTitle } from '@/lib/sdk/title-generator';
import { updateConversationTitle } from '@/lib/ipc/conversation';
import { logger } from '@/lib/logger';
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Parse tags from JSON string or return empty array */
function parseTags(tags: string | null | undefined): string[] {
  if (!tags) return [];
  try {
    const parsed = JSON.parse(tags);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface UseTaskExecutionReturn {
  executeTask: (task: ActiveTaskWithProject) => Promise<void>;
  executingTaskIds: Set<string>;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useTaskExecution(): UseTaskExecutionReturn {
  // Ref for synchronous double-click guard (not subject to React batching lag)
  const executingRef = useRef<Set<string>>(new Set());
  // State for UI (disabled button) — updates asynchronously via React render cycle
  const [executingTaskIds, setExecutingTaskIds] = useState<Set<string>>(new Set());

  const executeTask = useCallback(async (task: ActiveTaskWithProject) => {
    // Synchronous guard: ref is mutable across renders, no stale closure risk
    if (executingRef.current.has(task.id)) {
      logger.debug(`[useTaskExecution] Task ${task.id} already executing, skipping`);
      return;
    }
    executingRef.current.add(task.id);

    // Also update state for UI (disabled button rendering)
    setExecutingTaskIds((prev) => new Set([...prev, task.id]));

    // Track whether task was updated to 'executing' (for rollback on failure)
    let taskUpdatedToExecuting = false;
    let conversationId: string | null = null;

    try {
      // 1. Build task context for prompt generation
      //    Pass all available fields — the sidecar prompt generator uses these
      //    to build a rich, contextual execution prompt
      const taskContext = {
        title: task.title,
        notes: task.notes || '',
        url: task.url || '',
        priority: task.priority ?? 3,
        tags: parseTags(task.tags),
        projectName: task.projectName || '',
        dueDate: task.dueDate || '',
        doDate: task.doDate || '',
        estimateMinutes: task.estimateMinutes || null,
        blockedBy: task.blockedBy || '',
        assignee: task.assignee || '',
        sourcePath: task.sourcePath || '',
      };

      // ── Instant feedback block (all fast, <100ms total) ──────────────

      // 2. Create session (DB records only, no navigation)
      const sessionResult = await createSession('adhoc', task.projectId || undefined);
      conversationId = sessionResult.conversationId;
      const sessionId = sessionResult.sessionId;

      // 3. Create a StreamingSession to handle events + message persistence
      // The StreamingSession subscribes to sidecar events in its constructor
      // and persists both user + assistant messages on completion.
      const sessionManager = getSessionManager();
      const streamingSession = await sessionManager.getOrCreateStreamingSession(
        sessionId,
        conversationId,
      );

      // 4. Update task: status = 'in_progress', sessionId = session_index.id
      //    User sees the card move to In Progress column immediately
      await updateTask(task.id, { status: 'in_progress', sessionId });
      taskUpdatedToExecuting = true;

      // 5. Make session visible in the SIDEBAR only. RC-4: never
      //    setActiveSession here — that hijacked the chat surface the user was
      //    looking at. The task session runs in the background; navigation is
      //    the user's move (AI-with-you) via the toast's View action below.
      const recentSessions = await invoke<SessionMetadata[]>('get_recent_sessions', {
        limit: RECENT_SESSIONS_LIMIT,
      });
      useSessionStore.getState().setRecentSessions(recentSessions);

      // 5b. Signal session as active immediately so sidebar shows breathing dots
      //     during the slow prompt-generation step (2-12s). Without this, the sidebar
      //     shows a static grey dot until send() is called, making it look like nothing
      //     is happening. send() calls setActiveRequest again (idempotent).
      if (conversationId) {
        useSessionStore.getState().setActiveRequest(conversationId, true);
      }

      // 6. Notify user — session runs in background, no navigation away from
      //    the current view. Persistence does NOT depend on activation:
      //    StreamingSession self-subscribes to Tauri events and persists turns
      //    in its constructor (streaming-session.ts). The sidebar running-dot
      //    comes from setActiveRequest (conversationId-keyed), also independent.
      toast.success('Task started', {
        description: task.title,
        action: {
          label: 'View',
          onClick: () => {
            invoke<Session>('load_session', { sessionId })
              .then((s) => {
                useSessionStore.getState().setActiveSession(s);
                useLayoutStore.getState().setViewMode('chat');
              })
              .catch((err) => {
                logger.error('[useTaskExecution] View action failed to load session:', err);
                toast.error('Could not open the task session');
              });
          },
        },
      });

      // ── Slow step (2-12s LLM call) ──────────────────────────────────

      // 7. Generate prompt via sidecar LLM call
      // Rust expects `task: serde_json::Value` (object) and `claude_md: Option<String>`
      // Tauri auto-converts camelCase JS keys to snake_case Rust params
      const prompt = await invoke<string>('generate_task_prompt', {
        task: taskContext,
        claudeMd: null,
      });

      // 7b. Immediate heuristic title — mirrors useSessionIPC.send() lines 89-97.
      //     Without this, task-execution sessions show "Session at HH:MM" until
      //     the sidecar's Haiku title arrives (2-12s later).
      const immediateTitle = extractTitle(prompt);
      if (immediateTitle && immediateTitle !== 'New conversation' && conversationId) {
        useSessionStore.getState().updateActiveSessionTitle(conversationId, immediateTitle);
        updateConversationTitle(conversationId, immediateTitle).catch(() => {});
      }

      // 8. Send via StreamingSession (captures pendingUserMessage, registers
      //    request, subscribes to events, and calls saveConversationTurn on complete)
      await streamingSession.send(prompt);
    } catch (error) {
      logger.error('[useTaskExecution] Failed to execute task:', error);
      toast.error('Failed to start task', { description: task.title });

      // Rollback: revert task to 'todo' if it was already updated to 'in_progress'
      if (taskUpdatedToExecuting) {
        await updateTask(task.id, { status: 'todo', sessionId: null }).catch(() => {});
      }

      // Clear early-set active request flag (clean up if failure happened before send())
      if (conversationId) {
        useSessionStore.getState().setActiveRequest(conversationId, false);
      }
    } finally {
      // Clear synchronous guard
      executingRef.current.delete(task.id);
      // Update UI state
      setExecutingTaskIds((prev) => {
        const next = new Set(prev);
        next.delete(task.id);
        return next;
      });
    }
  }, []); // Empty dep array — ref is stable across renders

  return { executeTask, executingTaskIds };
}
