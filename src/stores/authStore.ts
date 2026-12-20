'use client'

import { create } from 'zustand'
import { trackAuthLifecycleRecoveryBinding } from '@/lib/ipc/credentials'

// =============================================================================
// Types
// =============================================================================

export interface AuthUser {
  uid: string
  email: string | null
  displayName: string | null
  photoURL: string | null
}

export interface AuthLifecycleBinding {
  attemptId: string
  generation: string
}

export interface AuthLifecycleReadyReceipt {
  attemptId: string
  requestedGeneration: string
  readyGeneration: number
  status: 'ready'
}

export type AuthLifecycleFailedPhase =
  | 'cronActivation'
  | 'botActivation'
  | 'registryReopen'
  | 'readyEvent'
  | 'forwardRecovery'

export interface AuthLifecycleDegradation {
  failedPhase: AuthLifecycleFailedPhase
  code: string
  recoveryState: 'scheduled' | 'exhausted'
  retryable: boolean
  message: string
}

export interface AuthLifecycleCommittedDegradedReceipt {
  attemptId: string
  requestedGeneration: string
  committedGeneration: number
  readyGeneration: null
  status: 'committedDegraded'
  degradation: AuthLifecycleDegradation
}

export type AuthLifecycleReceipt =
  | AuthLifecycleReadyReceipt
  | AuthLifecycleCommittedDegradedReceipt

const COMMITTED_CLEAR_FENCE_STORAGE_KEY = 'orion.auth.committed-clear-fence.v1'
type CommittedClearFenceStorageValue = 'pending' | 'firebaseObserved' | 'rustReconciled'
interface CommittedClearFenceProgress {
  firebaseObserved: boolean
  rustReconciled: boolean
}
let volatileCommittedClearFence: CommittedClearFenceProgress | null = null

function decodeCommittedClearFence(
  value: string | null,
): CommittedClearFenceProgress | null {
  if (value === 'pending') return { firebaseObserved: false, rustReconciled: false }
  if (value === 'firebaseObserved') return { firebaseObserved: true, rustReconciled: false }
  if (value === 'rustReconciled') return { firebaseObserved: false, rustReconciled: true }
  // Any non-null marker belongs to this safety boundary. Unknown versions or
  // malformed values must stay fail-closed until both cleanup facts are
  // observed; treating them as absent could resurrect a cleared credential.
  return value === null ? null : { firebaseObserved: false, rustReconciled: false }
}

function readPersistedCommittedClearFence(): {
  readable: boolean
  progress: CommittedClearFenceProgress | null
} {
  try {
    if (typeof window !== 'undefined') {
      return {
        readable: true,
        progress: decodeCommittedClearFence(
          window.localStorage.getItem(COMMITTED_CLEAR_FENCE_STORAGE_KEY),
        ),
      }
    }
  } catch {
    // Callers that authorize a Rust mutation must reject unreadable storage.
  }
  return { readable: false, progress: null }
}

function readCommittedClearFence(): CommittedClearFenceProgress | null {
  const { progress: persisted } = readPersistedCommittedClearFence()
  return mergeCommittedClearFenceProgress(persisted, volatileCommittedClearFence)
}

function mergeCommittedClearFenceProgress(
  persisted: CommittedClearFenceProgress | null,
  volatile: CommittedClearFenceProgress | null,
): CommittedClearFenceProgress | null {
  if (!persisted) return volatile
  if (!volatile) return persisted
  return {
    firebaseObserved: persisted.firebaseObserved
      || volatile.firebaseObserved,
    rustReconciled: persisted.rustReconciled
      || volatile.rustReconciled,
  }
}

function persistCommittedClearFence(progress: CommittedClearFenceProgress): boolean {
  volatileCommittedClearFence = progress
  const value: CommittedClearFenceStorageValue = progress.firebaseObserved
    ? 'firebaseObserved'
    : progress.rustReconciled
      ? 'rustReconciled'
      : 'pending'
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(COMMITTED_CLEAR_FENCE_STORAGE_KEY, value)
      return window.localStorage.getItem(COMMITTED_CLEAR_FENCE_STORAGE_KEY) === value
    }
  } catch {
    // The volatile progress still prevents same-process credential resurrection.
  }
  return false
}

function releaseCommittedClearFence(): void {
  volatileCommittedClearFence = null
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(COMMITTED_CLEAR_FENCE_STORAGE_KEY)
    }
  } catch {
    // A persisted marker that cannot be removed remains fail-closed.
  }
}

export function hasCommittedAuthClearFence(): boolean {
  const persisted = readPersistedCommittedClearFence()
  if (!persisted.readable) return true
  return mergeCommittedClearFenceProgress(
    persisted.progress,
    volatileCommittedClearFence,
  ) !== null
}

export function beginCommittedAuthClearFence(): void {
  const persisted = readPersistedCommittedClearFence()
  const progress = mergeCommittedClearFenceProgress(
    persisted.progress,
    volatileCommittedClearFence,
  )
    ?? { firebaseObserved: false, rustReconciled: false }
  if (persisted.readable && persisted.progress) {
    volatileCommittedClearFence = progress
    return
  }
  if (persistCommittedClearFence(progress)) return
  throw new Error('Cannot continue because durable authentication cleanup storage is unavailable')
}

export function noteCommittedClearFirebaseObserved(): void {
  const progress = readCommittedClearFence()
  if (!progress) return
  const next = { ...progress, firebaseObserved: true }
  if (next.rustReconciled) releaseCommittedClearFence()
  else persistCommittedClearFence(next)
}

export function noteCommittedClearRustReconciled(): void {
  const progress = readCommittedClearFence()
  if (!progress) return
  const next = { ...progress, rustReconciled: true }
  if (next.firebaseObserved) releaseCommittedClearFence()
  else persistCommittedClearFence(next)
}

function requireCommittedClearRustReconciliation(): void {
  const progress = readCommittedClearFence()
  if (!progress) {
    throw new Error('Cannot restore authentication because durable authentication cleanup fence is unavailable')
  }
  if (persistCommittedClearFence({ ...progress, rustReconciled: false })) return
  throw new Error('Cannot continue because durable authentication cleanup storage is unavailable')
}

let lastLifecycleGeneration = 0
let lifecycleTail: Promise<void> = Promise.resolve()
let signOutLifecycle: {
  binding: AuthLifecycleBinding
  barrier?: Promise<AuthLifecycleReceipt>
} | null = null

export function createAuthLifecycleBinding(): AuthLifecycleBinding {
  lastLifecycleGeneration = Math.max(Date.now(), lastLifecycleGeneration + 1)
  return {
    attemptId: crypto.randomUUID(),
    generation: String(lastLifecycleGeneration),
  }
}

export function runSerializedAuthLifecycle<T>(operation: () => Promise<T>): Promise<T> {
  const run = lifecycleTail.then(operation, operation)
  lifecycleTail = run.then(() => undefined, () => undefined)
  return run
}

export function beginSignOutLifecycle(): AuthLifecycleBinding {
  if (!signOutLifecycle) signOutLifecycle = { binding: createAuthLifecycleBinding() }
  return signOutLifecycle.binding
}

export function executeSignOutLifecycle(
  binding: AuthLifecycleBinding,
  operation: () => Promise<AuthLifecycleReceipt>,
): Promise<AuthLifecycleReceipt> {
  if (
    !signOutLifecycle
    || signOutLifecycle.binding.attemptId !== binding.attemptId
    || signOutLifecycle.binding.generation !== binding.generation
  ) {
    throw new Error('Sign-out lifecycle binding mismatch')
  }
  if (!signOutLifecycle.barrier) {
    const transaction = signOutLifecycle
    transaction.barrier = runSerializedAuthLifecycle(operation).catch((error) => {
      if (signOutLifecycle === transaction) transaction.barrier = undefined
      throw error
    })
  }
  return signOutLifecycle.barrier!
}

export function resetSignOutLifecycle(binding?: AuthLifecycleBinding): void {
  if (
    binding
    && signOutLifecycle
    && (
      signOutLifecycle.binding.attemptId !== binding.attemptId
      || signOutLifecycle.binding.generation !== binding.generation
    )
  ) return
  signOutLifecycle = null
}

export function validateAuthLifecycleReceipt(
  value: unknown,
  binding: AuthLifecycleBinding,
): AuthLifecycleReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Authentication host returned an invalid lifecycle receipt')
  }
  const receipt = value as Record<string, unknown>
  const keys = Object.keys(receipt).sort()
  const matchesKeys = (expectedKeys: string[]) => (
    keys.length === expectedKeys.length
    && keys.every((key, index) => key === expectedKeys[index])
  )
  const matchesBinding = receipt.attemptId === binding.attemptId
    && receipt.requestedGeneration === binding.generation

  if (receipt.status === 'ready') {
    const expectedKeys = ['attemptId', 'readyGeneration', 'requestedGeneration', 'status']
    if (
      matchesKeys(expectedKeys)
      && matchesBinding
      && typeof receipt.readyGeneration === 'number'
      && Number.isSafeInteger(receipt.readyGeneration)
      && receipt.readyGeneration > 0
    ) {
      return receipt as unknown as AuthLifecycleReadyReceipt
    }
  } else if (receipt.status === 'committedDegraded') {
    const expectedKeys = [
      'attemptId',
      'committedGeneration',
      'degradation',
      'readyGeneration',
      'requestedGeneration',
      'status',
    ]
    const degradation = receipt.degradation
    if (degradation && typeof degradation === 'object' && !Array.isArray(degradation)) {
      const detail = degradation as Record<string, unknown>
      const detailKeys = Object.keys(detail).sort()
      const expectedDetailKeys = [
        'code',
        'failedPhase',
        'message',
        'recoveryState',
        'retryable',
      ]
      const failedPhases: AuthLifecycleFailedPhase[] = [
        'cronActivation',
        'botActivation',
        'registryReopen',
        'readyEvent',
        'forwardRecovery',
      ]
      if (
        matchesKeys(expectedKeys)
        && matchesBinding
        && typeof receipt.committedGeneration === 'number'
        && Number.isSafeInteger(receipt.committedGeneration)
        && receipt.committedGeneration > 0
        && receipt.readyGeneration === null
        && detailKeys.length === expectedDetailKeys.length
        && detailKeys.every((key, index) => key === expectedDetailKeys[index])
        && failedPhases.includes(detail.failedPhase as AuthLifecycleFailedPhase)
        && (detail.recoveryState === 'scheduled' || detail.recoveryState === 'exhausted')
        && typeof detail.code === 'string'
        && typeof detail.retryable === 'boolean'
        && typeof detail.message === 'string'
      ) {
        return receipt as unknown as AuthLifecycleCommittedDegradedReceipt
      }
    }
  }
  throw new Error('Authentication host returned a mismatched lifecycle receipt')
}

async function invokeAuthLifecycleCommand(
  command: 'set_firebase_auth' | 'clear_firebase_auth',
  binding: AuthLifecycleBinding,
  args: Record<string, unknown>,
): Promise<AuthLifecycleReceipt> {
  const releaseRecoveryBinding = trackAuthLifecycleRecoveryBinding(binding)
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const rawReceipt = await invoke<unknown>(command, {
      ...args,
      attemptId: binding.attemptId,
      generation: binding.generation,
    })
    return validateAuthLifecycleReceipt(rawReceipt, binding)
  } finally {
    releaseRecoveryBinding()
  }
}

export async function reconcileCommittedAuthClearFence(): Promise<AuthLifecycleReceipt> {
  beginCommittedAuthClearFence()
  const lifecycleBinding = beginSignOutLifecycle()
  try {
    const receipt = await executeSignOutLifecycle(lifecycleBinding, async () => {
      // The serialized queue may have yielded since the initial check. Require
      // a durable marker immediately before the irreversible Rust mutation.
      beginCommittedAuthClearFence()
      return invokeAuthLifecycleCommand('clear_firebase_auth', lifecycleBinding, {})
    })
    noteCommittedClearRustReconciled()
    return receipt
  } finally {
    resetSignOutLifecycle(lifecycleBinding)
  }
}

interface AuthState {
  user: AuthUser | null
  loading: boolean
  error: string | null
  idToken: string | null
  deviceLinked: boolean
  deviceLinkFailed: boolean
}

interface AuthActions {
  setUser: (user: AuthUser | null) => void
  setLoading: (loading: boolean) => void
  setError: (error: string | null) => void
  setIdToken: (token: string | null) => void
  setDeviceLinked: (linked: boolean) => void
  setDeviceLinkFailed: (failed: boolean) => void
  signOut: () => Promise<void>
}

// =============================================================================
// Store
// =============================================================================

export const useAuthStore = create<AuthState & AuthActions>((set, get) => ({
  user: null,
  loading: true, // true until initial auth state resolves
  error: null,
  idToken: null,
  deviceLinked: false,
  deviceLinkFailed: false,

  setUser: (user) => set({ user, error: null }),
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),
  setIdToken: (token) => set({ idToken: token }),
  setDeviceLinked: (linked) => set({ deviceLinked: linked }),
  setDeviceLinkFailed: (failed) => set({ deviceLinkFailed: failed }),

  signOut: async () => {
    set({ loading: true, error: null })
    try {
      const { clearActiveVault } = await import('@/lib/ipc/vault')
      await clearActiveVault()
    } catch {
      // IPC not available (SSG or test environment)
    }
    try {
      const { clearVaultRoot } = await import('@/lib/path-service')
      clearVaultRoot()
    } catch {
      // Module not available (SSG or test environment)
    }
    try {
      const { resetAllStores } = await import('@/lib/store-reset')
      await resetAllStores()
    } catch {
      // Module not available (SSG or test environment)
    }
    set({
      user: { uid: 'local', email: null, displayName: null, photoURL: null },
      idToken: null,
      error: null,
      deviceLinked: true,
      deviceLinkFailed: false,
      loading: false,
    })
  },
}))
