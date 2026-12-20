"use client";

/**
 * RunDetail (TASK-003)
 *
 * Single-run detail pane for the Runs master-detail viewer. Renders:
 *   - Run hero: status kicker word + Cardo title + meta (full timestamp+TZ,
 *     trigger cron string, agent/engine).
 *   - 4-cell metric strip (Duration · Tokens · Tool calls · Cost) in ONE
 *     bordered rounded-card with internal dividers. Duration / Tokens / Cost
 *     come from real cron_runs columns (always shown). Tool calls are DERIVED
 *     from the per-run JSONL events and only shown when the run captured JSONL
 *     (eventsJsonlPath present) — never fabricated.
 *   - Output section: artifact rows DERIVED from write-style JSONL events.
 *     Hidden entirely when the run has no JSONL.
 *   - Execution-log card: Milestones / All / Errors level tabs over the JSONL
 *     events. "Download log" + "Re-run" actions in the topbar; Download is only
 *     offered when eventsJsonlPath exists.
 *
 * Data plumbing is reused from CronRunHistory: getCronRunEvents replay +
 * cronRunEventsStore live events (running runs stream in via
 * setupCronRunEventListeners, mounted by the parent RunsView).
 *
 * Follows Editorial Luxury styling: sharp structural corners, gold accents,
 * Cardo only for the hero title, Inter everywhere else.
 */

import { useState, useEffect, useMemo, useCallback } from "react";
import {
  ArrowLeft,
  Download,
  RefreshCw,
  FileText,
  Loader2,
} from "lucide-react";
import {
  getCronRunEvents,
  runCronJobNow,
  type CronRunRecord,
  type CronJobRecord,
} from "@/lib/ipc/cron";
import {
  formatDuration,
  formatCost,
  formatTokens,
  formatBytes,
  formatFullTimestamp,
  deriveToolCallCount,
  deriveRunArtifacts,
  eventToLogLine,
  getCronExpression,
  type RunEvent,
  type LogLine,
} from "@/lib/cron-helpers";
import { getModelLabel } from "@/lib/models";
import { logger } from "@/lib/logger";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui";
import {
  useCronRunEventsStore,
  type CronRunEvent,
} from "@/stores/cronRunEventsStore";

// Stable empty-array reference for the events selector. Zustand v5 passes the
// selector straight to React's useSyncExternalStore (no built-in memoization),
// so returning a fresh `[]` from the selector on a cache miss changes the
// snapshot every render → "Maximum update depth exceeded". A module-level
// constant keeps the reference stable across renders.
const EMPTY_EVENTS: CronRunEvent[] = [];

// =============================================================================
// Status vocabulary
// =============================================================================

/** Map a run status to a kicker word + dot color (gold = ok/running). */
function statusKicker(status: string): { word: string; dot: string } {
  switch (status) {
    case "ok":
      return { word: "Succeeded", dot: "bg-orion-gold" };
    case "error":
      return { word: "Failed", dot: "bg-orion-error" };
    case "timeout":
      return { word: "Timed out", dot: "bg-orion-error" };
    case "skipped":
      return { word: "Skipped", dot: "bg-orion-fg-faint" };
    case "running":
      return { word: "Running", dot: "bg-orion-gold" };
    default:
      return { word: status, dot: "bg-orion-fg-faint" };
  }
}

/**
 * A short, human title for the run. Prefers the run summary's first clause,
 * falls back to the error (failures) or a status phrase.
 */
function runTitle(run: CronRunRecord): string {
  if (run.summary && run.summary.trim()) {
    const first = run.summary.trim().split(/[.\n]/)[0];
    return first.length > 80 ? first.slice(0, 77) + "…" : first;
  }
  if (run.status === "error" && run.error) {
    const first = run.error.trim().split(/\n/)[0];
    return first.length > 80 ? first.slice(0, 77) + "…" : first;
  }
  switch (run.status) {
    case "ok":
      return "Run completed";
    case "timeout":
      return "Run timed out";
    case "skipped":
      return "Run skipped";
    case "running":
      return "Run in progress";
    default:
      return "Run";
  }
}

// =============================================================================
// Section heading — uppercase label + optional right hint, whitespace only
// =============================================================================

function SectionHeading({
  children,
  hint,
}: {
  children: React.ReactNode;
  hint?: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-3 mt-7 mb-3">
      <span className="text-[10px] uppercase tracking-wider font-semibold text-orion-fg-faint small-caps">
        {children}
      </span>
      {hint && (
        <span className="text-[11px] text-orion-fg-subtle ml-auto">{hint}</span>
      )}
    </div>
  );
}

// =============================================================================
// Metric strip — one bordered card, four cells, internal dividers (containment)
// =============================================================================

function Metric({
  label,
  value,
  unit,
}: {
  label: string;
  value: string;
  unit?: string;
}) {
  return (
    <div className="px-4 py-3.5 border-l border-orion-border first:border-l-0">
      <div className="text-[10px] uppercase tracking-wider font-semibold text-orion-fg-faint small-caps mb-1.5">
        {label}
      </div>
      <div className="text-base font-medium text-orion-fg">
        {value}
        {unit && (
          <span className="text-[11px] text-orion-fg-subtle ml-0.5 font-normal">
            {unit}
          </span>
        )}
      </div>
    </div>
  );
}

// =============================================================================
// Execution log — level tabs over normalized JSONL lines
// =============================================================================

type LogLevel = "milestones" | "all" | "errors";

const LOG_TONE_CLASS: Record<LogLine["tone"], string> = {
  info: "text-orion-fg-subtle",
  task: "text-orion-gold",
  done: "text-orion-gold",
  warn: "text-orion-fg-muted",
  error: "text-orion-error",
};

const LOG_MSG_CLASS: Record<LogLine["tone"], string> = {
  info: "text-orion-fg-muted",
  task: "text-orion-fg",
  done: "text-orion-fg",
  warn: "text-orion-fg-muted",
  error: "text-orion-error",
};

function ExecutionLog({
  lines,
  jsonlPresent,
}: {
  lines: LogLine[];
  jsonlPresent: boolean;
}) {
  const [level, setLevel] = useState<LogLevel>("milestones");

  const filtered = useMemo(() => {
    if (level === "errors") return lines.filter((l) => l.isError);
    if (level === "milestones") return lines.filter((l) => l.milestone);
    return lines;
  }, [lines, level]);

  return (
    <div
      className="border border-orion-border rounded-card overflow-hidden"
      data-testid="execution-log"
    >
      {/* Toolbar */}
      <div className="flex items-center gap-3 px-3.5 py-2 bg-orion-bg-tertiary border-b border-orion-border">
        <span className="text-[10.5px] text-orion-fg-subtle">Log level</span>
        <div className="flex items-center gap-0.5 p-0.5 bg-orion-bg-secondary rounded-pill">
          {(
            [
              ["milestones", "Milestones"],
              ["all", "All"],
              ["errors", "Errors"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setLevel(key)}
              className={cn(
                "px-2.5 py-1 text-[10.5px] rounded-pill transition-colors",
                level === key
                  ? "bg-orion-surface text-orion-fg"
                  : "text-orion-fg-subtle hover:text-orion-fg-muted",
              )}
              data-testid={`log-level-${key}`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="ml-auto text-[10.5px] text-orion-fg-faint">
          {lines.length} lines · {filtered.length} shown
        </span>
      </div>

      {/* Body */}
      <div className="px-4 py-3.5 max-h-[340px] overflow-auto">
        {filtered.length === 0 ? (
          <p className="text-xs text-orion-fg-muted">
            {jsonlPresent
              ? level === "errors"
                ? "No error lines in this run."
                : "No log lines at this level."
              : "No execution log was captured for this run."}
          </p>
        ) : (
          <div className="flex flex-col gap-px text-xs leading-relaxed">
            {filtered.map((line, idx) => (
              <div
                key={idx}
                className="grid gap-3 items-baseline py-px"
                style={{ gridTemplateColumns: "64px 56px 1fr" }}
                data-testid="log-line"
              >
                <span className="text-[10.5px] text-orion-fg-faint">
                  {line.time}
                </span>
                <span
                  className={cn(
                    "text-[10px] uppercase tracking-wide font-semibold",
                    LOG_TONE_CLASS[line.tone],
                  )}
                >
                  {line.level}
                </span>
                <span className={cn("break-words", LOG_MSG_CLASS[line.tone])}>
                  {line.message}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// =============================================================================
// Main
// =============================================================================

interface RunDetailProps {
  run: CronRunRecord;
  job: CronJobRecord | null;
  /** Back to the run list (mobile / narrow layouts). Optional. */
  onBack?: () => void;
}

export function RunDetail({ run, job, onBack }: RunDetailProps) {
  const events = useCronRunEventsStore((s) => s.eventsByRun[run.id] ?? EMPTY_EVENTS);
  const loadEvents = useCronRunEventsStore((s) => s.loadEvents);
  const [replayLoading, setReplayLoading] = useState(false);

  // Only Pi runs persist a JSONL artifact; Claude-path runs have none.
  const jsonlPresent = run.eventsJsonlPath != null;
  const isRunning = run.status === "running";
  const needsReplay =
    !isRunning && events.length === 0 && jsonlPresent;

  // Replay terminal-run events from the JSONL artifact (same path as
  // CronEventsTimeline). Live runs stream into the store via the parent's
  // setupCronRunEventListeners subscription.
  useEffect(() => {
    if (!needsReplay) return;
    let cancelled = false;
    setReplayLoading(true);
    (async () => {
      try {
        const raw = await getCronRunEvents(run.id);
        if (cancelled) return;
        const loaded = Array.isArray(raw) ? (raw as CronRunEvent[]) : [];
        loadEvents(run.id, loaded);
      } catch (err) {
        if (cancelled) return;
        logger.error(
          `[run-detail] Failed to replay events for run ${run.id}:`,
          err,
        );
      } finally {
        if (!cancelled) setReplayLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [needsReplay, run.id, loadEvents]);

  // Derive telemetry from events. Cast through RunEvent (loose record) — the
  // store keeps events as opaque payloads.
  const runEvents = events as unknown as RunEvent[];
  const toolCallCount = useMemo(
    () => deriveToolCallCount(runEvents),
    [runEvents],
  );
  const artifacts = useMemo(() => deriveRunArtifacts(runEvents), [runEvents]);
  const logLines = useMemo(() => {
    const out: LogLine[] = [];
    for (const ev of runEvents) {
      const line = eventToLogLine(ev);
      if (line) out.push(line);
    }
    return out;
  }, [runEvents]);

  const kicker = statusKicker(run.status);
  const title = runTitle(run);

  // Hero meta values
  const cronExpr = job ? getCronExpression(job) : null;
  let modelId: string | null = null;
  if (job) {
    try {
      const payload = JSON.parse(job.payload);
      modelId = typeof payload.model === "string" ? payload.model : null;
    } catch {
      /* ignore malformed payload */
    }
  }
  const agentLabel =
    job?.executionMode === "recipe"
      ? job.recipeSlug ?? "Recipe"
      : modelId
        ? getModelLabel(modelId)
        : null;

  // Metric values — Duration / Tokens / Cost are real columns (always present
  // as cells; show "--" when the column is null). Tool calls are conditional.
  const durationStr =
    run.durationMs != null ? formatDuration(run.durationMs) : "--";
  const totalTokens =
    run.inputTokens != null || run.outputTokens != null
      ? (run.inputTokens ?? 0) + (run.outputTokens ?? 0)
      : null;
  const tokensStr = totalTokens != null ? formatTokens(totalTokens) : "--";
  const costStr = run.costUsd != null ? formatCost(run.costUsd) : "--";

  const handleRerun = useCallback(async () => {
    try {
      await runCronJobNow(run.jobId);
    } catch (err) {
      logger.error("Failed to re-run cron job:", err);
    }
  }, [run.jobId]);

  const handleDownloadLog = useCallback(() => {
    if (!jsonlPresent) return;
    try {
      // Best-effort export: serialize the in-memory events to a JSONL blob and
      // trigger a browser download. (The on-disk artifact is sandbox-scoped;
      // re-serializing the replayed events is the portable path.)
      const jsonl = runEvents
        .map((e) => JSON.stringify(e))
        .join("\n");
      const blob = new Blob([jsonl], { type: "application/x-ndjson" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `run-${run.id}.jsonl`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      logger.error("Failed to download run log:", err);
    }
  }, [jsonlPresent, runEvents, run.id]);

  return (
    <div className="flex flex-col h-full overflow-hidden" data-testid="run-detail">
      {/* Sticky topbar: breadcrumb / back + actions */}
      <div className="sticky top-0 z-10 flex items-center gap-3 h-12 px-6 bg-orion-bg border-b border-orion-border shrink-0">
        {onBack && (
          <button
            onClick={onBack}
            className="flex items-center gap-1.5 text-[12.5px] text-orion-fg-subtle hover:text-orion-fg-muted transition-colors lg:hidden"
            data-testid="run-detail-back"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Runs
          </button>
        )}
        <span className="text-[12.5px] text-orion-fg-muted truncate">
          {job?.name ? `${job.name} · ` : ""}Run detail
        </span>
        <div className="flex-1" />
        <div className="flex items-center gap-2 shrink-0">
          {jsonlPresent && (
            <Button variant="secondary" size="sm" onClick={handleDownloadLog}>
              <Download className="w-3 h-3 mr-1.5" />
              Download log
            </Button>
          )}
          <Button variant="default" size="sm" onClick={handleRerun}>
            <RefreshCw className="w-3 h-3 mr-1.5" />
            Re-run
          </Button>
        </div>
      </div>

      {/* Scrollable detail */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-10 pt-9 pb-20">
          {/* Hero */}
          <section className="pb-6 mb-6 border-b border-orion-border">
            <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider font-semibold text-orion-fg-subtle small-caps mb-2">
              <span
                className={cn("w-1.5 h-1.5 rounded-dot shrink-0", kicker.dot)}
              />
              {kicker.word}
            </div>
            <h1 className="font-serif text-[28px] leading-tight text-orion-fg mb-2.5">
              {title}
            </h1>
            <div className="flex items-center gap-2.5 flex-wrap text-xs text-orion-fg-subtle">
              <span>{formatFullTimestamp(run.startedAt)}</span>
              {cronExpr && (
                <>
                  <span className="text-orion-fg-faint">·</span>
                  <span>
                    Triggered by cron{" "}
                    <strong className="font-medium text-orion-fg">
                      {cronExpr}
                    </strong>
                  </span>
                </>
              )}
              {agentLabel && (
                <>
                  <span className="text-orion-fg-faint">·</span>
                  <span>
                    Agent{" "}
                    <strong className="font-medium text-orion-fg">
                      {agentLabel}
                    </strong>
                  </span>
                </>
              )}
            </div>
          </section>

          {/* Metric strip — one bordered card, internal dividers */}
          <div
            className={cn(
              "grid border border-orion-border rounded-card overflow-hidden bg-orion-bg-secondary",
              jsonlPresent ? "grid-cols-4" : "grid-cols-3",
            )}
            data-testid="metric-strip"
          >
            <Metric label="Duration" value={durationStr} />
            <Metric label="Tokens" value={tokensStr} />
            {/* Tool calls — DERIVED, conditional on JSONL presence */}
            {jsonlPresent && (
              <Metric label="Tool calls" value={`${toolCallCount}`} />
            )}
            <Metric label="Cost" value={costStr} />
          </div>

          {/* Error block (failures) — containment, not a colored strip */}
          {(run.status === "error" || run.status === "timeout") &&
            run.error && (
              <div className="mt-5 px-4 py-3 bg-orion-error/10">
                <div className="text-[10px] uppercase tracking-wider font-semibold text-orion-error small-caps mb-1.5">
                  Error
                </div>
                <p className="text-xs text-orion-error break-words">
                  {run.error}
                </p>
              </div>
            )}

          {/* Output artifacts — DERIVED; only when the run captured JSONL */}
          {jsonlPresent && (
            <>
              <SectionHeading
                hint={
                  artifacts.length > 0
                    ? `${artifacts.length} artifact${artifacts.length === 1 ? "" : "s"}`
                    : undefined
                }
              >
                Output
              </SectionHeading>
              {artifacts.length === 0 ? (
                <p className="text-xs text-orion-fg-muted">
                  {replayLoading
                    ? "Loading…"
                    : "No files were written during this run."}
                </p>
              ) : (
                <div className="flex flex-col gap-1" data-testid="artifact-list">
                  {artifacts.map((art, idx) => (
                    <div
                      key={idx}
                      className="flex items-center gap-3 px-3.5 py-3 bg-orion-bg-secondary border border-orion-border rounded-card"
                      data-testid="artifact-row"
                    >
                      <div className="w-[30px] h-[30px] shrink-0 flex items-center justify-center bg-orion-bg-tertiary border border-orion-border rounded-6 text-orion-fg-muted">
                        <FileText className="w-3.5 h-3.5" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-[12.5px] font-medium text-orion-fg truncate">
                          {art.name}
                        </div>
                        {art.description && (
                          <div className="text-[11px] text-orion-fg-subtle truncate">
                            {art.description}
                          </div>
                        )}
                      </div>
                      {art.sizeBytes != null && (
                        <span className="text-[10.5px] text-orion-fg-faint whitespace-nowrap">
                          {formatBytes(art.sizeBytes)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* Execution log — level-tabbed; only when the run captured JSONL */}
          {jsonlPresent && (
            <>
              <SectionHeading
                hint={
                  replayLoading ? (
                    <span className="flex items-center gap-1">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      Loading
                    </span>
                  ) : isRunning ? (
                    "Live"
                  ) : undefined
                }
              >
                Execution log
              </SectionHeading>
              <ExecutionLog lines={logLines} jsonlPresent={jsonlPresent} />
            </>
          )}

          {/* No-JSONL degradation note */}
          {!jsonlPresent && (
            <p className="mt-6 text-xs text-orion-fg-subtle">
              This run did not capture a detailed execution log. Duration,
              tokens, and cost are shown above.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
