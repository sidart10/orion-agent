'use client'

/**
 * Onboarding Tour Store (v3 — simplified phases)
 *
 * Phase-based onboarding flow for Orion Agent.
 * Persists to user_preferences table via IPC.
 *
 * 2-step tour: Tasks -> Chat
 * Uses Next/Back/Done buttons (user-controlled advancement).
 *
 * Includes v1, v1.5, v2-beta, and v2-retired migration guards in deserializeState.
 */

import { create } from 'zustand'
import { toast } from 'sonner'
import { getPreference, setPreference } from '@/lib/ipc/preferences'

// ── Types ────────────────────────────────────────────────────────────

export type OnboardingPhase =
  | 'welcome'
  | 'tour-tasks'
  | 'tour-skills'
  | 'tour-agents'
  | 'tour-connectors'
  | 'tour-resources'
  | 'tour-chat'
  | 'complete'

/** Ordered list of all onboarding phases. */
export const ONBOARDING_PHASES: OnboardingPhase[] = [
  'welcome',
  'tour-tasks',
  'tour-chat',
  'complete',
]

/** Phases that must be completed for onboarding to finish. */
export const REQUIRED_PHASES: ReadonlySet<OnboardingPhase> = new Set([
  'tour-tasks',
  'tour-chat',
])

// ── v1 Step IDs (migration detection only) ──────────────────────────

const V1_STEP_IDS = new Set<string>([
  'drag-task',
  'edit-task',
  'execute-task',
  'active-session',
  'connect-gmail',
  'create-task-chat',
  'explore-features',
])

// ── v1.5 Phase Names (migration detection only) ─────────────────────

const V1_5_PHASES = new Set<string>([
  'tour-command-center',
  'tour-automations',
  'tour-projects',
])

// ── v2 Beta Phase Names (migration detection only) ──────────────────

const V2_BETA_PHASES = new Set<string>([
  'chat-create-project', 'chat-connect-gmail', 'project-overview',
  'execute-email-task', 'execute-automation', 'creative-tasks',
])

// ── v2 Retired Phase Names (migration detection only) ────────────────
const V2_RETIRED_PHASES = new Set<string>([
  'tour-skills', 'tour-agents', 'tour-connectors', 'tour-resources',
])

// ── State & Actions ──────────────────────────────────────────────────

interface OnboardingTourState {
  // Lifecycle
  isSeeded: boolean
  isSkipped: boolean
  isComplete: boolean
  welcomeShown: boolean
  tourActive: boolean

  // User
  displayName: string | null

  // Phase progress
  currentPhase: OnboardingPhase | null
  completedPhases: Set<OnboardingPhase>

  // Project
  projectId: string | null

  // Hydration (ephemeral — not persisted)
  _isHydrated: boolean
}

interface OnboardingTourActions {
  completePhase: (phase: OnboardingPhase) => void
  completeOnboarding: () => void
  skipPhase: () => void
  startOnboarding: () => void
  setDisplayName: (name: string) => void
  markWelcomeShown: () => void
  skipTour: () => void
  pauseTour: () => void
  resumeTour: () => void
  hydrate: () => Promise<void>
  reset: () => void
}

const PREFERENCE_KEY = 'onboarding_tour'

const initialState: OnboardingTourState = {
  isSeeded: false,
  isSkipped: false,
  isComplete: false,
  welcomeShown: false,
  tourActive: false,
  displayName: null,
  currentPhase: null,
  completedPhases: new Set(),
  projectId: null,
  _isHydrated: false,
}

// Module-level — deduplicates concurrent hydrate() calls from
// OnboardingGate (child effect) and DatabaseProvider (parent effect).
let _hydratePromise: Promise<void> | null = null
let _hydrateGeneration = 0

// ── Persistence Helpers ──────────────────────────────────────────────

interface PersistedTourState {
  isSeeded: boolean
  isSkipped: boolean
  isComplete: boolean
  welcomeShown: boolean
  tourActive: boolean
  displayName: string | null
  currentPhase: OnboardingPhase | null
  completedPhases: OnboardingPhase[]
  projectId: string | null
}

function serializeState(state: OnboardingTourState): string {
  const persisted: PersistedTourState = {
    isSeeded: state.isSeeded,
    isSkipped: state.isSkipped,
    isComplete: state.isComplete,
    welcomeShown: state.welcomeShown,
    tourActive: state.tourActive,
    displayName: state.displayName,
    currentPhase: state.currentPhase,
    completedPhases: Array.from(state.completedPhases),
    projectId: state.projectId,
  }
  return JSON.stringify(persisted)
}

function deserializeState(json: string): Partial<OnboardingTourState> {
  const parsed = JSON.parse(json) as Record<string, unknown>

  // ── v1 migration guard ──────────────────────────────────────────
  // If persisted JSON contains old v1 step IDs in completedSteps,
  // the user completed the v1 tour. Mark as complete and skip.
  const rawCompletedSteps = parsed.completedSteps
  if (Array.isArray(rawCompletedSteps) && rawCompletedSteps.some((s) => V1_STEP_IDS.has(s))) {
    return {
      isSeeded: true,
      isSkipped: false,
      isComplete: true,
      welcomeShown: true,
      tourActive: false,
      displayName: (parsed.displayName as string | null) ?? null,
      currentPhase: null,
      completedPhases: new Set(),
      projectId: (parsed.projectId as string | null) ?? null,
    }
  }

  // ── v1.5 migration guard ────────────────────────────────────────
  // Users who started v1.5 onboarding have old phase names
  // (tour-command-center, tour-automations, tour-projects).
  // Mark them complete — they already saw most of the tour.
  const completedPhasesArr = Array.isArray(parsed.completedPhases)
    ? (parsed.completedPhases as string[])
    : []
  const hasV1_5Phases =
    (parsed.currentPhase && V1_5_PHASES.has(parsed.currentPhase as string)) ||
    completedPhasesArr.some((p) => V1_5_PHASES.has(p))

  // Also catch old v2 beta phase names

  const hasV2BetaPhases =
    (parsed.currentPhase && V2_BETA_PHASES.has(parsed.currentPhase as string)) ||
    completedPhasesArr.some((p) => V2_BETA_PHASES.has(p))

  if (hasV1_5Phases || hasV2BetaPhases) {
    return {
      isSeeded: true,
      isSkipped: false,
      isComplete: true,
      welcomeShown: true,
      tourActive: false,
      displayName: (parsed.displayName as string | null) ?? null,
      currentPhase: null,
      completedPhases: new Set(),
      projectId: (parsed.projectId as string | null) ?? null,
    }
  }

  // ── v2 Retired phases migration guard ──────────────────────────
  // Users who started v2 onboarding with 6 phases (tour-skills, tour-agents,
  // tour-connectors, tour-resources) need phase cleanup after simplification to 2 phases.
  const hasRetiredPhases =
    (parsed.currentPhase && V2_RETIRED_PHASES.has(parsed.currentPhase as string)) ||
    completedPhasesArr.some((p) => V2_RETIRED_PHASES.has(p))

  if (hasRetiredPhases) {
    // Strip retired phases from completedPhases, keep only valid ones
    const validPhases = completedPhasesArr.filter(
      (p): p is OnboardingPhase => !V2_RETIRED_PHASES.has(p) && ONBOARDING_PHASES.includes(p as OnboardingPhase)
    )
    return {
      isSeeded: true,
      isSkipped: (parsed.isSkipped as boolean) ?? false,
      isComplete: (parsed.isComplete as boolean) ?? false,
      welcomeShown: (parsed.welcomeShown as boolean) ?? true,
      tourActive: (parsed.tourActive as boolean) ?? false,
      displayName: (parsed.displayName as string | null) ?? null,
      // Snap currentPhase to 'tour-chat' if it was a retired phase
      currentPhase: V2_RETIRED_PHASES.has(parsed.currentPhase as string)
        ? 'tour-chat'
        : (parsed.currentPhase as OnboardingPhase | null) ?? null,
      completedPhases: new Set(validPhases),
      projectId: (parsed.projectId as string | null) ?? null,
    }
  }

  // ── Corrupted state recovery ───────────────────────────────────
  // Bug in early v2: _advancePhase snapped currentPhase back to 'welcome'
  // when 'welcome' wasn't in completedPhases. If persisted state has
  // currentPhase='welcome' with tourActive=true, restart the tour cleanly.
  if (parsed.currentPhase === 'welcome' && parsed.tourActive === true) {
    const welcomeSet = new Set<OnboardingPhase>(['welcome'])
    return {
      isSeeded: true,
      isSkipped: false,
      isComplete: false,
      welcomeShown: true,
      tourActive: true,
      displayName: (parsed.displayName as string | null) ?? null,
      currentPhase: 'tour-tasks' as OnboardingPhase,
      completedPhases: welcomeSet,
      projectId: (parsed.projectId as string | null) ?? null,
    }
  }

  // ── v2 deserialization ──────────────────────────────────────────
  const typedParsed = parsed as Partial<PersistedTourState>

  // Ensure 'welcome' is in completedPhases if tour has started
  // (startOnboarding now adds it, but old persisted data may not have it)
  const rawPhases = (typedParsed.completedPhases ?? []).filter((p: string) =>
    ONBOARDING_PHASES.includes(p as OnboardingPhase)
  )
  const completedSet = new Set(rawPhases)
  if (
    typedParsed.currentPhase?.startsWith('tour-') ||
    typedParsed.isComplete
  ) {
    completedSet.add('welcome')
  }

  return {
    isSeeded: typedParsed.isSeeded ?? false,
    isSkipped: typedParsed.isSkipped ?? false,
    isComplete: typedParsed.isComplete ?? false,
    welcomeShown: typedParsed.welcomeShown ?? false,
    tourActive: typedParsed.tourActive ?? false,
    displayName: typedParsed.displayName ?? null,
    currentPhase: typedParsed.currentPhase ?? null,
    completedPhases: completedSet,
    projectId: typedParsed.projectId ?? null,
  }
}

// ── Store ────────────────────────────────────────────────────────────

export const useOnboardingTourStore = create<OnboardingTourState & OnboardingTourActions>(
  (set, get) => ({
    ...initialState,

    // ── Phase Actions ────────────────────────────────────────────

    startOnboarding: () => {
      // Mark 'welcome' as completed so _advancePhase won't snap back to it
      const updated = new Set(get().completedPhases)
      updated.add('welcome')
      set({ tourActive: true, currentPhase: 'tour-tasks', completedPhases: updated })
      _persist(get())
    },

    completePhase: (phase: OnboardingPhase) => {
      _advancePhase(phase, get, set)
    },

    completeOnboarding: () => {
      set({ isComplete: true, tourActive: false, currentPhase: 'complete' })
      _persist(get())
    },

    skipPhase: () => {
      set({ isSkipped: true, tourActive: false, currentPhase: null })
      _persist(get())
    },

    // ── Preserved Actions ────────────────────────────────────────

    setDisplayName: (name: string) => {
      set({ displayName: name })
      setPreference('display_name', name).catch(() => {})
      _persist(get())
    },

    markWelcomeShown: () => {
      set({ welcomeShown: true })
      _persist(get())
    },

    skipTour: () => {
      get().skipPhase()
    },

    pauseTour: () => {
      set({ tourActive: false })
      _persist(get())
    },

    resumeTour: () => {
      set({ tourActive: true })
      _persist(get())
    },

    hydrate: async () => {
      if (get()._isHydrated) return
      if (_hydratePromise) return _hydratePromise
      _hydratePromise = (async () => {
        const generation = ++_hydrateGeneration
        try {
          const json = await getPreference(PREFERENCE_KEY)
          if (json) {
            const restored = deserializeState(json)
            if (generation !== _hydrateGeneration) return
            set({ ...restored, _isHydrated: true })
          } else {
            if (generation !== _hydrateGeneration) return
            set({ _isHydrated: true })
          }
        } catch {
          if (generation !== _hydrateGeneration) return
          set({ _isHydrated: true })
        } finally {
          if (generation === _hydrateGeneration) _hydratePromise = null
        }
      })()
      return _hydratePromise
    },

    reset: () => {
      _hydrateGeneration++
      set({ ...initialState, completedPhases: new Set(), _isHydrated: false })
      _hydratePromise = null
      setPreference(PREFERENCE_KEY, '').catch(() => {})
    },
  })
)

// ── Private Helpers ──────────────────────────────────────────────────

function _persist(state: OnboardingTourState): void {
  setPreference(PREFERENCE_KEY, serializeState(state)).catch(() => {})
}

/** Marks phase done and advances to next. */
function _advancePhase(
  phase: OnboardingPhase,
  get: () => OnboardingTourState & OnboardingTourActions,
  set: (partial: Partial<OnboardingTourState>) => void
): void {
  const { completedPhases } = get()
  const updated = new Set(completedPhases)
  updated.add(phase)

  // Check if all required phases are done
  const allRequiredDone = [...REQUIRED_PHASES].every((p) => updated.has(p))
  const wasAlreadyComplete = get().isComplete

  // Find next incomplete phase (skip 'complete' — it's a terminal state)
  const nextPhase = ONBOARDING_PHASES.find((p) => p !== 'complete' && !updated.has(p)) ?? null

  const isDone = allRequiredDone

  set({
    completedPhases: updated,
    currentPhase: isDone ? 'complete' : nextPhase,
    isComplete: isDone,
    tourActive: isDone ? false : get().tourActive,
  })
  _persist(get())

  // Fire completion toast on first transition to done
  if (isDone && !wasAlreadyComplete) {
    toast.success('Onboarding complete. Orion is ready.')
  }
}

// ── Selectors ────────────────────────────────────────────────────────

export const selectCompletedCount = (state: OnboardingTourState & OnboardingTourActions) =>
  state.completedPhases.size
