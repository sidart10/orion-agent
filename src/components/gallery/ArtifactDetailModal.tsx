/**
 * ArtifactDetailModal Component
 * Phase 6b: Canvas Gallery UI
 *
 * Full-size artifact preview with actions:
 * rename, duplicate, delete, move-to-project, export PDF.
 *
 * Stub implementation -- full actions wired in Phase 6.6.
 *
 * @see src/components/gallery/CanvasGallery.tsx
 */

'use client'

import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts'

export interface ArtifactDetailModalProps {
  artifact: CanvasArtifact
  onClose: () => void
}

export function ArtifactDetailModal({ artifact, onClose }: ArtifactDetailModalProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-orion-bg/80">
      <div className="w-full max-w-3xl bg-orion-surface border border-orion-border p-6">
        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-serif text-lg text-orion-fg">{artifact.name}</h2>
          <Button size="icon" variant="tertiary" onClick={onClose}>
            <X className="w-4 h-4" />
          </Button>
        </div>

        {/* Preview placeholder */}
        <div className="aspect-video bg-orion-bg-tertiary mb-4 flex items-center justify-center text-orion-fg-subtle">
          <p className="text-sm">Artifact preview</p>
        </div>

        {/* Description */}
        {artifact.description && (
          <p className="text-sm text-orion-fg-muted mb-4">{artifact.description}</p>
        )}

        {/* Actions -- Phase 6.6 */}
        <div className="flex items-center gap-2">
          <Button variant="default" onClick={onClose}>
            Open in Canvas
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>
  )
}
