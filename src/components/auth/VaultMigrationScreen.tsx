'use client'

/**
 * Vault Migration Screen
 * Vault System v1: Phase 12 — Migration
 *
 * Shown during migration from flat ~/Orion/ layout to
 * vault-based ~/Orion/vaults/{uid}/ layout.
 *
 * Auto-starts migration on mount. Shows progress, success, or error.
 */

import { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'

interface VaultMigrationScreenProps {
  uid: string
  onComplete: () => void
  onError: (error: string) => void
}

export function VaultMigrationScreen({ uid, onComplete, onError }: VaultMigrationScreenProps) {
  const [status, setStatus] = useState<'migrating' | 'done' | 'error'>('migrating')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const migrate = async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core')
        await invoke('run_vault_migration', { uid })
        setStatus('done')
        // Brief pause to show success before continuing
        setTimeout(onComplete, 500)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setError(message)
        setStatus('error')
        onError(message)
      }
    }
    migrate()
  }, [uid, onComplete, onError])

  return (
    <div className="flex h-screen items-center justify-center bg-orion-bg">
      <div className="max-w-sm text-center p-6">
        {status === 'migrating' && (
          <>
            <div className="mb-4 h-8 w-8 animate-spin border-2 border-orion-fg-muted border-t-orion-fg mx-auto" />
            <h2 className="text-lg font-semibold text-orion-fg mb-2">Upgrading Your Workspace</h2>
            <p className="text-sm text-orion-fg-muted">
              Moving your projects and data to a secure vault...
            </p>
          </>
        )}
        {status === 'done' && (
          <>
            <p className="text-lg font-semibold text-orion-success mb-2">Migration Complete</p>
            <p className="text-sm text-orion-fg-muted">Your vault is ready.</p>
          </>
        )}
        {status === 'error' && (
          <>
            <p className="text-sm text-orion-error mb-4">{error || 'Migration failed'}</p>
            <Button variant="default" size="sm" onClick={onComplete}>
              Continue Anyway
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
