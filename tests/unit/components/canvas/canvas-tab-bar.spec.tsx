/**
 * CanvasTabBar Unit Tests
 * Story 3.5: Multi-file Tab Bar
 *
 * RED phase — CanvasTabBar component does not exist yet.
 * All 8 tests must fail on import.
 */

import { render, screen, within } from '@testing-library/react'
import { describe, test, expect, vi, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { useCanvasStore } from '@/stores/canvasStore'
import type { CanvasMode, TabState } from '@/stores/canvasStore'

// Import the component — will fail since it doesn't exist yet
import CanvasTabBar from '@/components/canvas/CanvasTabBar'
import { getTabDisplayLabels } from '@/components/canvas/CanvasTabBar'

// ── Test Helpers ──────────────────────────────────────────────────

interface TabSetup {
  filePath?: string
  fileName?: string
  extension?: string
  mode?: CanvasMode
  isDirty?: boolean
}

/**
 * Populate the canvas store with the given tabs.
 * Uses `openFile` to create real TabState entries, then patches dirty flags
 * and switches to the desired active tab.
 */
function setupTabs(tabs: TabSetup[], activeIndex = 0) {
  // Reset store to a clean slate
  useCanvasStore.setState({
    isCanvasOpen: tabs.length > 0,
    openTabs: [],
    activeTabId: null,
    mode: null,
    activeFile: null,
    isDirty: false,
    lastSaved: null,
    editorContent: null,
    pendingSetContent: null,
  })

  // Open each file so the store builds real TabState objects
  for (const tab of tabs) {
    const name = tab.fileName ?? 'file.md'
    const path = tab.filePath ?? `/path/${name}`
    useCanvasStore.getState().openFile(path, tab.mode ?? 'document')
  }

  // Patch dirty flags where requested
  const state = useCanvasStore.getState()
  for (let i = 0; i < tabs.length; i++) {
    if (tabs[i].isDirty) {
      useCanvasStore.getState().setTabDirty(state.openTabs[i].id, true)
    }
  }

  // Switch to the desired active tab (openFile leaves the last-opened active)
  if (state.openTabs[activeIndex]) {
    useCanvasStore.getState().switchTab(state.openTabs[activeIndex].id)
  }

  return useCanvasStore.getState().openTabs
}

// ── Tests ─────────────────────────────────────────────────────────

describe('CanvasTabBar', () => {
  beforeEach(() => {
    // Full store reset between tests
    useCanvasStore.setState({
      isCanvasOpen: false,
      openTabs: [],
      activeTabId: null,
      mode: null,
      activeFile: null,
      isDirty: false,
      lastSaved: null,
      editorContent: null,
      pendingSetContent: null,
    })
  })

  // ── 3.5-UNIT-013 ───────────────────────────────────────────────
  test('3.5-UNIT-013: renders tab for each open file', () => {
    setupTabs([
      { fileName: 'file1.md' },
      { fileName: 'file2.py', mode: 'code' },
      { fileName: 'file3.rs', mode: 'code' },
    ])

    render(<CanvasTabBar />)

    // All three file names should be visible
    expect(screen.getByText('file1.md')).toBeInTheDocument()
    expect(screen.getByText('file2.py')).toBeInTheDocument()
    expect(screen.getByText('file3.rs')).toBeInTheDocument()

    // Accessibility: container should be a tablist
    expect(screen.getByRole('tablist')).toBeInTheDocument()

    // Exactly 3 tabs
    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(3)
  })

  // ── 3.5-UNIT-014 ───────────────────────────────────────────────
  test('3.5-UNIT-014: highlights active tab with aria-selected', () => {
    setupTabs(
      [
        { fileName: 'file1.md' },
        { fileName: 'file2.py', mode: 'code' },
        { fileName: 'file3.rs', mode: 'code' },
      ],
      1, // 2nd tab active
    )

    render(<CanvasTabBar />)

    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(3)

    // 2nd tab should be the selected one
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')

    // Others should be unselected
    expect(tabs[0]).toHaveAttribute('aria-selected', 'false')
    expect(tabs[2]).toHaveAttribute('aria-selected', 'false')
  })

  // ── 3.5-UNIT-015 ───────────────────────────────────────────────
  test('3.5-UNIT-015: clicking inactive tab calls switchTab', async () => {
    const user = userEvent.setup()

    const openTabIds = setupTabs([
      { fileName: 'file1.md' },
      { fileName: 'file2.py', mode: 'code' },
      { fileName: 'file3.rs', mode: 'code' },
    ]) // default: 1st active (index 0)

    render(<CanvasTabBar />)

    // Click the 3rd tab
    const thirdTab = screen.getByText('file3.rs')
    await user.click(thirdTab)

    // Store's activeTabId should now be the 3rd tab
    const updatedState = useCanvasStore.getState()
    expect(updatedState.activeTabId).toBe(openTabIds[2].id)
  })

  // ── 3.5-UNIT-016 ───────────────────────────────────────────────
  test('3.5-UNIT-016: each tab has a close button', () => {
    setupTabs([{ fileName: 'a.md' }, { fileName: 'b.py', mode: 'code' }])

    render(<CanvasTabBar />)

    // Each tab should have a close button; look for aria-label pattern
    const closeButtons = screen.getAllByRole('button', { name: /close/i })
    expect(closeButtons).toHaveLength(2)
  })

  // ── 3.5-UNIT-017 ───────────────────────────────────────────────
  test('3.5-UNIT-017: close button calls removeTab with correct ID', async () => {
    const user = userEvent.setup()

    setupTabs([{ fileName: 'a.md' }, { fileName: 'b.py', mode: 'code' }])

    render(<CanvasTabBar />)

    // Close the first tab (a.md)
    const closeButtons = screen.getAllByRole('button', { name: /close/i })
    await user.click(closeButtons[0])

    // Only b.py should remain
    const updatedTabs = useCanvasStore.getState().openTabs
    expect(updatedTabs).toHaveLength(1)
    expect(updatedTabs[0].fileName).toBe('b.py')
  })

  // ── 3.5-UNIT-018 ───────────────────────────────────────────────
  test('3.5-UNIT-018: dirty tab shows gold dot indicator', () => {
    setupTabs([
      { fileName: 'dirty.md', isDirty: true },
      { fileName: 'clean.py', mode: 'code', isDirty: false },
    ])

    render(<CanvasTabBar />)

    const tabs = screen.getAllByRole('tab')

    // First tab (dirty) should have the dirty indicator
    const dirtyIndicator = within(tabs[0]).queryByTestId('dirty-indicator')
    expect(dirtyIndicator).toBeInTheDocument()

    // Second tab (clean) should NOT have the dirty indicator
    const cleanIndicator = within(tabs[1]).queryByTestId('dirty-indicator')
    expect(cleanIndicator).not.toBeInTheDocument()
  })

  // ── 3.5-UNIT-019 ───────────────────────────────────────────────
  test('3.5-UNIT-019: hidden when only 1 tab is open', () => {
    setupTabs([{ fileName: 'solo.md' }])

    const { container } = render(<CanvasTabBar />)

    // Should render nothing (or a hidden container)
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    // Container should be empty or effectively invisible
    expect(container.innerHTML).toBe('')
  })

  // ── 3.5-UNIT-020 ───────────────────────────────────────────────
  test('3.5-UNIT-020: renders nothing when no tabs are open', () => {
    // Don't open any files — store already reset in beforeEach

    const { container } = render(<CanvasTabBar />)

    // Should render absolutely nothing
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    expect(container.innerHTML).toBe('')
  })

  test('chrome mode renders one artifact tab without the legacy canvas switcher', () => {
    setupTabs([{ fileName: 'solo.md' }])

    render(<CanvasTabBar onClose={vi.fn()} />)

    expect(screen.getByRole('tablist')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /solo\.md/ })).toBeInTheDocument()
    expect(screen.queryByTestId('canvas-pills')).not.toBeInTheDocument()
    expect(screen.getByTestId('canvas-launcher')).toBeInTheDocument()
    expect(screen.getByTestId('fullscreen-button')).toBeInTheDocument()
    expect(screen.getByTestId('close-button')).toBeInTheDocument()
  })

  // ── Disambiguation Tests ────────────────────────────────────────

  test('shows parent folder below fileName when two tabs collide', () => {
    setupTabs([
      { filePath: '/Users/example/projects/foo/CLAUDE.md', fileName: 'CLAUDE.md' },
      { filePath: '/Users/example/projects/bar/CLAUDE.md', fileName: 'CLAUDE.md' },
    ])

    render(<CanvasTabBar />)

    // Both tabs show CLAUDE.md as primary text
    const claudeTexts = screen.getAllByText('CLAUDE.md')
    expect(claudeTexts).toHaveLength(2)

    // Parent folders shown as secondary disambiguators
    expect(screen.getByText('foo')).toBeInTheDocument()
    expect(screen.getByText('bar')).toBeInTheDocument()
  })

  test('non-colliding tabs have no secondary label', () => {
    setupTabs([
      { filePath: '/Users/example/projects/foo/CLAUDE.md', fileName: 'CLAUDE.md' },
      { filePath: '/Users/example/projects/bar/CLAUDE.md', fileName: 'CLAUDE.md' },
      { filePath: '/Users/example/projects/baz/README.md', fileName: 'README.md' },
    ])

    render(<CanvasTabBar />)

    // Colliding tabs have parent disambiguators
    expect(screen.getByText('foo')).toBeInTheDocument()
    expect(screen.getByText('bar')).toBeInTheDocument()
    // Non-colliding tab shows bare fileName, no secondary
    expect(screen.getByText('README.md')).toBeInTheDocument()
    expect(screen.queryByText('baz')).not.toBeInTheDocument()
  })

  test('every tab has a title attribute with full path', () => {
    setupTabs([
      { filePath: '/Users/example/projects/foo/index.ts', fileName: 'index.ts' },
      { filePath: '/Users/example/projects/bar/main.py', fileName: 'main.py' },
    ])

    render(<CanvasTabBar />)

    const tabs = screen.getAllByRole('tab')
    expect(tabs[0]).toHaveAttribute('title', '/Users/example/projects/foo/index.ts')
    expect(tabs[1]).toHaveAttribute('title', '/Users/example/projects/bar/main.py')
  })

  test('escalates to grandparent when parent folders also collide', () => {
    setupTabs([
      { filePath: '/Users/example/alpha/src/utils.ts', fileName: 'utils.ts' },
      { filePath: '/Users/example/beta/src/utils.ts', fileName: 'utils.ts' },
    ])

    render(<CanvasTabBar />)

    // Both show utils.ts as primary
    const utilsTexts = screen.getAllByText('utils.ts')
    expect(utilsTexts).toHaveLength(2)

    // Parent "src" collides — secondary escalates to grandparent/parent
    expect(screen.getByText('alpha/src')).toBeInTheDocument()
    expect(screen.getByText('beta/src')).toBeInTheDocument()
  })

  test('close button aria-label includes disambiguator', () => {
    setupTabs([
      { filePath: '/Users/example/projects/foo/CLAUDE.md', fileName: 'CLAUDE.md' },
      { filePath: '/Users/example/projects/bar/CLAUDE.md', fileName: 'CLAUDE.md' },
    ])

    render(<CanvasTabBar />)

    expect(screen.getByRole('button', { name: 'Close CLAUDE.md (foo)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Close CLAUDE.md (bar)' })).toBeInTheDocument()
  })
})

// ── Unit tests for getTabDisplayLabels ──────────────────────────

describe('getTabDisplayLabels', () => {
  const makeTab = (id: string, filePath: string, fileName: string): TabState => ({
    id,
    filePath,
    fileName,
    extension: fileName.split('.').pop() ?? '',
    mode: 'code' as CanvasMode,
    isDirty: false,
    htmlContent: null,
  })

  test('returns primary only when no collisions', () => {
    const tabs = [
      makeTab('1', '/a/foo.ts', 'foo.ts'),
      makeTab('2', '/b/bar.ts', 'bar.ts'),
    ]
    const labels = getTabDisplayLabels(tabs)
    expect(labels.get('1')).toEqual({ primary: 'foo.ts' })
    expect(labels.get('2')).toEqual({ primary: 'bar.ts' })
  })

  test('adds secondary parent on collision', () => {
    const tabs = [
      makeTab('1', '/projects/foo/index.ts', 'index.ts'),
      makeTab('2', '/projects/bar/index.ts', 'index.ts'),
    ]
    const labels = getTabDisplayLabels(tabs)
    expect(labels.get('1')).toEqual({ primary: 'index.ts', secondary: 'foo' })
    expect(labels.get('2')).toEqual({ primary: 'index.ts', secondary: 'bar' })
  })

  test('walks up to grandparent when parents also collide', () => {
    const tabs = [
      makeTab('1', '/alpha/src/utils.ts', 'utils.ts'),
      makeTab('2', '/beta/src/utils.ts', 'utils.ts'),
    ]
    const labels = getTabDisplayLabels(tabs)
    expect(labels.get('1')).toEqual({ primary: 'utils.ts', secondary: 'alpha/src' })
    expect(labels.get('2')).toEqual({ primary: 'utils.ts', secondary: 'beta/src' })
  })

  test('handles 3-way collision with unique parents', () => {
    const tabs = [
      makeTab('1', '/a/x/file.md', 'file.md'),
      makeTab('2', '/b/y/file.md', 'file.md'),
      makeTab('3', '/c/z/file.md', 'file.md'),
    ]
    const labels = getTabDisplayLabels(tabs)
    expect(labels.get('1')).toEqual({ primary: 'file.md', secondary: 'x' })
    expect(labels.get('2')).toEqual({ primary: 'file.md', secondary: 'y' })
    expect(labels.get('3')).toEqual({ primary: 'file.md', secondary: 'z' })
  })

  test('single tab always returns primary only', () => {
    const tabs = [makeTab('1', '/deep/nested/path/file.ts', 'file.ts')]
    const labels = getTabDisplayLabels(tabs)
    expect(labels.get('1')).toEqual({ primary: 'file.ts' })
  })
})
