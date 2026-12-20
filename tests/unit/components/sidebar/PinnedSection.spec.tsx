/**
 * PinnedSection Component Tests
 * Sidebar Phase 2 — Step C (the user-arranged "Pinned" group).
 *
 * Design under test:
 * - Reads the ordered sidebar-pins registry and hydrate-or-drops each pin
 *   against the loaded projects / recent sessions (an unresolved id silently
 *   drops — archived/deleted target).
 * - Renders nothing when zero pins resolve (no empty group).
 * - project pin → a flat shortcut row that calls enterProjectView(id) on click.
 * - session pin → the shared SessionRow.
 * - Pins render in the registry's list order (the manual order).
 *
 * The three sidebar stores are mocked via the `_ms` factory (mirrors
 * ProjectsSection.spec). useSessionSwitch / useArchiveWithUndo / the rename IPC
 * are mocked so the row chain renders in jsdom without the full switch/attachment
 * machinery — this test isolates PinnedSection's hydrate-or-drop + click logic.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'

// ---------------------------------------------------------------------------
// vi.hoisted — mock store factory + shared mock functions
// ---------------------------------------------------------------------------
const { _ms, mockEnterProjectView, mockSwitchToSession } = vi.hoisted(() => {
  function _ms<T extends Record<string, unknown>>(d: T) {
    const s = { ...d }
    const fn = vi.fn((selectorOrVoid?: unknown) => {
      if (typeof selectorOrVoid === 'function') {
        return (selectorOrVoid as (state: T) => unknown)(s)
      }
      return s
    }) as ReturnType<typeof vi.fn> & {
      getState: ReturnType<typeof vi.fn>
      setState: ReturnType<typeof vi.fn>
      subscribe: ReturnType<typeof vi.fn>
      destroy: ReturnType<typeof vi.fn>
      _replaceState: (newState: Partial<T>) => void
    }
    fn.getState = vi.fn(() => s)
    fn.setState = vi.fn()
    fn.subscribe = vi.fn(() => vi.fn())
    fn.destroy = vi.fn()
    fn._replaceState = (newState: Partial<T>) => {
      Object.assign(s, newState)
    }
    return fn
  }
  return {
    _ms,
    mockEnterProjectView: vi.fn(),
    mockSwitchToSession: vi.fn(),
  }
})

// useShallow is a passthrough in the component — the mocked store fn handles the
// selector. Provide a real-enough implementation so the import resolves.
vi.mock('zustand/react/shallow', () => ({
  useShallow: (fn: unknown) => fn,
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// Mock the rename IPC (not exercised by these tests, but imported by the component).
vi.mock('@/lib/ipc/conversation', () => ({
  renameSession: vi.fn(),
}))

// Mock the session-switch hook so the row chain doesn't pull in the full
// attachment/layout machinery. switchToSession is the click handler under test.
vi.mock('@/hooks/useSessionSwitch', () => ({
  useSessionSwitch: () => ({
    switchToSession: mockSwitchToSession,
    switchingSessionId: null,
    renderSwitchDialog: () => null,
  }),
}))

// Mock the archive hook (no archiving in these tests).
vi.mock('@/hooks/useArchiveWithUndo', () => ({
  useArchiveWithUndo: () => ({
    archivingIds: new Set<string>(),
    isArchiving: () => false,
    beginArchive: vi.fn(),
  }),
}))

// --- the three sidebar stores ---------------------------------------------
vi.mock('@/stores/projectStore', () => ({
  useProjectStore: _ms({
    allProjects: [] as Array<{ id: string; name: string; path: string }>,
    currentProjectId: null as string | null,
    enterProjectView: mockEnterProjectView,
    loadAllProjects: vi.fn(),
  }),
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: _ms({
    recentSessions: [] as Array<Record<string, unknown>>,
    activeSession: null as Record<string, unknown> | null,
    hasActiveRequest: () => false,
    setRecentSessions: vi.fn(),
    setActiveSession: vi.fn(),
  }),
}))

vi.mock('@/stores/sidebarPinStore', () => ({
  useSidebarPinStore: _ms({
    pins: [] as Array<{ kind: 'project' | 'session'; id: string; pinnedAt: string }>,
    isPinned: () => true,
    togglePin: vi.fn(),
  }),
}))

import { useProjectStore } from '@/stores/projectStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useSidebarPinStore } from '@/stores/sidebarPinStore'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const mockProjects = [
  { id: 'proj-1', name: 'Orion Butler Launch', path: '/path/to/orion/_meta.yaml' },
  { id: 'proj-2', name: 'Robot Building', path: '/path/to/robot/_meta.yaml' },
]

const mockSessions = [
  {
    id: 'sess-1',
    conversationId: 'conv-1',
    displayName: 'Ad-hoc chat',
    type: 'adhoc',
    lastActive: '2026-06-20T10:00:00Z',
    messageCount: 3,
  },
]

function setProjectState(o: Record<string, unknown>) {
  ;(useProjectStore as unknown as { _replaceState: (s: Record<string, unknown>) => void })._replaceState(o)
}
function setSessionState(o: Record<string, unknown>) {
  ;(useSessionStore as unknown as { _replaceState: (s: Record<string, unknown>) => void })._replaceState(o)
}
function setPinState(o: Record<string, unknown>) {
  ;(useSidebarPinStore as unknown as { _replaceState: (s: Record<string, unknown>) => void })._replaceState(o)
}

async function renderPinnedSection() {
  const { PinnedSection } = await import('@/components/sidebar/PinnedSection')
  return render(<PinnedSection />)
}

describe('PinnedSection Component', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setProjectState({
      allProjects: mockProjects,
      currentProjectId: null,
      enterProjectView: mockEnterProjectView,
    })
    setSessionState({
      recentSessions: mockSessions,
      activeSession: null,
      hasActiveRequest: () => false,
    })
    setPinState({ pins: [], isPinned: () => true, togglePin: vi.fn() })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('renders nothing when there are no pins', async () => {
    setPinState({ pins: [] })
    const { container } = await renderPinnedSection()
    // No "Pinned" header, no rows.
    expect(screen.queryByText('Pinned')).not.toBeInTheDocument()
    expect(container).toBeEmptyDOMElement()
  })

  it('renders a project pin whose id resolves and drops one that does not', async () => {
    setPinState({
      pins: [
        { kind: 'project', id: 'proj-1', pinnedAt: '2026-06-20T10:00:00Z' },
        { kind: 'project', id: 'proj-GHOST', pinnedAt: '2026-06-20T11:00:00Z' },
      ],
    })
    await renderPinnedSection()
    await waitFor(() => {
      expect(screen.getByText('Pinned')).toBeInTheDocument()
    })
    // Resolved project renders; the unresolved (archived/deleted) one drops.
    expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
    expect(screen.queryByText('proj-GHOST')).not.toBeInTheDocument()
  })

  it('renders a session pin that resolves and drops one that does not', async () => {
    setPinState({
      pins: [
        { kind: 'session', id: 'sess-1', pinnedAt: '2026-06-20T10:00:00Z' },
        { kind: 'session', id: 'sess-GHOST', pinnedAt: '2026-06-20T11:00:00Z' },
      ],
    })
    await renderPinnedSection()
    await waitFor(() => {
      expect(screen.getByText('Pinned')).toBeInTheDocument()
    })
    // The resolved session renders via SessionRow; the ghost drops.
    expect(screen.getByText('Ad-hoc chat')).toBeInTheDocument()
    expect(screen.getByTestId('session-item-sess-1')).toBeInTheDocument()
    expect(screen.queryByTestId('session-item-sess-GHOST')).not.toBeInTheDocument()
  })

  it('renders pins in the registry list order', async () => {
    // Registry order: proj-2 BEFORE proj-1.
    setPinState({
      pins: [
        { kind: 'project', id: 'proj-2', pinnedAt: '2026-06-20T10:00:00Z' },
        { kind: 'project', id: 'proj-1', pinnedAt: '2026-06-20T09:00:00Z' },
      ],
    })
    await renderPinnedSection()
    await waitFor(() => {
      expect(screen.getByText('Robot Building')).toBeInTheDocument()
    })
    const robot = screen.getByText('Robot Building')
    const orion = screen.getByText('Orion Butler Launch')
    // DOM order follows registry order: Robot (proj-2) precedes Orion (proj-1).
    expect(
      robot.compareDocumentPosition(orion) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('clicking a pinned project row calls enterProjectView(id)', async () => {
    const user = userEvent.setup()
    setPinState({
      pins: [{ kind: 'project', id: 'proj-1', pinnedAt: '2026-06-20T10:00:00Z' }],
    })
    await renderPinnedSection()
    await waitFor(() => {
      expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
    })
    await user.click(screen.getByRole('button', { name: /orion butler launch/i }))
    expect(mockEnterProjectView).toHaveBeenCalledWith('proj-1')
  })

  // Step D — DnD wrapper renders without crashing (we don't simulate a full
  // pointer drag in jsdom; the reorder math is unit-tested below in isolation).
  it('renders the DnD-wrapped pinned list without crashing (mixed pins)', async () => {
    setPinState({
      pins: [
        { kind: 'project', id: 'proj-1', pinnedAt: '2026-06-20T10:00:00Z' },
        { kind: 'session', id: 'sess-1', pinnedAt: '2026-06-20T11:00:00Z' },
      ],
    })
    await renderPinnedSection()
    await waitFor(() => {
      expect(screen.getByText('Pinned')).toBeInTheDocument()
    })
    // Both rows still render inside the DndContext/SortableContext wrappers.
    expect(screen.getByText('Orion Butler Launch')).toBeInTheDocument()
    expect(screen.getByTestId('session-item-sess-1')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// reorderPinIds — pure reorder math (Step D)
//
// Tested in isolation rather than simulating a fragile full dnd-kit pointer
// drag in jsdom. Asserts the new ordered-id array dnd-end hands to the store's
// optimistic `reorder`.
// ---------------------------------------------------------------------------
describe('reorderPinIds', () => {
  it('moves the first item to the last position', async () => {
    const { reorderPinIds } = await import('@/components/sidebar/PinnedSection')
    expect(reorderPinIds(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a'])
  })

  it('moves the last item to the first position', async () => {
    const { reorderPinIds } = await import('@/components/sidebar/PinnedSection')
    expect(reorderPinIds(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b'])
  })

  it('moves a middle item up by one', async () => {
    const { reorderPinIds } = await import('@/components/sidebar/PinnedSection')
    expect(reorderPinIds(['a', 'b', 'c'], 'b', 'a')).toEqual(['b', 'a', 'c'])
  })

  it('is a no-op when active === over', async () => {
    const { reorderPinIds } = await import('@/components/sidebar/PinnedSection')
    const ids = ['a', 'b', 'c']
    expect(reorderPinIds(ids, 'b', 'b')).toEqual(['a', 'b', 'c'])
  })

  it('is a no-op when active id is not present', async () => {
    const { reorderPinIds } = await import('@/components/sidebar/PinnedSection')
    expect(reorderPinIds(['a', 'b', 'c'], 'GHOST', 'a')).toEqual(['a', 'b', 'c'])
  })

  it('is a no-op when over id is not present', async () => {
    const { reorderPinIds } = await import('@/components/sidebar/PinnedSection')
    expect(reorderPinIds(['a', 'b', 'c'], 'a', 'GHOST')).toEqual(['a', 'b', 'c'])
  })
})
