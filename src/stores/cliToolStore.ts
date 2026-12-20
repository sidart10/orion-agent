/**
 * CLI Tool Store
 *
 * Zustand store for CLI tool discovery, installation, and update state.
 * Manages the lifecycle of external CLI tools (Exa, Firecrawl, etc.)
 * that extend Orion's capabilities.
 *
 * @see src/lib/ipc/cli-tools.ts — IPC wrappers
 */

import { create } from 'zustand'
import {
  getToolCatalog,
  discoverTools,
  installTool,
  uninstallTool,
  checkToolUpdates,
  hideTool,
  unhideTool,
  getHiddenTools,
  disableTool,
  enableTool,
  getDisabledTools,
  addCustomCliTool,
  removeCustomCliTool,
  type AddCustomCliToolArgs,
  type CliToolDefinition,
  type DiscoveredTool,
  type ToolUpdateInfo,
} from '@/lib/ipc/cli-tools'
import { listen } from '@tauri-apps/api/event'

// =============================================================================
// Types
// =============================================================================

export interface ToolInstallProgress {
  slug: string
  stage: 'resolving' | 'downloading' | 'verifying' | 'extracting' | 'installing' | 'complete' | 'error'
  percent: number
  message: string
}

interface CliToolState {
  // Data
  catalog: CliToolDefinition[]
  discovered: DiscoveredTool[]
  updates: ToolUpdateInfo[]
  hiddenTools: string[]
  disabledTools: string[]

  // Loading states
  catalogLoaded: boolean
  discovering: boolean
  lastDiscoveryAt: number
  installing: string | null
  installProgress: ToolInstallProgress | null
  installError: string | null
  uninstalling: string | null
  uninstallError: string | null
  checkingUpdates: boolean
  toggling: string | null

  // Actions
  loadCatalog: () => Promise<void>
  discover: () => Promise<void>
  install: (slug: string) => Promise<boolean>
  uninstall: (slug: string) => Promise<boolean>
  checkUpdates: () => Promise<void>
  hide: (slug: string) => Promise<void>
  unhide: (slug: string) => Promise<void>
  loadHiddenTools: () => Promise<void>
  toggleEnabled: (slug: string) => Promise<void>
  loadDisabledTools: () => Promise<void>
  /** Register a custom CLI binary, then refresh catalog + discovery. Throws on failure so dialogs can surface the message. */
  addCustomTool: (args: AddCustomCliToolArgs) => Promise<CliToolDefinition>
  /** Remove a custom CLI registration, then refresh catalog + discovery. */
  removeCustomTool: (slug: string) => Promise<boolean>
  removingCustom: string | null
  removeCustomError: string | null
}

// =============================================================================
// Store
// =============================================================================

export const useCliToolStore = create<CliToolState>((set, get) => ({
  // Data
  catalog: [],
  discovered: [],
  updates: [],
  hiddenTools: [],
  disabledTools: [],

  // Loading states
  catalogLoaded: false,
  discovering: false,
  lastDiscoveryAt: 0,
  installing: null,
  installProgress: null,
  installError: null,
  uninstalling: null,
  uninstallError: null,
  checkingUpdates: false,
  toggling: null,
  removingCustom: null,
  removeCustomError: null,

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  loadCatalog: async () => {
    try {
      const catalog = await getToolCatalog()
      set({ catalog, catalogLoaded: true })
    } catch (err) {
      console.error('[cli-tools] Failed to load catalog:', err)
    }
  },

  discover: async () => {
    set({ discovering: true })
    try {
      const discovered = await discoverTools()
      set({ discovered, lastDiscoveryAt: Date.now() })
    } catch (err) {
      console.error('[cli-tools] Discovery failed:', err)
    } finally {
      set({ discovering: false })
    }
  },

  install: async (slug: string) => {
    // Guard against concurrent installs
    if (get().installing !== null) return false

    set({ installing: slug, installProgress: null, installError: null })

    let unlisten: (() => void) | null = null
    try {
      // Listen for progress events from Rust backend
      unlisten = await listen<ToolInstallProgress>(
        'cli-tool-install-progress',
        (event) => {
          if (event.payload.slug === slug) {
            set({ installProgress: event.payload })
          }
        },
      )

      // Install with 120s timeout to prevent hanging forever
      const installPromise = installTool(slug)
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Installation timed out after 120 seconds')), 120000)
      )
      await Promise.race([installPromise, timeoutPromise])
      // Re-discover to refresh installed state
      await get().discover()
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[cli-tools] Install failed:', message)
      set({ installError: message })
      return false
    } finally {
      unlisten?.()
      set({ installing: null, installProgress: null })
    }
  },

  uninstall: async (slug: string) => {
    set({ uninstalling: slug, uninstallError: null })
    try {
      await uninstallTool(slug)
      // Re-discover to refresh installed state
      await get().discover()
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[cli-tools] Uninstall failed:', message)
      set({ uninstallError: message })
      return false
    } finally {
      set({ uninstalling: null })
    }
  },

  checkUpdates: async () => {
    set({ checkingUpdates: true })
    try {
      const updates = await checkToolUpdates()
      set({ updates })
    } catch (err) {
      console.error('[cli-tools] Update check failed:', err)
    } finally {
      set({ checkingUpdates: false })
    }
  },

  hide: async (slug: string) => {
    try {
      await hideTool(slug)
      set((state) => ({
        hiddenTools: state.hiddenTools.includes(slug)
          ? state.hiddenTools
          : [...state.hiddenTools, slug],
      }))
    } catch (err) {
      console.error('[cli-tools] Hide failed:', err)
    }
  },

  unhide: async (slug: string) => {
    try {
      await unhideTool(slug)
      set((state) => ({
        hiddenTools: state.hiddenTools.filter((s) => s !== slug),
      }))
    } catch (err) {
      console.error('[cli-tools] Unhide failed:', err)
    }
  },

  loadHiddenTools: async () => {
    try {
      const hiddenTools = await getHiddenTools()
      set({ hiddenTools })
    } catch (err) {
      console.error('[cli-tools] Failed to load hidden tools:', err)
    }
  },

  loadDisabledTools: async () => {
    try {
      const disabledTools = await getDisabledTools()
      set({ disabledTools })
    } catch (err) {
      console.error('[cli-tools] Failed to load disabled tools:', err)
    }
  },

  toggleEnabled: async (slug: string) => {
    if (get().toggling !== null) return
    set({ toggling: slug })
    try {
      const isDisabled = get().disabledTools.includes(slug)
      if (isDisabled) {
        await enableTool(slug)
        set((state) => ({
          disabledTools: state.disabledTools.filter((s) => s !== slug),
        }))
      } else {
        await disableTool(slug)
        set((state) => ({
          disabledTools: state.disabledTools.includes(slug)
            ? state.disabledTools
            : [...state.disabledTools, slug],
        }))
      }
    } catch (err) {
      console.error('[cli-tools] Toggle failed:', err)
    } finally {
      set({ toggling: null })
    }
  },

  addCustomTool: async (args: AddCustomCliToolArgs) => {
    // Let errors propagate — the Add CLI dialog shows the message inline.
    const def = await addCustomCliTool(args)
    await get().loadCatalog()
    await get().discover()
    return def
  },

  removeCustomTool: async (slug: string) => {
    set({ removingCustom: slug, removeCustomError: null })
    try {
      await removeCustomCliTool(slug)
      await get().loadCatalog()
      await get().discover()
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[cli-tools] Remove custom tool failed:', message)
      set({ removeCustomError: message })
      return false
    } finally {
      set({ removingCustom: null })
    }
  },
}))
