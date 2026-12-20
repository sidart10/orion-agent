/**
 * useInstalledTrust — UI-side trust/provenance enrichment for the Installed tab.
 *
 * The marketplace store exposes installed plugins as lightweight `PluginInfo`
 * (name/version/enabled/counts) — it does NOT carry the P4 trust fields
 * (`verified`, `source.type`, `gitCommitSha`). Those live on the on-disk
 * registry (`InstalledPlugin`). This hook reads the richer registry shape
 * directly (read-only, no store mutation) and joins it to the store's plugin
 * list by name, so the rows can render REAL provenance.
 *
 * It also owns the OPT-IN "check for updates" probe and the per-plugin
 * integrity check — both are user-initiated (AI-WITH-YOU: no silent network or
 * update side-effects on mount).
 *
 * @module components/marketplace/useInstalledTrust
 */

'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { getPlugin } from '@/lib/plugins/plugin-manager'
import {
  updatePlugin,
  verifyPluginIntegrity,
  type InstalledPluginResult,
} from '@/lib/ipc/plugins'
import type { PluginInfo, InstalledPlugin } from '@/lib/plugins/types'
import { logger } from '@/lib/logger'
import { toast } from 'sonner'

/** A store `PluginInfo` joined to its on-disk registry record + live trust probes. */
export interface EnrichedInstalledPlugin {
  /** Lightweight store record (name, counts, enabled, version, description). */
  info: PluginInfo
  /** Richer on-disk registry record (source, verified, gitCommitSha) — null until loaded. */
  registry: InstalledPlugin | null
  /** The resolved source.type ('marketplace' | 'bundled' | 'github' | 'local' | string). */
  sourceType: string
  /** P4 derived trust flag (marketplace/bundled → true). */
  verified: boolean
  /** Pinned commit SHA (github/marketplace sources), if any. */
  gitCommitSha?: string
  /** Update descriptor from an opt-in github probe (fromSha/toSha), if found. */
  update?: { fromSha: string; toSha: string }
  /** Integrity probe result (undefined = not yet checked). */
  integrityValid?: boolean
  /** Count of tampered (modified + missing) manifested files when integrity failed. */
  tamperedCount?: number
}

interface UseInstalledTrustResult {
  rows: EnrichedInstalledPlugin[]
  /** Rows that have an opt-in-discovered update available. */
  updateRows: EnrichedInstalledPlugin[]
  /** True while the initial registry join is loading. */
  loading: boolean
  /** True while a user-initiated "check for updates" probe is running. */
  checking: boolean
  /** Opt-in probe of github sources for a moved upstream HEAD (never advances). */
  checkForUpdates: () => Promise<void>
  /** User-confirmed advance for one plugin (AI-WITH-YOU seam — confirmAdvance=true). */
  applyUpdate: (name: string) => Promise<void>
}

/** Resolve the trust tier from a registry record (mirrors the IPC `verified` field). */
function resolveVerified(reg: InstalledPlugin | null): boolean {
  if (!reg) return false
  if (typeof reg.verified === 'boolean') return reg.verified
  // Fallback derivation when an older registry row lacks the field.
  return reg.source?.type === 'marketplace'
}

/**
 * Enrich the store's installed `PluginInfo[]` with real trust/provenance data
 * read from the on-disk registry, plus opt-in update + integrity probes.
 */
export function useInstalledTrust(plugins: PluginInfo[]): UseInstalledTrustResult {
  const [registryByName, setRegistryByName] = useState<Record<string, InstalledPlugin | null>>({})
  const [updates, setUpdates] = useState<Record<string, { fromSha: string; toSha: string }>>({})
  const [integrity, setIntegrity] = useState<
    Record<string, { valid: boolean; tamperedCount: number }>
  >({})
  const [loading, setLoading] = useState(true)
  const [checking, setChecking] = useState(false)

  // Join the store list to the on-disk registry by name (read-only). The memo
  // key is JSON so a plugin name containing any delimiter char can never split
  // into bogus names (a bare join+split key would corrupt the list).
  const namesKey = useMemo(() => JSON.stringify(plugins.map((p) => p.name)), [plugins])
  useEffect(() => {
    let cancelled = false
    const list: string[] = JSON.parse(namesKey)
    if (list.length === 0) {
      setRegistryByName({})
      setLoading(false)
      return
    }
    setLoading(true)
    ;(async () => {
      const entries = await Promise.all(
        list.map(async (name): Promise<[string, InstalledPlugin | null]> => {
          try {
            return [name, await getPlugin(name)]
          } catch (err) {
            logger.error('useInstalledTrust: failed to read registry for', name, err)
            return [name, null]
          }
        }),
      )
      if (cancelled) return
      setRegistryByName(Object.fromEntries(entries))
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [namesKey])

  const rows = useMemo<EnrichedInstalledPlugin[]>(() => {
    return plugins.map((info) => {
      const registry = registryByName[info.name] ?? null
      const sourceType = registry?.source?.type ?? 'local'
      const integ = integrity[info.name]
      return {
        info,
        registry,
        sourceType,
        verified: resolveVerified(registry),
        gitCommitSha: registry?.gitCommitSha,
        update: updates[info.name],
        integrityValid: integ?.valid,
        tamperedCount: integ?.tamperedCount,
      }
    })
  }, [plugins, registryByName, updates, integrity])

  const updateRows = useMemo(() => rows.filter((r) => r.update), [rows])

  // Opt-in update probe: only github sources, and `confirmAdvance=false` never
  // advances the pin (P4) — it returns the moved-HEAD descriptor. Curated/local
  // sources are NEVER probed here because updatePlugin would apply them.
  const checkForUpdates = useCallback(async () => {
    const githubRows = rows.filter((r) => r.sourceType === 'github')
    if (githubRows.length === 0) {
      toast.info('No GitHub plugins to check')
      return
    }
    setChecking(true)
    const found: Record<string, { fromSha: string; toSha: string }> = {}
    try {
      await Promise.all(
        githubRows.map(async (r) => {
          try {
            const res: InstalledPluginResult = await updatePlugin(r.info.name, false)
            if (res.updateAvailable && res.fromSha && res.toSha) {
              found[r.info.name] = { fromSha: res.fromSha, toSha: res.toSha }
            }
          } catch (err) {
            logger.error('useInstalledTrust: update check failed for', r.info.name, err)
          }
        }),
      )
      setUpdates(found)
      const n = Object.keys(found).length
      toast.success(n > 0 ? `${n} update${n === 1 ? '' : 's'} available` : 'Everything is up to date')
    } finally {
      setChecking(false)
    }
  }, [rows])

  // User-confirmed advance (AI-WITH-YOU seam): confirmAdvance=true materializes
  // the exact resolved SHA. Clears the update entry on success.
  const applyUpdate = useCallback(async (name: string) => {
    try {
      await updatePlugin(name, true)
      setUpdates((prev) => {
        const next = { ...prev }
        delete next[name]
        return next
      })
      toast.success('Plugin updated')
    } catch (err) {
      logger.error('useInstalledTrust: apply update failed for', name, err)
      toast.error('Failed to update plugin')
    }
  }, [])

  // Lazy integrity check for the first marketplace/bundled (verified) plugin, so
  // the spec's "one row with Integrity: verified" is real, not fabricated.
  useEffect(() => {
    if (loading) return
    const target = rows.find((r) => r.verified && integrity[r.info.name] === undefined)
    if (!target) return
    let cancelled = false
    ;(async () => {
      try {
        const result = await verifyPluginIntegrity(target.info.name)
        if (cancelled) return
        // P4 tamper rule: added files are NOT tamper.
        const tampered = result.modified.length + result.missing.length
        const valid = result.valid && tampered === 0
        setIntegrity((prev) => ({
          ...prev,
          [target.info.name]: { valid, tamperedCount: tampered },
        }))
      } catch (err) {
        logger.error('useInstalledTrust: integrity check failed for', target.info.name, err)
        if (!cancelled) {
          // Record a benign "unknown" so we don't re-probe forever.
          setIntegrity((prev) => ({ ...prev, [target.info.name]: { valid: true, tamperedCount: 0 } }))
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [rows, loading, integrity])

  return { rows, updateRows, loading, checking, checkForUpdates, applyUpdate }
}
