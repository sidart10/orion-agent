/**
 * Unit tests for useProjectDir hook.
 * Tests resolution of active project directory from session + project stores.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useProjectDir } from '@/hooks/useProjectDir'
import { useSessionStore } from '@/stores/sessionStore'
import { useProjectStore } from '@/stores/projectStore'
import * as pathService from '@/lib/path-service'

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: vi.fn(),
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: vi.fn(),
}))

vi.mock('@/lib/path-service', () => ({
  getHomeDir: vi.fn(() => '/Users/test'),
  isPathServiceReady: vi.fn(() => true),
}))

describe('useProjectDir', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns null when no active session', () => {
    vi.mocked(useSessionStore).mockImplementation((selector: any) =>
      selector({ activeSession: null })
    )
    vi.mocked(useProjectStore).mockImplementation((selector: any) =>
      selector({ allProjects: [] })
    )

    const { result } = renderHook(() => useProjectDir())
    expect(result.current).toBeNull()
  })

  it('returns null when session has no projectId', () => {
    vi.mocked(useSessionStore).mockImplementation((selector: any) =>
      selector({ activeSession: { id: 's1', conversationId: 'c1' } })
    )
    vi.mocked(useProjectStore).mockImplementation((selector: any) =>
      selector({ allProjects: [] })
    )

    const { result } = renderHook(() => useProjectDir())
    expect(result.current).toBeNull()
  })

  it('returns null when project not found in store', () => {
    vi.mocked(useSessionStore).mockImplementation((selector: any) =>
      selector({ activeSession: { projectId: 'proj_missing' } })
    )
    vi.mocked(useProjectStore).mockImplementation((selector: any) =>
      selector({ allProjects: [{ id: 'proj_other', path: 'Orion/projects/other' }] })
    )

    const { result } = renderHook(() => useProjectDir())
    expect(result.current).toBeNull()
  })

  it('returns absolute path when project exists', () => {
    vi.mocked(useSessionStore).mockImplementation((selector: any) =>
      selector({ activeSession: { projectId: 'proj_web' } })
    )
    vi.mocked(useProjectStore).mockImplementation((selector: any) =>
      selector({
        allProjects: [
          { id: 'proj_web', path: 'Orion/projects/website-redesign' },
        ],
      })
    )

    const { result } = renderHook(() => useProjectDir())
    expect(result.current).toBe('/Users/test/Orion/projects/website-redesign')
  })

  it('returns null when path service not ready', () => {
    vi.mocked(useSessionStore).mockImplementation((selector: any) =>
      selector({ activeSession: { projectId: 'proj_web' } })
    )
    vi.mocked(useProjectStore).mockImplementation((selector: any) =>
      selector({
        allProjects: [{ id: 'proj_web', path: 'Orion/projects/web' }],
      })
    )
    vi.mocked(pathService.isPathServiceReady).mockReturnValue(false)

    const { result } = renderHook(() => useProjectDir())
    expect(result.current).toBeNull()
  })
})
