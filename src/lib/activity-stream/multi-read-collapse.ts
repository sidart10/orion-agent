/**
 * Multi-Read Collapse Selector — IMPL-W2-08
 *
 * Pure data-transform that folds runs of ≥5 consecutive same-tool calls into a
 * single synthetic row with its children attached. Mixed-tool sequences stay
 * split (a Read×6 then a Grep×3 produces TWO separate collapsed rows — the
 * read run collapses, the grep run does not because it's below threshold).
 *
 * Tool identity is preserved: multiple tool types never merge. The synthetic
 * row carries the same shape as a ToolItem plus a `.children` array holding
 * the underlying rows for drill-in.
 *
 * Candidate tools (decision §6 of the plan): Read, Glob, Grep only. Bash and
 * all other tools pass through untouched.
 */

import type {
  ActivityItem,
  ToolItem,
  ToolStatus,
} from "@/components/chat/activity-types";

/** Tools eligible for collapse. */
const COLLAPSIBLE: ReadonlySet<string> = new Set(["Read", "Glob", "Grep"]);

/** Minimum run length that triggers a collapse. */
export const COLLAPSE_THRESHOLD = 5;

/**
 * Synthetic row emitted for a collapsed run. Shaped like a ToolItem so existing
 * renderers that key on `type === 'tool'` don't break, plus a `children` array
 * and `isCollapsedGroup: true` marker for the activity renderer to distinguish.
 */
export interface CollapsedToolGroupItem extends ToolItem {
  isCollapsedGroup: true;
  /** The tool name all children share (e.g. 'Read'). */
  toolName: string;
  /** The original rows, in order. */
  children: ToolItem[];
  /** Count of children (== children.length). */
  groupSize: number;
  /** Total server-reported elapsed seconds across children (when available). */
  totalElapsedSeconds?: number;
  /** True when at least one child errored. */
  hasErrors: boolean;
}

export type CollapsedActivityItem = ActivityItem | CollapsedToolGroupItem;

function isCollapsibleTool(item: ActivityItem): item is ToolItem {
  return item.type === "tool" && COLLAPSIBLE.has((item as ToolItem).name);
}

/** Aggregate status of a group — error > running > complete (precedence). */
function aggregateStatus(children: ToolItem[]): ToolStatus {
  if (children.some((c) => c.isError || c.status === "error")) return "error";
  if (children.some((c) => c.status === "running" || c.status === "pending"))
    return "running";
  if (children.some((c) => c.status === "cancelled")) return "cancelled";
  if (children.some((c) => c.status === "interrupted")) return "interrupted";
  return "complete";
}

function buildGroup(children: ToolItem[]): CollapsedToolGroupItem {
  const first = children[0];
  const last = children[children.length - 1];
  const toolName = first.name;
  const totalElapsed = children.reduce(
    (acc, c) => (c.elapsedSeconds != null ? acc + c.elapsedSeconds : acc),
    0,
  );
  const anyElapsed = children.some((c) => c.elapsedSeconds != null);
  const hasErrors = children.some((c) => c.isError || c.status === "error");
  return {
    id: `group_${toolName}_${first.id}`,
    type: "tool",
    timestamp: first.timestamp,
    name: toolName,
    toolName,
    status: aggregateStatus(children),
    isError: hasErrors,
    startedAt: first.startedAt ?? first.timestamp,
    completedAt: last.completedAt,
    elapsedSeconds: anyElapsed ? totalElapsed : undefined,
    totalElapsedSeconds: anyElapsed ? totalElapsed : undefined,
    hasErrors,
    isCollapsedGroup: true,
    children,
    groupSize: children.length,
  };
}

/**
 * Fold runs of ≥COLLAPSE_THRESHOLD consecutive same-name collapsible tool calls
 * into a single synthetic row. Runs below threshold and non-collapsible items
 * pass through unchanged, preserving their original position.
 */
export function collapseMultiReads(
  stream: ActivityItem[],
  options: { threshold?: number } = {},
): CollapsedActivityItem[] {
  const threshold = options.threshold ?? COLLAPSE_THRESHOLD;
  if (!stream || stream.length === 0) return [];

  const out: CollapsedActivityItem[] = [];
  let run: ToolItem[] = [];
  let runName: string | null = null;

  const flush = () => {
    if (run.length === 0) return;
    if (run.length >= threshold) {
      out.push(buildGroup(run));
    } else {
      out.push(...run);
    }
    run = [];
    runName = null;
  };

  for (const item of stream) {
    if (isCollapsibleTool(item)) {
      const tool = item as ToolItem;
      if (runName === null) {
        run.push(tool);
        runName = tool.name;
      } else if (tool.name === runName) {
        run.push(tool);
      } else {
        // Tool type changed mid-run — flush previous, start a new run
        flush();
        run = [tool];
        runName = tool.name;
      }
    } else {
      flush();
      out.push(item);
    }
  }
  flush();
  return out;
}
