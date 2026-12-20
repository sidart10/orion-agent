/**
 * SessionListItem Component Unit Tests
 * Sidebar Final Implementation Phase 3 - Task 4
 *
 * NEW DESIGN: Single-row 32px height with breathing dots for running state
 *
 * Test ID Convention: SLI-{SEQ}
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SessionListItem } from '@/components/session/SessionListItem'
import type { SessionMetadata } from '@/stores/sessionStore'

// Use fake timers for consistent time display
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-27T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

const mockSession: SessionMetadata = {
  id: 'sess_123',
  conversationId: 'conv_123',
  displayName: 'Daily - January 27, 2026',
  type: 'daily',
  lastActive: '2026-01-27T10:00:00Z', // 2 hours ago
  messageCount: 5,
}

// =============================================================================
// Rendering Tests
// =============================================================================

describe('SessionListItem Rendering', () => {
  // SLI-001: Renders session title (prefers title over displayName)
  it('SLI-001: renders session title when available', () => {
    const sessionWithTitle = { ...mockSession, title: 'Custom Title' }
    render(<SessionListItem session={sessionWithTitle} />)
    expect(screen.getByText('Custom Title')).toBeInTheDocument()
  })

  // SLI-002: Falls back to displayName when no title
  it('SLI-002: falls back to displayName when no title', () => {
    render(<SessionListItem session={mockSession} />)
    expect(screen.getByText('Daily - January 27, 2026')).toBeInTheDocument()
  })

  // SLI-003: Time label removed — no longer rendered
  // (Deleted: time label was removed from SessionListItem)

  // SLI-004: Does NOT render message count (removed in new design)
  it('SLI-004: does not render message count (removed in new design)', () => {
    render(<SessionListItem session={mockSession} />)
    expect(screen.queryByText(/\d+ msg/)).not.toBeInTheDocument()
  })

  // SLI-005: Does NOT render type badge (removed in new design)
  it('SLI-005: does not render type badge (removed in new design)', () => {
    render(<SessionListItem session={mockSession} />)
    // Should not have the old SessionTypeBadge text
    expect(screen.queryByText('Daily')).not.toBeInTheDocument()
    expect(screen.queryByText('AD-HOC')).not.toBeInTheDocument()
  })

  // SLI-006: Shows muted status dot when not running
  it('SLI-006: shows muted status dot when not running', () => {
    const { container } = render(<SessionListItem session={mockSession} />)
    // Should have a small muted dot (not BreathingDots)
    const dot = container.querySelector('.bg-orion-fg-muted\\/30')
    expect(dot).toBeInTheDocument()
  })

  // SLI-007: Has 32px height (h-8)
  it('SLI-007: has 32px height (h-8)', () => {
    render(<SessionListItem session={mockSession} />)
    const button = screen.getByTestId('session-item-sess_123')
    expect(button).toHaveClass('h-8')
  })
})

// =============================================================================
// Project Badge Tests (Hover Only)
// =============================================================================

describe('SessionListItem Project Badge', () => {
  const projectSession: SessionMetadata = {
    ...mockSession,
    type: 'project',
    projectName: 'Website Redesign',
  }

  // SLI-008: Project badge exists in DOM when projectName provided
  it('SLI-008: project badge exists when projectName provided', () => {
    render(<SessionListItem session={projectSession} />)
    expect(screen.getByTestId('project-badge')).toBeInTheDocument()
    expect(screen.getByText(/Website Redesign/)).toBeInTheDocument()
  })

  // SLI-009: Project badge is hidden by default (shown on hover via CSS)
  it('SLI-009: project badge is hidden by default (CSS group-hover)', () => {
    render(<SessionListItem session={projectSession} />)
    const badge = screen.getByTestId('project-badge')
    // Has 'hidden' class that becomes visible on group-hover
    expect(badge).toHaveClass('hidden')
    expect(badge).toHaveClass('group-hover:inline')
  })

  // SLI-010: No project badge when no projectName
  it('SLI-010: no project badge when no projectName', () => {
    render(<SessionListItem session={mockSession} />)
    expect(screen.queryByTestId('project-badge')).not.toBeInTheDocument()
  })

  // SLI-011: Removed — time label no longer rendered
  // SLI-012: Removed — time label no longer rendered
})

// =============================================================================
// Active State Tests
// =============================================================================

describe('SessionListItem Active State', () => {
  // SLI-013: Shows surface background when active
  it('SLI-013: shows surface background when active', () => {
    render(<SessionListItem session={mockSession} isActive />)
    const button = screen.getByTestId('session-item-sess_123')
    expect(button).toHaveClass('bg-orion-surface')
  })

  // SLI-014: Sets aria-current when active
  it('SLI-014: sets aria-current when active', () => {
    render(<SessionListItem session={mockSession} isActive />)
    const button = screen.getByTestId('session-item-sess_123')
    expect(button).toHaveAttribute('aria-current', 'true')
  })

  // SLI-015: No aria-current when not active
  it('SLI-015: no aria-current when not active', () => {
    render(<SessionListItem session={mockSession} isActive={false} />)
    const button = screen.getByTestId('session-item-sess_123')
    expect(button).not.toHaveAttribute('aria-current')
  })
})

// =============================================================================
// Running Indicator Tests (Breathing Dots)
// =============================================================================

describe('SessionListItem Running Indicator', () => {
  // SLI-016: Shows BreathingDots when isRunning=true
  it('SLI-016: shows BreathingDots when isRunning=true', () => {
    render(<SessionListItem session={mockSession} isRunning />)
    const indicator = screen.getByRole('status')
    expect(indicator).toBeInTheDocument()
    expect(indicator).toHaveAttribute('aria-label', 'Session is processing')
  })

  // SLI-017: Hides BreathingDots when isRunning=false
  it('SLI-017: hides BreathingDots when isRunning=false', () => {
    render(<SessionListItem session={mockSession} isRunning={false} />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  // SLI-018: Hides BreathingDots by default
  it('SLI-018: hides BreathingDots by default when isRunning not specified', () => {
    render(<SessionListItem session={mockSession} />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  // SLI-019: BreathingDots has 3 dots
  it('SLI-019: BreathingDots has 3 animated dots', () => {
    render(<SessionListItem session={mockSession} isRunning />)
    const indicator = screen.getByRole('status')
    // BreathingDots renders 3 child divs
    expect(indicator.children).toHaveLength(3)
  })

  // SLI-020: Running indicator coexists with isActive state
  it('SLI-020: running indicator coexists with isActive state', () => {
    render(<SessionListItem session={mockSession} isActive isRunning />)

    const button = screen.getByTestId('session-item-sess_123')
    expect(button).toHaveClass('bg-orion-surface') // Active state

    const indicator = screen.getByRole('status')
    expect(indicator).toBeInTheDocument() // Running indicator
  })
})

// =============================================================================
// Animation Delay Tests
// =============================================================================

describe('SessionListItem Animation', () => {
  // SLI-021: Has slide-in animation class
  it('SLI-021: has slide-in animation class', () => {
    render(<SessionListItem session={mockSession} />)
    const button = screen.getByTestId('session-item-sess_123')
    expect(button).toHaveClass('animate-slide-in')
  })

  // SLI-022: Applies animationDelay as inline style
  it('SLI-022: applies animationDelay as inline style', () => {
    render(<SessionListItem session={mockSession} animationDelay={150} />)
    const button = screen.getByTestId('session-item-sess_123')
    expect(button).toHaveStyle({ animationDelay: '150ms' })
  })

  // SLI-023: Default animationDelay is 0
  it('SLI-023: default animationDelay is 0ms', () => {
    render(<SessionListItem session={mockSession} />)
    const button = screen.getByTestId('session-item-sess_123')
    expect(button).toHaveStyle({ animationDelay: '0ms' })
  })
})

// =============================================================================
// Interaction Tests
// =============================================================================

describe('SessionListItem Interaction', () => {
  // SLI-024: Calls onClick when clicked
  it('SLI-024: calls onClick when clicked', async () => {
    vi.useRealTimers()
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<SessionListItem session={mockSession} onClick={onClick} />)

    await user.click(screen.getByTestId('session-item-sess_123'))
    expect(onClick).toHaveBeenCalledTimes(1)

    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-27T12:00:00Z'))
  })

  // SLI-025: Uses data-testid based on session id
  it('SLI-025: uses data-testid based on session id', () => {
    render(<SessionListItem session={mockSession} />)
    expect(screen.getByTestId('session-item-sess_123')).toBeInTheDocument()
  })

  // SLI-026: Has hover background transition
  it('SLI-026: has hover background class', () => {
    render(<SessionListItem session={mockSession} />)
    const button = screen.getByTestId('session-item-sess_123')
    expect(button).toHaveClass('hover:bg-orion-surface')
  })
})

// =============================================================================
// Accessibility Tests
// =============================================================================

describe('SessionListItem Accessibility', () => {
  // SLI-027: Has focus-visible outline
  it('SLI-027: has focus-visible outline', () => {
    render(<SessionListItem session={mockSession} />)
    const button = screen.getByTestId('session-item-sess_123')
    expect(button.className).toContain('focus-visible:outline')
  })

  // SLI-028: Uses orion-gold for focus outline
  it('SLI-028: uses orion-gold for focus outline', () => {
    render(<SessionListItem session={mockSession} />)
    const button = screen.getByTestId('session-item-sess_123')
    expect(button.className).toContain('focus-visible:outline-orion-gold')
  })

  // SLI-029: Renders as div with role="button" (semantic button)
  it('SLI-029: renders as div with role="button"', () => {
    render(<SessionListItem session={mockSession} />)
    const button = screen.getByTestId('session-item-sess_123')
    expect(button.tagName).toBe('DIV')
    expect(button).toHaveAttribute('role', 'button')
    expect(button).toHaveAttribute('tabindex', '0')
  })
})

// =============================================================================
// Props Removed Tests
// =============================================================================

describe('SessionListItem Removed Props', () => {
  // SLI-030: isCollapsed prop is removed (TS would catch this, but document intent)
  it('SLI-030: component works without isCollapsed prop', () => {
    // This test documents that isCollapsed is no longer used
    // The component should render the same regardless
    render(<SessionListItem session={mockSession} />)
    expect(screen.getByTestId('session-item-sess_123')).toBeInTheDocument()
  })

  // SLI-031: isLoading prop is removed
  it('SLI-031: component works without isLoading prop', () => {
    // This test documents that isLoading is no longer used
    render(<SessionListItem session={mockSession} />)
    const button = screen.getByTestId('session-item-sess_123')
    // Should not have loading-related classes
    expect(button).not.toHaveClass('opacity-50')
    expect(button).not.toHaveClass('cursor-wait')
  })
})
