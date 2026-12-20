/**
 * SessionsTabView — the project Sessions tab (v3).
 *
 * Day-grouped session row-cards (Today / Yesterday / Earlier) — gap-separated,
 * outlined cards (containment border only; NO row-divider hairlines, NO gold
 * left-strip — the old E-D version's accent strip + dividers are gone per the
 * no-decorative-lines rule). Toolbar = search + sort. Below: a "Related agent
 * runs" seam (single-home model) sourced from real project task-runs.
 *
 * GATE-ON-REAL-DATA (AI-WITH-YOU): the mockup's per-session model pill
 * ("Claude Sonnet") has no backing field on SessionMetadata → OMITTED. The
 * "step 4 of 7" run progress is W7-deferred → OMITTED. Related agent runs render
 * only when real task-run activity exists; otherwise the section is omitted.
 */

'use client'

import { useMemo, useState } from 'react'
import { Plus, Search, ChevronDown, ArrowRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useProjectSessions, type EnrichedSession } from '@/hooks/useProjectSessions'
import { useProjectActivity } from '@/hooks/useProjectActivity'
import type { ProjectActivityRow } from '@/lib/para/queries/activity-feed'
import { formatRelativeTime } from '@/lib/cron-helpers'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface SessionsTabViewProps {
  projectId: string
  onSelectSession: (sessionId: string) => void
  onNewSession: () => void
}

type SortKey = 'recent' | 'oldest'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function initialsOf(name: string): string {
  const p = name.trim().split(/[\s-]+/).filter(Boolean)
  if (p.length === 0) return '?'
  return (p.length === 1 ? p[0].slice(0, 2) : p[0][0] + p[p.length - 1][0]).toUpperCase()
}

/** Local midnight epoch for a date N days before today. */
function dayStart(offsetDays: number): number {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - offsetDays)
  return d.getTime()
}

interface DayGroup {
  label: string
  sessions: EnrichedSession[]
}

/** Bucket sessions into Today / Yesterday / Earlier by lastActive (mockup's 3 groups). */
function groupByDay(sessions: EnrichedSession[]): DayGroup[] {
  const today = dayStart(0)
  const yesterday = dayStart(1)
  const buckets: Record<'today' | 'yesterday' | 'earlier', EnrichedSession[]> = {
    today: [],
    yesterday: [],
    earlier: [],
  }
  for (const s of sessions) {
    const t = new Date(s.lastActive).getTime()
    if (!Number.isFinite(t)) buckets.earlier.push(s)
    else if (t >= today) buckets.today.push(s)
    else if (t >= yesterday) buckets.yesterday.push(s)
    else buckets.earlier.push(s)
  }
  const out: DayGroup[] = []
  if (buckets.today.length) out.push({ label: 'Today', sessions: buckets.today })
  if (buckets.yesterday.length) out.push({ label: 'Yesterday', sessions: buckets.yesterday })
  if (buckets.earlier.length) out.push({ label: 'Earlier', sessions: buckets.earlier })
  return out
}

/** Status-dot bucket from real session state. */
function dotKind(s: EnrichedSession): 'active' | 'recent' | 'idle' {
  if (s.isActive) return 'active'
  return s.messageCount > 0 ? 'recent' : 'idle'
}

// ---------------------------------------------------------------------------
// Status dot
// ---------------------------------------------------------------------------

function SessionDot({ kind }: { kind: 'active' | 'recent' | 'idle' }) {
  if (kind === 'active') {
    return (
      <span
        className="rounded-dot h-2 w-2 shrink-0 animate-pulse bg-orion-gold"
        style={{ boxShadow: '0 0 0 3px rgba(212,175,55,0.16)' }}
      />
    )
  }
  if (kind === 'recent') {
    return <span className="rounded-dot h-2 w-2 shrink-0 bg-orion-success" />
  }
  return <span className="rounded-dot h-2 w-2 shrink-0 border border-orion-fg-subtle bg-transparent" />
}

// ---------------------------------------------------------------------------
// Session card
// ---------------------------------------------------------------------------

function SessionCard({
  session,
  onSelect,
}: {
  session: EnrichedSession
  onSelect: (id: string) => void
}) {
  const kind = dotKind(session)
  const isActive = kind === 'active'
  return (
    <button
      data-testid="session-row"
      onClick={() => onSelect(session.id)}
      className={cn(
        'group flex w-full items-center gap-3.5 rounded-10 border px-4 py-3 text-left transition-colors',
        isActive
          ? 'border-orion-gold/30 bg-orion-gold/[0.06]'
          : 'border-orion-border bg-orion-surface hover:border-orion-border-strong hover:bg-orion-bg-secondary',
      )}
    >
      <SessionDot kind={kind} />

      <div className="min-w-0 flex-1">
        <div
          className={cn(
            'truncate text-orion-base font-medium text-orion-fg transition-colors',
            !isActive && 'group-hover:text-orion-gold',
          )}
        >
          {session.title || session.displayName}
        </div>
        <div className="mt-1 flex items-center gap-2 text-orion-xs text-orion-fg-subtle">
          <span>{session.messageCount} {session.messageCount === 1 ? 'message' : 'messages'}</span>
          {session.durationLabel && (
            <>
              <span className="text-orion-fg-faint" aria-hidden="true">·</span>
              <span>{session.durationLabel}</span>
            </>
          )}
        </div>
      </div>

      {isActive ? (
        <span className="shrink-0 text-orion-2xs font-semibold uppercase tracking-[0.08em] text-orion-gold">
          Active
        </span>
      ) : (
        <span className="shrink-0 text-orion-xs tabular-nums text-orion-fg-subtle">
          {formatRelativeTime(session.lastActive)}
        </span>
      )}
    </button>
  )
}

// ---------------------------------------------------------------------------
// Related agent runs (single-home seam — real task-run activity)
// ---------------------------------------------------------------------------

interface RelatedRun {
  key: string
  agentName: string
  taskTitle: string
  taskSeq?: number | null
  status: string
  sessionId: string | null
}

function toRelatedRuns(rows: ProjectActivityRow[]): RelatedRun[] {
  const seen = new Set<string>()
  const runs: RelatedRun[] = []
  for (const r of rows) {
    if (r.kind !== 'agent' || !r.agentName) continue
    const key = `${r.agentName}::${r.taskId ?? r.taskTitle ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    runs.push({
      key,
      agentName: r.agentName,
      taskTitle: r.taskTitle || 'Untitled task',
      taskSeq: r.taskSeq,
      status: r.runStatus || (r.runEvent === 'completed' ? 'completed' : 'running'),
      sessionId: r.sessionId,
    })
    if (runs.length >= 4) break
  }
  return runs
}

function RelatedRuns({
  runs,
  onOpen,
}: {
  runs: RelatedRun[]
  onOpen: (sessionId: string) => void
}) {
  return (
    <section className="mt-10" aria-label="Related agent runs">
      <div className="mb-2">
        <span className="text-orion-2xs font-semibold uppercase tracking-[0.14em] text-orion-fg-subtle">
          Related agent runs
        </span>
      </div>
      <p className="mb-4 max-w-[640px] text-orion-xs-lg leading-relaxed text-orion-fg-subtle">
        Agents working on this project&apos;s tasks run in their own workspace. Open one to watch the
        live trace, redirect it, or stop it.
      </p>
      <div className="flex flex-col gap-2">
        {runs.map((run) => {
          const isLive = run.status === 'running' || run.status === 'dispatched' || run.status === 'queued'
          return (
            <div
              key={run.key}
              className="flex items-center gap-3.5 rounded-10 border border-orion-border bg-orion-bg-secondary px-4 py-3"
            >
              <span className="rounded-dot inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center bg-orion-gold/12 text-orion-2xs font-semibold text-orion-gold">
                {initialsOf(run.agentName)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-orion-sm font-medium text-orion-fg">
                  <span className="text-orion-gold">{run.agentName}</span>
                  <span className="mx-1.5 text-orion-fg-faint" aria-hidden="true">·</span>
                  {run.taskTitle}
                </div>
                <div className="mt-1 flex items-center gap-2 text-orion-xs text-orion-fg-subtle">
                  {typeof run.taskSeq === 'number' && (
                    <>
                      <span className="tabular-nums">T-{run.taskSeq}</span>
                      <span className="text-orion-fg-faint" aria-hidden="true">·</span>
                    </>
                  )}
                  <span className={isLive ? 'font-medium text-orion-gold' : undefined}>{run.status}</span>
                </div>
              </div>
              {run.sessionId && (
                <button
                  type="button"
                  onClick={() => onOpen(run.sessionId!)}
                  className="rounded-6 inline-flex shrink-0 items-center gap-1.5 border border-orion-gold/30 px-3 py-1.5 text-orion-xs text-orion-gold transition-colors hover:bg-orion-gold hover:text-[#1A1A1A]"
                >
                  Open run
                  <ArrowRight className="h-3 w-3" strokeWidth={2} />
                </button>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

// ---------------------------------------------------------------------------
// SessionsTabView (main export)
// ---------------------------------------------------------------------------

export function SessionsTabView({
  projectId,
  onSelectSession,
  onNewSession,
}: SessionsTabViewProps) {
  const { sessions, totalCount, isLoading, isLoadingMore, hasMore, loadMore } =
    useProjectSessions(projectId)
  const { rows: activityRows } = useProjectActivity(projectId)

  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<SortKey>('recent')

  const activeCount = useMemo(() => sessions.filter((s) => s.isActive).length, [sessions])

  // Search → sort → group by day (client-side over the loaded page).
  const groups = useMemo(() => {
    const q = search.trim().toLowerCase()
    const filtered = q
      ? sessions.filter((s) => (s.title || s.displayName).toLowerCase().includes(q))
      : sessions
    const sorted = [...filtered].sort((a, b) => {
      const ta = new Date(a.lastActive).getTime()
      const tb = new Date(b.lastActive).getTime()
      return sort === 'recent' ? tb - ta : ta - tb
    })
    return groupByDay(sorted)
  }, [sessions, search, sort])

  const relatedRuns = useMemo(() => toRelatedRuns(activityRows), [activityRows])

  // -- Loading state --------------------------------------------------------
  if (isLoading) {
    return <div className="py-12 text-center text-orion-sm text-orion-fg-muted">Loading sessions…</div>
  }

  // -- Empty state ----------------------------------------------------------
  if (sessions.length === 0) {
    return (
      <div>
        <IntroRow total={0} active={0} onNewSession={onNewSession} />
        <div className="py-16 text-center">
          <p className="mb-4 text-orion-sm text-orion-fg-muted">No sessions yet.</p>
          <button onClick={onNewSession} className="text-orion-sm text-orion-gold hover:underline">
            Start your first session
          </button>
        </div>
      </div>
    )
  }

  // -- Populated state ------------------------------------------------------
  return (
    <div>
      <IntroRow total={totalCount} active={activeCount} onNewSession={onNewSession} />

      {/* Toolbar: search + sort (filter pills omitted — no real per-session
          owner/agent signal to back them). */}
      <div className="mb-6 flex items-center gap-2.5">
        <div className="rounded-card flex min-w-[220px] items-center gap-[7px] border border-orion-border bg-orion-bg-secondary px-[11px] py-1.5">
          <Search className="h-[13px] w-[13px] shrink-0 text-orion-fg-subtle" strokeWidth={1.8} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search sessions…"
            className="w-full flex-1 bg-transparent text-orion-sm text-orion-fg outline-hidden placeholder:text-orion-fg-faint"
          />
        </div>
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => setSort((s) => (s === 'recent' ? 'oldest' : 'recent'))}
          className="rounded-card inline-flex items-center gap-1.5 border border-orion-border px-[11px] py-1.5 text-orion-sm text-orion-fg-muted transition-colors hover:border-orion-border-strong"
        >
          {sort === 'recent' ? 'Recent' : 'Oldest'}
          <ChevronDown className="h-[11px] w-[11px]" strokeWidth={2} />
        </button>
      </div>

      {/* Day groups */}
      {groups.length === 0 ? (
        <p className="py-10 text-center text-orion-sm text-orion-fg-subtle">No sessions match “{search}”.</p>
      ) : (
        groups.map((g) => (
          <div key={g.label} className="mb-6">
            <div className="mb-2.5 flex items-center gap-2 text-orion-xs font-medium text-orion-fg-subtle">
              {g.label}
              <span className="text-orion-fg-faint">· {g.sessions.length}</span>
            </div>
            <div className="flex flex-col gap-2">
              {g.sessions.map((s) => (
                <SessionCard key={s.id} session={s} onSelect={onSelectSession} />
              ))}
            </div>
          </div>
        ))
      )}

      {/* Related agent runs (omitted when there is no real run activity) */}
      {relatedRuns.length > 0 && <RelatedRuns runs={relatedRuns} onOpen={onSelectSession} />}

      {/* Footnote */}
      <div className="mt-8 text-center text-orion-xs text-orion-fg-faint">
        Showing {sessions.length} of {totalCount} session{totalCount === 1 ? '' : 's'}
        {hasMore && (
          <>
            {' · '}
            <button
              onClick={loadMore}
              disabled={isLoadingMore}
              className="text-orion-fg-subtle transition-colors hover:text-orion-fg-muted"
            >
              {isLoadingMore ? 'Loading…' : 'Load more'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Intro row (summary + New session) — mirrors the Tasks tab intro pattern
// ---------------------------------------------------------------------------

function IntroRow({
  total,
  active,
  onNewSession,
}: {
  total: number
  active: number
  onNewSession: () => void
}) {
  return (
    <div className="mb-5 flex items-start justify-between gap-6">
      <p className="max-w-[720px] text-orion-base-lg text-orion-fg-muted">
        Every conversation in this project
        <span className="mx-1.5 text-orion-fg-faint" aria-hidden="true">·</span>
        <span className="text-orion-fg">{total}</span> session{total === 1 ? '' : 's'}
        {active > 0 && (
          <>
            <span className="mx-1.5 text-orion-fg-faint" aria-hidden="true">·</span>
            <span className="text-orion-gold">{active} active now</span>
          </>
        )}
      </p>
      <button
        type="button"
        onClick={onNewSession}
        className="rounded-6 inline-flex shrink-0 items-center gap-1.5 bg-orion-gold px-4 py-2 text-orion-sm font-medium text-[#1A1A1A] transition-opacity hover:opacity-90"
      >
        <Plus className="h-[13px] w-[13px]" strokeWidth={2.5} />
        New session
      </button>
    </div>
  )
}
