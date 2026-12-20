/**
 * RunRail — Track C4 (2026-06-01). The left rail of the Background-tasks canvas
 * panel (mockup `.task-rail`): a header ("Tasks" + count) and the list of
 * background runs. Selecting a run loads its activity in the right pane.
 *
 * The rail is GLOBAL (an aggregate of runs across sessions, not per-canvas) —
 * each row's meta marks whether the run belongs to the active chat. Per
 * `docs/design/reference/ai-with-you-gate.md` this is a read-only supervision
 * surface; it carries no write actions.
 *
 * STYLE: orion-* tokens only, 0 radius. Motion via motion/react + the
 * useReducedMotion gate (AnimatePresence for row enter/exit).
 */

"use client";

import { AnimatePresence } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { RunRailItem } from "./RunRailItem";
import type { BackgroundRun } from "./useBackgroundRuns";

export interface RunRailProps {
  runs: BackgroundRun[];
  selectedRunId: string | null;
  activeConversationId: string | null;
  onSelect: (runId: string) => void;
  className?: string;
}

export function RunRail({
  runs,
  selectedRunId,
  activeConversationId,
  onSelect,
  className,
}: RunRailProps): React.JSX.Element {
  return (
    <aside
      className={cn(
        "flex flex-col overflow-hidden border-r border-orion-border bg-orion-bg-secondary",
        className,
      )}
      data-testid="run-rail"
    >
      <div className="flex h-[30px] items-center justify-between px-2">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-orion-fg-faint small-caps">
          Tasks
        </span>
        <span className="text-[10px] text-orion-fg-faint" data-testid="run-rail-count">
          {runs.length}
        </span>
      </div>
      <div className="flex-1 overflow-auto p-1">
        {runs.length === 0 ? (
          <p
            className="px-2 py-3 text-[11px] text-orion-fg-subtle"
            data-testid="run-rail-empty"
          >
            No background tasks yet.
          </p>
        ) : (
          <AnimatePresence initial={false}>
            {runs.map((run) => (
              <RunRailItem
                key={run.id}
                run={run}
                isActive={run.id === selectedRunId}
                isThisChat={
                  activeConversationId != null &&
                  run.conversationId === activeConversationId
                }
                onSelect={onSelect}
              />
            ))}
          </AnimatePresence>
        )}
      </div>
    </aside>
  );
}

export default RunRail;
