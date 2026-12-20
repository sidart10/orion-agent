/**
 * Gallery Store — Project Association Tests
 * Phase 3: Project Association UI
 *
 * Tests the setArtifactProject action added to galleryStore.
 *
 * @see src/stores/galleryStore.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from '@testing-library/react'

// =============================================================================
// Mock Setup
// =============================================================================

const mockListArtifacts = vi.fn()
const mockUpdateArtifactProject = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/canvas/artifact-persistence', () => ({
  listArtifacts: (...args: unknown[]) => mockListArtifacts(...args),
  deleteArtifact: vi.fn(),
  updateArtifactProject: (...args: unknown[]) => mockUpdateArtifactProject(...args),
}))

vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: {
    getState: () => ({ setWidget: vi.fn() }),
  },
  switchCanvasSession: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/stores/layoutStore', () => ({
  useLayoutStore: {
    getState: () => ({ setViewMode: vi.fn() }),
    subscribe: vi.fn(() => () => {}),
  },
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      recentSessions: [],
      activeSession: null,
      setActiveSession: vi.fn(),
    }),
  },
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: {
    getState: () => ({ exitProjectView: vi.fn() }),
  },
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
}))

import { useGalleryStore } from '@/stores/galleryStore'
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts'

// =============================================================================
// Test Data
// =============================================================================

const NOW = '2026-03-14T12:00:00.000Z'

function makeArtifact(overrides: Partial<CanvasArtifact> = {}): CanvasArtifact {
  return {
    id: 'art_test001',
    name: 'Test Dashboard',
    description: 'A test artifact',
    spec: '{"root":"card-1","elements":{"card-1":{"type":"Card","props":{"title":"Test"}}}}',
    thumbnail: null,
    tags: 'test',
    projectId: null,
    sourceConversationId: 'conv_source_001',
    isArchived: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

// =============================================================================
// Tests
// =============================================================================

describe('galleryStore — project association', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useGalleryStore.setState({
      artifacts: [
        makeArtifact({ id: 'art_001', name: 'Alpha', projectId: null }),
        makeArtifact({ id: 'art_002', name: 'Beta', projectId: 'proj_old' }),
        makeArtifact({ id: 'art_003', name: 'Gamma', projectId: null }),
      ],
      search: '',
      loading: false,
      activeProjectFilter: null,
      activeArtifact: null,
    })
  })

  // ---------------------------------------------------------------------------
  // setArtifactProject
  // ---------------------------------------------------------------------------

  describe('setArtifactProject', () => {
    it('is a function on the store', () => {
      expect(typeof useGalleryStore.getState().setArtifactProject).toBe('function')
    })

    it('calls updateArtifactProject with correct arguments', async () => {
      await act(async () => {
        await useGalleryStore.getState().setArtifactProject('art_001', 'proj_new')
      })

      expect(mockUpdateArtifactProject).toHaveBeenCalledWith('art_001', 'proj_new')
    })

    it('updates local artifact state with new projectId', async () => {
      await act(async () => {
        await useGalleryStore.getState().setArtifactProject('art_001', 'proj_assigned')
      })

      const artifact = useGalleryStore.getState().artifacts.find((a) => a.id === 'art_001')
      expect(artifact?.projectId).toBe('proj_assigned')
    })

    it('does not modify other artifacts', async () => {
      await act(async () => {
        await useGalleryStore.getState().setArtifactProject('art_001', 'proj_assigned')
      })

      const beta = useGalleryStore.getState().artifacts.find((a) => a.id === 'art_002')
      const gamma = useGalleryStore.getState().artifacts.find((a) => a.id === 'art_003')
      expect(beta?.projectId).toBe('proj_old')
      expect(gamma?.projectId).toBeNull()
    })

    it('supports unassigning (setting to null)', async () => {
      await act(async () => {
        await useGalleryStore.getState().setArtifactProject('art_002', null)
      })

      expect(mockUpdateArtifactProject).toHaveBeenCalledWith('art_002', null)
      const artifact = useGalleryStore.getState().artifacts.find((a) => a.id === 'art_002')
      expect(artifact?.projectId).toBeNull()
    })

    it('also updates activeArtifact if it matches the modified artifact', async () => {
      const active = makeArtifact({ id: 'art_001', name: 'Alpha', projectId: null })
      useGalleryStore.setState({ activeArtifact: active })

      await act(async () => {
        await useGalleryStore.getState().setArtifactProject('art_001', 'proj_active')
      })

      expect(useGalleryStore.getState().activeArtifact?.projectId).toBe('proj_active')
    })
  })
})
