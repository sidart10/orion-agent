/**
 * ChatColumn Component
 * Story 1.5: Main Chat Column
 * Story 2.5/2.6: SDK Integration with XState streaming
 *
 * Main chat column container - the center piece of the three-column layout.
 * Now wired to useStreamingMachine for real SDK integration.
 *
 * Acceptance Criteria:
 * - AC#1: Center column fills remaining space (flex: 1)
 * - AC#2: Contains scrollable message area
 * - AC#3: Contains fixed input area at bottom
 * - AC#4: Chat area width floor is owned by the surrounding split layout
 *
 * Layout Reference:
 * +----------------+----------------------+------------------+
 * |  LEFT SIDEBAR  |      CHAT AREA       |   RIGHT PANEL    |
 * |     280px      |      (flex-1)        |   (320px/480px)  |
 * +----------------+----------------------+------------------+
 *
 * Internal Structure:
 * +------------------------+
 * |      ChatHeader        | <- 80px, title + search
 * +------------------------+
 * |      MessageArea       | <- flex-1, scrollable
 * +------------------------+
 * |      ChatInput         | <- fixed at bottom
 * +------------------------+
 *
 * Accessibility:
 * - <main> semantic element
 * - role="region" with aria-label="Chat"
 */

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { cn } from '@/lib/utils';
import { DURATION, EASE } from '@/lib/motion/tokens';
import { ChatHeader } from './ChatHeader';
import { MessageArea } from './MessageArea';
import { ChatInput } from './ChatInput';
import { LaunchpadView } from './LaunchpadView';
import { UserMessage } from './UserMessage';
import { AgentMessage } from './AgentMessage';
import type { ActivityItem } from './activity-types';
import { FloatingPermissionOverlay } from './permission';
import { A2UIQuestionSurface } from './A2UIQuestionSurface';
import { QueuedMessageBubble } from './QueuedMessageBubble';
import { getUserFriendlyMessage, isSidecarError, MAX_RETRIES } from '@/lib/sdk/errors';
import { ErrorCard } from './ErrorCard';
import { FEATURES } from '@/lib/feature-flags';
import { useSessionStore } from '@/stores/sessionStore';
import type { ChatMessage as StoredMessage } from '@/stores/sessionStore';
import { useOnboardingTourStore } from '@/stores/onboardingTourStore';
import { usePendingPromptStore } from '@/stores/pendingPromptStore';
import { useComposerQueueStore, type QueuedSend } from '@/stores/composerQueueStore';
import { useArchiveStore } from '@/stores/archiveStore';
import { useProjectStore } from '@/stores/projectStore';
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks';
import type { ProjectWithOpenCount } from '@/lib/para/queries/projects';
import type { CronJobRecord } from '@/lib/ipc/cron';
import { renameSession } from '@/lib/ipc/conversation';
import { mergeSessionHistory, type SessionExportFormat } from '@/lib/chat/session-export';
import { loadOlderStoredMessages, saveSessionExport } from '@/lib/chat/save-session-export';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import type { UseStreamingMachineReturn } from '@/hooks/useStreamingMachineWrapper';
import { detectSlashCommand } from '@/lib/slash-commands/detection';
import { executeCommand } from '@/lib/slash-commands/executor';
import { CompactBoundaryToast } from './CompactBoundaryToast';
import { InterruptedWorkBanner } from './InterruptedWorkBanner';
import { AgentInterruptStack } from './AgentInterruptStack';
import { useRouter } from 'next/navigation';
import { useSessionSwitch } from '@/hooks/useSessionSwitch';
import { logger } from '@/lib/logger';
import { DragDropZone } from './DragDropZone';
import { addAttachmentsWithToast } from '@/lib/attachments';
import { useLayoutStore } from '@/stores/layoutStore';
import { TerminalOverlay } from '@/components/terminal';

// Placeholder activity shown from the moment a message is sent until the
// first real activity item (thinking/tool/text) arrives. Without it the
// message area is blank through sidecar spawn + model first-token latency.
const PENDING_THINKING_STREAM: ActivityItem[] = [
  { id: 'pending-thinking', type: 'thinking', content: '', isStreaming: true, timestamp: 0 },
];

export interface ChatColumnProps {
  /** CSS class overrides */
  className?: string;
  /** Streaming machine instance from parent (lifted to AppShell for sharing) */
  streamingMachine: UseStreamingMachineReturn;
}

export function ChatColumn({ className, streamingMachine }: ChatColumnProps) {
  const {
    messages,
    isStreaming,
    isSending,
    error,
    send,
    cancel,
    retry,
    stateValue,
    retryAttempt,
    session,
    isSessionReady,
    readySessionId, // Auto-send swap guard: the session id isSessionReady refers to
    saveError, // Issue #7: Track save failures
    clearSaveError, // Issue #7: Dismiss save error
    pendingPermissions = [], // Epic A2: Permission requests awaiting user response (default to empty array)
    respondToPermission, // Epic A2: Callback to respond to permission requests
    activityStream, // Epic: Compact Activity Stream - timeline UI data
    streamingOutputTokens, // Epic: Activity Stream Enhancements - live token count
    activeQuestion, // AskUserQuestion: Active question awaiting user response
    respondToQuestion, // AskUserQuestion: Callback to respond to question
    goBackQuestion, // A2UI: Navigate back in multi-question flow
    goForwardQuestion, // A2UI: Navigate forward in multi-question flow
    pendingMessages = [], // Message Queue: queued messages
    queueOverflow = false, // Message Queue: overflow flag
    clearQueue, // Message Queue: clear all queued
    removeFromQueue, // Message Queue: remove specific message
    contextInputTokens = 0, // Phase 2.5: Context window usage
    contextTokenBreakdown = null, // Context tooltip breakdown
    lastCompactBoundary = null, // Phase 2: Session Resilience compact boundary
    lastTraceId = null, // Langfuse Feedback: traceId from last completed turn
    setPendingClear, // Phase 3: Mark /clear as pending SDK confirmation
    rateLimitInfo = null, // Phase 4: Rate limit info from SDK
    balanceWarning = null, // Phase 3 (Billing): Balance warning from post-query check
  } = streamingMachine;

  // Get active session for header display (Epic 5 TIGER Step 3.3)
  const activeSession = useSessionStore((s) => s.activeSession);
  // Launchpad "Pick Up Where You Left Off" rows reuse the canonical sidebar
  // session-switch (debounce + attachment guard + load_session chain). These
  // rows were previously DEAD: LaunchpadView's onRecentActivate was never
  // wired, so clicks only fired the debug fallback event (found 2026-06-11).
  const { switchToSession, renderSwitchDialog } = useSessionSwitch();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const router = useRouter();

  // Embedded Terminal v2: reactive subscription for overlay visibility
  const isTerminalOpen = useLayoutStore((s) => s.isTerminalOpen);

  const handleLoadEarlierMessages = useCallback(async () => {
    const session = useSessionStore.getState().activeSession;
    if (!session?.conversationId || !session.messages.length) return;
    setLoadingOlder(true);
    try {
      // Use the DB-stored messages (which have createdAt as ISO string)
      const oldestStoredMessage = session.messages[0];
      const olderMessages = await invoke<StoredMessage[]>('load_older_messages', {
        conversationId: session.conversationId,
        beforeDate: oldestStoredMessage.createdAt,
        limit: 50,
      });
      if (olderMessages.length > 0) {
        useSessionStore.getState().prependMessages(olderMessages);
      }
    } catch (e) {
      logger.warn('[ChatColumn] Failed to load older messages:', e);
    } finally {
      setLoadingOlder(false);
    }
  }, []);

  // Session management handlers (Phase 4-7)
  const handleHeaderRename = useCallback(async (newTitle: string) => {
    const session = useSessionStore.getState().activeSession;
    if (!session) return;
    try {
      await renameSession(session.conversationId, newTitle);
      useSessionStore.getState().renameSession(session.conversationId, newTitle);
    } catch (_e) {
      toast.error('Failed to rename session');
    }
  }, []);

  const handleHeaderArchive = useCallback(async () => {
    const session = useSessionStore.getState().activeSession;
    if (!session) return;
    try {
      // F-005 (M4): archive through the dual-table `archive_item` backend — it
      // sets `is_archived`/`archived_at` on BOTH `session_index` AND
      // `conversations`, so the session surfaces in the Archive hub. The legacy
      // `archiveSession` IPC only set `is_active=0`, which hid the row from the
      // sidebar but left the session invisible to the Archive hub. `session.id`
      // is the `session_index.id`; the Rust command resolves the conversation.
      await useArchiveStore.getState().archiveItem(session.id, 'session');
      useSessionStore.getState().removeSession(session.conversationId);
      toast.success('Session archived');
    } catch (_e) {
      toast.error('Failed to archive session');
    }
  }, []);

  // #636: export the WHOLE session (not just the loaded window) to a local
  // file via the native save dialog. Older stored pages are folded in first.
  const handleHeaderExport = useCallback(
    async (format: SessionExportFormat) => {
      const session = useSessionStore.getState().activeSession;
      if (!session) return;
      try {
        const oldestLoaded = session.messages[0];
        const older =
          session.hasMoreMessages && oldestLoaded
            ? await loadOlderStoredMessages(session.conversationId, oldestLoaded.createdAt)
            : [];
        const all = mergeSessionHistory([...older, ...session.messages], messages);
        const title = session.title || session.displayName || 'Chat session';
        const path = await saveSessionExport(all, title, format);
        if (path) toast.success(`Session exported to ${path}`);
      } catch (e) {
        logger.warn('[ChatColumn] Session export failed:', e);
        toast.error('Failed to export session');
      }
    },
    [messages],
  );

  // RC-2 failure recovery: restore failed text to the composer via the EXISTING
  // prefill seam (autoSend:false = prefill-only; ChatInput's effect fills the
  // editor and re-injects contentBlocks as attachments — exactly the restore we
  // want). MERGE with any prior restore instead of overwriting the single slot.
  const restoreToComposer = useCallback((item: QueuedSend) => {
    const prior = usePendingPromptStore.getState().pending;
    const merged =
      prior?.autoSend === false
        ? {
            message: `${prior.message}\n\n${item.message}`,
            contentBlocks: [...(prior.contentBlocks ?? []), ...(item.contentBlocks ?? [])],
            autoSend: false as const,
          }
        : { message: item.message, contentBlocks: item.contentBlocks, autoSend: false as const };
    usePendingPromptStore.getState().setPending(merged);
    toast.error('Message failed to send', {
      description: 'Your text was restored to the composer.',
    });
  }, []);

  // Handle sending messages via the streaming machine
  // Epic A5: Detect and handle slash commands
  const handleSend = useCallback(
    (
      message: string,
      contentBlocks?: import('@/lib/sdk/content-blocks').ContentBlockParam[],
      opts?: { fromQueue?: boolean },
    ): Promise<void> => {
      // RC-2 fix: during a session swap sessionRef is null/stale for a window.
      // Enqueue instead of letting send() throw "Session not initialized". Also
      // enqueue when the queue is non-empty even if ready — preserves FIFO order
      // (a direct send must not overtake an earlier queued message). Slash
      // commands re-parse at delivery since the delivery effect routes back
      // through handleSend. `fromQueue` deliveries bypass the gate: the delivery
      // effect re-checked readiness and dequeued the head already — without the
      // bypass a non-empty remainder would re-enqueue the head behind it (FIFO
      // inversion + a never-terminating drain loop).
      if (!opts?.fromQueue) {
        const current = useSessionStore.getState().activeSession;
        const queueBusy = useComposerQueueStore.getState().queue.length > 0;
        if (!isSessionReady || readySessionId !== current?.id || queueBusy) {
          useComposerQueueStore.getState().enqueue({ message, contentBlocks });
          return Promise.resolve();
        }
      }

      // Returned so callers (e.g. the auto-send effect) can catch async send
      // rejections — `send` is async and throws "Session not initialized" if the
      // streaming session isn't wired up. void by default for fire-and-forget.
      let sendPromise: Promise<void> = Promise.resolve();

      // RC-2: a rejected send must never silently vanish the user's text — the
      // editor was already cleared by ChatInput. Restore the ORIGINAL message
      // (not effectiveInput) to the composer and surface a toast.
      // Promise.resolve-wrapped: send() is async in production but mocks/edge
      // paths may return non-promises — never let the .catch itself throw.
      const dispatch = (outgoing: string): Promise<void> =>
        Promise.resolve(send(outgoing, { contentBlocks })).catch((err) => {
          logger.error('[ChatColumn] Send failed:', err);
          restoreToComposer({ message, contentBlocks });
        });

      // Check if this is a slash command
      if (detectSlashCommand(message)) {
        // Execute command — Phase 3: /clear no longer fires clearLocalMessages synchronously
        const result = executeCommand(message, {
          openTerminal: () => useLayoutStore.getState().openTerminal(),
        });

        logger.debug('[ChatColumn] Slash command detected:', message, 'result:', result);

        // Phase 3: If command requires SDK confirmation, set pending flag
        // The streaming machine will handle the UI reset on COMPLETE
        if (result.requiresConfirmation) {
          setPendingClear();
        }

        // PARA commands and /terminal return passToSdk:false; everything else is sent
        // T1: Use effectiveInput when skill name differs from command name
        if (result.passToSdk) {
          sendPromise = dispatch(result.effectiveInput || message);
        }
      } else {
        // Regular message - send directly
        sendPromise = dispatch(message);
      }

      // Complete tour-chat phase on first message during onboarding
      const tourState = useOnboardingTourStore.getState();
      if (
        tourState.tourActive &&
        !tourState.isComplete &&
        !tourState.completedPhases.has('tour-chat')
      ) {
        tourState.completePhase('tour-chat');
      }

      return sendPromise;
    },
    [send, setPendingClear, isSessionReady, readySessionId, restoreToComposer],
  );

  // DragDropZone: handle OS file drops into chat
  const handleFilesDropped = useCallback(
    (files: File[]) => {
      addAttachmentsWithToast(activeSession?.conversationId || 'default', files);
    },
    [activeSession?.conversationId],
  );

  // Auto-send pending prompt (chat-driven automation UX)
  // TIGER-2: Reactive pattern — no setTimeout, re-fires when stateValue transitions
  const consumePendingPrompt = usePendingPromptStore((s) => s.consume);

  useEffect(() => {
    if (stateValue !== 'idle') return;
    if (!isSessionReady) return;
    // Session-swap guard: `isSessionReady` is React state that lags one render
    // behind the streaming session ref during a session switch. When an in-place
    // consumer (Studio "New agent/skill/hook", QuickPrompt) sets the active
    // session and switches the view WITHOUT a route remount, this effect can run
    // with a stale `isSessionReady === true` for the PREVIOUS session while the
    // new session's sessionRef.current is still null — firing send() against a
    // null session → "Session not initialized" + a lost prompt. Gating on
    // `readySessionId === activeSession.id` makes readiness session-specific:
    // during the swap render readySessionId still points at the old id, so we
    // wait until the new session is genuinely wired up before auto-sending.
    if (readySessionId !== activeSession?.id) return;
    // Removed messages.length > 0 guard — Edit with AI needs to send in existing
    // conversations. Session restore safety is already handled by stateValue !== 'idle'
    // (machine is in 'loading' state during restore, not 'idle').

    const pendingSnapshot = usePendingPromptStore.getState().pending;
    if (pendingSnapshot?.autoSend === false) return;

    const pending = consumePendingPrompt();
    if (!pending) return;

    // Re-queue on failure so a transient not-ready window never silently drops
    // the user's prompt and the rejection never surfaces as an unhandled-error
    // overlay (defense in depth — the readySessionId gate above should already
    // prevent the null-session case). handleSend's send() can fail either
    // synchronously (immediate throw) or asynchronously (rejected promise), so
    // guard both: the try/catch covers the sync throw, .catch covers the reject.
    const requeue = (err: unknown) => {
      logger.error('[ChatColumn] Auto-send failed, re-queuing prompt:', err);
      usePendingPromptStore.getState().setPending(pending);
    };
    try {
      const result = handleSend(pending.message, pending.contentBlocks);
      if (result && typeof result.then === 'function') {
        void result.catch(requeue);
      }
    } catch (err) {
      requeue(err);
    }
  }, [
    stateValue,
    isSessionReady,
    readySessionId,
    activeSession?.id,
    consumePendingPrompt,
    handleSend,
  ]);

  // RC-2 delivery: drain the composer send-queue FIFO once THIS session is
  // wired. Sibling of (not a replacement for) the auto-send effect above —
  // that one is the automation/prefill seam and stays untouched.
  const queueLength = useComposerQueueStore((s) => s.queue.length);
  const drainingRef = useRef(false);

  useEffect(() => {
    if (queueLength === 0) return;
    if (stateValue !== 'idle') return;
    if (!isSessionReady) return;
    if (readySessionId !== activeSession?.id) return;
    if (drainingRef.current) return; // re-entrancy guard (Strict Mode / re-renders mid-drain)

    drainingRef.current = true;
    void (async () => {
      try {
        // Deliver sequentially; re-check readiness against STORE truth before
        // each send — if the user swaps sessions mid-drain, stop and leave the
        // remainder queued (this effect re-fires on the next readiness flip).
        for (;;) {
          const live = useSessionStore.getState().activeSession;
          if (!isSessionReady || readySessionId !== live?.id) break;
          const item = useComposerQueueStore.getState().dequeue();
          if (!item) break;
          try {
            await handleSend(item.message, item.contentBlocks, { fromQueue: true });
          } catch (err) {
            // Async send rejections are already restored inside handleSend's
            // dispatch catch; this guards sync throws (slash executor etc.).
            logger.error('[ChatColumn] Queued send failed:', err);
            restoreToComposer(item);
            break;
          }
        }
      } finally {
        drainingRef.current = false;
      }
    })();
  }, [
    queueLength,
    stateValue,
    isSessionReady,
    readySessionId,
    activeSession?.id,
    handleSend,
    restoreToComposer,
  ]);

  // RC-2 eviction: if session wiring FAILS (hot-limit throw → initError →
  // wrapper `error`), the queue would otherwise wait forever with the editor
  // already cleared. Evict everything back to the composer, merged, one toast.
  useEffect(() => {
    if (!error) return;
    const stranded = useComposerQueueStore.getState().drainAll();
    if (stranded.length === 0) return;
    restoreToComposer({
      message: stranded.map((s) => s.message).join('\n\n'),
      contentBlocks: stranded.flatMap((s) => s.contentBlocks ?? []),
    });
  }, [error, restoreToComposer]);

  // ── Command Center launchpad: click → scoped chat (IMPL-004) ─────────────
  // ALL of the handlers below are ADDITIVE. None touches handleSend, the
  // ephemeral session creation/promotion, or the launchpad<->chat swap. A plain
  // row click STAGES a scoped draft (user owns the send — AI-WITH-YOU); the gold
  // "Ask Orion to handle it" CTA hands off via the EXISTING pendingPromptStore ->
  // consumePendingPrompt -> handleSend auto-send seam above.
  const [launchpadDraft, setLaunchpadDraft] = useState<string | undefined>(undefined);

  // Scope the active (ephemeral) chat to a project WITHOUT a DB write.
  // updateSessionProject is a pure Zustand mutation (NO conversation_id-keyed
  // IPC), so it is safe on the un-promoted ephemeral session — no FK-787 race.
  // The send reads activeSession.projectId (useStreamingSession), so the scope
  // is applied when the user sends / the hand-off auto-sends.
  const scopeChatToProject = useCallback(
    (projectId: string | null | undefined, projectName?: string | null) => {
      if (!projectId) return;
      const conversationId = useSessionStore.getState().activeSession?.conversationId;
      if (conversationId) {
        useSessionStore
          .getState()
          .updateSessionProject(conversationId, projectId, projectName ?? undefined);
      }
      useProjectStore.getState().setCurrentProjectId(projectId);
    },
    [],
  );

  // Plain row click — stage a scoped draft; the user owns the send.
  const handleTaskActivate = useCallback(
    (task: ActiveTaskWithProject) => {
      scopeChatToProject(task.projectId, task.projectName);
      setLaunchpadDraft(`Let's work on: ${task.title}`);
    },
    [scopeChatToProject],
  );

  // "Ask Orion to handle it" — explicit one-click hand-off (auto-send).
  const handleTaskHandoff = useCallback(
    (task: ActiveTaskWithProject) => {
      scopeChatToProject(task.projectId, task.projectName);
      usePendingPromptStore.getState().setPending({
        message: `Please handle this task: ${task.title}. Take it as far as you can and tell me what needs my decision.`,
        source: 'selection',
      });
    },
    [scopeChatToProject],
  );

  // In-progress resume. task.sessionId is a CONVERSATION id, but
  // switchToSession -> load_session expects the session_index.id (WHERE si.id=?),
  // so resume the exact session only when it maps in recentSessions; otherwise
  // hand the task off as a scoped "continue" prompt (always works).
  const handleInProgressActivate = useCallback(
    (task: ActiveTaskWithProject) => {
      scopeChatToProject(task.projectId, task.projectName);
      const match = task.sessionId
        ? useSessionStore.getState().recentSessions.find((s) => s.conversationId === task.sessionId)
        : undefined;
      if (match) {
        void switchToSession(match.id);
        return;
      }
      usePendingPromptStore.getState().setPending({
        message: `Let's continue working on: ${task.title}. Pick up where it left off and tell me what needs my input.`,
        source: 'selection',
      });
    },
    [scopeChatToProject, switchToSession],
  );

  // Project row — enter that project's view.
  const handleProjectActivate = useCallback((project: ProjectWithOpenCount) => {
    useProjectStore.getState().enterProjectView(project.id);
  }, []);

  // Automation row — open the Automations full-page view (minimal acceptable
  // navigation; per-job deep-link is out of scope). `_job` arg intentionally
  // unused — the handler shape accepts CronJobRecord | null from LaunchpadView.
  const handleAutomationActivate = useCallback((_job: CronJobRecord | null) => {
    useLayoutStore.getState().setViewMode('automations');
  }, []);

  // Interrupted work banner — show after restore, dismiss on send or user action.
  // Visibility is DERIVED at the render site (showInterruptedBanner && idle):
  // no force-hide effect fighting the reset below. TIGER-9: switching to a
  // background-streaming session never shows the banner because stateValue is
  // not 'idle'; post-send disappearance is handled by InterruptedWorkBanner's
  // own interruptedCount gate (activityStream is cleared on next send).
  const [showInterruptedBanner, setShowInterruptedBanner] = useState(true);

  // Reset banner visibility on session switch (single writer effect)
  useEffect(() => {
    setShowInterruptedBanner(true);
  }, [activeSession?.conversationId]);

  // Rate-limit countdown tick — gated 1s interval, only while a rejected
  // rate limit with a known reset time is on screen (mirrors MessageArea's
  // gated-interval pattern). Cleans up on unmount/condition end (Strict Mode safe).
  const [nowSec, setNowSec] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (rateLimitInfo?.status !== 'rejected' || rateLimitInfo.resetsAtSec == null) return;
    setNowSec(Date.now() / 1000);
    const interval = setInterval(() => setNowSec(Date.now() / 1000), 1000);
    return () => clearInterval(interval);
  }, [rateLimitInfo]);

  const handleContinueInterrupted = useCallback(() => {
    setShowInterruptedBanner(false);
    handleSend(
      'Please continue where you left off — my previous operations were interrupted by an app restart.',
    );
  }, [handleSend]);

  // S6: forward path for the error card — hand the failure back to Orion to diagnose.
  const handleAskOrionToFix = useCallback(() => {
    if (!error) return;
    handleSend(
      `You hit this error: ${getUserFriendlyMessage(error)}. Can you diagnose what went wrong and fix it?`,
    );
  }, [error, handleSend]);

  // Determine if we have real messages or should show demo
  const hasMessages = messages.length > 0;

  // A turn is in flight but nothing has streamed yet: render "Thinking..."
  // immediately instead of a blank gap.
  const awaitingFirstActivity =
    (isSending || isStreaming) &&
    !activeQuestion &&
    !error &&
    !(activityStream && activityStream.length > 0);
  const lastMessage = messages[messages.length - 1];
  const showPendingAssistant = awaitingFirstActivity && lastMessage?.role !== 'assistant';

  // TASK-006: gate the launchpad->dock motion on prefers-reduced-motion. JS motion
  // is not covered by the global CSS reset (motion-conventions.md Rule 3).
  const reduceMotion = useReducedMotion();

  return (
    <DragDropZone onFilesDropped={handleFilesDropped}>
      <main
        aria-label="Chat conversation"
        className={cn(
          // Layout: fills remaining space
          'flex-1',
          // Allow the resizable split to own the width floor; fixed inner mins
          // force the chat under neighboring panes when the canvas/sidebar split
          // gets tight.
          'min-w-0',
          // Internal layout: column for MessageArea + ChatInput
          'flex flex-col',
          // Height: fills container
          'h-full',
          // Contain content within computed flex width (prevents Activity Stream from going behind sidebar)
          'overflow-hidden',
          // Relative positioning for FloatingPermissionOverlay (Epic A2)
          'relative',
          // Background: near-black panel for chat area (finalized mockup .panel = --bg-0)
          'bg-orion-bg',
          className,
        )}
      >
        <ChatHeader
          title={activeSession?.displayName || (hasMessages ? 'Chat' : 'New Conversation')}
          onRename={handleHeaderRename}
          onArchive={handleHeaderArchive}
          onExport={hasMessages ? handleHeaderExport : undefined}
        />
        <CompactBoundaryToast lastCompactBoundary={lastCompactBoundary} />
        {/* TASK-006 (chat-v3 chunk-2 agent-interrupts): passive inline interrupt
          stack at the top of the chat body. App-DERIVED (cron failures /
          low balance), never app-INITIATED — renders only because the user is
          viewing chat. Returns null when there is nothing to show. */}
        <AgentInterruptStack />
        <MessageArea
          messageCount={messages.length + pendingMessages.length}
          isStreaming={isStreaming}
        >
          {/* Launchpad <-> chat is an INSTANT swap, deliberately not animated.
            The previous AnimatePresence exit fade (in both the per-block and
            single-wrapper forms) left a zombie launchpad permanently mounted
            above the restored messages whenever hasMessages flipped during the
            boot-restore window (React 19 Strict Mode double-mount corrupts the
            presence bookkeeping — reproduced 2026-06-11 on three clean loads).
            The dock composer's 200ms entrance below preserves the transition
            feel; do not re-wrap this in AnimatePresence without solving boot.
            The launchpad yields to an error (ISS-20260424-001): on a failed
            first turn it must bail so the inline error card is reachable — no
            send/ephemeral logic is touched. */}
          {!hasMessages && !activeQuestion && !error && (
            <LaunchpadView
              onSend={handleSend}
              onRecentActivate={(s) => switchToSession(s.id)}
              initialText={launchpadDraft}
              onTaskActivate={handleTaskActivate}
              onTaskHandoff={handleTaskHandoff}
              onInProgressActivate={handleInProgressActivate}
              onProjectActivate={handleProjectActivate}
              onAutomationActivate={handleAutomationActivate}
              onStarterDraft={setLaunchpadDraft}
            />
          )}
          {hasMessages && (
            <div className="space-y-6">
              {activeSession?.hasMoreMessages && (
                <div className="flex justify-center py-2">
                  <button
                    onClick={handleLoadEarlierMessages}
                    disabled={loadingOlder}
                    className="text-xs text-orion-fg-muted hover:text-orion-fg transition-colors px-3 py-1.5 border border-orion-border hover:border-orion-fg-muted"
                  >
                    {loadingOlder ? 'Loading...' : 'Load earlier messages'}
                  </button>
                </div>
              )}
              {messages.map((msg) =>
                msg.role === 'user' ? (
                  <UserMessage
                    key={msg.id}
                    content={msg.content}
                    contentBlocks={msg.contentBlocks}
                  />
                ) : (
                  <AgentMessage
                    key={msg.id}
                    content={msg.content}
                    isStreaming={msg.isStreaming}
                    onSendMessage={handleSend}
                    onCancel={msg.isStreaming ? cancel : undefined}
                    // TIGER-1: Conditionally pass permissions based on feature flag
                    // When floating permissions enabled, don't pass to AgentMessage (avoid duplicate UI)
                    pendingPermissions={
                      msg.isStreaming && !FEATURES.ENABLE_FLOATING_PERMISSIONS
                        ? pendingPermissions
                        : undefined
                    }
                    onPermissionRespond={
                      msg.isStreaming && !FEATURES.ENABLE_FLOATING_PERMISSIONS
                        ? respondToPermission
                        : undefined
                    }
                    // Bug 3 FIX: Pass activity stream to ALL assistant messages
                    // - Last message: Use live activityStream from streaming machine (for active streaming)
                    // - Historical messages: Use persisted activityStream from msg object (loaded from DB)
                    activityStream={
                      msg.role === 'assistant'
                        ? msg.id === messages[messages.length - 1]?.id
                          ? msg.isStreaming && awaitingFirstActivity
                            ? PENDING_THINKING_STREAM // Nothing streamed yet
                            : activityStream // Live stream for current/last message
                          : msg.activityStream // Persisted stream for historical messages
                        : undefined
                    }
                    // Epic: Activity Stream Enhancements - pass token count for header display
                    streamingOutputTokens={msg.isStreaming ? streamingOutputTokens : undefined}
                    // Completion stats: live from XState session or historical from DB
                    completionStats={
                      msg.role === 'assistant'
                        ? msg.id === messages[messages.length - 1]?.id && session
                          ? {
                              costUsd: session.costUsd,
                              tokenCount: session.tokenCount,
                              durationMs: session.durationMs,
                              stopReason: session.stopReason,
                            }
                          : msg.costUsd != null
                            ? {
                                costUsd: msg.costUsd,
                                tokenCount: (msg.inputTokens ?? 0) + (msg.outputTokens ?? 0),
                                durationMs: msg.durationMs ?? 0,
                                stopReason: msg.stopReason ?? 'end_turn',
                              }
                            : undefined
                        : undefined
                    }
                    // Langfuse Feedback: Pass traceId only to the last completed assistant message
                    traceId={
                      msg.role === 'assistant' &&
                      msg.id === messages[messages.length - 1]?.id &&
                      !msg.isStreaming
                        ? lastTraceId
                        : undefined
                    }
                    conversationId={activeSession?.conversationId}
                  />
                ),
              )}
              {/* Sent, but the assistant turn has not started yet (message/start
                  can take seconds on a cold session) — show Thinking right away. */}
              {showPendingAssistant && (
                <AgentMessage
                  key="pending-assistant"
                  content=""
                  isStreaming
                  onCancel={cancel}
                  activityStream={PENDING_THINKING_STREAM}
                />
              )}
              {/* Phase 4: Rate limit banner when SDK reports rate limiting */}
              {rateLimitInfo && (isSending || isStreaming) && (
                <div
                  className={`flex items-center gap-2 px-3 py-2 text-xs border ${
                    rateLimitInfo.status === 'rejected'
                      ? 'text-orion-warning bg-orion-warning/10 border-orion-warning/30'
                      : 'text-orion-fg-muted bg-orion-bg-tertiary border-orion-border-muted'
                  }`}
                >
                  {rateLimitInfo.status === 'rejected' ? (
                    <>
                      <span className="animate-pulse">Rate limited</span>
                      <span className="text-orion-fg-muted">
                        {rateLimitInfo.resetsAtSec
                          ? `Retrying in ${Math.max(1, Math.ceil(rateLimitInfo.resetsAtSec - nowSec))}s...`
                          : 'Retrying shortly...'}
                      </span>
                    </>
                  ) : (
                    <span>
                      Approaching rate limit
                      {rateLimitInfo.rateLimitType ? ` (${rateLimitInfo.rateLimitType})` : ''}
                    </span>
                  )}
                </div>
              )}
              {/* A2UI question surface renders bottom-anchored (not inline) */}
              {/* Ghost bubbles for queued messages */}
              {pendingMessages.length > 0 && (
                <>
                  {pendingMessages.map((msg, i) => (
                    <QueuedMessageBubble
                      key={msg.id}
                      message={msg}
                      position={i + 1}
                      onRemove={removeFromQueue}
                      isErrorState={stateValue === 'error'}
                    />
                  ))}
                  <div className="flex justify-center">
                    <button
                      data-testid="queue-clear-all-inline"
                      onClick={clearQueue}
                      className="text-xs text-orion-fg-muted hover:text-orion-error transition-colors"
                    >
                      Clear all queued
                    </button>
                  </div>
                </>
              )}
              {error && (
                <div className="px-1 py-2">
                  <ErrorCard
                    error={error}
                    retryAttempt={retryAttempt}
                    maxRetries={MAX_RETRIES}
                    isInFlight={isSending || isStreaming}
                    isSidecar={isSidecarError(error)}
                    onRetry={retry}
                    onAskOrionToFix={handleAskOrionToFix}
                  />
                </div>
              )}
            </div>
          )}
        </MessageArea>
        {/* Issue #7: Save error banner - non-blocking notification */}
        {saveError && (
          <div className="mx-4 mb-2 p-3 bg-orion-warning/10 border border-orion-warning/30 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm text-orion-warning">
              <svg className="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 20 20">
                <path
                  fillRule="evenodd"
                  d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z"
                  clipRule="evenodd"
                />
              </svg>
              <span>Conversation not saved: {saveError}</span>
            </div>
            <button
              onClick={clearSaveError}
              className="text-orion-warning hover:text-orion-warning/80 p-1 rounded hover:bg-orion-warning/10 transition-colors"
              aria-label="Dismiss save error"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>
        )}
        {/* Epic A2: Floating Permission Queue - appears above ChatInput */}
        {FEATURES.ENABLE_FLOATING_PERMISSIONS && pendingPermissions.length > 0 && (
          <FloatingPermissionOverlay
            pendingPermissions={pendingPermissions}
            onRespond={respondToPermission}
          />
        )}
        {/* Message Queue: Minimal count indicator above input (full queue shown inline as ghost bubbles) */}
        {pendingMessages.length > 0 && (
          <div
            className="flex justify-center py-1 text-xs text-orion-fg-muted"
            data-testid="queue-count-indicator"
          >
            {pendingMessages.length} message{pendingMessages.length > 1 ? 's' : ''} queued
            {queueOverflow && <span className="ml-1 text-orion-error">(queue full)</span>}
            {stateValue === 'error' && <span className="ml-1 text-orion-warning">— preserved</span>}
          </div>
        )}
        {/* Bottom-anchored: A2UI question surface replaces input when active.
          When !hasMessages, the LaunchpadView (rendered above in MessageArea)
          owns the composer — skip the bottom ChatInput to avoid duplicates. */}
        {activeQuestion && activeQuestion.status === 'pending' ? (
          <A2UIQuestionSurface
            key={`${activeQuestion.requestId}-${activeQuestion.currentIndex}`}
            activeQuestion={activeQuestion}
            onSubmit={respondToQuestion}
            onBack={
              activeQuestion.questions.length > 1 && activeQuestion.currentIndex > 0
                ? goBackQuestion
                : undefined
            }
            onNext={
              activeQuestion.questions.length > 1 &&
              activeQuestion.currentIndex < activeQuestion.questions.length - 1
                ? goForwardQuestion
                : undefined
            }
          />
        ) : hasMessages ? (
          <>
            <InterruptedWorkBanner
              activityStream={activityStream}
              visible={showInterruptedBanner && stateValue === 'idle'}
              onContinue={handleContinueInterrupted}
              onDismiss={() => setShowInterruptedBanner(false)}
            />
            {/* Dock composer entrance: DURATION.entrance (200ms) fade/slide-up as the launchpad's
              centered composer fades out. Replaces the shared-element layoutId
              travel (removed 2026-06-11 — see LaunchpadView composer comment:
              cross-mount layoutId pairing left the hero composer stuck invisible
              and blocked the launchpad's AnimatePresence exit).
              Presentational wrapper only — onSend / ephemeral logic untouched. */}
            <motion.div
              initial={reduceMotion ? false : { opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={
                reduceMotion ? { duration: 0 } : { duration: DURATION.entrance, ease: EASE.luxury }
              }
            >
              <ChatInput
                key={session?.id ?? 'no-session'}
                conversationId={activeSession?.conversationId}
                onSend={handleSend}
                disabled={queueOverflow}
                isStreaming={isStreaming || isSending}
                onCancel={cancel}
                contextInputTokens={contextInputTokens}
                contextTokenBreakdown={contextTokenBreakdown}
              />
            </motion.div>
          </>
        ) : null}
        {/* Debug: Show current state in development */}
        {process.env.NODE_ENV === 'development' && (
          <div className="absolute bottom-20 right-4 text-xs text-orion-fg-muted bg-orion-bg-tertiary px-2 py-1">
            State: {stateValue}
          </div>
        )}
        {/* Embedded Terminal v2: bottom-sheet overlay */}
        {isTerminalOpen && <TerminalOverlay />}
        {/* Attachment-guard confirmation for launchpad pick-up session switches */}
        {renderSwitchDialog()}
      </main>
    </DragDropZone>
  );
}
