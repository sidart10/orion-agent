// @ts-nocheck — Dormant alongside its source (see WFS-ui-revert-2026-04-23, AGENTS.md (Repo workflow)). Source already has @ts-nocheck.
/**
 * TaskCard — 4 Visual State Variants (Plan B5)
 *
 * Tests define expected behavior for:
 * 1. todo variant: priority dot, title, project badge, due date
 * 2. doing variant: gold progress bar at bottom
 * 3. done variant: strikethrough title, "Completed Xh ago"
 * 4. blocked variant: red blocker text
 * 5. Priority dot uses Orion design tokens
 * 6. Click calls onSelect with task object
 * 7. isExecuting prop shows visual feedback
 * 8. @dnd-kit sortable integration (ref, drag styles)
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import React from "react";

// ─── Mocks ──────────────────────────────────────────────────────────────────

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: { role: "button", tabIndex: 0 },
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: null,
    isDragging: false,
  }),
}));

vi.mock("@dnd-kit/utilities", () => ({
  CSS: {
    Transform: {
      toString: (t: unknown) => (t ? "transform-value" : undefined),
    },
  },
}));

// ─── Test Data Factory ──────────────────────────────────────────────────────

import type { TaskStatus } from "@/lib/para/task-constants";

function makeTask(overrides: Record<string, unknown> = {}) {
  return {
    id: (overrides.id as string) ?? "task_1",
    title: (overrides.title as string) ?? "Test Task",
    status: ((overrides.status as string) ?? "todo") as TaskStatus,
    priority: (overrides.priority as number) ?? 3,
    dueDate: (overrides.dueDate as string | null) ?? null,
    doDate: null,
    assignee: null,
    blockedBy: (overrides.blockedBy as string | null) ?? null,
    isArchived: 0,
    projectName: (overrides.projectName as string | null) ?? null,
    projectId: null,
    areaId: null,
    parentId: null,
    url: null,
    notes: null,
    tags: null,
    sourcePath: "/mock/tasks.yaml",
    entity_seq: null,
    createdBy: null,
    createdAt: "2026-03-01T00:00:00Z",
    updatedAt: "2026-03-01T00:00:00Z",
    completedAt: (overrides.completedAt as string | null) ?? null,
    completedBy: null,
    estimateMinutes: null,
    recurrence: null,
    sortOrder: null,
    activity: null,
    sessionId: null,
    boundSolutionId: null,
    // Multica backend port (migration 0045) — polymorphic task columns
    seq: null,
    assigneeType: null,
    assigneeId: null,
    identifier: null,
    position: null,
  };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("TaskCard", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  // ── 1. Todo variant ─────────────────────────────────────────────────────

  describe("todo variant", () => {
    it("should render the task title", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({ title: "Write unit tests" });
      render(<TaskCard task={task} />);

      expect(screen.getByText("Write unit tests")).toBeInTheDocument();
    });

    it("should render the priority dot", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({ priority: 2 });
      render(<TaskCard task={task} />);

      const dot = screen.getByTestId("priority-dot");
      expect(dot).toBeInTheDocument();
    });

    it("should render project badge when projectName is present", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({ projectName: "Orion Butler" });
      render(<TaskCard task={task} />);

      expect(screen.getByText("Orion Butler")).toBeInTheDocument();
    });

    it("should show Inbox when projectName is null", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({ projectName: null });
      render(<TaskCard task={task} />);

      const badge = screen.getByTestId("project-badge");
      expect(badge.textContent).toBe("Inbox");
    });

    it("should render due date when present", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const tomorrow = new Date(Date.now() + 86400000)
        .toISOString()
        .slice(0, 10);
      const task = makeTask({ dueDate: tomorrow });
      render(<TaskCard task={task} />);

      const dueEl = screen.getByTestId("due-date");
      expect(dueEl).toBeInTheDocument();
    });
  });

  // ── 2. Doing variant ──────────────────────────────────────────────────

  describe("doing variant", () => {
    it("should not render progress bar (removed in design refresh)", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({ status: "in_progress" });
      render(<TaskCard task={task} />);

      expect(screen.queryByTestId("progress-bar")).toBeNull();
    });

    it("should still render priority dot and title", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({ status: "in_progress", title: "In progress task" });
      render(<TaskCard task={task} />);

      expect(screen.getByText("In progress task")).toBeInTheDocument();
      expect(screen.getByTestId("priority-dot")).toBeInTheDocument();
    });
  });

  // ── 3. Done variant ───────────────────────────────────────────────────

  describe("done variant", () => {
    it("should render strikethrough title in muted text", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({
        status: "done",
        title: "Completed task",
        completedAt: new Date(Date.now() - 3600000).toISOString(),
      });
      render(<TaskCard task={task} />);

      const titleEl = screen.getByText("Completed task");
      expect(titleEl.className).toContain("line-through");
      expect(titleEl.className).toContain("text-orion-fg-muted");
    });

    it('should show "Completed Xh ago" for recent completions', async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const threeHoursAgo = new Date(Date.now() - 3 * 3600000).toISOString();
      const task = makeTask({
        status: "done",
        completedAt: threeHoursAgo,
      });
      render(<TaskCard task={task} />);

      expect(screen.getByText("3h ago")).toBeInTheDocument();
    });

    it('should show "Completed just now" for very recent completions', async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({
        status: "done",
        completedAt: new Date().toISOString(),
      });
      render(<TaskCard task={task} />);

      expect(screen.getByText("just now")).toBeInTheDocument();
    });

    it('should show "Completed Xd ago" for older completions', async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const twoDaysAgo = new Date(Date.now() - 48 * 3600000).toISOString();
      const task = makeTask({
        status: "done",
        completedAt: twoDaysAgo,
      });
      render(<TaskCard task={task} />);

      expect(screen.getByText("2d ago")).toBeInTheDocument();
    });

    it("should not render priority dot for done tasks", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({
        status: "done",
        completedAt: new Date().toISOString(),
      });
      render(<TaskCard task={task} />);

      expect(screen.queryByTestId("priority-dot")).not.toBeInTheDocument();
    });

    it("should apply opacity-50 to stale done task (completed > 3 days ago)", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const fourDaysAgo = new Date(
        Date.now() - 4 * 24 * 60 * 60 * 1000,
      ).toISOString();
      const task = makeTask({
        status: "done",
        completedAt: fourDaysAgo,
      });
      render(<TaskCard task={task} />);

      const card = screen.getByTestId("task-card");
      expect(card.className).toContain("opacity-50");
    });

    it("should NOT apply opacity-50 to fresh done task (completed < 3 days ago)", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const oneHourAgo = new Date(Date.now() - 3600000).toISOString();
      const task = makeTask({
        status: "done",
        completedAt: oneHourAgo,
      });
      render(<TaskCard task={task} />);

      const card = screen.getByTestId("task-card");
      // The only opacity-50 source for a non-dragging, non-stale card should be absent
      // Note: isDragging is mocked false, so opacity-50 should NOT be present
      expect(card.className).not.toContain("opacity-50");
    });
  });

  // ── 4. Blocked variant ────────────────────────────────────────────────

  describe("blocked variant", () => {
    it("should render red blocker text", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({
        status: "blocked",
        blockedBy: "Waiting on API access",
      });
      render(<TaskCard task={task} />);

      const blockerEl = screen.getByText("Waiting on API access");
      expect(blockerEl.className).toContain("text-orion-error");
    });

    it("should render fallback blocker text when blockedBy is null", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({
        status: "blocked",
        blockedBy: null,
      });
      render(<TaskCard task={task} />);

      const blockerEl = screen.getByTestId("blocker-text");
      expect(blockerEl).toBeInTheDocument();
      expect(blockerEl.textContent).toBe("Blocked");
    });

    it("should still render priority dot and title", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({
        status: "blocked",
        title: "Blocked task",
        blockedBy: "Dependency",
      });
      render(<TaskCard task={task} />);

      expect(screen.getByText("Blocked task")).toBeInTheDocument();
      expect(screen.getByTestId("priority-dot")).toBeInTheDocument();
    });
  });

  // ── 5. Priority dot Orion tokens ──────────────────────────────────────

  describe("priority dot colors", () => {
    it.each([
      { priority: 1, expectedClass: "bg-orion-error" },
      { priority: 2, expectedClass: "bg-orion-warning" },
      { priority: 3, expectedClass: "bg-orion-gold" },
      { priority: 4, expectedClass: "bg-orion-info" },
      { priority: 5, expectedClass: "bg-orion-fg-muted" },
    ] as const)(
      "should use $expectedClass for priority $priority",
      async ({ priority, expectedClass }) => {
        const { TaskCard } =
          await import("@/components/command-center/TaskCard");
        const task = makeTask({ priority });
        render(<TaskCard task={task} />);

        const dot = screen.getByTestId("priority-dot");
        expect(dot.className).toContain(expectedClass);
      },
    );
  });

  // ── 6. Click handler ──────────────────────────────────────────────────

  describe("click handling", () => {
    it("should call onSelect with task when clicked", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask({ title: "Clickable task" });
      const onSelect = vi.fn();
      render(<TaskCard task={task} onSelect={onSelect} />);

      const card = screen.getByTestId("task-card");
      fireEvent.click(card);

      expect(onSelect).toHaveBeenCalledOnce();
      expect(onSelect).toHaveBeenCalledWith(task);
    });

    it("should not error when onSelect is not provided", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask();
      render(<TaskCard task={task} />);

      const card = screen.getByTestId("task-card");
      expect(() => fireEvent.click(card)).not.toThrow();
    });
  });

  // ── 7. isExecuting prop ───────────────────────────────────────────────

  describe("isExecuting state", () => {
    it("should show visual feedback when isExecuting is true", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask();
      render(<TaskCard task={task} isExecuting />);

      const card = screen.getByTestId("task-card");
      expect(card.className).toContain("animate-pulse");
    });

    it("should not show executing feedback by default", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask();
      render(<TaskCard task={task} />);

      const card = screen.getByTestId("task-card");
      expect(card.className).not.toContain("animate-pulse");
    });
  });

  // ── 8. Card chrome ────────────────────────────────────────────────────

  describe("card chrome", () => {
    it("should have correct border and background classes", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask();
      render(<TaskCard task={task} />);

      const card = screen.getByTestId("task-card");
      expect(card.className).toContain("border");
      expect(card.className).toContain("border-orion-border");
      expect(card.className).toContain("bg-orion-surface");
    });

    it("should have p-3 padding", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask();
      render(<TaskCard task={task} />);

      const card = screen.getByTestId("task-card");
      expect(card.className).toContain("px-4");
      expect(card.className).toContain("py-3");
    });
  });

  // ── 9. dnd-kit sortable integration ───────────────────────────────────

  describe("dnd-kit sortable", () => {
    it("should apply sortable attributes to the card", async () => {
      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask();
      render(<TaskCard task={task} />);

      const card = screen.getByTestId("task-card");
      expect(card).toHaveAttribute("role", "button");
    });

    it("should apply isDragging opacity", async () => {
      // Re-mock with isDragging=true
      const sortableMod = await import("@dnd-kit/sortable");
      vi.spyOn(sortableMod, "useSortable").mockReturnValue({
        attributes: { role: "button", tabIndex: 0 },
        listeners: {},
        setNodeRef: vi.fn(),
        transform: null,
        transition: null,
        isDragging: true,
      } as unknown as ReturnType<typeof sortableMod.useSortable>);

      const { TaskCard } = await import("@/components/command-center/TaskCard");
      const task = makeTask();
      render(<TaskCard task={task} />);

      const card = screen.getByTestId("task-card");
      expect(card.className).toContain("opacity-50");
    });
  });
});
