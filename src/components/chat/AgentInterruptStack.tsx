'use client';

/**
 * AgentInterruptStack — passive inline stack of agent-interrupt cards (TASK-006).
 *
 * Reads cronStore failures and the dismissal store, and renders any
 * un-acknowledged interrupt card at the top of the chat body.
 */

import { useMemo } from 'react';
import { Clock } from 'lucide-react';
import { useCronStore } from '@/stores/cronStore';
import { isFailingStatus } from '@/lib/cron-helpers';
import { useAgentInterruptStore } from '@/stores/agentInterruptStore';
import { AgentInterruptCard } from './AgentInterruptCard';

/** Max cron cards shown at once — cap gold proliferation (one gold per card). */
const MAX_CRON_CARDS = 2;

function formatRunTime(iso: string | null): string {
  if (!iso) return 'recently';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'recently';
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? `at ${time}`
    : `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
}

export function AgentInterruptStack() {
  const jobs = useCronStore((s) => s.jobs);
  const runJobNow = useCronStore((s) => s.runJobNow);
  const toggleJob = useCronStore((s) => s.toggleJob);

  const dismissed = useAgentInterruptStore((s) => s.dismissed);
  const dismissCron = useAgentInterruptStore((s) => s.dismissCron);

  const cronCards = useMemo(
    () =>
      jobs
        .filter((j) => j.enabled && isFailingStatus(j.lastStatus) && j.lastRunAt)
        .filter((j) => !dismissed.cron[`${j.id}:${j.lastRunAt}`])
        .slice(0, MAX_CRON_CARDS),
    [jobs, dismissed.cron],
  );

  if (cronCards.length === 0) return null;

  return (
    <div className="flex flex-col gap-2 px-3 pt-3" data-testid="agent-interrupt-stack">
      {cronCards.map((job) => {
        const ackKey = `${job.id}:${job.lastRunAt}`;
        const reason = job.lastError ? ` · ${job.lastError}` : '';
        return (
          <AgentInterruptCard
            key={job.id}
            testId="agent-interrupt-cron"
            severity="warning"
            icon={<Clock className="w-4 h-4" />}
            title={`“${job.name}” didn’t run`}
            detail={`Last run failed ${formatRunTime(job.lastRunAt)}${reason}`}
            actions={[
              {
                label: 'Rerun now',
                kind: 'primary',
                onClick: () => {
                  void runJobNow(job.id);
                  dismissCron(ackKey);
                },
              },
              {
                label: 'Pause schedule',
                kind: 'secondary',
                onClick: () => {
                  void toggleJob(job.id, false);
                  dismissCron(ackKey);
                },
              },
            ]}
            onDismiss={() => dismissCron(ackKey)}
          />
        );
      })}
    </div>
  );
}
