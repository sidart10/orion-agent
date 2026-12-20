/**
 * CronRunHistory
 *
 * Displays paginated run history for a specific cron job.
 * Enhanced with token counts, expandable errors, run totals, and
 * running indicator.
 *
 * Follows Editorial Luxury styling: 0px border radius, gold accents.
 */

"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import {
  X,
  ArrowLeft,
  CheckCircle,
  AlertTriangle,
  Clock,
  Loader2,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Zap,
  Activity,
} from "lucide-react";
import {
  listCronRuns,
  cancelCronRun,
  getCronRunEvents,
  type CronRunRecord,
} from "@/lib/ipc/cron";
import {
  formatDuration,
  formatCost,
  formatDateTime,
  formatTokens,
  runDateGroupLabel,
} from "@/lib/cron-helpers";
import { useCronStore } from "@/stores/cronStore";
import { useCronEvents } from "@/hooks/useCronEvents";
import { useCronRunEventsListener } from "@/hooks/useCronRunEventsListener";
import { logger } from "@/lib/logger";
import { cn } from "@/lib/utils";
import {
  useCronRunEventsStore,
  type CronRunEvent,
} from "@/stores/cronRunEventsStore";
import { RunDetail } from "./RunDetail";

// Stable empty-array reference for event selectors. Zustand v5 has no built-in
// selector memoization (passes straight to useSyncExternalStore), so a fresh
// `[]` fallback on a cache miss changes the snapshot every render → infinite
// loop. Reuse one constant across renders.
const EMPTY_EVENTS: CronRunEvent[] = [];

// =============================================================================
// Sub-components
// =============================================================================

const STATUS_STYLES: Record<
  string,
  { bg: string; text: string; label: string }
> = {
  ok: { bg: "bg-orion-success/20", text: "text-orion-success", label: "OK" },
  error: { bg: "bg-orion-error/20", text: "text-orion-error", label: "Error" },
  timeout: {
    bg: "bg-orion-warning/20",
    text: "text-orion-warning",
    label: "Timeout",
  },
  running: {
    bg: "bg-orion-gold/20",
    text: "text-orion-gold",
    label: "Running",
  },
  skipped: {
    bg: "bg-orion-fg-muted/20",
    text: "text-orion-fg-muted",
    label: "Skipped",
  },
};

function StatusBadge({ status }: { status: string }) {
  const style = STATUS_STYLES[status] ?? STATUS_STYLES.skipped;
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium ${style.bg} ${style.text}`}
      data-testid="run-status-badge"
    >
      {status === "ok" && <CheckCircle className="w-3 h-3" />}
      {status === "error" && <AlertTriangle className="w-3 h-3" />}
      {status === "timeout" && <Clock className="w-3 h-3" />}
      {status === "running" && <Loader2 className="w-3 h-3 animate-spin" />}
      {style.label}
    </span>
  );
}

// =============================================================================
// IMPL-4: CronEventsTimeline
// =============================================================================

/**
 * Compact, read-only rendering of a single cron-run event. Narrows on the
 * event's `type` field and extracts the most useful identifying detail
 * (tool name + args for tool events, short text preview for deltas, etc.).
 * Unknown event types render a fallback "type only" row so the timeline
 * never silently drops events.
 */
function EventRow({ event }: { event: CronRunEvent }) {
  const type = typeof event.type === "string" ? event.type : "unknown";

  // Tool events — toolStart / toolStarting / toolComplete / toolProgress
  if (
    type === "toolStart" ||
    type === "toolStarting" ||
    type === "toolComplete" ||
    type === "toolProgress"
  ) {
    const name =
      typeof event.name === "string"
        ? event.name
        : typeof event.toolName === "string"
          ? event.toolName
          : "tool";
    const isError = type === "toolComplete" && event.isError === true;
    const label =
      type === "toolStart"
        ? "started"
        : type === "toolStarting"
          ? "starting"
          : type === "toolComplete"
            ? isError
              ? "failed"
              : "done"
            : "progress";
    const tone = isError
      ? "text-orion-error"
      : type === "toolComplete"
        ? "text-orion-success"
        : "text-orion-fg-muted";
    return (
      <li
        className="flex items-start gap-3 py-1.5 text-xs"
        data-testid="cron-event-row"
      >
        <ChevronRight className="w-3 h-3 shrink-0 mt-0.5 text-orion-fg-subtle" />
        <span className={cn("shrink-0 font-medium", tone)}>{label}</span>
        <span className="text-orion-fg">{name}</span>
      </li>
    );
  }

  // Text / thinking deltas — show a brief preview
  if (type === "text" || type === "thinking") {
    const content = typeof event.content === "string" ? event.content : "";
    if (!content.trim()) return null;
    const preview =
      content.length > 120 ? content.slice(0, 117) + "…" : content;
    return (
      <li
        className="flex items-start gap-3 py-1.5 text-xs"
        data-testid="cron-event-row"
      >
        <ChevronRight className="w-3 h-3 shrink-0 mt-0.5 text-orion-fg-subtle" />
        <span className="shrink-0 font-medium text-orion-fg-muted">
          {type === "thinking" ? "thinking" : "text"}
        </span>
        <span className="text-orion-fg-muted break-words">{preview}</span>
      </li>
    );
  }

  // Session-level events — compaction, retry, etc.
  if (type === "compacting" || type === "compactBoundary") {
    return (
      <li
        className="flex items-start gap-3 py-1.5 text-xs"
        data-testid="cron-event-row"
      >
        <ChevronRight className="w-3 h-3 shrink-0 mt-0.5 text-orion-fg-subtle" />
        <span className="shrink-0 font-medium text-orion-warning">
          compacting
        </span>
        <span className="text-orion-fg-muted">context trimmed</span>
      </li>
    );
  }

  // Fallback — keep the event visible so the timeline is never empty when
  // a new SidecarEvent variant ships before this renderer is updated.
  return (
    <li
      className="flex items-start gap-3 py-1.5 text-xs"
      data-testid="cron-event-row"
    >
      <ChevronRight className="w-3 h-3 shrink-0 mt-0.5 text-orion-fg-subtle" />
      <span className="shrink-0 font-medium text-orion-fg-muted">{type}</span>
    </li>
  );
}

interface CronEventsTimelineProps {
  run: CronRunRecord;
}

/**
 * Read-only event timeline for a single cron run.
 *
 * Source selection:
 *   - Live (run.status === 'running'): subscribes to `cronRunEventsStore`.
 *   - Terminal (completed/failed/cancelled/timeout): loads the JSONL artifact
 *     via `getCronRunEvents(runId)` on mount, then keeps the store entry
 *     populated so re-expanding the row is instant.
 *
 * Intentionally minimal: no nesting, no interactions. This surface is Run
 * History replay, not a full ActivityStreamV3 replacement.
 */
function CronEventsTimeline({ run }: CronEventsTimelineProps) {
  const events = useCronRunEventsStore((s) => s.eventsByRun[run.id] ?? EMPTY_EVENTS);
  const loadEvents = useCronRunEventsStore((s) => s.loadEvents);
  const [replayLoading, setReplayLoading] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);

  const isRunning = run.status === "running";
  const needsReplay =
    !isRunning && events.length === 0 && run.eventsJsonlPath != null;

  useEffect(() => {
    // Only kick off replay for terminal runs. Live runs stream into the store
    // via setupCronRunEventListeners.
    if (!needsReplay) return;

    let cancelled = false;
    setReplayLoading(true);
    setReplayError(null);

    (async () => {
      try {
        const raw = await getCronRunEvents(run.id);
        if (cancelled) return;
        const events = Array.isArray(raw) ? (raw as CronRunEvent[]) : [];
        loadEvents(run.id, events);
      } catch (err) {
        if (cancelled) return;
        logger.error(
          `[cron-events] Failed to replay events for run ${run.id}:`,
          err,
        );
        setReplayError(
          err instanceof Error ? err.message : "Failed to load events",
        );
      } finally {
        if (!cancelled) setReplayLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [needsReplay, run.id, loadEvents]);

  if (replayLoading) {
    return (
      <div
        className="mt-2 flex items-center gap-2 text-xs text-orion-fg-muted"
        data-testid="cron-events-loading"
      >
        <Loader2 className="w-3 h-3 animate-spin" />
        Loading events…
      </div>
    );
  }

  if (replayError) {
    return (
      <p
        className="mt-2 text-xs text-orion-error"
        data-testid="cron-events-error"
      >
        {replayError}
      </p>
    );
  }

  if (events.length === 0) {
    return (
      <p
        className="mt-2 text-xs text-orion-fg-muted"
        data-testid="cron-events-empty"
      >
        {isRunning ? "Waiting for first event…" : "No events recorded."}
      </p>
    );
  }

  return (
    <div
      className="mt-2 border-l border-orion-border-muted pl-3"
      data-testid="cron-events-timeline"
    >
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-widest text-orion-fg-faint mb-1">
        <Activity className="w-3 h-3" />
        <span>Events ({events.length})</span>
      </div>
      <ul className="divide-y divide-orion-border-subtle">
        {events.map((event, idx) => (
          <EventRow key={idx} event={event} />
        ))}
      </ul>
    </div>
  );
}

interface RunRowProps {
  run: CronRunRecord;
  /** Compact layout for narrow sidebar embedding */
  compact?: boolean;
}

/** Detect stale runs: running for > 15 minutes with no completion */
function isStaleRun(run: CronRunRecord): boolean {
  if (run.status !== "running") return false;
  const started = new Date(run.startedAt).getTime();
  const elapsed = Date.now() - started;
  return elapsed > 15 * 60 * 1000; // 15 minutes
}

function RunRow({ run, compact }: RunRowProps) {
  const [errorExpanded, setErrorExpanded] = useState(false);
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  // IMPL-4: Events timeline is opt-in — defaults collapsed so Run History
  // stays compact. Auto-expand for live runs so users see streaming activity
  // without having to click.
  const [eventsExpanded, setEventsExpanded] = useState<boolean>(
    run.status === "running",
  );
  const hasLongError = run.error && run.error.length > 120;
  const hasLongSummary = run.summary && run.summary.length > 200;
  const stale = isStaleRun(run);
  // IMPL-4: Show the events toggle when we have evidence of captured events —
  // either a JSONL artifact path (terminal Pi runs) or the run is still live
  // (events may still be streaming in). Claude-path terminal runs have neither
  // and fall through cleanly (toggle hidden, no store lookup).
  const hasEvents = run.eventsJsonlPath != null || run.status === "running";

  // ---- Compact layout for embedded sidebar ----
  if (compact) {
    return (
      <li className="py-2.5" data-testid="run-row">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-orion-fg-muted shrink-0">
            {formatDateTime(run.startedAt)}
          </span>
          <div className="flex items-center gap-2">
            {stale ? (
              <span
                className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium bg-orion-warning/20 text-orion-warning"
                data-testid="run-status-badge"
              >
                <AlertTriangle className="w-3 h-3" />
                Stale
              </span>
            ) : (
              <StatusBadge status={run.status} />
            )}
            {run.durationMs != null && (
              <span className="text-[11px] text-orion-fg-muted">
                {formatDuration(run.durationMs)}
              </span>
            )}
          </div>
        </div>
        {run.status === "error" && run.error && (
          <p className="mt-1 text-[11px] text-orion-error break-words line-clamp-2">
            {run.error}
          </p>
        )}
        {run.summary && run.status === "ok" && (
          <p className="mt-1 text-[11px] text-orion-fg-muted break-words line-clamp-2">
            {run.summary}
          </p>
        )}
      </li>
    );
  }

  // ---- Full-width layout ----
  return (
    <li className="py-3" data-testid="run-row">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          <span className="text-xs text-orion-fg-muted w-40 shrink-0">
            {formatDateTime(run.startedAt)}
          </span>
          {stale ? (
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium bg-orion-warning/20 text-orion-warning"
              data-testid="run-status-badge"
              title="This run has been active for over 15 minutes and may be stale"
            >
              <AlertTriangle className="w-3 h-3" />
              Stale
            </span>
          ) : (
            <StatusBadge status={run.status} />
          )}
          {run.durationMs != null && (
            <span className="text-xs text-orion-fg-muted">
              {formatDuration(run.durationMs)}
            </span>
          )}
          {run.costUsd != null && (
            <span className="text-xs text-orion-fg-muted">
              {formatCost(run.costUsd)}
            </span>
          )}
          {(run.inputTokens != null || run.outputTokens != null) && (
            <span className="text-xs text-orion-fg-muted flex items-center gap-1">
              <Zap className="w-3 h-3" />
              {run.inputTokens != null && (
                <span>In: {formatTokens(run.inputTokens)}</span>
              )}
              {run.outputTokens != null && (
                <span>Out: {formatTokens(run.outputTokens)}</span>
              )}
            </span>
          )}
        </div>
        {run.status === "running" && !stale && (
          <button
            onClick={() => cancelCronRun(run.jobId)}
            className="text-xs text-orion-error hover:text-orion-error/80"
            data-testid="cancel-run-button"
          >
            Cancel
          </button>
        )}
        {stale && (
          <span className="text-xs text-orion-warning">
            Likely abandoned — started{" "}
            {formatDuration(Date.now() - new Date(run.startedAt).getTime())} ago
          </span>
        )}
      </div>
      {run.status === "error" && run.error && (
        <div className="mt-1 ml-40">
          <p
            className={`text-xs text-orion-error break-words ${!errorExpanded && hasLongError ? "line-clamp-2" : ""}`}
          >
            {run.error}
          </p>
          {hasLongError && (
            <button
              onClick={() => setErrorExpanded(!errorExpanded)}
              className="mt-0.5 text-xs text-orion-fg-muted hover:text-orion-fg flex items-center gap-0.5"
              data-testid="toggle-error-expand"
            >
              {errorExpanded ? (
                <>
                  Show less <ChevronUp className="w-3 h-3" />
                </>
              ) : (
                <>
                  Show more <ChevronDown className="w-3 h-3" />
                </>
              )}
            </button>
          )}
        </div>
      )}
      {run.summary && run.status === "ok" && (
        <div className="mt-1 ml-40">
          <p
            className={`text-xs text-orion-fg-muted break-words ${!summaryExpanded && hasLongSummary ? "line-clamp-3" : ""}`}
          >
            {run.summary}
          </p>
          {hasLongSummary && (
            <button
              onClick={() => setSummaryExpanded(!summaryExpanded)}
              className="mt-0.5 text-xs text-orion-fg-muted/60 hover:text-orion-fg flex items-center gap-0.5"
              data-testid="toggle-summary-expand"
            >
              {summaryExpanded ? (
                <>
                  Show less <ChevronUp className="w-3 h-3" />
                </>
              ) : (
                <>
                  Show more <ChevronDown className="w-3 h-3" />
                </>
              )}
            </button>
          )}
        </div>
      )}
      {/* IMPL-4: Events timeline — per-run tool/text/thinking stream */}
      {hasEvents && (
        <div className="mt-1 ml-40">
          <button
            onClick={() => setEventsExpanded((v) => !v)}
            className="text-xs text-orion-fg-muted hover:text-orion-fg flex items-center gap-1"
            data-testid="toggle-events-expand"
          >
            {eventsExpanded ? (
              <>
                <ChevronDown className="w-3 h-3" />
                Hide events
              </>
            ) : (
              <>
                <ChevronRight className="w-3 h-3" />
                Show events
              </>
            )}
          </button>
          {eventsExpanded && <CronEventsTimeline run={run} />}
        </div>
      )}
    </li>
  );
}

// =============================================================================
// Run Totals Header
// =============================================================================

function RunTotals({
  runs,
  compact,
}: {
  runs: CronRunRecord[];
  compact?: boolean;
}) {
  if (runs.length === 0) return null;

  const totalRuns = runs.length;
  const successRuns = runs.filter((r) => r.status === "ok").length;
  const successRate =
    totalRuns > 0 ? Math.round((successRuns / totalRuns) * 100) : 0;
  const totalCost = runs.reduce((sum, r) => {
    if (r.costUsd) {
      const n = parseFloat(r.costUsd);
      return isNaN(n) ? sum : sum + n;
    }
    return sum;
  }, 0);
  const durations = runs.filter((r) => r.durationMs != null);
  const avgDuration =
    durations.length > 0
      ? durations.reduce((sum, r) => sum + (r.durationMs ?? 0), 0) /
        durations.length
      : 0;

  if (compact) {
    return (
      <div
        className="grid grid-cols-2 gap-x-4 gap-y-1 px-4 py-2.5 text-[11px] text-orion-fg-muted border-b border-orion-border"
        data-testid="run-totals"
      >
        <span>{totalRuns} runs</span>
        <span>Avg: {formatDuration(Math.round(avgDuration))}</span>
        <span>Cost: {formatCost(totalCost)}</span>
        <span
          className={
            successRate >= 90
              ? "text-orion-success"
              : successRate >= 70
                ? "text-orion-warning"
                : "text-orion-error"
          }
        >
          {successRate}% success
        </span>
      </div>
    );
  }

  return (
    <div
      className="flex items-center gap-4 px-4 py-2 text-xs text-orion-fg-muted border-b border-orion-border"
      data-testid="run-totals"
    >
      <span>{totalRuns} runs</span>
      <span className="text-orion-fg-muted/50">|</span>
      <span>Avg: {formatDuration(Math.round(avgDuration))}</span>
      <span className="text-orion-fg-muted/50">|</span>
      <span>Total: {formatCost(totalCost)}</span>
      <span className="text-orion-fg-muted/50">|</span>
      <span
        className={
          successRate >= 90
            ? "text-orion-success"
            : successRate >= 70
              ? "text-orion-warning"
              : "text-orion-error"
        }
      >
        {successRate}% success
      </span>
    </div>
  );
}

// =============================================================================
// Main Component
// =============================================================================

const PAGE_SIZE = 20;

interface CronRunHistoryProps {
  jobId: string;
  jobName: string;
  onClose: () => void;
  /** When true, hides the header bar (used when embedded in AutomationSettingsView) */
  embedded?: boolean;
}

export function CronRunHistory({
  jobId,
  jobName,
  onClose,
  embedded = false,
}: CronRunHistoryProps) {
  const [runs, setRuns] = useState<CronRunRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);

  const loadRuns = useCallback(async () => {
    try {
      setLoading(true);
      const results = await listCronRuns(jobId, { limit: PAGE_SIZE });
      setRuns(results);
      setHasMore(results.length >= PAGE_SIZE);
    } catch (err) {
      logger.error("Failed to load cron run history:", err);
    } finally {
      setLoading(false);
    }
  }, [jobId]);

  useEffect(() => {
    loadRuns();
  }, [loadRuns]);

  const handleLoadMore = async () => {
    try {
      setLoadingMore(true);
      const results = await listCronRuns(jobId, {
        limit: PAGE_SIZE,
        offset: runs.length,
      });
      setRuns((prev) => [...prev, ...results]);
      setHasMore(results.length >= PAGE_SIZE);
    } catch (err) {
      logger.error("Failed to load more cron runs:", err);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div
      className={cn(
        !embedded && "mt-2 border border-orion-border bg-orion-bg-raised",
      )}
      data-testid="cron-run-history"
    >
      {!embedded && (
        <div className="flex items-center justify-between px-4 py-3 border-b border-orion-border">
          <h4 className="text-sm font-medium text-orion-fg">
            Run History: {jobName}
          </h4>
          <button
            onClick={onClose}
            className="p-1 text-orion-fg-muted hover:text-orion-fg transition-colors"
            aria-label="Close run history"
            data-testid="close-run-history"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {!loading && runs.length > 0 && (
        <RunTotals runs={runs} compact={embedded} />
      )}
      <div className="px-4">
        {loading ? (
          <div
            className="py-6 flex flex-col items-center gap-2"
            data-testid="run-history-loading"
          >
            <Loader2 className="w-5 h-5 animate-spin text-orion-fg-muted" />
            <p className="text-sm text-orion-fg-muted">Loading runs...</p>
          </div>
        ) : runs.length === 0 ? (
          <div className="py-6 text-center" data-testid="run-history-empty">
            <Clock className="w-6 h-6 mx-auto mb-2 text-orion-fg-muted" />
            <p className="text-sm text-orion-fg-muted">No runs yet</p>
            <p className="text-xs text-orion-fg-muted/60 mt-1">
              This automation hasn&apos;t executed yet.
            </p>
          </div>
        ) : (
          <>
            <ul className="divide-y divide-orion-border">
              {runs.map((run) => (
                <RunRow key={run.id} run={run} compact={embedded} />
              ))}
            </ul>
            {hasMore && (
              <div className="py-3 border-t border-orion-border">
                <button
                  onClick={handleLoadMore}
                  disabled={loadingMore}
                  className="text-sm text-orion-fg-muted hover:text-orion-fg transition-colors disabled:opacity-50"
                  data-testid="load-more-runs"
                >
                  {loadingMore ? "Loading..." : "Load More"}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// =============================================================================
// RunsView — master-detail runs browser (TASK-003)
// =============================================================================

/** ok / running → gold; error / timeout → red; skipped → faint. */
function runListDotClass(status: string): string {
  if (status === "error" || status === "timeout") return "bg-orion-error";
  if (status === "skipped") return "bg-orion-fg-faint";
  return "bg-orion-gold";
}

/** One-line preview for a run-list row: summary, else error, else status. */
function listRunPreview(run: CronRunRecord): string {
  if (run.summary && run.summary.trim()) return run.summary.trim();
  if (
    (run.status === "error" || run.status === "timeout") &&
    run.error
  )
    return run.error.trim();
  switch (run.status) {
    case "ok":
      return "Completed";
    case "skipped":
      return "Skipped";
    case "running":
      return "Running…";
    default:
      return "—";
  }
}

/** A single compact run row in the master list (dot + time + preview + dur). */
function RunListRow({
  run,
  active,
  onSelect,
}: {
  run: CronRunRecord;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      // Inline grid template (not Tailwind `grid-cols-[…]`) — immune to the
      // dev-server stale-Tailwind-cache gotcha that drops new arbitrary values.
      style={{ gridTemplateColumns: "8px 1fr auto" }}
      className={cn(
        "w-full grid items-center gap-2.5 px-3 py-2.5 rounded-6 text-left transition-colors",
        active ? "bg-orion-gold/[0.12]" : "hover:bg-orion-gold/[0.06]",
      )}
      data-testid="run-list-row"
    >
      <span
        className={cn(
          "w-2 h-2 rounded-dot shrink-0",
          runListDotClass(run.status),
        )}
      />
      <span className="min-w-0">
        <span
          className={cn(
            "block text-xs font-medium truncate",
            active ? "text-orion-gold" : "text-orion-fg",
          )}
        >
          {formatDateTime(run.startedAt)}
        </span>
        <span className="block text-[11px] text-orion-fg-subtle truncate">
          {listRunPreview(run)}
        </span>
      </span>
      {run.durationMs != null && (
        <span className="text-[10.5px] text-orion-fg-faint whitespace-nowrap">
          {formatDuration(run.durationMs)}
        </span>
      )}
    </button>
  );
}

type RunFilter = "all" | "successful" | "failed";

interface RunsViewProps {
  jobId: string;
  /** Back to the cron-detail view. */
  onBack: () => void;
}

/**
 * Master-detail runs browser for ONE automation. Left pane = date-grouped run
 * list with All/Successful/Failed filter pills; right pane = RunDetail for the
 * selected run.
 *
 * Reuses the existing run-history data plumbing: listCronRuns pagination,
 * getCronRunEvents replay (inside RunDetail), and cronRunEventsStore live
 * events. Mounts useCronEvents + useCronRunEventsListener so running Pi runs
 * stream live while open.
 */
export function RunsView({ jobId, onBack }: RunsViewProps) {
  const jobs = useCronStore((s) => s.jobs);
  const loadJobs = useCronStore((s) => s.loadJobs);
  const job = useMemo(
    () => jobs.find((j) => j.id === jobId) ?? null,
    [jobs, jobId],
  );

  // Live cron + per-run events while the viewer is open.
  useCronEvents();
  useCronRunEventsListener();

  const [runs, setRuns] = useState<CronRunRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [filter, setFilter] = useState<RunFilter>("all");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  useEffect(() => {
    if (jobs.length === 0) void loadJobs();
  }, [jobs.length, loadJobs]);

  const loadRuns = useCallback(async () => {
    try {
      setLoading(true);
      const results = await listCronRuns(jobId, { limit: PAGE_SIZE });
      setRuns(results);
      setHasMore(results.length >= PAGE_SIZE);
    } catch (err) {
      logger.error("Failed to load runs:", err);
    } finally {
      setLoading(false);
    }
  }, [jobId]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  const handleLoadMore = useCallback(async () => {
    try {
      setLoadingMore(true);
      const results = await listCronRuns(jobId, {
        limit: PAGE_SIZE,
        offset: runs.length,
      });
      setRuns((prev) => [...prev, ...results]);
      setHasMore(results.length >= PAGE_SIZE);
    } catch (err) {
      logger.error("Failed to load more runs:", err);
    } finally {
      setLoadingMore(false);
    }
  }, [jobId, runs.length]);

  // Filter counts over the loaded page set.
  const counts = useMemo(() => {
    let successful = 0;
    let failed = 0;
    for (const r of runs) {
      if (r.status === "ok") successful++;
      else if (r.status === "error" || r.status === "timeout") failed++;
    }
    return { all: runs.length, successful, failed };
  }, [runs]);

  const filteredRuns = useMemo(() => {
    if (filter === "successful") return runs.filter((r) => r.status === "ok");
    if (filter === "failed")
      return runs.filter(
        (r) => r.status === "error" || r.status === "timeout",
      );
    return runs;
  }, [runs, filter]);

  // Auto-select the first (most recent) run once runs load / filter changes.
  useEffect(() => {
    if (filteredRuns.length === 0) {
      setSelectedRunId(null);
      return;
    }
    if (
      selectedRunId == null ||
      !filteredRuns.some((r) => r.id === selectedRunId)
    ) {
      setSelectedRunId(filteredRuns[0].id);
    }
  }, [filteredRuns, selectedRunId]);

  const selectedRun = useMemo(
    () => filteredRuns.find((r) => r.id === selectedRunId) ?? null,
    [filteredRuns, selectedRunId],
  );

  // Date-grouped ordered list for rendering.
  const grouped = useMemo(() => {
    const out: { label: string; runs: CronRunRecord[] }[] = [];
    for (const run of filteredRuns) {
      const label = runDateGroupLabel(run.startedAt);
      const last = out[out.length - 1];
      if (last && last.label === label) last.runs.push(run);
      else out.push({ label, runs: [run] });
    }
    return out;
  }, [filteredRuns]);

  const successRate =
    counts.all > 0 ? Math.round((counts.successful / counts.all) * 100) : 0;
  const lastRunLabel =
    runs.length > 0 ? formatDateTime(runs[0].startedAt) : "—";

  const PILLS: { key: RunFilter; label: string; count: number }[] = [
    { key: "all", label: "All", count: counts.all },
    { key: "successful", label: "Successful", count: counts.successful },
    { key: "failed", label: "Failed", count: counts.failed },
  ];

  return (
    <div
      className="flex h-full overflow-hidden"
      data-testid="runs-view"
    >
      {/* Master — run list */}
      <aside className="w-[320px] shrink-0 flex flex-col border-r border-orion-border bg-orion-bg-secondary overflow-hidden">
        {/* Head */}
        <div className="px-5 pt-4 pb-3.5 border-b border-orion-border">
          <button
            onClick={onBack}
            className="flex items-center gap-1.5 text-[11px] text-orion-fg-subtle hover:text-orion-fg-muted transition-colors mb-2.5"
            data-testid="runs-view-back"
          >
            <ArrowLeft className="w-3 h-3" />
            {job?.name ?? "Automation"}
          </button>
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-dot bg-orion-gold shrink-0" />
            <span className="text-[12.5px] font-medium text-orion-fg truncate">
              {job?.name ? `${job.name} · runs` : "Runs"}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-orion-fg-subtle">
            {counts.all} loaded · {successRate}% success · last {lastRunLabel}
          </p>
        </div>

        {/* Filter pills */}
        <div className="flex flex-wrap gap-1 px-3.5 py-2.5 border-b border-orion-border">
          {PILLS.map((pill) => {
            const isActive = filter === pill.key;
            return (
              <button
                key={pill.key}
                onClick={() => setFilter(pill.key)}
                className={cn(
                  "px-2.5 py-1 text-[11px] rounded-pill border transition-colors",
                  isActive
                    ? "bg-orion-bg-tertiary text-orion-fg border-orion-border"
                    : "bg-orion-bg-tertiary/40 text-orion-fg-subtle border-transparent hover:text-orion-fg-muted",
                )}
                data-testid={`run-filter-${pill.key}`}
              >
                {pill.label}
                <span
                  className={cn(
                    "ml-1 text-[10px]",
                    isActive ? "text-orion-gold" : "text-orion-fg-faint",
                  )}
                >
                  {pill.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto px-2 pt-1 pb-5">
          {loading ? (
            <div
              className="py-8 flex flex-col items-center gap-2"
              data-testid="runs-view-loading"
            >
              <Loader2 className="w-5 h-5 animate-spin text-orion-fg-muted" />
              <p className="text-xs text-orion-fg-muted">Loading runs…</p>
            </div>
          ) : filteredRuns.length === 0 ? (
            <div className="py-8 text-center" data-testid="runs-view-empty">
              <Clock className="w-5 h-5 mx-auto mb-2 text-orion-fg-muted" />
              <p className="text-xs text-orion-fg-muted">
                {runs.length === 0 ? "No runs yet" : "No runs match this filter"}
              </p>
            </div>
          ) : (
            <>
              {grouped.map((group) => (
                <div key={group.label}>
                  <div className="px-2.5 pt-3 pb-1 text-[9px] uppercase tracking-wider font-semibold text-orion-fg-faint">
                    {group.label}
                  </div>
                  {group.runs.map((run) => (
                    <RunListRow
                      key={run.id}
                      run={run}
                      active={run.id === selectedRunId}
                      onSelect={() => setSelectedRunId(run.id)}
                    />
                  ))}
                </div>
              ))}
              {hasMore && filter === "all" && (
                <div className="px-2.5 pt-3">
                  <button
                    onClick={handleLoadMore}
                    disabled={loadingMore}
                    className="text-xs text-orion-fg-muted hover:text-orion-fg transition-colors disabled:opacity-50"
                    data-testid="runs-view-load-more"
                  >
                    {loadingMore ? "Loading…" : "Load more"}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </aside>

      {/* Detail — single run */}
      <div className="flex-1 overflow-hidden">
        {selectedRun ? (
          <RunDetail
            run={selectedRun}
            job={job}
            onBack={() => setSelectedRunId(null)}
          />
        ) : (
          <div
            className="h-full flex items-center justify-center"
            data-testid="runs-view-no-selection"
          >
            <p className="text-sm text-orion-fg-muted">
              {loading ? "Loading…" : "Select a run to view details."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
