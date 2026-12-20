/**
 * OllamaStore Tests
 *
 * Verifies the Zustand store for local Ollama model management:
 * - detect() transitions status to 'connected' on success and populates
 *   models + systemCapabilities atomically
 * - detect() transitions status to 'not_installed' when daemon is absent
 *   (Rust returns running:false for connection refused — NOT an error)
 * - detect() transitions status to 'error' on unexpected exceptions
 * - setEndpoint() persists preference via setPreference and re-detects
 * - setEndpoint() handles preference-persistence failure (toast + abort)
 * - pullModel() sets isPulling, calls refresh (detect), clears flag in finally
 * - pullModel() handles error by toasting and still clearing isPulling
 * - pullModel() blocks concurrent pulls with a toast warning
 * - reset() returns all runtime state to defaults
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// ─── Mock Setup ──────────────────────────────────────────────────

// Underlying invoke (for completeness if any transitive calls leak through)
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

// IPC wrappers — all mocked at the module level
vi.mock('@/lib/ipc/ollama', () => ({
  checkOllamaStatus: vi.fn(),
  listOllamaModels: vi.fn(),
  pullOllamaModel: vi.fn(),
  getSystemCapabilities: vi.fn(),
}))

// Preferences IPC — setPreference is called by setEndpoint
vi.mock('@/lib/ipc/preferences', () => ({
  setPreference: vi.fn().mockResolvedValue(undefined),
  PREFERENCE_KEYS: {
    OLLAMA_BASE_URL: 'ollama_base_url',
  },
}))

// Toast — we assert on these
vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

// Logger — silence during tests
vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

import {
  checkOllamaStatus,
  listOllamaModels,
  pullOllamaModel,
  getSystemCapabilities,
  type OllamaModel,
  type SystemCapabilities,
} from '@/lib/ipc/ollama'
import { setPreference } from '@/lib/ipc/preferences'
import { toast } from 'sonner'
import { useOllamaStore } from '@/stores/ollamaStore'

// ─── Fixtures ────────────────────────────────────────────────────

const FAKE_MODELS: OllamaModel[] = [
  {
    name: 'llama3.1:8b',
    size: 4_661_224_192,
    modifiedAt: '2026-04-15T10:00:00Z',
    details: {
      format: 'gguf',
      family: 'llama',
      parameterSize: '8.0B',
      quantizationLevel: 'Q4_0',
    },
  },
]

const FAKE_CAPS: SystemCapabilities = {
  totalRamGb: 36,
  cpuBrand: 'Apple M3 Max',
  isAppleSilicon: true,
  recommendedMaxParams: '27B',
}

// ─── Tests ───────────────────────────────────────────────────────

describe('ollamaStore', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Reset store via action (avoids persist writeback edge cases)
    useOllamaStore.getState().reset()
    // Clear persisted endpoint from previous tests
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('orion-ollama')
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // ═══════════════════════════════════════════════════════════════
  // Initial state
  // ═══════════════════════════════════════════════════════════════

  describe('initial state', () => {
    it('starts with status "unknown"', () => {
      expect(useOllamaStore.getState().status).toBe('unknown')
    })

    it('starts with default endpoint http://localhost:11434', () => {
      expect(useOllamaStore.getState().endpoint).toBe('http://localhost:11434')
    })

    it('starts with empty models array', () => {
      expect(useOllamaStore.getState().models).toEqual([])
    })

    it('starts with null systemCapabilities', () => {
      expect(useOllamaStore.getState().systemCapabilities).toBeNull()
    })

    it('starts with isPulling: false and pullingModel: null', () => {
      expect(useOllamaStore.getState().isPulling).toBe(false)
      expect(useOllamaStore.getState().pullingModel).toBeNull()
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // detect()
  // ═══════════════════════════════════════════════════════════════

  describe('detect()', () => {
    it('transitions status to "connected" and populates models + capabilities on success', async () => {
      vi.mocked(checkOllamaStatus).mockResolvedValueOnce({
        running: true,
        endpoint: 'http://localhost:11434',
      })
      vi.mocked(listOllamaModels).mockResolvedValueOnce({ models: FAKE_MODELS })
      vi.mocked(getSystemCapabilities).mockResolvedValueOnce(FAKE_CAPS)

      await useOllamaStore.getState().detect()

      const state = useOllamaStore.getState()
      expect(state.status).toBe('connected')
      expect(state.models).toEqual(FAKE_MODELS)
      expect(state.systemCapabilities).toEqual(FAKE_CAPS)
      expect(state.endpoint).toBe('http://localhost:11434')
    })

    it('calls listOllamaModels + getSystemCapabilities in parallel after status check', async () => {
      vi.mocked(checkOllamaStatus).mockResolvedValueOnce({
        running: true,
        endpoint: 'http://localhost:11434',
      })
      vi.mocked(listOllamaModels).mockResolvedValueOnce({ models: FAKE_MODELS })
      vi.mocked(getSystemCapabilities).mockResolvedValueOnce(FAKE_CAPS)

      await useOllamaStore.getState().detect()

      expect(checkOllamaStatus).toHaveBeenCalledTimes(1)
      expect(listOllamaModels).toHaveBeenCalledTimes(1)
      expect(getSystemCapabilities).toHaveBeenCalledTimes(1)
    })

    it('transitions status to "not_installed" when daemon is not reachable', async () => {
      // Connection refused path — Rust returns running:false (NOT a rejection)
      vi.mocked(checkOllamaStatus).mockResolvedValueOnce({
        running: false,
        endpoint: 'http://localhost:11434',
      })

      await useOllamaStore.getState().detect()

      const state = useOllamaStore.getState()
      expect(state.status).toBe('not_installed')
      expect(state.models).toEqual([])
      // Should NOT have attempted to list models when daemon is down
      expect(listOllamaModels).not.toHaveBeenCalled()
      expect(getSystemCapabilities).not.toHaveBeenCalled()
    })

    it('transitions status to "error" on unexpected exception', async () => {
      vi.mocked(checkOllamaStatus).mockRejectedValueOnce(new Error('IPC bridge failed'))

      await useOllamaStore.getState().detect()

      const state = useOllamaStore.getState()
      expect(state.status).toBe('error')
      expect(state.models).toEqual([])
    })

    it('clears previous models when transitioning to not_installed', async () => {
      // First detection: populate some models
      vi.mocked(checkOllamaStatus).mockResolvedValueOnce({
        running: true,
        endpoint: 'http://localhost:11434',
      })
      vi.mocked(listOllamaModels).mockResolvedValueOnce({ models: FAKE_MODELS })
      vi.mocked(getSystemCapabilities).mockResolvedValueOnce(FAKE_CAPS)
      await useOllamaStore.getState().detect()
      expect(useOllamaStore.getState().models).toHaveLength(1)

      // Second detection: daemon dies
      vi.mocked(checkOllamaStatus).mockResolvedValueOnce({
        running: false,
        endpoint: 'http://localhost:11434',
      })
      await useOllamaStore.getState().detect()

      expect(useOllamaStore.getState().models).toEqual([])
      expect(useOllamaStore.getState().status).toBe('not_installed')
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // setEndpoint()
  // ═══════════════════════════════════════════════════════════════

  describe('setEndpoint()', () => {
    it('persists the endpoint via setPreference and updates store', async () => {
      vi.mocked(setPreference).mockResolvedValueOnce(undefined)
      vi.mocked(checkOllamaStatus).mockResolvedValueOnce({
        running: false,
        endpoint: 'http://custom:11434',
      })

      await useOllamaStore.getState().setEndpoint('http://custom:11434')

      expect(setPreference).toHaveBeenCalledWith('ollama_base_url', 'http://custom:11434')
      expect(useOllamaStore.getState().endpoint).toBe('http://custom:11434')
    })

    it('triggers detect() after persisting the new endpoint', async () => {
      vi.mocked(setPreference).mockResolvedValueOnce(undefined)
      vi.mocked(checkOllamaStatus).mockResolvedValueOnce({
        running: true,
        endpoint: 'http://custom:11434',
      })
      vi.mocked(listOllamaModels).mockResolvedValueOnce({ models: FAKE_MODELS })
      vi.mocked(getSystemCapabilities).mockResolvedValueOnce(FAKE_CAPS)

      await useOllamaStore.getState().setEndpoint('http://custom:11434')

      expect(checkOllamaStatus).toHaveBeenCalled()
      expect(useOllamaStore.getState().status).toBe('connected')
    })

    it('toasts + aborts (does not update endpoint) when persistence fails', async () => {
      vi.mocked(setPreference).mockRejectedValueOnce(new Error('DB write failed'))

      await useOllamaStore.getState().setEndpoint('http://bad:11434')

      expect(toast.error).toHaveBeenCalledWith('Failed to save Ollama endpoint')
      // Endpoint should remain at default — setEndpoint aborted before set()
      expect(useOllamaStore.getState().endpoint).toBe('http://localhost:11434')
      // detect() should NOT have been called
      expect(checkOllamaStatus).not.toHaveBeenCalled()
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // pullModel()
  // ═══════════════════════════════════════════════════════════════

  describe('pullModel()', () => {
    it('sets isPulling + pullingModel, then clears both on success', async () => {
      vi.mocked(pullOllamaModel).mockResolvedValueOnce(undefined)
      // detect() call after pull
      vi.mocked(checkOllamaStatus).mockResolvedValueOnce({
        running: true,
        endpoint: 'http://localhost:11434',
      })
      vi.mocked(listOllamaModels).mockResolvedValueOnce({ models: FAKE_MODELS })
      vi.mocked(getSystemCapabilities).mockResolvedValueOnce(FAKE_CAPS)

      await useOllamaStore.getState().pullModel('llama3.1:8b')

      const state = useOllamaStore.getState()
      expect(state.isPulling).toBe(false)
      expect(state.pullingModel).toBeNull()
      expect(pullOllamaModel).toHaveBeenCalledWith('llama3.1:8b')
    })

    it('refreshes models via detect() after a successful pull', async () => {
      vi.mocked(pullOllamaModel).mockResolvedValueOnce(undefined)
      vi.mocked(checkOllamaStatus).mockResolvedValueOnce({
        running: true,
        endpoint: 'http://localhost:11434',
      })
      vi.mocked(listOllamaModels).mockResolvedValueOnce({ models: FAKE_MODELS })
      vi.mocked(getSystemCapabilities).mockResolvedValueOnce(FAKE_CAPS)

      await useOllamaStore.getState().pullModel('llama3.1:8b')

      expect(checkOllamaStatus).toHaveBeenCalledTimes(1)
      expect(listOllamaModels).toHaveBeenCalledTimes(1)
      expect(useOllamaStore.getState().models).toEqual(FAKE_MODELS)
    })

    it('toasts success with the model name after pull completes', async () => {
      vi.mocked(pullOllamaModel).mockResolvedValueOnce(undefined)
      vi.mocked(checkOllamaStatus).mockResolvedValueOnce({
        running: true,
        endpoint: 'http://localhost:11434',
      })
      vi.mocked(listOllamaModels).mockResolvedValueOnce({ models: FAKE_MODELS })
      vi.mocked(getSystemCapabilities).mockResolvedValueOnce(FAKE_CAPS)

      await useOllamaStore.getState().pullModel('qwen2.5:14b')

      expect(toast.success).toHaveBeenCalledWith('Pulled qwen2.5:14b')
    })

    it('handles pull error by toasting + clearing isPulling via finally', async () => {
      vi.mocked(pullOllamaModel).mockRejectedValueOnce(new Error('Manifest not found'))

      await useOllamaStore.getState().pullModel('nonexistent:latest')

      const state = useOllamaStore.getState()
      // finally block MUST clear flags even on error
      expect(state.isPulling).toBe(false)
      expect(state.pullingModel).toBeNull()
      // Error toast includes the model name + description
      expect(toast.error).toHaveBeenCalledWith(
        'Failed to pull nonexistent:latest',
        { description: 'Manifest not found' },
      )
    })

    it('blocks concurrent pulls with a warning toast', async () => {
      // Manually set isPulling to simulate a pull already in progress
      useOllamaStore.setState({ isPulling: true, pullingModel: 'first:model' })

      await useOllamaStore.getState().pullModel('second:model')

      expect(toast.error).toHaveBeenCalledWith('Another model pull is already in progress')
      // Second pull should NOT have invoked the IPC
      expect(pullOllamaModel).not.toHaveBeenCalled()
      // Original pull state should remain untouched
      expect(useOllamaStore.getState().pullingModel).toBe('first:model')
    })

    it('coerces non-Error rejections to string in the error toast description', async () => {
      // String thrown (not an Error instance)
      vi.mocked(pullOllamaModel).mockRejectedValueOnce('network timeout')

      await useOllamaStore.getState().pullModel('llama3.1:8b')

      expect(toast.error).toHaveBeenCalledWith(
        'Failed to pull llama3.1:8b',
        { description: 'network timeout' },
      )
      expect(useOllamaStore.getState().isPulling).toBe(false)
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // reset()
  // ═══════════════════════════════════════════════════════════════

  describe('reset()', () => {
    it('restores all runtime state to defaults', async () => {
      // Populate state via a successful detect
      vi.mocked(checkOllamaStatus).mockResolvedValueOnce({
        running: true,
        endpoint: 'http://custom:11434',
      })
      vi.mocked(listOllamaModels).mockResolvedValueOnce({ models: FAKE_MODELS })
      vi.mocked(getSystemCapabilities).mockResolvedValueOnce(FAKE_CAPS)
      await useOllamaStore.getState().detect()

      // Sanity: state populated
      expect(useOllamaStore.getState().status).toBe('connected')
      expect(useOllamaStore.getState().models).toHaveLength(1)
      expect(useOllamaStore.getState().systemCapabilities).not.toBeNull()

      // Reset
      useOllamaStore.getState().reset()

      const state = useOllamaStore.getState()
      expect(state.status).toBe('unknown')
      expect(state.endpoint).toBe('http://localhost:11434')
      expect(state.models).toEqual([])
      expect(state.systemCapabilities).toBeNull()
      expect(state.isPulling).toBe(false)
      expect(state.pullingModel).toBeNull()
    })

    it('clears in-flight pull flags', () => {
      useOllamaStore.setState({ isPulling: true, pullingModel: 'llama3.1:8b' })

      useOllamaStore.getState().reset()

      expect(useOllamaStore.getState().isPulling).toBe(false)
      expect(useOllamaStore.getState().pullingModel).toBeNull()
    })
  })
})
