/**
 * ArtifactCard Component
 * Phase 6b: Canvas Gallery UI
 * Phase 4: Visual polish — larger thumbnails, HTML artifact preview,
 *          description preview, hover border highlight.
 *
 * Individual artifact card in the gallery grid.
 * Shows thumbnail (or HTML artifact preview), name (serif), description,
 * relative date, and tags as gold badges.
 *
 * Design tokens: orion-* only, no rounded-*, no dark: variants.
 *
 * @see src/components/gallery/CanvasGallery.tsx
 * @see src/stores/galleryStore.ts
 */

'use client'

import { Pencil, X } from 'lucide-react'
import { useGalleryStore } from '@/stores/galleryStore'
import { useProjectStore } from '@/stores/projectStore'
import { ProjectAssignMenu } from '@/components/gallery/ProjectAssignMenu'
import { ArtifactThumbnail } from '@/components/gallery/ArtifactThumbnail'
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts'

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Format a date as a relative string (e.g., "2 days ago", "just now").
 * Keeps it simple -- no external deps.
 */
function formatRelativeDate(isoDate: string): string {
  const now = Date.now()
  const then = new Date(isoDate).getTime()
  if (isNaN(then)) return ''
  const diffMs = now - then

  const seconds = Math.floor(diffMs / 1000)
  if (seconds < 60) return 'just now'

  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`

  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`

  const weeks = Math.floor(days / 7)
  if (weeks < 5) return `${weeks}w ago`

  const months = Math.floor(days / 30)
  if (months < 12) return `${months}mo ago`

  const years = Math.floor(days / 365)
  return `${years}y ago`
}

// ─── Component ──────────────────────────────────────────────────────────────

export interface ArtifactCardProps {
  artifact: CanvasArtifact
}

export function ArtifactCard({ artifact }: ArtifactCardProps) {
  const openAsApp = useGalleryStore.getState().openAsApp
  const editArtifact = useGalleryStore.getState().editArtifact
  const removeArtifact = useGalleryStore.getState().removeArtifact
  const projectName = useProjectStore(
    (s) => s.allProjects.find((p) => p.id === artifact.projectId)?.name ?? null
  )

  const tags = artifact.tags
    ? artifact.tags.split(',').slice(0, 3).map((t) => t.trim()).filter(Boolean)
    : []

  return (
    <div
      data-testid="artifact-card"
      className="group relative border border-orion-border bg-orion-surface p-4 cursor-pointer hover:bg-orion-gold/[0.04] hover:border-orion-gold/30 transition-colors duration-100"
      onClick={() => openAsApp(artifact)}
    >
      {/* Action buttons — visible on hover */}
      <div className="absolute top-2 right-2 flex gap-1 opacity-0 group-hover:opacity-100 transition-all z-10">
        <ProjectAssignMenu
          artifactId={artifact.id}
          currentProjectId={artifact.projectId}
        />
        {artifact.sourceConversationId && (
          <button
            data-testid="artifact-edit"
            className="p-1 text-orion-fg-muted hover:text-orion-fg transition-colors"
            onClick={(e) => {
              e.stopPropagation()
              editArtifact(artifact)
            }}
          >
            <Pencil className="w-4 h-4" />
          </button>
        )}
        <button
          data-testid="artifact-delete"
          className="p-1 text-orion-fg-muted hover:text-orion-error transition-colors"
          onClick={(e) => {
            e.stopPropagation()
            removeArtifact(artifact.id)
          }}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Thumbnail — larger aspect ratio */}
      <div className="aspect-[4/3] bg-orion-bg-tertiary mb-3 overflow-hidden">
        {artifact.thumbnail ? (
          <img
            src={`data:image/png;base64,${artifact.thumbnail}`}
            alt={artifact.name}
            className="w-full h-full object-cover"
          />
        ) : (
          <ArtifactThumbnail html={artifact.spec} title={artifact.name} />
        )}
      </div>

      {/* Name */}
      <h3 className="font-serif text-sm font-medium text-orion-fg truncate">
        {artifact.name}
      </h3>

      {/* Project badge */}
      {projectName && (
        <span className="text-xs uppercase tracking-wider text-orion-gold mt-0.5 block truncate">
          {projectName}
        </span>
      )}

      {/* Description preview */}
      {artifact.description && (
        <p
          data-testid="artifact-description"
          className="text-xs text-orion-fg-muted mt-0.5 line-clamp-1"
        >
          {artifact.description}
        </p>
      )}

      {/* Metadata row */}
      <div className="flex items-center gap-2 mt-1">
        <span className="text-xs text-orion-fg-subtle">
          {formatRelativeDate(artifact.createdAt)}
        </span>
        {tags.length > 0 && (
          <div className="flex gap-1">
            {tags.map((tag) => (
              <span
                key={tag}
                className="px-1.5 py-0.5 text-[9px] uppercase tracking-wider bg-orion-gold/10 text-orion-gold"
              >
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
