/**
 * RunActivityView — Track C4 (2026-06-01).
 *
 * The right pane of the Background-tasks canvas panel: live activity for ONE
 * background run.
 *
 * Data flow (the de-risked core):
 *   useDedupedMessages(runId)            ← run-scoped, live + historical,
 *     → taskRunMessagesToActivityItems     seq-gap self-healing source of truth
 *       → <ActivityStreamV3 items isStreaming/>   (reused UNCHANGED)
 *
 * The view is READ-ONLY. It SHOWS activity + provenance (Pi | Claude chip) and
 * carries NO write actions — the approval seam lives in C3's DiffApprovalPanel
 * (the global `pendingWrites` queue). Per `docs/design/reference/ai-with-you-gate.md`
 * the panel surfaces what the run is doing; it never completes the user's work.
 *
 * ENGINE-AGNOSTIC: the provider only appears as the provenance chip LABEL. The
 * activity rows are produced by the engine-neutral adapter, so a Pi run and a
 * Claude run render identically below the chip (VAL-C4-1).
 *
 * STYLE (docs/design/reference/orion-design-tokens.md + orion-component-standards.md):
 * orion-* tokens only, 0 radius, no dark: variants, gold ONLY for the live
 * status dot / active chrome. Motion via motion/react with the mandatory
 * useReducedMotion gate (motion-conventions.md).
 */

"use client";

import { useMemo } from "react";
import { motion, useReducedMotion, DURATION, EASE } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useDedupedMessages } from "@/hooks/useDedupedMessages";
import { ActivityStreamV3 } from "@/components/chat/ActivityStreamV3/ActivityStreamV3";
import { taskRunMessagesToActivityItems } from "./taskRunActivityAdapter";
import type { ToolItem } from "@/components/chat/activity-types";
import {
  isRunActive,
  type BackgroundRun,
} from "./useBackgroundRuns";

// ── Provenance + status helpers ─────────────────────────────────────────────

/**
 * Map a run's provider slug → a short, human provenance label for the chip.
 * Provider strings come from the agents table (`'claude_sdk'` | `'pi'` | …).
 * This is the ONLY place the engine is observed — and only as a display label.
 */
export function providerLabel(provider: string | null | undefined): string {
  if (!provider) return "Agent";
  const p = provider.toLowerCase();
  if (p.includes("claude")) return "Claude";
  if (p === "pi" || p.startsWith("pi/") || p.includes("pi-")) return "Pi";
  if (p.includes("codex")) return "Codex";
  if (p.includes("gemini") || p.includes("google")) return "Gemini";
  return "Agent";
}

/** Human status word for the status bar. */
function statusWord(status: BackgroundRun["status"]): string {
  switch (status) {
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "running":
    case "dispatched":
      return "Running";
    case "queued":
      return "Queued";
    default:
      return status;
  }
}

/** Compact `Xm Ys` / `Ys` elapsed string from two ISO timestamps. */
function formatElapsed(startIso: string | null, endIso: string | null): string {
  if (!startIso) return "";
  const start = Date.parse(startIso);
  if (Number.isNaN(start)) return "";
  const end = endIso ? Date.parse(endIso) : Date.now();
  const ms = Math.max(0, (Number.isNaN(end) ? Date.now() : end) - start);
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min > 0 ? `${min}m ${sec}s` : `${sec}s`;
}

// ── View ────────────────────────────────────────────────────────────────────

export interface RunActivityViewProps {
  /** The run whose activity to render. Null → empty state. */
  run: BackgroundRun | null;
  className?: string;
}

/**
 * Render one background run's live activity. The header carries the provenance
 * chip (engine label) + run name; the status bar carries the status dot, the
 * status word, the step count, and elapsed time; the body is the reused
 * ActivityStreamV3.
 */
export function RunActivityView({
  run,
  className,
}: RunActivityViewProps): React.JSX.Element {
  const reduce = useReducedMotion();
  const active = run ? isRunActive(run.status) : false;

  // Run-scoped, live + historical source of truth (skip the live subscription
  // when the run is terminal — a frozen transcript needs no socket churn, R3).
  const { messages } = useDedupedMessages(run?.id ?? null, {
    frozen: run ? !active : true,
  });

  const items = useMemo(() => {
    if (!run) return [];
    return taskRunMessagesToActivityItems(messages, run.id, {
      runActive: active,
    });
  }, [messages, run, active]);

  // Step count = number of tool rows (the unit of visible progress).
  const stepCount = useMemo(
    () => items.filter((i): i is ToolItem => i.type === "tool").length,
    [items],
  );

  if (!run) {
    return (
      <section
        className={cn(
          "flex h-full flex-col items-center justify-center px-6 text-center",
          className,
        )}
        data-testid="run-activity-view"
        data-empty="true"
      >
        <p className="text-sm text-orion-fg-muted">No run selected</p>
        <p className="mt-1 text-xs text-orion-fg-subtle">
          Pick a background task to watch its live activity.
        </p>
      </section>
    );
  }

  const label = providerLabel(run.provider);
  const elapsed = formatElapsed(
    run.startedAt ?? run.createdAt,
    active ? null : run.completedAt,
  );

  return (
    <section
      className={cn("flex min-w-0 flex-1 flex-col overflow-hidden", className)}
      data-testid="run-activity-view"
      data-run-id={run.id}
    >
      {/* Head: provenance chip + run name (mockup .canvas-head). READ-ONLY. */}
      <div
        className="flex items-center gap-3 border-b border-orion-border"
        style={{ padding: "14px 18px" }}
      >
        <span
          className="rounded-pill shrink-0 border border-orion-border-muted px-2.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-orion-fg-muted"
          data-testid="run-provenance-chip"
          data-provider={label}
        >
          {label}
        </span>
        <p
          className="min-w-0 flex-1 truncate text-sm font-medium text-orion-fg"
          title={run.name}
        >
          {run.name}
        </p>
      </div>

      {/* Status bar: dot + Running|Done|Failed + steps + elapsed (mockup .status-bar). */}
      <div
        className="flex items-center gap-2 border-b border-orion-border bg-orion-bg-secondary text-[12px] text-orion-fg-muted"
        style={{ padding: "10px 18px" }}
        data-testid="run-status-bar"
      >
        <motion.span
          className={cn(
            "rounded-dot h-2 w-2 shrink-0",
            active
              ? "bg-orion-gold"
              : run.status === "failed"
                ? "bg-orion-error"
                : run.status === "completed"
                  ? "bg-orion-success"
                  : "bg-orion-fg-muted",
          )}
          aria-hidden
          animate={
            active && !reduce ? { opacity: [1, 0.4, 1] } : { opacity: 1 }
          }
          transition={
            active && !reduce
              ? { duration: 1.4, repeat: Infinity, ease: EASE.luxury }
              : { duration: 0 }
          }
        />
        <span className="min-w-0 flex-1 truncate">
          <strong className="font-semibold text-orion-fg">
            {statusWord(run.status)}
          </strong>
          {active ? " · in background" : ""}
        </span>
        <span className="shrink-0 text-orion-fg-subtle" data-testid="run-step-count">
          {stepCount} {stepCount === 1 ? "step" : "steps"}
          {elapsed ? ` · ${elapsed}` : ""}
        </span>
      </div>

      {/* Body: the reused ActivityStreamV3 (engine-agnostic render). */}
      <motion.div
        className="flex-1 overflow-auto px-4 py-3"
        data-testid="run-activity-body"
        initial={false}
        animate={{ opacity: 1 }}
        transition={reduce ? { duration: 0 } : { duration: DURATION.entrance }}
      >
        {items.length > 0 ? (
          <ActivityStreamV3 items={items} isStreaming={active} />
        ) : (
          <p className="text-xs text-orion-fg-subtle" data-testid="run-activity-idle">
            {active ? "Waiting for the first step…" : "No activity recorded."}
          </p>
        )}
      </motion.div>
    </section>
  );
}

export default RunActivityView;
