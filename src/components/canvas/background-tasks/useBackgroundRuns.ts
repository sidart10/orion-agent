/**
 * useBackgroundRuns — Track C4 (2026-06-01).
 *
 * The run-rail data source. Accumulates the task-run broadcast events
 * (`orion://taskRun/created` + `orion://taskRun/statusChanged`, via
 * {@link subscribeTaskRunEvents}) into an ordered list of {@link BackgroundRun}
 * view-models for the Background-tasks canvas panel rail.
 *
 * R6 (the sharpest risk): there is NO
 * `list_all_task_runs` IPC, so the rail cannot durably seed from prior sessions
 * yet. This hook ships R6 mitigation **(a)**: live-accumulate the broadcast
 * events (which already fan out to all windows, scoped per-run not per-conv).
 * Runs created/updated while the panel is mounted appear immediately. The
 * durable cross-session seed — a Rust `list_recent_task_runs(limit)` command +
 * IPC wrapper — is FLAGGED as a follow-up (R6 mitigation (b)); it is NOT built
 * in C4 (no Rust in this track).
 *
 * Provider resolution (R7): TaskRun carries `agentId`, not a provider. We join
 * against the cached agent catalog (`useAgents`) to resolve the provenance
 * label, defaulting to "Agent" when unresolved — the join NEVER blocks render.
 *
 * Engine-agnostic: the rail treats Pi and Claude runs identically; `provider`
 * is only carried for the provenance chip label downstream (RunActivityView).
 */

"use client";

import { useEffect, useMemo, useState } from "react";
import {
  subscribeTaskRunEvents,
  type TaskRunStatus,
  type TaskRunSource,
  type TaskRunCreatedEvent,
  type TaskRunStatusChangedEvent,
} from "@/lib/ipc/taskRuns";
import { useAgents } from "@/hooks/useAgents";
import { useCanvasStore } from "@/stores/canvasStore";

/**
 * One run as the rail renders it. A thin view-model over the broadcast events +
 * the resolved provider label. `provider` is the agent's engine slug
 * (`'claude_sdk'` | `'pi'` | …) or null if the agent isn't resolved yet.
 */
export interface BackgroundRun {
  /** task_run id (`run_…`). The key everything is scoped by. */
  id: string;
  /** The task this run belongs to. */
  taskId: string;
  /** The agent that owns the run (for provider resolution). */
  agentId: string;
  /** Display name for the rail / header. Falls back to the agent / task id. */
  name: string;
  /** Engine provider slug, resolved from the agent catalog (R7). */
  provider: string | null;
  /** Conversation the run was dispatched from (null for cross-session runs). */
  conversationId: string | null;
  /** Lifecycle status (drives the rail dot + status bar). */
  status: TaskRunStatus;
  /** Who dispatched the run. */
  source: TaskRunSource | null;
  createdAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

/** Non-terminal run? (drives the live dot + ActivityStreamV3 isStreaming). */
export function isRunActive(status: TaskRunStatus): boolean {
  return (
    status === "queued" || status === "dispatched" || status === "running"
  );
}

export interface UseBackgroundRunsResult {
  /** Runs ordered newest-first (by createdAt, falling back to insertion). */
  runs: BackgroundRun[];
  /** The active conversation id (so callers can mark `isThisChat`). */
  activeConversationId: string | null;
}

/**
 * Accumulate background runs from the live broadcast stream + resolve provider.
 *
 * The hook owns a per-mount Map of runs keyed by runId. `taskRun/created`
 * inserts a run; `taskRun/statusChanged` updates an existing one (or inserts a
 * minimal record if the created event was missed — robust to ordering). The
 * provider + display name are re-derived from the agent catalog on every
 * agents change so a late agents fetch backfills labels without losing runs.
 */
export function useBackgroundRuns(): UseBackgroundRunsResult {
  const { agents } = useAgents();
  const activeConversationId = useCanvasStore((s) => s.conversationId);

  // Raw run records straight from the broadcast events (provider unresolved).
  const [rawRuns, setRawRuns] = useState<Map<string, RawRun>>(
    () => new Map(),
  );

  useEffect(() => {
    let cancelled = false;

    const unsubscribe = subscribeTaskRunEvents({
      onCreated: (event: TaskRunCreatedEvent) => {
        if (cancelled) return;
        setRawRuns((prev) => {
          const next = new Map(prev);
          const existing = next.get(event.runId);
          next.set(event.runId, {
            id: event.runId,
            taskId: event.taskId,
            agentId: event.agentId,
            conversationId: existing?.conversationId ?? null,
            status: existing?.status ?? "queued",
            source: event.source ?? existing?.source ?? null,
            createdAt: event.createdAt ?? existing?.createdAt ?? null,
            startedAt: existing?.startedAt ?? null,
            completedAt: existing?.completedAt ?? null,
            order: existing?.order ?? nextOrder(),
          });
          return next;
        });
      },
      onStatusChanged: (event: TaskRunStatusChangedEvent) => {
        if (cancelled) return;
        setRawRuns((prev) => {
          const next = new Map(prev);
          const existing = next.get(event.runId);
          const nowIso = new Date().toISOString();
          const started =
            existing?.startedAt ??
            (event.status === "running" ? nowIso : null);
          const completed =
            existing?.completedAt ??
            (event.status === "completed" ||
            event.status === "failed" ||
            event.status === "cancelled"
              ? nowIso
              : null);
          next.set(event.runId, {
            // Robust to a missed `created`: synthesize a minimal record.
            id: event.runId,
            taskId: existing?.taskId ?? "",
            agentId: existing?.agentId ?? "",
            conversationId: existing?.conversationId ?? null,
            status: event.status,
            source: existing?.source ?? null,
            createdAt: existing?.createdAt ?? nowIso,
            startedAt: started,
            completedAt: completed,
            order: existing?.order ?? nextOrder(),
          });
          return next;
        });
      },
    });

    return () => {
      cancelled = true;
      unsubscribe().catch(() => {
        /* ignore cleanup errors */
      });
    };
  }, []);

  // Resolve provider + display name from the agent catalog (R7), newest-first.
  const runs = useMemo<BackgroundRun[]>(() => {
    const byId = new Map(agents.map((a) => [a.id, a]));
    // Agents are keyed `agent_<slug>`; task-run agentId may be the slug or the
    // full id. Try both forms.
    const bySlug = new Map(agents.map((a) => [a.slug, a]));

    const resolved = Array.from(rawRuns.values()).map((r): BackgroundRun => {
      const agent =
        byId.get(r.agentId) ??
        bySlug.get(r.agentId) ??
        byId.get(`agent_${r.agentId}`);
      return {
        id: r.id,
        taskId: r.taskId,
        agentId: r.agentId,
        name: agent?.name ?? r.agentId ?? "Background run",
        provider: agent?.provider ?? null,
        conversationId: r.conversationId,
        status: r.status,
        source: r.source,
        createdAt: r.createdAt,
        startedAt: r.startedAt,
        completedAt: r.completedAt,
      };
    });

    // Newest first: prefer createdAt, fall back to insertion order.
    resolved.sort((a, b) => {
      const ta = a.createdAt ? Date.parse(a.createdAt) : 0;
      const tb = b.createdAt ? Date.parse(b.createdAt) : 0;
      if (tb !== ta) return tb - ta;
      const ra = rawRuns.get(a.id)?.order ?? 0;
      const rb = rawRuns.get(b.id)?.order ?? 0;
      return rb - ra;
    });

    return resolved;
  }, [rawRuns, agents]);

  return { runs, activeConversationId };
}

// ── internals ───────────────────────────────────────────────────────────────

/** Insertion-order counter (tiebreak when createdAt is equal/absent). */
let orderCounter = 0;
function nextOrder(): number {
  return ++orderCounter;
}

/** Raw record before provider resolution. */
interface RawRun {
  id: string;
  taskId: string;
  agentId: string;
  conversationId: string | null;
  status: TaskRunStatus;
  source: TaskRunSource | null;
  createdAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  order: number;
}
