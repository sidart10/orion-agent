/**
 * useStreamingSession - Session Lifecycle Management
 * Tech Debt T2.1 Step 3: Extracted from useStreamingMachineWrapper
 *
 * Manages the full session lifecycle:
 * - Session creation/restoration via SessionManager
 * - XState subscription and snapshot state
 * - Message loading from session store
 * - Neutral in-memory runtime-identity tracking (durable stamping is owned by
 *   the `complete` handler; the legacy sdkSessionId writers are gone)
 * - Project path binding
 * - Title generation after first message
 * - Commands discovery listener
 * - Todo derivation from activity stream
 *
 * Dependencies: Receives refs from parent hook (no ref ownership).
 */

'use client';

import { useEffect, useState, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { SessionManager } from '@/lib/sdk/session-manager';
import { StreamingSession } from '@/lib/sdk/streaming-session';
import { useSessionStore, type SessionMetadata } from '@/stores/sessionStore';
import { useProjectStore } from '@/stores/projectStore';
import { RECENT_SESSIONS_LIMIT } from '@/hooks/useSessionLoader';
import {
  updateConversationTitle,
  updateConversationProjectId,
} from '@/lib/ipc/conversation';
import { useCommandStore } from '@/stores/commandStore';
import { useTodoStore } from '@/stores/todoStore';
import { extractTitle } from '@/lib/sdk/title-generator';
import type {
  ChatMessage,
  ToolUse,
  SessionInfo,
  PermissionRequest,
  ActiveQuestion,
} from '@/machines/streamingMachine';
import type { QueuedMessage } from '@/machines/streaming/types/message';
import type { ActivityItem } from '@/components/chat/activity-types';
import { normalizeThinkingItems } from '@/machines/streaming/actions/activity-stream';
import { toast } from 'sonner';
import type { ProjectPathInvalidatedEvent } from '@/lib/ipc/chat-types';
import { CHAT_EVENT_NAMES } from '@/lib/ipc/chat-subscription';
import { pluginSkillsToCommands } from '@/lib/ipc/plugin-skills';
import { useAgentBindStore } from '@/stores/agentBindStore';
import { getAgentDisplayName } from '@/components/chat/ActivityStreamV3/utils/agent-display';
import { logger } from '@/lib/logger';
import { getProjectDir } from '@/lib/para/project-path';
import { useModelStore } from '@/stores/modelStore';

// =============================================================================
// SessionManager Singleton
// =============================================================================

let sessionManagerInstance: SessionManager | null = null;

export function getSessionManager(): SessionManager {
  if (!sessionManagerInstance) {
    // No SessionStore needed — the hook only uses in-memory streaming
    // session management (hot/warm/cold tiers), not persistence methods.
    sessionManagerInstance = new SessionManager();
  }
  return sessionManagerInstance;
}

/**
 * Reset the singleton (for testing only)
 * @internal
 */
export function _resetSessionManagerForTesting(): void {
  sessionManagerInstance = null;
}

// =============================================================================
// Default State
// =============================================================================

export const DEFAULT_STATE = {
  value: 'idle',
  context: {
    messages: [] as ChatMessage[],
    error: null as Error | null,
    toolUses: [] as ToolUse[],
    session: null as SessionInfo | null,
    currentThinking: '',
    retryAttempt: 0,
    pendingUserMessage: null,
    sdkSessionId: null,
    runtimeSessionId: null as string | null,
    pendingPermissions: new Map<string, PermissionRequest>(),
    activityStream: [] as ActivityItem[],
    subAgents: [] as import('@/components/chat/activity-types').SubAgentInfo[],
    lastAgentId: null as string | null,
    streamingOutputTokens: 0,
    contextInputTokens: 0,
    contextTokenBreakdown: null as {
      cacheReadTokens: number;
      cacheCreationTokens: number;
      uncachedInputTokens: number;
      outputTokens: number;
      costUsd: number;
      model: string | null;
      systemPromptTokensEstimate: number;
    } | null,
    activeQuestion: null as ActiveQuestion | null,
    pendingMessages: [] as QueuedMessage[],
    maxQueueSize: 5,
    queueOverflow: false,
    queuePreservedOnError: false,
    lastCompactBoundary: null as { preTokens: number; trigger: string; timestamp: number } | null,
    isCompacting: false,
    pendingClearCommand: false,
    lastTraceId: null as string | null,
    rateLimitInfo: null as {
      status: 'allowed_warning' | 'rejected';
      resetsAtSec: number | null;
      rateLimitType: string | null;
      receivedAt: number;
    } | null,
    balanceWarning: null as {
      level: 'low' | 'critical' | 'exhausted';
      message: string;
      balance: number;
      included: number;
      receivedAt: number;
    } | null,
    lastCcwEvent: undefined as
      { type: string; timestamp: number; [key: string]: unknown } | undefined,
  },
};

// =============================================================================
// Environment Detection
// =============================================================================

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI__' in window;
}

// =============================================================================
// Refs from parent hook
// =============================================================================

/** Refs owned by the parent hook, passed in for delegation */
export interface StreamingSessionRefs {
  sessionRef: React.RefObject<StreamingSession | null>;
  conversationIdRef: React.RefObject<string | null>;
  pendingTitleGeneration: React.RefObject<{ prompt: string; conversationId: string } | null>;
}

/** Return type of useStreamingSession */
export interface StreamingSessionReturn {
  /** Current snapshot from XState machine */
  snapshot: typeof DEFAULT_STATE;
  /** Initialization error (session creation failure) */
  initError: Error | null;
  /** Whether the streaming session is wired up and ready to accept messages */
  isSessionReady: boolean;
  /**
   * The activeSession id that `isSessionReady` currently refers to, or null.
   * Auto-send consumers MUST gate on `readySessionId === activeSession.id` —
   * `isSessionReady` is React state that lags one render behind `sessionRef`
   * during a session swap, so it can read stale-true for the *previous* session
   * while `sessionRef.current` is already null (→ "Session not initialized").
   */
  readySessionId: string | null;
  /** Save error tracking */
  saveError: string | null;
  /** Set save error (exposed for useSessionIPC) */
  setSaveError: (error: string | null) => void;
  /** Whether component is mounted */
  mountedRef: React.RefObject<boolean>;
  /** Whether the streaming agent appears inactive (>5 min no events) */
  showInactivityWarning: boolean;
  /** Dismiss the inactivity warning */
  dismissInactivityWarning: () => void;
}

// =============================================================================
// Hook Implementation
// =============================================================================

export function useStreamingSession(refs: StreamingSessionRefs): StreamingSessionReturn {
  const { sessionRef, conversationIdRef, pendingTitleGeneration } = refs;

  // Get activeSessionId from store
  const activeSessionId = useSessionStore((state) => state.activeSession?.id ?? null);

  // TIGER-1: Get conversationId from activeSession (when available)
  const activeSessionConversationId = useSessionStore(
    (state) => state.activeSession?.conversationId ?? null,
  );

  // Track previous session ID for logging during session switch
  const previousSessionIdRef = useRef<string | null>(null);

  // State from streaming session snapshot
  const [snapshot, setSnapshot] = useState<typeof DEFAULT_STATE>(DEFAULT_STATE);
  const snapshotRef = useRef<typeof DEFAULT_STATE>(DEFAULT_STATE);

  // Initialization error (for session creation failures)
  const [initError, setInitError] = useState<Error | null>(null);

  // Auto-send readiness: true only after streaming session is wired up and subscribed
  const [isSessionReady, setIsSessionReady] = useState(false);

  // The activeSessionId that `isSessionReady` was set for. Reset synchronously
  // (alongside isSessionReady) whenever the session swaps so auto-send consumers
  // can verify readiness belongs to the CURRENT session, not a stale prior one.
  const [readySessionId, setReadySessionId] = useState<string | null>(null);

  // Save error tracking
  const [saveError, setSaveError] = useState<string | null>(null);

  // Track if component is mounted (for handling async operations after unmount)
  const mountedRef = useRef(true);

  // rAF throttle refs: coalesce XState events so React re-renders at most once per frame
  const rafIdRef = useRef<number>(0);
  const pendingStateRef = useRef<typeof DEFAULT_STATE | null>(null);

  // Streaming liveness watchdog: tracks last IPC event timestamp
  const lastEventAtRef = useRef<number>(Date.now());
  const [showInactivityWarning, setShowInactivityWarning] = useState(false);

  // Main effect: Get/create streaming session and subscribe
  useEffect(() => {
    // Clear todoStore synchronously on session switch (before async operations)
    useTodoStore.getState().clear();
    setIsSessionReady(false);
    setReadySessionId(null);

    // Session identity changed: drop the previous session's rendered snapshot NOW.
    // Without this the wrapper keeps serving the old session's messages until the
    // new actor's first emit (end of setup — multiple awaits away), the
    // stale-render window behind RC-1. Scope: useEffect runs after paint, so one
    // frame can still show the old messages; that residual is accepted. TIGER-9
    // background streaming is untouched — this resets the RENDERED snapshot, not
    // the old session's actor. No stale-rAF hazard: the effect cleanup cancels
    // rafIdRef and nulls pendingStateRef before this body runs.
    if (previousSessionIdRef.current !== activeSessionId) {
      snapshotRef.current = DEFAULT_STATE;
      setSnapshot(DEFAULT_STATE);
    }

    // Guard: Need activeSessionId to proceed
    if (!activeSessionId) {
      return;
    }

    // REACT BP: Store cleanup function for proper cleanup on unmount
    let unsubscribe: (() => void) | null = null;
    let cancelled = false;

    const getConversationId = async (): Promise<string> => {
      if (activeSessionConversationId) {
        conversationIdRef.current = activeSessionConversationId;
        return activeSessionConversationId;
      }

      throw new Error(
        'No conversationId available - session not properly initialized. ' +
          'This is a bug - session should be created via useSessionLoader or handleNewSession.',
      );
    };

    // Async setup function
    const setup = async () => {
      try {
        const oldSessionId = previousSessionIdRef.current;
        if (oldSessionId && oldSessionId !== activeSessionId) {
          const sessionManager = getSessionManager();
          const oldSession = sessionManager.getStreamingSession(oldSessionId);
          if (oldSession?.hasActiveRequest()) {
            logger.debug(`[useStreamingSession] TIGER-9: ${oldSessionId} streaming in background`);
          } else {
            logger.debug(
              `[useStreamingSession] Phase 2: ${oldSessionId} left in hot tier (LRU will demote if needed)`,
            );
          }
        }

        const conversationId = await getConversationId();

        if (cancelled) return;

        const sessionManager = getSessionManager();
        const streamingSession = await sessionManager.getOrCreateStreamingSession(
          activeSessionId,
          conversationId,
        );

        if (cancelled) return;

        // Store session reference for methods
        sessionRef.current = streamingSession;

        // Phase 4 + Spec 7 (B4): seed the runtime identity for conversation
        // continuity + the resume classifier. Prefer the 0061 runtime
        // columns; the legacy sdk_session_id is the compat fallback.
        const loadedSession = useSessionStore.getState().activeSession;
        if (loadedSession) {
          // Optional-call: older harness mocks may not model the Spec 7
          // runtime-identity surface; seeding is best-effort.
          streamingSession.setRuntimeIdentity?.({
            runtimeSessionId:
              loadedSession.runtimeSessionId ?? loadedSession.sdkSessionId ?? null,
            runtimeKind: loadedSession.runtimeKind ?? 'unknown',
            legacySdkSessionId:
              loadedSession.legacySdkSessionId ?? loadedSession.sdkSessionId ?? null,
          });
        }

        // Project-Session Context Binding: resolve project path from store
        if (loadedSession?.projectId) {
          const { allProjects } = useProjectStore.getState();
          const project = allProjects.find((p: { id: string }) => p.id === loadedSession.projectId);
          if (project) {
            const projectDir = project.externalPath || getProjectDir(project.path);
            streamingSession.setProjectPath(projectDir);
          }
        }

        // Phase 2.3: Forward session type and project name for capture-evaluator hook
        if (loadedSession) {
          streamingSession.setSessionType(loadedSession.type);
          streamingSession.setActiveProjectName(loadedSession.projectName ?? null);
        }

        // Phase 5B: Forward onboarding context for AI awareness
        const tourState = (
          await import('@/stores/onboardingTourStore')
        ).useOnboardingTourStore.getState();
        if (tourState.isSeeded && !tourState.isSkipped && !tourState.isComplete) {
          streamingSession.setOnboardingDisplayName(tourState.displayName ?? null);
          streamingSession.setOnboardingCompletedSteps(
            tourState.completedPhases.size > 0 ? [...tourState.completedPhases].join(',') : null,
          );
        }

        if (cancelled) {
          sessionRef.current = null;
          return;
        }

        let observedRuntimeSessionId = streamingSession.getRuntimeSessionId();

        // REACT BP: Subscribe to state changes and store unsubscribe function
        unsubscribe = streamingSession.subscribe((state) => {
          if (!mountedRef.current || cancelled) return;

          // Liveness watchdog: record event time; the 30s watchdog interval
          // owns both setting AND clearing showInactivityWarning (reading the
          // state variable here would be a stale closure — this effect never
          // re-runs on warning flips by design, see deps below).
          lastEventAtRef.current = Date.now();

          const typedState = state as typeof DEFAULT_STATE;

          // Fresh Pi runtime identity stays in neutral in-memory state. The
          // complete handler owns durable update_runtime_identity stamping.
          const snapshotRuntimeId = typedState.context?.runtimeSessionId;
          if (snapshotRuntimeId && snapshotRuntimeId !== observedRuntimeSessionId) {
            observedRuntimeSessionId = snapshotRuntimeId;
            streamingSession.setRuntimeSessionId(snapshotRuntimeId);
          }

          const previousQuestion = snapshotRef.current.context.activeQuestion;
          const nextQuestion = typedState.context?.activeQuestion ?? null;
          const questionStateChanged = previousQuestion !== nextQuestion;

          pendingStateRef.current = typedState;
          if (questionStateChanged) {
            if (rafIdRef.current) {
              cancelAnimationFrame(rafIdRef.current);
              rafIdRef.current = 0;
            }
            snapshotRef.current = typedState;
            setSnapshot(typedState);
            pendingStateRef.current = null;
            return;
          }

          if (!rafIdRef.current) {
            rafIdRef.current = requestAnimationFrame(() => {
              rafIdRef.current = 0;
              if (pendingStateRef.current && mountedRef.current) {
                snapshotRef.current = pendingStateRef.current;
                setSnapshot(pendingStateRef.current);
                pendingStateRef.current = null;
              }
            });
          }
        });

        // TIGER-2 FIX: Load messages from activeSession into the XState machine
        const activeSession = useSessionStore.getState().activeSession;
        if (activeSession?.messages && activeSession.messages.length > 0 && !cancelled) {
          const chatMessages = activeSession.messages.map((msg) => {
            let toolUses:
              | Array<{
                  id: string;
                  name: string;
                  status: 'complete' | 'error';
                  input?: unknown;
                  result?: unknown;
                  isError?: boolean;
                }>
              | undefined;

            if (msg.toolCalls) {
              try {
                const calls = JSON.parse(msg.toolCalls) as Array<{
                  id: string;
                  name: string;
                  input?: unknown;
                }>;
                const results = msg.toolResults
                  ? (JSON.parse(msg.toolResults) as Array<{
                      toolId: string;
                      result?: unknown;
                      isError?: boolean;
                    }>)
                  : [];
                const resultMap = new Map(results.map((r) => [r.toolId, r]));

                toolUses = calls.map((tc) => {
                  const result = resultMap.get(tc.id);
                  return {
                    id: tc.id,
                    name: tc.name,
                    status: result?.isError ? ('error' as const) : ('complete' as const),
                    input: tc.input,
                    result: result?.result,
                    isError: result?.isError,
                  };
                });
              } catch (e) {
                logger.warn('[useStreamingSession] Failed to parse tool data:', e);
              }
            }

            let activityStream: ActivityItem[] | undefined;
            if (msg.activityStream) {
              try {
                const parsed = JSON.parse(msg.activityStream);
                if (Array.isArray(parsed)) {
                  activityStream = normalizeThinkingItems(parsed);
                }
              } catch (e) {
                logger.warn('[useStreamingSession] Failed to parse activityStream:', e);
              }
            }

            let contentBlocks: import('@/lib/sdk/content-blocks').ContentBlockParam[] | undefined;
            if (msg.contentBlocks) {
              try {
                const parsed = JSON.parse(msg.contentBlocks);
                if (Array.isArray(parsed)) {
                  contentBlocks = parsed;
                }
              } catch (e) {
                logger.warn('[useStreamingSession] Failed to parse contentBlocks:', e);
              }
            }

            return {
              id: msg.id,
              role: msg.role as 'user' | 'assistant',
              content: msg.content,
              timestamp: msg.createdAt ? new Date(msg.createdAt).getTime() : Date.now(),
              toolUses,
              activityStream,
              contentBlocks,
            };
          });

          // Guard: Skip loadMessages when the session has in-flight work.
          // The StreamingSession survives in SessionManager.hotSessions during unmount,
          // and Tauri events keep flowing. On remount, the actor already has current state.
          // Loading stale DB messages would overwrite live streaming data.
          const actorSnapshot = streamingSession.getActorSnapshot();
          const actorState =
            typeof actorSnapshot?.value === 'string' ? actorSnapshot.value : 'idle';
          const isActive = actorState === 'sending' || actorState === 'streaming';

          if (isActive) {
            // Session is actively streaming in the background (TIGER-9).
            // The XState actor context is the source of truth — do NOT overwrite
            // messages, activityStream, or token counts with stale DB data.
            logger.debug(
              `[useStreamingSession] Skipping restore — actor is in '${actorState}' state with live data`,
            );
          } else {
            streamingSession.loadMessages(chatMessages);

            // Phase 4: Restore activity stream from the last assistant message
            const lastAssistantMsg = activeSession.messages
              .filter((m) => m.role === 'assistant')
              .pop();
            if (lastAssistantMsg?.activityStream) {
              streamingSession.restoreActivityStream(lastAssistantMsg.activityStream);
              logger.debug(
                `[useStreamingSession] Phase 4: Restored activity stream for session ${activeSessionId}`,
              );
            }

            // Restore context token count + breakdown for context usage bar
            if (lastAssistantMsg?.inputTokens && lastAssistantMsg.inputTokens > 0) {
              const breakdown =
                lastAssistantMsg.cacheReadTokens != null
                  ? {
                      cacheReadTokens: lastAssistantMsg.cacheReadTokens ?? 0,
                      cacheCreationTokens: lastAssistantMsg.cacheCreationTokens ?? 0,
                      uncachedInputTokens: Math.max(
                        0,
                        (lastAssistantMsg.inputTokens ?? 0) -
                          (lastAssistantMsg.cacheCreationTokens ?? 0) -
                          (lastAssistantMsg.cacheReadTokens ?? 0),
                      ),
                      outputTokens: lastAssistantMsg.outputTokens ?? 0,
                      costUsd: lastAssistantMsg.costUsd ?? 0,
                      model: null, // Not persisted to DB
                      systemPromptTokensEstimate: 0, // Not persisted to DB
                    }
                  : undefined;
              streamingSession.restoreContextTokens(lastAssistantMsg.inputTokens, breakdown);
              logger.debug(
                `[useStreamingSession] Restored contextInputTokens=${lastAssistantMsg.inputTokens}${breakdown ? ' (with breakdown)' : ''} for session ${activeSessionId}`,
              );
            }
          }

          logger.debug(
            `[useStreamingSession] TIGER-2: Loaded ${chatMessages.length} messages for session ${activeSessionId}`,
          );
        }

        // XSTATE v5 FIX: Subscribe does NOT emit initial state automatically
        if (!cancelled && mountedRef.current) {
          const initialSnapshot = streamingSession.getSnapshot() as unknown as typeof DEFAULT_STATE;
          setSnapshot(initialSnapshot);
        }

        if (mountedRef.current && !cancelled) {
          setInitError(null);
          // sessionRef.current is guaranteed set above — mark THIS session ready.
          setIsSessionReady(true);
          setReadySessionId(activeSessionId);
        }

        logger.debug('[useStreamingSession] Session created/resumed:', activeSessionId);
        previousSessionIdRef.current = activeSessionId;
      } catch (err) {
        if (!cancelled && mountedRef.current) {
          logger.error('[useStreamingSession] Failed to create session:', err);
          setInitError(err instanceof Error ? err : new Error(String(err)));
        }
      }
    };

    setup();

    // REACT BP: Cleanup subscription on unmount or dependency change
    return () => {
      cancelled = true;
      sessionRef.current = null;
      setIsSessionReady(false);
      setReadySessionId(null);
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      pendingStateRef.current = null;
      if (unsubscribe) {
        unsubscribe();
        logger.debug(`[useStreamingSession] Cleanup complete: sessionId=${activeSessionId}`);
      }
    };
  }, [activeSessionId, activeSessionConversationId, sessionRef, conversationIdRef]);

  // Track mounted state
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Project-Session Context Binding: watch for mid-session project changes.
  // #609/#613: the old projectSwitchPending → resetSdkSession machinery was
  // REMOVED — a project switch preserves the entire in-memory runtime
  // identity (transcript + runtime_session_id survive in the DB); resetting
  // it here desynced memory from the DB and fail-closed the next send.
  const activeProjectId = useSessionStore((state) => state.activeSession?.projectId ?? null);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session) return;

    if (activeProjectId) {
      const { allProjects } = useProjectStore.getState();
      const project = allProjects.find((p: { id: string }) => p.id === activeProjectId);
      if (project) {
        session.setProjectPath(project.externalPath || getProjectDir(project.path));
      }
      // Phase 2.3: Update session type and project name for capture-evaluator hook
      const activeSession = useSessionStore.getState().activeSession;
      if (activeSession) {
        session.setSessionType(activeSession.type);
        session.setActiveProjectName(activeSession.projectName ?? null);
      }
    } else {
      session.setProjectPath(null);
      // Phase 2.3: Revert to ad-hoc when project binding cleared
      session.setSessionType('adhoc');
      session.setActiveProjectName(null);
    }
  }, [activeProjectId, sessionRef]);

  // Project Path Invalidation: listen for archived/deleted project fallback from Rust
  useEffect(() => {
    let unlisten: (() => void) | null = null;

    const setup = async () => {
      if (!isTauri()) return;

      unlisten = await listen<ProjectPathInvalidatedEvent>(
        CHAT_EVENT_NAMES.PROJECT_PATH_INVALIDATED,
        (event) => {
          const { conversationId, invalidPath } = event.payload;
          const activeConvId = useSessionStore.getState().activeSession?.conversationId;

          // Only process if this event is for the current conversation
          if (conversationId !== activeConvId) return;

          // Clear project binding in store (type reverts to adhoc)
          useSessionStore.getState().clearProjectBinding(conversationId);

          // Persist to DB (updates BOTH conversations + session_index tables)
          updateConversationProjectId(conversationId, null).catch((err) => {
            logger.warn('[useStreamingSession] Failed to clear project in DB:', err);
          });

          // Clear project path on StreamingSession
          const session = sessionRef.current;
          if (session) {
            session.setProjectPath(null);
            // Phase 2.3: Revert to ad-hoc when project archived
            session.setSessionType('adhoc');
            session.setActiveProjectName(null);
          }

          // Notify user
          const projectName = invalidPath.split('/').pop() || 'Unknown';
          toast.info(`Project "${projectName}" was archived. Continuing in ad-hoc mode.`, {
            duration: 5000,
          });

          logger.info(
            `[useStreamingSession] Project path invalidated: ${invalidPath}, switched to ad-hoc mode`,
          );
        },
      );
    };

    setup();

    return () => {
      unlisten?.();
    };
  }, [sessionRef]);

  // Session Title Generation: AI title listener + heuristic fallback
  const setRecentSessions = useSessionStore((state) => state.setRecentSessions);

  // AI Title Generation: Listen for titleGenerated events from sidecar
  useEffect(() => {
    let unlisten: (() => void) | null = null;

    const setup = async () => {
      if (!isTauri()) return;

      unlisten = await listen<{
        conversationId: string;
        requestId: string;
        title: string;
      }>(CHAT_EVENT_NAMES.TITLE_GENERATED, (event) => {
        const { conversationId, title } = event.payload;
        logger.warn('[useStreamingSession:title-diag] AI title event received:', {
          conversationId,
          title,
        });

        // Clear pending heuristic title (AI title takes priority)
        if (pendingTitleGeneration.current?.conversationId === conversationId) {
          pendingTitleGeneration.current = null;
        }

        // Update store (triggers re-render with animation)
        useSessionStore.getState().updateActiveSessionTitle(conversationId, title);

        // Persist to DB (fire-and-forget)
        updateConversationTitle(conversationId, title)
          .then(async () => {
            try {
              const updated = await invoke<SessionMetadata[]>('get_recent_sessions', {
                limit: RECENT_SESSIONS_LIMIT,
              });
              setRecentSessions(updated);
            } catch (e) {
              logger.warn('[useStreamingSession] Failed to refresh sidebar after AI title:', e);
            }
          })
          .catch((error) => {
            logger.error('[useStreamingSession] Failed to persist AI title:', error);
          });

        logger.debug('[useStreamingSession] AI title received:', title);
      });
    };

    setup();
    return () => {
      unlisten?.();
    };
  }, [setRecentSessions, pendingTitleGeneration]);

  // Phase 4: Plugin skills discovered — upsert into command store for autocomplete
  useEffect(() => {
    let unlisten: (() => void) | null = null;

    const setup = async () => {
      if (!isTauri()) return;

      unlisten = await listen<{
        conversationId: string;
        requestId: string;
        pluginSkills: Record<string, string[]>;
      }>(CHAT_EVENT_NAMES.PLUGIN_SKILLS_DISCOVERED, (event) => {
        const { pluginSkills } = event.payload;
        const commands = pluginSkillsToCommands(pluginSkills);
        if (commands.length > 0) {
          logger.debug(
            '[useStreamingSession] Plugin skills discovered:',
            commands.length,
            'skills',
          );
          useCommandStore.getState().upsertFromSdk(commands);
        }
      });
    };

    setup();
    return () => {
      unlisten?.();
    };
  }, []);

  // Model change listener (Pi model switching)
  useEffect(() => {
    let unlisten: (() => void) | undefined;

    const setup = async () => {
      if (!isTauri()) return;

      unlisten = await listen<{
        conversationId: string;
        provider: string;
        modelId: string;
        modelName: string;
        previousProvider?: string;
        previousModelId?: string;
        source: string;
      }>(CHAT_EVENT_NAMES.MODEL_CHANGE, (event) => {
        const data = event.payload;
        if (data.conversationId !== conversationIdRef.current) return;
        useModelStore.getState().setActiveModel(data.conversationId, {
          provider: data.provider,
          modelId: data.modelId,
          modelName: data.modelName,
        });
      });
    };

    setup();
    return () => {
      unlisten?.();
    };
  }, []);

  // Agent-bind feedback listener (Stage D, PLAN-agent-picker-selection-fix).
  // Both engines emit agentBindResult from their VAL-A5 blocks; a failed bind
  // (silent fallback to default Orion) surfaces as an error toast instead of
  // being sidecar-log-only. Deduped on the (agentSlug, resolved) tuple — the
  // Claude path re-emits per send while a broken slug stays bound.
  useEffect(() => {
    let unlisten: (() => void) | undefined;

    const setup = async () => {
      if (!isTauri()) return;

      unlisten = await listen<{
        conversationId: string;
        requestId: string;
        agentSlug: string;
        resolved: boolean;
        sourceLayer: string | null;
        reason: string | null;
      }>(CHAT_EVENT_NAMES.AGENT_BIND_RESULT, (event) => {
        const data = event.payload;
        if (data.conversationId !== conversationIdRef.current) return;
        const bindStore = useAgentBindStore.getState();
        const prev = bindStore.byConversation[data.conversationId];
        const changed =
          !prev || prev.agentSlug !== data.agentSlug || prev.resolved !== data.resolved;
        bindStore.setBindResult(data.conversationId, {
          agentSlug: data.agentSlug,
          resolved: data.resolved,
          sourceLayer: data.sourceLayer ?? null,
          reason: data.reason ?? null,
        });
        if (!data.resolved && changed) {
          const name = getAgentDisplayName(data.agentSlug);
          toast.error(
            `Couldn't apply agent ${name} — replying as Orion.${data.reason ? ` (${data.reason})` : ''}`,
          );
        }
      });
    };

    setup();
    return () => {
      unlisten?.();
    };
  }, []);

  // Heuristic fallback: only fires if AI title hasn't arrived within 6 seconds
  useEffect(() => {
    const stateVal = typeof snapshot.value === 'string' ? snapshot.value : 'idle';

    if (stateVal === 'complete' && pendingTitleGeneration.current) {
      const { prompt, conversationId } = pendingTitleGeneration.current;
      logger.warn(
        '[useStreamingSession:title-diag] Heuristic fallback armed (state=complete, pending=true)',
        { conversationId },
      );
      const fallbackTimeout = setTimeout(() => {
        // Only fire if still pending (AI title would have cleared it)
        if (pendingTitleGeneration.current?.conversationId === conversationId) {
          pendingTitleGeneration.current = null;
          const title = extractTitle(prompt);
          logger.warn('[useStreamingSession:title-diag] Heuristic fired:', {
            title,
            conversationId,
          });
          if (title && title !== 'New conversation') {
            useSessionStore.getState().updateActiveSessionTitle(conversationId, title);
            updateConversationTitle(conversationId, title).catch(() => {});
          }
        }
      }, 6000); // 6s fallback -- Haiku should respond within 1-2s

      return () => clearTimeout(fallbackTimeout);
    }
  }, [snapshot.value, pendingTitleGeneration]);

  // Derive todo state from activity stream
  const activityStreamForTodos = snapshot.context?.activityStream;
  useEffect(() => {
    const stream = activityStreamForTodos;
    const convId = conversationIdRef.current;
    if (!stream?.length || !convId) {
      useTodoStore.getState().clear();
      return;
    }

    // Pass 1: Find the LAST TodoWrite tool item (most recent snapshot wins)
    let items: Array<{
      content: string;
      status: 'pending' | 'in_progress' | 'completed';
      activeForm?: string;
    }> = [];
    let todoWriteIndex = -1;
    for (let i = stream.length - 1; i >= 0; i--) {
      const item = stream[i] as unknown as Record<string, unknown>;
      if (
        item.type === 'tool' &&
        typeof item.name === 'string' &&
        item.name.toLowerCase().includes('todowrite') &&
        item.rawInput != null
      ) {
        const raw = item.rawInput as Record<string, unknown>;
        if (Array.isArray(raw.todos)) {
          items = raw.todos.map((t: Record<string, unknown>) => ({
            content: String(t.content ?? t.subject ?? ''),
            status: String(t.status ?? 'pending') as 'pending' | 'in_progress' | 'completed',
            activeForm: t.activeForm ? String(t.activeForm) : undefined,
          }));
          todoWriteIndex = i;
        }
        break;
      }
    }

    // Pass 1b: If no TodoWrite, build list from TaskCreate events (forward scan)
    if (todoWriteIndex === -1) {
      for (let i = 0; i < stream.length; i++) {
        const item = stream[i] as unknown as Record<string, unknown>;
        if (
          item.type === 'tool' &&
          typeof item.name === 'string' &&
          item.name === 'TaskCreate' &&
          item.rawInput != null
        ) {
          const raw = item.rawInput as Record<string, unknown>;
          items.push({
            content: String(raw.subject ?? raw.content ?? ''),
            status: 'pending',
            activeForm: raw.activeForm ? String(raw.activeForm) : undefined,
          });
          if (todoWriteIndex === -1) todoWriteIndex = i;
        }
      }
    }

    // Pass 2: Apply TaskUpdate events that come AFTER the initial list creation
    if (todoWriteIndex !== -1 && items.length > 0) {
      for (let i = todoWriteIndex + 1; i < stream.length; i++) {
        const item = stream[i] as unknown as Record<string, unknown>;
        if (
          item.type === 'tool' &&
          typeof item.name === 'string' &&
          item.name === 'TaskUpdate' &&
          item.rawInput != null
        ) {
          const raw = item.rawInput as Record<string, unknown>;
          const taskId = raw.taskId as string | undefined;
          const status = raw.status as 'pending' | 'in_progress' | 'completed' | undefined;
          if (taskId && status) {
            const index = parseInt(taskId, 10) - 1;
            if (index >= 0 && index < items.length) {
              items[index] = {
                ...items[index],
                status,
                ...(raw.activeForm ? { activeForm: String(raw.activeForm) } : {}),
              };
            }
          }
        }
      }
      const { conversationId: prevConvId, items: prevItems } = useTodoStore.getState();
      const unchanged =
        prevConvId === convId &&
        prevItems.length === items.length &&
        prevItems.every(
          (prev, idx) =>
            prev.content === items[idx].content &&
            prev.status === items[idx].status &&
            prev.activeForm === items[idx].activeForm,
        );
      if (!unchanged) {
        useTodoStore.getState().setItems(convId, items);
      }
    } else {
      useTodoStore.getState().clear();
    }
  }, [activityStreamForTodos, conversationIdRef]);

  // Streaming liveness watchdog: check every 30s if events have gone stale
  const machineValue = snapshot.value;
  useEffect(() => {
    if (machineValue !== 'streaming') {
      // Not streaming — reset warning and skip interval
      // (unconditional set; React's Object.is bailout makes this a no-op
      // re-render-wise when already false)
      setShowInactivityWarning(false);
      return;
    }

    const WATCHDOG_INTERVAL_MS = 30_000;
    const INACTIVITY_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

    // Single writer: the interval both sets AND clears the warning based on
    // elapsed time since the last IPC event (lastEventAtRef is closure-safe).
    // Value-form set is Object.is-bailout-safe, so no dep on the state itself
    // is needed — keeping deps to [machineValue] avoids interval churn.
    const intervalId = setInterval(() => {
      const elapsed = Date.now() - lastEventAtRef.current;
      setShowInactivityWarning(elapsed > INACTIVITY_THRESHOLD_MS);
    }, WATCHDOG_INTERVAL_MS);

    return () => clearInterval(intervalId);
  }, [machineValue]);

  return {
    snapshot,
    initError,
    isSessionReady,
    readySessionId,
    saveError,
    setSaveError,
    mountedRef,
    showInactivityWarning,
    dismissInactivityWarning: () => setShowInactivityWarning(false),
  };
}
