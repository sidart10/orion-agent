/**
 * CanvasGallery Component
 * Phase 6b: Canvas Gallery UI
 * Phase 4: Gallery redesign — project-grouped sections, "Recent" row,
 *          project filter dropdown, editorial empty state.
 *
 * Main gallery page showing a grid of saved canvas artifacts grouped by
 * project. Accepts optional projectId prop for project-scoped filtering.
 *
 * Design tokens: orion-* only, no rounded-*, no dark: variants.
 * Section header pattern: uppercase tracking + gradient divider.
 *
 * @see src/stores/galleryStore.ts
 * @see src/components/gallery/ArtifactCard.tsx
 */

'use client'

import { useEffect, useMemo, useState } from 'react'
import { Layers, Search } from 'lucide-react'
import { useGalleryStore } from '@/stores/galleryStore'
import { useProjectStore } from '@/stores/projectStore'
import { ArtifactCard } from '@/components/gallery/ArtifactCard'
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts'

// ─── Constants ──────────────────────────────────────────────────────────────

/** Maximum number of artifacts shown in the "Recent" section */
const RECENT_LIMIT = 6

// ─── Section Header ─────────────────────────────────────────────────────────

function SectionHeader({ title }: { title: string }) {
  return (
    <div className="flex items-center gap-3 mb-3">
      <span className="text-[11px] uppercase tracking-[0.15em] font-medium text-orion-fg-muted">
        {title}
      </span>
      <span className="flex-1 h-px bg-gradient-to-r from-orion-border to-transparent" />
    </div>
  )
}

// ─── Grid ───────────────────────────────────────────────────────────────────

function ArtifactGrid({ artifacts }: { artifacts: CanvasArtifact[] }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-5">
      {artifacts.map((artifact) => (
        <ArtifactCard key={artifact.id} artifact={artifact} />
      ))}
    </div>
  )
}

// ─── Component ──────────────────────────────────────────────────────────────

export interface CanvasGalleryProps {
  /** Optional project filter — narrows gallery to a single project */
  projectId?: string
}

export function CanvasGallery({ projectId }: CanvasGalleryProps) {
  const search = useGalleryStore((s) => s.search)
  const setSearch = useGalleryStore((s) => s.setSearch)
  const loading = useGalleryStore((s) => s.loading)
  const loadArtifacts = useGalleryStore((s) => s.loadArtifacts)
  const setActiveProjectFilter = useGalleryStore((s) => s.setActiveProjectFilter)
  // Subscribe to artifacts directly so zustand re-renders when data changes
  const allArtifacts = useGalleryStore((s) => s.artifacts)

  // Project data for grouping and filter dropdown
  const allProjects = useProjectStore((s) => s.allProjects)

  // Local state for the project filter dropdown
  const [selectedProjectFilter, setSelectedProjectFilter] = useState<string>('all')

  // Set project filter + load on mount
  useEffect(() => {
    setActiveProjectFilter(projectId ?? null)
    loadArtifacts()
  }, [projectId, setActiveProjectFilter, loadArtifacts])

  // Filter inline (reactive to both allArtifacts and search changes)
  const searchFiltered = useMemo(() => {
    if (!search) return allArtifacts
    const q = search.toLowerCase()
    return allArtifacts.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        (a.tags && a.tags.toLowerCase().includes(q)) ||
        (a.description && a.description.toLowerCase().includes(q))
    )
  }, [allArtifacts, search])

  // Apply project dropdown filter on top of search
  const artifacts = useMemo(() => {
    if (selectedProjectFilter === 'all') return searchFiltered
    if (selectedProjectFilter === 'unassigned') {
      return searchFiltered.filter((a) => !a.projectId)
    }
    return searchFiltered.filter((a) => a.projectId === selectedProjectFilter)
  }, [searchFiltered, selectedProjectFilter])

  // Group artifacts for display
  const { recentArtifacts, projectGroups, unassignedArtifacts } = useMemo(() => {
    if (artifacts.length === 0) {
      return { recentArtifacts: [], projectGroups: [], unassignedArtifacts: [] }
    }

    // Sort all artifacts by updatedAt descending for "Recent"
    const sorted = [...artifacts].sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    )

    // Recent: last N artifacts regardless of project
    const recent = sorted.slice(0, RECENT_LIMIT)

    // Group by project
    const byProject = new Map<string, CanvasArtifact[]>()
    const unassigned: CanvasArtifact[] = []

    for (const artifact of artifacts) {
      if (artifact.projectId) {
        const group = byProject.get(artifact.projectId) ?? []
        group.push(artifact)
        byProject.set(artifact.projectId, group)
      } else {
        unassigned.push(artifact)
      }
    }

    // Build project group entries with resolved names
    const groups: { projectId: string; name: string; artifacts: CanvasArtifact[] }[] = []
    for (const [projId, projArtifacts] of byProject) {
      const project = allProjects.find((p) => p.id === projId)
      groups.push({
        projectId: projId,
        name: project?.name ?? projId,
        artifacts: projArtifacts,
      })
    }

    // Sort groups alphabetically by name
    groups.sort((a, b) => a.name.localeCompare(b.name))

    return {
      recentArtifacts: recent,
      projectGroups: groups,
      unassignedArtifacts: unassigned,
    }
  }, [artifacts, allProjects])

  const hasArtifacts = artifacts.length > 0

  return (
    <div className="flex flex-col h-full flex-1 min-w-0">
      {/* Header */}
      <div className="flex items-center gap-3 px-6 py-3 border-b border-orion-border">
        <h1 className="font-serif text-lg text-orion-fg mr-auto">Gallery</h1>

        {/* Project filter dropdown */}
        <select
          data-testid="project-filter"
          value={selectedProjectFilter}
          onChange={(e) => setSelectedProjectFilter(e.target.value)}
          className="bg-orion-bg-tertiary text-xs text-orion-fg-muted border border-orion-border-subtle px-2 py-1 cursor-pointer focus:outline-hidden focus:border-orion-gold/40"
        >
          <option value="all">All</option>
          <option value="unassigned">Unassigned</option>
          {allProjects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        {/* Search input — editorial inline style */}
        <div className="flex items-center gap-2">
          <Search className="w-4 h-4 text-orion-fg-subtle shrink-0" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search artifacts..."
            className="w-48 bg-transparent text-sm text-orion-fg placeholder:text-orion-fg-subtle border-none outline-hidden font-serif focus:outline-hidden"
          />
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-6 py-6">
        {hasArtifacts && (
          <div className="space-y-8">
            {/* Recent section */}
            {recentArtifacts.length > 0 && (
              <section data-testid="section-recent">
                <SectionHeader title="Recent" />
                <ArtifactGrid artifacts={recentArtifacts} />
              </section>
            )}

            {/* Project-grouped sections */}
            {projectGroups.map((group) => (
              <section key={group.projectId} data-testid={`section-project-${group.projectId}`}>
                <SectionHeader title={group.name} />
                <ArtifactGrid artifacts={group.artifacts} />
              </section>
            ))}

            {/* Unassigned section */}
            {unassignedArtifacts.length > 0 && (
              <section data-testid="section-unassigned">
                <SectionHeader title="Unassigned" />
                <ArtifactGrid artifacts={unassignedArtifacts} />
              </section>
            )}
          </div>
        )}

        {/* Empty state */}
        {!hasArtifacts && !loading && (
          <div className="flex flex-col items-center justify-center flex-1 min-h-[60vh] text-center max-w-md mx-auto">
            <div className="w-16 h-16 mb-6 border border-orion-border flex items-center justify-center">
              <Layers className="w-8 h-8 text-orion-fg-subtle" />
            </div>
            <h2 className="font-serif text-lg text-orion-fg mb-2">No Artifacts Yet</h2>
            <p className="text-sm text-orion-fg-muted leading-relaxed">
              Ask Orion to create a dashboard, deck, or interactive HTML artifact,
              then save it as a Canvas App from the canvas panel.
            </p>
          </div>
        )}

        {/* Loading state */}
        {loading && (
          <div className="flex items-center justify-center py-16">
            <div className="h-6 w-6 animate-spin border-2 border-orion-fg-muted border-t-orion-fg" />
          </div>
        )}
      </div>
    </div>
  )
}
