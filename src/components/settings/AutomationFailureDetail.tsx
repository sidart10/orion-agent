'use client'

/**
 * AutomationFailureDetail
 *
 * USER-INVOKED failure detail modal for a failing automation. Opened ONLY when
 * the user clicks the "Failing" status / failure entry point on a failing
 * automation row (AutomationRow → AutomationsSection → AutomationsColumn). There
 * is NO auto-pop / useEffect-open path — surfacing a failure unprompted would
 * violate the AI-WITH-YOU "no app-initiated push" rule.
 *
 * Content (grounded):
 *   - Alert icon tile + red kicker (failure-window) + Cardo title (job name).
 *   - A TEMPLATED plain-language summary (templateFailureSummary) — NOT
 *     model-generated.
 *   - The raw `job.lastError` in a CONTAINMENT block (bg-orion-error/10), never
 *     a red left-border accent strip (no-decorative-lines lock).
 *   - A 2x2 meta grid (First failed / Last attempt / Last success / Success
 *     streak) DERIVED from listCronRuns history; un-derivable cells are omitted.
 *   - A "Recent failures" list (status dot + time + error preview + duration)
 *     from cron_runs, IN LIEU of a fabricated retry/backoff timeline — cron_runs
 *     records no per-attempt backoff, so we never invent one.
 *   - Footer: Edit (→ chat-edit flow), Disable (→ toggleJob off), and the single
 *     gold primary Retry now (→ runJobNow).
 *   - The mockup's external-status-page intel note is DROPPED (no integration).
 *
 * @see src/lib/cron-helpers.ts — deriveFailureMeta / deriveRecentFailures /
 *      templateFailureSummary / buildFailureKicker
 */

import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Pencil, Pause, RefreshCw } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { listCronRuns, type CronJobRecord, type CronRunRecord } from '@/lib/ipc/cron'
import {
  formatRelativeTime,
  formatDuration,
  formatDateTime,
  deriveFailureMeta,
  deriveRecentFailures,
  templateFailureSummary,
  buildFailureKicker,
} from '@/lib/cron-helpers'
import { logger } from '@/lib/logger'
import { cn } from '@/lib/utils'

const RUN_WINDOW = 25

export interface AutomationFailureDetailProps {
  /** The failing job whose detail to show. */
  job: CronJobRecord
  /** Linked agent slug, if any — preferred as the summary subject. */
  agentSlug?: string | null
  /** Modal open state (controlled by the parent — user-invoked only). */
  open: boolean
  /** Dismiss the modal (close X, Escape, backdrop, or after an action). */
  onClose: () => void
  /** Open the chat-edit flow for this automation. */
  onEdit: () => void
  /** Disable (pause) this automation. */
  onDisable: () => void
  /** Re-run this automation immediately (the single gold primary). */
  onRetry: () => void
}

export function AutomationFailureDetail({
  job,
  agentSlug,
  open,
  onClose,
  onEdit,
  onDisable,
  onRetry,
}: AutomationFailureDetailProps) {
  const [runs, setRuns] = useState<CronRunRecord[] | null>(null)

  // Load real run history while the modal is open. This is data-fetch ON open
  // (a consequence of the user invoking the modal) — NOT an auto-pop trigger.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setRuns(null)
    listCronRuns(job.id, { limit: RUN_WINDOW })
      .then((rows) => {
        if (!cancelled) setRuns(rows ?? [])
      })
      .catch((err) => {
        logger.error(`Failed to load runs for failing job ${job.id}:`, err)
        if (!cancelled) setRuns([])
      })
    return () => {
      cancelled = true
    }
  }, [open, job.id])

  const meta = useMemo(() => deriveFailureMeta(runs ?? []), [runs])
  const recentFailures = useMemo(() => deriveRecentFailures(runs ?? [], 5), [runs])

  const summary = useMemo(() => templateFailureSummary(job, agentSlug), [job, agentSlug])
  const kicker = useMemo(
    () => buildFailureKicker(job.consecutiveErrors, meta.firstFailedAt, meta.lastAttemptAt),
    [job.consecutiveErrors, meta.firstFailedAt, meta.lastAttemptAt],
  )

  // Meta cells — un-derivable fields are dropped (never fabricated).
  const metaCells = useMemo(() => {
    const cells: { key: string; value: string; tone?: 'error' | 'gold' }[] = []
    if (meta.firstFailedAt) {
      cells.push({ key: 'First failed', value: formatDateTime(meta.firstFailedAt) })
    }
    if (meta.lastAttemptAt) {
      cells.push({ key: 'Last attempt', value: formatDateTime(meta.lastAttemptAt), tone: 'error' })
    }
    if (meta.lastSuccessAt) {
      cells.push({ key: 'Last success', value: formatDateTime(meta.lastSuccessAt), tone: 'gold' })
    }
    if (meta.successStreak) {
      cells.push({ key: 'Success streak', value: meta.successStreak })
    }
    return cells
  }, [meta])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        className="max-w-[560px] gap-0 p-0 rounded-card border-orion-border overflow-hidden"
        data-testid="automation-failure-detail"
      >
        {/* Header: alert tile + red kicker + Cardo title (DialogContent renders the close X) */}
        <div className="flex items-start gap-3.5 px-7 pt-6 pb-[18px] border-b border-orion-border">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-card bg-orion-error/10 border border-orion-error/25 text-orion-error">
            <AlertTriangle className="h-[19px] w-[19px]" />
          </div>
          <div className="min-w-0 flex-1 pr-6">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-orion-error">
              {kicker}
            </div>
            <DialogTitle className="font-serif text-[22px] leading-tight tracking-tight text-orion-fg font-normal">
              {job.name}
            </DialogTitle>
          </div>
        </div>

        {/* Body */}
        <div className="flex flex-col gap-[18px] px-7 py-5 [font-variant-numeric:tabular-nums]">
          {/* Templated plain-language summary */}
          <p className="text-[13.5px] leading-relaxed text-orion-fg-muted">{summary}</p>

          {/* Raw error — containment block (NOT a red left-border accent strip) */}
          {job.lastError && job.lastError.trim() && (
            <div className="rounded-card bg-orion-error/10 px-3.5 py-3" data-testid="failure-error-block">
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-orion-error">
                Error
              </div>
              <div className="text-[12.5px] leading-snug text-orion-fg break-words whitespace-pre-wrap">
                {job.lastError}
              </div>
            </div>
          )}

          {/* Derived 2x2 meta grid (un-derivable cells omitted) */}
          {metaCells.length > 0 && (
            <div
              className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-card border border-orion-border p-4"
              data-testid="failure-meta-grid"
            >
              {metaCells.map((cell) => (
                <div key={cell.key} className="min-w-0">
                  <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-orion-fg-faint">
                    {cell.key}
                  </div>
                  <div
                    className={cn(
                      'text-[12.5px]',
                      cell.tone === 'error'
                        ? 'text-orion-error'
                        : cell.tone === 'gold'
                          ? 'text-orion-gold'
                          : 'text-orion-fg',
                    )}
                  >
                    {cell.value}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Recent failed runs (real cron_runs rows — no fabricated backoff timeline) */}
          <div className="rounded-card border border-orion-border p-4" data-testid="failure-recent-runs">
            <div className="mb-2.5 text-[10px] font-semibold uppercase tracking-wider text-orion-fg-faint">
              Recent failures
            </div>
            {runs === null ? (
              <div className="text-[12px] text-orion-fg-subtle">Loading run history&hellip;</div>
            ) : recentFailures.length === 0 ? (
              <div className="text-[12px] text-orion-fg-subtle">
                No failed runs recorded for this automation yet.
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                {recentFailures.map((run) => (
                  <div
                    key={run.id}
                    className="grid items-center gap-2.5 text-[12px]"
                    style={{ gridTemplateColumns: "8px 72px 1fr auto" }}
                  >
                    <span className="h-2 w-2 shrink-0 rounded-dot bg-orion-error" />
                    <span className="text-[11px] text-orion-fg-subtle whitespace-nowrap">
                      {formatRelativeTime(run.startedAt)}
                    </span>
                    <span className="truncate text-orion-fg-muted" title={run.error ?? undefined}>
                      {run.error?.trim() || 'Failed — no error detail recorded'}
                    </span>
                    <span className="text-[10.5px] text-orion-fg-faint whitespace-nowrap">
                      {run.durationMs != null ? formatDuration(run.durationMs) : '—'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer: Edit + Disable (secondary) · Retry now (single gold primary) */}
        <div className="flex items-center gap-2.5 px-7 py-[18px] border-t border-orion-border bg-orion-bg-secondary">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              onEdit()
              onClose()
            }}
            className="gap-1.5"
          >
            <Pencil className="h-3 w-3" />
            Edit
          </Button>
          <Button
            variant="tertiary"
            size="sm"
            onClick={() => {
              onDisable()
              onClose()
            }}
            className="gap-1.5 no-underline text-orion-fg-subtle hover:text-orion-error"
          >
            <Pause className="h-3 w-3" />
            Disable
          </Button>
          <Button
            variant="default"
            size="sm"
            onClick={() => {
              onRetry()
              onClose()
            }}
            className="ml-auto gap-1.5"
          >
            <RefreshCw className="h-3 w-3" />
            Retry now
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
