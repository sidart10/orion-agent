/**
 * useParaEntityIndex — Fast PARA entity lookup for wiki-link autocomplete
 *
 * Projects: in-memory filter from projectStore.allProjects (instant)
 * Areas + Resources: Tauri IPC paraSearch() FTS5 (async, ~5ms)
 *
 * Returns up to 10 matches combining both sources.
 */

import { useMemo, useCallback } from 'react'
import { useProjectStore } from '@/stores/projectStore'
import { paraSearch } from '@/lib/ipc/para'

// ─── Types ──────────────────────────────────────────────────

export type ParaEntityRefType = 'project' | 'area' | 'resource'

export interface ParaEntityRef {
  entityId: string
  name: string
  entityType: ParaEntityRefType
}

const MAX_RESULTS = 10

// ─── Hook ───────────────────────────────────────────────────

export function useParaEntityIndex() {
  const allProjects = useProjectStore((s) => s.allProjects)

  // Build flat array of project refs (in-memory, recalculated on store change)
  const projectRefs = useMemo<ParaEntityRef[]>(
    () =>
      allProjects
        .filter((p) => p.status === 'active')
        .map((p) => ({
          entityId: p.id,
          name: p.name,
          entityType: 'project' as const,
        })),
    [allProjects]
  )

  /**
   * Search PARA entities by query string.
   * Combines in-memory project filter with FTS5 for areas/resources.
   */
  const search = useCallback(
    async (query: string): Promise<ParaEntityRef[]> => {
      const trimmed = query.trim().toLowerCase()

      // Empty query: return first N projects (fast preview)
      if (!trimmed) {
        return projectRefs.slice(0, MAX_RESULTS)
      }

      // In-memory project filter
      const matchedProjects = projectRefs.filter((p) =>
        p.name.toLowerCase().includes(trimmed)
      )

      // FTS5 search for areas + resources via Tauri IPC
      let ftsResults: ParaEntityRef[] = []
      try {
        // Append * for prefix matching (e.g., "mar" matches "marketing")
        const ftsQuery = `${trimmed}*`
        const results = await paraSearch(ftsQuery, {
          entityTypes: ['area', 'resource'],
          maxResults: MAX_RESULTS,
        })
        ftsResults = results.map((r) => ({
          entityId: r.entityId,
          name: r.name,
          entityType: r.entityType as ParaEntityRefType,
        }))
      } catch {
        // FTS5 query may fail on special characters — degrade gracefully
      }

      // Combine, deduplicate by entityId, limit to MAX_RESULTS
      const seen = new Set<string>()
      const combined: ParaEntityRef[] = []

      for (const ref of [...matchedProjects, ...ftsResults]) {
        if (seen.has(ref.entityId)) continue
        seen.add(ref.entityId)
        combined.push(ref)
        if (combined.length >= MAX_RESULTS) break
      }

      return combined
    },
    [projectRefs]
  )

  return { search, entities: projectRefs }
}
