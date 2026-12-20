/**
 * Video batch scanner tests.
 *
 * T2 canvas polish: generated file-backed videos open as artifact tabs instead
 * of detached Video/VideoGrid widgets.
 */

import { renderHook } from '@testing-library/react'
import { vi, describe, test, expect, beforeEach } from 'vitest'
import { useCanvasToolInterceptor } from '@/hooks/useCanvasToolInterceptor'
import { useCanvasStore } from '@/stores/canvasStore'
import type { ActivityItem, ToolItem } from '@/components/chat/activity-types'

vi.mock('@/lib/canvas', () => ({
  getExtension: (name: string) => {
    const parts = name.split('.')
    return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : ''
  },
  getCanvasMode: (ext: string) => {
    const modes: Record<string, string> = {
      png: 'image',
      jpg: 'image',
      mp4: 'video',
      webm: 'video',
      mov: 'video',
    }
    return modes[ext] ?? null
  },
  isCanvasEditable: () => false,
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

vi.mock('@/lib/canvas/artifact-persistence', () => ({
  saveArtifact: vi.fn().mockResolvedValue('art_123'),
  getArtifact: vi.fn().mockResolvedValue(null),
  searchArtifacts: vi.fn().mockResolvedValue([]),
}))

function resetStore() {
  useCanvasStore.getState().reset()
}

function makeToolItem(overrides: Partial<ToolItem> & { name: string }): ToolItem {
  return {
    id: `tool_${Date.now()}_${Math.random()}`,
    type: 'tool',
    timestamp: Date.now(),
    status: 'complete',
    ...overrides,
  }
}

function makeMediaBashResult(paths: string[], type = 'video'): string {
  return JSON.stringify({
    orion_action: 'media',
    success: true,
    type,
    paths,
  })
}

describe('Video batch scanner in useCanvasToolInterceptor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetStore()
  })

  test('1 video path opens one video artifact tab', () => {
    const stream: ActivityItem[] = [
      makeToolItem({
        name: 'Bash',
        isError: false,
        result: makeMediaBashResult(['/output/clip.mp4']),
      }),
    ]

    renderHook(() => useCanvasToolInterceptor(stream))

    const state = useCanvasStore.getState()
    expect(state.mode).toBe('video')
    expect(state.activeFile?.filePath).toBe('/output/clip.mp4')
    expect(state.openTabs).toHaveLength(1)
    expect(state.openTabs[0]).toMatchObject({
      fileName: 'clip.mp4',
      mode: 'video',
    })
  })

  test('2+ video paths open video artifact tabs and activate the latest', () => {
    const stream: ActivityItem[] = [
      makeToolItem({
        name: 'Bash',
        isError: false,
        result: makeMediaBashResult([
          '/output/video1.mp4',
          '/output/video2.mp4',
          '/output/video3.webm',
        ]),
      }),
    ]

    renderHook(() => useCanvasToolInterceptor(stream))

    const state = useCanvasStore.getState()
    expect(state.openTabs.map((tab) => [tab.fileName, tab.mode])).toEqual([
      ['video1.mp4', 'video'],
      ['video2.mp4', 'video'],
      ['video3.webm', 'video'],
    ])
    expect(state.activeFile?.filePath).toBe('/output/video3.webm')
  })

  test('mixed media batch opens image and video artifacts separately', () => {
    const stream: ActivityItem[] = [
      makeToolItem({
        name: 'Bash',
        isError: false,
        result: makeMediaBashResult([
          '/output/photo.png',
          '/output/clip.mp4',
        ], 'mixed'),
      }),
    ]

    renderHook(() => useCanvasToolInterceptor(stream))

    const state = useCanvasStore.getState()
    expect(state.openTabs.map((tab) => [tab.fileName, tab.mode])).toEqual([
      ['photo.png', 'image'],
      ['clip.mp4', 'video'],
    ])
    expect(state.activeFile?.filePath).toBe('/output/clip.mp4')
  })

  test('non-video extensions are not included in video batch', () => {
    const stream: ActivityItem[] = [
      makeToolItem({
        name: 'Bash',
        isError: false,
        result: makeMediaBashResult([
          '/output/doc.pdf',
          '/output/clip.mp4',
        ], 'media'),
      }),
    ]

    renderHook(() => useCanvasToolInterceptor(stream))

    const state = useCanvasStore.getState()
    expect(state.openTabs).toHaveLength(1)
    expect(state.openTabs[0]).toMatchObject({
      fileName: 'clip.mp4',
      mode: 'video',
    })
  })

  test('error Bash results are skipped', () => {
    const stream: ActivityItem[] = [
      makeToolItem({
        name: 'Bash',
        isError: true,
        result: makeMediaBashResult(['/output/clip.mp4']),
      }),
    ]

    renderHook(() => useCanvasToolInterceptor(stream))

    expect(useCanvasStore.getState().openTabs).toHaveLength(0)
  })
})
