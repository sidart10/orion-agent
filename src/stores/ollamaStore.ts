/**
 * Ollama Store
 *
 * Zustand store for local Ollama model management. Handles zero-config
 * detection, model listing, hardware capability probing, and model pulling.
 *
 * Consumed by:
 * - LocalModelsSection (settings UI) — IMPL-4
 * - ChatInput model picker (dynamic Ollama models in combined registry) — IMPL-5
 *
 * Persistence: Only `endpoint` is persisted. `status`, `models`, and
 * `systemCapabilities` are runtime-only and re-detected on mount — stale
 * cached values would mislead the user about the current daemon state.
 *
 * @see src/lib/ipc/ollama.ts — underlying IPC wrappers
 * @see src/lib/ipc/preferences.ts — `PREFERENCE_KEYS.OLLAMA_BASE_URL`
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { toast } from 'sonner'

import {
  checkOllamaStatus,
  listOllamaModels,
  pullOllamaModel,
  getSystemCapabilities,
  type OllamaModel,
  type SystemCapabilities,
} from '@/lib/ipc/ollama'
import { setPreference, PREFERENCE_KEYS } from '@/lib/ipc/preferences'
import { logger } from '@/lib/logger'

// =============================================================================
// Types
// =============================================================================

/**
 * - `unknown`: initial state, detection has not run
 * - `not_installed`: Ollama daemon is not reachable at the configured endpoint
 * - `connected`: daemon is running and responded to health check
 * - `error`: detection completed but hit an unexpected error (non-connection)
 */
export type OllamaStatus = 'unknown' | 'not_installed' | 'connected' | 'error'

export interface OllamaStore {
  /** Current daemon connection state */
  status: OllamaStatus
  /** Ollama base URL (persisted); defaults to http://localhost:11434 */
  endpoint: string
  /** Installed models returned by the daemon */
  models: OllamaModel[]
  /** Host machine capabilities (RAM/CPU) for recommendation filtering */
  systemCapabilities: SystemCapabilities | null
  /** True while a pull is in progress (blocks further pulls in UI) */
  isPulling: boolean
  /** Name of the model currently being pulled, if any */
  pullingModel: string | null

  // Actions
  /** Probe Ollama + fetch models + capabilities in a single atomic update. */
  detect: () => Promise<void>
  /** Persist new endpoint to user preferences and re-detect. */
  setEndpoint: (url: string) => Promise<void>
  /** Pull a model by name; refreshes list on completion; toasts on error. */
  pullModel: (name: string) => Promise<void>
  /** Clear all state back to defaults (sign-out data isolation). */
  reset: () => void
}

// =============================================================================
// Defaults
// =============================================================================

const DEFAULT_ENDPOINT = 'http://localhost:11434'

const INITIAL_STATE: Pick<
  OllamaStore,
  'status' | 'endpoint' | 'models' | 'systemCapabilities' | 'isPulling' | 'pullingModel'
> = {
  status: 'unknown',
  endpoint: DEFAULT_ENDPOINT,
  models: [],
  systemCapabilities: null,
  isPulling: false,
  pullingModel: null,
}

// =============================================================================
// Store
// =============================================================================

export const useOllamaStore = create<OllamaStore>()(
  persist(
    (set, get) => ({
      ...INITIAL_STATE,

      detect: async () => {
        try {
          const status = await checkOllamaStatus()
          if (!status.running) {
            // Connection refused / daemon absent — NOT an error state.
            set({
              status: 'not_installed',
              endpoint: status.endpoint,
              models: [],
            })
            return
          }

          // Daemon reachable: fetch models + capabilities in parallel so the
          // UI updates in a single atomic `set()` (no render thrash).
          const [list, caps] = await Promise.all([
            listOllamaModels(),
            getSystemCapabilities(),
          ])

          set({
            status: 'connected',
            endpoint: status.endpoint,
            models: list.models,
            systemCapabilities: caps,
          })
        } catch (err) {
          logger.error('[ollamaStore] detect() failed:', err)
          // Unexpected failure (not a connection refusal — that's handled above).
          set({ status: 'error', models: [] })
        }
      },

      setEndpoint: async (url: string) => {
        try {
          await setPreference(PREFERENCE_KEYS.OLLAMA_BASE_URL, url)
        } catch (err) {
          logger.error('[ollamaStore] Failed to persist endpoint:', err)
          toast.error('Failed to save Ollama endpoint')
          return
        }
        set({ endpoint: url })
        await get().detect()
      },

      pullModel: async (name: string) => {
        if (get().isPulling) {
          toast.error('Another model pull is already in progress')
          return
        }
        set({ isPulling: true, pullingModel: name })
        try {
          await pullOllamaModel(name)
          // Refresh model list so the new model appears in UI + picker.
          await get().detect()
          toast.success(`Pulled ${name}`)
        } catch (err) {
          logger.error('[ollamaStore] pullModel failed:', err)
          const message = err instanceof Error ? err.message : String(err)
          toast.error(`Failed to pull ${name}`, { description: message })
        } finally {
          set({ isPulling: false, pullingModel: null })
        }
      },

      reset: () => set({ ...INITIAL_STATE }),
    }),
    {
      name: 'orion-ollama',
      version: 1,
      // Only persist user-controlled config. Status/models/capabilities are
      // runtime state re-detected on mount — stale cached values would show
      // phantom models after the daemon is stopped.
      partialize: (state) => ({ endpoint: state.endpoint }),
    }
  )
)
