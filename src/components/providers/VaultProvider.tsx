'use client'

/**
 * Vault Provider Component
 * Vault System v1: Phase 3 — Provider Restructure
 *
 * Initializes per-user vault directories and sets active vault in Tauri
 * managed state before rendering children.
 *
 * Architecture:
 * - Shows loading screen during vault initialization
 * - Shows error screen on failure with retry option
 * - Skips initialization outside Tauri environment (SSR, web dev)
 * - Blocks children until vault is ready
 * - Provides VaultContext with resolved paths + uid
 *
 * Provider Nesting (post-Phase 3):
 *   layout.tsx: AuthProvider > ThemeProvider > ... > StreamingProvider
 *   AppShell:   VaultProvider > DatabaseProvider > ParaProvider > layout
 *
 * CRITICAL: StreamingProvider stays in layout.tsx because AppShell calls
 * useStreamingContext() before the auth gate renders.
 */

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  type ReactNode,
} from 'react'
import { useVaultStore } from '@/stores/vaultStore'
import { setVaultRoot } from '@/lib/path-service'
import { Button } from '@/components/ui/button'
import { VaultMigrationScreen } from '@/components/auth/VaultMigrationScreen'
import type { VaultPaths } from '@/lib/ipc/vault'

// =============================================================================
// Types
// =============================================================================

interface VaultContextValue {
  paths: VaultPaths
  uid: string
}

type VaultState = 'loading' | 'ready' | 'error' | 'migrating'

// =============================================================================
// Context
// =============================================================================

const VaultContext = createContext<VaultContextValue | null>(null)

// =============================================================================
// Provider Component
// =============================================================================

interface VaultProviderProps {
  uid: string
  children: ReactNode
}

export function VaultProvider({ uid, children }: VaultProviderProps) {
  const [state, setState] = useState<VaultState>('loading')
  const [error, setError] = useState<string | null>(null)
  const [isTauri, setIsTauri] = useState(true)
  const paths = useVaultStore((s) => s.paths)
  const setVault = useVaultStore((s) => s.setVault)
  const setLoading = useVaultStore((s) => s.setLoading)

  const initVault = useCallback(async () => {
    if (typeof window === 'undefined' || !('__TAURI__' in window)) {
      // SSG/test: skip vault init, render children without vault context
      setIsTauri(false)
      setState('ready')
      return
    }

    try {
      setState('loading')
      setError(null)
      setLoading(true)

      const { ensureVaultDirs, setActiveVault } = await import(
        '@/lib/ipc/vault'
      )

      // Ensure vault directories exist (idempotent)
      const vaultPaths = await ensureVaultDirs(uid)

      // Set as active vault in Rust managed state
      await setActiveVault(uid)

      // Update frontend store + path service
      setVault(uid, vaultPaths)
      setVaultRoot(vaultPaths.vaultRoot)

      // Check if legacy data needs migration
      try {
        const { invoke } = await import('@tauri-apps/api/core')
        const needsMigration = await invoke<boolean>('check_vault_migration_needed', { uid })
        if (needsMigration) {
          setState('migrating')
          return
        }
      } catch {
        // Migration check failed — continue normally
      }

      setState('ready')
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      setState('error')
    }
  }, [uid, setVault, setLoading])

  useEffect(() => {
    initVault()
  }, [initVault])

  // ---- Migrating state ----
  if (state === 'migrating') {
    return (
      <VaultMigrationScreen
        uid={uid}
        onComplete={() => {
          // Re-initialize vault after migration
          initVault()
        }}
        onError={(err) => {
          setError(err)
          setState('error')
        }}
      />
    )
  }

  // ---- Loading state ----
  if (state === 'loading') {
    return (
      <div className="flex h-screen items-center justify-center bg-orion-bg">
        <div className="text-center">
          <div className="mb-4 h-8 w-8 animate-spin border-2 border-orion-fg-muted border-t-orion-fg mx-auto" />
          <p className="text-sm text-orion-fg-muted">Loading your vault...</p>
        </div>
      </div>
    )
  }

  // ---- Error state ----
  if (state === 'error') {
    return (
      <div className="flex h-screen items-center justify-center bg-orion-bg">
        <div className="max-w-sm text-center p-6">
          <p className="text-sm text-orion-error mb-4">
            {error || 'Failed to load vault'}
          </p>
          <Button variant="default" onClick={initVault}>
            Retry
          </Button>
        </div>
      </div>
    )
  }

  // ---- Ready state ----
  // In non-Tauri (SSG/test), render children without vault context
  if (!isTauri) {
    return <>{children}</>
  }

  // In Tauri, paths must exist after successful init
  if (!paths) return null

  return (
    <VaultContext.Provider value={{ paths, uid }}>
      {children}
    </VaultContext.Provider>
  )
}

// =============================================================================
// Hook
// =============================================================================

export function useVault(): VaultContextValue {
  const ctx = useContext(VaultContext)
  if (!ctx) throw new Error('useVault must be used within VaultProvider')
  return ctx
}
