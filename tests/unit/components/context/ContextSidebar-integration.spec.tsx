/**
 * ContextSidebar Integration Tests
 * Right Sidebar Phase 3: UI Components - Wiring Tests
 * Phase 7: Integrated ContextSection tests
 *
 * Test IDs: SIDEBAR-P3-WIRE-001 through SIDEBAR-P3-WIRE-011
 * Test IDs: SIDEBAR-P7-CTX-001 through SIDEBAR-P7-CTX-003
 *
 * These tests verify the integration of ProjectSelector, FileTree,
 * ContextSection, and the existing ContextSidebar component.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ContextSidebar } from '@/components/context/ContextSidebar';
import { mockProject1, mockProject2, mockProject3 } from '../../../fixtures/projects';
import { createFileEntry, createFolderEntry } from '../../../fixtures/fileTree';
import type { ParaProject } from '@/db/schema/para';
import type { DirEntry } from '@tauri-apps/plugin-fs';

// =============================================================================
// Mocks
// =============================================================================

// ContextSidebar subscribes to lastCcwEvent internally via the streaming
// selector (no longer a prop) — stub it as "no workflow active".
vi.mock('@/components/providers/StreamingProvider', () => ({
  useStreamingSelector: (selector: (s: { lastCcwEvent: undefined }) => unknown) =>
    selector({ lastCcwEvent: undefined }),
}));

// Mock stores and hooks
vi.mock('@/stores/projectStore', () => ({
  useProjectStore: vi.fn(),
}));

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    vi.fn(() => null),
    {
      getState: vi.fn(() => ({
        updateSessionProject: vi.fn(),
        clearSessionSdkId: vi.fn(),
        activeSession: null,
      })),
      setState: vi.fn(),
      subscribe: vi.fn(() => vi.fn()),
    },
  ),
}));

vi.mock('@/hooks/useFileTree', () => ({
  useFileTree: vi.fn(),
}));

vi.mock('@/hooks/useProjectContext', () => ({
  useProjectContext: vi.fn(() => ({ isLoading: false, error: null })),
}));

vi.mock('@/hooks/useMCPConnectors', () => ({
  useMCPConnectors: vi.fn(() => ({ connectors: [], isLoading: false })),
}));

// Mock commandStore (no longer used by ContextSection but may be imported by other components)
vi.mock('@/stores/commandStore', () => ({
  useCommandStore: vi.fn((selector: Function) =>
    selector({ commands: [], isLoading: false, error: null }),
  ),
}));

// Mock COMMAND_REGISTRY for ContextSection
vi.mock('@/lib/slash-commands/generated-registry', () => ({
  COMMAND_REGISTRY: [],
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: vi.fn(),
}));

// Import mocks to control them
import { useProjectStore } from '@/stores/projectStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useFileTree } from '@/hooks/useFileTree';
import { useProjectContext } from '@/hooks/useProjectContext';
import { useMCPConnectors } from '@/hooks/useMCPConnectors';
import { useCommandStore } from '@/stores/commandStore';

// =============================================================================
// Test Helpers
// =============================================================================

interface FileTreeEntry extends DirEntry {
  path: string;
  depth: number;
  isExpanded?: boolean;
}

interface ProjectStoreState {
  currentProjectId: string | null;
  currentProject: ParaProject | null;
  allProjects: ParaProject[];
  isLoading: boolean;
  error: string | null;
  setCurrentProjectId: (id: string | null) => void;
}

interface UseFileTreeReturn {
  entries: FileTreeEntry[];
  isLoading: boolean;
  error: string | null;
  toggleExpand: (path: string) => void;
  expandedPaths: Set<string>;
}

interface UseProjectContextReturn {
  isLoading: boolean;
  error: string | null;
}

interface SessionState {
  activeSession: { conversationId: string; projectId?: string } | null;
}

interface MCPConnector {
  name: string;
  isActive: boolean;
}

interface ToolCall {
  id: string;
  tool: string;
  displayName: string;
  isComplete: boolean;
}

function mockSessionStore(state: Partial<SessionState>) {
  const defaultState: SessionState = {
    activeSession: null,
    ...state,
  };
  (useSessionStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (selector: (s: SessionState) => unknown) => selector(defaultState),
  );
  return defaultState;
}

function mockMCPConnectors(connectors: MCPConnector[] = []) {
  (useMCPConnectors as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
    connectors,
    isLoading: false,
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const useToolCallHistory: any = vi.fn();

function mockToolCallHistory(toolCalls: ToolCall[] = []) {
  (useToolCallHistory as ReturnType<typeof vi.fn>).mockReturnValue({
    toolCalls,
    isLoading: false,
  });
}

function mockProjectStore(state: Partial<ProjectStoreState>) {
  const defaultState: ProjectStoreState = {
    currentProjectId: null,
    currentProject: null,
    allProjects: [],
    isLoading: false,
    error: null,
    setCurrentProjectId: vi.fn(),
    ...state,
  };
  (useProjectStore as unknown as ReturnType<typeof vi.fn>).mockReturnValue(defaultState);
  return defaultState;
}

function mockFileTree(state: Partial<UseFileTreeReturn>) {
  const defaultState: UseFileTreeReturn = {
    entries: [],
    isLoading: false,
    error: null,
    toggleExpand: vi.fn(),
    expandedPaths: new Set(),
    ...state,
  };
  (useFileTree as unknown as ReturnType<typeof vi.fn>).mockReturnValue(defaultState);
  return defaultState;
}

function mockProjectContext(state: Partial<UseProjectContextReturn>) {
  const defaultState: UseProjectContextReturn = {
    isLoading: false,
    error: null,
    ...state,
  };
  (useProjectContext as unknown as ReturnType<typeof vi.fn>).mockReturnValue(defaultState);
  return defaultState;
}

function createFlatEntry(
  name: string,
  isDirectory: boolean,
  path: string,
  depth: number,
): FileTreeEntry {
  return {
    name,
    isDirectory,
    isFile: !isDirectory,
    isSymlink: false,
    path,
    depth,
  };
}

/**
 * The Files card now defaults to the "By type" view; the FileTree lives behind
 * the "Folders" pill. These wiring tests target FileTree, so switch to it first.
 */
function switchToFoldersView() {
  fireEvent.click(screen.getByRole('button', { name: /folders/i }));
}

// =============================================================================
// Test Suite: Project Folder Section
// =============================================================================

describe('ContextSidebar Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default mocks for ContextSection dependencies
    mockSessionStore({ activeSession: null });
    mockMCPConnectors([]);
    mockToolCallHistory([]);
  });

  describe('Project Folder Section', () => {
    it('SIDEBAR-P3-WIRE-001: should render PROJECT section header', () => {
      mockSessionStore({ activeSession: { conversationId: 'conv-1', projectId: 'proj_abc123' } });
      mockProjectStore({
        allProjects: [mockProject1],
      });
      mockFileTree({
        entries: [createFlatEntry('src', true, '/project/src', 0)],
      });
      mockProjectContext({});

      render(<ContextSidebar />);

      // Header always shows "Working Folder"
      const sectionHeader = screen.getByText('Working Folder');
      expect(sectionHeader).toBeInTheDocument();
      expect(sectionHeader).toHaveClass('uppercase');
      expect(sectionHeader).toHaveClass('text-orion-fg-muted');
    });

    it('SIDEBAR-P3-WIRE-002: should render ProjectSelector dropdown', () => {
      mockSessionStore({ activeSession: { conversationId: 'conv-1' } }); // no projectId
      mockProjectStore({
        allProjects: [mockProject1, mockProject2],
      });
      mockFileTree({});
      mockProjectContext({});

      render(<ContextSidebar />);

      // Should have the project selector combobox
      const selector = screen.getByRole('combobox', { name: /select project/i });
      expect(selector).toBeInTheDocument();
    });

    it('SIDEBAR-P3-WIRE-003: should render FileTree when project selected', () => {
      mockSessionStore({ activeSession: { conversationId: 'conv-1', projectId: 'proj_abc123' } });
      mockProjectStore({
        allProjects: [mockProject1],
      });
      mockFileTree({
        entries: [
          createFlatEntry('src', true, `${mockProject1.path}/src`, 0),
          createFlatEntry('package.json', false, `${mockProject1.path}/package.json`, 0),
        ],
      });
      mockProjectContext({});

      render(<ContextSidebar />);
      switchToFoldersView();

      // Should render the file tree
      const tree = screen.getByRole('tree');
      expect(tree).toBeInTheDocument();

      // Should have items from the selected project
      expect(screen.getByText('src')).toBeInTheDocument();
      expect(screen.getByText('package.json')).toBeInTheDocument();
    });

    it('SIDEBAR-P3-WIRE-004: should NOT render FileTree when no project', () => {
      mockSessionStore({ activeSession: { conversationId: 'conv-1' } }); // no projectId
      mockProjectStore({
        allProjects: [mockProject1, mockProject2],
      });
      mockFileTree({});
      mockProjectContext({});

      render(<ContextSidebar />);

      // Should NOT render file tree
      const tree = screen.queryByRole('tree');
      expect(tree).not.toBeInTheDocument();
    });
  });

  // =============================================================================
  // Test Suite: Loading Integration
  // =============================================================================

  describe('Loading Integration', () => {
    it('SIDEBAR-P3-WIRE-005: should show loading state while project loads', () => {
      mockSessionStore({ activeSession: { conversationId: 'conv-1', projectId: 'proj_abc123' } });
      mockProjectStore({
        allProjects: [mockProject1],
        isLoading: true,
      });
      mockFileTree({
        isLoading: true,
      });
      mockProjectContext({
        isLoading: true,
      });

      render(<ContextSidebar />);
      switchToFoldersView();

      // Should show loading indicator
      expect(screen.getByTestId('file-tree-loading')).toBeInTheDocument();
    });
  });

  // =============================================================================
  // Test Suite: Error Integration
  // =============================================================================

  describe('Error Integration', () => {
    it('SIDEBAR-P3-WIRE-006: should show error when project load fails', () => {
      mockSessionStore({ activeSession: { conversationId: 'conv-1', projectId: 'proj_abc123' } });
      mockProjectStore({
        allProjects: [mockProject1],
        error: 'Failed to load project',
      });
      mockFileTree({
        error: 'Failed to read directory',
      });
      mockProjectContext({
        error: 'Failed to load',
      });

      render(<ContextSidebar />);

      // Should show error message
      expect(screen.getByText(/failed/i)).toBeInTheDocument();
    });
  });

  // =============================================================================
  // Test Suite: Empty State Transitions
  // =============================================================================

  describe('Empty State Transitions', () => {
    it('SIDEBAR-P3-WIRE-007: should transition from empty to populated', async () => {
      const user = userEvent.setup();

      // Start with no project selected
      mockSessionStore({ activeSession: { conversationId: 'conv-1' } }); // no projectId
      mockProjectStore({
        allProjects: [mockProject1, mockProject2],
      });
      mockFileTree({});
      mockProjectContext({});

      const { rerender } = render(<ContextSidebar />);

      // Initially: Project section visible (selector shown, no file tree)
      expect(screen.getByRole('combobox')).toBeInTheDocument();

      // Select a project
      const selector = screen.getByRole('combobox');
      await user.click(selector);
      const option = screen.getByRole('option', { name: /website redesign/i });
      await user.click(option);

      // Simulate state update after selection — session now has projectId
      mockSessionStore({ activeSession: { conversationId: 'conv-1', projectId: 'proj_abc123' } });
      mockProjectStore({
        allProjects: [mockProject1, mockProject2],
      });
      mockFileTree({
        entries: [createFlatEntry('src', true, `${mockProject1.path}/src`, 0)],
      });

      // ContextSidebar is memo()-wrapped; identical props would skip the
      // re-render, so change the key to remount and re-read the mocked hooks.
      rerender(<ContextSidebar key="populated" />);
      switchToFoldersView();

      // Should now show file tree
      expect(screen.getByRole('tree')).toBeInTheDocument();
    });

    it('SIDEBAR-P3-WIRE-008: should show project selector when no project selected', () => {
      mockSessionStore({ activeSession: { conversationId: 'conv-1' } }); // no projectId
      mockProjectStore({
        allProjects: [],
      });
      mockFileTree({});
      mockProjectContext({});

      render(<ContextSidebar />);

      // Section always shows "Working Folder" header
      expect(screen.getByText('Working Folder')).toBeInTheDocument();
    });
  });

  // =============================================================================
  // Test Suite: Collapsed Mode
  // =============================================================================

  describe('Collapsed Mode', () => {
    it('SIDEBAR-P3-WIRE-009: should hide all content when collapsed', () => {
      mockSessionStore({ activeSession: { conversationId: 'conv-1', projectId: 'proj_abc123' } });
      mockProjectStore({
        allProjects: [mockProject1],
      });
      mockFileTree({
        entries: [createFlatEntry('src', true, '/src', 0)],
      });
      mockProjectContext({});

      render(<ContextSidebar isCollapsed={true} />);

      // Sidebar should have collapsed width/opacity (width is now inline style)
      const sidebar = screen.getByRole('complementary');
      expect(sidebar).toHaveStyle({ width: '0px' });
      expect(sidebar).toHaveClass('opacity-0');

      // Content wrapper (direct child of aside) should have hidden class
      const contentWrapper = sidebar.querySelector(':scope > .flex-1');
      expect(contentWrapper).toHaveClass('hidden');
    });
  });

  // =============================================================================
  // Test Suite: Data Flow
  // =============================================================================

  describe('Data Flow', () => {
    it('SIDEBAR-P3-WIRE-010: should pass project path to FileTree', () => {
      const projectPath = 'Orion/projects/website-redesign';
      mockSessionStore({ activeSession: { conversationId: 'conv-1', projectId: 'proj_abc123' } });
      mockProjectStore({
        allProjects: [{ ...mockProject1, path: projectPath }],
      });

      // Track what useFileTree is called with
      let calledWithPath: string | undefined;
      (useFileTree as unknown as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
        calledWithPath = path;
        return {
          entries: [],
          isLoading: false,
          error: null,
          toggleExpand: vi.fn(),
          expandedPaths: new Set(),
        };
      });
      mockProjectContext({});

      render(<ContextSidebar />);
      switchToFoldersView();

      // useFileTree should be called with the project path
      expect(calledWithPath).toBe(projectPath);
    });

    it('SIDEBAR-P3-WIRE-011: should handle project change', async () => {
      const user = userEvent.setup();

      mockSessionStore({ activeSession: { conversationId: 'conv-1', projectId: 'proj_abc123' } });
      mockProjectStore({
        allProjects: [mockProject1, mockProject2],
      });
      mockFileTree({
        entries: [createFlatEntry('src', true, `${mockProject1.path}/src`, 0)],
      });
      mockProjectContext({});

      const { rerender } = render(<ContextSidebar />);
      switchToFoldersView();

      // Initially showing project 1's files
      expect(screen.getByText('src')).toBeInTheDocument();

      // Change project via selector
      const selector = screen.getByRole('combobox');
      await user.click(selector);
      const option = screen.getByRole('option', { name: /mobile app v2/i });
      await user.click(option);

      // Simulate state update — session now has different projectId
      mockSessionStore({ activeSession: { conversationId: 'conv-1', projectId: 'proj_def456' } });
      mockProjectStore({
        allProjects: [mockProject1, mockProject2],
      });
      mockFileTree({
        entries: [
          createFlatEntry('app', true, `${mockProject2.path}/app`, 0),
          createFlatEntry('lib', true, `${mockProject2.path}/lib`, 0),
        ],
      });

      // memo()-wrapped: change the key to remount past the memo bailout,
      // then re-select the Folders view (component-local state resets).
      rerender(<ContextSidebar key="project-2" />);
      switchToFoldersView();

      // Should now show project 2's files
      expect(screen.getByText('app')).toBeInTheDocument();
      expect(screen.getByText('lib')).toBeInTheDocument();
      expect(screen.queryByText('src')).not.toBeInTheDocument();
    });
  });

  // =============================================================================
  // Test Suite: ContextSection Integration (Phase 7)
  // =============================================================================

  describe('ContextSection Integration (Redesigned)', () => {
    // ContextSection was removed from ContextSidebar — these tests verify it is absent

    it('SIDEBAR-P7-CTX-001: ContextSection no longer rendered in sidebar', () => {
      mockSessionStore({ activeSession: { conversationId: 'conv_123', projectId: 'proj_abc123' } });
      mockProjectStore({
        allProjects: [mockProject1],
      });
      mockFileTree({
        entries: [createFlatEntry('src', true, '/project/src', 0)],
      });
      mockProjectContext({});

      render(<ContextSidebar />);

      // ContextSection was removed — no Context header or commands section
      expect(screen.queryByText('Context')).not.toBeInTheDocument();
      expect(screen.queryByTestId('context-section')).not.toBeInTheDocument();
    });

    it('SIDEBAR-P7-CTX-002: no empty placeholder when no commands', () => {
      mockSessionStore({ activeSession: { conversationId: 'conv_123', projectId: 'proj_abc123' } });
      mockProjectStore({
        allProjects: [mockProject1],
      });
      mockFileTree({
        entries: [createFlatEntry('src', true, '/project/src', 0)],
      });
      mockProjectContext({});

      render(<ContextSidebar />);

      // ContextSection was removed — no placeholder text
      expect(screen.queryByText('No tools connected')).not.toBeInTheDocument();
      expect(screen.queryByTestId('context-commands-section')).not.toBeInTheDocument();
    });

    it('SIDEBAR-P7-CTX-003: sidebar renders without ContextSection or commands', () => {
      mockSessionStore({
        activeSession: { conversationId: 'conv_test_456', projectId: 'proj_abc123' },
      });
      mockProjectStore({
        allProjects: [mockProject1],
      });
      mockFileTree({ entries: [] });
      mockProjectContext({});

      render(<ContextSidebar />);

      // Sidebar renders with complementary role
      expect(screen.getByRole('complementary')).toBeInTheDocument();
      // Commands subsection is gone with ContextSection
      expect(screen.queryByText('Commands')).not.toBeInTheDocument();
      expect(screen.queryByTestId('context-section')).not.toBeInTheDocument();
    });
  });
});
