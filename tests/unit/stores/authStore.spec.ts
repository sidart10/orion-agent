import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useAuthStore } from '@/stores/authStore'

vi.mock('@/lib/firebase/auth', () => ({ firebaseSignOut: vi.fn() }))
// The signOut lifecycle invokes clear_firebase_auth directly and validates a
// receipt echoing its binding (attemptId/generation) — return a valid one.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: any) =>
    cmd === 'clear_firebase_auth'
      ? {
          attemptId: args.attemptId,
          requestedGeneration: args.generation,
          readyGeneration: 1,
          status: 'ready',
        }
      : undefined,
  ),
}))
vi.mock('@/lib/ipc/vault', () => ({ clearActiveVault: vi.fn() }))
vi.mock('@/lib/path-service', () => ({ clearVaultRoot: vi.fn(), isPathServiceReady: vi.fn(() => true) }))
vi.mock('@/lib/store-reset', () => ({ resetAllStores: vi.fn() }))

describe('authStore: deviceLinked', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: null, loading: false, error: null, idToken: null, deviceLinked: false })
  })

  it('has deviceLinked false initially', () => {
    expect(useAuthStore.getState().deviceLinked).toBe(false)
  })

  it('setDeviceLinked(true) sets deviceLinked to true', () => {
    useAuthStore.getState().setDeviceLinked(true)
    expect(useAuthStore.getState().deviceLinked).toBe(true)
  })

  it('setDeviceLinked(false) sets deviceLinked to false', () => {
    useAuthStore.getState().setDeviceLinked(true)
    useAuthStore.getState().setDeviceLinked(false)
    expect(useAuthStore.getState().deviceLinked).toBe(false)
  })

  it('signOut resets deviceLinked to false', async () => {
    useAuthStore.setState({ deviceLinked: true })
    await useAuthStore.getState().signOut()
    expect(useAuthStore.getState().deviceLinked).toBe(false)
  })
})
