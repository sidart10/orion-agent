'use client'

import { useRef } from 'react'
import { Paperclip } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface FilePickerButtonProps {
  onFilesSelected: (files: File[]) => void
  disabled?: boolean
  multiple?: boolean
  /** Optional text label shown beside icon (editorial style) */
  label?: string
  /** Override button className entirely */
  className?: string
}

const ACCEPTED_TYPES = 'image/jpeg,image/png,image/gif,image/webp,application/pdf'

export function FilePickerButton({
  onFilesSelected,
  disabled,
  multiple,
  label,
  className: buttonClassName,
}: FilePickerButtonProps) {
  const inputRef = useRef<HTMLInputElement>(null)

  const handleClick = () => {
    inputRef.current?.click()
  }

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (files && files.length > 0) {
      onFilesSelected([...files])
    }
    // Reset input so the same file can be re-selected
    e.target.value = ''
  }

  return (
    <>
      <button
        type="button"
        data-testid="file-picker-button"
        onClick={handleClick}
        disabled={disabled}
        className={buttonClassName ?? cn(
          'min-h-[44px] min-w-[44px] flex items-center justify-center',
          'text-orion-fg-muted hover:text-orion-gold',
          'transition-colors duration-state',
          'focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
          disabled && 'cursor-not-allowed opacity-30'
        )}
      >
        <Paperclip className={cn(label ? 'w-3.5 h-3.5' : 'w-5 h-5')} />
        {label && <span>{label}</span>}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPTED_TYPES}
        multiple={multiple || undefined}
        onChange={handleChange}
        style={{ display: 'none' }}
      />
    </>
  )
}
