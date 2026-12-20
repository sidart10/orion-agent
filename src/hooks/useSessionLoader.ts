/**
 * useSessionLoader Hook
 * Story 3.9: Load Conversation on App Launch
 *
 * Loads the most recent active session on app mount.
 * Includes retry logic with exponential backoff for resilience.
 *
 * IMPORTANT: This hook waits for the database to be ready before loading sessions.
 * The DatabaseProvider must be an ancestor of any component using this hook.
 */

import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useSessionStore, type Session, type SessionMetadata } from '@/stores/sessionStore';
import { useDatabaseStatus } from '@/components/providers/DatabaseProvider';
import { getTodaysDailySession, createSession } from '@/lib/ipc/conversation';
import { requestRegistry } from '@/lib/ipc/request-registry';
import { logger } from '@/lib/logger';

/** Maximum number of retry attempts for initial load */
const MAX_RETRIES = 3;

/** Base delay in ms for exponential backoff */
const BASE_DELAY_MS = 500;

/** Default limit for recent sessions query */
export const RECENT_SESSIONS_LIMIT = 50;

/**
 * Sleep utility for retry delays
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Phase 8: Clear stale active requests on app startup
 *
 * When the app restarts, any "active" requests in the DB are stale because:
 * 1. The sidecars aren't running anymore
 * 2. The requests were interrupted by the crash/restart
 *
 * This function clears all stale requests from the DB to prevent
 * showing incorrect "running" indicators.
 *
 * Called during app initialization.
 */
async function clearStaleActiveRequests(): Promise<void> {
  try {
    // Wait for requestRegistry to restore from DB (so we know what's stale)
    await requestRegistry.waitForRestore();

    // Get all "active" sessions from the DB
    const staleSessions = requestRegistry.getAllSessions();

    if (staleSessions.size === 0) {
      return; // No stale requests
    }

    // Clear all stale requests from the registry (and DB via write-behind)
    for (const [requestId] of staleSessions) {
      requestRegistry.unregister(requestId);
    }

    logger.debug(`[useSessionLoader] Cleared ${staleSessions.size} stale active requests from DB`);
  } catch (err) {
    // Graceful degradation - stale indicators might show briefly but will clear
    logger.error('[useSessionLoader] Failed to clear stale active requests:', err);
  }
}

export function useSessionLoader() {
  const { state: dbState } = useDatabaseStatus();
  const setActiveSession = useSessionStore((s) => s.setActiveSession);
  const setRecentSessions = useSessionStore((s) => s.setRecentSessions);
  const setLoadingSession = useSessionStore((s) => s.setLoadingSession);
  const setLoadingRecent = useSessionStore((s) => s.setLoadingRecent);
  const setSessionError = useSessionStore((s) => s.setSessionError);

  // React 19 Strict Mode double-mount guard: prevent creating 2 empty sessions
  const hasLoadedRef = useRef(false);

  // Phase 5.3: Helper to measure session restore duration
  function reportSessionRestorePerf(): void {
    try {
      performance.mark('session-restore-end');
      performance.measure('session-restore', 'session-restore-start', 'session-restore-end');
      const entry = performance.getEntriesByName('session-restore')[0];
      if (entry) {
        logger.info(`[Perf] Session restore: ${Math.round(entry.duration)}ms`);
      }
    } catch {
      /* ignore if marks missing */
    }
    performance.clearMarks('session-restore-start');
    performance.clearMarks('session-restore-end');
    performance.clearMeasures('session-restore');
  }

  useEffect(() => {
    // Wait for database to be ready before loading sessions
    if (dbState.status !== 'ready') {
      return;
    }

    // React 19 Strict Mode: skip if already loaded on first mount
    if (hasLoadedRef.current) {
      return;
    }

    // Skip reload if session store already has an active session
    // (e.g., returning from /settings — Zustand persists across route changes)
    if (useSessionStore.getState().activeSession) {
      hasLoadedRef.current = true;
      return;
    }

    hasLoadedRef.current = true;

    async function loadInitialSession() {
      setLoadingSession(true);
      setLoadingRecent(true);

      let lastError: Error | unknown = null;

      // RC-3 fix: the restore flow awaits multiple IPCs; the user may have
      // created a session (New Session / launchpad send) meanwhile. User
      // action wins — abort the restore instead of clobbering it. Checked
      // before EVERY setActiveSession and before the cold-start createSession.
      const userTookOver = () => useSessionStore.getState().activeSession !== null;
      const abortRestore = () => {
        logger.debug('[useSessionLoader] Restore aborted — user created a session during boot');
        reportSessionRestorePerf();
        setLoadingSession(false);
        setLoadingRecent(false);
      };

      // Retry loop with exponential backoff
      // Phase 5.3: Mark session restore start
      performance.mark('session-restore-start');

      for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
        try {
          if (userTookOver()) {
            abortRestore();
            return;
          }

          // Load recent sessions for selector
          const recent = await invoke<SessionMetadata[]>('get_recent_sessions', {
            limit: RECENT_SESSIONS_LIMIT,
          });
          setRecentSessions(recent);
          setLoadingRecent(false);

          // Phase 8: Clear stale active requests from previous app session
          // After a restart, no sidecars are running, so all DB "active" requests are stale
          await clearStaleActiveRequests();

          // TIGER-4 FIX: Check for today's daily session first
          const todaysDaily = await getTodaysDailySession();

          if (todaysDaily) {
            // Auto-resume today's daily session (product default) — but yield
            // to any session the user created while we were awaiting IPCs.
            const session = await invoke<Session>('load_session', {
              sessionId: todaysDaily,
            });
            if (userTookOver()) {
              abortRestore();
              return;
            }
            setActiveSession(session);
            reportSessionRestorePerf();
            setLoadingSession(false);
            return;
          }

          // Fall back to most recent active session
          if (recent.length > 0) {
            const mostRecent = recent[0];

            // Skip corrupted sessions
            if (mostRecent.isCorrupted) {
              setSessionError('Previous session could not be restored');
              reportSessionRestorePerf();
              setLoadingSession(false);
              return;
            }

            const session = await invoke<Session>('load_session', {
              sessionId: mostRecent.id,
            });
            if (userTookOver()) {
              abortRestore();
              return;
            }
            setActiveSession(session);
          } else {
            // TIGER-3 FIX: Cold-start handling
            // When no sessions exist (first launch), create a default adhoc session
            // so user can start chatting immediately without extra clicks
            logger.debug('[useSessionLoader] Cold start detected - creating default session');

            // RC-3: check BEFORE creating the row — createSession is a real DB
            // insert, so a late check would leave junk behind on every takeover.
            if (userTookOver()) {
              abortRestore();
              return;
            }

            // createSession returns CreateSessionResult { sessionId, conversationId }
            const result = await createSession('adhoc');
            const session = await invoke<Session>('load_session', {
              sessionId: result.sessionId,
            });
            // Residual window (accepted): if the user took over DURING the
            // createSession await, the row already exists — never ACTIVATE it,
            // just log the orphan. Same junk class as pre-existing empty rows;
            // deletion plumbing is deliberately out of scope.
            if (userTookOver()) {
              logger.debug(
                '[useSessionLoader] Cold-start row orphaned by user takeover:',
                result.sessionId,
              );
              abortRestore();
              return;
            }
            setActiveSession(session);

            // Refresh recent sessions list to include the new session
            const updatedRecent = await invoke<SessionMetadata[]>('get_recent_sessions', {
              limit: RECENT_SESSIONS_LIMIT,
            });
            setRecentSessions(updatedRecent);
          }

          // Success - exit retry loop
          reportSessionRestorePerf();
          setLoadingSession(false);
          return;
        } catch (error) {
          lastError = error;
          logger.warn(`[useSessionLoader] Attempt ${attempt + 1}/${MAX_RETRIES} failed:`, error);

          // Don't sleep after the last attempt
          if (attempt < MAX_RETRIES - 1) {
            const delay = BASE_DELAY_MS * Math.pow(2, attempt); // 500ms, 1000ms, 2000ms
            await sleep(delay);
          }
        }
      }

      // All retries exhausted
      logger.error('[useSessionLoader] All retries exhausted:', lastError);
      setSessionError(
        lastError instanceof Error ? lastError.message : 'Failed to load session after retries',
      );
      reportSessionRestorePerf();
      setLoadingSession(false);
      setLoadingRecent(false);
    }

    loadInitialSession();
  }, [
    dbState.status,
    setActiveSession,
    setRecentSessions,
    setLoadingSession,
    setLoadingRecent,
    setSessionError,
  ]);
}
