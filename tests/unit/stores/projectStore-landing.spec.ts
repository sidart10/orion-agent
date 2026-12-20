/**
 * Project Store - Landing Page State Tests
 *
 * Tests for the project landing page state transitions:
 * - enterProjectView() sets currentProjectId and isViewingProjectLanding
 * - exitProjectView() clears isViewingProjectLanding but keeps currentProjectId
 * - Transitions between multiple projects
 * - setCurrentProjectId does NOT affect isViewingProjectLanding
 * - Initial state for isViewingProjectLanding
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock dependencies before importing the store
vi.mock('@/lib/para/queries', () => ({
  getActiveProjects: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

import { useProjectStore } from '@/stores/projectStore'

// =============================================================================
// Test Setup
// =============================================================================

describe('Project Store - Landing Page State', () => {
  beforeEach(() => {
    useProjectStore.setState({
      currentProjectId: null,
      isViewingProjectLanding: false,
      allProjects: [],
      isLoading: false,
      error: null,
    })
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // ===========================================================================
  // Initial State
  // ===========================================================================

  describe('Initial State', () => {
    it('has isViewingProjectLanding = false initially', () => {
      const state = useProjectStore.getState()
      expect(state.isViewingProjectLanding).toBe(false)
    })
  })

  // ===========================================================================
  // enterProjectView
  // ===========================================================================

  describe('enterProjectView', () => {
    it('sets currentProjectId to the given project', () => {
      const { enterProjectView } = useProjectStore.getState()

      enterProjectView('proj_123')

      const state = useProjectStore.getState()
      expect(state.currentProjectId).toBe('proj_123')
    })

    it('sets isViewingProjectLanding to true', () => {
      const { enterProjectView } = useProjectStore.getState()

      enterProjectView('proj_123')

      const state = useProjectStore.getState()
      expect(state.isViewingProjectLanding).toBe(true)
    })

    it('sets both currentProjectId and isViewingProjectLanding together', () => {
      const { enterProjectView } = useProjectStore.getState()

      enterProjectView('proj_abc')

      const state = useProjectStore.getState()
      expect(state.currentProjectId).toBe('proj_abc')
      expect(state.isViewingProjectLanding).toBe(true)
    })

    it('clears any previous error', () => {
      useProjectStore.setState({ error: 'Some previous error' })

      const { enterProjectView } = useProjectStore.getState()
      enterProjectView('proj_123')

      expect(useProjectStore.getState().error).toBeNull()
    })
  })

  // ===========================================================================
  // exitProjectView
  // ===========================================================================

  describe('exitProjectView', () => {
    it('sets isViewingProjectLanding to false', () => {
      // Setup: enter a project view first
      useProjectStore.setState({
        currentProjectId: 'proj_123',
        isViewingProjectLanding: true,
      })

      const { exitProjectView } = useProjectStore.getState()
      exitProjectView()

      expect(useProjectStore.getState().isViewingProjectLanding).toBe(false)
    })

    it('keeps currentProjectId unchanged (for sidebar highlight)', () => {
      useProjectStore.setState({
        currentProjectId: 'proj_123',
        isViewingProjectLanding: true,
      })

      const { exitProjectView } = useProjectStore.getState()
      exitProjectView()

      const state = useProjectStore.getState()
      expect(state.currentProjectId).toBe('proj_123')
      expect(state.isViewingProjectLanding).toBe(false)
    })
  })

  // ===========================================================================
  // State Transitions
  // ===========================================================================

  describe('State Transitions', () => {
    it('enter -> exit -> enter on different project works correctly', () => {
      const store = useProjectStore

      // Enter project A
      store.getState().enterProjectView('proj_A')
      expect(store.getState().currentProjectId).toBe('proj_A')
      expect(store.getState().isViewingProjectLanding).toBe(true)

      // Exit project view
      store.getState().exitProjectView()
      expect(store.getState().currentProjectId).toBe('proj_A')
      expect(store.getState().isViewingProjectLanding).toBe(false)

      // Enter project B
      store.getState().enterProjectView('proj_B')
      expect(store.getState().currentProjectId).toBe('proj_B')
      expect(store.getState().isViewingProjectLanding).toBe(true)
    })

    it('setCurrentProjectId(null) does NOT affect isViewingProjectLanding', () => {
      // Setup: enter project view
      useProjectStore.getState().enterProjectView('proj_123')
      expect(useProjectStore.getState().isViewingProjectLanding).toBe(true)

      // Act: call setCurrentProjectId with null
      useProjectStore.getState().setCurrentProjectId(null)

      // Assert: isViewingProjectLanding is unchanged
      const state = useProjectStore.getState()
      expect(state.currentProjectId).toBeNull()
      expect(state.isViewingProjectLanding).toBe(true)
    })

    it('setCurrentProjectId to a different ID does NOT affect isViewingProjectLanding', () => {
      // Setup: enter project view
      useProjectStore.getState().enterProjectView('proj_A')
      expect(useProjectStore.getState().isViewingProjectLanding).toBe(true)

      // Act: change project ID via the legacy setter
      useProjectStore.getState().setCurrentProjectId('proj_B')

      // Assert: landing flag unchanged, project ID updated
      const state = useProjectStore.getState()
      expect(state.currentProjectId).toBe('proj_B')
      expect(state.isViewingProjectLanding).toBe(true)
    })

    it('entering project view twice in a row updates the project ID', () => {
      useProjectStore.getState().enterProjectView('proj_A')
      useProjectStore.getState().enterProjectView('proj_B')

      const state = useProjectStore.getState()
      expect(state.currentProjectId).toBe('proj_B')
      expect(state.isViewingProjectLanding).toBe(true)
    })

    it('exitProjectView is idempotent', () => {
      useProjectStore.getState().enterProjectView('proj_A')

      useProjectStore.getState().exitProjectView()
      useProjectStore.getState().exitProjectView()
      useProjectStore.getState().exitProjectView()

      const state = useProjectStore.getState()
      expect(state.isViewingProjectLanding).toBe(false)
      expect(state.currentProjectId).toBe('proj_A')
    })
  })
})
