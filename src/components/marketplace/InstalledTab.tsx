'use client'

import { Puzzle } from 'lucide-react'
import { useShallow } from 'zustand/shallow'
import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { InstalledRow } from './InstalledRow'
import { useInstalledTrust } from './useInstalledTrust'

/** Small-caps group header with a trailing count (no decorative hairline). */
function GroupHead({ name, count, accent }: { name: string; count: number; accent?: boolean }) {
  return (
    <div className="mb-3 flex items-baseline gap-3">
      <span
        className={[
          'text-[11px] font-semibold uppercase tracking-[0.14em]',
          accent ? 'text-orion-gold' : 'text-orion-fg-muted',
        ].join(' ')}
      >
        {name}
      </span>
      <span className="text-[11px] tabular-nums text-orion-fg-faint">{count}</span>
    </div>
  )
}

export function InstalledTab() {
  const loading = useMarketplaceStore((s) => s.loading)
  const error = useMarketplaceStore((s) => s.error)
  const loadPlugins = useMarketplaceStore((s) => s.loadPlugins)
  const plugins = useMarketplaceStore(useShallow((s) => s.filteredPlugins()))
  const togglePlugin = useMarketplaceStore((s) => s.togglePlugin)
  const selectPlugin = useMarketplaceStore((s) => s.selectPlugin)
  const searchQuery = useMarketplaceStore((s) => s.searchQuery)

  const { rows, updateRows, checking, checkForUpdates, applyUpdate } = useInstalledTrust(plugins)

  // Loading skeletons (row-shaped)
  if (loading) {
    return (
      <div className="flex flex-col gap-1.5">
        {[1, 2, 3].map((i) => (
          <div
            key={i}
            className="flex items-center gap-4 rounded-card border border-orion-border bg-orion-bg-secondary px-4 py-3.5"
          >
            <div className="h-[38px] w-[38px] rounded-6 bg-orion-bg-tertiary animate-pulse" />
            <div className="flex-1">
              <div className="mb-2 h-3.5 w-1/3 rounded-3 bg-orion-bg-tertiary animate-pulse" />
              <div className="h-3 w-2/3 rounded-3 bg-orion-bg-tertiary/60 animate-pulse" />
            </div>
            <div className="h-[18px] w-8 rounded-pill bg-orion-bg-tertiary animate-pulse" />
          </div>
        ))}
      </div>
    )
  }

  // Error state
  if (error) {
    return (
      <div className="py-16 text-center">
        <p className="mb-4 text-sm text-orion-error">{error}</p>
        <button
          onClick={loadPlugins}
          className="text-xs uppercase tracking-luxury text-orion-gold hover:text-orion-gold/80"
        >
          Retry
        </button>
      </div>
    )
  }

  // Search no-results
  if (plugins.length === 0 && searchQuery.trim()) {
    return (
      <div className="py-16 text-center" data-testid="search-no-results">
        <Puzzle className="mx-auto mb-4 h-10 w-10 text-orion-fg-subtle" />
        <p className="text-sm text-orion-fg-muted">No plugins match &ldquo;{searchQuery}&rdquo;</p>
        <p className="mt-1 text-xs text-orion-fg-subtle">Try a different search term.</p>
      </div>
    )
  }

  // Empty state — no plugins installed (honest)
  if (plugins.length === 0) {
    return (
      <div className="py-16 text-center" data-testid="no-packs-installed">
        <Puzzle className="mx-auto mb-4 h-10 w-10 text-orion-fg-subtle" />
        <p className="text-sm text-orion-fg-muted">No plugins installed yet</p>
        <p className="mt-1 text-xs text-orion-fg-subtle">
          Plugins add skills, agents, and connectors to Orion.
        </p>
      </div>
    )
  }

  // Honest counts from real installed data
  const total = plugins.length
  const enabledCount = plugins.filter((p) => p.enabled).length
  const updateCount = updateRows.length
  const allRows = rows

  return (
    <div>
      {/* Hero */}
      <header className="mb-4 flex items-end justify-between gap-6 pb-5">
        <div className="min-w-0">
          <h1 className="mb-2 font-serif text-[32px] font-normal leading-[1.1] tracking-[-0.01em] text-orion-fg">
            Installed
          </h1>
          <p className="max-w-[720px] text-[13.5px] leading-[1.55] text-orion-fg-muted">
            <strong className="font-medium text-orion-fg">
              {total} plugin{total === 1 ? '' : 's'}
            </strong>
            <span aria-hidden="true" className="mx-1.5 text-orion-fg-faint">
              ·
            </span>
            {enabledCount} enabled
            {updateCount > 0 ? (
              <>
                <span aria-hidden="true" className="mx-1.5 text-orion-fg-faint">
                  ·
                </span>
                {updateCount} update{updateCount === 1 ? '' : 's'} available
              </>
            ) : null}
            . Each plugin is pinned to a specific commit — nothing updates without your
            confirmation.
          </p>
        </div>
        <button
          type="button"
          onClick={checkForUpdates}
          disabled={checking}
          className="shrink-0 rounded-6 border border-orion-border bg-transparent px-3 py-1.5 text-[12px] text-orion-fg-muted transition-colors hover:border-orion-border hover:text-orion-fg disabled:opacity-50"
        >
          {checking ? 'Checking…' : 'Check for updates'}
        </button>
      </header>

      {/* Updates available */}
      {updateCount > 0 ? (
        <section className="mb-9">
          <GroupHead name="Updates available" count={updateCount} accent />
          <div className="flex flex-col gap-1.5">
            {updateRows.map((row) => (
              <InstalledRow
                key={row.info.name}
                row={row}
                update
                onToggle={(enabled) => togglePlugin(row.info.name, enabled)}
                onManage={() => selectPlugin(row.info.name)}
                onApplyUpdate={() => applyUpdate(row.info.name)}
              />
            ))}
          </div>
        </section>
      ) : null}

      {/* All installed */}
      <section>
        <GroupHead name="All installed" count={total} />
        <div className="flex flex-col gap-1.5">
          {allRows.map((row) => (
            <InstalledRow
              key={row.info.name}
              row={row}
              onToggle={(enabled) => togglePlugin(row.info.name, enabled)}
              onManage={() => selectPlugin(row.info.name)}
            />
          ))}
        </div>
      </section>
    </div>
  )
}
