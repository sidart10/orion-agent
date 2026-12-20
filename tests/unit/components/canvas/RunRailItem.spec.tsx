/**
 * RunRailItem (Track C5 review fix #5) — the run rail row must offer a manual
 * "pin to new canvas" affordance that calls `pinRunToNewCanvas(run.id)`, giving
 * the run its own numbered canvas.
 *
 * Asserts:
 *   - a muted pin control renders (never gold)
 *   - clicking it creates a NEW canvas seeded with the run (via the store)
 *   - the select button still drives onSelect (the pin does not hijack it)
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import { RunRailItem } from "@/components/canvas/background-tasks/RunRailItem";
import type { BackgroundRun } from "@/components/canvas/background-tasks/useBackgroundRuns";
import { useCanvasStore } from "@/stores/canvasStore";

function makeRun(overrides: Partial<BackgroundRun> = {}): BackgroundRun {
  return {
    id: "run_abc",
    taskId: "task_1",
    agentId: "agent_1",
    name: "Research run",
    provider: null,
    conversationId: "conv_1",
    status: "running",
    source: "manual",
    createdAt: null,
    startedAt: null,
    completedAt: null,
    ...overrides,
  } as BackgroundRun;
}

describe("RunRailItem pin-to-new-canvas affordance (Track C5 fix)", () => {
  beforeEach(() => {
    useCanvasStore.getState().reset();
  });

  it("RUNRAIL-PIN-001: renders a muted pin control (never gold)", () => {
    render(
      <RunRailItem
        run={makeRun()}
        isActive={false}
        isThisChat
        onSelect={vi.fn()}
      />,
    );
    const pin = screen.getByTestId("run-rail-pin");
    expect(pin).toBeInTheDocument();
    expect(pin).toHaveClass("text-orion-fg-muted");
    expect(pin.className).not.toContain("bg-orion-gold");
    expect(pin.className).not.toContain("text-orion-gold");
  });

  it("RUNRAIL-PIN-002: clicking the pin creates a NEW canvas seeded with the run", () => {
    render(
      <RunRailItem
        run={makeRun({ id: "run_pinme" })}
        isActive={false}
        isThisChat
        onSelect={vi.fn()}
      />,
    );

    expect(useCanvasStore.getState().canvases.length).toBeLessThanOrEqual(1);
    fireEvent.click(screen.getByTestId("run-rail-pin"));

    const state = useCanvasStore.getState();
    expect(state.isCanvasOpen).toBe(true);
    // The active canvas holds the background-tasks panel pinned to this run.
    const pinnedTab = state.openTabs.find(
      (t) => t.kind === "tool-panel" && t.toolPanelType === "background-tasks",
    );
    expect(pinnedTab).toBeDefined();
    expect(pinnedTab?.pinnedRunId).toBe("run_pinme");
  });

  it("RUNRAIL-PIN-003: clicking the pin does NOT trigger onSelect", () => {
    const onSelect = vi.fn();
    render(
      <RunRailItem
        run={makeRun()}
        isActive={false}
        isThisChat
        onSelect={onSelect}
      />,
    );
    fireEvent.click(screen.getByTestId("run-rail-pin"));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("RUNRAIL-PIN-004: the row select button still drives onSelect", () => {
    const onSelect = vi.fn();
    render(
      <RunRailItem
        run={makeRun({ id: "run_select" })}
        isActive={false}
        isThisChat
        onSelect={onSelect}
      />,
    );
    // The select control is the run name button (not the pin).
    fireEvent.click(screen.getByText("Research run"));
    expect(onSelect).toHaveBeenCalledWith("run_select");
  });
});
