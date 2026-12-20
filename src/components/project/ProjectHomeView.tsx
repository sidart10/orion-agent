'use client'

/**
 * ProjectHomeView — the Home tab content (TASK-002).
 *
 * Full editorial Home: Timeline → Composer → Right-now → two-col (What Orion knows +
 * Open tasks) → Activity feed, with a 280px sticky Recent-sessions rail. Every section
 * is DATA-DRIVEN via props: pass real data to populate, pass null/empty to omit the
 * section (gate-on-real-data — never fabricate). Storybook (ProjectHomeView.stories)
 * renders it fully populated for visual verification; the app wires real data per wave.
 *
 * Composer is the SINGLE gold action (hero has no CTA).
 */

import { useState, useRef, useCallback, type ReactNode, type KeyboardEvent } from 'react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui'
import { PulseDot, ProgressFill, SegmentBar, StatusDot, type SegmentState } from './_primitives'
import { FileRow, MediaThumb, type BrowserFile } from './ProjectFilesView'

// ── Public data shapes ──────────────────────────────────────────────────────
export interface HomeTimeline {
  startLabel: string
  endLabel: string
  segments: SegmentState[]
  provenance: string
}
export interface HomeActiveRun {
  agentName: string
  taskId?: string
  taskTitle: string
  meta: string
  progressPct: number
  sessionLabel?: string
  onOpen?: () => void
}
export interface HomeTask {
  id: string
  seq?: number | null
  title: string
  status: 'todo' | 'queued' | 'in_progress' | 'done' | 'blocked'
  assignee: { type: 'human' | 'agent'; initials: string; name: string }
  priority: number
}
export interface HomeSession {
  id: string
  title: string
  pill: string
  ago: string
  onOpen?: () => void
}

export interface ProjectHomeViewProps {
  onSend: (text: string) => void
  resume?: { label: string; ago: string; onResume?: () => void } | null
  timeline?: HomeTimeline | null
  activeRun?: HomeActiveRun | null
  openTasks: HomeTask[]
  openTasksTotal: number
  onSelectTask: (id: string) => void
  onSeeAllTasks: () => void
  recentSessions?: HomeSession[] | null
  recentSessionsTotal?: number
  /** Recent documents (project files, kind=doc) — reuses the Files-tab row. */
  recentDocuments?: BrowserFile[] | null
  /** Recent images (project files, kind=image) — reuses the Files-tab media tile. */
  recentImages?: BrowserFile[] | null
  onOpenFile?: (f: BrowserFile) => void
  onRevealFile?: (f: BrowserFile) => void
  onSeeAllSessions?: () => void
  onSeeAllFiles?: () => void
}

const STATUS_LABEL: Record<HomeTask['status'], string> = {
  todo: 'todo',
  queued: 'queued',
  in_progress: 'in progress',
  done: 'done',
  blocked: 'blocked',
}

// orion-component-standards Rule 2 — status/priority styling as const maps
// (extracted from the OpenTasksCard inline cn() sprawl). The status DOT is the
// shared StatusDot primitive; these cover only the label color + priority pill.
const STATUS_LABEL_CLASS: Record<HomeTask['status'], string> = {
  todo: '',
  queued: '',
  in_progress: 'text-orion-gold',
  done: '',
  blocked: 'text-orion-error',
}

const priorityPillClass = (p: number): string =>
  p === 1 ? 'bg-orion-gold/12 text-orion-gold' : 'bg-orion-bg-tertiary text-orion-fg-subtle'

// ── Section label (10px uppercase) ──────────────────────────────────────────
const SectionLabel = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span className={cn('text-orion-2xs font-semibold uppercase tracking-[0.14em] text-orion-fg-subtle', className)}>
    {children}
  </span>
)

// ── Timeline ────────────────────────────────────────────────────────────────
function TimelineCard({ t }: { t: HomeTimeline }) {
  return (
    <section aria-label="Timeline" className="rounded-10 mb-[22px] border border-orion-border bg-orion-bg-secondary px-[18px] py-4">
      <div className="mb-3 text-orion-2xs font-semibold uppercase tracking-[0.12em] text-orion-fg-subtle">Timeline</div>
      <div className="grid items-center gap-3" style={{ gridTemplateColumns: 'auto 1fr auto' }}>
        <span className="whitespace-nowrap text-orion-xs text-orion-fg-muted tabular-nums">{t.startLabel}</span>
        <SegmentBar segments={t.segments.map((s) => ({ state: s }))} height={8} />
        <span className="whitespace-nowrap text-orion-xs text-orion-fg-muted tabular-nums">{t.endLabel}</span>
      </div>
      <div className="mt-1 text-orion-2xs text-orion-fg-subtle">{t.provenance}</div>
    </section>
  )
}

// ── Composer (single gold action) ───────────────────────────────────────────
function Composer({ onSend, resume }: { onSend: (t: string) => void; resume?: ProjectHomeViewProps['resume'] }) {
  const [value, setValue] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  const submit = useCallback(() => {
    const text = value.trim()
    if (!text) return
    onSend(text)
    setValue('')
    ref.current?.focus()
  }, [value, onSend])
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      submit()
    }
  }
  return (
    <section
      aria-label="Ask Orion"
      style={{ padding: '18px 22px 14px' }}
      className="rounded-12 mb-[22px] border border-orion-border-strong bg-orion-bg-secondary transition-colors focus-within:border-orion-gold"
    >
      <div className="mb-2.5 flex items-center gap-2 text-orion-2xs font-semibold uppercase tracking-[0.14em] text-orion-fg-subtle">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-3 w-3 text-orion-gold">
          <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2z" />
          <path d="M8 12l3 3 5-7" />
        </svg>
        Ask Orion about this project
      </div>
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
        rows={2}
        placeholder="What should happen next? Draft, research, schedule, decide…"
        className="min-h-11 w-full resize-none bg-transparent text-[15px] leading-normal text-orion-fg outline-hidden placeholder:text-orion-fg-subtle"
      />
      <div className="mt-3 flex items-center justify-between gap-3.5 border-t border-orion-border pt-3">
        <div className="text-orion-sm text-orion-fg-subtle">
          {resume ? (
            <>
              or resume{' '}
              <button type="button" onClick={resume.onResume} className="text-orion-gold border-b border-dashed border-orion-gold/[0.35] hover:border-solid">
                “{resume.label}”
              </button>{' '}
              — {resume.ago}
            </>
          ) : null}
        </div>
        <Button
          variant="default"
          size="sm"
          onClick={submit}
          disabled={!value.trim()}
          className="shrink-0 gap-[7px]"
        >
          Send
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-3 w-3">
            <path d="M22 2L11 13" />
            <path d="M22 2l-7 20-4-9-9-4 20-7z" />
          </svg>
        </Button>
      </div>
    </section>
  )
}

// ── Right-now strip ─────────────────────────────────────────────────────────
function NowStrip({ run }: { run: HomeActiveRun }) {
  return (
    <section
      aria-label="Right now"
      style={{ gridTemplateColumns: 'auto 1fr auto' }}
      className="rounded-10 mb-[30px] grid items-center gap-[18px] border border-orion-gold/[0.22] bg-orion-gold/[0.06] px-[22px] py-4"
    >
      <PulseDot size={10} />
      <div className="min-w-0">
        <div className="mb-1 text-orion-kicker font-semibold uppercase tracking-[0.16em] text-orion-gold">Right now</div>
        <div className="mb-1.5 text-orion-md font-medium text-orion-fg">
          <span className="text-orion-fg">{run.agentName}</span> is working on{' '}
          <button type="button" onClick={run.onOpen} className="text-orion-gold hover:underline">
            {run.taskId ? `${run.taskId} · ` : ''}{run.taskTitle}
          </button>
        </div>
        <div className="mb-1.5 flex items-center gap-3 text-orion-xs-lg text-orion-fg-subtle">{run.meta}</div>
        <div className="w-40">
          <ProgressFill value={run.progressPct} height={3} />
        </div>
      </div>
      <Button variant="secondary" size="sm" onClick={run.onOpen} className="whitespace-nowrap">
        Open session →
      </Button>
    </section>
  )
}

// ── col-card shell ──────────────────────────────────────────────────────────
function ColCard({ title, action, onAction, children }: { title: string; action?: string; onAction?: () => void; children: ReactNode }) {
  return (
    <section className="rounded-10 border border-orion-border px-6 py-[22px]">
      <div className="mb-4 flex items-baseline justify-between">
        <SectionLabel>{title}</SectionLabel>
        {action && (
          <button type="button" onClick={onAction} className="text-orion-xs text-orion-gold hover:opacity-80">
            {action}
          </button>
        )}
      </div>
      {children}
    </section>
  )
}

// ── Open tasks ──────────────────────────────────────────────────────────────
function OpenTasksCard({ tasks, total, onSelect, onSeeAll }: { tasks: HomeTask[]; total: number; onSelect: (id: string) => void; onSeeAll: () => void }) {
  return (
    <ColCard title="Open tasks" action={total > tasks.length ? `see all ${total} →` : undefined} onAction={onSeeAll}>
      {tasks.length === 0 ? (
        <p className="py-5 text-orion-sm text-orion-fg-subtle">No open tasks.</p>
      ) : (
        tasks.map((t) => {
          const isAgent = t.assignee.type === 'agent'
          const p = t.priority ?? 3
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onSelect(t.id)}
              style={{ gridTemplateColumns: '8px 1fr auto' }}
              className="group grid w-full items-start gap-3 border-b border-orion-border py-2.5 text-left last:border-0 focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2"
            >
              <StatusDot variant={t.status} size={7} className="mt-1.5" />
              <div className="min-w-0">
                <div className="mb-[3px] flex items-baseline gap-2">
                  {typeof t.seq === 'number' && <span className="shrink-0 text-orion-2xs-lg font-medium tabular-nums text-orion-fg-faint">T-{t.seq}</span>}
                  <span className="truncate text-orion-base font-medium text-orion-fg transition-colors group-hover:text-orion-gold">{t.title}</span>
                </div>
                <div className="flex items-center gap-2.5 text-orion-xs text-orion-fg-subtle">
                  <span className={cn('lowercase', STATUS_LABEL_CLASS[t.status])}>
                    {STATUS_LABEL[t.status]}
                  </span>
                  <span className="inline-flex items-center gap-[5px]">
                    <span
                      className={cn(
                        'rounded-dot inline-flex h-3.5 w-3.5 items-center justify-center',
                        isAgent
                          ? 'bg-orion-gold/12 text-micro font-semibold text-orion-gold'
                          : 'border border-orion-border bg-orion-bg-quaternary font-serif text-2xs text-orion-fg-muted',
                      )}
                    >
                      {t.assignee.initials}
                    </span>
                    {t.assignee.name}
                  </span>
                </div>
              </div>
              <span className={cn('rounded-3 mt-[3px] shrink-0 self-start px-[5px] py-0.5 text-2xs font-semibold tracking-[0.04em]', priorityPillClass(p))}>
                P{p}
              </span>
            </button>
          )
        })
      )}
    </ColCard>
  )
}

// ── Section head (label + optional action; no decorative line) ───────────────
function HomeSectionHead({ label, action, onAction }: { label: string; action?: string; onAction?: () => void }) {
  return (
    <div className="mb-3.5 flex items-baseline justify-between">
      <SectionLabel>{label}</SectionLabel>
      {action && (
        <button type="button" onClick={onAction} className="text-orion-xs text-orion-gold transition-opacity hover:opacity-80">
          {action}
        </button>
      )}
    </div>
  )
}

// ── Recent sessions (full-width main section — moved off the right rail) ──────
function RecentSessionsSection({ sessions, total, onSeeAll }: { sessions: HomeSession[]; total: number; onSeeAll?: () => void }) {
  return (
    <section aria-label="Recent sessions" className="mb-9">
      <HomeSectionHead label="Recent sessions" action={total > sessions.length ? `see all ${total} →` : undefined} onAction={onSeeAll} />
      <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(248px, 1fr))' }}>
        {sessions.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={s.onOpen}
            className="rounded-card group border border-orion-border bg-orion-bg-secondary px-3.5 py-3 text-left transition-colors hover:border-orion-gold/40 hover:bg-orion-gold/[0.04] focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2"
          >
            <span className="block truncate text-orion-base font-medium text-orion-fg transition-colors group-hover:text-orion-gold">{s.title}</span>
            <span className="mt-2 flex items-center justify-between gap-2 text-orion-2xs text-orion-fg-subtle">
              <span className="rounded-pill inline-flex items-center bg-orion-bg-tertiary px-2 py-0.5 text-orion-fg-muted">{s.pill}</span>
              <span className="tabular-nums">{s.ago}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}

// ── Recent documents (reuses the Files-tab row) ──────────────────────────────
function RecentDocumentsSection({
  docs,
  onOpen,
  onReveal,
  onSeeAll,
}: {
  docs: BrowserFile[]
  onOpen: (f: BrowserFile) => void
  onReveal: (f: BrowserFile) => void
  onSeeAll?: () => void
}) {
  return (
    <section aria-label="Recent documents" className="mb-9">
      <HomeSectionHead label="Recent documents" action="see all →" onAction={onSeeAll} />
      <div className="flex flex-col gap-[3px]">
        {docs.map((f) => (
          <FileRow key={f.path} file={f} onOpen={() => onOpen(f)} onReveal={() => onReveal(f)} />
        ))}
      </div>
    </section>
  )
}

// ── Recent images (reuses the Files-tab media tile) ──────────────────────────
function RecentImagesSection({ images, onOpen, onSeeAll }: { images: BrowserFile[]; onOpen: (f: BrowserFile) => void; onSeeAll?: () => void }) {
  return (
    <section aria-label="Recent images" className="mb-9">
      <HomeSectionHead label="Recent images" action="see all →" onAction={onSeeAll} />
      <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(6, minmax(0, 1fr))' }}>
        {images.map((f) => (
          <MediaThumb key={f.path} file={f} onOpen={() => onOpen(f)} />
        ))}
      </div>
    </section>
  )
}

// ── Composition ─────────────────────────────────────────────────────────────
export function ProjectHomeView(props: ProjectHomeViewProps) {
  const {
    onSend,
    resume,
    timeline,
    activeRun,
    openTasks,
    openTasksTotal,
    onSelectTask,
    onSeeAllTasks,
    recentSessions,
    recentSessionsTotal,
    recentDocuments,
    recentImages,
    onOpenFile,
    onRevealFile,
    onSeeAllSessions,
    onSeeAllFiles,
  } = props
  const sessions = recentSessions ?? []
  const docs = recentDocuments ?? []
  const images = recentImages ?? []
  const openFile = onOpenFile ?? (() => {})
  const revealFile = onRevealFile ?? (() => {})

  // Single column, no right rail — Timeline → Ask Orion → Right now → Open tasks
  // → Recent sessions → Recent documents → Recent images.
  return (
    <div className="min-w-0">
      {timeline && <TimelineCard t={timeline} />}
      <Composer onSend={onSend} resume={resume} />
      {activeRun && <NowStrip run={activeRun} />}
      <div className="mb-9">
        <OpenTasksCard tasks={openTasks} total={openTasksTotal} onSelect={onSelectTask} onSeeAll={onSeeAllTasks} />
      </div>
      {sessions.length > 0 && (
        <RecentSessionsSection sessions={sessions} total={recentSessionsTotal ?? sessions.length} onSeeAll={onSeeAllSessions} />
      )}
      {docs.length > 0 && (
        <RecentDocumentsSection docs={docs} onOpen={openFile} onReveal={revealFile} onSeeAll={onSeeAllFiles} />
      )}
      {images.length > 0 && (
        <RecentImagesSection images={images} onOpen={openFile} onSeeAll={onSeeAllFiles} />
      )}
    </div>
  )
}
