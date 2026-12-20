/**
 * LinkInput Component
 * Inline URL input bar that replaces window.prompt() for link insertion.
 * Renders below the editor toolbar when adding a link.
 */

'use client'

import { useRef, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'

interface LinkInputProps {
  defaultValue: string
  onSubmit: (url: string) => void
  onCancel: () => void
}

export function LinkInput({ defaultValue, onSubmit, onCancel }: LinkInputProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [url, setUrl] = useState(defaultValue)

  useEffect(() => {
    // Auto-focus and select the URL text on mount
    const input = inputRef.current
    if (input) {
      input.focus()
      input.select()
    }
  }, [])

  const isValid = url.trim() !== '' && url.trim() !== 'https://'

  const handleSubmit = () => {
    if (isValid) {
      onSubmit(url.trim())
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleSubmit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      onCancel()
    }
  }

  return (
    <div className="flex items-center gap-2 px-4 py-2 border-b border-orion-border bg-orion-bg">
      <input
        ref={inputRef}
        type="url"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="https://example.com"
        className="flex-1 px-2 py-1 text-sm bg-orion-bg-tertiary text-orion-fg border border-orion-border outline-none focus:border-orion-gold"
      />
      <Button variant="default" size="sm" onClick={handleSubmit} disabled={!isValid}>
        Apply
      </Button>
      <Button variant="tertiary" size="sm" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  )
}
