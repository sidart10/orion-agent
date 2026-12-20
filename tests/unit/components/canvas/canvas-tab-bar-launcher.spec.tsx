/**
 * CanvasTabBar — Tool-Panel Launcher Tests (Track C2, 2026-06-01)
 *
 * Covers the heterogeneous tab row + the `+` launcher menu:
 *   - the launcher renders the 6 typed panel types
 *   - selecting a launcher item calls openToolPanel(type)
 *   - a tool-panel tab renders BESIDE an artifact tab in ONE row (VAL-C2-1)
 *
 * Kept separate from canvas-tab-bar.spec.tsx so the C1 tab-bar suite stays
 * unchanged.
 */

import { render, screen } from '@testing-library/react'
import { describe, test, expect, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { useCanvasStore, TOOL_PANEL_LABELS } from '@/stores/canvasStore'
import type { ToolPanelType } from '@/stores/canvasStore'

import CanvasTabBar from '@/components/canvas/CanvasTabBar'

function resetStore() {
  useCanvasStore.getState().reset()
}

describe('CanvasTabBar tool-panel launcher (Track C2)', () => {
  beforeEach(resetStore)

  test('C2-COMP-001: launcher button renders once two tabs exist', () => {
    // One artifact tab + one tool-panel tab → the row (and launcher) surfaces.
    useCanvasStore.getState().openFile('/path/to/a.md', 'document')
    useCanvasStore.getState().openToolPanel('diff')

    render(<CanvasTabBar />)
    expect(screen.getByTestId('canvas-launcher')).toBeInTheDocument()
  })

  test('C2-COMP-002: launcher menu lists the WORKING panel types only', async () => {
    // Visual-pass decision 2026-06-05: terminal/files/plan are unbuilt stubs
    // and are trimmed from the launcher until each panel is actually built.
    const user = userEvent.setup()
    useCanvasStore.getState().openFile('/path/to/a.md', 'document')
    useCanvasStore.getState().openToolPanel('diff')

    render(<CanvasTabBar />)
    await user.click(screen.getByTestId('canvas-launcher'))

    const working: ToolPanelType[] = ['preview', 'diff', 'background-tasks']
    for (const type of working) {
      const item = screen.getByTestId(`launcher-item-${type}`)
      expect(item).toBeInTheDocument()
      expect(item).toHaveTextContent(TOOL_PANEL_LABELS[type])
    }
    const unbuilt: ToolPanelType[] = ['terminal', 'files', 'plan']
    for (const type of unbuilt) {
      expect(
        screen.queryByTestId(`launcher-item-${type}`),
      ).not.toBeInTheDocument()
    }
  })

  test('C2-COMP-003: selecting a launcher item opens that panel type', async () => {
    const user = userEvent.setup()
    useCanvasStore.getState().openFile('/path/to/a.md', 'document')
    // Open a working panel first so the row is visible.
    useCanvasStore.getState().openToolPanel('diff')

    render(<CanvasTabBar />)
    await user.click(screen.getByTestId('canvas-launcher'))
    await user.click(screen.getByTestId('launcher-item-background-tasks'))

    const tabs = useCanvasStore.getState().openTabs
    const panelTab = tabs.find((t) => t.toolPanelType === 'background-tasks')
    expect(panelTab).toBeDefined()
    expect(useCanvasStore.getState().activeTabId).toBe(panelTab!.id)
  })

  test('C2-COMP-004: heterogeneous row — artifact + tool-panel tabs coexist (VAL-C2-1)', () => {
    useCanvasStore.getState().openFile('/path/to/notes.md', 'document')
    useCanvasStore.getState().openToolPanel('diff')

    render(<CanvasTabBar />)

    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(2)

    const kinds = tabs.map((t) => t.getAttribute('data-tab-kind'))
    expect(kinds).toContain('artifact')
    expect(kinds).toContain('tool-panel')

    // The artifact tab shows its file name; the tool-panel its type label.
    expect(screen.getByText('notes.md')).toBeInTheDocument()
    expect(screen.getByText('Diff')).toBeInTheDocument()
  })
})
