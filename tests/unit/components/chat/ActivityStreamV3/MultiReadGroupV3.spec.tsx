/**
 * MultiReadGroupV3 Component Tests (S4 — Multi-Read Collapse)
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MultiReadGroupV3 } from '@/components/chat/ActivityStreamV3/MultiReadGroupV3'
import type { ToolItem } from '@/components/chat/activity-types'
import type { CollapsedToolGroupItem } from '@/lib/activity-stream/multi-read-collapse'

// Mock IconifyIcon (ToolItemV3 drill-in target uses it)
vi.mock('@iconify/react', () => ({
  Icon: ({ icon, className }: { icon: string; className?: string }) => (
    <span data-testid="iconify-icon" data-icon={icon} className={className} />
  ),
}))

function mkChild(
  id: string,
  filePath: string,
  overrides: Partial<ToolItem> = {},
): ToolItem {
  return {
    id,
    type: 'tool',
    timestamp: Date.now(),
    name: 'Read',
    status: 'complete',
    rawInput: { file_path: filePath },
    result: 'line1\nline2\nline3',
    elapsedSeconds: 0.3,
    ...overrides,
  }
}

function mkGroup(
  children: ToolItem[],
  overrides: Partial<CollapsedToolGroupItem> = {},
): CollapsedToolGroupItem {
  const first = children[0]
  const hasErrors = children.some((c) => c.isError || c.status === 'error')
  return {
    id: `group_Read_${first.id}`,
    type: 'tool',
    timestamp: first.timestamp,
    name: 'Read',
    toolName: 'Read',
    status: hasErrors ? 'error' : 'complete',
    isError: hasErrors,
    startedAt: first.startedAt ?? first.timestamp,
    completedAt: children[children.length - 1].completedAt,
    elapsedSeconds: 1.5,
    totalElapsedSeconds: 1.5,
    hasErrors,
    isCollapsedGroup: true,
    children,
    groupSize: children.length,
    ...overrides,
  }
}

describe('MultiReadGroupV3', () => {
  it('renders parent count and first-path preview with +N', () => {
    const children = Array.from({ length: 6 }, (_, i) =>
      mkChild(`r${i}`, `src/file-${i}.ts`),
    )
    render(<MultiReadGroupV3 group={mkGroup(children)} />)

    expect(screen.getByTestId('multi-read-group')).toBeInTheDocument()
    // count: "6 files"
    expect(screen.getByTestId('multi-read-count')).toHaveTextContent('6 files')
    // preview: first path + "+ 5"
    const preview = screen.getByTestId('multi-read-preview')
    expect(preview).toHaveTextContent('src/file-0.ts')
    expect(preview).toHaveTextContent('+ 5')
  })

  it('uses "searches" unit for Grep groups', () => {
    const children = Array.from({ length: 5 }, (_, i) =>
      mkChild(`g${i}`, `"pattern" in src/`, { name: 'Grep', rawInput: { pattern: 'pattern' } }),
    )
    render(
      <MultiReadGroupV3
        group={mkGroup(children, { name: 'Grep', toolName: 'Grep' })}
      />,
    )

    expect(screen.getByTestId('multi-read-count')).toHaveTextContent('5 searches')
  })

  it('children are hidden until the parent row is toggled open', () => {
    const children = Array.from({ length: 5 }, (_, i) => mkChild(`r${i}`, `src/file-${i}.ts`))
    render(<MultiReadGroupV3 group={mkGroup(children)} />)

    expect(screen.queryByTestId('multi-read-child')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('multi-read-head'))

    expect(screen.getAllByTestId('multi-read-child')).toHaveLength(5)
  })

  it('status dot uses bg-orion-success for a clean group', () => {
    const children = Array.from({ length: 5 }, (_, i) => mkChild(`r${i}`, `src/file-${i}.ts`))
    render(<MultiReadGroupV3 group={mkGroup(children)} />)

    expect(screen.getByTestId('multi-read-dot')).toHaveClass('bg-orion-success')
  })

  it('status dot uses bg-orion-error when a child errored', () => {
    const children = [
      mkChild('r0', 'src/a.ts'),
      mkChild('r1', 'src/b.ts'),
      mkChild('r2', 'src/missing.ts', { isError: true, status: 'error', result: undefined }),
      mkChild('r3', 'src/c.ts'),
      mkChild('r4', 'src/d.ts'),
    ]
    render(<MultiReadGroupV3 group={mkGroup(children)} />)

    expect(screen.getByTestId('multi-read-dot')).toHaveClass('bg-orion-error')
  })

  it('errored child renders red path and em-dash for lines', () => {
    const children = [
      mkChild('r0', 'src/a.ts'),
      mkChild('r1', 'src/b.ts'),
      mkChild('r2', 'src/missing.ts', { isError: true, status: 'error', result: undefined }),
      mkChild('r3', 'src/c.ts'),
      mkChild('r4', 'src/d.ts'),
    ]
    render(<MultiReadGroupV3 group={mkGroup(children)} />)
    fireEvent.click(screen.getByTestId('multi-read-head'))

    // The errored child's path text is red
    const erroredPath = screen.getByText('src/missing.ts')
    expect(erroredPath).toHaveClass('text-orion-error')

    // Its lines column shows the em-dash placeholder, not a fabricated count
    const lineCells = screen.getAllByTestId('multi-read-child-lines')
    expect(lineCells.some((el) => el.textContent === '—')).toBe(true)
  })

  it('derives "N lines" from a string result', () => {
    const children = Array.from({ length: 5 }, (_, i) =>
      mkChild(`r${i}`, `src/file-${i}.ts`, { result: 'a\nb\nc\nd' }),
    )
    render(<MultiReadGroupV3 group={mkGroup(children)} />)
    fireEvent.click(screen.getByTestId('multi-read-head'))

    const lineCells = screen.getAllByTestId('multi-read-child-lines')
    expect(lineCells[0]).toHaveTextContent('4 lines')
  })

  it('omits the lines span entirely when result is not a string and not errored', () => {
    const children = Array.from({ length: 5 }, (_, i) =>
      mkChild(`r${i}`, `src/file-${i}.ts`, { result: undefined }),
    )
    render(<MultiReadGroupV3 group={mkGroup(children)} />)
    fireEvent.click(screen.getByTestId('multi-read-head'))

    expect(screen.queryByTestId('multi-read-child-lines')).not.toBeInTheDocument()
  })

  it('shows only first 5 children with an "N more · show" toggle', () => {
    const children = Array.from({ length: 12 }, (_, i) => mkChild(`r${i}`, `src/file-${i}.ts`))
    render(<MultiReadGroupV3 group={mkGroup(children)} />)
    fireEvent.click(screen.getByTestId('multi-read-head'))

    expect(screen.getAllByTestId('multi-read-child')).toHaveLength(5)

    const showMore = screen.getByTestId('multi-read-show-more')
    expect(showMore).toHaveTextContent('7 more')
    expect(showMore).toHaveTextContent('show')

    fireEvent.click(showMore)

    expect(screen.getAllByTestId('multi-read-child')).toHaveLength(12)
    expect(screen.queryByTestId('multi-read-show-more')).not.toBeInTheDocument()
  })

  it('drilling into a child renders the canonical ToolItemV3 detail', () => {
    const children = Array.from({ length: 5 }, (_, i) => mkChild(`r${i}`, `src/file-${i}.ts`))
    render(<MultiReadGroupV3 group={mkGroup(children)} />)
    fireEvent.click(screen.getByTestId('multi-read-head'))

    // No detail until a child is clicked
    expect(screen.queryByTestId('tool-item-v3')).not.toBeInTheDocument()

    fireEvent.click(screen.getAllByTestId('multi-read-child')[0])

    expect(screen.getByTestId('multi-read-child-detail')).toBeInTheDocument()
    expect(screen.getByTestId('tool-item-v3')).toBeInTheDocument()
  })
})
