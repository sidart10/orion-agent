/**
 * ProjectContextSidebar
 *
 * Right sidebar rendered when viewing a project landing page.
 * v3-21 separated-card system: a card stack of PROJECT VITALS (Tasks / Active /
 * Resources) and RESOURCES (flex-fill, ProjectResources — linked resources +
 * "+ Link a resource" dropdown), rendered through the shared `RailCard`
 * primitive. The old FILES file-tree card was removed — file browsing lives on
 * the project Files tab, not in the rail.
 *
 * Width uses w-context to match ContextSidebar. "Active" = in-progress tasks.
 */

'use client'

import { useState, useEffect, useCallback } from 'react'
import { cn } from '@/lib/utils'
import { logger } from '@/lib/logger'
import { getResourcesForProject } from '@/lib/para/queries/relations'
import { useProjectTasks } from '@/hooks/useProjectTasks'
import { RailCard } from '../context/RailCard'
import { ProjectResources } from './ProjectResources'

interface ProjectContextSidebarProps {
  projectId: string
  isCollapsed?: boolean
  className?: string
}

export function ProjectContextSidebar({
  projectId,
  isCollapsed = false,
  className = '',
}: ProjectContextSidebarProps) {
  // Per-card collapse state (card-head chevron toggles)
  const [vitalsCollapsed, setVitalsCollapsed] = useState(false)
  const [resourcesCollapsed, setResourcesCollapsed] = useState(false)

  // Tasks / Active come from the SHARED useProjectTasks hook (TASK-002):
  // openCount = non-archived non-done — identical to the header chip, the Home
  // list, and the tab badge, so the rail can no longer show a divergent number.
  // The hook is event-driven (para-entity-synced + orion://task/changed), so
  // these tiles also stop going stale on task changes (the old getTasksByProject
  // fetch only refreshed on a resource link/unlink).
  const { openCount, taskGroups } = useProjectTasks(projectId)
  const activeCount = taskGroups.find((g) => g.id === 'in_progress')?.tasks.length ?? 0

  // Resources are still fetched here; re-run after a resource link/unlink (via
  // onResourcesChanged) so the Resources count tracks the RESOURCES card.
  const [resourceCount, setResourceCount] = useState(0)

  const loadResources = useCallback(async () => {
    try {
      const resources = await getResourcesForProject(projectId)
      setResourceCount(resources.length)
    } catch (err) {
      // Don't fail silently — a fetch error is otherwise indistinguishable
      // from a genuinely-empty project (qual-005).
      logger.error('Failed to load project resources', err)
      setResourceCount(0)
    }
  }, [projectId])

  useEffect(() => {
    void loadResources()
  }, [loadResources])

  // isCollapsed seam — collapsing the whole rail
  if (isCollapsed) {
    return null
  }

  return (
    <aside
      className={cn(
        'flex flex-col shrink-0 overflow-hidden',
        'bg-orion-bg-secondary',
        'border-l border-orion-border',
        'transition-all duration-300 ease-luxury',
        'w-context opacity-100',
        className,
      )}
    >
      {/* Card stack scroll — 10px padding, 8px gap (identical to ContextSidebar) */}
      <div className="flex-1 overflow-y-auto p-[10px] flex flex-col gap-2">

        {/* CARD 1: PROJECT VITALS */}
        <RailCard
          label="Project"
          collapsed={vitalsCollapsed}
          onToggle={() => setVitalsCollapsed((v) => !v)}
        >
          <div className="flex gap-[6px] px-3 pt-[2px] pb-2">
            <Vital n={openCount} label="Tasks" />
            <Vital n={activeCount} label="Active" />
            <Vital n={resourceCount} label="Resources" />
          </div>
        </RailCard>

        {/* CARD 2: RESOURCES — flex-fill (the file tree was removed; resources
            are the rail's primary content). Count reflects linked resources and
            the "+ Link a resource" dropdown lives inside the card body. */}
        <RailCard
          label="Resources"
          count={String(resourceCount)}
          flexFill
          collapsed={resourcesCollapsed}
          onToggle={() => setResourcesCollapsed((v) => !v)}
        >
          <ProjectResources projectId={projectId} onResourcesChanged={loadResources} />
        </RailCard>

      </div>
    </aside>
  )
}

/** Single vitals cell (.vital) — mockup .vital / .vital-n / .vital-l */
function Vital({ n, label }: { n: number; label: string }) {
  return (
    <div className="flex-1 bg-orion-bg-tertiary rounded-card px-2 py-[7px]">
      <div className="text-[15px] font-semibold text-orion-fg leading-none">{n}</div>
      <div className="text-[8.5px] tracking-[0.05em] uppercase text-orion-fg-faint mt-[2px]">
        {label}
      </div>
    </div>
  )
}
