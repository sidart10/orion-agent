'use client'

import { useState, useRef, useEffect, useCallback } from 'react'
import { copyToClipboard } from '@/lib/utils/clipboard'

export type CopyState = 'idle' | 'copied' | 'error'

/**
 * Reusable hook for copy-to-clipboard with auto-reset.
 * Reusable copy-to-clipboard with auto-reset timer.
 */
export function useCopyState(resetMs = 2000) {
  const [state, setState] = useState<CopyState>('idle')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Clean up timer on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const copy = useCallback(async (text: string) => {
    // Clear any existing timer (rapid re-copy)
    if (timerRef.current) clearTimeout(timerRef.current)

    try {
      await copyToClipboard(text)
      setState('copied')
      timerRef.current = setTimeout(() => {
        setState('idle')
      }, resetMs)
    } catch {
      setState('error')
    }
  }, [resetMs])

  return { state, copy }
}
