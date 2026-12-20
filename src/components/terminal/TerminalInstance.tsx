/**
 * TerminalInstance
 *
 * Single terminal tab. Each instance owns its own xterm + PTY.
 * Hidden tabs use `display: none` so the PTY stays alive.
 */

'use client'

import { useTerminal } from '@/hooks/useTerminal'

interface TerminalInstanceProps {
  cwd?: string
  isVisible: boolean
}

export function TerminalInstance({ cwd, isVisible }: TerminalInstanceProps) {
  const { containerRef } = useTerminal({ cwd })

  return (
    <div
      ref={containerRef}
      className="h-full w-full"
      style={{
        display: isVisible ? 'block' : 'none',
        backgroundColor: '#0D0D0D',
      }}
    />
  )
}
