/**
 * SlashCommandMenu — Floating popup for '/' slash commands
 *
 * Renders a filterable list of block insertion commands.
 * Uses Orion design tokens, sharp corners, keyboard navigation.
 */

'use client'

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { Editor } from '@tiptap/core'

export interface SlashCommandItem {
  title: string
  description: string
  icon: string
  action: (editor: Editor) => void
}

export interface SlashCommandMenuProps {
  items: SlashCommandItem[]
  command: (item: SlashCommandItem) => void
}

export interface SlashCommandMenuRef {
  onKeyDown: (props: { event: KeyboardEvent }) => boolean
}

export const SlashCommandMenu = forwardRef<SlashCommandMenuRef, SlashCommandMenuProps>(
  ({ items, command }, ref) => {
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
      return null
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
        {items.map((item, index) => (
          <button
            key={item.title}
            type="button"
            className={`
              w-full text-left px-3 py-2 flex items-start gap-3
              transition-colors duration-75
              ${index === selectedIndex ? 'bg-orion-gold/[0.04]' : ''}
              hover:bg-orion-gold/[0.04]
            `}
            onClick={() => selectItem(index)}
            onMouseEnter={() => setSelectedIndex(index)}
          >
            <span className="text-base mt-0.5 text-orion-fg-muted w-5 text-center shrink-0">
              {item.icon}
            </span>
            <div className="min-w-0">
              <div className="text-sm font-medium text-orion-fg">{item.title}</div>
              <div className="text-xs text-orion-fg-muted truncate">{item.description}</div>
            </div>
          </button>
        ))}
      </div>
    )
  }
)

SlashCommandMenu.displayName = 'SlashCommandMenu'
