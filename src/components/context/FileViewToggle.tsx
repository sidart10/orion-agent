/**
 * FileViewToggle — the "By type / Folders" pill toggle under the project selector.
 *
 * Folders is NOT a peer section — it's an alternate lens on the same files. The
 * active pill gets the gold treatment (D8 gold scarcity); the Folders pill shows
 * a dim count.
 *
 * Source: PLAN-right-sidebar-redesign-2026-06-04 D3 (TASK-003).
 */

'use client'

import { cn } from '@/lib/utils'

export type FilesView = 'type' | 'folders'

export interface FileViewToggleProps {
  view: FilesView
  onChange: (view: FilesView) => void
  /** Top-level folder count shown on the Folders pill. */
  folderCount: number
}

const PILL_BASE =
  'inline-flex items-center gap-[5px] text-[11px] px-3 py-[5px] rounded-pill border transition-all duration-[120ms] cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-orion-gold/40'
const PILL_IDLE = 'border-orion-border text-orion-fg-muted hover:text-orion-fg'
const PILL_ACTIVE = 'bg-orion-gold/[0.12] text-orion-gold border-orion-gold/45'

export function FileViewToggle({ view, onChange, folderCount }: FileViewToggleProps) {
  return (
    <div className="flex gap-[5px] px-3 pt-2 pb-[6px]">
      <button
        type="button"
        aria-pressed={view === 'type'}
        onClick={() => onChange('type')}
        className={cn(PILL_BASE, view === 'type' ? PILL_ACTIVE : PILL_IDLE)}
      >
        By type
      </button>
      <button
        type="button"
        aria-pressed={view === 'folders'}
        onClick={() => onChange('folders')}
        className={cn(PILL_BASE, view === 'folders' ? PILL_ACTIVE : PILL_IDLE)}
      >
        Folders
        <span
          className={cn(
            'text-[10px] tabular-nums',
            view === 'folders' ? 'text-orion-gold/70' : 'text-orion-fg-faint',
          )}
        >
          {folderCount}
        </span>
      </button>
    </div>
  )
}
