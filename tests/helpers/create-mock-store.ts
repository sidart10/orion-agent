/**
 * Zustand-compatible mock store factory for tests.
 *
 * Production code uses Zustand stores in two ways:
 *   1. As React hooks:  `const { foo } = useXxxStore()`
 *   2. As standalone:   `useXxxStore.getState().foo`
 *
 * A plain `vi.fn().mockReturnValue({...})` only supports #1.
 * This factory creates mocks that support both patterns.
 *
 * Usage in test files:
 * ```ts
 * const { createMockStore } = vi.hoisted(() => import('../helpers/create-mock-store'))
 *
 * vi.mock('@/stores/projectStore', () => ({
 *   useProjectStore: createMockStore({
 *     allProjects: [],
 *     isLoading: false,
 *     setCurrentProjectId: vi.fn(),
 *   }),
 * }))
 * ```
 *
 * Or in setup.tsx (global fallback):
 * ```ts
 * vi.mock('@/stores/projectStore', () => ({
 *   useProjectStore: createMockStore({ ... }),
 * }))
 * ```
 */
import { vi } from 'vitest'

export function createMockStore<T extends Record<string, unknown>>(defaultState: T) {
  let currentState = { ...defaultState }

  const getState = vi.fn(() => currentState)
  const setState = vi.fn((partial: Partial<T> | ((s: T) => Partial<T>)) => {
    if (typeof partial === 'function') {
      currentState = { ...currentState, ...partial(currentState) }
    } else {
      currentState = { ...currentState, ...partial }
    }
  })
  const subscribe = vi.fn(() => vi.fn()) // returns unsubscribe
  const destroy = vi.fn()

  // The hook function — called as useXxxStore() in React components
  const hook = vi.fn(() => currentState) as ReturnType<typeof vi.fn> & {
    getState: typeof getState
    setState: typeof setState
    subscribe: typeof subscribe
    destroy: typeof destroy
    _replaceState: (newState: Partial<T>) => void
  }

  // Attach Zustand API methods
  hook.getState = getState
  hook.setState = setState
  hook.subscribe = subscribe
  hook.destroy = destroy

  // Test utility: replace state and update what both hook() and getState() return
  hook._replaceState = (newState: Partial<T>) => {
    currentState = { ...currentState, ...newState }
  }

  return hook
}
