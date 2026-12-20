/**
 * PaletteFilterList Component
 * Phase 2: Slash Command Palette V4 — Flat Filtered List
 *
 * Single column, full width.
 * Each item shows breadcrumb path prefix in muted text before the command item.
 * Empty state when no items match.
 */

import { useRef, useEffect } from 'react'
import { CommandAutocompleteItem } from './CommandAutocompleteItem'
import type { CommandInfo } from './types'

interface PaletteFilterListProps {
  items: CommandInfo[]
  selectedIndex: number
  onSelect: (command: string) => void
  onHover: (index: number) => void
  searchQuery: string
  getBreadcrumb: (command: CommandInfo) => string
}

export function PaletteFilterList({
  items,
  selectedIndex,
  onSelect,
  onHover,
  searchQuery,
  getBreadcrumb,
}: PaletteFilterListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)

  // Auto-scroll to keep the keyboard-selected item visible
  useEffect(() => {
    if (!scrollRef.current) return
    const el = scrollRef.current.querySelector('[data-active="true"]')
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [selectedIndex])

  return (
    <div
      ref={scrollRef}
      data-testid="palette-filter-list"
      className="flex-1 overflow-y-auto palette-scrollbar py-1"
    >
      {items.length > 0 ? (
        items.map((command, index) => {
          const breadcrumb = getBreadcrumb(command)
          return (
            <CommandAutocompleteItem
              key={`${command.name}-${index}`}
              command={command}
              isSelected={index === selectedIndex}
              onSelect={() => onSelect(command.name)}
              onHover={() => onHover(index)}
              searchQuery={searchQuery}
              breadcrumb={breadcrumb || undefined}
            />
          )
        })
      ) : (
        <div className="px-4 py-8 text-center">
          <p className="text-[13px] font-medium text-orion-fg-muted">No matching commands</p>
          <p className="text-[12px] mt-1 text-orion-fg-subtle">Try a different search</p>
        </div>
      )}
    </div>
  )
}
