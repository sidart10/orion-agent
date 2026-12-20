/**
 * useEntityNavigation — THE single listener for the `orion:navigate-entity`
 * event bus (memory-graph-consolidation, Task 6).
 *
 * Surfaces can dispatch `orion:navigate-entity` (Explore node "Open", the
 * surrounding-hover popover, Ask citations, deep-link local graph, and the
 * ConnectionsRail). Mount this ONCE in AppShell (never per-surface).
 *
 * The work has two halves:
 *   1. RESOLUTION — `{paraType,id}` → a canonical `<paraType>:<id>` key, then
 *      `resolveEntity` for project validity.
 *   2. NAVIGATION — only `project` has a destination outside Explore
 *      (`enterProjectView`). Non-project entities stay on Explore; the focused
 *      node + ConnectionsRail are the detail surface now.
 *
 * Dispatchers emit the same `{paraType,id}` SHAPE but differ in
 * whether `id` is the full key or just the suffix — `toEntityKey` normalizes
 * both (verified against all five sites, HEAD 8ff1163a).
 */

'use client';

import { useEffect } from 'react';

import { useLayoutStore } from '@/stores/layoutStore';
import { useProjectStore } from '@/stores/projectStore';
import { resolveEntity } from '@/lib/memory/resolveEntity';
import { logger } from '@/lib/logger';

interface NavigateEntityDetail {
  paraType?: string;
  id?: string;
}

/**
 * Normalize a dispatched `{paraType,id}` into a canonical `<paraType>:<id>` key,
 * tolerating dispatchers that already pass the full key (ConnectionsRail) vs.
 * the bare suffix (Explore / popover / citations) vs. a typeless concept slug.
 */
export function toEntityKey(paraType: string, id: string): string {
  if (id === paraType) return id; // bare-id fallback (typeless concept slug)
  if (id.startsWith(`${paraType}:`)) return id; // already a full key
  return `${paraType}:${id}`;
}

/** The project id an opener needs = the suffix after the first colon (or the raw key). */
function projectIdFromKey(key: string): string {
  const i = key.indexOf(':');
  return i >= 0 ? key.slice(i + 1) : key;
}

export function useEntityNavigation(): void {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    async function handleNavigate(event: Event): Promise<void> {
      const detail = (event as CustomEvent<NavigateEntityDetail>).detail;
      const paraType = detail?.paraType;
      const id = detail?.id;

      if (!paraType || !id || paraType === 'unknown') {
        logger.debug('[entity-nav] ignoring navigate with no type/id', detail);
        return;
      }

      const key = toEntityKey(paraType, id);

      if (paraType !== 'project') {
        logger.debug('[entity-nav] non-project entity stays on Explore', key);
        return;
      }

      const resolved = await resolveEntity(key);
      if (!resolved) {
        logger.warn('[entity-nav] project did not resolve; staying on Explore', key);
        return;
      }

      // `enterProjectView` takes the project id (suffix); AppShell then renders
      // the project landing. This is the one clean existing opener.
      useProjectStore.getState().enterProjectView(projectIdFromKey(key));
      useLayoutStore.getState().setViewMode('chat');
    }

    window.addEventListener('orion:navigate-entity', handleNavigate);
    return () => window.removeEventListener('orion:navigate-entity', handleNavigate);
  }, []);
}
