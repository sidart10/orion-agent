/**
 * BackgroundTasksPanel — Track C4 (2026-06-01). The canvas `background-tasks`
 * tool-panel body: a
 * left run-rail + a right run-activity view, scoped to ONE selected run.
 *
 * Composition:
 *   useBackgroundRuns()  → the rail's run list (live event accumulation, R6a)
 *   RunRail              → left list (select a run)
 *   RunActivityView      → right pane (useDedupedMessages + adapter + ActivityStreamV3)
 *
 * The panel owns `selectedRunId`. It SEEDS the selection from the active
 * tool-panel tab's `pinnedRunId` (the per-run-canvas seam — a run pinned to its
 * own numbered canvas opens with that run pre-selected). When no run is pinned
 * it defaults to the first (newest) run in the rail.
 *
 * READ-ONLY (ai-with-you-gate): this panel SHOWS run activity + provenance. The
 * approval seam lives in the C3 DiffApprovalPanel (`diff` tool-panel) — staged
 * vault writes route through the global `pendingWrites` queue, never here.
 *
 * STYLE: orion-* tokens only, 0 radius (orion-design-tokens / -component-standards).
 */

"use client";

import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/stores/canvasStore";
import { RunRail } from "./RunRail";
import { RunActivityView } from "./RunActivityView";
import { useBackgroundRuns } from "./useBackgroundRuns";

export interface BackgroundTasksPanelProps {
  className?: string;
}

export function BackgroundTasksPanel({
  className,
}: BackgroundTasksPanelProps): React.JSX.Element {
  const { runs, activeConversationId } = useBackgroundRuns();

  // The active tool-panel tab's pinned run (the per-run-canvas seam). Read off
  // the active tab so a canvas created via `pinRunToNewCanvas` opens on its run.
  const pinnedRunId = useCanvasStore((s) => {
    const active = s.openTabs.find((t) => t.id === s.activeTabId);
    return active?.kind === "tool-panel" &&
      active.toolPanelType === "background-tasks"
      ? (active.pinnedRunId ?? null)
      : null;
  });

  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    pinnedRunId,
  );

  // Seed / re-seed the selection from the pinned run when it changes (e.g. the
  // tab is re-opened pinned to a different run).
  useEffect(() => {
    if (pinnedRunId) setSelectedRunId(pinnedRunId);
  }, [pinnedRunId]);

  // Keep the selection valid: if nothing selected (or the selected run is gone),
  // fall back to the pinned run, then the first (newest) run.
  useEffect(() => {
    if (runs.length === 0) return;
    const stillPresent = runs.some((r) => r.id === selectedRunId);
    if (!stillPresent) {
      setSelectedRunId(
        runs.find((r) => r.id === pinnedRunId)?.id ?? runs[0].id,
      );
    }
  }, [runs, selectedRunId, pinnedRunId]);

  const selectedRun = useMemo(
    () => runs.find((r) => r.id === selectedRunId) ?? null,
    [runs, selectedRunId],
  );

  return (
    <div
      className={cn(
        "grid h-full grid-cols-[184px_1fr] overflow-hidden",
        className,
      )}
      data-testid="background-tasks-panel"
    >
      <RunRail
        runs={runs}
        selectedRunId={selectedRun?.id ?? null}
        activeConversationId={activeConversationId}
        onSelect={setSelectedRunId}
      />
      <RunActivityView run={selectedRun} />
    </div>
  );
}

export default BackgroundTasksPanel;
