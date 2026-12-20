/**
 * useProjectFiles unit tests — bounded recursive scan, ignore filters, cap +
 * truncation log, by-type bucket counts, nested subpath capture, hasInstructions.
 *
 * Source: PLAN-right-sidebar-redesign-2026-06-04 §5/§6 (TASK-001).
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'

// --- Mocks (before imports) ---------------------------------------------------
vi.mock('@tauri-apps/plugin-fs', () => ({
  readDir: vi.fn(),
  exists: vi.fn(),
  watch: vi.fn().mockResolvedValue(vi.fn()),
}))

vi.mock('@tauri-apps/api/path', () => ({
  BaseDirectory: { Home: 1 },
}))

vi.mock('@/lib/path-service', () => ({
  getHomeDir: vi.fn().mockReturnValue('/Users/test'),
  resolveTilde: vi.fn((p: string) => p.replace(/^~/, '/Users/test')),
  isPathServiceReady: vi.fn().mockReturnValue(true),
}))

// Treat all test paths as absolute (readDir called without baseDir).
vi.mock('@/lib/para/project-path', () => ({
  isAbsoluteProjectPath: vi.fn().mockReturnValue(true),
}))

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

import { useProjectFiles } from '@/hooks/useProjectFiles'
import { readDir, exists } from '@tauri-apps/plugin-fs'
import type { DirEntry } from '@tauri-apps/plugin-fs'
import { logger } from '@/lib/logger'

// --- Fixtures -----------------------------------------------------------------
const ROOT = '/project'
const file = (name: string): DirEntry =>
  ({ name, isDirectory: false, isFile: true, isSymlink: false }) as DirEntry
const dir = (name: string): DirEntry =>
  ({ name, isDirectory: true, isFile: false, isSymlink: false }) as DirEntry

/** A small project tree with nested media + an ignored dir + infra YAML. */
function mockTreeReadDir() {
  vi.mocked(readDir).mockImplementation(async (path) => {
    switch (path) {
      case ROOT:
        return [
          file('CLAUDE.md'),
          file('launch-week-playbook.md'),
          file('task-dashboard.html'),
          file('launch-metrics.csv'),
          file('_meta.yaml'), // ignored
          dir('node_modules'), // ignored
          dir('media'),
          dir('blog'),
        ]
      case `${ROOT}/media`:
        return [file('hero-orion.png'), file('launch-teaser.mp4')]
      case `${ROOT}/blog`:
        return [file('post-1.md')]
      // node_modules should never be walked; guard if it is.
      case `${ROOT}/node_modules`:
        return [file('leaked.js')]
      default:
        return []
    }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(exists).mockResolvedValue(true)
  vi.mocked(readDir).mockResolvedValue([])
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useProjectFiles', () => {
  it('buckets files by type across the whole tree (recursion)', async () => {
    mockTreeReadDir()
    const { result } = renderHook(() => useProjectFiles(ROOT))

    await waitFor(() => expect(result.current.isLoading).toBe(false))

    const { byType } = result.current
    // docs aggregate from root + nested blog/, CLAUDE.md excluded
    expect(byType.doc.map((f) => f.name).sort()).toEqual([
      'launch-week-playbook.md',
      'post-1.md',
    ])
    expect(byType.artifact.map((f) => f.name)).toEqual(['task-dashboard.html'])
    expect(byType.image.map((f) => f.name)).toEqual(['hero-orion.png'])
    expect(byType.video.map((f) => f.name)).toEqual(['launch-teaser.mp4'])
    expect(byType.data.map((f) => f.name)).toEqual(['launch-metrics.csv'])
    expect(byType.audio).toHaveLength(0)
    expect(byType.other).toHaveLength(0)
  })

  it('reports hasInstructions for root CLAUDE.md and excludes it from Docs', async () => {
    mockTreeReadDir()
    const { result } = renderHook(() => useProjectFiles(ROOT))
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    expect(result.current.hasInstructions).toBe(true)
    expect(result.current.byType.doc.some((f) => f.name === 'CLAUDE.md')).toBe(false)
  })

  it('captures the relative subpath for nested files', async () => {
    mockTreeReadDir()
    const { result } = renderHook(() => useProjectFiles(ROOT))
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    const hero = result.current.byType.image[0]
    expect(hero.subpath).toBe('media')
    expect(hero.path).toBe('/project/media/hero-orion.png')

    const rootDoc = result.current.byType.doc.find((f) => f.name === 'launch-week-playbook.md')!
    expect(rootDoc.subpath).toBe('')
    expect(rootDoc.path).toBe('/project/launch-week-playbook.md')
  })

  it('applies ignore filters (_*.yaml, node_modules never walked)', async () => {
    mockTreeReadDir()
    const { result } = renderHook(() => useProjectFiles(ROOT))
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    const allNames = Object.values(result.current.byType).flat().map((f) => f.name)
    expect(allNames).not.toContain('_meta.yaml')
    expect(allNames).not.toContain('leaked.js') // inside node_modules
    // node_modules dir was never read
    expect(readDir).not.toHaveBeenCalledWith(`${ROOT}/node_modules`)
  })

  it('exposes top-level folders (post-ignore) and root files', async () => {
    mockTreeReadDir()
    const { result } = renderHook(() => useProjectFiles(ROOT))
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    expect(result.current.folders.map((d) => d.name).sort()).toEqual(['blog', 'media'])
    // rootFiles excludes CLAUDE.md + ignored, nested files not included
    expect(result.current.rootFiles.map((f) => f.name).sort()).toEqual([
      'launch-metrics.csv',
      'launch-week-playbook.md',
      'task-dashboard.html',
    ])
  })

  it('sets an error and empties state when the folder does not exist', async () => {
    vi.mocked(exists).mockResolvedValue(false)
    const { result } = renderHook(() => useProjectFiles(ROOT))
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    expect(result.current.error).toBe('Project folder not found')
    expect(Object.values(result.current.byType).flat()).toHaveLength(0)
    expect(result.current.hasInstructions).toBe(false)
  })

  it('is idle (not loading) with a null project path', async () => {
    const { result } = renderHook(() => useProjectFiles(null))
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(Object.values(result.current.byType).flat()).toHaveLength(0)
    expect(readDir).not.toHaveBeenCalled()
  })

  it('caps the walk at 1000 files and logs a truncation warning (no silent cap)', async () => {
    const many = Array.from({ length: 1500 }, (_, i) => file(`doc-${i}.md`))
    vi.mocked(readDir).mockImplementation(async (path) =>
      path === ROOT ? many : [],
    )

    const { result } = renderHook(() => useProjectFiles(ROOT))
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    const total = Object.values(result.current.byType).flat().length
    expect(total).toBeLessThanOrEqual(1000)
    expect(total).toBeGreaterThan(0)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('scan truncated'),
    )
  })

  it('caps recursion depth (files below depth 6 are not scanned)', async () => {
    // Chain: /project -> L1 -> L2 -> ... each dir holds one file + the next dir.
    vi.mocked(readDir).mockImplementation(async (path) => {
      if (path === ROOT) return [dir('L1')]
      const m = /\/(L\d+)$/.exec(path as string)
      if (m) {
        const n = Number(m[1].slice(1))
        return [file(`f-${n}.md`), ...(n < 9 ? [dir(`L${n + 1}`)] : [])]
      }
      return []
    })

    const { result } = renderHook(() => useProjectFiles(ROOT))
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    const names = result.current.byType.doc.map((f) => f.name)
    // L1..L6 dirs are read (depth 1..6); L7+ never enqueued.
    expect(names).toContain('f-6.md')
    expect(names).not.toContain('f-7.md')
  })
})
