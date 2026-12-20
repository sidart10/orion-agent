/**
 * FilesByType — renders the Files "By type" view: one collapsible FileTypeGroup
 * per non-empty kind, in `FILE_KIND_ORDER` (Docs first). Aggregates across the
 * whole project tree via `useProjectFiles` (nested media surfaces with a subpath
 * chip). Opens files through the same canvas/system-app flow as FileTree.
 *
 * Source: PLAN-right-sidebar-redesign-2026-06-04 D4/D6 (TASK-003).
 */

'use client'

import { useCallback } from 'react'
import {
  FileText,
  AppWindow,
  Image as ImageIcon,
  Video,
  Music,
  Table,
  File,
  type LucideIcon,
} from 'lucide-react'
import { useCanvasStore } from '@/stores/canvasStore'
import { useRailUiStore } from '@/stores/railUiStore'
import { getCanvasModeOrFallback, getExtension } from '@/lib/canvas'
import { revealInFinder } from '@/lib/ipc/filesystem'
import { logger } from '@/lib/logger'
import {
  FILE_KIND_ORDER,
  FILE_KIND_LABELS,
  type FileKind,
} from '@/lib/canvas/file-classifier'
import type { FileEntry } from '@/hooks/useProjectFiles'
import { FileTypeGroup } from './FileTypeGroup'

/** Kind → lucide glyph (mirrors the mockup's per-section icons). */
const KIND_ICON: Record<FileKind, LucideIcon> = {
  doc: FileText,
  artifact: AppWindow,
  image: ImageIcon,
  video: Video,
  audio: Music,
  data: Table,
  other: File,
}

export interface FilesByTypeProps {
  byType: Record<FileKind, FileEntry[]>
  isLoading: boolean
  error: string | null
}

export function FilesByType({ byType, isLoading, error }: FilesByTypeProps) {
  const openFile = useCanvasStore((s) => s.openFile)
  // The file currently shown in Canvas gets the gold selected state.
  const activeFilePath = useCanvasStore((s) => s.activeFile?.filePath ?? null)
  const collapsed = useRailUiStore((s) => s.collapsed)
  const toggleCollapsed = useRailUiStore((s) => s.toggleCollapsed)

  const handleOpen = useCallback(
    async (entry: FileEntry) => {
      try {
        const mode = getCanvasModeOrFallback(getExtension(entry.name))
        if (mode) {
          openFile(entry.path, mode)
        } else {
          // Binary format (DIRECT_OPEN_EXTENSIONS) — open in the system app.
          await revealInFinder(entry.path)
        }
      } catch (e) {
        logger.error('[FilesByType] open failed:', e)
      }
    },
    [openFile],
  )

  if (error) {
    return <div className="px-3 py-2 text-[12px] text-orion-fg-subtle">{error}</div>
  }

  const nonEmptyKinds = FILE_KIND_ORDER.filter((k) => byType[k].length > 0)

  if (nonEmptyKinds.length === 0) {
    return (
      <div className="px-3 py-2 text-[12px] text-orion-fg-subtle">
        {isLoading ? 'Scanning…' : 'No files yet'}
      </div>
    )
  }

  return (
    <div>
      {nonEmptyKinds.map((kind) => (
        <FileTypeGroup
          key={kind}
          label={FILE_KIND_LABELS[kind]}
          icon={KIND_ICON[kind]}
          files={byType[kind]}
          onOpen={handleOpen}
          activeFilePath={activeFilePath}
          collapsed={collapsed[`sec:${kind}`] ?? false}
          onToggle={() => toggleCollapsed(`sec:${kind}`)}
        />
      ))}
    </div>
  )
}
