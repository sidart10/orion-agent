/**
 * useTerminal Hook
 *
 * Manages the xterm.js terminal lifecycle and PTY connection.
 *
 * IMPORTANT: React 19 Strict Mode causes effects to run twice.
 * The `cancelled` flag pattern prevents orphaned PTY processes
 * by checking cancellation at every async boundary.
 */

'use client'

import { useEffect, useRef, useCallback, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import '@xterm/xterm/css/xterm.css'
import { orionTerminalTheme } from '@/lib/terminal/theme'
import { getDefaultShell } from '@/lib/terminal/shell'
import {
  spawnPty,
  writePty,
  resizePty,
  killPty,
  onPtyData,
  onPtyExit,
} from '@/lib/terminal/pty-bridge'
import type { UnlistenFn } from '@tauri-apps/api/event'

interface UseTerminalOptions {
  cwd?: string
}

interface UseTerminalReturn {
  containerRef: (el: HTMLDivElement | null) => void
  isReady: boolean
  isExited: boolean
  exitCode: number | null
  ptyId: number | null
}

export function useTerminal(options: UseTerminalOptions = {}): UseTerminalReturn {
  const [isReady, setIsReady] = useState(false)
  const [isExited, setIsExited] = useState(false)
  const [exitCode, setExitCode] = useState<number | null>(null)

  const termRef = useRef<Terminal | null>(null)
  const fitAddonRef = useRef<FitAddon | null>(null)
  const ptyIdRef = useRef<number | null>(null)
  const containerElRef = useRef<HTMLDivElement | null>(null)
  const resizeObserverRef = useRef<ResizeObserver | null>(null)
  const unlistenDataRef = useRef<UnlistenFn | null>(null)
  const unlistenExitRef = useRef<UnlistenFn | null>(null)

  const containerRef = useCallback((el: HTMLDivElement | null) => {
    containerElRef.current = el
  }, [])

  useEffect(() => {
    const el = containerElRef.current
    if (!el) return

    let cancelled = false

    const setup = async () => {
      // 1. Create terminal instance
      const term = new Terminal({
        theme: orionTerminalTheme,
        fontSize: 13,
        fontFamily: "'JetBrains Mono', 'SF Mono', Menlo, monospace",
        cursorBlink: true,
        scrollback: 10_000,
        convertEol: true,
      })

      const fitAddon = new FitAddon()
      term.loadAddon(fitAddon)

      // 2. Open terminal in container
      term.open(el)
      fitAddon.fit()

      // 3. Try WebGL renderer (falls back to DOM canvas in xterm v6)
      try {
        const webglAddon = new WebglAddon()
        webglAddon.onContextLoss(() => {
          webglAddon.dispose()
        })
        term.loadAddon(webglAddon)
      } catch {
        // WebGL unavailable -- xterm v6 uses DOM renderer automatically
      }

      if (cancelled) {
        term.dispose()
        return
      }

      // 4. Get shell and spawn PTY
      const { shell, args } = getDefaultShell()
      const cwd =
        options.cwd ||
        (typeof process !== 'undefined' ? process.env.HOME : undefined) ||
        '/'
      const { cols, rows } = term

      const id = await spawnPty(shell, args, cwd, cols, rows)
      if (cancelled) {
        await killPty(id)
        term.dispose()
        return
      }

      // 5. Wire Tauri event listeners
      const unlistenData = await onPtyData((payload) => {
        if (payload.id === id) term.write(payload.data)
      })

      const unlistenExit = await onPtyExit((payload) => {
        if (payload.id === id) {
          setIsExited(true)
          setExitCode(payload.exitCode)
        }
      })

      if (cancelled) {
        unlistenData()
        unlistenExit()
        await killPty(id)
        term.dispose()
        return
      }

      // 6. Wire input and resize
      term.onData((data) => {
        writePty(id, data)
      })
      term.onResize(({ cols: c, rows: r }) => {
        resizePty(id, c, r)
      })

      // 7. Observe container for resize (triggers fitAddon.fit())
      const observer = new ResizeObserver(() => {
        fitAddon.fit()
      })
      observer.observe(el)

      // Save refs for cleanup
      termRef.current = term
      fitAddonRef.current = fitAddon
      ptyIdRef.current = id
      resizeObserverRef.current = observer
      unlistenDataRef.current = unlistenData
      unlistenExitRef.current = unlistenExit

      setIsReady(true)
    }

    setup()

    return () => {
      cancelled = true
      unlistenDataRef.current?.()
      unlistenExitRef.current?.()
      resizeObserverRef.current?.disconnect()
      if (ptyIdRef.current !== null) killPty(ptyIdRef.current)
      termRef.current?.dispose()

      // Reset refs
      termRef.current = null
      fitAddonRef.current = null
      ptyIdRef.current = null
      resizeObserverRef.current = null
      unlistenDataRef.current = null
      unlistenExitRef.current = null
    }
  }, [])

  return {
    containerRef,
    isReady,
    isExited,
    exitCode,
    ptyId: ptyIdRef.current,
  }
}
