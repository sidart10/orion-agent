/**
 * KanbanBoard — 5-Column DnD Kanban Board (Plan B4 → Phase 1 Kanban Reactivity)
 *
 * Tests cover:
 * 1. Renders 5 columns with correct headers (Todo, Queued, In Progress, Done, Blocked)
 * 2. Tasks grouped into correct columns by status (1:1 status→column)
 * 3. Empty columns show "No tasks" placeholder
 * 4. Execute-on-drag: todo/queued→in_progress calls onExecuteTask(task), NOT updateTask
 * 5. Simple drag: todo→done calls updateTask(taskId, { status: 'done' })
 * 6. Blocked guard: drag blocked-by task to in_progress → toast + revert
 * 7. InlineTaskForm rendered in todo column
 * 8. onDragEnd optimistic update + same-column no-op guard
 * 9. Drop-on-task-ID resolves to the target column
 */

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  render,
  screen,
  cleanup,
  within,
  act,
  fireEvent,
} from "@testing-library/react";
import React from "react";
import type { ActiveTaskWithProject } from "@/lib/para/queries/tasks";

// ─── Mocks ──────────────────────────────────────────────────────────────────

// Capture DnD callbacks for direct invocation in tests
let capturedOnDragStart: ((event: any) => void) | null = null;
let capturedOnDragEnd: ((event: any) => void) | null = null;

vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children, onDragStart, onDragEnd }: any) => {
    capturedOnDragStart = onDragStart;
    capturedOnDragEnd = onDragEnd;
    return <div data-testid="dnd-context">{children}</div>;
  },
  DragOverlay: ({ children }: any) =>
    children ? <div data-testid="drag-overlay">{children}</div> : null,
  closestCorners: vi.fn(),
  useSensors: () => [],
  useSensor: vi.fn(),
  PointerSensor: vi.fn(),
  KeyboardSensor: vi.fn(),
  useDroppable: ({ id }: any) => ({
    setNodeRef: vi.fn(),
    isOver: false,
  }),
}));

vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: ({ children }: any) => (
    <div data-testid="sortable-context">{children}</div>
  ),
  verticalListSortingStrategy: {},
  sortableKeyboardCoordinates: vi.fn(),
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

const mockUpdateTask = vi.fn().mockResolvedValue({});
const mockArchiveCompletedTasks = vi
  .fn()
  .mockResolvedValue({ archived: 0, failed: 0 });
vi.mock("@/lib/ipc/task-commands", () => ({
  updateTask: (...args: unknown[]) => mockUpdateTask(...args),
  createTaskInline: vi.fn().mockResolvedValue({}),
  archiveCompletedTasks: (...args: unknown[]) =>
    mockArchiveCompletedTasks(...args),
}));

vi.mock("@/lib/path-service", () => ({
  isPathServiceReady: vi.fn(() => true),
  getOrionRoot: () => "/mock/orion",
}));

const mockToastWarning = vi.fn();
const mockToastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    warning: (...args: unknown[]) => mockToastWarning(...args),
    error: (...args: unknown[]) => mockToastError(...args),
    success: vi.fn(),
  },
}));

// ─── Test Data Factory ──────────────────────────────────────────────────────

function makeTask(
  overrides: Record<string, unknown> = {},
): ActiveTaskWithProject {
  return {
    id: (overrides.id as string) ?? "task_1",
    title: (overrides.title as string) ?? "Test Task",
    status: ((overrides.status as string) ??
      "todo") as ActiveTaskWithProject["status"],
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
    activity: (overrides.activity as string | null) ?? null,
    sessionId: null,
    boundSolutionId: null,
    // Multica backend port (migration 0045) — polymorphic task columns
    seq: null,
    assigneeType: null,
    assigneeId: null,
    identifier: null,
  };
}

function makeProjects(overrides: Array<Record<string, unknown>> = []) {
  return overrides.map((o, i) => ({
    id: (o.id as string) ?? `proj_${i}`,
    name: (o.name as string) ?? `Project ${i}`,
    path: (o.path as string) ?? `/mock/orion/Projects/project-${i}`,
    status: ((o.status as string) ?? "active") as
      | "active"
      | "paused"
      | "completed"
      | "cancelled"
      | "archived",
    priority: ((o.priority as string) ?? "medium") as "high" | "medium" | "low",
    deadline: null as string | null,
    areaId: null as string | null,
    metadata: null as string | null,
    createdAt: "2026-03-01T00:00:00Z",
    updatedAt: "2026-03-01T00:00:00Z",
    heartbeatCadence: null as
      | "daily"
      | "weekly"
      | "monthly"
      | "quarterly"
      | null,
    description: null as string | null,
    tags: null as string | null,
    owner: null as string | null,
    goal: null as string | null,
    startDate: null as string | null,
    estimatedCompletion: null as string | null,
    progress: null as number | null,
    fileMtime: null as number | null,
    syncedAt: null as string | null,
    externalPath: null as string | null,
    externalType: null as "local" | "gdrive" | "dropbox" | "github" | null,
    kind: null as
      | "software"
      | "writing"
      | "business"
      | "learning"
      | "creative"
      | "event"
      | "research"
      | "general"
      | null,
  }));
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("KanbanBoard", () => {
  beforeEach(() => {
    capturedOnDragStart = null;
    // capturedOnDragOver removed — handleDragOver was deleted to fix state-poisoning bug
    capturedOnDragEnd = null;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  // ── 1. Column rendering ─────────────────────────────────────────────────

  describe("column rendering", () => {
    it("should render 5 column headers: Todo, Queued, In Progress, Done, Blocked", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      render(
        <KanbanBoard
          tasks={[]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      expect(screen.getByText("Todo")).toBeDefined();
      expect(screen.getByText("Queued")).toBeDefined();
      expect(screen.getByText("In Progress")).toBeDefined();
      expect(screen.getByText("Done")).toBeDefined();
      expect(screen.getByText("Blocked")).toBeDefined();
    });

    it("should show count badge for each column", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const tasks = [
        makeTask({ id: "t1", status: "todo" }),
        makeTask({ id: "t2", status: "todo" }),
        makeTask({ id: "t3", status: "in_progress" }),
        makeTask({
          id: "t4",
          status: "done",
          completedAt: new Date().toISOString(),
        }),
      ];
      render(
        <KanbanBoard
          tasks={tasks}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      // Each column header should show the task count
      // todo: 2, queued: 0, in_progress: 1, done: 1, blocked: 0
      const todoColumn = screen.getByTestId("column-todo");
      const queuedColumn = screen.getByTestId("column-queued");
      const inProgressColumn = screen.getByTestId("column-in_progress");
      const doneColumn = screen.getByTestId("column-done");
      const blockedColumn = screen.getByTestId("column-blocked");

      expect(within(todoColumn).getByText("2 tasks")).toBeDefined();
      expect(within(queuedColumn).getByText("0 tasks")).toBeDefined();
      expect(within(inProgressColumn).getByText("1 task")).toBeDefined();
      expect(within(doneColumn).getByText("1 task")).toBeDefined();
      expect(within(blockedColumn).getByText("0 tasks")).toBeDefined();
    });
  });

  // ── 2. Task grouping ───────────────────────────────────────────────────

  describe("task grouping", () => {
    it("should render tasks in their correct columns", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const tasks = [
        makeTask({ id: "t1", title: "Todo Item", status: "todo" }),
        makeTask({ id: "t2", title: "Queued Item", status: "queued" }),
        makeTask({
          id: "t3",
          title: "In Progress Item",
          status: "in_progress",
        }),
        makeTask({
          id: "t4",
          title: "Done Item",
          status: "done",
          completedAt: new Date().toISOString(),
        }),
        makeTask({ id: "t5", title: "Blocked Item", status: "blocked" }),
      ];
      render(
        <KanbanBoard
          tasks={tasks}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      expect(
        within(screen.getByTestId("column-todo")).getByText("Todo Item"),
      ).toBeDefined();
      expect(
        within(screen.getByTestId("column-queued")).getByText("Queued Item"),
      ).toBeDefined();
      expect(
        within(screen.getByTestId("column-in_progress")).getByText(
          "In Progress Item",
        ),
      ).toBeDefined();
      expect(
        within(screen.getByTestId("column-done")).getByText("Done Item"),
      ).toBeDefined();
      expect(
        within(screen.getByTestId("column-blocked")).getByText("Blocked Item"),
      ).toBeDefined();
    });

    it("should place tasks with unexpected status in todo column", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const tasks = [
        makeTask({
          id: "t1",
          title: "Unknown Status",
          status: "mystery" as any,
        }),
      ];
      render(
        <KanbanBoard
          tasks={tasks}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      const todoColumn = screen.getByTestId("column-todo");
      expect(within(todoColumn).getByText("Unknown Status")).toBeDefined();
    });

    it("should place blocked tasks in the blocked column", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const tasks = [
        makeTask({
          id: "t1",
          title: "Blocked Task",
          status: "blocked",
        }),
      ];
      render(
        <KanbanBoard
          tasks={tasks}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      const blockedColumn = screen.getByTestId("column-blocked");
      expect(within(blockedColumn).getByText("Blocked Task")).toBeDefined();
    });
  });

  // ── 3. Empty state ────────────────────────────────────────────────────

  describe("empty state", () => {
    it('should show "No tasks" placeholder for empty columns', async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      render(
        <KanbanBoard
          tasks={[]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      const placeholders = screen.getAllByText("No tasks");
      // All 5 columns should show "No tasks"
      expect(placeholders.length).toBe(5);
    });

    it("should not show placeholder in columns that have tasks", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const tasks = [makeTask({ id: "t1", status: "todo" })];
      render(
        <KanbanBoard
          tasks={tasks}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      const todoColumn = screen.getByTestId("column-todo");
      const queuedColumn = screen.getByTestId("column-queued");

      // Todo has a task, should NOT show placeholder
      expect(within(todoColumn).queryByText("No tasks")).toBeNull();
      // Queued is empty, should show placeholder
      expect(within(queuedColumn).getByText("No tasks")).toBeDefined();
    });
  });

  // ── 4. Execute-on-drag: pre-execution→in_progress ─────────────────────

  describe("execute-on-drag (todo/queued→in_progress)", () => {
    it("should call onExecuteTask when dragging from todo to in_progress", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const onExecuteTask = vi.fn();
      const task = makeTask({
        id: "t1",
        title: "My Task",
        status: "todo",
      });
      render(
        <KanbanBoard
          tasks={[task]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={onExecuteTask}
        />,
      );

      // Simulate drag start + end
      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
        capturedOnDragEnd!({
          active: { id: "t1" },
          over: { id: "in_progress" },
        });
      });

      expect(onExecuteTask).toHaveBeenCalledWith(task);
      // Should NOT call updateTask — execution handles the status update
      expect(mockUpdateTask).not.toHaveBeenCalled();
    });

    it("should call onExecuteTask when dragging from queued to in_progress", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const onExecuteTask = vi.fn();
      const task = makeTask({
        id: "t1",
        title: "Queued Task",
        status: "queued",
      });
      render(
        <KanbanBoard
          tasks={[task]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={onExecuteTask}
        />,
      );

      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
        capturedOnDragEnd!({
          active: { id: "t1" },
          over: { id: "in_progress" },
        });
      });

      expect(onExecuteTask).toHaveBeenCalledWith(task);
      expect(mockUpdateTask).not.toHaveBeenCalled();
    });

    it("should NOT call onExecuteTask for done→in_progress drags (simple status update)", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const onExecuteTask = vi.fn();
      const task = makeTask({
        id: "t1",
        status: "done",
        completedAt: new Date().toISOString(),
      });
      render(
        <KanbanBoard
          tasks={[task]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={onExecuteTask}
        />,
      );

      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
        capturedOnDragEnd!({
          active: { id: "t1" },
          over: { id: "in_progress" },
        });
      });

      // done→in_progress is NOT execute flow, it's a simple status update
      expect(onExecuteTask).not.toHaveBeenCalled();
      expect(mockUpdateTask).toHaveBeenCalledWith("t1", {
        status: "in_progress",
      });
    });
  });

  // ── 5. Simple drag: status update ─────────────────────────────────────

  describe("simple drag (status update)", () => {
    it("should call updateTask when dragging todo→done", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const task = makeTask({ id: "t1", status: "todo" });
      render(
        <KanbanBoard
          tasks={[task]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
        capturedOnDragEnd!({
          active: { id: "t1" },
          over: { id: "done" },
        });
      });

      expect(mockUpdateTask).toHaveBeenCalledWith("t1", {
        status: "done",
      });
    });

    it("should call updateTask when dragging in_progress→done", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const task = makeTask({ id: "t1", status: "in_progress" });
      render(
        <KanbanBoard
          tasks={[task]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
        capturedOnDragEnd!({
          active: { id: "t1" },
          over: { id: "done" },
        });
      });

      expect(mockUpdateTask).toHaveBeenCalledWith("t1", {
        status: "done",
      });
    });

    it("should not call anything when dropping back on same column", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const task = makeTask({ id: "t1", status: "todo" });
      render(
        <KanbanBoard
          tasks={[task]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
        capturedOnDragEnd!({
          active: { id: "t1" },
          over: { id: "todo" },
        });
      });

      expect(mockUpdateTask).not.toHaveBeenCalled();
    });

    it("should not call anything when dropping on nothing (over is null)", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const task = makeTask({ id: "t1", status: "todo" });
      render(
        <KanbanBoard
          tasks={[task]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
        capturedOnDragEnd!({
          active: { id: "t1" },
          over: null,
        });
      });

      expect(mockUpdateTask).not.toHaveBeenCalled();
    });
  });

  // ── 6. Blocked guard ──────────────────────────────────────────────────

  describe("blocked guard", () => {
    it("should show toast and NOT execute when dragging blocked-by task to in_progress", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const onExecuteTask = vi.fn();
      const blockedTask = makeTask({
        id: "t1",
        status: "todo",
        blockedBy: "waiting on API approval",
      });
      render(
        <KanbanBoard
          tasks={[blockedTask]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={onExecuteTask}
        />,
      );

      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
        capturedOnDragEnd!({
          active: { id: "t1" },
          over: { id: "in_progress" },
        });
      });

      expect(mockToastWarning).toHaveBeenCalled();
      expect(onExecuteTask).not.toHaveBeenCalled();
      expect(mockUpdateTask).not.toHaveBeenCalled();
    });
  });

  // ── 7. InlineTaskForm in todo column ──────────────────────────────────

  describe("InlineTaskForm", () => {
    it("should render InlineTaskForm in the todo column", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const projects = makeProjects([{ name: "My Project" }]);
      render(
        <KanbanBoard
          tasks={[]}
          projects={projects}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      // InlineTaskForm renders at bottom of todo column
      const todoColumn = screen.getByTestId("column-todo");
      expect(todoColumn).toBeDefined();
      expect(within(todoColumn).getByText("+ New task")).toBeDefined();
    });
  });

  // ── 8. Optimistic update on drop ──────────────────────────────────────
  // handleDragOver was removed to fix state-poisoning bug. Cross-column
  // movement is now optimistic in handleDragEnd only.

  describe("optimistic drop update", () => {
    it("should optimistically move task to target column on drop", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const task = makeTask({
        id: "t1",
        title: "Drag Me",
        status: "todo",
      });
      render(
        <KanbanBoard
          tasks={[task]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      // Initially task is in todo
      const todoColumn = screen.getByTestId("column-todo");
      expect(within(todoColumn).getByText("Drag Me")).toBeDefined();

      // Simulate drag start then drop on done column
      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
        capturedOnDragEnd!({
          active: { id: "t1" },
          over: { id: "done" },
        });
      });

      // Task should optimistically move to done column
      const doneColumn = screen.getByTestId("column-done");
      expect(within(doneColumn).getByText("Drag Me")).toBeDefined();
    });

    it("should not move task when dropped on same column", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const tasks = [
        makeTask({ id: "t1", title: "Task A", status: "todo" }),
        makeTask({ id: "t2", title: "Task B", status: "todo" }),
      ];
      render(
        <KanbanBoard
          tasks={tasks}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
        capturedOnDragEnd!({
          active: { id: "t1" },
          over: { id: "todo" },
        });
      });

      // Both tasks should still be in todo column
      const todoColumn = screen.getByTestId("column-todo");
      expect(within(todoColumn).getByText("Task A")).toBeDefined();
      expect(within(todoColumn).getByText("Task B")).toBeDefined();
    });
  });

  // ── 9. Drop on task ID resolves to column ─────────────────────────────

  describe("drop on task ID", () => {
    it("should resolve column from task ID when dropping on another task", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const tasks = [
        makeTask({ id: "t1", title: "Source", status: "todo" }),
        makeTask({
          id: "t2",
          title: "Target",
          status: "done",
          completedAt: new Date().toISOString(),
        }),
      ];
      render(
        <KanbanBoard
          tasks={tasks}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
        // Drop on a task ID (t2) that is in the done column
        capturedOnDragEnd!({
          active: { id: "t1" },
          over: { id: "t2" },
        });
      });

      // Should resolve to done column and call updateTask with done status
      expect(mockUpdateTask).toHaveBeenCalledWith("t1", {
        status: "done",
      });
    });
  });

  // ── 10. DndContext wraps the board ────────────────────────────────────

  describe("DnD wiring", () => {
    it("should render inside DndContext", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      render(
        <KanbanBoard
          tasks={[]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      expect(screen.getByTestId("dnd-context")).toBeDefined();
    });

    it("should set activeTask for DragOverlay on dragStart", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const task = makeTask({
        id: "t1",
        title: "Overlay Task",
        status: "todo",
      });
      render(
        <KanbanBoard
          tasks={[task]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
      });

      // DragOverlay should show the task
      expect(screen.getByTestId("drag-overlay")).toBeDefined();
      expect(screen.getByTestId("drag-overlay").textContent).toContain(
        "Overlay Task",
      );
    });

    it("should clear DragOverlay on dragEnd", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const task = makeTask({
        id: "t1",
        title: "Overlay Task",
        status: "todo",
      });
      render(
        <KanbanBoard
          tasks={[task]}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      act(() => {
        capturedOnDragStart!({ active: { id: "t1" } });
      });
      // Overlay should be visible after dragStart
      expect(screen.getByTestId("drag-overlay")).toBeDefined();

      act(() => {
        capturedOnDragEnd!({
          active: { id: "t1" },
          over: { id: "todo" }, // dropped back on same column — no-op
        });
      });

      // Overlay should be gone after dragEnd
      expect(screen.queryByTestId("drag-overlay")).toBeNull();
    });
  });

  // ── 11. executingTaskIds passes through ───────────────────────────────

  describe("executingTaskIds", () => {
    it("should pass executingTaskIds to TaskCard as isExecuting", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const tasks = [
        makeTask({ id: "t1", title: "Running Now", status: "in_progress" }),
        makeTask({ id: "t2", title: "Not Running", status: "in_progress" }),
      ];
      render(
        <KanbanBoard
          tasks={tasks}
          projects={[]}
          executingTaskIds={new Set(["t1"])}
          onExecuteTask={vi.fn()}
        />,
      );

      // The executing task card should have animate-pulse class
      const executingCard = screen
        .getByText("Running Now")
        .closest('[data-testid^="task-card"]');
      expect(executingCard?.className).toContain("animate-pulse");
    });
  });

  // ── 12. Done task visibility ──────────────────────────────────────────

  describe("done task visibility", () => {
    it("should display done tasks in the Done column", async () => {
      const { KanbanBoard } =
        await import("@/components/command-center/KanbanBoard");
      const tasks = [
        makeTask({
          id: "d1",
          title: "Finished work",
          status: "done",
          completedAt: new Date().toISOString(),
        }),
      ];
      render(
        <KanbanBoard
          tasks={tasks}
          projects={[]}
          executingTaskIds={new Set()}
          onExecuteTask={vi.fn()}
        />,
      );

      const doneColumn = screen.getByTestId("column-done");
      expect(within(doneColumn).getByText("Finished work")).toBeDefined();
    });
  });
});
