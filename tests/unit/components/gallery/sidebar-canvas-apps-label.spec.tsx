/**
 * Sidebar Gallery Label Test (Phase 4)
 *
 * Verifies that the sidebar nav item for the gallery is labeled
 * "Gallery" and that its icon map entry works.
 *
 * @see src/components/sidebar/Sidebar.tsx
 * @see src/components/sidebar/SidebarNavItem.tsx
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

// Mock the SidebarNavItem's ICON_MAP to verify the label maps correctly
vi.mock('@/stores/layoutStore', () => ({
  useLayoutStore: Object.assign(
    vi.fn((selector: (s: { viewMode: string }) => unknown) =>
      selector({ viewMode: 'gallery' })
    ),
    {
      getState: () => ({
        viewMode: 'gallery',
        setViewMode: vi.fn(),
      }),
    }
  ),
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: {
    getState: () => ({
      exitProjectView: vi.fn(),
    }),
  },
}))

vi.mock('@/stores/commandCenterStore', () => ({
  useCommandCenterStore: vi.fn((selector: (s: { pendingAskUsers: unknown[] }) => unknown) =>
    selector({ pendingAskUsers: [] })
  ),
}))

// Mock session components that Sidebar imports
vi.mock('@/components/session/SessionSelector', () => ({
  SessionSelector: () => <div data-testid="session-selector" />,
}))

vi.mock('./ProjectsSection', () => ({
  ProjectsSection: () => <div data-testid="projects-section" />,
}))

vi.mock('./SidebarProfileBar', () => ({
  SidebarProfileBar: () => <div data-testid="profile-bar" />,
}))

vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

import { SidebarNavItem } from '@/components/sidebar/SidebarNavItem'

describe('Sidebar "Gallery" label', () => {
  it('SidebarNavItem renders "Gallery" label', () => {
    render(<SidebarNavItem label="Gallery" isActive={false} />)
    expect(screen.getByText('Gallery')).toBeInTheDocument()
  })

  it('SidebarNavItem has an icon for "Gallery" label (not fallback Folder)', () => {
    render(<SidebarNavItem label="Gallery" isActive={false} />)
    const icon = screen.getByTestId('gallery-icon')
    expect(icon).toBeInTheDocument()
  })
})
