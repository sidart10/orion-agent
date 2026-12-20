/**
 * FileTypeGroup — one collapsible by-kind section in the Files "By type" view.
 *
 * Header = uppercase kind label + count + chevron. Rows = kind glyph + name, with
 * a clear gold SELECTED state (the file open in the canvas) and a visible hover.
 * The title is always a clean basename — no directory path / path fragment is
 * shown anywhere (label, tooltip, or chip). `file.path` still drives the open.
 * No divider lines — whitespace + the label separate it (D8 / BRAND gold scarcity).
 *
 * Source: PLAN-right-sidebar-redesign-2026-06-04 D4 (TASK-003); polish pass 2026-06-05.
 */

'use client'

import { useState } from 'react'
import { ChevronDown, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { basename } from '@/lib/canvas/file-path'
import type { FileEntry } from '@/hooks/useProjectFiles'
import { FileActionMenu, type FileActionTarget } from './FileActionMenu'

export interface FileTypeGroupProps {
  label: string
  icon: LucideIcon
  files: FileEntry[]
  onOpen: (entry: FileEntry) => void
  /** Path of the file currently open in the canvas (gets the gold selected state). */
  activeFilePath?: string | null
  /** Collapsed state (lifted to the rail store so it survives canvas open/close). */
  collapsed: boolean
  onToggle: () => void
}

export function FileTypeGroup({
  label,
  icon: Icon,
  files,
  onOpen,
  activeFilePath,
  collapsed,
  onToggle,
}: FileTypeGroupProps) {
  const [menu, setMenu] = useState<{
    position: { x: number; y: number }
    target: FileActionTarget
    file: FileEntry
  } | null>(null)

  // Auto-hide when empty (belt-and-suspenders; FilesByType also filters).
  if (files.length === 0) return null

  return (
    <div className="mt-1">
      <button
        type="button"
        onClick={onToggle}
        className="flex items-center gap-2 w-full px-3 py-[6px] text-left cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-orion-gold/40"
      >
        <span className="text-[11px] font-semibold tracking-[0.1em] uppercase text-orion-fg-muted">
          {label}
        </span>
        <span className="text-[10px] text-orion-fg-subtle tabular-nums">{files.length}</span>
        <ChevronDown
          className={cn(
            'w-2 h-2 ml-auto text-orion-fg-subtle transition-transform shrink-0',
            collapsed && '-rotate-90',
          )}
        />
      </button>

      {!collapsed &&
        files.map((file) => {
          const selected = !!activeFilePath && file.path === activeFilePath
          const title = basename(file.name || file.path)
          return (
            <button
              key={file.path}
              type="button"
              onClick={() => onOpen(file)}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setMenu({
                  position: { x: e.clientX, y: e.clientY },
                  target: {
                    name: title,
                    path: file.path,
                    relativePath: file.subpath ? `${file.subpath}/${title}` : title,
                    kind: 'file',
                  },
                  file,
                })
              }}
              title={title}
              aria-current={selected ? 'true' : undefined}
              className={cn(
                'group/row flex items-center gap-2.5 w-full select-none px-3 py-[5px] text-left cursor-pointer text-[13px] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-orion-gold/40',
                selected
                  ? 'bg-orion-gold/[0.12] text-orion-gold'
                  : 'text-orion-fg hover:bg-orion-gold/[0.07]',
              )}
            >
              <Icon
                className={cn(
                  'w-3.5 h-3.5 shrink-0',
                  selected
                    ? 'text-orion-gold'
                    : 'text-orion-fg-subtle group-hover/row:text-orion-fg-muted',
                )}
              />
              <span className="flex-1 truncate">{title}</span>
            </button>
          )
        })}
      <FileActionMenu
        target={menu?.target ?? null}
        position={menu?.position ?? null}
        onClose={() => setMenu(null)}
        onOpen={() => {
          if (menu?.file) onOpen(menu.file)
        }}
      />
    </div>
  )
}
