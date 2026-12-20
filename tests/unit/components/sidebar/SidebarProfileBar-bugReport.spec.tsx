/**
 * SidebarProfileBar Bug Report Tests
 *
 * Tests for the bug report trigger, "Report a Bug" menu item,
 * and "What's New" external link behavior.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SidebarProfileBar } from '@/components/sidebar/SidebarProfileBar';
import { TooltipProvider } from '@/components/ui/tooltip';

function renderProfileBar(props: { isCollapsed: boolean }) {
  return render(
    <TooltipProvider>
      <SidebarProfileBar {...props} />
    </TooltipProvider>,
  );
}

// Mock next/navigation
const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

// Mock auth store
vi.mock('@/stores/authStore', () => ({
  useAuthStore: vi.fn((selector) => {
    const store = {
      user: {
        displayName: 'Sid Dani',
        email: 'sid@example.com',
        photoURL: null,
      },
      signOut: vi.fn(),
    };
    return selector(store);
  }),
}));

// Mock billing store
const mockFetchUsage = vi.fn();
vi.mock('@/stores/billingStore', () => ({
  useBillingStore: vi.fn((selector) => {
    const store = {
      data: { subscription: { subscribed: true } },
      fetchUsage: mockFetchUsage,
    };
    return selector(store);
  }),
}));

// Mock layout store
const mockExpandSidebar = vi.fn();
vi.mock('@/stores/layoutStore', () => ({
  useLayoutStore: Object.assign(
    vi.fn((selector) => {
      const store = { isSidebarManuallyCollapsed: false, expandSidebar: mockExpandSidebar };
      return selector(store);
    }),
    { getState: () => ({ expandSidebar: mockExpandSidebar }) },
  ),
}));

// Mock @tauri-apps/plugin-opener
const mockOpenUrl = vi.fn();
vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: mockOpenUrl,
}));

// Mock BugReportModal to inspect its props
vi.mock('@/components/modals/BugReportModal', () => ({
  BugReportModal: ({
    open,
    onOpenChange,
  }: {
    open: boolean;
    onOpenChange: (v: boolean) => void;
  }) => (open ? <div data-testid="bug-report-modal">Bug Report Modal</div> : null),
}));

// Mock SignOutConfirmDialog
vi.mock('@/components/auth/SignOutConfirmDialog', () => ({
  SignOutConfirmDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="sign-out-dialog">Sign Out Dialog</div> : null,
}));

describe("SidebarProfileBar — Bug Report", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Report a Bug menu item', () => {
    it('renders "Report a Bug" in the slide-up menu when open', async () => {
      const user = userEvent.setup();
      renderProfileBar({ isCollapsed: false });

      // Open the menu
      await user.click(screen.getByTestId('sidebar-profile-trigger'));

      // "Report a Bug" menu item should be visible
      const reportButton = screen.getByText('Report a Bug');
      expect(reportButton).toBeInTheDocument();

      // Should have a Bug icon (lucide-bug SVG)
      const bugIcon = reportButton.closest('button')?.querySelector('svg.lucide-bug');
      expect(bugIcon).toBeInTheDocument();
    }, 15000);

    it('opens BugReportModal when "Report a Bug" menu item is clicked', async () => {
      const user = userEvent.setup();
      renderProfileBar({ isCollapsed: false });

      // Open the menu
      await user.click(screen.getByTestId('sidebar-profile-trigger'));

      // Click "Report a Bug"
      await user.click(screen.getByText('Report a Bug'));

      // BugReportModal should be rendered (our mock renders a div when open=true)
      expect(screen.getByTestId('bug-report-modal')).toBeInTheDocument();
    });
  });

  describe('Bug icon trigger in profile bar', () => {
    it('renders a bug icon button with data-testid="sidebar-bug-report-trigger"', () => {
      renderProfileBar({ isCollapsed: false });

      const bugTrigger = screen.getByTestId('sidebar-bug-report-trigger');
      expect(bugTrigger).toBeInTheDocument();

      // Should contain a Bug icon SVG
      const bugIcon = bugTrigger.querySelector('svg.lucide-bug');
      expect(bugIcon).toBeInTheDocument();
    });

    it('has correct aria-label for accessibility', () => {
      renderProfileBar({ isCollapsed: false });

      const bugTrigger = screen.getByTestId('sidebar-bug-report-trigger');
      expect(bugTrigger).toHaveAttribute('aria-label', 'Report a bug');
    });

    it('opens BugReportModal when bug icon trigger is clicked', async () => {
      const user = userEvent.setup();
      renderProfileBar({ isCollapsed: false });

      const bugTrigger = screen.getByTestId('sidebar-bug-report-trigger');
      await user.click(bugTrigger);

      expect(screen.getByTestId('bug-report-modal')).toBeInTheDocument();
    });
  });
});
