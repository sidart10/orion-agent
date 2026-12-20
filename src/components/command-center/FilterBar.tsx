/**
 * FilterBar — Editorial pill navigation for time + project filtering
 *
 * Extracted from KanbanBoard.tsx for shared use across Command Center views.
 * Includes ProjectDropdown (custom menu replacing native <select>).
 */

'use client'

import React, { useState, useRef, useEffect, useCallback, type RefObject } from 'react'
import type { TimeFilter } from '@/lib/para/task-filters'
import { TIME_FILTERS } from '@/lib/para/task-filters'
import type { ParaProject } from '@/db/schema'

// ---------------------------------------------------------------------------
// useClickOutside — close dropdown on external click
// ---------------------------------------------------------------------------

function useClickOutside(ref: RefObject<HTMLElement | null>, handler: () => void) {
  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) handler()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [ref, handler])
}

// ---------------------------------------------------------------------------
// ProjectDropdown — custom menu replacing native <select>
// ---------------------------------------------------------------------------

interface ProjectDropdownProps {
  value: string
  onChange: (id: string) => void
  projects: ParaProject[]
}

function ProjectDropdown({ value, onChange, projects }: ProjectDropdownProps) {
  const [open, setOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const containerRef = useRef<HTMLDivElement>(null)
  useClickOutside(containerRef, () => setOpen(false))

  // Reset highlighted index when dropdown opens/closes
  useEffect(() => { setHighlightedIndex(-1) }, [open])

  // "All Projects" + actual projects = total options
  const totalOptions = 1 + projects.length

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (!open) return
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        setHighlightedIndex(i => Math.min(i + 1, totalOptions - 1))
        break
      case 'ArrowUp':
        e.preventDefault()
        setHighlightedIndex(i => Math.max(i - 1, 0))
        break
      case 'Enter':
        e.preventDefault()
        if (highlightedIndex >= 0) {
          if (highlightedIndex === 0) {
            onChange('all')
          } else {
            onChange(projects[highlightedIndex - 1].id)
          }
          setOpen(false)
        }
        break
      case 'Escape':
        e.preventDefault()
        setOpen(false)
        break
    }
  }, [open, highlightedIndex, totalOptions, projects, onChange])

  const activeLabel = value === 'all'
    ? 'All Projects'
    : projects.find((p) => p.id === value)?.name ?? 'All Projects'

  return (
    <div ref={containerRef} className="relative" data-dropdown onKeyDown={handleKeyDown}>
      <button
        type="button"
        aria-label="Filter by project"
        data-testid="project-filter"
        onClick={() => setOpen((o) => !o)}
        className={[
          'flex items-center gap-2 text-[11px] uppercase tracking-widest font-medium px-3 py-1.5 border transition-colors cursor-pointer',
          open
            ? 'text-orion-gold border-orion-gold bg-orion-bg-secondary'
            : 'text-orion-fg-muted border-orion-border-muted hover:text-orion-fg hover:border-orion-border bg-orion-bg-secondary',
        ].join(' ')}
      >
        {activeLabel}
        <svg width="10" height="6" viewBox="0 0 10 6" fill="none" className={`transition-transform ${open ? 'rotate-180' : ''}`}>
          <path d="M1 1L5 5L9 1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div
          data-testid="project-filter-menu"
          className="absolute right-0 top-full mt-1 min-w-[220px] bg-orion-surface border border-orion-border shadow-luxury z-50 py-1"
        >
          <DropdownItem
            label="All Projects"
            active={value === 'all'}
            highlighted={highlightedIndex === 0}
            onClick={() => { onChange('all'); setOpen(false) }}
            onPointerEnter={() => setHighlightedIndex(0)}
          />
          {projects.map((p, i) => (
            <DropdownItem
              key={p.id}
              label={p.name}
              active={value === p.id}
              highlighted={highlightedIndex === i + 1}
              onClick={() => { onChange(p.id); setOpen(false) }}
              onPointerEnter={() => setHighlightedIndex(i + 1)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function DropdownItem({ label, active, highlighted, onClick, onPointerEnter }: {
  label: string
  active: boolean
  highlighted?: boolean
  onClick: () => void
  onPointerEnter?: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onPointerEnter={onPointerEnter}
      className={[
        'w-full text-left px-3 py-2 text-xs uppercase tracking-wider transition-colors cursor-pointer',
        active
          ? 'text-orion-gold bg-orion-gold/10'
          : highlighted
            ? 'text-orion-fg bg-orion-gold/[0.08]'
            : 'text-orion-fg-muted hover:text-orion-fg hover:bg-orion-gold/[0.04]',
      ].join(' ')}
    >
      <span className="inline-flex items-center gap-2">
        <span className={`w-3 text-center text-[10px] ${active ? 'opacity-100' : 'opacity-0'}`}>✓</span>
        {label}
      </span>
    </button>
  )
}

// ---------------------------------------------------------------------------
// FilterBar — editorial pill navigation
// ---------------------------------------------------------------------------

export interface FilterBarProps {
  timeFilter: TimeFilter
  onTimeFilterChange: (f: TimeFilter) => void
  projectFilter: string
  onProjectFilterChange: (id: string) => void
  projects: ParaProject[]
  counts: Record<TimeFilter, number>
}

export function FilterBar({
  timeFilter,
  onTimeFilterChange,
  projectFilter,
  onProjectFilterChange,
  projects,
  counts,
}: FilterBarProps) {
  return (
    <div className="flex items-center justify-between mb-4">
      {/* Time filters */}
      <div className="flex items-center gap-8">
        {TIME_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            data-testid={`filter-${f.id}`}
            onClick={() => onTimeFilterChange(f.id)}
            className={[
              'text-xs uppercase tracking-wider font-medium pb-2 border-b transition-colors',
              timeFilter === f.id
                ? 'text-orion-gold border-orion-gold'
                : 'text-orion-fg-muted border-transparent hover:text-orion-fg',
            ].join(' ')}
          >
            {f.label}
            <span className="ml-1.5 text-orion-fg-subtle">{counts[f.id]}</span>
          </button>
        ))}
      </div>

      {/* Project filter — hidden in single-project context */}
      {projects.length > 1 && (
        <ProjectDropdown
          value={projectFilter}
          onChange={onProjectFilterChange}
          projects={projects}
        />
      )}
    </div>
  )
}
