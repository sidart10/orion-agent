/**
 * useSessionSwitch — shared session-switch logic
 *
 * Extracted verbatim from SessionSelector so BOTH the nested project sessions
 * (ProjectsSection) and the Recent list (SessionSelector) can switch sessions
 * with identical behavior: the debounce guard, the attachment-guard dialog, and
 * the load_session -> setActiveSession -> exitProjectView -> setViewMode('chat')
 * chain.
 *
 * Each consumer calls this hook independently (per-instance state) and renders
 * `renderSwitchDialog()`. Only one switch is ever in flight at a time, so the
 * per-instance dialog is safe.
 */

'use client';

import * as React from 'react';
import { useState, useRef, useMemo, useCallback } from 'react';
import { useSessionStore } from '@/stores/sessionStore';
import { useProjectStore } from '@/stores/projectStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { invoke } from '@tauri-apps/api/core';
import { useAttachmentStore } from '@/stores/attachmentStore';
import { AttachmentSwitchDialog } from '@/components/chat/AttachmentSwitchDialog';
import type { Session } from '@/stores/sessionStore';
import { logger } from '@/lib/logger';

export interface UseSessionSwitchResult {
  /** Switch to a session by id (handles dedupe + attachment guard). */
  switchToSession: (sessionId: string) => Promise<void>;
  /** The session id currently being loaded (null when idle). */
  switchingSessionId: string | null;
  /** Render the attachment-switch confirmation dialog (or null). */
  renderSwitchDialog: () => React.ReactElement | null;
}

export function useSessionSwitch(): UseSessionSwitchResult {
  const activeSessionId = useSessionStore((s) => s.activeSession?.id);
  const setActiveSession = useSessionStore((s) => s.setActiveSession);
  const setLoadingSession = useSessionStore((s) => s.setLoadingSession);
  const setSessionError = useSessionStore((s) => s.setSessionError);

  // Track which session is being loaded (TIGER Step 3.2 fix)
  const [switchingSessionId, setSwitchingSessionId] = useState<string | null>(null);

  // Phase 2: Attachment guard — tracks pending switch when unsent attachments exist
  const [pendingSwitchSessionId, setPendingSwitchSessionId] = useState<string | null>(null);

  // Phase 5: True debounce using ref to prevent ANY concurrent switches
  // This prevents rapid clicks on DIFFERENT sessions from queuing
  const switchingRef = useRef(false);

  // Shared session-switch core — used by both handleSessionClick and handleConfirmSwitch
  const executeSwitchToSession = useCallback(
    async (sessionId: string) => {
      if (switchingRef.current) return;
      switchingRef.current = true;
      setSwitchingSessionId(sessionId);
      setLoadingSession(true);
      const prevConversationId = useSessionStore.getState().activeSession?.conversationId;
      try {
        const session = await invoke<Session>('load_session', { sessionId });
        setActiveSession(session);
        // Clean up blob URLs from previous conversation
        if (prevConversationId && session.conversationId) {
          useAttachmentStore
            .getState()
            .onConversationSwitch(prevConversationId, session.conversationId);
        }
        // Exit project landing page and command center so ChatColumn renders
        useProjectStore.getState().exitProjectView();
        useLayoutStore.getState().setViewMode('chat');
      } catch (error) {
        logger.error('Failed to load session:', error);
        setSessionError(error instanceof Error ? error.message : 'Failed to load session');
      } finally {
        setLoadingSession(false);
        setSwitchingSessionId(null);
        switchingRef.current = false;
      }
    },
    [setLoadingSession, setActiveSession, setSessionError],
  );

  const handleSessionClick = useCallback(
    async (sessionId: string) => {
      // Skip if already loading this session
      if (switchingSessionId === sessionId) return;
      // Skip if already active AND currently viewing the chat
      // Allow re-click when on a project page, Resources, Command Center, etc.
      const isOnProjectPage = useProjectStore.getState().isViewingProjectLanding;
      const isOnNonChatView = useLayoutStore.getState().viewMode !== 'chat';
      if (!isOnProjectPage && !isOnNonChatView && activeSessionId === sessionId) return;

      // Phase 2: Attachment guard — show dialog if unsent attachments exist
      const currentConversationId = useSessionStore.getState().activeSession?.conversationId;
      if (currentConversationId) {
        const pendingAttachments = useAttachmentStore
          .getState()
          .getAttachments(currentConversationId);
        if (pendingAttachments.length > 0) {
          setPendingSwitchSessionId(sessionId);
          return;
        }
      }

      await executeSwitchToSession(sessionId);
    },
    [activeSessionId, switchingSessionId, executeSwitchToSession],
  );

  // Phase 2: Attachment guard — confirm discard and proceed with switch
  const handleConfirmSwitch = useCallback(async () => {
    if (!pendingSwitchSessionId) return;
    const currentConversationId = useSessionStore.getState().activeSession?.conversationId;
    if (currentConversationId) {
      useAttachmentStore.getState().clearAttachments(currentConversationId);
    }
    const sessionId = pendingSwitchSessionId;
    setPendingSwitchSessionId(null);
    await executeSwitchToSession(sessionId);
  }, [pendingSwitchSessionId, executeSwitchToSession]);

  // Phase 2: Attachment guard — cancel switch, stay on current session
  const handleCancelSwitch = useCallback(() => {
    setPendingSwitchSessionId(null);
  }, []);

  // Phase 2: Compute attachment count for dialog display.
  // Uses useMemo (not an IIFE) so it recalculates when the dialog opens.
  const activeConversationId = useSessionStore((s) => s.activeSession?.conversationId);
  const pendingAttachmentCount = useMemo(() => {
    if (!activeConversationId || !pendingSwitchSessionId) return 0;
    return useAttachmentStore.getState().getAttachments(activeConversationId).length;
  }, [activeConversationId, pendingSwitchSessionId]);

  const renderSwitchDialog = useCallback((): React.ReactElement | null => {
    if (pendingSwitchSessionId === null) return null;
    return (
      <AttachmentSwitchDialog
        attachmentCount={pendingAttachmentCount}
        onConfirm={handleConfirmSwitch}
        onCancel={handleCancelSwitch}
      />
    );
  }, [pendingSwitchSessionId, pendingAttachmentCount, handleConfirmSwitch, handleCancelSwitch]);

  return {
    switchToSession: handleSessionClick,
    switchingSessionId,
    renderSwitchDialog,
  };
}
