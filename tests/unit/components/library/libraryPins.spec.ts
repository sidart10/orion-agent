/**
 * Library pins — store toggle (optimistic + rollback) and the
 * entityFolderPath normalizer (the `para_*.path` = `_meta.yaml` FILE gotcha).
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'

const mockSetLibraryPin = vi.fn()
const mockListLibraryPins = vi.fn()

vi.mock('@/lib/ipc/library', () => ({
  listLibraryPins: (...a: unknown[]) => mockListLibraryPins(...a),
  setLibraryPin: (...a: unknown[]) => mockSetLibraryPin(...a),
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}))

import { useLibraryStore } from '@/stores/libraryStore'
import { entityFolderPath } from '@/components/library/useLibraryData'

describe('entityFolderPath', () => {
  test('strips _meta.yaml and absolutizes to the PARA segment', () => {
    expect(
      entityFolderPath('/Users/example/Orion/vaults/u1/Projects/board-deck/_meta.yaml'),
    ).toBe('Projects/board-deck')
  })

  test('handles already-relative folder paths', () => {
    expect(entityFolderPath('Areas/health')).toBe('Areas/health')
  })

  test('windows separators normalize', () => {
    expect(
      entityFolderPath('C:\\Orion\\vaults\\u1\\Resources\\notes\\_meta.yaml'),
    ).toBe('Resources/notes')
  })
})

describe('libraryStore.togglePin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useLibraryStore.setState({ pins: [], pinsLoaded: true })
  })

  test('pin: optimistic add then server list replaces', async () => {
    const serverList = [
      { pinType: 'folder', path: 'Projects/x', pinnedAt: '2026-06-09T00:00:00Z' },
    ]
    mockSetLibraryPin.mockResolvedValue(serverList)

    await useLibraryStore.getState().togglePin('folder', 'Projects/x', true)

    expect(mockSetLibraryPin).toHaveBeenCalledWith('folder', 'Projects/x', true)
    expect(useLibraryStore.getState().pins).toEqual(serverList)
    expect(useLibraryStore.getState().isPinned('folder', 'Projects/x')).toBe(true)
  })

  test('unpin removes from state', async () => {
    useLibraryStore.setState({
      pins: [{ pinType: 'folder', path: 'Projects/x', pinnedAt: 't' }],
    })
    mockSetLibraryPin.mockResolvedValue([])

    await useLibraryStore.getState().togglePin('folder', 'Projects/x', false)

    expect(useLibraryStore.getState().pins).toEqual([])
    expect(useLibraryStore.getState().isPinned('folder', 'Projects/x')).toBe(false)
  })

  test('rollback on IPC failure', async () => {
    mockSetLibraryPin.mockRejectedValue(new Error('vault offline'))

    await useLibraryStore.getState().togglePin('folder', 'Projects/x', true)

    expect(useLibraryStore.getState().pins).toEqual([])
  })
})
