/**
 * Connection Store
 *
 * Zustand store for connected services state management.
 * Manages service catalog loaded from SQLite and account cache.
 *
 * Catalog and cache data come from SQLite only.
 *
 * @see src/components/settings/connected-services/ — primary consumer
 * @see src/lib/ipc/connection-cache.ts — SQLite cache layer
 */

import { create } from 'zustand'
import {
  loadServiceCatalog,
  loadConnectionCache,
  loadAccountCache,
  getCacheAge,
} from '@/lib/ipc/connection-cache'
import type { ServiceCatalogRow } from '@/lib/ipc/connection-cache'
import type { ToolkitConnection, ConnectedAccountInfo } from '@/lib/ipc/connection-cache'
import { logger } from '@/lib/logger'

// =============================================================================
// Types
// =============================================================================

export interface ConnectionState {
  // Data
  connections: ToolkitConnection[]         // toolkit-level
  accounts: ConnectedAccountInfo[]         // account-level

  // Loading state
  loading: boolean
  lastFetchedAt: number | null // Date.now() timestamp
  accountsLoading: boolean
  mutating: string | null                  // account ID being mutated

  // Cache metadata (stale-while-revalidate)
  cacheLoaded: boolean                     // True after initial cache read from SQLite
  cacheFetchedAt: string | null            // ISO timestamp from cache's fetched_at
  catalog: ServiceCatalogRow[]             // Service catalog from SQLite

  // Connected Services Redesign: selected toolkit
  selectedToolkit: string | null

  // Actions
  loadFromCache: () => Promise<void>       // Read SQLite cache on mount
  refreshInBackground: () => Promise<void>
  selectToolkit: (slug: string | null) => void

  invalidate: () => void

  /** Reset to initial state (Phase 9: sign-out data isolation) */
  reset: () => void
}

// =============================================================================
// Constants
// =============================================================================

const REFRESH_DEDUP_MS = 60_000

// =============================================================================
// Store Implementation
// =============================================================================

const initialConnectionState = {
  connections: [] as ToolkitConnection[],
  accounts: [] as ConnectedAccountInfo[],
  loading: false,
  lastFetchedAt: null as number | null,
  accountsLoading: false,
  mutating: null as string | null,
  cacheLoaded: false,
  cacheFetchedAt: null as string | null,
  catalog: [] as ServiceCatalogRow[],
  selectedToolkit: null as string | null,
}

export const useConnectionStore = create<ConnectionState>((set, get) => ({
  ...initialConnectionState,

  loadFromCache: async () => {
    try {
      const catalog = await loadServiceCatalog()
      const cached = await loadConnectionCache()
      const cachedAccounts = await loadAccountCache()
      const cacheAge = await getCacheAge()

      if (cached.length > 0 || cachedAccounts.length > 0) {
        // Convert SQLite rows (snake_case) to ToolkitConnection[] and ConnectedAccountInfo[]
        const connections: ToolkitConnection[] = cached.map(c => ({
          toolkit: c.slug,
          connected: !!c.is_connected,
          accountAlias: c.account_alias ?? undefined,
          status: c.status,
          isDisabled: !!c.is_disabled,
        }))

        const accounts: ConnectedAccountInfo[] = cachedAccounts.map(a => ({
          id: a.id,
          toolkit: a.toolkit,
          status: a.status as ConnectedAccountInfo['status'],
          statusReason: a.status_reason ?? null,
          isDisabled: !!a.is_disabled,
          accountAlias: a.account_alias ?? null,
        }))

        set({
          connections,
          accounts,
          catalog,
          cacheLoaded: true,
          cacheFetchedAt: cacheAge,
          lastFetchedAt: cacheAge ? new Date(cacheAge).getTime() : null,
        })
      } else {
        set({ catalog, cacheLoaded: true })
      }
    } catch {
      // Don't block UI on cache failure
      set({ cacheLoaded: true })
    }
  },

  refreshInBackground: async () => {
    const { lastFetchedAt, loading } = get()
    // Skip if already loading or data is fresh
    if (loading) return
    if (lastFetchedAt && Date.now() - lastFetchedAt < REFRESH_DEDUP_MS) return

    // Reload from SQLite cache
    try {
      const catalog = await loadServiceCatalog()
      const cached = await loadConnectionCache()
      const cachedAccounts = await loadAccountCache()

      const connections: ToolkitConnection[] = cached.map(c => ({
        toolkit: c.slug,
        connected: !!c.is_connected,
        accountAlias: c.account_alias ?? undefined,
        status: c.status,
        isDisabled: !!c.is_disabled,
      }))

      const accounts: ConnectedAccountInfo[] = cachedAccounts.map(a => ({
        id: a.id,
        toolkit: a.toolkit,
        status: a.status as ConnectedAccountInfo['status'],
        statusReason: a.status_reason ?? null,
        isDisabled: !!a.is_disabled,
        accountAlias: a.account_alias ?? null,
      }))

      set({ connections, accounts, catalog, lastFetchedAt: Date.now() })
    } catch (e) {
      logger.debug('Background connection refresh skipped:', e)
    }
  },

  invalidate: () => {
    set({ lastFetchedAt: null, cacheLoaded: false })
  },

  // Connected Services Redesign: selection actions
  selectToolkit: (slug) => set({ selectedToolkit: slug }),

  // Phase 9: Reset to initial state on sign-out
  reset: () => {
    set(initialConnectionState)
  },
}))
