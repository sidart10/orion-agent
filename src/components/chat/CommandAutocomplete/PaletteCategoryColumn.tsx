/**
 * PaletteCategoryColumn Component
 * Phase 2: Slash Command Palette V4 — Left Column
 *
 * Dynamic rows: only categories with items appear.
 * Gold highlight on selected category.
 * ~160px width, 38px row height per item.
 */

import { useMemo } from 'react'
import type { PaletteCategory } from '@/types/commands'

type CountKey = 'agentCount' | 'skillCount' | 'commandCount' | 'pluginCount'

interface PaletteCategoryColumnProps {
  activeCategory: PaletteCategory
  onCategorySelect: (category: PaletteCategory) => void
  focusColumn: 'left' | 'right'
  leftIndex: number
  agentCount: number
  skillCount: number
  commandCount: number
  pluginCount: number
}

/** All possible categories — filtered at render time based on counts */
const ALL_CATEGORIES: { key: PaletteCategory; label: string; countKey: CountKey }[] = [
  { key: 'skills', label: 'Skills', countKey: 'skillCount' },
  { key: 'commands', label: 'Commands', countKey: 'commandCount' },
  { key: 'plugins', label: 'Plugins', countKey: 'pluginCount' },
]

export function PaletteCategoryColumn({
  activeCategory,
  onCategorySelect,
  focusColumn,
  agentCount,
  skillCount,
  commandCount,
  pluginCount,
}: PaletteCategoryColumnProps) {
  const counts: Record<CountKey, number> = { agentCount, skillCount, commandCount, pluginCount }
  const hasKeyboardFocus = focusColumn === 'left'

  // Only show categories that have items
  const visibleCategories = useMemo(() => {
    const visible = ALL_CATEGORIES.filter(cat => counts[cat.countKey] > 0)
    return visible.length > 0 ? visible : ALL_CATEGORIES.slice(0, 1) // fallback: always show Skills
  }, [counts.skillCount, counts.commandCount, counts.pluginCount])

  return (
    <div
      data-testid="palette-category-column"
      className="w-[160px] shrink-0 border-r border-orion-border py-1"
    >
      {visibleCategories.map(({ key, label, countKey }) => {
        const isActive = activeCategory === key
        const showCursor = hasKeyboardFocus && isActive
        return (
          <div
            key={key}
            data-category={key}
            onClick={() => onCategorySelect(key)}
            className={`
              relative flex items-center h-[38px] px-4 cursor-pointer
              transition-[background,color] duration-[50ms] ease-linear
              ${isActive
                ? 'bg-orion-gold/[0.08] text-orion-gold'
                : 'text-orion-fg-muted hover:text-orion-fg'
              }
            `.trim().replace(/\s+/g, ' ')}
          >
            {/* Left bar — visible when this row has keyboard focus */}
            {showCursor && (
              <div
                className="absolute left-0 top-1.5 bottom-1.5 w-0.5 bg-orion-gold"
                aria-hidden="true"
              />
            )}
            <span className="text-[13px] font-medium tracking-[0.01em]">
              {label}
            </span>
            <span className={`ml-1.5 text-[11px] ${isActive ? 'text-orion-gold/60' : 'text-orion-fg-subtle'}`}>
              ({counts[countKey]})
            </span>
          </div>
        )
      })}
    </div>
  )
}
