/**
 * RunActivityView tests — Track C4 (VAL-C4-1, the render-side payoff).
 *
 * Renders the per-run activity view for a Pi background run AND a Claude
 * background run that performed the SAME work, and asserts the rendered tool /
 * thinking rows under [data-testid="activity-stream-v3"] are structurally
 * identical. The ONLY difference between the two is the provenance chip label
 * ("PI" vs "CLAUDE"). This is the render-snapshot half of "a Pi and a Claude
 * run render identically" (the pure-data half lives in
 * taskRunActivityAdapter.spec.ts).
 */

import { render, screen, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import "@testing-library/jest-dom";

import type { DedupedMessage } from "@/hooks/useDedupedMessages";
import type { BackgroundRun } from "@/components/canvas/background-tasks/useBackgroundRuns";
import { TASK_RUN_MESSAGE_TYPES } from "@/components/canvas/background-tasks/taskRunActivityAdapter";

// ── Mock the run-scoped message source ──────────────────────────────────────
//
// RunActivityView calls useDedupedMessages(runId). We feed it a fixed message
// stream per runId so the test is deterministic (no Tauri IPC).

const messagesByRun = new Map<string, DedupedMessage[]>();

vi.mock("@/hooks/useDedupedMessages", () => ({
  useDedupedMessages: (runId: string | null) => ({
    messages: runId ? (messagesByRun.get(runId) ?? []) : [],
    loading: false,
    error: null,
    refresh: vi.fn(async () => undefined),
  }),
}));

import { RunActivityView } from "@/components/canvas/background-tasks/RunActivityView";

// ── Shared fixture ──────────────────────────────────────────────────────────

function buildMessages(runId: string): DedupedMessage[] {
  const at = (ms: number) => new Date(1_700_000_000_000 + ms).toISOString();
  return [
    {
      id: `${runId}:1`,
      taskRunId: runId,
      seq: 1,
      type: TASK_RUN_MESSAGE_TYPES.THINKING,
      tool: null,
      inputJson: null,
      outputJson: null,
      content: "Planning",
      isError: false,
      createdAt: at(0),
    },
    {
      id: `${runId}:2`,
      taskRunId: runId,
      seq: 2,
      type: TASK_RUN_MESSAGE_TYPES.TOOL_USE,
      tool: "Read",
      inputJson: JSON.stringify({ path: "README.md" }),
      outputJson: null,
      content: null,
      isError: false,
      createdAt: at(100),
    },
    {
      id: `${runId}:3`,
      taskRunId: runId,
      seq: 3,
      type: TASK_RUN_MESSAGE_TYPES.TOOL_RESULT,
      tool: "Read",
      inputJson: null,
      outputJson: JSON.stringify({ bytes: 10 }),
      content: null,
      isError: false,
      createdAt: at(600),
    },
    {
      id: `${runId}:4`,
      taskRunId: runId,
      seq: 4,
      type: TASK_RUN_MESSAGE_TYPES.TOOL_USE,
      tool: "Write",
      inputJson: JSON.stringify({ path: "out.html" }),
      outputJson: null,
      content: null,
      isError: false,
      createdAt: at(700),
    },
    {
      id: `${runId}:5`,
      taskRunId: runId,
      seq: 5,
      type: TASK_RUN_MESSAGE_TYPES.TOOL_RESULT,
      tool: "Write",
      inputJson: null,
      outputJson: JSON.stringify({ ok: true }),
      content: null,
      isError: false,
      createdAt: at(1200),
    },
  ];
}

function makeRun(
  id: string,
  provider: string,
  name: string,
): BackgroundRun {
  return {
    id,
    taskId: "task-1",
    agentId: "agent-1",
    name,
    provider,
    conversationId: "conv-1",
    status: "running",
    source: "manual",
    createdAt: new Date(1_700_000_000_000).toISOString(),
    startedAt: new Date(1_700_000_000_000).toISOString(),
    completedAt: null,
  };
}

/** Read the rendered tool/thinking rows into a structural shape for comparison. */
function renderedRows(container: HTMLElement): Array<{
  kind: "tool" | "thinking";
  text: string;
}> {
  const stream = within(container).getByTestId("activity-stream-v3");
  const rows: Array<{ kind: "tool" | "thinking"; text: string }> = [];
  for (const el of stream.querySelectorAll(
    '[data-testid="tool-item-v3"], [data-testid="thinking-item-v3"]',
  )) {
    const kind =
      el.getAttribute("data-testid") === "tool-item-v3" ? "tool" : "thinking";
    rows.push({ kind, text: (el.textContent ?? "").replace(/\s+/g, " ").trim() });
  }
  return rows;
}

beforeEach(() => {
  messagesByRun.clear();
});

describe("RunActivityView (Track C4)", () => {
  it("empty state when no run is selected", () => {
    render(<RunActivityView run={null} />);
    const view = screen.getByTestId("run-activity-view");
    expect(view).toHaveAttribute("data-empty", "true");
  });

  it("renders the provenance chip + status bar + activity body for a run", () => {
    messagesByRun.set("pi-run", buildMessages("pi-run"));
    render(<RunActivityView run={makeRun("pi-run", "pi", "HTML polish")} />);

    expect(screen.getByTestId("run-provenance-chip")).toHaveTextContent("Pi");
    expect(screen.getByTestId("run-status-bar")).toHaveTextContent("Running");
    // 2 tool rows (Read, Write).
    expect(screen.getByTestId("run-step-count")).toHaveTextContent("2 steps");
    expect(screen.getByTestId("activity-stream-v3")).toBeInTheDocument();
  });

  it("ENGINE-AGNOSTIC PROOF: a Pi run and a Claude run render identical rows (VAL-C4-1)", () => {
    messagesByRun.set("pi-run", buildMessages("pi-run"));
    messagesByRun.set("claude-run", buildMessages("claude-run"));

    const { container: piContainer, unmount } = render(
      <RunActivityView run={makeRun("pi-run", "pi", "HTML polish")} />,
    );
    const piRows = renderedRows(piContainer);
    const piChip = within(piContainer)
      .getByTestId("run-provenance-chip")
      .getAttribute("data-provider");
    unmount();

    const { container: claudeContainer } = render(
      <RunActivityView run={makeRun("claude-run", "claude_sdk", "HTML polish")} />,
    );
    const claudeRows = renderedRows(claudeContainer);
    const claudeChip = within(claudeContainer)
      .getByTestId("run-provenance-chip")
      .getAttribute("data-provider");

    // The rendered activity rows are byte-identical — engine-independent.
    expect(piRows.length).toBeGreaterThan(0);
    expect(piRows).toEqual(claudeRows);

    // The ONLY engine-observable difference is the provenance chip label.
    expect(piChip).toBe("Pi");
    expect(claudeChip).toBe("Claude");
    expect(piChip).not.toBe(claudeChip);
  });

  it("defaults the chip to Agent for an unknown provider (R7 — never blocks render)", () => {
    messagesByRun.set("x", buildMessages("x"));
    render(<RunActivityView run={makeRun("x", "", "Mystery run")} />);
    expect(screen.getByTestId("run-provenance-chip")).toHaveTextContent("Agent");
  });
});
