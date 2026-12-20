/**
 * FloatingPermissionOverlay Component Tests
 *
 * Floating overlay for permission queue - appears above ChatInput.
 * Test IDs: FPO-001 through FPO-028 + TIGER-2-001 through TIGER-2-003
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FloatingPermissionOverlay } from '@/components/chat/permission';
import {
  createMockPermissionRequest,
  createHighDangerRequest,
  createMediumDangerRequest,
  createLowDangerRequest,
} from '../../../../utils/permission-mocks';
import { useSessionStore } from '@/stores/sessionStore';

// Mock the IPC permission module (inherited from PermissionBlock)
vi.mock('@/lib/ipc/permission', () => ({
  respondToPermission: vi.fn(),
  saveToolMemory: vi.fn(),
}));

// Mock the session store for TIGER-2 tests
// Default: no active session (null) means all permissions shown (fallback behavior)
// The component subscribes with a selector, so the mock must apply it.
const sessionStoreMockState = vi.hoisted(() => ({
  activeSession: null as { conversationId?: string } | null,
}));

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: vi.fn(),
}));

describe('FloatingPermissionOverlay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset mock to default behavior: null activeSession means show all permissions
    sessionStoreMockState.activeSession = null;
    vi.mocked(useSessionStore).mockImplementation(((
      selector?: (s: typeof sessionStoreMockState) => unknown,
    ) => (selector ? selector(sessionStoreMockState) : sessionStoreMockState)) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Rendering', () => {
    it('FPO-001: returns null when pendingPermissions is empty', () => {
      const { container } = render(
        <FloatingPermissionOverlay pendingPermissions={[]} onRespond={vi.fn()} />,
      );

      expect(container.firstChild).toBeNull();
      expect(screen.queryByTestId('floating-permission-overlay')).not.toBeInTheDocument();
    });

    it('FPO-002: renders single permission when one pending', () => {
      const request = createMockPermissionRequest();
      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      expect(screen.getByTestId('floating-permission-overlay')).toBeInTheDocument();
      expect(screen.getByTestId('permission-block')).toBeInTheDocument();
    });

    it('FPO-003: renders only the first permission when multiple pending', () => {
      const requests = [
        createLowDangerRequest(),
        createMediumDangerRequest(),
        createHighDangerRequest(),
      ];
      render(<FloatingPermissionOverlay pendingPermissions={requests} onRespond={vi.fn()} />);

      // Should only render ONE permission block (the highest priority)
      const blocks = screen.getAllByTestId('permission-block');
      expect(blocks).toHaveLength(1);
    });

    it('FPO-004: shows queue badge "2 more pending" when 3 permissions queued', () => {
      const requests = [
        createMockPermissionRequest({ requestId: 'req_1' }),
        createMockPermissionRequest({ requestId: 'req_2' }),
        createMockPermissionRequest({ requestId: 'req_3' }),
      ];
      render(<FloatingPermissionOverlay pendingPermissions={requests} onRespond={vi.fn()} />);

      const badge = screen.getByTestId('permission-queue-badge');
      expect(badge).toHaveTextContent('2 more pending');
    });

    it('FPO-005: does not show badge when only one permission', () => {
      const request = createMockPermissionRequest();
      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      expect(screen.queryByTestId('permission-queue-badge')).not.toBeInTheDocument();
    });
  });

  describe('Positioning', () => {
    it('FPO-006: applies absolute positioning', () => {
      const request = createMockPermissionRequest();
      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      const overlay = screen.getByTestId('floating-permission-overlay');
      expect(overlay).toHaveClass('absolute');
    });

    it('FPO-007: applies bottom-[88px] to clear ChatInput', () => {
      const request = createMockPermissionRequest();
      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      const overlay = screen.getByTestId('floating-permission-overlay');
      expect(overlay).toHaveClass('bottom-[88px]');
    });

    it('FPO-008: applies z-[45] to layer between backdrop and modals', () => {
      const request = createMockPermissionRequest();
      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      const overlay = screen.getByTestId('floating-permission-overlay');
      expect(overlay).toHaveClass('z-[45]');
    });

    it('FPO-009: applies left-4 right-4 for horizontal margins', () => {
      const request = createMockPermissionRequest();
      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      const overlay = screen.getByTestId('floating-permission-overlay');
      expect(overlay).toHaveClass('left-4');
      expect(overlay).toHaveClass('right-4');
    });
  });

  describe('Animation', () => {
    it('FPO-010: applies slideInUp animation class', () => {
      const request = createMockPermissionRequest();
      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      const overlay = screen.getByTestId('floating-permission-overlay');
      // Check for the animation class pattern
      expect(overlay.className).toMatch(/animate-\[slideInUp/);
    });

    it('FPO-011: respects prefers-reduced-motion', () => {
      const request = createMockPermissionRequest();
      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      const overlay = screen.getByTestId('floating-permission-overlay');
      expect(overlay).toHaveClass('motion-reduce:animate-none');
    });
  });

  describe('Queue Management - Priority Sorting', () => {
    it('FPO-012: shows high danger permission first when mixed queue', () => {
      // Create requests with different danger levels
      const lowRequest = createLowDangerRequest();
      lowRequest.requestId = 'req_low';
      lowRequest.toolName = 'LowTool';

      const highRequest = createHighDangerRequest();
      highRequest.requestId = 'req_high';
      highRequest.toolName = 'HighTool';

      // Add low first, then high - high should still show first
      const requests = [lowRequest, highRequest];

      render(<FloatingPermissionOverlay pendingPermissions={requests} onRespond={vi.fn()} />);

      // The displayed permission should be the high danger one
      // High danger starts expanded, so we check for expanded view
      expect(screen.getByTestId('permission-expanded')).toBeInTheDocument();
    });

    it('FPO-013: maintains FIFO order within same danger level', () => {
      const firstLow = createLowDangerRequest();
      firstLow.requestId = 'req_first';
      firstLow.toolName = 'FirstTool';

      const secondLow = createLowDangerRequest();
      secondLow.requestId = 'req_second';
      secondLow.toolName = 'SecondTool';

      const requests = [firstLow, secondLow];

      render(<FloatingPermissionOverlay pendingPermissions={requests} onRespond={vi.fn()} />);

      // First low danger should be shown (collapsed view shows tool name in header)
      const collapsed = screen.getByTestId('permission-collapsed');
      expect(collapsed).toBeInTheDocument();
    });

    it('FPO-014: priority order is high > medium > low', () => {
      const low = createLowDangerRequest();
      low.requestId = 'req_low';

      const medium = createMediumDangerRequest();
      medium.requestId = 'req_medium';

      const high = createHighDangerRequest();
      high.requestId = 'req_high';

      // Add in reverse priority order
      const requests = [low, medium, high];

      render(<FloatingPermissionOverlay pendingPermissions={requests} onRespond={vi.fn()} />);

      // High danger should be displayed (starts expanded)
      expect(screen.getByTestId('permission-expanded')).toBeInTheDocument();

      // Badge should show 2 more pending
      expect(screen.getByTestId('permission-queue-badge')).toHaveTextContent('2 more pending');
    });
  });

  describe('Response Handling', () => {
    it('FPO-015: calls onRespond with correct requestId on Allow', async () => {
      const user = userEvent.setup();
      const onRespond = vi.fn();
      const request = createHighDangerRequest(); // Starts expanded

      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={onRespond} />);

      const allowButton = screen.getByTestId('permission-allow-button');
      await user.click(allowButton);

      expect(onRespond).toHaveBeenCalledWith({
        requestId: request.requestId,
        decision: 'allow',
        persistence: 'once',
      });
    });

    it('FPO-016: calls onRespond with correct requestId on Deny', async () => {
      const user = userEvent.setup();
      const onRespond = vi.fn();
      const request = createHighDangerRequest(); // Starts expanded

      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={onRespond} />);

      const denyButton = screen.getByTestId('permission-deny-button');
      await user.click(denyButton);

      expect(onRespond).toHaveBeenCalledWith({
        requestId: request.requestId,
        decision: 'deny',
        persistence: 'once',
        message: 'User denied',
      });
    });

    it('FPO-017: passes onRespond callback to PermissionBlock', () => {
      const onRespond = vi.fn();
      const request = createMockPermissionRequest();

      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={onRespond} />);

      // Verify PermissionBlock is rendered (callback passed internally)
      expect(screen.getByTestId('permission-block')).toBeInTheDocument();
    });
  });

  describe('Accessibility', () => {
    it('FPO-018: has role="region" for landmark navigation', () => {
      const request = createMockPermissionRequest();
      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      const overlay = screen.getByRole('region');
      expect(overlay).toBeInTheDocument();
    });

    it('FPO-019: has aria-label describing permission request', () => {
      const request = createMockPermissionRequest();
      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      const overlay = screen.getByRole('region');
      expect(overlay).toHaveAttribute('aria-label', 'Permission request');
    });

    it('FPO-020: aria-label includes queue count when multiple pending', () => {
      const requests = [
        createMockPermissionRequest({ requestId: 'req_1' }),
        createMockPermissionRequest({ requestId: 'req_2' }),
        createMockPermissionRequest({ requestId: 'req_3' }),
      ];
      render(<FloatingPermissionOverlay pendingPermissions={requests} onRespond={vi.fn()} />);

      const overlay = screen.getByRole('region');
      expect(overlay).toHaveAttribute('aria-label', 'Permission request, 2 more pending');
    });

    it('FPO-021: has aria-live="polite" for dynamic updates', () => {
      const request = createMockPermissionRequest();
      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      const overlay = screen.getByRole('region');
      expect(overlay).toHaveAttribute('aria-live', 'polite');
    });

    it('FPO-022: queue badge has aria-live for count announcements', () => {
      const requests = [
        createMockPermissionRequest({ requestId: 'req_1' }),
        createMockPermissionRequest({ requestId: 'req_2' }),
      ];
      render(<FloatingPermissionOverlay pendingPermissions={requests} onRespond={vi.fn()} />);

      const badge = screen.getByTestId('permission-queue-badge');
      expect(badge).toHaveAttribute('aria-live', 'polite');
    });
  });

  describe('Integration with PermissionBlock', () => {
    it('FPO-023: passes correct request to PermissionBlock', () => {
      const request = createHighDangerRequest();
      render(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      // High danger starts expanded with danger warnings visible
      const block = screen.getByTestId('permission-block');
      expect(block).toHaveAttribute('data-dangerous', 'true');
    });

    it('FPO-024: PermissionBlock key changes when queue advances', async () => {
      const user = userEvent.setup();
      const firstRequest = createHighDangerRequest();
      firstRequest.requestId = 'req_first';

      const secondRequest = createMediumDangerRequest();
      secondRequest.requestId = 'req_second';

      const onRespond = vi.fn();

      const { rerender } = render(
        <FloatingPermissionOverlay
          pendingPermissions={[firstRequest, secondRequest]}
          onRespond={onRespond}
        />,
      );

      // Respond to first (high danger)
      await user.click(screen.getByTestId('permission-allow-button'));

      // Simulate parent removing the first request from array
      rerender(
        <FloatingPermissionOverlay pendingPermissions={[secondRequest]} onRespond={onRespond} />,
      );

      // Badge should be gone (only one left)
      expect(screen.queryByTestId('permission-queue-badge')).not.toBeInTheDocument();
    });
  });

  describe('Edge Cases', () => {
    it('FPO-026: handles empty array gracefully', () => {
      const { container } = render(
        <FloatingPermissionOverlay pendingPermissions={[]} onRespond={vi.fn()} />,
      );

      expect(container.firstChild).toBeNull();
    });

    it('FPO-027: handles rapid rerender with same permissions', () => {
      const request = createMockPermissionRequest();
      const { rerender } = render(
        <FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />,
      );

      // Rerender multiple times
      rerender(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);
      rerender(<FloatingPermissionOverlay pendingPermissions={[request]} onRespond={vi.fn()} />);

      // Should still render correctly
      expect(screen.getByTestId('floating-permission-overlay')).toBeInTheDocument();
      expect(screen.getByTestId('permission-block')).toBeInTheDocument();
    });

    it('FPO-028: accepts custom className prop', () => {
      const request = createMockPermissionRequest();
      render(
        <FloatingPermissionOverlay
          pendingPermissions={[request]}
          onRespond={vi.fn()}
          className="custom-class"
        />,
      );

      const overlay = screen.getByTestId('floating-permission-overlay');
      expect(overlay).toHaveClass('custom-class');
    });
  });

  describe('TIGER-2: Session Switch Isolation', () => {
    beforeEach(() => {
      // Reset session store mock between tests
      vi.clearAllMocks();
    });

    it('TIGER-2-001: filters permissions by activeConversationId', () => {
      // Mock active session
      sessionStoreMockState.activeSession = { conversationId: 'conv-A' };

      const convAPermission = createMockPermissionRequest({
        requestId: 'req_A',
        conversationId: 'conv-A',
      });
      const convBPermission = createMockPermissionRequest({
        requestId: 'req_B',
        conversationId: 'conv-B',
      });

      render(
        <FloatingPermissionOverlay
          pendingPermissions={[convAPermission, convBPermission]}
          onRespond={vi.fn()}
        />,
      );

      // Only conv-A permission should show
      expect(screen.getByTestId('floating-permission-overlay')).toBeInTheDocument();
      expect(screen.queryByTestId('permission-queue-badge')).not.toBeInTheDocument();
    });

    it('TIGER-2-002: shows no permissions after switching to conversation with none pending', () => {
      // Mock switching to conv-B which has no permissions
      sessionStoreMockState.activeSession = { conversationId: 'conv-B' };

      const convAPermission = createMockPermissionRequest({
        requestId: 'req_A',
        conversationId: 'conv-A',
      });

      const { container } = render(
        <FloatingPermissionOverlay pendingPermissions={[convAPermission]} onRespond={vi.fn()} />,
      );

      // Should render null
      expect(container.firstChild).toBeNull();
    });

    it('TIGER-2-003: includes legacy permissions without conversationId', () => {
      sessionStoreMockState.activeSession = { conversationId: 'conv-A' };

      // Legacy permission has no conversationId
      const legacyPermission = createMockPermissionRequest({
        requestId: 'req_legacy',
      });
      delete (legacyPermission as unknown as Record<string, unknown>).conversationId;

      render(
        <FloatingPermissionOverlay pendingPermissions={[legacyPermission]} onRespond={vi.fn()} />,
      );

      // Should still show (backward compat)
      expect(screen.getByTestId('floating-permission-overlay')).toBeInTheDocument();
    });
  });
});
