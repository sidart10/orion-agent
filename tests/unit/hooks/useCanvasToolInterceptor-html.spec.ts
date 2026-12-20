import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasToolInterceptor } from '@/hooks/useCanvasToolInterceptor'
import { useCanvasStore } from '@/stores/canvasStore'
import type { ActivityItem, ToolItem } from '@/components/chat/activity-types'

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

vi.mock('@/lib/canvas/artifact-persistence', () => ({
  saveArtifact: vi.fn().mockResolvedValue('artifact-1'),
  getArtifact: vi.fn().mockResolvedValue(null),
  searchArtifacts: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/lib/path-service', () => ({ resolveVaultPath: (path: string) => path }))

function canvasTool(id: string, rawInput: Record<string, unknown>): ToolItem {
  return {
    id,
    type: 'tool',
    name: 'mcp__canvas__canvas',
    status: 'complete',
    timestamp: Date.now(),
    rawInput,
  }
}

describe('useCanvasToolInterceptor HTML boundary', () => {
  beforeEach(() => useCanvasStore.getState().reset())

  it('opens generated HTML from the unified Canvas tool', () => {
    const items: ActivityItem[] = [
      canvasTool('html-1', { action: 'html', html: '<main>Launch</main>', title: 'Launch' }),
    ]

    renderHook(() => useCanvasToolInterceptor(items))

    const state = useCanvasStore.getState()
    expect(state.mode).toBe('htmlpreview')
    expect(state.openTabs[0]?.htmlContent).toBe('<main>Launch</main>')
  })

  it('opens existing files through the same unified tool', () => {
    const items: ActivityItem[] = [
      canvasTool('file-1', { action: 'open_file', filePath: '/tmp/report.md' }),
    ]

    renderHook(() => useCanvasToolInterceptor(items))

    expect(useCanvasStore.getState().activeFile?.filePath).toBe('/tmp/report.md')
    expect(useCanvasStore.getState().mode).toBe('document')
  })

  it('ignores schema-renderer actions', () => {
    const items: ActivityItem[] = [
      canvasTool('legacy-1', { action: 'render_widget', spec: { root: 'legacy' } }),
    ]

    renderHook(() => useCanvasToolInterceptor(items))

    expect(useCanvasStore.getState().isCanvasOpen).toBe(false)
  })

  it('does not process the same completion twice', async () => {
    const item = canvasTool('html-dedup', {
      action: 'html',
      html: '<main>One</main>',
      title: 'One',
    })
    const { rerender } = renderHook(
      ({ items }: { items: ActivityItem[] }) => useCanvasToolInterceptor(items),
      { initialProps: { items: [item] } },
    )

    rerender({ items: [item, item] })
    await waitFor(() => expect(useCanvasStore.getState().openTabs).toHaveLength(1))
  })
})
