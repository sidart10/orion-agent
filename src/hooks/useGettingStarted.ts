'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { db } from '@/db';
import { ONBOARDING_PROJECT_ID } from '@/lib/onboarding/constants';
import { mergeOnboardingState, readOnboardingState } from '@/lib/onboarding/state-api';
import { useCronStore } from '@/stores/cronStore';
import { useSessionStore } from '@/stores/sessionStore';
import { logger } from '@/lib/logger';

export type GettingStartedItemId = 'meet_orion' | 'first_project' | 'first_automation';

export interface GettingStartedItem {
  id: GettingStartedItemId;
  label: string;
  completed: boolean;
}

const ITEM_LABELS: Record<GettingStartedItemId, string> = {
  meet_orion: 'Meet Orion',
  first_project: 'Start a project',
  first_automation: 'Set up an automation',
};

async function hasUserProject(): Promise<boolean> {
  const [row] = await db.select<{ count: number }>(
    `SELECT COUNT(*) AS count
     FROM para_projects
     WHERE id != ? AND (status IS NULL OR status != ?)`,
    [ONBOARDING_PROJECT_ID, 'archived'],
  );
  return (row?.count ?? 0) > 0;
}

async function hasUserAutomation(): Promise<boolean> {
  const [row] = await db.select<{ count: number }>(
    `SELECT COUNT(*) AS count FROM cron_jobs WHERE created_by = 'user'`,
  );
  return (row?.count ?? 0) > 0;
}

async function observeChecklistCompletion(
  id: GettingStartedItemId,
  check: () => Promise<boolean>,
): Promise<GettingStartedItemId | null> {
  try {
    return (await check()) ? id : null;
  } catch (error) {
    logger.warn(`[GettingStarted] ${id} completion check failed`, error);
    return null;
  }
}

export function useGettingStarted() {
  const [completed, setCompleted] = useState<Set<GettingStartedItemId>>(new Set());
  const [dismissed, setDismissed] = useState(false);
  const [userName, setUserName] = useState<string | null>(null);
  const metricsEffectHydratedRef = useRef(false);
  const recentSessions = useSessionStore((s) => s.recentSessions) ?? [];
  const jobs = useCronStore((s) => s.jobs) ?? [];

  const refresh = useCallback(async () => {
    try {
      try {
        await useCronStore.getState().loadJobs();
      } catch (error) {
        logger.warn('[GettingStarted] jobs refresh failed', error);
      }
      const state = await readOnboardingState();
      const latched = new Set(state.checklist.completed as GettingStartedItemId[]);
      const observed: GettingStartedItemId[] = [];

      if (state.completed_steps.includes('done')) observed.push('meet_orion');
      const metricCompletions = await Promise.all([
        observeChecklistCompletion('first_project', hasUserProject),
        observeChecklistCompletion('first_automation', hasUserAutomation),
      ]);
      for (const id of metricCompletions) {
        if (id) observed.push(id);
      }

      let changed = false;
      for (const id of observed) {
        if (!latched.has(id)) {
          latched.add(id);
          changed = true;
        }
      }

      if (changed) {
        await mergeOnboardingState({
          checklist: { dismissed: state.checklist.dismissed, completed: Array.from(latched) },
        });
      }
      setDismissed(state.checklist.dismissed);
      setCompleted(latched);
      setUserName(state.user_name?.trim() || null);
    } catch (error) {
      logger.warn('[GettingStarted] refresh failed', error);
    }
  }, []);

  useEffect(() => {
    void refresh();
    window.addEventListener('para-entity-synced', refresh);
    const unsubSessions = typeof useSessionStore.subscribe === 'function'
      ? useSessionStore.subscribe(() => void refresh())
      : () => {};
    return () => {
      window.removeEventListener('para-entity-synced', refresh);
      unsubSessions();
    };
  }, [refresh]);

  useEffect(() => {
    if (!metricsEffectHydratedRef.current) {
      metricsEffectHydratedRef.current = true;
      return;
    }
    void refresh();
  }, [jobs.length, recentSessions.length, refresh]);

  const dismiss = useCallback(async () => {
    setDismissed(true);
    const state = await readOnboardingState();
    await mergeOnboardingState({
      checklist: { dismissed: true, completed: state.checklist.completed },
    });
  }, []);

  const items = useMemo<GettingStartedItem[]>(
    () =>
      (Object.keys(ITEM_LABELS) as GettingStartedItemId[]).map((id) => ({
        id,
        label: ITEM_LABELS[id],
        completed: completed.has(id),
      })),
    [completed],
  );
  const completedCount = items.filter((item) => item.completed).length;
  const isComplete = completedCount === items.length;

  return { items, completedCount, dismissed, isComplete, dismiss, refresh, userName };
}
