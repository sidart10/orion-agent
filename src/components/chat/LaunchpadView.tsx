/**
 * LaunchpadView — the chat-first COMMAND CENTER home (New Session = home).
 *
 * 2026-06-13 lock: the home is a chat-first command center, NOT a sparse
 * centered launchpad. Reference:
 * `docs/design/reference/new-chat-launchpad.md`.
 *
 *   1. Hero: greeting (NO ✲ star) + the reused ChatInput composer (its
 *      own ProjectControl/model/effort chrome IS the "scope" line — no
 *      duplicate caps row, VF-002). NOTE: there is no hero stat line
 *      — the notes/sessions/areas counts live in the footer (§3) only. Do not
 *      re-add a stat line above the composer without a fresh design decision
 *      (locked by LaunchpadView.spec "does NOT render the stat line").
 *   2. Command grid (1fr / 312px):
 *        LEFT  — "Needs you today" (useNeedsAttention) + "In progress"
 *                (useInProgressTasks)
 *        RIGHT — "Active projects" (useActiveProjectsWithCounts) +
 *                "Automations" (useCronStore)
 *   3. Footer stat — notes / sessions / life areas (the second-brain signal).
 *
 * Every item is one click into a SCOPED chat: a plain row click STAGES context
 * (composer pre-filled, user owns the send — AI-WITH-YOU); the gold
 * "Ask Orion to handle it" CTA is the explicit one-click hand-off (auto-send).
 *
 * Design rules honored:
 *   - No ✲ star, no italics, no mono fonts, no letter monograms, no kbd hints,
 *     no decorative divider hairlines between rows (whitespace + section labels
 *     only; the section-label trailing line is the blessed Rule-6 header
 *     treatment).
 *   - Inter only: the greeting's `font-serif` class resolves to Inter
 *     (DESIGN.md §2 "No serif").
 *   - Sharp structural corners (global radius 0); gold scarcity (one primary
 *     gold action per view = composer send + the per-row hand-off CTA).
 *   - Tokens only (orion-*); inline style{{}} for layout-critical CSS
 *     (grid-template-columns / gaps / fixed widths) per the Turbopack
 *     arbitrary-class gotcha.
 *
 * Stability invariants (2026-06-11) — DO NOT add motion here: no shared motion
 * layoutId, no AnimatePresence wrapper. The launchpad<->chat swap and the exit
 * choreography are owned by ChatColumn; per-block motion here re-introduces the
 * React-19 StrictMode zombie-launchpad boot race.
 */

'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { ChatInput } from './ChatInput';
import { useSessionStore, type SessionMetadata } from '@/stores/sessionStore';
import { useAuthStore } from '@/stores/authStore';
import { useCronStore } from '@/stores/cronStore';
import { useNeedsAttention } from '@/hooks/useNeedsAttention';
import {
  useInProgressTasks,
  useActiveProjectsWithCounts,
  useHomeStats,
} from '@/hooks/useCommandCenter';
import { hasUserCreatedData } from '@/lib/para/queries/home-stats';
import { localDateString } from '@/lib/para/queries/tasks';
import type { ActiveTaskWithProject } from '@/lib/para/queries/tasks';
import type { ProjectWithOpenCount } from '@/lib/para/queries/projects';
import type { CronJobRecord } from '@/lib/ipc/cron';
import { isFailingStatus } from '@/lib/cron-helpers';
import { formatRelativeTime, formatDateTime } from '@/lib/date-helpers';
import type { ContentBlockParam } from '@/lib/sdk/content-blocks';
import { LaunchpadStarters } from './LaunchpadStarters';

/** Time-of-day word for the "Good {evening}, Sid." greeting (mockup copy). */
function getTimeOfDay(now: Date): string {
  const h = now.getHours();
  if (h < 12) return 'morning';
  if (h < 17) return 'afternoon';
  return 'evening';
}

type DueVariant = 'overdue' | 'today' | 'queued';

/**
 * Due-state label for a needs-attention row. `dueDate` is a local-intent
 * YYYY-MM-DD string — compare lexically against the LOCAL date, never UTC.
 */
function formatDueLabel(task: ActiveTaskWithProject): {
  label: string;
  variant: DueVariant;
} {
  if (task.status === 'queued') return { label: 'queued', variant: 'queued' };
  const today = localDateString();
  if (task.dueDate && task.dueDate < today) {
    const days = Math.max(
      1,
      Math.round(
        (new Date(`${today}T00:00:00`).getTime() - new Date(`${task.dueDate}T00:00:00`).getTime()) /
          86_400_000,
      ),
    );
    return { label: `${days}d overdue`, variant: 'overdue' };
  }
  return { label: 'Today', variant: 'today' };
}

const DUE_COLOR: Record<DueVariant, string> = {
  overdue: 'text-orion-error',
  queued: 'text-orion-warning',
  today: 'text-orion-fg-subtle',
};

/* ── Section label (blessed Rule-6 header: label + trailing hairline) ─────── */

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 mb-2 text-[10px] font-semibold uppercase tracking-[0.13em] text-orion-fg-faint">
      <span>{children}</span>
      <span className="flex-1 h-px bg-gradient-to-r from-orion-border to-transparent" />
    </div>
  );
}

/* ── Project affiliation pill (NEUTRAL — affiliation is presence, not action) ─
   Demoted from gold to neutral so gold stays scarce on a busy home: gold is
   reserved for the hot-project dot/count + the one hand-off CTA per row. Per
   "The One Gold Rule" (DESIGN.md), a project tag is presence, not an action. */

function ProjectPill({ name }: { name: string }) {
  return (
    <span className="shrink-0 max-w-[180px] truncate px-2 py-0.5 text-[11px] text-orion-fg-muted bg-orion-bg-tertiary rounded-pill">
      {name}
    </span>
  );
}

/* ── Two-action task row (row click = stage; CTA = hand-off) ──────────────── */

interface TaskRowProps {
  task: ActiveTaskWithProject;
  meta: React.ReactNode;
  cta: string;
  onActivate: (task: ActiveTaskWithProject) => void;
  onCta: (task: ActiveTaskWithProject) => void;
}

function TaskRow({ task, meta, cta, onActivate, onCta }: TaskRowProps) {
  return (
    // Non-interactive wrapper: the row's two actions are SIBLING <button>s, never
    // a button nested in a div[role=button] (that announced a button-in-button to
    // screen readers and made two tab stops, one of them invisible). Hover AND
    // keyboard focus highlight the whole row.
    <div
      className={cn(
        'group relative flex items-center gap-3.5 px-2.5 py-2.5',
        'transition-colors duration-100',
        'hover:bg-orion-bg-secondary focus-within:bg-orion-bg-secondary',
      )}
    >
      {/* Stage action = the row body (title + meta). A real <button>, so Enter/
          Space and screen-reader semantics come for free; getByText(title) clicks
          land here. The meta cluster fades AS ONE on hover so the CTA never
          overlaps a still-visible pill. */}
      <button
        type="button"
        onClick={() => onActivate(task)}
        className="flex min-w-0 flex-1 items-center gap-3.5 text-left cursor-pointer focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-bg"
      >
        <span className="flex-1 min-w-0 truncate text-[13.5px] text-orion-fg">{task.title}</span>
        <span className="flex items-center gap-3.5 shrink-0 transition-opacity group-hover:opacity-0">
          {task.projectName && <ProjectPill name={task.projectName} />}
          <span className="whitespace-nowrap text-[12px]">{meta}</span>
        </span>
      </button>
      {/* Hand-off = a SIBLING button (not nested). Reveals on hover OR its own
          keyboard focus (focus-visible), so a tabbing user can both SEE and reach
          it — and pointer-events are gated off while hidden so a click on the meta
          area at rest stages (never silently hands off through an invisible CTA).
          The gradient backstop hides whatever sits behind the revealed label. */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onCta(task);
        }}
        className={cn(
          'absolute right-2.5 flex items-center gap-1.5 pl-10',
          'text-[12px] text-orion-gold transition-opacity',
          'opacity-0 pointer-events-none',
          'group-hover:opacity-100 group-hover:pointer-events-auto',
          'focus-visible:opacity-100 focus-visible:pointer-events-auto',
          'focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-bg',
          'bg-gradient-to-l from-orion-bg-secondary from-60% to-transparent',
        )}
      >
        {cta} <span aria-hidden="true">→</span>
      </button>
    </div>
  );
}

/* ── Active-project row (single action: open the project) ─────────────────── */

function ProjectRow({
  project,
  onActivate,
}: {
  project: ProjectWithOpenCount;
  onActivate: (project: ProjectWithOpenCount) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onActivate(project)}
      className={cn(
        'w-full flex items-center gap-2.5 px-2 py-2',
        'text-left cursor-pointer transition-colors duration-100',
        'hover:bg-orion-bg-secondary',
        'focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-bg',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'w-1.5 h-1.5 shrink-0 rounded-dot',
          project.hot ? 'bg-orion-gold' : 'bg-orion-fg-faint',
        )}
      />
      <span className="flex-1 min-w-0 truncate text-[13px] text-orion-fg">{project.name}</span>
      <span
        className={cn(
          'shrink-0 text-[11px] tabular-nums',
          project.hot ? 'text-orion-gold' : 'text-orion-fg-faint',
        )}
      >
        {project.openCount} open
      </span>
    </button>
  );
}

/* ── Automation row (single action: open the job / Automations) ───────────── */

function AutomationRow({
  tone,
  title,
  meta,
  onActivate,
}: {
  tone: 'ok' | 'attention';
  title: string;
  meta: string;
  onActivate: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onActivate}
      className={cn(
        'w-full flex items-start gap-2.5 px-2 py-2',
        'text-left cursor-pointer transition-colors duration-100',
        'hover:bg-orion-bg-secondary',
        'focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-bg',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'mt-1.5 w-1.5 h-1.5 shrink-0 rounded-dot',
          tone === 'ok' ? 'bg-orion-success' : 'bg-orion-warning',
        )}
      />
      <span className="flex-1 min-w-0">
        <span className="block text-[12.5px] leading-snug text-orion-fg">{title}</span>
        {meta && <span className="block mt-0.5 text-[11px] text-orion-fg-faint">{meta}</span>}
      </span>
    </button>
  );
}

export interface LaunchpadViewProps {
  /**
   * Invoked when the user submits via the composer. ChatColumn (IMPL-004)
   * wires this to the session-creation recipe with auto-inherit project
   * context (C6). When not provided, the composer's default no-op applies.
   */
  onSend?: (message: string, contentBlocks?: ContentBlockParam[]) => void;
  /**
   * Seeds the hero composer WITHOUT sending (IMPL-002 ChatInput prop). A plain
   * command-center row click stages a scoped draft here; the user owns the send.
   */
  initialText?: string;
  /**
   * Kept for the existing ChatColumn contract (recent-session resume). Resume
   * now also flows through the "In progress" module via onInProgressActivate.
   */
  onRecentActivate?: (session: SessionMetadata) => void;
  /** Plain row click on a needs/in-progress task — STAGE a scoped draft. */
  onTaskActivate?: (task: ActiveTaskWithProject) => void;
  /** "Ask Orion to handle it" CTA — explicit one-click hand-off (auto-send). */
  onTaskHandoff?: (task: ActiveTaskWithProject) => void;
  /** In-progress row click — resume its session, else hand off (IMPL-004). */
  onInProgressActivate?: (task: ActiveTaskWithProject) => void;
  /** Active-project row click — enter that project's view. */
  onProjectActivate?: (project: ProjectWithOpenCount) => void;
  /** Automation row click — open the job / Automations (null = the rail). */
  onAutomationActivate?: (job: CronJobRecord | null) => void;
  onStarterDraft?: (message: string) => void;
}

export function LaunchpadView({
  onSend,
  initialText,
  onTaskActivate,
  onTaskHandoff,
  onInProgressActivate,
  onProjectActivate,
  onAutomationActivate,
  onStarterDraft,
}: LaunchpadViewProps = {}) {
  // ── greeting: "Good evening, Sid." (nameless form pre-auth) ──────────────
  const displayName = useAuthStore((s) => s.user?.displayName);
  const firstName = displayName?.trim().split(/\s+/)[0] ?? null;
  // Recompute the time-of-day word when the user returns to the app and on a
  // slow tick — the desktop app stays open all day, so a once-at-mount greeting
  // would say "morning" deep into the afternoon.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const update = () => setNow(new Date());
    window.addEventListener('focus', update);
    const id = window.setInterval(update, 5 * 60_000);
    return () => {
      window.removeEventListener('focus', update);
      window.clearInterval(id);
    };
  }, []);
  const greeting = useMemo(
    () => `Good ${getTimeOfDay(now)}${firstName ? `, ${firstName}` : ''}.`,
    [now, firstName],
  );

  // F2 scope: the launchpad composer must write attachments under the SAME
  // conversationId ChatColumn's handleSend reads — i.e. the active (ephemeral)
  // session's stable conversationId. promoteEphemeral keeps this id across the
  // ephemeral→persisted flip, so a file dropped/pasted on the blank slate lands
  // in the bucket the send path consumes — never under the 'default' fallback.
  const launchpadConversationId = useSessionStore((s) => s.activeSession?.conversationId);

  // ── module data (all degrade to empty/zero; refresh on para-entity-synced) ─
  const needs = useNeedsAttention(5);
  const inProgress = useInProgressTasks(6);
  const projects = useActiveProjectsWithCounts(6);
  const stats = useHomeStats();
  const [userCreatedData, setUserCreatedData] = useState<boolean | null>(null);

  // Cron jobs are not loaded app-wide — pull them once for the rail. Guard
  // against a non-array store value (defensive; cronStore.loadJobs also floors
  // to []).
  const jobs = useCronStore((s) => s.jobs) ?? [];
  useEffect(() => {
    void useCronStore.getState().loadJobs();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void hasUserCreatedData().then((value) => {
        if (!cancelled) setUserCreatedData(value);
      });
    };
    load();
    window.addEventListener('para-entity-synced', load);
    return () => {
      cancelled = true;
      window.removeEventListener('para-entity-synced', load);
    };
  }, []);

  // Responsive layout — measured off the CONTAINER width (not the viewport: the
  // chat column shrinks when the left sidebar / right canvas panel open). We
  // measure the launchpad root's BORDER-box (stable, = parent width, independent
  // of the horizontal padding we set inside it — no feedback loop) and derive
  // both the horizontal padding and the grid shape from it:
  //   • padding tightens on narrow columns so content isn't crushed;
  //   • the command grid is side-by-side (flexible left + fixed rail) only when
  //     there is room, otherwise it stacks to one column so the fixed-width rail
  //     never overflows / slides under the right panel.
  // `minmax(0,1fr)` + min-w-0 lets the left column shrink instead of blowing the
  // track out to its content's max-content width.
  const rootRef = useRef<HTMLDivElement>(null);
  const [pad, setPad] = useState(48);
  const [twoCol, setTwoCol] = useState(true);
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const e = entries[0];
      const w = e?.borderBoxSize?.[0]?.inlineSize ?? el.getBoundingClientRect().width;
      const p = w < 560 ? 20 : w < 820 ? 32 : 48;
      setPad(p);
      // 360 (min comfortable left) + 312 rail + 36 gap ≈ 708 of content width.
      setTwoCol(w - p * 2 >= 700);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Healthy = enabled and not erroring; attention = paused OR errored (VF-004).
  // 'timeout' counts as erroring (isFailingStatus).
  const healthyJobs = useMemo(
    () => jobs.filter((j) => j.enabled && !isFailingStatus(j.lastStatus)).slice(0, 4),
    [jobs],
  );
  const attentionJobs = useMemo(
    () => jobs.filter((j) => !j.enabled || isFailingStatus(j.lastStatus)),
    [jobs],
  );

  const fmtAutomationMeta = (job: CronJobRecord): string => {
    const parts: string[] = [];
    if (job.runningAtMs) parts.push('running now');
    else if (job.lastRunAt) parts.push(`ran ${formatRelativeTime(job.lastRunAt)}`);
    if (job.nextRunAt) parts.push(`next ${formatDateTime(job.nextRunAt)}`);
    return parts.join(' · ');
  };

  const hasGrid =
    needs.tasks.length > 0 || inProgress.length > 0 || projects.length > 0 || jobs.length > 0;

  // Load lifecycle for the home's core data — a failed read must never render as
  // an empty vault. `loadError` surfaces a quiet retry; `showSkeleton` is a calm,
  // flicker-free first-paint placeholder that disappears the moment data (or a
  // genuine empty) resolves.
  const loadError = needs.status === 'error' || stats.status === 'error';
  const showSkeleton = !loadError && needs.status === 'loading' && !hasGrid && stats.notes === 0;
  const showStarters =
    userCreatedData === false && needs.status !== 'loading' && stats.status !== 'loading';

  return (
    <div
      ref={rootRef}
      data-testid="launchpad"
      className="flex flex-col items-center w-full min-h-full pt-16 pb-14"
      style={{ paddingLeft: pad, paddingRight: pad }}
    >
      <div className="w-full" style={{ maxWidth: 920 }}>
        {/* ── hero ─────────────────────────────────────────────────────── */}
        {/* items-center centers the blocks; text alignment is set per-child so
            the composer's editor content stays left-aligned (NOT inherited
            center — that put the cursor mid-bar and centered staged drafts). */}
        <div className="flex flex-col items-center mb-11">
          <h1 className="font-serif text-[30px] font-normal text-orion-fg tracking-[-0.01em] text-center">
            {greeting}
          </h1>
          <div className="w-full mt-7 text-left" style={{ maxWidth: 640 }}>
            <ChatInput
              onSend={onSend}
              initialText={initialText}
              conversationId={launchpadConversationId}
              placeholder="Ask anything, or hand off a task…"
            />
          </div>
        </div>

        {/* ── load error (a failed read must not masquerade as empty) ───── */}
        {loadError && (
          <div className="mb-6 flex items-center justify-center gap-3 text-[12.5px] text-orion-fg-muted">
            <span>Couldn’t load your command center.</span>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event('para-entity-synced'))}
              className="text-orion-gold transition-opacity outline-hidden hover:opacity-80 focus-visible:underline"
            >
              Retry
            </button>
          </div>
        )}

        {/* ── first-paint skeleton (calm + static — no shimmer, reduced-motion
            -safe; vanishes the instant data or a genuine empty resolves) ──── */}
        {showSkeleton && (
          <div aria-hidden="true" className="flex flex-col gap-2.5">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-9 w-full bg-orion-bg-secondary/60" />
            ))}
          </div>
        )}

        {showStarters && (
          <div className="mb-7">
            <LaunchpadStarters onSend={onSend} onDraft={onStarterDraft} />
          </div>
        )}

        {/* ── command grid ─────────────────────────────────────────────── */}
        {hasGrid && !showStarters && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: twoCol ? 'minmax(0, 1fr) 312px' : 'minmax(0, 1fr)',
              gap: twoCol ? 36 : 28,
              alignItems: 'start',
              width: '100%',
            }}
          >
            {/* LEFT: needs you today + in progress */}
            <div className="min-w-0">
              {needs.tasks.length > 0 && (
                <section className="mb-2">
                  {/* No "View all" CTA: with cross-project boards rejected there
                      is no real "all needs" destination — a CTA promising a
                      non-existent view violates ground-mockups-in-reality. */}
                  <SectionLabel>Needs you today</SectionLabel>
                  {needs.tasks.map((task) => {
                    const due = formatDueLabel(task);
                    return (
                      <TaskRow
                        key={task.id}
                        task={task}
                        meta={<span className={DUE_COLOR[due.variant]}>{due.label}</span>}
                        cta="Ask Orion to handle it"
                        onActivate={(t) => onTaskActivate?.(t)}
                        onCta={(t) => onTaskHandoff?.(t)}
                      />
                    );
                  })}
                </section>
              )}

              {inProgress.length > 0 && (
                <section style={{ marginTop: needs.tasks.length > 0 ? 28 : 0 }}>
                  <SectionLabel>In progress</SectionLabel>
                  {inProgress.map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      meta={<span className="text-orion-fg-subtle">running</span>}
                      cta="Resume in chat"
                      onActivate={(t) => onInProgressActivate?.(t)}
                      onCta={(t) => onInProgressActivate?.(t)}
                    />
                  ))}
                </section>
              )}
            </div>

            {/* RIGHT rail: active projects + automations */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
              {projects.length > 0 && (
                <section>
                  <SectionLabel>Active projects</SectionLabel>
                  {projects.map((project) => (
                    <ProjectRow
                      key={project.id}
                      project={project}
                      onActivate={(p) => onProjectActivate?.(p)}
                    />
                  ))}
                </section>
              )}

              {jobs.length > 0 && (
                <section>
                  <SectionLabel>Automations</SectionLabel>
                  {healthyJobs.map((job) => (
                    <AutomationRow
                      key={job.id}
                      tone="ok"
                      title={job.name}
                      meta={fmtAutomationMeta(job)}
                      onActivate={() => onAutomationActivate?.(job)}
                    />
                  ))}
                  {attentionJobs.length > 0 && (
                    <AutomationRow
                      tone="attention"
                      title={`${attentionJobs.length} automation${
                        attentionJobs.length === 1 ? '' : 's'
                      } need attention`}
                      meta={attentionJobs
                        .slice(0, 3)
                        .map((j) => j.name)
                        .join(', ')}
                      onActivate={() => onAutomationActivate?.(attentionJobs[0] ?? null)}
                    />
                  )}
                </section>
              )}
            </div>
          </div>
        )}

        {/* ── footer stat (the second-brain signal) ────────────────────── */}
        {stats.notes > 0 && (
          <div className="mt-14 text-center text-[11.5px] text-orion-fg-faint">
            <span className="text-orion-fg-subtle font-medium">{stats.notes.toLocaleString()}</span>{' '}
            notes · <span className="text-orion-fg-subtle font-medium">{stats.sessions}</span>{' '}
            sessions · <span className="text-orion-fg-subtle font-medium">{stats.areas}</span> life
            areas — your second brain, indexed
          </div>
        )}
      </div>
    </div>
  );
}

export default LaunchpadView;
