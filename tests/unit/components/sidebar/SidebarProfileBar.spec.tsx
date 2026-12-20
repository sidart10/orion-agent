/**
 * SidebarProfileBar Component Tests
 *
 * Tests for the editorial profile bar with inline slide-up menu.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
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
const mockSignOut = vi.fn();
vi.mock('@/stores/authStore', () => ({
  useAuthStore: vi.fn((selector) => {
    const store = {
      user: {
        displayName: 'Sid Dani',
        email: 'sid@example.com',
        photoURL: null,
      },
      signOut: mockSignOut,
    };
    return selector(store);
  }),
}));

// Mock billing store
const mockFetchUsage = vi.fn();
let mockBillingData: { subscription: { subscribed: boolean } } | null = {
  subscription: { subscribed: true },
};

vi.mock('@/stores/billingStore', () => ({
  useBillingStore: vi.fn((selector) => {
    const store = {
      data: mockBillingData,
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

describe('SidebarProfileBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBillingData = { subscription: { subscribed: true } };
  });

  describe('expanded mode', () => {
    it('renders user display name', () => {
      renderProfileBar({ isCollapsed: false });
      expect(screen.getByText('Sid Dani')).toBeInTheDocument();
    });

    it('renders serif initial in avatar when no photo', () => {
      renderProfileBar({ isCollapsed: false });
      expect(screen.getByText('S')).toBeInTheDocument();
    });

    it('renders "Pro" for subscribed users', () => {
      renderProfileBar({ isCollapsed: false });
      expect(screen.getByText('Pro')).toBeInTheDocument();
    });

    it('renders "Free" for unsubscribed users', () => {
      mockBillingData = { subscription: { subscribed: false } };
      renderProfileBar({ isCollapsed: false });
      expect(screen.getByText('Free')).toBeInTheDocument();
    });

    it('hides tier label when billing data not loaded', () => {
      mockBillingData = null;
      renderProfileBar({ isCollapsed: false });
      expect(screen.queryByText('Pro')).not.toBeInTheDocument();
      expect(screen.queryByText('Free')).not.toBeInTheDocument();
    });

    it('trigger has group class for hover effects', () => {
      renderProfileBar({ isCollapsed: false });
      const trigger = screen.getByTestId('sidebar-profile-trigger');
      expect(trigger).toHaveClass('group');
    });

    it('has chevron icon with opacity animation', () => {
      renderProfileBar({ isCollapsed: false });
      const trigger = screen.getByTestId('sidebar-profile-trigger');
      const svg = trigger.querySelector('svg.lucide-chevron-up');
      expect(svg).toBeInTheDocument();
      expect(svg).toHaveClass('opacity-40');
    });

    it('uses semibold font for display name', () => {
      renderProfileBar({ isCollapsed: false });
      const nameEl = screen.getByText('Sid Dani');
      expect(nameEl).toHaveClass('font-semibold');
    });
  });

  describe('collapsed mode', () => {
    it('renders avatar only (no name or tier)', () => {
      renderProfileBar({ isCollapsed: true });
      expect(screen.queryByText('Sid Dani')).not.toBeInTheDocument();
      expect(screen.queryByText('Pro')).not.toBeInTheDocument();
      // Avatar initial should still be present
      expect(screen.getByText('S')).toBeInTheDocument();
    });

    it('has sidebar-profile-trigger testid', () => {
      renderProfileBar({ isCollapsed: true });
      expect(screen.getByTestId('sidebar-profile-trigger')).toBeInTheDocument();
    });

    it('expands sidebar on click', async () => {
      const user = userEvent.setup();
      renderProfileBar({ isCollapsed: true });
      await user.click(screen.getByTestId('sidebar-profile-trigger'));
      expect(mockExpandSidebar).toHaveBeenCalled();
    });
  });

  describe('slide-up menu', { timeout: 15000 }, () => {
    it('opens on click and shows menu items', async () => {
      const user = userEvent.setup();
      renderProfileBar({ isCollapsed: false });

      await user.click(screen.getByTestId('sidebar-profile-trigger'));

      expect(screen.getByText('Settings')).toBeInTheDocument();
      expect(screen.getByText('Sign Out')).toBeInTheDocument();
      // What's New and Legal linked to the removed public pages (#743).
      expect(screen.queryByText("What's New")).not.toBeInTheDocument();
      expect(screen.queryByText('Legal')).not.toBeInTheDocument();
      // Keyboard Shortcuts menu item removed with the Shortcuts page
      // (Sid, 2026-07-04).
      expect(screen.queryByText('Keyboard Shortcuts')).not.toBeInTheDocument();
    });

    it('navigates to /settings on Settings click', async () => {
      const user = userEvent.setup();
      renderProfileBar({ isCollapsed: false });

      await user.click(screen.getByTestId('sidebar-profile-trigger'));
      await user.click(screen.getByText('Settings'));

      expect(mockPush).toHaveBeenCalledWith('/settings');
    });

    it('opens sign-out confirmation dialog on Sign Out click', async () => {
      const user = userEvent.setup();
      renderProfileBar({ isCollapsed: false });

      await user.click(screen.getByTestId('sidebar-profile-trigger'));
      await user.click(screen.getByText('Sign Out'));

      // Sign Out now opens a confirmation dialog instead of calling signOut directly
      // The menu closes (Sign Out menu item is no longer visible in expanded menu)
      const menuPanel = screen.getByText('Settings').closest('.overflow-hidden');
      expect(menuPanel).toHaveClass('max-h-0');
    });

    it('Sign Out uses error styling', async () => {
      const user = userEvent.setup();
      renderProfileBar({ isCollapsed: false });

      await user.click(screen.getByTestId('sidebar-profile-trigger'));
      const signOutButton = screen.getByText('Sign Out').closest('button');
      expect(signOutButton).toHaveClass('text-orion-error');
    });

    it('closes menu after item click', async () => {
      const user = userEvent.setup();
      renderProfileBar({ isCollapsed: false });

      await user.click(screen.getByTestId('sidebar-profile-trigger'));
      expect(screen.getByText('Settings')).toBeVisible();

      await user.click(screen.getByText('Settings'));
      // Menu should collapse (max-h-0)
      const menuPanel = screen.getByText('Settings').closest('.overflow-hidden');
      expect(menuPanel).toHaveClass('max-h-0');
    });

    it('chevron rotates when menu is open', async () => {
      const user = userEvent.setup();
      renderProfileBar({ isCollapsed: false });

      const trigger = screen.getByTestId('sidebar-profile-trigger');
      const chevron = trigger.querySelector('svg.lucide-chevron-up');
      expect(chevron).not.toHaveClass('rotate-180');

      await user.click(trigger);
      expect(chevron).toHaveClass('rotate-180');
    });
  });

  describe('lazy billing fetch (Tiger 4)', () => {
    it('calls fetchUsage when data is null', () => {
      mockBillingData = null;
      renderProfileBar({ isCollapsed: false });
      expect(mockFetchUsage).toHaveBeenCalledOnce();
    });

    it('does not call fetchUsage when data already exists', () => {
      mockBillingData = { subscription: { subscribed: true } };
      renderProfileBar({ isCollapsed: false });
      expect(mockFetchUsage).not.toHaveBeenCalled();
    });
  });
});
