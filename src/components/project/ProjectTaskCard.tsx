'use client'

/**
 * ProjectTaskCard — the v3 Kanban card.
 *
 * Surface elevation, not flat fill: bg-surface + shadow, border invisible at
 * rest and revealed on hover. Title leads; ONE quiet meta line below it
 * (T-{seq} · assignee · due · P{n} right-aligned — doneAgo takes the right
 * slot on done cards). Optional typography-only note line (waiting on T-X /
 * red error). Hover reveals the gold "Let Orion take it" hand-off.
 *
 * Assignee types: 'human' (initials avatar) · 'agent' (gold initials) ·
 * 'orion' (gold-dot avatar — Orion itself, see assignee-menu.tsx).
 *
 * GATE-ON-REAL-DATA (AI-WITH-YOU): agent-step progress ("step 4 of 7") and ETA
 * prose are demo-only with no backing source → OMITTED. Only blockedBy-derived
 * "waiting on T-X" renders. A future capture task lights up live progress.
 */

import { ArrowRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/dropdown-menu'
import type { BoardTaskStatus } from './ProjectTasksBoard'

export interface ProjectTaskCardData {
  /** Task id (routing / dnd). */
  id: string
  /** Sequence → "T-{seq}"; falls back to identifier. */
  seq?: number | null
  identifier?: string | null
  title: string
  status: BoardTaskStatus
  /** 1–4 → "P{n}" (P1 = gold). */
  priority?: number | null
  assignee: { type: 'human' | 'agent' | 'orion'; initials: string; name: string }
  tags?: string[] | null
  /** Due date — `tone` drives gold (soon) / red (overdue). */
  due?: { label: string; tone?: 'soon' | 'overdue' } | null
  /** Dependency — rendered as "waiting on {blockedBy}" (blockedBy-derived only). */
  blockedBy?: string | null
  /** Optional red note for blocked-column cards. */
  errorNote?: string | null
  /** Done-state relative time (e.g. "Today 10:14"). */
  doneAgo?: string | null
}

export interface ProjectTaskCardProps extends ProjectTaskCardData {
  /** Open the task detail panel. */
  onClick?: () => void
  /** "Let Orion take it" hand-off → executeTask. */
  onAdvance?: () => void
  /**
   * Optional assignee picker — when provided, the assignee avatar+name becomes a
   * dropdown trigger (Orion / Me / agents / Unassigned). Built by the board via
   * buildAssigneeMenuItems. Omitted on the drag overlay + plain stories.
   */
  assigneeMenu?: DropdownMenuItem[]
  className?: string
}

/** 17px assignee avatar: orion = gold dot, agent = gold initials, human = quiet initials.
 *  Shared with TaskListView so the two surfaces render assignees identically. */
export function AssigneeAvatar({ type, initials }: { type: 'human' | 'agent' | 'orion'; initials: string }) {
  if (type === 'orion') {
    return (
      <span className="rounded-dot inline-flex h-[17px] w-[17px] shrink-0 items-center justify-center bg-orion-gold/12">
        <span className="rounded-dot h-[5px] w-[5px] bg-orion-gold" />
      </span>
    )
  }
  return (
    <span
      className={cn(
        'rounded-dot inline-flex h-[17px] w-[17px] shrink-0 items-center justify-center text-micro font-semibold leading-none',
        type === 'agent'
          ? 'bg-orion-gold/12 text-orion-gold'
          : 'border border-orion-border bg-orion-bg-tertiary text-orion-fg-muted',
      )}
    >
      {initials}
    </span>
  )
}

export function ProjectTaskCard({
  seq,
  identifier,
  title,
  status,
  priority,
  assignee,
  due,
  blockedBy,
  errorNote,
  doneAgo,
  onClick,
  onAdvance,
  assigneeMenu,
  className,
}: ProjectTaskCardProps) {
  const tid = typeof seq === 'number' ? `T-${seq}` : (identifier ?? null)
  const p = priority ?? null
  const isDone = status === 'done'
  // "Let Orion take it" = hand a human-owned, not-yet-done task to Orion.
  const showAdvance = !!onAdvance && assignee.type === 'human' && !isDone

  const avatarName = (
    <>
      <AssigneeAvatar type={assignee.type} initials={assignee.initials} />
      <span className="truncate">{assignee.name}</span>
    </>
  )

  return (
    <article
      onClick={onClick}
      className={cn(
        'rounded-card group relative flex cursor-pointer flex-col gap-2 border border-orion-border-subtle bg-orion-surface px-[15px] pb-3 pt-[13px] shadow-card transition-colors hover:border-orion-border-strong',
        isDone && 'opacity-60',
        className,
      )}
    >
      {/* title leads */}
      <div className={cn('text-[13px] font-medium leading-[1.45]', isDone ? 'text-orion-fg-muted' : 'text-orion-fg')}>
        {title}
      </div>

      {/* ONE meta line: T-id · assignee · due, priority (or done time) right-aligned */}
      <div className="flex min-h-[18px] items-center gap-2.5 text-orion-xs text-orion-fg-subtle">
        {tid && (
          <span className="shrink-0 whitespace-nowrap font-medium tabular-nums text-orion-fg-faint">{tid}</span>
        )}

        {assigneeMenu && assigneeMenu.length > 0 ? (
          <DropdownMenu
            trigger={
              <button
                type="button"
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap transition-colors hover:text-orion-fg-muted"
              >
                {avatarName}
              </button>
            }
            items={assigneeMenu}
            align="left"
          />
        ) : (
          <span className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap">{avatarName}</span>
        )}

        {due && (
          <span
            className={cn(
              'shrink-0 whitespace-nowrap',
              due.tone === 'overdue'
                ? 'text-orion-error'
                : due.tone === 'soon'
                  ? 'text-orion-gold'
                  : 'text-orion-fg-subtle',
            )}
          >
            {due.label}
          </span>
        )}

        {/* right slot: done time on done cards, else the priority marker */}
        {isDone && doneAgo ? (
          <span className="ml-auto shrink-0 whitespace-nowrap tabular-nums text-orion-fg-faint">{doneAgo}</span>
        ) : (
          p != null && (
            <span
              className={cn(
                'ml-auto shrink-0 text-2xs font-semibold tracking-[0.04em]',
                p === 1 ? 'text-orion-gold' : 'text-orion-fg-faint',
              )}
            >
              P{p}
            </span>
          )
        )}
      </div>

      {/* typography-only notes (no boxes) */}
      {blockedBy && (
        <div className="text-orion-2xs-lg leading-snug text-orion-fg-subtle">waiting on {blockedBy}</div>
      )}
      {errorNote && <div className="text-orion-2xs-lg leading-snug text-orion-error">{errorNote}</div>}

      {/* hand-off — the one gold action, hover-revealed */}
      {showAdvance && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onAdvance?.()
          }}
          aria-label="Let Orion take it"
          className="kb-advance-btn rounded-5 absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 whitespace-nowrap bg-orion-gold px-2.5 py-[3px] text-orion-2xs font-medium text-[#1A1A1A] opacity-0 shadow-card transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
        >
          <ArrowRight className="h-2.5 w-2.5" strokeWidth={2.5} />
          Let Orion take it
        </button>
      )}
    </article>
  )
}
