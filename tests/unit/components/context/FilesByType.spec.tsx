/**
 * FilesByType unit tests — renders non-empty kind sections in order, shows
 * basename-only titles (no directory path fragments), opens files via the canvas
 * store, collapses a section, and surfaces the empty / error states.
 *
 * Source: PLAN-right-sidebar-redesign-2026-06-04 D4 (TASK-003);
 * updated by TFD-2026-06-13-rail-file-titles (path chip removed — titles are
 * clean basenames everywhere per the "no file parts in the UI" directive).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'

const openFileMock = vi.fn()
vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: (selector: (s: { openFile: typeof openFileMock }) => unknown) =>
    selector({ openFile: openFileMock }),
}))

import { FilesByType } from '@/components/context/FilesByType'
import { useRailUiStore } from '@/stores/railUiStore'
import type { FileEntry } from '@/hooks/useProjectFiles'

const f = (
  name: string,
  path: string,
  subpath: string,
  kind: FileEntry['kind'],
): FileEntry => ({ name, path, subpath, kind })

const byType: Record<FileEntry['kind'], FileEntry[]> = {
  doc: [
    f('playbook.md', '/p/playbook.md', '', 'doc'),
    f('post.md', '/p/blog/post.md', 'blog', 'doc'),
  ],
  artifact: [f('dash.html', '/p/dash.html', '', 'artifact')],
  image: [f('hero.png', '/p/media/hero.png', 'media', 'image')],
  video: [],
  audio: [],
  data: [f('metrics.csv', '/p/metrics.csv', '', 'data')],
  other: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(invoke).mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  })
  useRailUiStore.getState().reset()
})

describe('FilesByType', () => {
  it('renders non-empty kind sections in order (Docs first), hides empty kinds', () => {
    render(<FilesByType byType={byType} isLoading={false} error={null} />)

    const labels = screen.getAllByText(/^(Docs|Artifacts|Images|Videos|Audio|Data|Other)$/)
    expect(labels.map((l) => l.textContent)).toEqual(['Docs', 'Artifacts', 'Images', 'Data'])
    // empty kinds absent
    expect(screen.queryByText('Videos')).not.toBeInTheDocument()
    expect(screen.queryByText('Audio')).not.toBeInTheDocument()
  })

  it('shows only the basename for nested files — never a directory path fragment', () => {
    render(<FilesByType byType={byType} isLoading={false} error={null} />)
    // Nested files render their clean basename...
    expect(screen.getByText('post.md')).toBeInTheDocument()
    expect(screen.getByText('hero.png')).toBeInTheDocument()
    // ...and the directory path fragment is NOT shown anywhere (chip removed).
    expect(screen.queryByText('media/')).not.toBeInTheDocument()
    expect(screen.queryByText('blog/')).not.toBeInTheDocument()
  })

  it('opens a doc in the canvas document editor on click', () => {
    render(<FilesByType byType={byType} isLoading={false} error={null} />)
    fireEvent.click(screen.getByText('playbook.md'))
    expect(openFileMock).toHaveBeenCalledWith('/p/playbook.md', 'document')
  })

  it('collapses a section when its header is clicked', () => {
    render(<FilesByType byType={byType} isLoading={false} error={null} />)
    expect(screen.getByText('playbook.md')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Docs'))
    expect(screen.queryByText('playbook.md')).not.toBeInTheDocument()
  })

  it('renders the empty state when no files exist', () => {
    const empty = {
      doc: [], artifact: [], image: [], video: [], audio: [], data: [], other: [],
    } as Record<FileEntry['kind'], FileEntry[]>
    render(<FilesByType byType={empty} isLoading={false} error={null} />)
    expect(screen.getByText('No files yet')).toBeInTheDocument()
  })

  it('renders the error state', () => {
    const empty = {
      doc: [], artifact: [], image: [], video: [], audio: [], data: [], other: [],
    } as Record<FileEntry['kind'], FileEntry[]>
    render(<FilesByType byType={empty} isLoading={false} error="Project folder not found" />)
    expect(screen.getByText('Project folder not found')).toBeInTheDocument()
  })

  it('keeps the Docs count in the header', () => {
    render(<FilesByType byType={byType} isLoading={false} error={null} />)
    const docsHeader = screen.getByText('Docs').closest('button')!
    expect(within(docsHeader).getByText('2')).toBeInTheDocument()
  })

  it('opens an Orion file action menu on right-click and copies paths', async () => {
    render(<FilesByType byType={byType} isLoading={false} error={null} />)
    const row = screen.getByText('post.md').closest('button')!

    expect(fireEvent.contextMenu(row, { clientX: 120, clientY: 160 })).toBe(false)

    const menu = await screen.findByTestId('file-action-menu')
    expect(within(menu).getByText('Open')).toBeInTheDocument()
    expect(within(menu).getByText('Show in Finder')).toBeInTheDocument()
    expect(within(menu).getByText('Copy path')).toBeInTheDocument()
    expect(within(menu).getByText('Copy relative path')).toBeInTheDocument()

    fireEvent.click(within(menu).getByText('Copy relative path'))
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('blog/post.md')
    })
  })

  it('uses the native Finder IPC for local file action menu reveal', async () => {
    render(<FilesByType byType={byType} isLoading={false} error={null} />)
    const row = screen.getByText('post.md').closest('button')!

    fireEvent.contextMenu(row, { clientX: 120, clientY: 160 })
    const menu = await screen.findByTestId('file-action-menu')
    fireEvent.click(within(menu).getByText('Show in Finder'))

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('reveal_in_finder', {
        path: '/p/blog',
      })
    })
  })
})
