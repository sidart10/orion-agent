/**
 * InlineTerminalOutput
 *
 * Renders an inline xterm.js terminal connected to a running PTY.
 * Replaces the old ansi-to-react renderer — now supports full keyboard
 * input (passwords, prompts, interactive commands).
 *
 * Design: Dark terminal bg (#0D0D0D) with gold left accent, no heavy borders.
 */

'use client'

import { useInlineTerminal } from '@/hooks/useInlineTerminal'

interface InlineTerminalOutputProps {
  /** The PTY ID to connect to */
  ptyId: number | null
  /** Whether the command is still running */
  isRunning: boolean
  /** Called when the PTY process exits */
  onExit?: (exitCode: number) => void
}

export function InlineTerminalOutput({ ptyId, isRunning, onExit }: InlineTerminalOutputProps) {
  const { containerRef, isReady } = useInlineTerminal({ ptyId, onExit })

  return (
    <div className="border-l-2 border-l-orion-gold/30">
      <div
        ref={containerRef}
        className="bg-[#0D0D0D] min-h-[120px] max-h-[300px] py-1 pl-2"
      />
      {!isReady && isRunning && (
        <div className="flex items-center gap-2 px-3 py-1 bg-[#0D0D0D] text-orion-gold/40 text-xs">
          <span className="animate-pulse text-[10px]">*</span>
          <span>Connecting...</span>
        </div>
      )}
    </div>
  )
}
