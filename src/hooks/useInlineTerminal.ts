/**
 * useInlineTerminal Hook
 *
 * Lightweight xterm.js instance for inline code execution.
 * Unlike useTerminal (which spawns its own PTY), this hook connects
 * to an existing PTY ID from the inline executor.
 *
 * Provides full keyboard input — the user can type passwords,
 * respond to prompts, and interact with the running command.
 *
 * Single consolidated useEffect with cancelled-flag pattern
 * for React 19 Strict Mode safety (matches useTerminal.ts).
 */

'use client'

import { useEffect, useRef, useCallback, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { orionTerminalTheme } from '@/lib/terminal/theme'
import { writePty, resizePty, onPtyData, onPtyExit } from '@/lib/terminal/pty-bridge'
import type { UnlistenFn } from '@tauri-apps/api/event'

interface UseInlineTerminalOptions {
  /** The PTY ID to connect to (from inline-executor) */
  ptyId: number | null
  /** Called when the PTY process exits */
  onExit?: (exitCode: number) => void
}

interface UseInlineTerminalReturn {
  /** Ref callback — attach to the container div */
  containerRef: (el: HTMLDivElement | null) => void
  /** Whether the terminal is attached and ready */
  isReady: boolean
}

export function useInlineTerminal({ ptyId, onExit }: UseInlineTerminalOptions): UseInlineTerminalReturn {
  const [isReady, setIsReady] = useState(false)
  const containerElRef = useRef<HTMLDivElement | null>(null)
  // Stable ref for onExit to avoid effect re-runs
  const onExitRef = useRef(onExit)
  onExitRef.current = onExit

  const containerRef = useCallback((el: HTMLDivElement | null) => {
    containerElRef.current = el
  }, [])

  // Single consolidated effect: create xterm → connect to PTY → cleanup everything
  // Follows the same cancelled-flag pattern as useTerminal.ts for Strict Mode safety
  useEffect(() => {
    const el = containerElRef.current
    if (!el || ptyId === null) return

    let cancelled = false
    let term: Terminal | null = null
    let fitAddon: FitAddon | null = null
    let observer: ResizeObserver | null = null
    let unlistenData: UnlistenFn | null = null
    let unlistenExit: UnlistenFn | null = null
    let inputDisposable: { dispose: () => void } | null = null
    let resizeDisposable: { dispose: () => void } | null = null

    const setup = async () => {
      // 1. Create xterm instance
      term = new Terminal({
        theme: orionTerminalTheme,
        fontSize: 12,
        fontFamily: "'JetBrains Mono', 'SF Mono', Menlo, monospace",
        cursorBlink: true,
        scrollback: 1_000,
        convertEol: true,
        rows: 12,
      })

      fitAddon = new FitAddon()
      term.loadAddon(fitAddon)
      term.open(el)
      fitAddon.fit()

      if (cancelled) { term.dispose(); return }

      // 2. Observe container for resize
      observer = new ResizeObserver(() => { fitAddon?.fit() })
      observer.observe(el)

      // 3. Wire PTY data → terminal
      unlistenData = await onPtyData((payload) => {
        if (payload.id === ptyId) {
          term?.write(payload.data)
        }
      })
      if (cancelled) { unlistenData(); term.dispose(); observer.disconnect(); return }

      // 4. Wire PTY exit
      unlistenExit = await onPtyExit((payload) => {
        if (payload.id === ptyId) {
          onExitRef.current?.(payload.exitCode)
        }
      })
      if (cancelled) { unlistenData(); unlistenExit(); term.dispose(); observer.disconnect(); return }

      // 5. Wire terminal input → PTY
      inputDisposable = term.onData((data) => {
        writePty(ptyId, data).catch(() => {}) // PTY may have exited
      })

      // 6. Wire terminal resize → PTY
      resizeDisposable = term.onResize(({ cols, rows }) => {
        resizePty(ptyId, cols, rows).catch(() => {})
      })

      // 7. Initial resize sync + focus
      fitAddon.fit()
      const { cols, rows } = term
      resizePty(ptyId, cols, rows).catch(() => {})
      term.focus()

      if (!cancelled) {
        setIsReady(true)
      }
    }

    setup()

    return () => {
      cancelled = true
      unlistenData?.()
      unlistenExit?.()
      inputDisposable?.dispose()
      resizeDisposable?.dispose()
      observer?.disconnect()
      term?.dispose()
      setIsReady(false)
    }
  }, [ptyId])

  return { containerRef, isReady }
}
