/**
 * InstructionsCard — pins the project's `CLAUDE.md` as a relabeled "Instructions"
 * row in the chat rail.
 *
 * The file STAYS `CLAUDE.md` on disk (`loadOrionContextFiles` in
 * `src-tauri/sidecar/engine/pi-session.mjs` injects that filename from the
 * project directory as project context) — this is a display-only relabel with the
 * provenance meta `CLAUDE.md · always loaded` (AI-WITH-YOU: shows provenance,
 * never mutates). The row opens the file in the canvas `document` editor.
 *
 * Source: PLAN-right-sidebar-redesign-2026-06-04 D2 (TASK-002).
 */

'use client'

import { useCallback } from 'react'
import { getHomeDir, resolveTilde, isPathServiceReady } from '@/lib/path-service'
import { useCanvasStore } from '@/stores/canvasStore'
import { useRailUiStore } from '@/stores/railUiStore'
import { logger } from '@/lib/logger'
import { RailCard } from './RailCard'

export interface InstructionsCardProps {
  /** The project directory (absolute, `~/`-prefixed, or home-relative). */
  projectDirectory: string
}

/** Resolve a project dir to an absolute base path (mirrors FileTree:99-112). */
function resolveBase(projectDirectory: string): string | null {
  if (projectDirectory.startsWith('/')) return projectDirectory
  if (!isPathServiceReady()) return null
  return projectDirectory.startsWith('~/')
    ? resolveTilde(projectDirectory)
    : `${getHomeDir()}/${projectDirectory}`
}

export function InstructionsCard({ projectDirectory }: InstructionsCardProps) {
  const collapsed = useRailUiStore((s) => s.collapsed['card:instructions'] ?? false)
  const toggleCollapsed = useRailUiStore((s) => s.toggleCollapsed)
  const openFile = useCanvasStore((s) => s.openFile)

  const handleOpen = useCallback(() => {
    const base = resolveBase(projectDirectory)
    if (!base) {
      logger.warn('[InstructionsCard] Path service not ready, cannot open CLAUDE.md')
      return
    }
    openFile(`${base}/CLAUDE.md`, 'document')
  }, [projectDirectory, openFile])

  return (
    <RailCard label="Instructions" collapsed={collapsed} onToggle={() => toggleCollapsed('card:instructions')}>
      <button
        type="button"
        data-testid="instructions-row"
        onClick={handleOpen}
        aria-label="Open project instructions (CLAUDE.md)"
        className="flex items-center gap-2 w-full px-3 py-1 text-left cursor-pointer text-orion-fg-muted hover:bg-orion-gold/[0.06] hover:text-orion-fg transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-orion-gold/40"
      >
        {/* Gold dot — one of the rail's scarce gold accents (D8 gold scarcity). */}
        <span className="w-[6px] h-[6px] bg-orion-gold rounded-dot shrink-0" aria-hidden="true" />
        <span className="flex-1 text-[12px] font-medium text-orion-fg">Instructions</span>
        <span className="text-[9px] text-orion-fg-faint shrink-0">CLAUDE.md · always loaded</span>
      </button>
    </RailCard>
  )
}
