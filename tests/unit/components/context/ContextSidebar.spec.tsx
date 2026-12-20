/**
 * ContextSidebar Tests (right-sidebar redesign — chat rail)
 *
 * Covers the redesigned rail: Tasks (auto-hide) → Instructions (gated on a
 * project CLAUDE.md) → Files (project selector + "By type"/"Folders" toggle).
 * The Scratchpad card is gone. Child internals are covered by their own specs;
 * here we test ContextSidebar's composition + gating + view wiring.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ContextSidebar } from '@/components/context/ContextSidebar';
import { useTodoStore } from '@/stores/todoStore';
import { useProjectFiles } from '@/hooks/useProjectFiles';
import { useRailUiStore } from '@/stores/railUiStore';

// ContextSidebar subscribes to lastCcwEvent internally via the streaming
// selector (no longer a prop) — stub it as "no workflow active".
vi.mock('@/components/providers/StreamingProvider', () => ({
  useStreamingSelector: (selector: (s: { lastCcwEvent: undefined }) => unknown) =>
    selector({ lastCcwEvent: undefined }),
}));

// ─── Mock child components (covered by their own specs) ──────────────────────
vi.mock('@/components/context/ProjectSelector', () => ({
  ProjectSelector: () => <div data-testid="project-selector">ProjectSelector</div>,
}));
vi.mock('@/components/context/FileTree', () => ({
  FileTree: ({ projectPath }: { projectPath: string }) => (
    <div data-testid="file-tree">{projectPath}</div>
  ),
}));
vi.mock('@/components/context/TodoPanel', () => ({
  TodoPanel: () => <div data-testid="todo-panel">TodoPanel</div>,
}));
vi.mock('@/components/context/InstructionsCard', () => ({
  InstructionsCard: ({ projectDirectory }: { projectDirectory: string }) => (
    <div data-testid="instructions-card">{projectDirectory}</div>
  ),
}));
vi.mock('@/components/context/FilesByType', () => ({
  FilesByType: () => <div data-testid="files-by-type">FilesByType</div>,
}));
vi.mock('@/components/context/FileViewToggle', () => ({
  FileViewToggle: ({
    view,
    onChange,
    folderCount,
  }: {
    view: string;
    onChange: (v: 'type' | 'folders') => void;
    folderCount: number;
  }) => (
    <div data-testid="file-view-toggle">
      <span data-testid="view-state">{view}</span>
      <span data-testid="folder-count">{folderCount}</span>
      <button data-testid="toggle-type" onClick={() => onChange('type')}>
        By type
      </button>
      <button data-testid="toggle-folders" onClick={() => onChange('folders')}>
        Folders
      </button>
    </div>
  ),
}));

// ─── Mock hooks/stores ───────────────────────────────────────────────────────
vi.mock('@/hooks/useProjectContext', () => ({ useProjectContext: vi.fn() }));

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: vi.fn((selector: (s: unknown) => unknown) =>
    selector({
      activeSession: { conversationId: 'conv_test', projectId: 'proj_1' },
    }),
  ),
}));

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: vi.fn((selector: (s: unknown) => unknown) =>
    selector({
      allProjects: [
        { id: 'proj_1', name: 'Test Project', path: '/Users/test/Orion/Projects/test' },
      ],
      error: null,
      currentProjectId: 'proj_1',
      isViewingProjectLanding: false,
    }),
  ),
}));

vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: unknown) => fn }));

vi.mock('@/hooks/useProjectFiles', () => ({ useProjectFiles: vi.fn() }));

const emptyByType = () => ({
  artifact: [],
  image: [],
  video: [],
  audio: [],
  doc: [],
  data: [],
  other: [],
});

function setProjectFiles(over: Partial<ReturnType<typeof useProjectFiles>> = {}) {
  vi.mocked(useProjectFiles).mockReturnValue({
    byType: emptyByType(),
    folders: [{ name: 'media' }, { name: 'blog' }] as never,
    rootFiles: [],
    hasInstructions: true,
    isLoading: false,
    error: null,
    ...over,
  });
}

describe('ContextSidebar (redesigned chat rail)', () => {
  beforeEach(() => {
    useTodoStore.getState().clear();
    useRailUiStore.getState().reset();
    setProjectFiles();
  });

  describe('Layout', () => {
    it('renders as a complementary aside with the rail chrome', () => {
      render(<ContextSidebar />);
      const sidebar = screen.getByRole('complementary');
      expect(sidebar).toHaveClass('bg-orion-bg-secondary', 'border-l', 'shrink-0');
      // width is now store-driven (resizable) via inline style, default 320px
      expect(sidebar).toHaveStyle({ width: '320px' });
    });

    it('renders no "context" header', () => {
      render(<ContextSidebar />);
      expect(screen.queryByRole('heading', { name: /^context$/i })).not.toBeInTheDocument();
    });
  });

  describe('Tasks card', () => {
    it('renders TodoPanel when todos exist', () => {
      useTodoStore.getState().setItems('conv_test', [{ content: 'Task A', status: 'pending' }]);
      render(<ContextSidebar />);
      expect(screen.getByTestId('todo-panel')).toBeInTheDocument();
    });

    it('auto-hides the Tasks card when there are no todos and no workflow', () => {
      render(<ContextSidebar />);
      expect(screen.queryByTestId('todo-panel')).not.toBeInTheDocument();
    });
  });

  describe('Instructions card', () => {
    it('renders when a project is selected and a CLAUDE.md exists', () => {
      setProjectFiles({ hasInstructions: true });
      render(<ContextSidebar />);
      expect(screen.getByTestId('instructions-card')).toBeInTheDocument();
      expect(screen.getByTestId('instructions-card')).toHaveTextContent(
        '/Users/test/Orion/Projects/test',
      );
    });

    it('is hidden when the project has no CLAUDE.md', () => {
      setProjectFiles({ hasInstructions: false });
      render(<ContextSidebar />);
      expect(screen.queryByTestId('instructions-card')).not.toBeInTheDocument();
    });
  });

  describe('Files card', () => {
    it('shows the project selector and the view toggle', () => {
      render(<ContextSidebar />);
      expect(screen.getByTestId('project-selector')).toBeInTheDocument();
      expect(screen.getByTestId('file-view-toggle')).toBeInTheDocument();
      expect(screen.getByTestId('folder-count')).toHaveTextContent('2');
    });

    it('defaults to the "By type" view (FilesByType, not the tree)', () => {
      render(<ContextSidebar />);
      expect(screen.getByTestId('view-state')).toHaveTextContent('type');
      expect(screen.getByTestId('files-by-type')).toBeInTheDocument();
      expect(screen.queryByTestId('file-tree')).not.toBeInTheDocument();
    });

    it('swaps to the Folders tree when the Folders pill is tapped', () => {
      render(<ContextSidebar />);
      fireEvent.click(screen.getByTestId('toggle-folders'));
      expect(screen.getByTestId('file-tree')).toBeInTheDocument();
      expect(screen.queryByTestId('files-by-type')).not.toBeInTheDocument();
    });

    it('collapses the project section, hiding the selector + content', () => {
      render(<ContextSidebar />);
      expect(screen.getByTestId('project-selector')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('project-collapse-toggle'));
      expect(screen.queryByTestId('project-selector')).not.toBeInTheDocument();
      expect(screen.queryByTestId('files-by-type')).not.toBeInTheDocument();
    });
  });

  describe('Scratchpad removed', () => {
    it('renders no Scratchpad anywhere', () => {
      render(<ContextSidebar />);
      expect(screen.queryByText(/scratchpad/i)).not.toBeInTheDocument();
    });
  });

  describe('Accessibility', () => {
    it('has an accessible name for the complementary region', () => {
      render(<ContextSidebar />);
      expect(screen.getByRole('complementary', { name: /context/i })).toBeInTheDocument();
    });
  });
});
