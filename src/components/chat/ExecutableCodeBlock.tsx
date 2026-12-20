/**
 * ExecutableCodeBlock
 *
 * Replaces standard code block rendering for short bash/sh/zsh code blocks
 * in assistant messages. Shows a Run button that executes the command inline
 * via the Rust PTY bridge, with a real xterm.js terminal for output + input.
 *
 * Users can type passwords, respond to prompts, and interact with commands.
 *
 * Design rules:
 *   - No rounded-* classes (global border-radius: 0)
 *   - Orion design tokens for status colors
 *   - Gold left accent line (border-l-2 border-l-orion-gold/30)
 *   - Text labels for buttons, no Unicode symbols
 *   - Terminal-specific literal colors (#0D0D0D) are acceptable
 */

'use client'

import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { InlineTerminalOutput } from './InlineTerminalOutput'
import { executeInline, isDangerousCommand, type InlineExecution } from '@/lib/terminal/inline-executor'
import { useLayoutStore } from '@/stores/layoutStore'
import { useProjectStore } from '@/stores/projectStore'
import { getOrionRoot, isPathServiceReady } from '@/lib/path-service'

interface ExecutableCodeBlockProps {
  /** The code content from the fenced block */
  code: string
  /** The language identifier (bash, sh, shell, zsh) */
  language: string
}

export function ExecutableCodeBlock({ code, language }: ExecutableCodeBlockProps) {
  const [status, setStatus] = useState<'idle' | 'confirming' | 'running' | 'done'>('idle')
  const [exitCode, setExitCode] = useState<number | null>(null)
  const [ptyId, setPtyId] = useState<number | null>(null)
  const executionRef = useRef<InlineExecution | null>(null)
  const openTerminal = useLayoutStore(s => s.openTerminal)

  // Resolve cwd: active project path → vault root → undefined ($HOME fallback in PTY)
  const currentProjectId = useProjectStore(s => s.currentProjectId)
  const allProjects = useProjectStore(s => s.allProjects)
  const executionCwd = useMemo(() => {
    if (currentProjectId) {
      const proj = allProjects.find(p => p.id === currentProjectId)
      if (proj?.path) return proj.path
    }
    try {
      if (isPathServiceReady()) return getOrionRoot()
    } catch {
      // Path service not ready
    }
    return undefined
  }, [currentProjectId, allProjects])

  const runCommand = useCallback(() => {
    const trimmed = code.trim()
    setStatus('running')
    setExitCode(null)
    setPtyId(null)

    const exec = executeInline(trimmed, executionCwd)
    executionRef.current = exec

    // Wait for PTY to spawn, then connect xterm to it
    exec.ptyIdReady.then((id) => {
      // Guard: component may have unmounted or a new run started
      if (executionRef.current === exec) {
        setPtyId(id)
      }
    })
  }, [code, executionCwd])

  // Cleanup: kill orphaned PTY on unmount
  useEffect(() => {
    return () => {
      executionRef.current?.kill()
      executionRef.current = null
    }
  }, [])

  const handleRun = useCallback(() => {
    const trimmed = code.trim()

    // Dangerous command confirmation gate
    if (status === 'idle' && isDangerousCommand(trimmed)) {
      setStatus('confirming')
      return
    }

    runCommand()
  }, [code, status, runCommand])

  const handleCancel = useCallback(() => {
    executionRef.current?.kill()
    setStatus('done')
    setExitCode(-1)
    executionRef.current = null
  }, [])

  const handleConfirm = useCallback(() => {
    runCommand()
  }, [runCommand])

  const handleDismissConfirm = useCallback(() => {
    setStatus('idle')
  }, [])

  const handleRerun = useCallback(() => {
    // Re-run goes through handleRun to re-check dangerous command confirmation
    setStatus('idle')
    // Defer to next tick so status update takes effect before handleRun checks it
    queueMicrotask(() => handleRun())
  }, [handleRun])

  const handlePtyExit = useCallback((code: number) => {
    setExitCode(code)
    setStatus('done')
    executionRef.current = null
  }, [])

  return (
    <div className="my-3 overflow-hidden">
      {/* Command line */}
      <div className="flex items-center justify-between px-3 py-2 bg-[#0D0D0D] border-l-2 border-l-orion-gold/30">
        <code className="text-xs text-orion-fg font-mono truncate">
          <span className="text-orion-fg-muted select-none mr-1">$</span>
          {code.trim()}
        </code>

        <div className="flex items-center gap-2 ml-3 shrink-0">
          {status === 'idle' && (
            <button
              onClick={handleRun}
              className="text-xs text-orion-gold hover:text-orion-gold/80 transition-colors font-medium"
            >
              Run
            </button>
          )}

          {status === 'confirming' && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-orion-warning font-medium">Confirm:</span>
              <button
                onClick={handleConfirm}
                className="text-xs text-orion-error hover:text-orion-error/80 transition-colors font-medium"
              >
                Run
              </button>
              <button
                onClick={handleDismissConfirm}
                className="text-xs text-orion-fg-muted hover:text-orion-fg transition-colors"
              >
                Cancel
              </button>
            </div>
          )}

          {status === 'running' && (
            <button
              onClick={handleCancel}
              className="text-xs text-orion-error hover:text-orion-error/80 transition-colors font-medium"
            >
              Stop
            </button>
          )}

          {status === 'done' && (
            <div className="flex items-center gap-2">
              <span className={`text-xs font-medium ${exitCode === 0 ? 'text-orion-success' : 'text-orion-error'}`}>
                {exitCode === 0 ? 'Done' : `Exit ${exitCode}`}
              </span>
              <button
                onClick={handleRerun}
                className="text-xs text-orion-fg-muted hover:text-orion-fg transition-colors"
              >
                Re-run
              </button>
              <button
                onClick={openTerminal}
                className="text-xs text-orion-fg-muted hover:text-orion-fg transition-colors"
              >
                Terminal
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Inline xterm.js terminal */}
      {(status === 'running' || status === 'done') && (
        <InlineTerminalOutput
          ptyId={ptyId}
          isRunning={status === 'running'}
          onExit={handlePtyExit}
        />
      )}
    </div>
  )
}
