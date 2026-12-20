/**
 * useResourceFiles Hook Tests
 *
 * Tests for the hook that lists files in a Resources subdirectory:
 * - Returns file entries from readDir
 * - Handles loading state
 * - Handles errors gracefully
 * - Supports manual refresh
 * - Sorts files by modification time (newest first)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'

// Mock Tauri fs plugin
const mockReadDir = vi.fn()
const mockStat = vi.fn()
vi.mock('@tauri-apps/plugin-fs', () => ({
  readDir: (...args: unknown[]) => mockReadDir(...args),
  stat: (...args: unknown[]) => mockStat(...args),
  exists: vi.fn().mockResolvedValue(true),
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), debug: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

import { useResourceFiles } from '@/hooks/useResourceFiles'

describe('useResourceFiles', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('starts in loading state', () => {
    mockReadDir.mockReturnValue(new Promise(() => {})) // never resolves
    const { result } = renderHook(() => useResourceFiles('/test/Resources/media/images'))
    expect(result.current.loading).toBe(true)
    expect(result.current.files).toEqual([])
  })

  it('returns file entries after loading', async () => {
    const entries = [
      { name: 'photo1.png', isFile: true, isDirectory: false },
      { name: 'photo2.jpg', isFile: true, isDirectory: false },
    ]
    mockReadDir.mockResolvedValue(entries)
    mockStat.mockResolvedValue({ size: 1024, mtime: new Date('2026-03-10') })

    const { result } = renderHook(() => useResourceFiles('/test/Resources/media/images'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.files).toHaveLength(2)
    expect(result.current.files[0].name).toBe('photo1.png')
    expect(result.current.error).toBeNull()
  })

  it('filters out directories, returning only files', async () => {
    const entries = [
      { name: 'photo1.png', isFile: true, isDirectory: false },
      { name: 'subdir', isFile: false, isDirectory: true },
    ]
    mockReadDir.mockResolvedValue(entries)
    mockStat.mockResolvedValue({ size: 500, mtime: new Date('2026-03-10') })

    const { result } = renderHook(() => useResourceFiles('/test/Resources/media'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.files).toHaveLength(1)
    expect(result.current.files[0].name).toBe('photo1.png')
  })

  it('handles errors gracefully', async () => {
    mockReadDir.mockRejectedValue(new Error('Directory not found'))

    const { result } = renderHook(() => useResourceFiles('/nonexistent'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.files).toEqual([])
    expect(result.current.error).toBe('Directory not found')
  })

  it('supports manual refresh', async () => {
    mockReadDir.mockResolvedValue([])
    mockStat.mockResolvedValue({ size: 0, mtime: new Date() })

    const { result } = renderHook(() => useResourceFiles('/test/dir'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    // Now add files and refresh
    mockReadDir.mockResolvedValue([
      { name: 'new-file.md', isFile: true, isDirectory: false },
    ])

    await act(async () => {
      await result.current.refresh()
    })

    expect(result.current.files).toHaveLength(1)
  })

  // Bug 1: empty path guard
  it('returns empty files immediately when directoryPath is empty string', async () => {
    const { result } = renderHook(() => useResourceFiles(''))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.files).toEqual([])
    expect(result.current.error).toBeNull()
    // readDir must NOT be called with empty string
    expect(mockReadDir).not.toHaveBeenCalled()
  })

  // Bug 3: hidden files and dotfiles filtered out
  it('filters out _meta.yaml, dotfiles, and other hidden files', async () => {
    const entries = [
      { name: 'photo.png', isFile: true, isDirectory: false },
      { name: '_meta.yaml', isFile: true, isDirectory: false },
      { name: '_index.yaml', isFile: true, isDirectory: false },
      { name: '_queue.yaml', isFile: true, isDirectory: false },
      { name: 'tasks.yaml', isFile: true, isDirectory: false },
      { name: '.DS_Store', isFile: true, isDirectory: false },
      { name: '.hidden-file', isFile: true, isDirectory: false },
      { name: 'Thumbs.db', isFile: true, isDirectory: false },
      { name: 'readme.md', isFile: true, isDirectory: false },
    ]
    mockReadDir.mockResolvedValue(entries)
    mockStat.mockResolvedValue({ size: 512, mtime: new Date('2026-03-10') })

    const { result } = renderHook(() => useResourceFiles('/test/Resources/notes'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    // Only photo.png and readme.md should survive filtering
    expect(result.current.files).toHaveLength(2)
    const names = result.current.files.map(f => f.name)
    expect(names).toContain('photo.png')
    expect(names).toContain('readme.md')
    expect(names).not.toContain('_meta.yaml')
    expect(names).not.toContain('.DS_Store')
    expect(names).not.toContain('tasks.yaml')
  })

  it('filters out entries with null name', async () => {
    const entries = [
      { name: 'valid.txt', isFile: true, isDirectory: false },
      { name: null, isFile: true, isDirectory: false },
    ]
    mockReadDir.mockResolvedValue(entries)
    mockStat.mockResolvedValue({ size: 100, mtime: new Date('2026-03-10') })

    const { result } = renderHook(() => useResourceFiles('/test/dir'))

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.files).toHaveLength(1)
    expect(result.current.files[0].name).toBe('valid.txt')
  })
})
