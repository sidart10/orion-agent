/**
 * useLibraryData — the PARA lists the Library shares: the entity lists
 * hydrate folder-pin cards on the Pinned landing; archived + contacts feed
 * the tree counts. (Inbox was dropped with the 2026-06-09 cabinet rebuild —
 * the Library has no Inbox surface.)
 *
 * Stale-while-revalidate: the data lives in libraryStore (survives the
 * unmount/remount AppShell does on every page switch), so a revisit renders
 * the cached lists instantly while a silent background refresh runs.
 * First-ever visit keeps the loading state until the initial load lands.
 * All queries already degrade to [] on error.
 */

'use client';

import { useCallback, useEffect } from 'react';
import { useLibraryStore } from '@/stores/libraryStore';
import type { ParaResource } from '@/lib/para/queries';
import type { ParaProject, ParaArea, ParaContact } from '@/db/schema';

export interface LibraryData {
  projects: ParaProject[];
  areas: ParaArea[];
  resources: ParaResource[];
  archivedProjects: ParaProject[];
  archivedAreas: ParaArea[];
  contacts: ParaContact[];
  isLoading: boolean;
  refresh: () => void;
}

export function useLibraryData(): LibraryData {
  const entities = useLibraryStore((s) => s.entities);
  const entitiesLoaded = useLibraryStore((s) => s.entitiesLoaded);
  const loadEntities = useLibraryStore((s) => s.loadEntities);

  // SWR: always kick a refresh on mount. When cached data exists the refresh
  // is silent (isLoading stays false); concurrent mounts share one in-flight
  // load via the store's dedupe guard.
  useEffect(() => {
    void loadEntities();
  }, [loadEntities]);

  const refresh = useCallback(() => {
    void loadEntities();
  }, [loadEntities]);

  return { ...entities, isLoading: !entitiesLoaded, refresh };
}

/**
 * Vault-relative FOLDER path for a PARA entity. `para_*.path` stores the
 * `_meta.yaml` FILE (known gotcha) and is usually absolute — strip the
 * meta file and everything up to the PARA category segment.
 */
export function entityFolderPath(metaPath: string): string {
  const noMeta = metaPath.replace(/[\\/]_meta\.yaml$/, '');
  const normalized = noMeta.replace(/\\/g, '/');
  const m = normalized.match(/(Projects|Areas|Resources|Archive|Inbox)\/.*$/);
  return m ? m[0] : normalized;
}
