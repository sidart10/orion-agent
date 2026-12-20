/**
 * ProjectHeader — v3 slim project hero (display-only), rebuilt on the shared
 * primitives (TASK-001 subtask 6 — replaces the disposable working-tree version).
 *
 * Layout: Breadcrumbs → Cardo page-h1 →
 * description (base-lg) → derived count-chips + provenance caption → kebab.
 * Inline metadata editing lives in the Settings tab (W5); the composer/tabs own
 * the primary actions, so the hero carries NO CTA (>1-gold-per-view gate).
 *
 * Counts are gated on real data — only counts the caller actually provides render,
 * each with a ProvenanceCaption (widget-without-provenance gate).
 */

'use client'

import { useState, useRef, useEffect } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { useProjectStore } from '@/stores/projectStore'
import type { ParaProject } from '@/db/schema'
import type { ProjectSummary } from '@/lib/para/queries/aggregates'
import type { ProjectUpdate } from '@/lib/para/queries/updateProject'
import { Breadcrumbs } from './Breadcrumbs'
import { CountChip, ProgressFill, ProvenanceCaption } from './_primitives'

interface ProjectHeaderProps {
  project: ParaProject
  summary?: ProjectSummary | null
  taskStats: { total: number; completed: number }
  /** Real file count for this project — omit until wired (gate-on-real-data). */
  fileCount?: number
  /** Real session count for this project — omit until wired. */
  sessionCount?: number
  onUpdate?: (updates: ProjectUpdate) => Promise<void>
}

function getDescription(project: ParaProject): string | null {
  if (project.description) return project.description
  if (project.metadata) {
    try {
      const meta = typeof project.metadata === 'string' ? JSON.parse(project.metadata) : project.metadata
      return ((meta as Record<string, unknown>)?.description as string) ?? null
    } catch {
      return null
    }
  }
  return null
}

export function ProjectHeader({ project, taskStats, fileCount, sessionCount }: ProjectHeaderProps) {
  const setActiveTab = useProjectStore((s) => s.setActiveTab)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  const description = getDescription(project)

  // Gate-on-real-data: build the chip + provenance source lists from only the
  // metrics actually supplied. Tasks are always real (computed by the dashboard).
  const chips: { value: number; label: string }[] = [{ value: taskStats.total, label: 'tasks' }]
  const sources: string[] = ["this project's tasks"]
  if (typeof fileCount === 'number') {
    chips.push({ value: fileCount, label: 'files' })
    sources.push('project files')
  }
  if (typeof sessionCount === 'number') {
    chips.push({ value: sessionCount, label: 'sessions' })
    sources.push('linked sessions')
  }

  useEffect(() => {
    if (!menuOpen) return
    function onPointerDown(e: PointerEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [menuOpen])

  return (
    <header className="mb-7">
      <Breadcrumbs items={[{ label: 'Projects' }, { label: project.name }]} className="mb-3.5" />

      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0 flex-1">
          <h1 className="text-page-h1 font-serif font-normal text-orion-fg">{project.name}</h1>

          {description && (
            <p className="mt-2.5 max-w-2xl text-orion-base-lg text-orion-fg-muted">{description}</p>
          )}

          {/* Derived count-chips (gate-on-real-data) + mandatory provenance caption.
              Progress (TASK-004): the persisted, user-owned project.progress —
              glanceable on every tab, rendered only when a value exists. */}
          <div className="mt-2.5 flex items-center gap-2 text-orion-xs text-orion-fg-muted">
            {chips.map((c, i) => (
              <CountChip key={c.label} value={c.value} label={c.label} separator={i > 0} />
            ))}
            {typeof project.progress === 'number' && (
              <>
                <span aria-hidden className="text-orion-fg-faint">·</span>
                <ProgressFill value={project.progress} height={4} showLabel className="w-[132px]" />
              </>
            )}
          </div>
          <ProvenanceCaption sources={sources} className="mt-1" />
        </div>

        {/* Kebab — project actions (no CTA in the hero) */}
        <div className="relative shrink-0" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="Project actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            className="rounded-card p-2 text-orion-fg-muted transition-colors hover:bg-orion-gold/[0.04] hover:text-orion-fg"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
          {menuOpen && (
            <div
              role="menu"
              className="rounded-card absolute right-0 top-full z-20 mt-1 min-w-[180px] border border-orion-border bg-orion-surface py-1 shadow-lg"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setActiveTab('settings')
                  setMenuOpen(false)
                }}
                className="w-full px-3 py-2 text-left text-orion-sm text-orion-fg-muted transition-colors hover:bg-orion-gold/[0.04] hover:text-orion-fg"
              >
                Project settings →
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  )
}
