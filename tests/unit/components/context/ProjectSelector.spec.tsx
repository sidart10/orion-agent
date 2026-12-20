/**
 * ProjectSelector Component Tests
 * Right Sidebar Phase 3: UI Components
 *
 * Test IDs: SIDEBAR-P3-SEL-001 through SIDEBAR-P3-SEL-012
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ProjectSelector } from '@/components/context/ProjectSelector';
import { mockProject1, mockProject2, mockProject3 } from '../../../fixtures/projects';
import type { ParaProject } from '@/db/schema/para';

// =============================================================================
// Mocks
// =============================================================================

// Mock the project store
vi.mock('@/stores/projectStore', () => ({
  useProjectStore: vi.fn(),
}));

// Mock the session store
vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    vi.fn(() => null),
    { getState: vi.fn(() => ({ updateSessionProject: vi.fn() })) }
  ),
}));

// Mock the IPC call
vi.mock('@/lib/ipc/conversation', () => ({
  updateConversationProjectId: vi.fn().mockResolvedValue(undefined),
}));

// Import the mock to control it
import { useProjectStore } from '@/stores/projectStore';
import { useSessionStore } from '@/stores/sessionStore';
import { updateConversationProjectId } from '@/lib/ipc/conversation';

// =============================================================================
// Test Helpers
// =============================================================================

interface StoreState {
  allProjects: ParaProject[];
  isLoading: boolean;
  error: string | null;
}

function mockStoreState(state: Partial<StoreState>) {
  const defaultState: StoreState = {
    allProjects: [],
    isLoading: false,
    error: null,
    ...state,
  };
  (useProjectStore as unknown as ReturnType<typeof vi.fn>).mockReturnValue(defaultState);
  return defaultState;
}

/** Mock the session store to return an active session with optional projectId */
function mockActiveSession(session: { conversationId: string; projectId?: string } | null) {
  (useSessionStore as unknown as ReturnType<typeof vi.fn>).mockReturnValue(session);
  (useSessionStore.getState as ReturnType<typeof vi.fn>).mockReturnValue({
    updateSessionProject: vi.fn(),
  });
}

// =============================================================================
// Test Suite: Rendering
// =============================================================================

describe('ProjectSelector Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Rendering', () => {
    it('SIDEBAR-P3-SEL-001: should render select element with accessible label', () => {
      mockStoreState({
        allProjects: [mockProject1, mockProject2],
      });

      render(<ProjectSelector />);

      // Should be a combobox or select with proper ARIA
      const select = screen.getByRole('combobox', { name: /select project/i });
      expect(select).toBeInTheDocument();
    });

    it('SIDEBAR-P3-SEL-002: should display placeholder when no project selected', () => {
      mockStoreState({
        allProjects: [mockProject1, mockProject2, mockProject3],
      });
      mockActiveSession({ conversationId: 'conv-123' }); // no projectId

      render(<ProjectSelector />);

      // Should show placeholder text
      expect(screen.getByText(/assign to project/i)).toBeInTheDocument();
    });

    it('SIDEBAR-P3-SEL-003: should display current project name when selected', () => {
      mockStoreState({
        allProjects: [mockProject1, mockProject2, mockProject3],
      });
      mockActiveSession({ conversationId: 'conv-123', projectId: 'proj_abc123' });

      render(<ProjectSelector />);

      // Should show the selected project's name
      expect(screen.getByText('Website Redesign')).toBeInTheDocument();
    });

    it('SIDEBAR-P3-SEL-003b: should show gold dot indicator when project selected', () => {
      mockStoreState({
        allProjects: [mockProject1, mockProject2, mockProject3],
      });
      mockActiveSession({ conversationId: 'conv-123', projectId: 'proj_abc123' });

      render(<ProjectSelector />);

      // Should show gold dot indicator in button
      expect(screen.getByTestId('gold-dot-indicator')).toBeInTheDocument();
    });

    it('SIDEBAR-P3-SEL-003c: should NOT show gold dot indicator when no project selected', () => {
      mockStoreState({
        allProjects: [mockProject1, mockProject2, mockProject3],
      });
      mockActiveSession({ conversationId: 'conv-123' }); // no projectId

      render(<ProjectSelector />);

      // Should NOT show gold dot indicator
      expect(screen.queryByTestId('gold-dot-indicator')).not.toBeInTheDocument();
    });

    it('SIDEBAR-P3-SEL-004: should render all projects as dropdown options', async () => {
      const user = userEvent.setup();
      mockStoreState({
        allProjects: [mockProject1, mockProject2, mockProject3],
      });

      render(<ProjectSelector />);

      // Open the dropdown
      const select = screen.getByRole('combobox');
      await user.click(select);

      // Should have 3 options
      const options = screen.getAllByRole('option');
      expect(options).toHaveLength(3);

      // Verify option names
      expect(screen.getByRole('option', { name: /website redesign/i })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: /mobile app v2/i })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: /documentation update/i })).toBeInTheDocument();
    });
  });

  // =============================================================================
  // Test Suite: User Interaction
  // =============================================================================

  describe('User Interaction', () => {
    it('SIDEBAR-P3-SEL-005: should call onProjectChange when project selected', async () => {
      const user = userEvent.setup();
      const onProjectChange = vi.fn();
      mockStoreState({
        allProjects: [mockProject1, mockProject2, mockProject3],
      });
      mockActiveSession({ conversationId: 'conv-123', projectId: 'proj_abc123' });

      render(<ProjectSelector onProjectChange={onProjectChange} />);

      // Open dropdown and select "Mobile App v2"
      const select = screen.getByRole('combobox');
      await user.click(select);
      const mobileOption = screen.getByRole('option', { name: /mobile app v2/i });
      await user.click(mobileOption);

      expect(onProjectChange).toHaveBeenCalledTimes(1);
      expect(onProjectChange).toHaveBeenCalledWith('proj_def456');
    });

    it('SIDEBAR-P3-SEL-006: should persist project change via IPC when project changes', async () => {
      const user = userEvent.setup();
      mockStoreState({
        allProjects: [mockProject1, mockProject2],
      });
      mockActiveSession({ conversationId: 'conv-123', projectId: 'proj_abc123' });

      render(<ProjectSelector />);

      // Select a different project
      const select = screen.getByRole('combobox');
      await user.click(select);
      const option = screen.getByRole('option', { name: /mobile app v2/i });
      await user.click(option);

      await vi.waitFor(() => {
        expect(updateConversationProjectId).toHaveBeenCalledWith('conv-123', 'proj_def456');
      });
    });

    it('SIDEBAR-P3-SEL-006b: should NOT trigger change when selecting same project', async () => {
      const user = userEvent.setup();
      mockStoreState({
        allProjects: [mockProject1, mockProject2],
      });
      mockActiveSession({ conversationId: 'conv-123', projectId: 'proj_abc123' });

      render(<ProjectSelector />);

      // Select the already-selected project
      const select = screen.getByRole('combobox');
      await user.click(select);
      const option = screen.getByRole('option', { name: /website redesign/i });
      await user.click(option);

      // Should NOT call IPC for same project
      expect(updateConversationProjectId).not.toHaveBeenCalled();
    });

    it('SIDEBAR-P3-SEL-006c: should show "Remove from project" option when project is selected', async () => {
      const user = userEvent.setup();
      mockStoreState({
        allProjects: [mockProject1, mockProject2],
      });
      mockActiveSession({ conversationId: 'conv-123', projectId: 'proj_abc123' });

      render(<ProjectSelector />);

      // Open dropdown
      const select = screen.getByRole('combobox');
      await user.click(select);

      // Should show "Remove from project" option
      expect(screen.getByTestId('remove-from-project')).toBeInTheDocument();
      expect(screen.getByText(/remove from project/i)).toBeInTheDocument();
    });

    it('SIDEBAR-P3-SEL-006d: should NOT show "Remove from project" option when no project selected', async () => {
      const user = userEvent.setup();
      mockStoreState({
        allProjects: [mockProject1, mockProject2],
      });
      mockActiveSession({ conversationId: 'conv-123' }); // no projectId

      render(<ProjectSelector />);

      // Open dropdown
      const select = screen.getByRole('combobox');
      await user.click(select);

      // Should NOT show "Remove from project" option
      expect(screen.queryByTestId('remove-from-project')).not.toBeInTheDocument();
    });

    it('SIDEBAR-P3-SEL-006e: should persist null project when clicking "Remove from project"', async () => {
      const user = userEvent.setup();
      mockStoreState({
        allProjects: [mockProject1, mockProject2],
      });
      mockActiveSession({ conversationId: 'conv-123', projectId: 'proj_abc123' });

      render(<ProjectSelector />);

      // Open dropdown
      const select = screen.getByRole('combobox');
      await user.click(select);

      // Click "Remove from project"
      const removeButton = screen.getByTestId('remove-from-project');
      await user.click(removeButton);

      // Should persist null via IPC
      await vi.waitFor(() => {
        expect(updateConversationProjectId).toHaveBeenCalledWith('conv-123', null);
      });
    });
  });

  // =============================================================================
  // Test Suite: Loading State
  // =============================================================================

  describe('Loading State', () => {
    it('SIDEBAR-P3-SEL-007: should show loading indicator while projects loading', () => {
      mockStoreState({
        isLoading: true,
        allProjects: [],
      });

      render(<ProjectSelector />);

      // Should show loading indicator
      expect(screen.getByText(/loading/i)).toBeInTheDocument();
    });

    it('SIDEBAR-P3-SEL-008: should disable dropdown while loading', () => {
      mockStoreState({
        isLoading: true,
        allProjects: [mockProject1],
      });

      render(<ProjectSelector />);

      const select = screen.getByRole('combobox');
      expect(select).toBeDisabled();
    });
  });

  // =============================================================================
  // Test Suite: Empty State
  // =============================================================================

  describe('Empty State', () => {
    it('SIDEBAR-P3-SEL-009: should show "No projects" message when list empty', () => {
      mockStoreState({
        allProjects: [],
        isLoading: false,
      });

      render(<ProjectSelector />);

      // Should show empty state message
      expect(screen.getByText(/no projects available/i)).toBeInTheDocument();

      // Should NOT show dropdown
      const select = screen.queryByRole('combobox');
      expect(select).not.toBeInTheDocument();
    });
  });

  // =============================================================================
  // Test Suite: Error State
  // =============================================================================

  describe('Error State', () => {
    it('SIDEBAR-P3-SEL-010: should show error message when error present', () => {
      mockStoreState({
        error: 'Failed to load projects',
        allProjects: [],
        isLoading: false,
      });

      render(<ProjectSelector />);

      // Should show error message
      expect(screen.getByText(/failed to load projects/i)).toBeInTheDocument();
    });
  });

  // =============================================================================
  // Test Suite: Session Linking (Phase 6)
  // =============================================================================

  describe('Session Linking (Phase 6)', () => {
    it('SIDEBAR-P6-SEL-001: should call updateSessionProject after successful IPC', async () => {
      const user = userEvent.setup();
      const updateSessionProject = vi.fn();

      mockStoreState({
        allProjects: [mockProject1, mockProject2],
      });

      // Mock sessionStore to return active session (no project assigned yet)
      (useSessionStore as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
        conversationId: 'conv-123',
      });
      (useSessionStore.getState as ReturnType<typeof vi.fn>).mockReturnValue({
        updateSessionProject,
      });

      render(<ProjectSelector />);

      // Select a project
      const select = screen.getByRole('combobox');
      await user.click(select);
      const option = screen.getByRole('option', { name: /website redesign/i });
      await user.click(option);

      // Wait for async operation
      await vi.waitFor(() => {
        expect(updateConversationProjectId).toHaveBeenCalledWith('conv-123', 'proj_abc123');
      });

      expect(updateSessionProject).toHaveBeenCalledWith(
        'conv-123',
        'proj_abc123',
        'Website Redesign'
      );
    });

    it('SIDEBAR-P6-SEL-002: should dispatch project-session-linked event after IPC', async () => {
      const user = userEvent.setup();
      const eventListener = vi.fn();

      mockStoreState({
        allProjects: [mockProject1, mockProject2],
      });

      // Mock sessionStore to return active session (no project assigned yet)
      (useSessionStore as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
        conversationId: 'conv-123',
      });
      (useSessionStore.getState as ReturnType<typeof vi.fn>).mockReturnValue({
        updateSessionProject: vi.fn(),
      });

      window.addEventListener('project-session-linked', eventListener);

      render(<ProjectSelector />);

      // Select a project
      const select = screen.getByRole('combobox');
      await user.click(select);
      const option = screen.getByRole('option', { name: /website redesign/i });
      await user.click(option);

      // Wait for async operation
      await vi.waitFor(() => {
        expect(eventListener).toHaveBeenCalled();
      });

      window.removeEventListener('project-session-linked', eventListener);
    });

    it('SIDEBAR-P6-SEL-003: should not call updateSessionProject when IPC fails', async () => {
      const user = userEvent.setup();
      const updateSessionProject = vi.fn();

      mockStoreState({
        allProjects: [mockProject1, mockProject2],
      });

      // Mock sessionStore to return active session (no project assigned yet)
      (useSessionStore as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
        conversationId: 'conv-123',
      });
      (useSessionStore.getState as ReturnType<typeof vi.fn>).mockReturnValue({
        updateSessionProject,
      });

      // Mock IPC to fail
      (updateConversationProjectId as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error('IPC failed')
      );

      render(<ProjectSelector />);

      // Select a project
      const select = screen.getByRole('combobox');
      await user.click(select);
      const option = screen.getByRole('option', { name: /website redesign/i });
      await user.click(option);

      // Wait a bit to ensure async operations complete
      await new Promise((resolve) => setTimeout(resolve, 50));

      // Should NOT call updateSessionProject since IPC failed
      expect(updateSessionProject).not.toHaveBeenCalled();
    });
  });

  // =============================================================================
  // Test Suite: Accessibility
  // =============================================================================

  describe('Accessibility', () => {
    it('SIDEBAR-P3-SEL-011: should be keyboard navigable', async () => {
      const user = userEvent.setup();
      mockStoreState({
        allProjects: [mockProject1, mockProject2, mockProject3],
      });
      mockActiveSession({ conversationId: 'conv-123' });

      render(<ProjectSelector />);

      // Tab to focus the select
      await user.tab();
      const select = screen.getByRole('combobox');
      expect(select).toHaveFocus();

      // Arrow down to open and navigate
      await user.keyboard('{ArrowDown}');

      // Should open dropdown or move to first option
      const options = screen.getAllByRole('option');
      expect(options.length).toBeGreaterThan(0);

      // Press Enter to select — should trigger IPC persistence
      await user.keyboard('{Enter}');

      await vi.waitFor(() => {
        expect(updateConversationProjectId).toHaveBeenCalled();
      });
    });

    it('SIDEBAR-P3-SEL-012: should announce selection to screen readers', async () => {
      const user = userEvent.setup();
      mockStoreState({
        allProjects: [mockProject1, mockProject2],
      });
      mockActiveSession({ conversationId: 'conv-123', projectId: 'proj_abc123' });

      render(<ProjectSelector />);

      // Open dropdown
      const select = screen.getByRole('combobox');
      await user.click(select);

      // Options should have proper ARIA attributes
      const options = screen.getAllByRole('option');

      // Selected option should have aria-selected="true"
      const selectedOption = options.find((opt) =>
        opt.textContent?.includes('Website Redesign')
      );
      expect(selectedOption).toHaveAttribute('aria-selected', 'true');

      // Other options should have aria-selected="false"
      const otherOption = options.find((opt) =>
        opt.textContent?.includes('Mobile App v2')
      );
      expect(otherOption).toHaveAttribute('aria-selected', 'false');
    });
  });
});
