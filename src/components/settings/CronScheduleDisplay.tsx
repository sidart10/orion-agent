"use client";

/**
 * CronScheduleDisplay
 *
 * Read-only schedule presentation for a single automation's detail page.
 * Renders three rows inside a containment card:
 *   1. "Resolves to" — the resolved English sentence (via cronstrue).
 *   2. "Cron" — the raw cron-string chip (Inter, tabular-nums; NOT a mono face),
 *      shown only when the job is cron-kind with a valid expression.
 *   3. "Next run" — the single backend-computed next run (job.nextRunAt).
 *
 * Editing is chat-based (no NL editor / Save here) per the read-focused
 * direction; this component only DISPLAYS the schedule.
 */

import { Clock, Zap } from "lucide-react";
import type { CronJobRecord } from "@/lib/ipc/cron";
import {
  describeScheduleResolved,
  getCronExpression,
  formatDateTime,
  isTriggerBased,
} from "@/lib/cron-helpers";

interface CronScheduleDisplayProps {
  job: CronJobRecord;
}

function ScheduleRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-4">
      <span className="w-24 shrink-0 text-[10px] uppercase tracking-wider font-semibold text-orion-fg-faint small-caps">
        {label}
      </span>
      <div className="flex-1 min-w-0 text-sm text-orion-fg">{children}</div>
    </div>
  );
}

export function CronScheduleDisplay({ job }: CronScheduleDisplayProps) {
  const resolved = describeScheduleResolved(job);
  // Strip the "Resolves to: " prefix from the helper so the label isn't repeated.
  const resolvedSentence = resolved.replace(/^Resolves to:\s*/, "");
  const cronExpr = getCronExpression(job);
  const trigger = isTriggerBased(job);

  return (
    <div
      className="bg-orion-surface border border-orion-border rounded-card px-6 py-5 space-y-4"
      data-testid="cron-schedule-display"
    >
      {/* Resolves to */}
      <ScheduleRow label="Resolves to">
        <span className="flex items-baseline gap-2">
          {trigger ? (
            <Zap className="w-3.5 h-3.5 self-center text-orion-gold shrink-0" />
          ) : (
            <Clock className="w-3.5 h-3.5 self-center text-orion-fg-muted shrink-0" />
          )}
          <span className="text-orion-fg">{resolvedSentence}</span>
        </span>
      </ScheduleRow>

      {/* Cron string chip (only for cron-kind jobs) — Inter tabular, not mono */}
      {cronExpr && (
        <ScheduleRow label="Cron">
          <span className="inline-flex items-center bg-orion-bg-tertiary border border-orion-border px-2.5 py-1 text-[12px] tabular-nums text-orion-fg rounded-2">
            {cronExpr}
          </span>
        </ScheduleRow>
      )}

      {/* Single next run (job.nextRunAt) */}
      <ScheduleRow label="Next run">
        {job.enabled && job.nextRunAt ? (
          <span className="tabular-nums text-orion-fg">
            {formatDateTime(job.nextRunAt)}
          </span>
        ) : (
          <span className="text-orion-fg-muted">
            {job.enabled ? "Not scheduled" : "Paused"}
          </span>
        )}
      </ScheduleRow>
    </div>
  );
}
