/**
 * useSessionIPC - Session IPC Action Methods
 * Tech Debt T2.1 Step 2: Extracted from useStreamingMachineWrapper
 *
 * Provides all user-facing action methods that delegate to the
 * StreamingSession via refs. These are pure callbacks with no
 * subscription or lifecycle management.
 *
 * Dependencies: Receives refs from parent hook (no ref ownership).
 */

'use client';

import { useCallback, useMemo } from 'react';
import type { StreamingSession } from '@/lib/sdk/streaming-session';
import type { PermissionRequest, ChatMessage } from '@/machines/streamingMachine';
import type { ActiveQuestion } from '@/machines/streamingMachine';
import type { QuestionResponse } from '@/components/chat/activity-types';
import type { ChatQueryOptions } from '@/lib/ipc/chat';
import {
  respondToPermission as respondToPermissionIpc,
  type PermissionScope,
} from '@/lib/ipc/permission';
import { respondToQuestionBatch as respondToQuestionBatchIpc } from '@/lib/ipc/question';
import { useCommandCenterStore } from '@/stores/commandCenterStore';
import { useChatSettingsStore } from '@/stores/chatSettingsStore';
import { useSessionStore } from '@/stores/sessionStore';
import { extractTitle } from '@/lib/sdk/title-generator';
import { updateConversationTitle } from '@/lib/ipc/conversation';
import { logger } from '@/lib/logger';

/** Refs owned by the parent hook, passed in for delegation */
export interface SessionIPCRefs {
  sessionRef: React.RefObject<StreamingSession | null>;
  conversationIdRef: React.RefObject<string | null>;
  pendingTitleGeneration: React.RefObject<{ prompt: string; conversationId: string } | null>;
}

/** Values derived from XState context, needed by IPC callbacks */
export interface SessionIPCContext {
  messageCount: number;
  pendingPermissionsMap: Map<string, PermissionRequest> | undefined;
  activeQuestion: ActiveQuestion | null;
}

/** Return type of useSessionIPC */
export interface SessionIPCReturn {
  send: (prompt: string, options?: ChatQueryOptions) => Promise<void>;
  cancel: () => Promise<void>;
  retry: () => void;
  reset: () => void;
  clearSaveError: () => void;
  clearQueue: () => void;
  removeFromQueue: (messageId: string) => void;
  loadMessages: (messages: ChatMessage[]) => void;
  pendingPermissions: PermissionRequest[];
  respondToPermission: (response: {
    requestId: string;
    decision: 'allow' | 'deny';
    persistence: 'once' | 'always';
    scope?: PermissionScope;
    message?: string;
  }) => Promise<void>;
  respondToQuestion: (response: QuestionResponse) => Promise<void>;
  /** A2UI: Navigate back to previous question in multi-question flow */
  goBackQuestion: () => void;
  /** A2UI: Navigate forward to next question in multi-question flow */
  goForwardQuestion: () => void;
  /** Phase 3: Mark that a /clear command is in-flight awaiting SDK confirmation */
  setPendingClear: () => void;
}

/**
 * Hook that provides all IPC action methods for the streaming wrapper.
 * These methods delegate to the StreamingSession via refs.
 */
export function useSessionIPC(
  refs: SessionIPCRefs,
  ctx: SessionIPCContext,
  setSaveError: (error: string | null) => void,
): SessionIPCReturn {
  const { sessionRef, conversationIdRef, pendingTitleGeneration } = refs;
  const { messageCount, pendingPermissionsMap, activeQuestion } = ctx;

  const send = useCallback(
    async (prompt: string, options?: ChatQueryOptions) => {
      const session = sessionRef.current;
      if (!session) {
        throw new Error('Session not initialized');
      }

      const isFirstMessage = messageCount === 0;
      const convId = conversationIdRef.current;

      const { getAccessMode, selectedModel, effort, selectedAgentSlug } =
        useChatSettingsStore.getState();
      // Send the user's requested mode. Rust/sidecar runtime rollout state is
      // the sole enforcement authority and may safely reduce it to Sandboxed.
      session.setAccessMode(getAccessMode());
      session.setModel(selectedModel);
      session.setEffort(effort);
      // VAL-A5: bind selected agent identity to this turn before send.
      session.setAgentSlug(selectedAgentSlug);

      // Immediate heuristic title — set BEFORE session.send() so it appears
      // the instant the user clicks send, not after the IPC round-trip.
      // The AI-generated Haiku title will replace this when it arrives later.
      if (isFirstMessage && convId) {
        pendingTitleGeneration.current = { prompt, conversationId: convId };
        const immediateTitle = extractTitle(prompt);
        if (immediateTitle && immediateTitle !== 'New conversation') {
          useSessionStore.getState().updateActiveSessionTitle(convId, immediateTitle);
          // Persist to DB — covers the edge case where the response errors out
          // (heuristic fallback only fires on state='complete', not 'error').
          // SKIP for ephemeral launchpad sessions: their conversations row is
          // not created until the first delta (ensure_session_row), so this
          // write would always fail "Conversation not found". The title still
          // persists post-promotion via the AI title event or the 6s heuristic
          // fallback; an ephemeral session that errors with zero deltas is
          // dropped entirely, so there is no row to title anyway.
          if (!useSessionStore.getState().activeSession?.ephemeral) {
            updateConversationTitle(convId, immediateTitle).catch(() => {});
          }
        }
        logger.debug('[useSessionIPC] Immediate title for', convId, ':', immediateTitle);
      }

      await session.send(prompt, options?.contentBlocks);
    },
    [messageCount, sessionRef, conversationIdRef, pendingTitleGeneration],
  );

  const cancel = useCallback(async () => {
    const session = sessionRef.current;
    if (!session) return;
    await session.cancel();
  }, [sessionRef]);

  const retry = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    session.retry();
  }, [sessionRef]);

  const reset = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    session.reset();
  }, [sessionRef]);

  const clearSaveError = useCallback(() => {
    setSaveError(null);
  }, [setSaveError]);

  const clearQueue = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    session.clearQueue();
  }, [sessionRef]);

  const removeFromQueue = useCallback(
    (messageId: string) => {
      const session = sessionRef.current;
      if (!session) return;
      session.removeFromQueue(messageId);
    },
    [sessionRef],
  );

  const loadMessages = useCallback(
    (messages: ChatMessage[]) => {
      const session = sessionRef.current;
      if (!session) return;
      session.loadMessages(messages);
    },
    [sessionRef],
  );

  // Permission support
  const pendingPermissions: PermissionRequest[] = useMemo(
    () => (pendingPermissionsMap ? Array.from(pendingPermissionsMap.values()) : []),
    [pendingPermissionsMap],
  );

  const respondToPermission = useCallback(
    async (response: {
      requestId: string;
      decision: 'allow' | 'deny';
      persistence: 'once' | 'always';
      scope?: PermissionScope;
      message?: string;
    }): Promise<void> => {
      const convId = conversationIdRef.current;
      logger.debug('[useSessionIPC] respondToPermission called', {
        requestId: response.requestId,
        decision: response.decision,
        persistence: response.persistence,
        conversationId: convId,
      });
      if (!convId) {
        logger.error('[useSessionIPC] Cannot respond to permission - no conversationId');
        throw new Error('Cannot respond to permission without a conversation');
      }

      try {
        await respondToPermissionIpc({ conversationId: convId, ...response });
        logger.debug(`[useSessionIPC] Permission response sent: ${response.requestId} -> ${response.decision} (${response.persistence})`);

        const session = sessionRef.current;
        if (session) {
          session.sendPermissionResponse(response.requestId, response.decision === 'allow');
        }
      } catch (error) {
        logger.error('[useSessionIPC] Failed to respond to permission:', error);
        throw error;
      }
    },
    [pendingPermissionsMap, conversationIdRef, sessionRef],
  );

  const respondToQuestion = useCallback(
    async (response: QuestionResponse): Promise<void> => {
      const session = sessionRef.current;
      const latestSnapshot = session?.getSnapshot();
      const latestActiveQuestion =
        (latestSnapshot?.context?.activeQuestion as ActiveQuestion | null | undefined) ??
        activeQuestion;
      const currentQuestion = latestActiveQuestion?.questions[latestActiveQuestion.currentIndex];
      if (!currentQuestion || !conversationIdRef.current || !latestActiveQuestion) {
        throw new Error('No active question to respond to');
      }

      const isLastQuestion =
        latestActiveQuestion.currentIndex >= latestActiveQuestion.questions.length - 1;

      const answerDisplay = response.customValue
        ? response.customValue
        : response.selectedValues
            .map((val) => {
              const option = currentQuestion.options.find((opt) => opt.value === val);
              return option?.label || val;
            })
            .join(', ');

      if (response.skipped) {
        const allAnswers: Record<string, string> = { ...latestActiveQuestion.answers };
        for (
          let i = latestActiveQuestion.currentIndex;
          i < latestActiveQuestion.questions.length;
          i++
        ) {
          allAnswers[latestActiveQuestion.questions[i].question] = '';
        }
        await respondToQuestionBatchIpc(
          conversationIdRef.current,
          latestActiveQuestion.requestId,
          allAnswers,
        );
        if (session) {
          session.sendQuestionResponse(latestActiveQuestion.requestId, allAnswers, true);
        }
        // Phase 5: Remove from Command Center cross-session list
        useCommandCenterStore.getState().removeAskUser(latestActiveQuestion.requestId);
      } else if (!isLastQuestion) {
        if (session) {
          session.sendQuestionAdvance(
            latestActiveQuestion.requestId,
            currentQuestion.question,
            answerDisplay,
          );
        }
      } else {
        const allAnswers: Record<string, string> = {
          ...latestActiveQuestion.answers,
          [currentQuestion.question]: answerDisplay,
        };
        await respondToQuestionBatchIpc(
          conversationIdRef.current,
          latestActiveQuestion.requestId,
          allAnswers,
        );
        if (session) {
          session.sendQuestionResponse(latestActiveQuestion.requestId, allAnswers, false);
        }
        // Phase 5: Remove from Command Center cross-session list
        useCommandCenterStore.getState().removeAskUser(latestActiveQuestion.requestId);
      }
    },
    [activeQuestion, conversationIdRef, sessionRef],
  );

  // A2UI: Navigate back to previous question in multi-question flow
  const goBackQuestion = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    session.sendQuestionBack();
  }, [sessionRef]);

  // A2UI: Navigate forward to next question in multi-question flow
  const goForwardQuestion = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    session.sendQuestionForward();
  }, [sessionRef]);

  // Phase 3: Mark /clear as pending SDK confirmation
  const setPendingClear = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    session.setPendingClear();
  }, [sessionRef]);

  return {
    send,
    cancel,
    retry,
    reset,
    clearSaveError,
    clearQueue,
    removeFromQueue,
    loadMessages,
    pendingPermissions,
    respondToPermission,
    respondToQuestion,
    goBackQuestion,
    goForwardQuestion,
    setPendingClear,
  };
}
