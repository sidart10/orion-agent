/**
 * RunRailItem — Track C4 (2026-06-01). One row in the Background-tasks run rail
 * (mockup `.run`). A status dot + run name + a meta line ("this chat · running"
 * / "waiting approval" / "done 12m ago"). Selecting it loads the run's activity
 * in the right pane.
 *
 * STYLE: orion-* tokens only, 0 radius, gold ONLY for the live dot + active
 * row tint. Motion via motion/react with the useReducedMotion gate.
 */

"use client";

import { Maximize2 } from "lucide-react";
import { motion, useReducedMotion, DURATION, EASE } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/stores/canvasStore";
import { isRunActive, type BackgroundRun } from "./useBackgroundRuns";

/** Relative "Xm ago" / "Xh ago" from an ISO timestamp (compact). */
function relativeAgo(iso: string | null): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

/** The meta sub-line under the run name. */
function metaLine(run: BackgroundRun, isThisChat: boolean): string {
  const scope = isThisChat ? "this chat" : "another session";
  switch (run.status) {
    case "completed":
      return `done ${relativeAgo(run.completedAt)}`;
    case "failed":
      return `failed ${relativeAgo(run.completedAt)}`;
    case "cancelled":
      return `cancelled ${relativeAgo(run.completedAt)}`;
    case "queued":
      return `${scope} · queued`;
    case "dispatched":
    case "running":
      return `${scope} · running`;
    default:
      return scope;
  }
}

export interface RunRailItemProps {
  run: BackgroundRun;
  isActive: boolean;
  isThisChat: boolean;
  onSelect: (runId: string) => void;
}

export function RunRailItem({
  run,
  isActive,
  isThisChat,
  onSelect,
}: RunRailItemProps): React.JSX.Element {
  const reduce = useReducedMotion();
  const live = isRunActive(run.status);

  // Pin-to-new-canvas — the manual rail-side seam (gives the run its own
  // numbered canvas). Read the store action directly (same pattern as
  // BackgroundTasksPanel), so the rail/panel props stay select-only.
  const handlePin = () => {
    useCanvasStore.getState().pinRunToNewCanvas(run.id);
  };

  return (
    <motion.div
      layout={!reduce}
      initial={reduce ? false : { opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4 }}
      transition={
        reduce
          ? { duration: 0 }
          : { duration: DURATION.entrance, ease: EASE.luxury }
      }
      className={cn(
        "group relative w-full transition-colors",
        isActive ? "bg-orion-gold/[0.12]" : "hover:bg-orion-gold/[0.04]",
      )}
      data-testid="run-rail-item"
      data-run-id={run.id}
      data-active={isActive ? "true" : undefined}
      data-status={run.status}
    >
      <button
        type="button"
        onClick={() => onSelect(run.id)}
        // Right padding leaves room for the pin control so it never overlaps
        // the meta line.
        className="block w-full px-2 py-2 pr-7 text-left"
        aria-current={isActive ? "true" : undefined}
      >
        <span className="flex items-center gap-1.5">
          <span
            className={cn(
              "rounded-dot h-1.5 w-1.5 shrink-0",
              live
                ? "bg-orion-gold shadow-[0_0_0_2px_rgba(212,175,55,0.18)]"
                : run.status === "completed"
                  ? "bg-orion-success"
                  : run.status === "failed"
                    ? "bg-orion-error"
                    : "bg-orion-fg-muted",
            )}
            data-testid="run-rail-dot"
            aria-hidden
          />
          <span className="truncate text-[11px] font-medium text-orion-fg">
            {run.name}
          </span>
        </span>
        <span className="block pl-3 text-[10px] text-orion-fg-subtle">
          {metaLine(run, isThisChat)}
        </span>
      </button>

      {/* Pin to new canvas — a MUTED control (never gold). Appears on hover /
          focus; gives this run its own numbered canvas. */}
      <button
        type="button"
        onClick={handlePin}
        aria-label={`Pin ${run.name} to a new canvas`}
        title="Pin to new canvas"
        data-testid="run-rail-pin"
        className={cn(
          "absolute right-1 top-1.5 flex items-center justify-center p-1",
          "text-orion-fg-muted transition-opacity hover:text-orion-fg",
          "opacity-0 focus:opacity-100 group-hover:opacity-100",
          "focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-1",
        )}
      >
        <Maximize2 className="h-3 w-3" aria-hidden />
      </button>
    </motion.div>
  );
}

export default RunRailItem;
