/**
 * PaletteContentColumn Component
 * Slash Command Palette V4 — Right Column
 *
 * Data-driven rendering based on browseItem types:
 * - type 'command' (with command field) → CommandAutocompleteItem
 * - type 'agent' / 'plugin' → generic row with label + description
 *
 * When drillLabel is set, shows a back-navigation header (e.g., inside a plugin pack).
 */

import { useRef, useEffect } from 'react'
import { CommandAutocompleteItem } from './CommandAutocompleteItem'
import type { PaletteBrowseItem } from './types'

interface PaletteContentColumnProps {
  browseItems: PaletteBrowseItem[]
  selectedIndex: number
  onItemSelect: (index: number) => void
  onItemHover: (index: number) => void
  /** Empty state shown when browseItems is empty */
  emptyMessage?: string
  emptyHint?: string
  /** Show loading indicator when true and browseItems is empty */
  loading?: boolean
  /** Which column has keyboard focus — dims selection when focus is on the left column */
  focusColumn?: 'left' | 'right'
}

export function PaletteContentColumn({
  browseItems,
  selectedIndex,
  onItemSelect,
  onItemHover,
  emptyMessage,
  emptyHint,
  loading,
  focusColumn,
}: PaletteContentColumnProps) {
  // Only show selection highlight when this column has keyboard focus
  const hasFocus = focusColumn !== 'left'
  const scrollRef = useRef<HTMLDivElement>(null)

  // Auto-scroll to keep the keyboard-selected item visible
  useEffect(() => {
    if (!scrollRef.current || !hasFocus) return
    const el = scrollRef.current.querySelector('[data-active="true"]')
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [selectedIndex, hasFocus])

  return (
    <div
      data-testid="palette-content-column"
      className="flex-1 flex flex-col overflow-hidden"
    >
      {/* Scrollable content */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto palette-scrollbar py-1">
        {browseItems.length > 0 ? (
          browseItems.map((item, index) => {
            // Commands/skills → rich item with slash prefix
            if (item.command) {
              return (
                <CommandAutocompleteItem
                  key={item.id}
                  command={item.command}
                  isSelected={hasFocus && index === selectedIndex}
                  onSelect={() => onItemSelect(index)}
                  onHover={() => onItemHover(index)}
                />
              )
            }

            // Agents, plugin packs, and other generic items
            return (
              <div
                key={item.id}
                data-browse-item
                data-active={hasFocus && index === selectedIndex ? 'true' : undefined}
                onClick={() => onItemSelect(index)}
                onMouseEnter={() => onItemHover(index)}
                className={`
                  relative flex items-center h-[38px] px-4 mx-1.5 my-px cursor-pointer
                  transition-[background] duration-[50ms] ease-linear
                  ${hasFocus && index === selectedIndex ? 'bg-orion-bg-tertiary' : ''}
                  hover:bg-orion-bg-tertiary
                  group
                `.trim().replace(/\s+/g, ' ')}
              >
                {/* Left bar indicator */}
                <div
                  className={`
                    absolute left-0 top-1.5 bottom-1.5 w-0.5 transition-[background] duration-[50ms] ease-linear
                    ${hasFocus && index === selectedIndex ? 'bg-orion-gold' : 'group-hover:bg-[rgba(255,255,255,0.08)]'}
                  `.trim().replace(/\s+/g, ' ')}
                  aria-hidden="true"
                />
                <span className="text-[13px] font-[450] text-orion-fg tracking-[0.01em] shrink-0">
                  {item.label}
                </span>
                {item.description && (
                  <>
                    <span
                      className="w-[3px] h-[3px] bg-orion-fg-subtle mx-3 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="text-[12px] text-orion-fg-subtle truncate">
                      {item.description}
                    </span>
                  </>
                )}
              </div>
            )
          })
        ) : loading ? (
          <div className="px-4 py-8 text-center" data-testid="palette-content-loading">
            <p className="text-[13px] text-orion-fg-muted">Loading pack contents&hellip;</p>
          </div>
        ) : (
          emptyMessage && (
            <div className="px-4 py-8 text-center">
              <p className="text-[13px] text-orion-fg-muted">
                {emptyMessage}
              </p>
              {emptyHint && (
                <p className="text-[12px] mt-1 text-orion-fg-subtle">
                  {emptyHint}
                </p>
              )}
            </div>
          )
        )}
      </div>
    </div>
  )
}
