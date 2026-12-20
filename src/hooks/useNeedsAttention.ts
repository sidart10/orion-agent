/**
 * useNeedsAttention — curated "Needs you today" data for the home launchpad.
 *
 * Stale-while-revalidate: the data lives in homeModulesStore (it survives
 * the unmount AppShell does on every page switch), so a revisit renders the
 * cached rows instantly while a silent background refresh runs on mount.
 * First-ever visit keeps `status: 'loading'` until the initial load lands.
 * Task/project mutations still refresh via the 'para-entity-synced' window
 * event. It carries an explicit `status` ('loading' | 'ready' | 'error') so
 * the home can tell a genuinely empty vault apart from a failed read — a
 * swallowed error must never look identical to "nothing needs you". On error
 * the rows still degrade to empty (we show less, never a fake populated
 * strip); the status is what lets the surface offer a quiet retry instead of
 * a misleading empty-state.
 */

'use client';

import { useEffect } from 'react';
import type { NeedsAttention } from '@/lib/para/queries/tasks';
import { useHomeModulesStore } from '@/stores/homeModulesStore';

/** Load lifecycle for a home data hook. */
export type LoadStatus = 'loading' | 'ready' | 'error';

/** NeedsAttention plus the load lifecycle the home reads for error-vs-empty. */
export interface NeedsAttentionState extends NeedsAttention {
  status: LoadStatus;
}

export function useNeedsAttention(maxRows = 4): NeedsAttentionState {
  const data = useHomeModulesStore((s) => s.needsAttention);
  const status = useHomeModulesStore((s) => s.needsAttentionStatus);
  const load = useHomeModulesStore((s) => s.loadNeedsAttention);

  useEffect(() => {
    const refresh = () => {
      void load(maxRows);
    };
    refresh();
    window.addEventListener('para-entity-synced', refresh);
    return () => {
      window.removeEventListener('para-entity-synced', refresh);
    };
  }, [maxRows, load]);

  return { ...data, status };
}
