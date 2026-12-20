/**
 * ContextSidebar Morphing Tests
 *
 * Tests the morphing behavior of the first section in ContextSidebar:
 * - Shows TodoPanel when no CCW workflow is active
 * - Shows WorkflowProgress when a CCW event has active status
 * - Returns to TodoPanel after workflow completes + dismiss delay
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { ContextSidebar } from '@/components/context/ContextSidebar';
import { useTodoStore } from '@/stores/todoStore';

// ─── Controllable streaming-selector mock ────────────────────────────────────
// The CCW event now reaches ContextSidebar via an internal subscription
// (useStreamingSelector) instead of a prop, so the tests drive it through a
// tiny external store: set() notifies subscribed components (works through
// React.memo, which a prop-less rerender() would not).

type CcwEvent = { type: string; timestamp: number; [key: string]: unknown };

const ccwEventStore = {
  value: undefined as CcwEvent | undefined,
  listeners: new Set<() => void>(),
  set(v: CcwEvent | undefined) {
    this.value = v;
    this.listeners.forEach((l) => l());
  },
};

vi.mock('@/components/providers/StreamingProvider', () => ({
  useStreamingSelector: (selector: (s: { lastCcwEvent: CcwEvent | undefined }) => unknown) =>
    useSyncExternalStore(
      (l) => {
        ccwEventStore.listeners.add(l);
        return () => {
          ccwEventStore.listeners.delete(l);
        };
      },
      () => selector({ lastCcwEvent: ccwEventStore.value }),
    ),
}));

// ─── Mock child components ───────────────────────────────────────────────────

vi.mock('@/components/context/ProjectSelector', () => ({
  ProjectSelector: () => <div data-testid="project-selector">ProjectSelector</div>,
}));
vi.mock('@/components/context/FileTree', () => ({
  FileTree: ({ projectPath }: { projectPath: string }) => (
    <div data-testid="file-tree">{projectPath}</div>
  ),
}));
vi.mock('@/components/context/TodoPanel', () => ({
  TodoPanel: () => <div data-testid="todo-panel">TASK PROGRESS</div>,
}));
// New Files-card children + scan hook (covered by their own specs) — stubbed so
// these morph tests stay focused on the Tasks-card swap.
vi.mock('@/components/context/InstructionsCard', () => ({
  InstructionsCard: () => <div data-testid="instructions-card">Instructions</div>,
}));
vi.mock('@/components/context/FilesByType', () => ({
  FilesByType: () => <div data-testid="files-by-type">FilesByType</div>,
}));
vi.mock('@/components/context/FileViewToggle', () => ({
  FileViewToggle: () => <div data-testid="file-view-toggle">toggle</div>,
}));
vi.mock('@/hooks/useProjectFiles', () => ({
  useProjectFiles: vi.fn(() => ({
    byType: { artifact: [], image: [], video: [], audio: [], doc: [], data: [], other: [] },
    folders: [],
    rootFiles: [],
    hasInstructions: false,
    isLoading: false,
    error: null,
  })),
}));

// WorkflowProgress is NOT mocked — we need its real rendering + auto-dismiss behavior

// Mock @iconify/react for WorkflowProgress internals
vi.mock('@iconify/react', () => ({
  Icon: ({ icon, className }: { icon: string; className?: string }) => (
    <span data-testid={`icon-${icon}`} className={className} />
  ),
}));

// ─── Mock stores/hooks ───────────────────────────────────────────────────────

vi.mock('@/hooks/useProjectContext', () => ({
  useProjectContext: vi.fn(),
}));

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: vi.fn((selector: Function) =>
    selector({
      activeSession: { conversationId: 'conv_morph', projectId: 'proj_1' },
    }),
  ),
}));

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: vi.fn((selector: Function) =>
    selector({
      allProjects: [
        {
          id: 'proj_1',
          name: 'Test Project',
          path: '/Users/test/Orion/Projects/test/_meta.yaml',
        },
      ],
      error: null,
      currentProjectId: null,
      isViewingProjectLanding: false,
    }),
  ),
}));

vi.mock('zustand/react/shallow', () => ({
  useShallow: (fn: Function) => fn,
}));

vi.mock('@/lib/para/project-path', () => ({
  getProjectDir: (metaPath: string) => metaPath.replace('/_meta.yaml', ''),
}));

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('ContextSidebar Morphing (TodoPanel <-> WorkflowProgress)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    ccwEventStore.value = undefined;
    ccwEventStore.listeners.clear();
    // Tasks card renders only when todos exist OR a workflow is active; seed
    // todos so the TodoPanel half of the morph is reachable.
    useTodoStore.getState().clear();
    useTodoStore.getState().setItems('conv_morph', [{ content: 'Task A', status: 'pending' }]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows TodoPanel when lastCcwEvent is undefined', () => {
    render(<ContextSidebar />);

    // TodoPanel renders with "TASK PROGRESS" text from mock
    expect(screen.getByTestId('todo-panel')).toBeInTheDocument();
    expect(screen.getByText('TASK PROGRESS')).toBeInTheDocument();
    // WorkflowProgress should not be present
    expect(screen.queryByTestId('workflow-progress')).not.toBeInTheDocument();
  });

  it('shows WorkflowProgress when lastCcwEvent has active status (running)', () => {
    const ccwEvent = {
      type: 'CCW_FLOW_UPDATE',
      timestamp: Date.now(),
      status: 'running',
      label: 'Deploy pipeline',
      nodeStates: {
        build: { status: 'completed' },
        test: { status: 'running' },
        deploy: { status: 'pending' },
      },
    };

    ccwEventStore.value = ccwEvent;
    render(<ContextSidebar />);

    // WorkflowProgress should be visible
    expect(screen.getByTestId('workflow-progress')).toBeInTheDocument();
    expect(screen.getByText('Workflow')).toBeInTheDocument();
    // TodoPanel should NOT be visible (morphed to WorkflowProgress)
    expect(screen.queryByTestId('todo-panel')).not.toBeInTheDocument();
  });

  it('shows WorkflowProgress for failed status (persists)', () => {
    const ccwEvent = {
      type: 'CCW_FLOW_UPDATE',
      timestamp: Date.now(),
      status: 'failed',
      error: 'Build failed: exit code 1',
    };

    ccwEventStore.value = ccwEvent;
    render(<ContextSidebar />);

    expect(screen.getByTestId('workflow-progress')).toBeInTheDocument();
    expect(screen.getByText('Build failed: exit code 1')).toBeInTheDocument();
    expect(screen.queryByTestId('todo-panel')).not.toBeInTheDocument();
  });

  it('returns to TodoPanel after workflow completes + dismiss delay', () => {
    // Start with a completed event
    const ccwEvent = {
      type: 'CCW_FLOW_UPDATE',
      timestamp: Date.now(),
      status: 'completed',
    };

    ccwEventStore.value = ccwEvent;
    render(<ContextSidebar />);

    // WorkflowProgress should be visible initially (completed but not yet dismissed)
    expect(screen.getByTestId('workflow-progress')).toBeInTheDocument();
    expect(screen.queryByTestId('todo-panel')).not.toBeInTheDocument();

    // Advance past the 5-second auto-dismiss timer
    act(() => {
      vi.advanceTimersByTime(5000);
    });

    // After auto-dismiss, WorkflowProgress renders null internally.
    // The ContextSidebar still has isActiveWorkflow(ccwEvent) === true,
    // so it renders <WorkflowProgress> which returns null due to dismissed state.
    // The TodoPanel slot won't show because the condition still routes to WorkflowProgress.
    // To truly morph back, the streaming machine must clear lastCcwEvent or
    // provide a new non-active one — simulate that through the selector store.
    act(() => {
      ccwEventStore.set(undefined);
    });

    // Now TodoPanel should be back
    expect(screen.getByTestId('todo-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('workflow-progress')).not.toBeInTheDocument();
  });

  it('transitions from running to completed to dismissed', () => {
    const runningEvent = {
      type: 'CCW_FLOW_UPDATE',
      timestamp: Date.now(),
      status: 'running',
      label: 'Build',
    };

    ccwEventStore.value = runningEvent;
    render(<ContextSidebar />);

    // Running: WorkflowProgress visible
    expect(screen.getByTestId('workflow-progress')).toBeInTheDocument();
    expect(screen.getByText('running')).toBeInTheDocument();

    // Update to completed
    const completedEvent = {
      type: 'CCW_FLOW_UPDATE',
      timestamp: Date.now(),
      status: 'completed',
      label: 'Build',
    };

    act(() => {
      ccwEventStore.set(completedEvent);
    });

    expect(screen.getByTestId('workflow-progress')).toBeInTheDocument();
    expect(screen.getByText('completed')).toBeInTheDocument();

    // Auto-dismiss fires
    act(() => {
      vi.advanceTimersByTime(5000);
    });

    // Clear event to morph back
    act(() => {
      ccwEventStore.set(undefined);
    });

    expect(screen.getByTestId('todo-panel')).toBeInTheDocument();
  });
});
