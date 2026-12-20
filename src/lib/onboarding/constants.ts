/**
 * Shared onboarding constants
 *
 * Single source of truth for IDs used across tour-steps, detection, and seeder.
 */

import type { OnboardingPhase } from '@/stores/onboardingTourStore'

export const ONBOARDING_PROJECT_ID = 'proj_getting_started'

/** v2 task ID prefix (task_onboard_v2_01 through task_onboard_v2_09) */
export const ONBOARDING_V2_TASK_PREFIX = 'task_onboard_v2_'

/** Total number of v2 onboarding tasks (kept for migration reference) */
export const ONBOARDING_V2_TASK_COUNT = 9

/** v3 task ID prefix */
export const ONBOARDING_V3_TASK_PREFIX = 'task_onboard_v3_'

/** Total number of v3 onboarding tasks */
export const ONBOARDING_V3_TASK_COUNT = 9

/** The 2 tour step phases in order (single source of truth). */
export const TOUR_STEP_PHASES: readonly OnboardingPhase[] = [
  'tour-tasks', 'tour-chat',
] as const
