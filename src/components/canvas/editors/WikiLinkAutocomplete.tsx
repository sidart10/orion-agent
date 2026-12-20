/**
 * WikiLinkAutocomplete — Floating popup for [[wiki-link]] entity search
 *
 * Renders PARA entity results with type badges (Project/Area/Resource).
 * Uses Orion design tokens, sharp corners, keyboard navigation.
 * Pattern mirrors SlashCommandMenu.tsx.
 */

'use client'

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { ParaEntityRef } from '@/hooks/useParaEntityIndex'

// ─── Type Badge Styles (STATUS_STYLES pattern) ─────────────

const TYPE_BADGE_STYLES: Record<string, { bg: string; text: string; label: string }> = {
  project: {
    bg: 'bg-orion-gold/20',
    text: 'text-orion-gold',
    label: 'Project',
  },
  area: {
    bg: 'bg-orion-info/20',
    text: 'text-orion-info',
    label: 'Area',
  },
  resource: {
    bg: 'bg-orion-success/20',
    text: 'text-orion-success',
    label: 'Resource',
  },
}

// ─── Types ──────────────────────────────────────────────────

export interface WikiLinkAutocompleteProps {
  items: ParaEntityRef[]
  command: (item: ParaEntityRef) => void
}

export interface WikiLinkAutocompleteRef {
  onKeyDown: (props: { event: KeyboardEvent }) => boolean
}

// ─── Component ──────────────────────────────────────────────

export const WikiLinkAutocomplete = forwardRef<
  WikiLinkAutocompleteRef,
  WikiLinkAutocompleteProps
>(({ items, command }, ref) => {
  const [selectedIndex, setSelectedIndex] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)

  // Reset selection when items change
  useEffect(() => {
    setSelectedIndex(0)
  }, [items])

  // Scroll selected item into view
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const selected = container.children[selectedIndex] as HTMLElement | undefined
    if (selected) {
      selected.scrollIntoView({ block: 'nearest' })
    }
  }, [selectedIndex])

  const selectItem = (index: number) => {
    const item = items[index]
    if (item) {
      command(item)
    }
  }

  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }) => {
      if (event.key === 'ArrowUp') {
        setSelectedIndex((prev) => (prev + items.length - 1) % items.length)
        return true
      }
      if (event.key === 'ArrowDown') {
        setSelectedIndex((prev) => (prev + 1) % items.length)
        return true
      }
      if (event.key === 'Enter') {
        selectItem(selectedIndex)
        return true
      }
      return false
    },
  }))

  if (items.length === 0) {
    return (
      <div className="bg-orion-surface border border-orion-border shadow-lg w-72 py-3 px-4">
        <span className="text-xs text-orion-fg-muted">No matching pages found</span>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className="
        bg-orion-surface border border-orion-border shadow-lg
        overflow-y-auto max-h-80 w-72 py-1
        z-50
      "
    >
      {items.map((item, index) => {
        const badge = TYPE_BADGE_STYLES[item.entityType] ?? TYPE_BADGE_STYLES.project
        return (
          <button
            key={item.entityId}
            type="button"
            className={`
              w-full text-left px-3 py-2 flex items-center gap-3
              transition-colors duration-75
              ${index === selectedIndex ? 'bg-orion-gold/[0.04]' : ''}
              hover:bg-orion-gold/[0.04]
            `}
            onClick={() => selectItem(index)}
            onMouseEnter={() => setSelectedIndex(index)}
          >
            <span
              className={`
                text-[10px] font-medium uppercase tracking-wider
                px-1.5 py-0.5 shrink-0
                ${badge.bg} ${badge.text}
              `}
            >
              {badge.label}
            </span>
            <span className="text-sm text-orion-fg truncate">{item.name}</span>
          </button>
        )
      })}
    </div>
  )
})

WikiLinkAutocomplete.displayName = 'WikiLinkAutocomplete'
