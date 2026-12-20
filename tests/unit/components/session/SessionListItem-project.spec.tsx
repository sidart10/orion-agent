/**
 * SessionListItem Project Badge Tests
 * Sidebar Final Implementation Phase 3
 *
 * Tests project badge functionality in the new single-row design
 * Project badge shows on hover only
 *
 * Test ID Convention: P7-BADGE-{SEQ}
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SessionListItem } from '@/components/session/SessionListItem'
import type { SessionMetadata } from '@/stores/sessionStore'

// Use fake timers for consistent time display
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-02-06T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

const baseSession: SessionMetadata = {
  id: 'session-1',
  conversationId: 'conv-1',
  displayName: 'Test Session',
  type: 'project',
  lastActive: new Date('2026-02-06T11:58:00Z').toISOString(),
  messageCount: 5,
}

// =============================================================================
// Project Badge Tests (New Single-Row Design)
// =============================================================================

describe('SessionListItem Project Badge', () => {
  // P7-BADGE-001: Shows project badge when projectName exists
  it('P7-BADGE-001: shows project badge when projectName exists', () => {
    const session = { ...baseSession, projectName: 'My Project' }
    render(<SessionListItem session={session} />)

    const badge = screen.getByTestId('project-badge')
    expect(badge).toBeInTheDocument()
    expect(badge).toHaveTextContent('My Project')
  })

  // P7-BADGE-002: Hides badge when no projectName
  it('P7-BADGE-002: hides badge when no projectName', () => {
    render(<SessionListItem session={baseSession} />)
    expect(screen.queryByTestId('project-badge')).not.toBeInTheDocument()
  })

  // P7-BADGE-003: Badge has correct styling (new design)
  it('P7-BADGE-003: badge has correct styling for new design', () => {
    const session = { ...baseSession, projectName: 'My Project' }
    render(<SessionListItem session={session} />)

    const badge = screen.getByTestId('project-badge')
    // Hidden by default, shown on group hover
    expect(badge).toHaveClass('hidden')
    expect(badge).toHaveClass('group-hover:inline')
    // Gold text color
    expect(badge).toHaveClass('text-orion-gold')
    // Small text
    expect(badge).toHaveClass('text-orion-2xs')
    // Font weight and spacing
    expect(badge).toHaveClass('font-semibold')
    expect(badge).toHaveClass('uppercase')
    expect(badge).toHaveClass('tracking-tight')
  })

  // P7-BADGE-004: Badge has dot prefix
  it('P7-BADGE-004: badge has dot prefix', () => {
    const session = { ...baseSession, projectName: 'My Project' }
    render(<SessionListItem session={session} />)

    const badge = screen.getByTestId('project-badge')
    // Should have ". " prefix
    expect(badge.textContent).toMatch(/^\.\s/)
  })

  // P7-BADGE-005: Badge works with different session types
  it('P7-BADGE-005: badge works with daily session type', () => {
    const session = {
      ...baseSession,
      type: 'daily' as const,
      projectName: 'Daily Project',
    }
    render(<SessionListItem session={session} />)

    const badge = screen.getByTestId('project-badge')
    expect(badge).toHaveTextContent('Daily Project')
  })

  // P7-BADGE-006: Badge coexists with running indicator
  it('P7-BADGE-006: badge coexists with running indicator', () => {
    const session = { ...baseSession, projectName: 'My Project' }
    render(<SessionListItem session={session} isRunning />)

    const badge = screen.getByTestId('project-badge')
    expect(badge).toBeInTheDocument()

    const runningIndicator = screen.getByRole('status')
    expect(runningIndicator).toBeInTheDocument()
  })

  // P7-BADGE-007: Removed — time label no longer rendered

  // P7-BADGE-008: Badge does not prevent nowrap
  it('P7-BADGE-008: badge has whitespace-nowrap', () => {
    const session = { ...baseSession, projectName: 'My Project' }
    render(<SessionListItem session={session} />)

    const badge = screen.getByTestId('project-badge')
    expect(badge).toHaveClass('whitespace-nowrap')
  })
})
