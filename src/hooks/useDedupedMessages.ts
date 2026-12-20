"use client";

/**
 * useDedupedMessages (WFS-multica-backend-port, IMPL-007)
 *
 * Merges the persisted transcript (from `listTaskRunMessages`) with the
 * live stream (from `taskRunMessageAppended`) into a single de-duplicated,
 * seq-ordered message list keyed by `${runId}:${seq}`.
 *
 * Dedup strategy:
 *   - Persisted messages have full `TaskRunMessage` shape (id/taskRunId/seq/...)
 *   - Streaming deltas carry seq + type + tool + content + isError (no id);
 *     they are upserted on the composite key. If a persisted message later
 *     arrives for the same seq, it wins (has the canonical `id`).
 *
 * The hook auto-backfills any seq gap on mount. If, after hydration, a
 * streaming delta arrives for `seq > lastSeenSeq + 1`, the hook refetches
 * `listTaskRunMessages(runId, sinceSeq=lastSeenSeq)` to self-heal.
 *
 * Pure React — no Zustand. Each consumer component owns one runId.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  listTaskRunMessages,
  subscribeTaskRunEvents,
  type TaskRunMessage,
  type TaskRunMessageDelta,
  type TaskRunMessageAppendedEvent,
} from "@/lib/ipc/taskRuns";

/**
 * Unified view shape — both persisted rows and streaming deltas normalize
 * to this. `id` is null for streaming-only messages until a persisted write
 * arrives for the same seq.
 */
export interface DedupedMessage {
  id: string | null;
  taskRunId: string;
  seq: number;
  type: string;
  tool: string | null;
  inputJson: string | null;
  outputJson: string | null;
  content: string | null;
  isError: boolean;
  createdAt: string | null;
}

function fromPersisted(row: TaskRunMessage): DedupedMessage {
  return {
    id: row.id,
    taskRunId: row.taskRunId,
    seq: row.seq,
    type: row.type,
    tool: row.tool,
    inputJson: row.inputJson,
    outputJson: row.outputJson,
    content: row.content,
    isError: row.isError,
    createdAt: row.createdAt,
  };
}

function fromDelta(runId: string, delta: TaskRunMessageDelta): DedupedMessage {
  return {
    id: null,
    taskRunId: runId,
    seq: delta.seq,
    type: delta.type,
    tool: delta.tool,
    inputJson: delta.inputJson,
    outputJson: delta.outputJson,
    content: delta.content,
    isError: delta.isError ?? false,
    createdAt: delta.createdAt,
  };
}

export interface UseDedupedMessagesResult {
  messages: DedupedMessage[];
  loading: boolean;
  error: Error | null;
  /** Force re-fetch from DB (useful after navigation or explicit refresh). */
  refresh: () => Promise<void>;
}

export interface UseDedupedMessagesOptions {
  /**
   * When true, skip the subscription side-effect (used for transcript dialogs
   * that render a frozen snapshot of a completed run).
   */
  frozen?: boolean;
}

export function useDedupedMessages(
  runId: string | null,
  opts: UseDedupedMessagesOptions = {},
): UseDedupedMessagesResult {
  const [messages, setMessages] = useState<Map<number, DedupedMessage>>(
    () => new Map(),
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const lastSeqRef = useRef<number>(0);

  // Initial hydrate + refresh helper.
  const refresh = useCallback(async () => {
    if (!runId) return;
    setLoading(true);
    setError(null);
    try {
      const rows = await listTaskRunMessages(runId);
      setMessages((prev) => {
        const next = new Map(prev);
        for (const row of rows) {
          next.set(row.seq, fromPersisted(row));
          if (row.seq > lastSeqRef.current) {
            lastSeqRef.current = row.seq;
          }
        }
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setLoading(false);
    }
  }, [runId]);

  // Reset + hydrate on runId change.
  useEffect(() => {
    setMessages(new Map());
    lastSeqRef.current = 0;
    if (!runId) return;
    void refresh();
  }, [runId, refresh]);

  // Stream subscription. Skipped when frozen=true.
  useEffect(() => {
    if (!runId || opts.frozen) return;

    let cancelled = false;

    const unsubscribe = subscribeTaskRunEvents({
      onMessageAppended: (event: TaskRunMessageAppendedEvent) => {
        if (cancelled || event.runId !== runId) return;

        // Gap check is a side-effect, so compute it BEFORE the setter so
        // StrictMode double-invoke of the setter doesn't run this twice.
        let needsBackfill = false;
        for (const delta of event.messages) {
          if (delta.seq > lastSeqRef.current + 1) {
            needsBackfill = true;
          }
          if (delta.seq > lastSeqRef.current) {
            lastSeqRef.current = delta.seq;
          }
        }

        setMessages((prev) => {
          const next = new Map(prev);
          for (const delta of event.messages) {
            // Persisted rows win if both exist for the same seq.
            const existing = next.get(delta.seq);
            if (!existing || existing.id === null) {
              next.set(delta.seq, fromDelta(runId, delta));
            }
          }
          return next;
        });

        if (needsBackfill) {
          void refresh();
        }
      },
    });

    return () => {
      cancelled = true;
      // subscribeTaskRunEvents returns `() => Promise<void>`. Invoke the
      // unsubscribe and swallow any cleanup error.
      unsubscribe().catch(() => {
        /* ignore */
      });
    };
  }, [runId, opts.frozen, refresh]);

  // Sorted array (by seq) — memoized against the Map identity.
  const sorted = useMemo(() => {
    const arr = Array.from(messages.values());
    arr.sort((a, b) => a.seq - b.seq);
    return arr;
  }, [messages]);

  return { messages: sorted, loading, error, refresh };
}
