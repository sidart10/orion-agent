'use client'

/**
 * PairingCodeEntry — 6-character code input for confirming bot pairings.
 *
 * Users receive a code from the bot in Telegram/Discord and enter it here
 * to link their messaging account to this Orion instance.
 */

import { useState, useRef, useCallback, useEffect } from 'react'
import { Button } from '@/components/ui'

// ─── Constants ────────────────────────────────────────────────────

const CODE_LENGTH = 6
const EXPIRY_SECONDS = 5 * 60 // 5 minutes

// ─── Props ────────────────────────────────────────────────────────

interface PairingCodeEntryProps {
  onConfirm: (platform: string, code: string) => void
}

// ─── Component ────────────────────────────────────────────────────

export function PairingCodeEntry({ onConfirm }: PairingCodeEntryProps) {
  const [chars, setChars] = useState<string[]>(Array(CODE_LENGTH).fill(''))
  const [platform, setPlatform] = useState<'telegram' | 'discord'>('telegram')
  const [submitting, setSubmitting] = useState(false)
  const [countdown, setCountdown] = useState(EXPIRY_SECONDS)
  const [active, setActive] = useState(false)
  const inputRefs = useRef<(HTMLInputElement | null)[]>([])

  // Countdown timer (only ticks when user starts typing)
  useEffect(() => {
    if (!active) return

    const interval = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          // Expired — reset
          setChars(Array(CODE_LENGTH).fill(''))
          setActive(false)
          return EXPIRY_SECONDS
        }
        return prev - 1
      })
    }, 1000)

    return () => clearInterval(interval)
  }, [active])

  const code = chars.join('')
  const isFull = code.length === CODE_LENGTH && chars.every((c) => c !== '')

  const formatCountdown = (seconds: number): string => {
    const m = Math.floor(seconds / 60)
    const s = seconds % 60
    return `${m}:${s.toString().padStart(2, '0')}`
  }

  const handleChange = useCallback((index: number, value: string) => {
    // Normalize to uppercase alphanumeric
    const char = value.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(-1)

    setChars((prev) => {
      const next = [...prev]
      next[index] = char
      return next
    })

    if (!active) setActive(true)

    // Auto-advance
    if (char && index < CODE_LENGTH - 1) {
      inputRefs.current[index + 1]?.focus()
    }
  }, [active])

  const handleKeyDown = useCallback((index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !chars[index] && index > 0) {
      inputRefs.current[index - 1]?.focus()
    }
  }, [chars])

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    e.preventDefault()
    const pasted = e.clipboardData.getData('text').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, CODE_LENGTH)
    if (!pasted) return

    const next = Array(CODE_LENGTH).fill('')
    for (let i = 0; i < pasted.length; i++) {
      next[i] = pasted[i]
    }
    setChars(next)
    setActive(true)

    // Focus last filled or the next empty
    const focusIdx = Math.min(pasted.length, CODE_LENGTH - 1)
    inputRefs.current[focusIdx]?.focus()
  }, [])

  const handleConfirm = useCallback(async () => {
    if (!isFull) return
    setSubmitting(true)
    try {
      onConfirm(platform, code)
      // Reset after confirmation
      setChars(Array(CODE_LENGTH).fill(''))
      setActive(false)
      setCountdown(EXPIRY_SECONDS)
    } finally {
      setSubmitting(false)
    }
  }, [isFull, platform, code, onConfirm])

  return (
    <div data-testid="pairing-code-entry">
      {/* Platform selector */}
      <div className="flex items-center gap-4 mb-4">
        <span className="text-xs text-orion-fg-muted">Platform:</span>
        <div className="flex items-center gap-1">
          {(['telegram', 'discord'] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPlatform(p)}
              className={`
                px-3 py-1 text-xs font-medium uppercase tracking-wider transition-colors duration-100
                ${platform === p
                  ? 'bg-orion-gold/20 text-orion-gold'
                  : 'text-orion-fg-muted hover:text-orion-fg hover:bg-orion-gold/[0.04]'
                }
              `}
              data-testid={`platform-select-${p}`}
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      {/* Code input grid */}
      <div className="flex items-center gap-2 mb-3">
        {Array.from({ length: CODE_LENGTH }).map((_, i) => (
          <input
            key={i}
            ref={(el) => { inputRefs.current[i] = el }}
            type="text"
            inputMode="text"
            maxLength={1}
            value={chars[i]}
            onChange={(e) => handleChange(i, e.target.value)}
            onKeyDown={(e) => handleKeyDown(i, e)}
            onPaste={i === 0 ? handlePaste : undefined}
            className="w-10 h-12 text-center text-lg font-semibold
              bg-orion-bg-tertiary text-orion-fg border border-orion-border
              focus:border-orion-gold focus:outline-none
              transition-colors duration-100"
            data-testid={`code-char-${i}`}
          />
        ))}
      </div>

      {/* Countdown + confirm */}
      <div className="flex items-center gap-3">
        <Button
          variant="default"
          size="sm"
          onClick={handleConfirm}
          disabled={!isFull || submitting}
          loading={submitting}
          data-testid="confirm-pairing-btn"
        >
          Confirm Pairing
        </Button>

        {active && (
          <span className="text-[10px] text-orion-fg-subtle tabular-nums">
            Code expires in {formatCountdown(countdown)}
          </span>
        )}
      </div>
    </div>
  )
}
