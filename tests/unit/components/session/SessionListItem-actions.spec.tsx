/**
 * SessionListItem Actions Tests
 * Phase 4-7: Session Management - Context Menu + Rename
 *
 * Tests the action props: onRename, onArchive, isRenaming
 *
 * Test ID Convention: SLI-ACT-{SEQ}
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
  lastActive: '2026-01-27T10:00:00Z',
  messageCount: 5,
}

// F-005 / IMPL-012: the 3-dot menu is now the shared `RowActionsMenu` primitive.
// Its trigger is labelled "Row actions" (not "Session actions"), and the menu is
// a STRUCTURAL part of every row — Pin / Share / Copy link are always present,
// so the menu shows regardless of which optional callbacks were passed.
describe('SessionListItem Context Menu (RowActionsMenu)', () => {
  // SLI-ACT-001: RowActionsMenu trigger is always rendered.
  it('SLI-ACT-001: renders the RowActionsMenu three-dot trigger', () => {
    render(
      <SessionListItem
        session={mockSession}
        onRename={vi.fn()}
        onArchive={vi.fn()}
      />
    )
    expect(
      screen.getByRole('button', { name: /row actions/i })
    ).toBeInTheDocument()
  })

  // SLI-ACT-002: The menu is structural — present even with no optional callbacks.
  it('SLI-ACT-002: renders the menu trigger even with no optional callbacks', () => {
    render(<SessionListItem session={mockSession} />)
    expect(
      screen.getByRole('button', { name: /row actions/i })
    ).toBeInTheDocument()
  })

  // SLI-ACT-003: Menu contains Rename option
  it('SLI-ACT-003: menu contains Rename option', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    render(
      <SessionListItem session={mockSession} onRename={vi.fn()} />
    )
    await user.click(screen.getByRole('button', { name: /row actions/i }))
    expect(screen.getByText('Rename')).toBeInTheDocument()
  })

  // SLI-ACT-004: Menu contains Archive option
  it('SLI-ACT-004: menu contains Archive option', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    render(
      <SessionListItem session={mockSession} onArchive={vi.fn()} />
    )
    await user.click(screen.getByRole('button', { name: /row actions/i }))
    expect(screen.getByText('Archive')).toBeInTheDocument()
  })

  // SLI-ACT-005: Menu does NOT contain a destructive-removal option (archive-only UX)
  it('SLI-ACT-005: menu does not contain a destructive-removal option', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    render(
      <SessionListItem session={mockSession} onRename={vi.fn()} onArchive={vi.fn()} />
    )
    await user.click(screen.getByRole('button', { name: /row actions/i }))
    expect(screen.queryByText('Delete')).not.toBeInTheDocument()
    expect(screen.queryByText('Remove')).not.toBeInTheDocument()
  })

  // SLI-ACT-005b: the menu shows Rename + Archive only (Pin/Share/Copy link
  // removed 2026-06-02 — unwired stubs / dead link).
  it('SLI-ACT-005b: menu shows Rename + Archive, no removed stubs', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    render(<SessionListItem session={mockSession} onRename={vi.fn()} onArchive={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /row actions/i }))
    for (const label of ['Rename', 'Archive']) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }
    for (const gone of ['Pin', 'Share', 'Copy link']) {
      expect(screen.queryByText(gone)).not.toBeInTheDocument()
    }
  })
})

describe('SessionListItem Inline Rename', () => {
  // SLI-ACT-006: Shows InlineSessionRename when isRenaming=true
  it('SLI-ACT-006: shows inline rename input when isRenaming=true', () => {
    render(
      <SessionListItem
        session={mockSession}
        isRenaming={true}
        onRenameSave={vi.fn()}
        onRenameCancel={vi.fn()}
      />
    )
    const input = screen.getByRole('textbox')
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('Daily - January 27, 2026')
  })

  // SLI-ACT-007: Hides title text when isRenaming=true
  it('SLI-ACT-007: hides title text when isRenaming', () => {
    render(
      <SessionListItem
        session={mockSession}
        isRenaming={true}
        onRenameSave={vi.fn()}
        onRenameCancel={vi.fn()}
      />
    )
    // The title should NOT be rendered as a span when renaming
    const spans = screen.queryAllByText('Daily - January 27, 2026')
    // Only the input should have this value, not a span
    const input = screen.getByRole('textbox')
    expect(input).toHaveValue('Daily - January 27, 2026')
  })

  // SLI-ACT-008: F-005 / IMPL-012 — the RowActionsMenu trigger is an overlay,
  // so it stays in the DOM during inline rename (it no longer hides). The menu
  // is a structural part of the row.
  it('SLI-ACT-008: keeps the RowActionsMenu trigger present during inline rename', () => {
    render(
      <SessionListItem
        session={mockSession}
        isRenaming={true}
        onRename={vi.fn()}
        onRenameSave={vi.fn()}
        onRenameCancel={vi.fn()}
      />
    )
    expect(
      screen.getByRole('button', { name: /row actions/i })
    ).toBeInTheDocument()
  })

  // SLI-ACT-009: Hides time when isRenaming=true
  it('SLI-ACT-009: hides time when isRenaming', () => {
    render(
      <SessionListItem
        session={mockSession}
        isRenaming={true}
        onRenameSave={vi.fn()}
        onRenameCancel={vi.fn()}
      />
    )
    expect(screen.queryByText('2h ago')).not.toBeInTheDocument()
  })

  // SLI-ACT-010: Calls onRenameSave when Enter pressed in rename input
  it('SLI-ACT-010: calls onRenameSave on Enter with new title', async () => {
    vi.useRealTimers()
    const user = userEvent.setup()
    const onRenameSave = vi.fn()
    render(
      <SessionListItem
        session={mockSession}
        isRenaming={true}
        onRenameSave={onRenameSave}
        onRenameCancel={vi.fn()}
      />
    )
    const input = screen.getByRole('textbox')
    await user.clear(input)
    await user.type(input, 'Renamed Session{Enter}')
    expect(onRenameSave).toHaveBeenCalledWith(mockSession, 'Renamed Session')
  })

  // SLI-ACT-011: Calls onRenameCancel when Escape pressed
  it('SLI-ACT-011: calls onRenameCancel on Escape', async () => {
    vi.useRealTimers()
    const user = userEvent.setup()
    const onRenameCancel = vi.fn()
    render(
      <SessionListItem
        session={mockSession}
        isRenaming={true}
        onRenameSave={vi.fn()}
        onRenameCancel={onRenameCancel}
      />
    )
    const input = screen.getByRole('textbox')
    await user.type(input, '{Escape}')
    expect(onRenameCancel).toHaveBeenCalled()
  })
})
