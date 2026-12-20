/**
 * Feature Flags - Gradual Rollout Control
 * Phase 2: Concurrent Sessions
 *
 * Controls feature availability for staged rollout:
 * - Internal testing (dev only)
 * - Beta users (opt-in)
 * - General availability (all users)
 *
 * Set via environment variables in `.env.local`:
 * ```
 * NEXT_PUBLIC_ENABLE_DYNAMIC_LIMITS=true
 * NEXT_PUBLIC_ENABLE_TIERED_STORAGE=true
 * ```
 */

import { logger } from '@/lib/logger'

/** Feature flag definitions */
export interface FeatureFlags {
  /** Index signature for dynamic access */
  [key: string]: boolean

  /**
   * Phase 1: Basic concurrent sessions (always enabled)
   * Allows up to 2 concurrent streaming sessions
   */
  CONCURRENT_SESSIONS_V1: boolean

  /**
   * Phase 2: Dynamic session limits based on RAM
   * Calculates max sessions from system resources
   * Requires: CONCURRENT_SESSIONS_V1
   */
  DYNAMIC_SESSION_LIMITS: boolean

  /**
   * Phase 2: Tiered session storage (Hot/Warm/Cold)
   * Enables session serialization and tier promotion/demotion
   * Requires: DYNAMIC_SESSION_LIMITS
   */
  TIERED_SESSION_STORAGE: boolean

  /**
   * Phase 2: Memory pressure watchdog
   * Background monitoring with automatic demotion
   * Requires: TIERED_SESSION_STORAGE
   */
  MEMORY_WATCHDOG: boolean

  /**
   * Epic A2: Floating Permission Queue
   * Replaces inline permission blocks with floating overlay above ChatInput
   * Shows one permission at a time with queue badge for additional pending
   */
  ENABLE_FLOATING_PERMISSIONS: boolean

  /**
   * Message Queue Feature
   * When enabled, SEND events during busy states (sending/streaming) queue
   * messages for auto-send on completion. When disabled, SEND events in
   * busy states are silently ignored (original behavior).
   */
  ENABLE_MESSAGE_QUEUE: boolean

  /**
   * Dev-only: Show completion stats (tokens, cost, duration) in activity stream
   * Default: false (hidden for end users)
   */
  DEV_SHOW_COMPLETION_STATS: boolean

  // Plan B Cleanup: Activity Stream flags removed
  // - ACTIVITY_STREAM_V2: Archived to _archive/ActivityStreamV2
  // - INLINE_ACTIVITY_STREAM: Never shipped, removed
  // - ACTIVITY_STREAM_V3: Now the only implementation (always on)
}

/**
 * Get environment variable with Next.js public prefix
 */
function getEnvFlag(name: string, defaultValue: boolean = false): boolean {
  // Check both formats for flexibility
  const envKey = `NEXT_PUBLIC_${name}`

  // In browser, use window.env or process.env
  if (typeof window !== 'undefined') {
    // Check window.__ENV__ if set by runtime config
    const windowEnv = window.__ENV__
    if (windowEnv?.[envKey] !== undefined) {
      return windowEnv[envKey] === 'true'
    }
  }

  // Check process.env (works in Node and Next.js)
  if (typeof process !== 'undefined' && process.env) {
    const value = process.env[envKey]
    if (value !== undefined) {
      return value === 'true'
    }
  }

  return defaultValue
}

/**
 * Feature flags singleton
 *
 * Phase 2 features are disabled by default for gradual rollout.
 * Enable via environment variables for testing.
 *
 * @example
 * ```typescript
 * import { FEATURES } from '@/lib/feature-flags'
 *
 * if (FEATURES.DYNAMIC_SESSION_LIMITS) {
 *   // Use dynamic limits
 * } else {
 *   // Fallback to Phase 1 hard limit
 * }
 * ```
 */
export const FEATURES: FeatureFlags = {
  // Phase 1: Always enabled (baseline functionality)
  CONCURRENT_SESSIONS_V1: true,

  // Phase 2: Behind flags for staged rollout
  // Default to TRUE for production since Phase 2 is complete
  DYNAMIC_SESSION_LIMITS: getEnvFlag('ENABLE_DYNAMIC_LIMITS', true),
  TIERED_SESSION_STORAGE: getEnvFlag('ENABLE_TIERED_STORAGE', true),
  MEMORY_WATCHDOG: getEnvFlag('ENABLE_MEMORY_WATCHDOG', true),

  // Epic A2: Floating Permission Queue
  // Default to true - new floating overlay above ChatInput
  ENABLE_FLOATING_PERMISSIONS: getEnvFlag('ENABLE_FLOATING_PERMISSIONS', true),

  // Message Queue Feature
  // Default to true - queue messages during busy states for auto-send
  ENABLE_MESSAGE_QUEUE: getEnvFlag('ENABLE_MESSAGE_QUEUE', true),

  // Dev-only: completion stats badge in activity stream
  DEV_SHOW_COMPLETION_STATS: getEnvFlag('DEV_SHOW_COMPLETION_STATS', false),

  // Plan B Cleanup: Activity Stream V3 is now the only implementation
  // Legacy flags removed - see _archive/ for old implementations
}

/**
 * Check if all Phase 2 features are enabled
 */
export function isPhase2Enabled(): boolean {
  return (
    FEATURES.DYNAMIC_SESSION_LIMITS &&
    FEATURES.TIERED_SESSION_STORAGE &&
    FEATURES.MEMORY_WATCHDOG
  )
}

/**
 * Get feature status for debugging/UI
 */
export function getFeatureStatus(): Record<keyof FeatureFlags, boolean> {
  return { ...FEATURES }
}

/**
 * True when running under a test runner.
 *
 * Checks the Jest convention (`NODE_ENV === 'test'`) AND the Vitest runtime
 * signal (`process.env.VITEST === 'true'`). The Vitest check is required because
 * this project's Vitest config runs with `NODE_ENV='development'` — the Next.js /
 * `@vitejs/plugin-react` plugins set it, and `vitest.config.ts` does not override
 * it. Gating only on `NODE_ENV === 'test'` therefore made `setFeatureFlag` /
 * `resetFeatureFlags` silent no-ops, so any test that set a flag to a NON-default
 * value (e.g. `ENABLE_FLOATING_PERMISSIONS=false`) saw the default instead.
 *
 * Neither signal exists in the real app runtime — Next.js statically inlines both
 * as literals at build time (→ `undefined`), so these helpers stay test-only.
 */
function isTestRuntime(): boolean {
  return process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'
}

/**
 * Override feature flags for testing
 * Only available in test environment
 */
export function setFeatureFlag(
  flag: keyof FeatureFlags,
  value: boolean
): void {
  if (!isTestRuntime()) {
    logger.warn('[FeatureFlags] setFeatureFlag() only allowed in test environment')
    return
  }

  ;(FEATURES as Record<string, boolean>)[flag] = value
}

/**
 * Reset all feature flags to defaults
 * Only available in test environment
 */
export function resetFeatureFlags(): void {
  if (!isTestRuntime()) {
    logger.warn('[FeatureFlags] resetFeatureFlags() only allowed in test environment')
    return
  }

  FEATURES.CONCURRENT_SESSIONS_V1 = true
  FEATURES.DYNAMIC_SESSION_LIMITS = getEnvFlag('ENABLE_DYNAMIC_LIMITS', true)
  FEATURES.TIERED_SESSION_STORAGE = getEnvFlag('ENABLE_TIERED_STORAGE', true)
  FEATURES.MEMORY_WATCHDOG = getEnvFlag('ENABLE_MEMORY_WATCHDOG', true)
  FEATURES.ENABLE_FLOATING_PERMISSIONS = getEnvFlag('ENABLE_FLOATING_PERMISSIONS', true)
  FEATURES.ENABLE_MESSAGE_QUEUE = getEnvFlag('ENABLE_MESSAGE_QUEUE', true)
  // Plan B Cleanup: Activity stream flags removed - V3 is always on
}
