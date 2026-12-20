/**
 * ToolPanelView `background-tasks` case (Track C4) — the canvas
 * `background-tasks` tool-panel renders the run-rail + per-run activity
 * (replacing the C4 placeholder stub).
 *
 * Asserts (VAL-C4-1):
 *   - type="background-tasks" renders the BackgroundTasksPanel (not the
 *     "coming in C4" stub)
 *   - non-delivered types still render the typed placeholder stub
 */

import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom";

// The panel pulls runs from useBackgroundRuns (live broadcast accumulation).
// Stub it so the render is deterministic with no Tauri IPC.
vi.mock("@/components/canvas/background-tasks/useBackgroundRuns", async () => {
  const actual = await vi.importActual<
    typeof import("@/components/canvas/background-tasks/useBackgroundRuns")
  >("@/components/canvas/background-tasks/useBackgroundRuns");
  return {
    ...actual,
    useBackgroundRuns: () => ({ runs: [], activeConversationId: null }),
  };
});

// RunActivityView's data source — stubbed (empty run → not exercised here).
vi.mock("@/hooks/useDedupedMessages", () => ({
  useDedupedMessages: () => ({
    messages: [],
    loading: false,
    error: null,
    refresh: vi.fn(async () => undefined),
  }),
}));

import { ToolPanelView } from "@/components/canvas/ToolPanelView";

describe("ToolPanelView background-tasks case (Track C4)", () => {
  it('renders the BackgroundTasksPanel for type="background-tasks" (not the C4 stub)', () => {
    render(<ToolPanelView type="background-tasks" />);

    expect(screen.getByTestId("background-tasks-panel")).toBeInTheDocument();
    // The placeholder "coming in C4" stub is NOT present.
    expect(screen.queryByText(/coming in C4/i)).not.toBeInTheDocument();
    // The run-rail is part of the panel.
    expect(screen.getByTestId("run-rail")).toBeInTheDocument();
  });

  it("still renders the typed placeholder for non-delivered panel types", () => {
    render(<ToolPanelView type="terminal" />);
    expect(screen.getByText(/coming in C5/i)).toBeInTheDocument();
    expect(
      screen.queryByTestId("background-tasks-panel"),
    ).not.toBeInTheDocument();
  });
});
