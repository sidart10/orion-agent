/**
 * ArchiveHub -- F-005 (PARA's 4th Cornerstone) §4.18 — the Archive landing page.
 *
 * Archive is cold storage: a searchable second vault, not a trash can. This hub
 * surfaces four sections, top to bottom:
 *
 *  1. Search + date-filter pills — filename / date / metadata only (F1 lock — NO
 *     semantic search).
 *  2. A 4-column category grid (Projects / Areas / Resources / Sessions), dimmed
 *     vs the active Library to read as cold storage.
 *  3. A 3-column "Recently archived" strip; each card hover-reveals a `Restore`
 *     pill.
 *  4. A "Stale candidates" list — AI-suggested rows (`autopilot_runs` proposed,
 *     C2 routing) each with a `Keep active` / `Archive` user-owned seam.
 *
 * AI-WITH-YOU gate:
 *   - Stale candidates are SUGGESTIONS only — Orion never archives autonomously.
 *     Each row's only gold action is `Archive` (the user-owned accept); `Keep
 *     active` is a ghost dismiss. Exactly one gold per row.
 *   - The "Recently archived" cards carry provenance: type + archive date.
 *
 * E2 boundary: search / type-filter / date-filter are local VIEW state
 * (`useState`) — they are NOT held in `archiveStore`. The store holds
 * server-truth only (categories, items, candidates, rules).
 */

'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  LayoutGrid,
  Users,
  FileText,
  Clock,
  Search,
  type LucideIcon,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useArchiveStore } from '@/stores/archiveStore'
import {
  getArchiveCategoryCounts,
  type ArchiveCategoryCounts,
} from '@/lib/ipc/archive'
import {
  ARCHIVE_CATEGORIES,
  type ArchiveCategory,
  type ArchivedItem,
  type StaleCandidate,
} from '@/types/archive'

// =============================================================================
// Constants
// =============================================================================

/** Per-category presentation config for the 4-column grid. */
const CATEGORY_META: Record<
  ArchiveCategory,
  { label: string; icon: LucideIcon; description: string }
> = {
  project: {
    label: 'Projects',
    icon: LayoutGrid,
    description: 'Completed projects. Restore to active, or leave as reference.',
  },
  area: {
    label: 'Areas',
    icon: Users,
    description: "Areas you've stepped away from — past roles, closed initiatives.",
  },
  resource: {
    label: 'Resources',
    icon: FileText,
    description: "Reference notes and files you're not actively using.",
  },
  session: {
    label: 'Sessions',
    icon: Clock,
    description: 'Past conversations, auto-tagged to their parent projects.',
  },
}

/** Type-filter pills shown left-to-right above the category grid. */
const TYPE_FILTERS: { key: 'all' | ArchiveCategory; label: string }[] = [
  { key: 'all', label: 'All types' },
  { key: 'project', label: 'Projects' },
  { key: 'area', label: 'Areas' },
  { key: 'resource', label: 'Resources' },
  { key: 'session', label: 'Sessions' },
]

/** Date-window filter pills. */
const DATE_FILTERS: { key: 'all' | '30d' | 'year'; label: string }[] = [
  { key: 'all', label: 'All time' },
  { key: '30d', label: 'Last 30 days' },
  { key: 'year', label: 'This year' },
]

/** How many recently-archived items the strip shows. */
const RECENT_LIMIT = 6

// =============================================================================
// Helpers
// =============================================================================

/** Format an ISO timestamp as a compact "Apr 12" archive date. */
function formatArchivedDate(iso: string | null): string {
  if (!iso) return 'Archived recently'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'Archived recently'
  return `Archived ${d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  })}`
}

/** Epoch-ms of an ISO timestamp, or `0` if unparseable. */
function timeOf(iso: string | null): number {
  if (!iso) return 0
  const t = new Date(iso).getTime()
  return Number.isNaN(t) ? 0 : t
}

/** True when `iso` falls inside the chosen date window. */
function withinDateWindow(
  iso: string | null,
  filter: 'all' | '30d' | 'year',
): boolean {
  if (filter === 'all') return true
  const t = timeOf(iso)
  if (t === 0) return false
  const now = Date.now()
  if (filter === '30d') return now - t <= 30 * 24 * 60 * 60 * 1000
  // 'year' — same calendar year as today.
  return new Date(t).getFullYear() === new Date(now).getFullYear()
}

/** Filename-only search match (F1 lock — no semantic search). */
function matchesSearch(name: string, query: string): boolean {
  if (!query) return true
  return name.toLowerCase().includes(query.toLowerCase())
}

// =============================================================================
// Component
// =============================================================================

interface ArchiveHubProps {
  /** Open a single category's detail view (IMPL-009). */
  onOpenCategory?: (category: ArchiveCategory) => void
  /** Open the restore dialog for one archived item (IMPL-010). */
  onRestore?: (item: ArchivedItem) => void
}

export function ArchiveHub({ onOpenCategory, onRestore }: ArchiveHubProps) {
  const categories = useArchiveStore((s) => s.categories)
  const items = useArchiveStore((s) => s.items)
  const staleCandidates = useArchiveStore((s) => s.staleCandidates)
  const loadCategoryItems = useArchiveStore((s) => s.loadCategoryItems)
  const loadStaleCandidates = useArchiveStore((s) => s.loadStaleCandidates)
  const acceptCandidate = useArchiveStore((s) => s.acceptCandidate)
  const dismissCandidate = useArchiveStore((s) => s.dismissCandidate)

  // --- View state (E2 boundary — local, NOT in the store) --------------------
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState<'all' | ArchiveCategory>('all')
  const [dateFilter, setDateFilter] = useState<'all' | '30d' | 'year'>('all')

  // FE-M2: real per-category counts for the grid. `archiveStore.items` only
  // holds ONE loaded category (E2 boundary), so it cannot count the other
  // three — the dedicated `get_archive_category_counts` IPC is a lightweight
  // scan/COUNT that returns all four. `null` until the first fetch resolves.
  const [categoryCounts, setCategoryCounts] =
    useState<ArchiveCategoryCounts | null>(null)

  // --- Server-truth load -----------------------------------------------------
  // The hub renders the recent strip from `items`; load + show stale proposals.
  useEffect(() => {
    void loadStaleCandidates()
    void loadCategoryItems('project')
  }, [loadCategoryItems, loadStaleCandidates])

  // FE-M2: fetch the real category counts on mount.
  useEffect(() => {
    let cancelled = false
    getArchiveCategoryCounts()
      .then((counts) => {
        if (!cancelled) setCategoryCounts(counts)
      })
      .catch((err) => {
        console.error('[ArchiveHub] getArchiveCategoryCounts failed:', err)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // FE-M1: honor a `#stale-candidates` deep-link (the Settings "Review N
  // suggestions" CTA). Runs once the candidates have rendered so the anchor
  // element exists; harmless when the hash is absent.
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      window.location.hash !== '#stale-candidates' ||
      staleCandidates.length === 0
    ) {
      return
    }
    const anchor = document.getElementById('stale-candidates')
    anchor?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [staleCandidates])

  // Recently-archived strip: newest first, filtered by search + type + date.
  const recentItems = useMemo<ArchivedItem[]>(() => {
    return items
      .filter((item) => typeFilter === 'all' || item.category === typeFilter)
      .filter((item) => withinDateWindow(item.archivedAt, dateFilter))
      .filter((item) => matchesSearch(item.name, search))
      .slice()
      .sort((a, b) => timeOf(b.archivedAt) - timeOf(a.archivedAt))
      .slice(0, RECENT_LIMIT)
  }, [items, typeFilter, dateFilter, search])

  // FE-M2: "anything archived?" now spans ALL categories via the real counts —
  // `items` alone only knows the one loaded category. Falls back to the loaded
  // `items` while the count fetch is still in flight.
  const totalArchivedCount = categoryCounts
    ? categoryCounts.project +
      categoryCounts.area +
      categoryCounts.resource +
      categoryCounts.session
    : items.length
  const hasAnyArchived = totalArchivedCount > 0
  const orderedCategories =
    categories.length > 0 ? categories : ARCHIVE_CATEGORIES

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div data-testid="archive-hub" className="detail pt-4">
      {/* Page head */}
      <div className="page-head mb-7">
        <div className="page-kicker text-[10px] font-semibold tracking-[0.14em] uppercase text-orion-fg-faint mb-3">
          Archive
        </div>
        <h1 className="page-title font-serif text-[32px] font-normal tracking-[-0.015em] leading-[1.1] text-orion-fg mb-2.5">
          Archive
        </h1>
        <p className="page-sub text-sm text-orion-fg-muted max-w-[640px] leading-relaxed">
          What you&apos;re done with — still here, still searchable. Anything you
          archive lives in cold storage: findable by name, tag, date, or an agent
          pulling reference. One click brings it back.
        </p>
      </div>

      {/* Search + filter row */}
      <div className="filter-row flex items-center gap-2.5 mt-7 mb-8">
        <div className="search-box flex flex-1 items-center gap-2 px-3.5 py-2.5 bg-orion-bg-tertiary border border-orion-border">
          <Search className="w-3.5 h-3.5 text-orion-fg-subtle" />
          <input
            type="text"
            data-testid="archive-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search archive — titles, tags, date…"
            className="flex-1 bg-transparent border-none outline-hidden text-orion-fg text-sm placeholder:text-orion-fg-subtle"
          />
        </div>
        {TYPE_FILTERS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            data-testid={`archive-type-filter-${key}`}
            onClick={() => setTypeFilter(key)}
            className={cn(
              'f-pill inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] border transition-colors',
              typeFilter === key
                ? 'bg-orion-gold/20 text-orion-gold border-transparent'
                : 'bg-orion-bg-tertiary text-orion-fg-muted border-orion-border hover:text-orion-fg',
            )}
          >
            {label}
          </button>
        ))}
        {DATE_FILTERS.filter((d) => d.key !== 'all').map(({ key, label }) => (
          <button
            key={key}
            type="button"
            data-testid={`archive-date-filter-${key}`}
            onClick={() =>
              setDateFilter((prev) => (prev === key ? 'all' : key))
            }
            className={cn(
              'f-pill inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] border transition-colors',
              dateFilter === key
                ? 'bg-orion-gold/20 text-orion-gold border-transparent'
                : 'bg-orion-bg-tertiary text-orion-fg-muted border-orion-border hover:text-orion-fg',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Empty state — nothing archived yet */}
      {!hasAnyArchived && staleCandidates.length === 0 ? (
        <div data-testid="archive-empty-state" className="mt-16 text-center">
          <LayoutGrid className="w-8 h-8 mx-auto text-orion-fg-subtle/30 mb-4" />
          <p className="font-serif text-base text-orion-fg-muted">
            Nothing archived yet.
          </p>
          <p className="text-[11px] uppercase tracking-[0.08em] text-orion-fg-subtle mt-2">
            When you&apos;re done with a project, use the 3-dot menu to send it
            here.
          </p>
        </div>
      ) : (
        <>
          {/* ── By category ──────────────────────────────────────────────── */}
          <div className="section-divider flex items-center gap-3.5 mt-8 mb-4">
            <span className="section-label text-[10px] font-semibold tracking-[0.12em] uppercase text-orion-fg-faint shrink-0">
              By category
            </span>
            <span className="section-line flex-1 h-px bg-gradient-to-r from-orion-border to-transparent" />
          </div>
          <div className="cat-grid grid grid-cols-4 gap-3.5">
            {orderedCategories.map((category) => {
              const meta = CATEGORY_META[category]
              const Icon = meta.icon
              return (
                <button
                  key={category}
                  type="button"
                  data-testid={`archive-category-${category}`}
                  onClick={() => onOpenCategory?.(category)}
                  className={cn(
                    'cat-card text-left p-5 bg-orion-surface shadow-xs',
                    'opacity-[0.88] hover:opacity-100 hover:shadow-sm',
                    'transition-[opacity,box-shadow] duration-100 cursor-pointer',
                  )}
                >
                  <div className="cat-card-head flex items-center gap-2.5 mb-3">
                    <Icon className="w-3.5 h-3.5 text-orion-fg-subtle" />
                    <span className="cat-card-name font-serif text-[15px] text-orion-fg flex-1">
                      {meta.label}
                    </span>
                  </div>
                  <div className="cat-card-count font-serif text-[28px] leading-none text-orion-fg-muted mb-1.5 tabular-nums">
                    {categoryCounts?.[category] ?? 0}
                  </div>
                  <div className="cat-card-desc text-[11px] text-orion-fg-subtle leading-snug">
                    {meta.description}
                  </div>
                </button>
              )
            })}
          </div>

          {/* ── Recently archived ────────────────────────────────────────── */}
          {recentItems.length > 0 && (
            <>
              <div className="section-divider flex items-center gap-3.5 mt-8 mb-4">
                <span className="section-label text-[10px] font-semibold tracking-[0.12em] uppercase text-orion-fg-faint shrink-0">
                  Recently archived
                </span>
                <span className="section-line flex-1 h-px bg-gradient-to-r from-orion-border to-transparent" />
              </div>
              <div className="recent-grid grid grid-cols-3 gap-3">
                {recentItems.map((item) => (
                  <div
                    key={`${item.category}-${item.id}`}
                    data-testid={`archive-recent-${item.id}`}
                    className={cn(
                      'recent-card group relative p-3.5 bg-orion-surface border border-orion-border',
                      'hover:border-orion-fg-subtle hover:-translate-y-px',
                      'transition-[border-color,transform] duration-100',
                    )}
                  >
                    <button
                      type="button"
                      data-testid={`archive-restore-${item.id}`}
                      onClick={() => onRestore?.(item)}
                      className={cn(
                        'restore-action absolute top-2.5 right-3 px-2.5 py-1 text-[10px] font-medium',
                        'bg-orion-gold/20 text-orion-gold border-none',
                        'opacity-0 group-hover:opacity-100 transition-opacity',
                        'hover:bg-orion-gold hover:text-[#1A1A1A]',
                      )}
                    >
                      Restore
                    </button>
                    <div className="recent-head flex items-center gap-2 mb-2">
                      <span className="recent-type text-[9px] font-semibold tracking-[0.08em] uppercase text-orion-fg-subtle">
                        {CATEGORY_META[item.category].label.replace(/s$/, '')}
                      </span>
                    </div>
                    <div className="recent-title font-serif text-base text-orion-fg-muted leading-tight mb-2">
                      {item.name}
                    </div>
                    <div className="recent-meta flex items-center gap-2.5 text-[11px] text-orion-fg-subtle">
                      <span>{formatArchivedDate(item.archivedAt)}</span>
                      {item.sessionType && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{item.sessionType}</span>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* ── Stale candidates — AI-suggested, user-owned seam ──────────── */}
          {staleCandidates.length > 0 && (
            <>
              {/* FE-M1: anchor target for the Settings "Review N suggestions"
                  deep-link (#stale-candidates). */}
              <div
                id="stale-candidates"
                className="section-divider flex items-center gap-3.5 mt-8 mb-4 scroll-mt-8"
              >
                <span className="section-label text-[10px] font-semibold tracking-[0.12em] uppercase text-orion-fg-faint shrink-0">
                  Stale candidates · suggested by Orion
                </span>
                <span className="section-line flex-1 h-px bg-gradient-to-r from-orion-border to-transparent" />
              </div>
              <div className="stale-list flex flex-col gap-2">
                {staleCandidates.map((candidate) => (
                  <StaleCandidateRow
                    key={candidate.autopilotRunId}
                    candidate={candidate}
                    onKeepActive={() => dismissCandidate(candidate)}
                    onArchive={() => {
                      void acceptCandidate(candidate)
                    }}
                  />
                ))}
              </div>
              <p className="stale-note text-[11px] text-orion-fg-subtle mt-3 pl-0.5">
                These are suggestions — Orion never archives on its own.
                Configure auto-archive rules in{' '}
                <span className="text-orion-gold">
                  Settings &middot; Automations
                </span>
                .
              </p>
            </>
          )}
        </>
      )}
    </div>
  )
}

// =============================================================================
// Stale candidate row
// =============================================================================

interface StaleCandidateRowProps {
  candidate: StaleCandidate
  /** Ghost dismiss — removes from suggestions, NEVER archives (AI-WITH-YOU). */
  onKeepActive: () => void
  /** Gold accept — the user-owned seam that archives the entity. */
  onArchive: () => void
}

/**
 * One stale-candidate row. Per the AI-WITH-YOU >1-gold-per-view gate, the row
 * carries exactly TWO actions: `Keep active` (ghost dismiss) and `Archive` (the
 * single gold accept). No other action, no `Delete`.
 */
function StaleCandidateRow({
  candidate,
  onKeepActive,
  onArchive,
}: StaleCandidateRowProps) {
  return (
    <div
      data-testid={`archive-stale-${candidate.autopilotRunId}`}
      className="stale-row flex items-center gap-3.5 px-4 py-3 bg-orion-bg-secondary border border-orion-border"
    >
      <span className="stale-dot w-1.5 h-1.5 rounded-full bg-orion-fg-subtle shrink-0" />
      <div className="stale-info flex-1">
        <div className="stale-name text-sm text-orion-fg mb-0.5">
          {candidate.archiveEntityId}
        </div>
        <div className="stale-reason text-[11px] text-orion-fg-subtle">
          {candidate.archiveReason ?? 'Flagged stale by an auto-archive rule.'}
        </div>
      </div>
      <div className="stale-actions flex gap-1.5 shrink-0">
        <button
          type="button"
          data-testid={`archive-keep-${candidate.autopilotRunId}`}
          onClick={onKeepActive}
          className={cn(
            'btn-mini px-2.5 py-1 text-[11px] bg-transparent border border-orion-border',
            'text-orion-fg-muted hover:border-orion-fg-subtle hover:text-orion-fg',
            'transition-colors',
          )}
        >
          Keep active
        </button>
        <button
          type="button"
          data-testid={`archive-accept-${candidate.autopilotRunId}`}
          onClick={onArchive}
          className={cn(
            'btn-mini px-2.5 py-1 text-[11px] font-medium border',
            'bg-orion-gold text-[#1A1A1A] border-orion-gold',
            'hover:bg-orion-gold/90 transition-colors',
          )}
        >
          Archive
        </button>
      </div>
    </div>
  )
}
