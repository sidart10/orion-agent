/**
 * Onboarding Tour Store — Phase 3 Tests (Tour Simplification)
 *
 * Tests the simplification from 6 tour phases to 2 (tour-tasks + tour-chat).
 * Covers:
 * - ONBOARDING_PHASES reduced to 4 entries
 * - REQUIRED_PHASES reduced to 2 entries
 * - TOUR_STEP_PHASES reduced to 2 entries
 * - v2 retired phase migration in deserializeState
 * - v3 constants (prefix, count)
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'

// Mock the IPC preferences before importing store
vi.mock('@/lib/ipc/preferences', () => ({
  getPreference: vi.fn().mockResolvedValue(null),
  setPreference: vi.fn().mockResolvedValue(undefined),
}))

// Mock sonner toast
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import {
  useOnboardingTourStore,
  ONBOARDING_PHASES,
  REQUIRED_PHASES,
} from '@/stores/onboardingTourStore'
import type { OnboardingPhase } from '@/stores/onboardingTourStore'
import {
  TOUR_STEP_PHASES,
  ONBOARDING_V2_TASK_COUNT,
  ONBOARDING_V3_TASK_PREFIX,
  ONBOARDING_V3_TASK_COUNT,
} from '@/lib/onboarding/constants'

// ── Constants Tests ─────────────────────────────────────────────────────

describe('constants.ts — v3 tour simplification', () => {
  it('TOUR_STEP_PHASES contains exactly 2 phases', () => {
    expect(TOUR_STEP_PHASES).toEqual(['tour-tasks', 'tour-chat'])
  })

  it('TOUR_STEP_PHASES is readonly', () => {
    // TypeScript enforces this at compile time; runtime check that it's an array
    expect(Array.isArray(TOUR_STEP_PHASES)).toBe(true)
    expect(TOUR_STEP_PHASES).toHaveLength(2)
  })

  it('ONBOARDING_V2_TASK_COUNT is preserved for backward compat', () => {
    expect(ONBOARDING_V2_TASK_COUNT).toBe(9)
  })

  it('ONBOARDING_V3_TASK_PREFIX is defined', () => {
    expect(ONBOARDING_V3_TASK_PREFIX).toBe('task_onboard_v3_')
  })

  it('ONBOARDING_V3_TASK_COUNT is 9', () => {
    expect(ONBOARDING_V3_TASK_COUNT).toBe(9)
  })
})

// ── Store Constants Tests ───────────────────────────────────────────────

describe('onboardingTourStore — phase arrays', () => {
  it('ONBOARDING_PHASES has exactly 4 entries', () => {
    expect(ONBOARDING_PHASES).toEqual([
      'welcome',
      'tour-tasks',
      'tour-chat',
      'complete',
    ])
  })

  it('ONBOARDING_PHASES does not contain retired phases', () => {
    const retired = ['tour-skills', 'tour-agents', 'tour-connectors', 'tour-resources']
    for (const phase of retired) {
      expect(ONBOARDING_PHASES).not.toContain(phase)
    }
  })

  it('REQUIRED_PHASES has exactly 2 entries', () => {
    expect(REQUIRED_PHASES.size).toBe(2)
    expect(REQUIRED_PHASES.has('tour-tasks')).toBe(true)
    expect(REQUIRED_PHASES.has('tour-chat')).toBe(true)
  })

  it('REQUIRED_PHASES does not contain retired phases', () => {
    const retired = ['tour-skills', 'tour-agents', 'tour-connectors', 'tour-resources']
    for (const phase of retired) {
      expect(REQUIRED_PHASES.has(phase as OnboardingPhase)).toBe(false)
    }
  })
})

// ── Deserialization Migration Tests ─────────────────────────────────────

describe('onboardingTourStore — v2 retired phase migration', () => {
  beforeEach(() => {
    useOnboardingTourStore.getState().reset()
  })

  // Helper: simulate hydration with a specific persisted JSON
  async function hydrateWith(json: string) {
    const { getPreference } = await import('@/lib/ipc/preferences')
    vi.mocked(getPreference).mockResolvedValueOnce(json)
    // Reset hydration state so hydrate() runs again
    useOnboardingTourStore.setState({ _isHydrated: false })
    await useOnboardingTourStore.getState().hydrate()
  }

  it('migrates currentPhase from retired phase to tour-chat', async () => {
    const persisted = JSON.stringify({
      isSeeded: true,
      isSkipped: false,
      isComplete: false,
      welcomeShown: true,
      tourActive: true,
      displayName: 'Test User',
      currentPhase: 'tour-agents',
      completedPhases: ['welcome', 'tour-tasks', 'tour-skills'],
      projectId: 'proj_123',
    })

    await hydrateWith(persisted)

    const state = useOnboardingTourStore.getState()
    expect(state.currentPhase).toBe('tour-chat')
  })

  it('strips retired phases from completedPhases', async () => {
    const persisted = JSON.stringify({
      isSeeded: true,
      isSkipped: false,
      isComplete: false,
      welcomeShown: true,
      tourActive: true,
      displayName: null,
      currentPhase: 'tour-connectors',
      completedPhases: ['welcome', 'tour-tasks', 'tour-skills', 'tour-agents'],
      projectId: null,
    })

    await hydrateWith(persisted)

    const state = useOnboardingTourStore.getState()
    const phases = Array.from(state.completedPhases)
    expect(phases).not.toContain('tour-skills')
    expect(phases).not.toContain('tour-agents')
    expect(phases).not.toContain('tour-connectors')
    expect(phases).not.toContain('tour-resources')
  })

  it('preserves valid phases (welcome, tour-tasks) during migration', async () => {
    const persisted = JSON.stringify({
      isSeeded: true,
      isSkipped: false,
      isComplete: false,
      welcomeShown: true,
      tourActive: true,
      displayName: null,
      currentPhase: 'tour-resources',
      completedPhases: ['welcome', 'tour-tasks', 'tour-skills', 'tour-agents', 'tour-connectors'],
      projectId: null,
    })

    await hydrateWith(persisted)

    const state = useOnboardingTourStore.getState()
    expect(state.completedPhases.has('welcome' as OnboardingPhase)).toBe(true)
    expect(state.completedPhases.has('tour-tasks' as OnboardingPhase)).toBe(true)
  })

  it('does NOT mark user as complete during migration', async () => {
    const persisted = JSON.stringify({
      isSeeded: true,
      isSkipped: false,
      isComplete: false,
      welcomeShown: true,
      tourActive: true,
      displayName: null,
      currentPhase: 'tour-resources',
      completedPhases: ['welcome', 'tour-tasks', 'tour-skills'],
      projectId: null,
    })

    await hydrateWith(persisted)

    const state = useOnboardingTourStore.getState()
    expect(state.isComplete).toBe(false)
  })

  it('preserves isSeeded and projectId during migration', async () => {
    const persisted = JSON.stringify({
      isSeeded: true,
      isSkipped: false,
      isComplete: false,
      welcomeShown: true,
      tourActive: false,
      displayName: 'Alice',
      currentPhase: 'tour-skills',
      completedPhases: ['welcome', 'tour-tasks'],
      projectId: 'proj_onboard',
    })

    await hydrateWith(persisted)

    const state = useOnboardingTourStore.getState()
    expect(state.isSeeded).toBe(true)
    expect(state.projectId).toBe('proj_onboard')
    expect(state.displayName).toBe('Alice')
  })

  it('handles completedPhases with only retired phases (keeps nothing)', async () => {
    const persisted = JSON.stringify({
      isSeeded: true,
      isSkipped: false,
      isComplete: false,
      welcomeShown: true,
      tourActive: true,
      displayName: null,
      currentPhase: 'tour-skills',
      completedPhases: ['tour-skills'],
      projectId: null,
    })

    await hydrateWith(persisted)

    const state = useOnboardingTourStore.getState()
    expect(state.completedPhases.size).toBe(0)
    expect(state.currentPhase).toBe('tour-chat')
  })

  it('does not trigger migration for valid v3 phases', async () => {
    const persisted = JSON.stringify({
      isSeeded: true,
      isSkipped: false,
      isComplete: false,
      welcomeShown: true,
      tourActive: true,
      displayName: null,
      currentPhase: 'tour-chat',
      completedPhases: ['welcome', 'tour-tasks'],
      projectId: null,
    })

    await hydrateWith(persisted)

    const state = useOnboardingTourStore.getState()
    // Should pass through normal deserialization, not migration path
    expect(state.currentPhase).toBe('tour-chat')
    expect(state.completedPhases.has('welcome' as OnboardingPhase)).toBe(true)
    expect(state.completedPhases.has('tour-tasks' as OnboardingPhase)).toBe(true)
  })
})

// ── _advancePhase with new REQUIRED_PHASES ──────────────────────────────

describe('onboardingTourStore — phase advancement with 2 required phases', () => {
  beforeEach(() => {
    useOnboardingTourStore.getState().reset()
  })

  it('completing tour-tasks advances to tour-chat', () => {
    // Start onboarding (sets currentPhase to tour-tasks, adds welcome)
    useOnboardingTourStore.getState().startOnboarding()
    expect(useOnboardingTourStore.getState().currentPhase).toBe('tour-tasks')

    // Complete tour-tasks
    useOnboardingTourStore.getState().completePhase('tour-tasks')

    const state = useOnboardingTourStore.getState()
    expect(state.currentPhase).toBe('tour-chat')
    expect(state.isComplete).toBe(false)
  })

  it('completing both tour-tasks and tour-chat marks onboarding complete', () => {
    useOnboardingTourStore.getState().startOnboarding()
    useOnboardingTourStore.getState().completePhase('tour-tasks')
    useOnboardingTourStore.getState().completePhase('tour-chat')

    const state = useOnboardingTourStore.getState()
    expect(state.isComplete).toBe(true)
    expect(state.currentPhase).toBe('complete')
    expect(state.tourActive).toBe(false)
  })

  it('completing tour-chat first then tour-tasks also marks complete', () => {
    useOnboardingTourStore.getState().startOnboarding()
    useOnboardingTourStore.getState().completePhase('tour-chat')

    // After tour-chat, tour-tasks is still required
    expect(useOnboardingTourStore.getState().isComplete).toBe(false)

    useOnboardingTourStore.getState().completePhase('tour-tasks')
    expect(useOnboardingTourStore.getState().isComplete).toBe(true)
  })
})
