/** Full-page viewer for saved HTML Canvas artifacts. */

'use client'

import { useCallback, useEffect, useMemo } from 'react'
import { ArrowLeft, Pencil, Download, FolderOpen } from 'lucide-react'
import { useGalleryStore } from '@/stores/galleryStore'
import { useProjectStore } from '@/stores/projectStore'
import { useThemeStore } from '@/stores/themeStore'
import { ProjectAssignMenu } from '@/components/gallery/ProjectAssignMenu'
import { Button } from '@/components/ui'
import { wrapWithLibraryTemplate } from '@/lib/canvas/html-artifact-template'

function isLegacyArtifact(content: string): boolean {
  const trimmed = content.trimStart()
  return trimmed.startsWith('{') || trimmed.startsWith('[')
}

export function CanvasAppView() {
  const activeArtifact = useGalleryStore((state) => state.activeArtifact)
  const closeApp = useGalleryStore((state) => state.closeApp)
  const editArtifact = useGalleryStore((state) => state.editArtifact)
  const allProjects = useProjectStore((state) => state.allProjects)
  const isDark = useThemeStore((state) => state.resolvedTheme === 'dark')

  const projectName = useMemo(() => {
    if (!activeArtifact?.projectId) return null
    return allProjects.find((project) => project.id === activeArtifact.projectId)?.name ?? null
  }, [activeArtifact?.projectId, allProjects])

  const srcDoc = useMemo(() => {
    if (!activeArtifact || isLegacyArtifact(activeArtifact.spec)) return null
    return wrapWithLibraryTemplate(activeArtifact.spec, isDark, { bridge: false })
  }, [activeArtifact, isDark])

  const handleEdit = useCallback(() => {
    if (activeArtifact) void editArtifact(activeArtifact)
  }, [activeArtifact, editArtifact])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeApp()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [closeApp])

  if (!activeArtifact) {
    return <div className="flex-1 flex items-center justify-center bg-orion-bg text-sm text-orion-fg-muted">No Canvas artifact selected</div>
  }

  return (
    <div className="flex-1 flex flex-col h-full bg-orion-bg" data-testid="canvas-app-view">
      <header className="flex items-center gap-3 px-6 py-3 border-b border-orion-border bg-orion-surface">
        <Button size="icon" variant="tertiary" onClick={closeApp} data-testid="canvas-app-back">
          <ArrowLeft className="w-4 h-4" />
        </Button>
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <h1 className="font-serif text-base font-medium text-orion-fg truncate">{activeArtifact.name}</h1>
          {projectName && (
            <span className="flex items-center gap-1.5 px-2 py-0.5 text-[10px] uppercase tracking-wider bg-orion-gold/10 text-orion-gold shrink-0">
              <FolderOpen className="w-3 h-3" />{projectName}
            </span>
          )}
          <ProjectAssignMenu artifactId={activeArtifact.id} currentProjectId={activeArtifact.projectId} />
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {activeArtifact.sourceConversationId && (
            <Button size="sm" variant="secondary" onClick={handleEdit} data-testid="canvas-app-edit">
              <Pencil className="w-3.5 h-3.5 mr-1.5" />Edit
            </Button>
          )}
          <Button size="sm" variant="tertiary" data-testid="canvas-app-export">
            <Download className="w-3.5 h-3.5 mr-1.5" />Export
          </Button>
        </div>
      </header>
      <div className="flex-1 overflow-hidden bg-orion-bg">
        {srcDoc ? (
          <iframe
            title={activeArtifact.name}
            srcDoc={srcDoc}
            sandbox="allow-scripts"
            className="h-full w-full border-0 bg-white"
            data-testid="canvas-app-html"
          />
        ) : (
          <div className="h-full flex flex-col items-center justify-center gap-3 px-8 text-center">
            <p className="font-serif text-lg text-orion-fg">Legacy artifact</p>
            <p className="max-w-md text-sm text-orion-fg-muted">This item used Orion&apos;s retired schema renderer. Recreate it to save an HTML Canvas version.</p>
          </div>
        )}
      </div>
    </div>
  )
}

export default CanvasAppView
