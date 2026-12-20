/**
 * InlineSessionRename
 * Replaces session title text with an input field for inline editing.
 * Saves on Enter or blur, cancels on Escape.
 */
'use client'

import { useState, useRef, useEffect } from 'react'
import { cn } from '@/lib/utils'

interface Props {
  currentTitle: string
  onSave: (newTitle: string) => void
  onCancel: () => void
  className?: string
}

export function InlineSessionRename({ currentTitle, onSave, onCancel, className }: Props) {
  const [value, setValue] = useState(currentTitle)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const handleSave = () => {
    const trimmed = value.trim()
    if (trimmed && trimmed !== currentTitle) {
      onSave(trimmed)
    } else {
      onCancel()
    }
  }

  return (
    <input
      ref={inputRef}
      type="text"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') handleSave()
        if (e.key === 'Escape') onCancel()
        e.stopPropagation()
      }}
      onBlur={handleSave}
      maxLength={80}
      className={cn(
        'bg-transparent border-b border-orion-gold text-orion-fg outline-hidden',
        'text-sm font-medium',
        className,
      )}
    />
  )
}
