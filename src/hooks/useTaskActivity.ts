/**
 * useTaskActivity — Loads SDK session activity for a linked task.
 *
 * Two data sources:
 * 1. LIVE: During execution, subscribes to the streaming session's XState
 *    machine context.activityStream for real-time tool calls, subagent events.
 *    Falls back to DB polling if streaming session isn't ready yet.
 * 2. DB: After execution, loads persisted activity_stream JSON from messages.
 *
 * Plan: MC-C (task detail / activity monitor)
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getSessionManager } from '@/hooks/useStreamingSession';
import type { Session } from '@/stores/sessionStore';
import type { ActivityItem } from '@/components/chat/activity-types';
import { normalizeThinkingItems } from '@/machines/streaming/actions/activity-stream';

export function useTaskActivity(sessionId: string | null, isExecuting: boolean) {
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  // Track whether we successfully connected to live streaming
  const usingLiveRef = useRef(false);

  // ── DB fetch (persisted activity) ─────────────────────────────────────
  const fetchActivity = useCallback(async () => {
    if (!sessionId) {
      setItems([]);
      return;
    }
    // Don't overwrite live data with stale DB data
    if (usingLiveRef.current) return;

    setIsLoading(true);
    try {
      const session = await invoke<Session>('load_session', { sessionId });
      const allItems = session.messages.flatMap((m) => {
        if (!m.activityStream) return [];
        try {
          return JSON.parse(m.activityStream) as ActivityItem[];
        } catch {
          return [];
        }
      });
      if (!usingLiveRef.current) {
        setItems(normalizeThinkingItems(allItems));
      }
    } catch {
      if (!usingLiveRef.current) setItems([]);
    } finally {
      setIsLoading(false);
    }
  }, [sessionId]);

  // ── Live subscription (streaming session XState machine) ──────────────
  useEffect(() => {
    if (!isExecuting || !sessionId) {
      if (usingLiveRef.current) {
        usingLiveRef.current = false;
        // Execution ended — fetch final persisted data
        fetchActivity();
      }
      return;
    }

    let unsubscribe: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    let rafId = 0;
    let pendingStream: ActivityItem[] | null = null;

    function trySubscribe() {
      if (cancelled) return;

      const manager = getSessionManager();
      const streamingSession = manager.getStreamingSession(sessionId!);

      if (!streamingSession) {
        // Streaming session not ready — retry in 500ms
        retryTimer = setTimeout(trySubscribe, 500);
        return;
      }

      // Found it — subscribe to live activity
      usingLiveRef.current = true;
      setIsLoading(false);

      // Set initial snapshot
      const snapshot = streamingSession.getSnapshot();
      if (snapshot?.context?.activityStream) {
        setItems(normalizeThinkingItems(snapshot.context.activityStream));
      }

      unsubscribe = streamingSession.subscribe((state: unknown) => {
        const s = state as { context?: { activityStream?: ActivityItem[] } };
        if (!s?.context?.activityStream) return;
        pendingStream = s.context.activityStream;
        if (!rafId) {
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            if (pendingStream && !cancelled) {
              setItems(normalizeThinkingItems(pendingStream));
              pendingStream = null;
            }
          });
        }
      });
    }

    trySubscribe();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (rafId) cancelAnimationFrame(rafId);
      if (unsubscribe) unsubscribe();
    };
  }, [isExecuting, sessionId, fetchActivity]);

  // ── Initial DB fetch (for non-executing tasks with history) ───────────
  useEffect(() => {
    if (!isExecuting) {
      fetchActivity();
    }
  }, [fetchActivity, isExecuting]);

  return { items, isLoading };
}
