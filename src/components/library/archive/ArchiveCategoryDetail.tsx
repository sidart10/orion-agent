/**
 * ArchiveCategoryDetail -- F-005 (PARA's 4th Cornerstone) §4.18.1 — the Archive
 * category detail view.
 *
 * One component covers all four category variants (Projects / Areas / Resources
 * / Sessions) via the `category` prop. It is the S2 detail surface reached by
 * clicking a `.cat-card` on the Archive hub (§4.18).
 *
 * Layout, top to bottom:
 *
 *  1. Breadcrumb — `Archive › {Category}`; the `Archive` crumb is clickable and
 *     navigates back to the hub.
 *  2. Page head — `{Category}` H1 + an "{n} archived" count + sub-copy.
 *  3. Sort tabs — `By date` / `By name` / `By size` / `Agent-owned`. Sort is
 *     local view state; switching tabs re-orders the in-memory list with NO
 *     Tauri round-trip.
 *  4. Filter row — a filename-only search box (F1 lock — NO semantic search).
 *  5. Date-grouped rows — each group is headed by an `MMMM YYYY` label
 *     (e.g. "April 2026"); each row is a List Row
 *     (dot + name + sub + meta) with hover-revealed
 *     `Open` (ghost) + `Restore` (gold-soft) actions.
 *
 * AI-WITH-YOU gate:
 *   - Each row carries exactly one gold-soft action (`Restore` — the user-owned
 *     seam); `Open` is a ghost. One gold per row.
 *   - `Restore` opens the restore dialog (IMPL-010) — it never archives or
 *     deletes silently. The whole surface is read-only browsing of cold storage.
 *
 * E2 boundary: sort tab + search query are local VIEW state (`useState`) — they
 * are NOT held in `archiveStore`. The store holds server-truth only.
 */

'use client'

import { useEffect, useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useArchiveStore } from '@/stores/archiveStore'
import type { ArchiveCategory, ArchivedItem } from '@/types/archive'

// =============================================================================
// Constants
// =============================================================================

/** Per-category presentation config. */
const CATEGORY_META: Record<
  ArchiveCategory,
  { label: string; searchNoun: string; subCopy: string }
> = {
  project: {
    label: 'Projects',
    searchNoun: 'projects',
    subCopy:
      "Projects you've wrapped up. Click any row to open as read-only — or hover and hit Restore to bring it back into active PARA.",
  },
  area: {
    label: 'Areas',
    searchNoun: 'areas',
    subCopy:
      "Areas you've stepped away from. Click any row to open as read-only — or hover and hit Restore to bring it back into active PARA.",
  },
  resource: {
    label: 'Resources',
    searchNoun: 'resources',
    subCopy:
      "Reference material you've set aside. Click any row to open as read-only — or hover and hit Restore to bring it back into active PARA.",
  },
  session: {
    label: 'Sessions',
    searchNoun: 'sessions',
    subCopy:
      "Past conversations you've archived. Click any row to open as read-only — or hover and hit Restore to bring it back into active PARA.",
  },
}

/** The List-Row dot color, per category identity. */
const CATEGORY_DOT: Record<ArchiveCategory, string> = {
  project: 'bg-orion-gold',
  area: 'bg-orion-success',
  resource: 'bg-orion-info',
  session: 'bg-orion-warning',
}

/** Sort tab keys. */
type SortKey = 'date' | 'name' | 'size' | 'agent'

/** Sort tabs shown left-to-right above the row list. */
const SORT_TABS: { key: SortKey; label: string }[] = [
  { key: 'date', label: 'By date' },
  { key: 'name', label: 'By name' },
  { key: 'size', label: 'By size' },
  { key: 'agent', label: 'Agent-owned' },
]

// =============================================================================
// Helpers
// =============================================================================

/** Epoch-ms of an ISO timestamp, or `0` if unparseable / absent. */
function timeOf(iso: string | null): number {
  if (!iso) return 0
  const t = new Date(iso).getTime()
  return Number.isNaN(t) ? 0 : t
}

/**
 * The `MMMM YYYY` group key for an archived item (e.g. "April 2026"). Items
 * with no parseable `archivedAt` collect under a trailing "Undated" group.
 */
function monthGroupKey(iso: string | null): string {
  const t = timeOf(iso)
  if (t === 0) return 'Undated'
  return new Date(t).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  })
}

/** Format an ISO timestamp as a compact "Apr 12" archive date. */
function formatArchiveDate(iso: string | null): string {
  const t = timeOf(iso)
  if (t === 0) return 'Date unknown'
  return new Date(t).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  })
}

/** Filename-only search match (F1 lock — no semantic search). */
function matchesSearch(name: string, query: string): boolean {
  if (!query) return true
  return name.toLowerCase().includes(query.toLowerCase())
}

/**
 * Whether an item is agent-owned.
 *
 * `ArchivedItem` (IMPL-007) carries no dedicated `agent_owner` field, so this
 * checks for the optional one defensively — the type is widened locally rather
 * than mutating the shared `ArchivedItem` shape. The Agent-owned sort tab uses
 * this to filter; when no item is agent-owned the tab simply shows an empty
 * group, which is honest.
 */
function isAgentOwned(item: ArchivedItem): boolean {
  const owner = (item as ArchivedItem & { agentOwner?: string | null })
    .agentOwner
  return typeof owner === 'string' && owner.length > 0
}

// =============================================================================
// Component
// =============================================================================

interface ArchiveCategoryDetailProps {
  /** Which archive category this detail view renders. */
  category: ArchiveCategory
  /** Navigate back to the Archive hub — wired to the `Archive` breadcrumb. */
  onBackToHub?: () => void
  /**
   * Open a read-only view of one archived item — wired to the row `Open`
   * action.
   */
  onOpenItem?: (item: ArchivedItem) => void
  /**
   * Open the restore dialog (IMPL-010, `ArchiveRestoreDialog`) for one item —
   * wired to the row `Restore` action. The parent owns dialog mounting.
   */
  onRestore?: (item: ArchivedItem) => void
}

export function ArchiveCategoryDetail({
  category,
  onBackToHub,
  onOpenItem,
  onRestore,
}: ArchiveCategoryDetailProps) {
  const items = useArchiveStore((s) => s.items)
  const selectedCategory = useArchiveStore((s) => s.selectedCategory)
  const loadCategoryItems = useArchiveStore((s) => s.loadCategoryItems)

  // --- View state (E2 boundary — local, NOT in the store) --------------------
  const [sort, setSort] = useState<SortKey>('date')
  const [search, setSearch] = useState('')

  const meta = CATEGORY_META[category]

  // --- Server-truth load -----------------------------------------------------
  // Load this category's archived items on mount and whenever `category`
  // changes (one component instance covers all four variants).
  useEffect(() => {
    void loadCategoryItems(category)
  }, [category, loadCategoryItems])

  // Only this category's items are relevant — the store holds one category at a
  // time, but guard against a mid-flight category swap reading stale rows.
  const categoryItems = useMemo<ArchivedItem[]>(
    () =>
      selectedCategory === category
        ? items.filter((item) => item.category === category)
        : [],
    [items, selectedCategory, category],
  )

  // Agent-owned counts for the sort-tab badge.
  const agentOwnedCount = useMemo(
    () => categoryItems.filter(isAgentOwned).length,
    [categoryItems],
  )

  // Search-filtered, then sort-tab-applied list.
  const visibleItems = useMemo<ArchivedItem[]>(() => {
    const filtered = categoryItems
      .filter((item) => matchesSearch(item.name, search))
      // The Agent-owned tab is a filter as well as a sort — it shows ONLY
      // items that have an agent owner.
      .filter((item) => sort !== 'agent' || isAgentOwned(item))

    const sorted = filtered.slice()
    if (sort === 'name') {
      sorted.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
      )
    } else {
      // 'date', 'size', and 'agent' all order newest-archived first. Size data
      // is not carried on `ArchivedItem`, so 'By size' degrades to the date
      // order rather than presenting a misleading sort.
      sorted.sort((a, b) => timeOf(b.archivedAt) - timeOf(a.archivedAt))
    }
    return sorted
  }, [categoryItems, search, sort])

  // Group the visible rows by `MMMM YYYY`, newest group first. "Undated" always
  // sorts last.
  const groups = useMemo<{ label: string; items: ArchivedItem[] }[]>(() => {
    const byKey = new Map<string, ArchivedItem[]>()
    for (const item of visibleItems) {
      const key = monthGroupKey(item.archivedAt)
      const bucket = byKey.get(key)
      if (bucket) bucket.push(item)
      else byKey.set(key, [item])
    }
    return Array.from(byKey.entries())
      .map(([label, groupItems]) => ({ label, items: groupItems }))
      .sort((a, b) => {
        if (a.label === 'Undated') return 1
        if (b.label === 'Undated') return -1
        // Newest group first — compare the newest item in each group.
        return (
          timeOf(b.items[0]?.archivedAt ?? null) -
          timeOf(a.items[0]?.archivedAt ?? null)
        )
      })
  }, [visibleItems])

  const hasVisibleRows = visibleItems.length > 0

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div
      data-testid={`archive-category-detail-${category}`}
      className="detail pt-4"
    >
      {/* Breadcrumb — Archive › {Category} */}
      <nav
        aria-label="Breadcrumb"
        className="crumbs flex items-center gap-2 text-[11px] text-orion-fg-subtle mb-5"
      >
        <button
          type="button"
          data-testid="archive-breadcrumb-hub"
          onClick={() => onBackToHub?.()}
          className="bg-transparent border-none text-orion-fg-subtle hover:text-orion-fg-muted transition-colors cursor-pointer"
        >
          Archive
        </button>
        <span className="crumbs-sep text-orion-fg-faint" aria-hidden="true">
          ›
        </span>
        <span className="text-orion-fg-muted">{meta.label}</span>
      </nav>

      {/* Page head */}
      <div className="page-head mb-7">
        <div className="page-title-row flex items-baseline gap-3.5 mb-2.5">
          <h1 className="page-title font-serif text-[32px] font-normal tracking-[-0.015em] leading-[1.1] text-orion-fg">
            {meta.label}
          </h1>
          <span className="page-count text-[13px] text-orion-fg-subtle tabular-nums">
            {categoryItems.length} archived
          </span>
        </div>
        <p className="page-sub text-sm text-orion-fg-muted max-w-[640px] leading-relaxed">
          {meta.subCopy}
        </p>
      </div>

      {/* Sort tabs */}
      <div
        role="tablist"
        aria-label="Sort archived items"
        className="sort-tabs flex gap-0.5 border-b border-orion-border mb-2"
      >
        {SORT_TABS.map(({ key, label }) => {
          const active = sort === key
          // Badge counts: 'date' shows the full count, 'agent' the agent-owned
          // subset. 'name'/'size' carry no badge in the mockup.
          const badge =
            key === 'date'
              ? categoryItems.length
              : key === 'agent'
                ? agentOwnedCount
                : null
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`archive-sort-${key}`}
              onClick={() => setSort(key)}
              className={cn(
                'sort-tab relative px-3 py-2 bg-transparent border-none text-[12px] transition-colors cursor-pointer',
                active
                  ? 'text-orion-fg'
                  : 'text-orion-fg-subtle hover:text-orion-fg-muted',
                active &&
                  "after:content-[''] after:absolute after:left-3 after:right-3 after:-bottom-px after:h-0.5 after:bg-orion-gold",
              )}
            >
              {label}
              {badge !== null && (
                <span
                  className={cn(
                    'sort-tab-count ml-1.5 px-1.5 py-px text-[10px] tabular-nums',
                    active
                      ? 'bg-orion-gold/20 text-orion-gold'
                      : 'bg-orion-bg-tertiary text-orion-fg-faint',
                  )}
                >
                  {badge}
                </span>
              )}
            </button>
          )
        })}
      </div>

      {/* Filter row — filename-only search (F1 lock — no semantic search) */}
      <div className="filter-row flex items-center gap-2.5 mt-6 mb-5">
        <div className="search-box flex flex-1 items-center gap-2 px-3.5 py-2.5 bg-orion-bg-tertiary border border-orion-border">
          <Search className="w-3.5 h-3.5 text-orion-fg-subtle" />
          <input
            type="text"
            data-testid="archive-detail-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search archived ${meta.searchNoun}…`}
            className="flex-1 bg-transparent border-none outline-hidden text-orion-fg text-sm placeholder:text-orion-fg-subtle"
          />
        </div>
      </div>

      {/* Column header */}
      <div className="col-head grid grid-cols-[24px_1fr_160px_120px_auto] items-center gap-4 px-4 pt-2 pb-1.5 border-b border-orion-border">
        <span aria-hidden="true" />
        <span className="col text-[10px] font-semibold tracking-[0.1em] uppercase text-orion-fg-faint">
          Name
        </span>
        <span className="col text-[10px] font-semibold tracking-[0.1em] uppercase text-orion-fg-faint">
          Archived
        </span>
        <span className="col text-[10px] font-semibold tracking-[0.1em] uppercase text-orion-fg-faint">
          Origin
        </span>
        <span className="col-spacer w-[120px]" aria-hidden="true" />
      </div>

      {/* Empty state — no items in this category */}
      {categoryItems.length === 0 ? (
        <div
          data-testid="archive-detail-empty-state"
          className="mt-14 text-center"
        >
          <p className="font-serif text-base text-orion-fg-muted">
            {meta.label} archive is empty.
          </p>
        </div>
      ) : !hasVisibleRows ? (
        /* No rows match the active search / sort filter. */
        <div
          data-testid="archive-detail-no-matches"
          className="mt-14 text-center"
        >
          <p className="font-serif text-base text-orion-fg-muted">
            {sort === 'agent'
              ? `No agent-owned ${meta.searchNoun} in this archive.`
              : `No archived ${meta.searchNoun} match your search.`}
          </p>
        </div>
      ) : (
        /* Date-grouped rows */
        groups.map((group) => (
          <section key={group.label}>
            <div className="day-label font-serif text-[11px] font-semibold uppercase tracking-[0.12em] text-orion-fg-subtle pt-5 pb-2">
              {group.label}
            </div>
            <div className="row-list flex flex-col">
              {group.items.map((item) => (
                <ArchiveRow
                  key={`${item.category}-${item.id}`}
                  item={item}
                  onOpen={() => onOpenItem?.(item)}
                  onRestore={() => onRestore?.(item)}
                />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  )
}

// =============================================================================
// Archive row (local subcomponent — not exported)
// =============================================================================

interface ArchiveRowProps {
  item: ArchivedItem
  /** Ghost action — open a read-only view of the archived item. */
  onOpen: () => void
  /** Gold-soft action — open the restore dialog (the user-owned seam). */
  onRestore: () => void
}

/**
 * One archived-item row — a List Row:
 * dot + name + sub + meta columns, with hover-revealed actions.
 *
 * AI-WITH-YOU >1-gold-per-view gate: the row exposes exactly TWO actions —
 * `Open` (ghost) and `Restore` (the single gold-soft accept seam). No `Delete`,
 * no second gold action. The non-hover row is clean — actions fade in on hover.
 */
function ArchiveRow({ item, onOpen, onRestore }: ArchiveRowProps) {
  const owner = (item as ArchivedItem & { agentOwner?: string | null })
    .agentOwner

  // Row sub-line: prefer the session type, else the archive path basename, else
  // a neutral fallback — provenance, never an empty cell.
  const subLine =
    item.sessionType ??
    (item.path ? item.path.split(/[\\/]/).pop() ?? item.path : 'Archived item')

  // "Origin" column: the maintaining agent if present, else a neutral label.
  const originLabel =
    typeof owner === 'string' && owner.length > 0
      ? `Maintained by ${owner}`
      : 'Manual archive'

  return (
    <div
      data-testid={`archive-row-${item.id}`}
      className={cn(
        'row group grid grid-cols-[24px_1fr_160px_120px_auto] items-center gap-4',
        'px-4 py-3 border-b border-orion-border cursor-pointer',
        'transition-colors hover:bg-orion-gold/[0.06]',
      )}
      onClick={onOpen}
    >
      {/* Row dot — category identity color */}
      <span
        className={cn(
          'row-dot w-2 h-2 rounded-full shrink-0',
          CATEGORY_DOT[item.category],
        )}
        aria-hidden="true"
      />

      {/* Name + sub */}
      <div className="row-info min-w-0">
        <div className="row-name font-serif text-[15px] leading-tight text-orion-fg-muted group-hover:text-orion-fg truncate mb-0.5">
          {item.name}
        </div>
        <div className="row-sub text-[11px] text-orion-fg-faint truncate">
          {subLine}
        </div>
      </div>

      {/* Archived date */}
      <span className="row-date text-[11px] text-orion-fg-subtle">
        {formatArchiveDate(item.archivedAt)}
      </span>

      {/* Origin (agent owner / manual) */}
      <span className="row-meta text-[11px] text-orion-fg-subtle truncate">
        {originLabel}
      </span>

      {/* Hover-revealed actions — Open (ghost) + Restore (gold-soft) */}
      <div className="row-actions flex gap-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
        <button
          type="button"
          data-testid={`archive-row-open-${item.id}`}
          onClick={(e) => {
            e.stopPropagation()
            onOpen()
          }}
          className={cn(
            'btn-row px-2.5 py-1 text-[11px] bg-transparent border border-orion-border',
            'text-orion-fg-muted hover:border-orion-fg-subtle hover:text-orion-fg',
            'transition-colors',
          )}
        >
          Open
        </button>
        <button
          type="button"
          data-testid={`archive-row-restore-${item.id}`}
          onClick={(e) => {
            e.stopPropagation()
            onRestore()
          }}
          className={cn(
            'btn-row px-2.5 py-1 text-[11px] font-medium border border-transparent',
            'bg-orion-gold/20 text-orion-gold',
            'hover:bg-orion-gold hover:text-[#1A1A1A] transition-colors',
          )}
        >
          Restore
        </button>
      </div>
    </div>
  )
}
