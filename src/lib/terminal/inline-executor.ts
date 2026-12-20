/**
 * Inline Command Executor
 *
 * Single-command execution for the ExecutableCodeBlock component.
 * Uses the existing Rust PTY infrastructure (pty.rs) which already handles:
 *   - Sensitive env var stripping (ANTHROPIC_*, LANGFUSE_*, etc.)
 *   - Streaming stdout/stderr via pty:data events
 *   - Process lifecycle via pty:exit events
 *   - Proper cleanup on kill
 *
 * Architecture: Spawns a PTY with `sh -c "<command>"` for one-shot execution.
 * The PTY approach gives real terminal output (ANSI colors, progress bars)
 * without needing shell plugin scope configuration.
 *
 * Race condition fix (2026-03-27): Events are buffered until ptyId is assigned,
 * then replayed. This prevents fast commands from dropping events when pty:data/exit
 * arrive before the spawnPty invoke() resolves.
 */

import { spawnPty, killPty, onPtyExit } from './pty-bridge'
import { getDefaultShell } from './shell'
import type { UnlistenFn } from '@tauri-apps/api/event'

/** Commands that require user confirmation before execution */
const DANGEROUS_PATTERNS = [
  /\brm\s/,
  /\brm$/,
  /\bsudo\b/,
  /\bmv\s+\//,
  /\bchmod\b/,
  /\bchown\b/,
  /\bdd\b/,
  /\bmkfs\b/,
  /\bkill\s+-9/,
  /\bpkill\b/,
  />\s*\//,             // redirect overwriting root paths
]

export function isDangerousCommand(command: string): boolean {
  return DANGEROUS_PATTERNS.some(pattern => pattern.test(command))
}

export interface InlineExecution {
  /** Kill the running process */
  kill: () => void
  /** Promise that resolves with the exit code when the process completes */
  exitCode: Promise<number>
  /** Promise that resolves with the PTY ID once spawn completes */
  ptyIdReady: Promise<number>
}

/**
 * Execute a command inline and stream output.
 *
 * Uses the Rust PTY bridge (pty_spawn → pty:data events → pty:exit event).
 * The PTY merges stdout and stderr into a single stream (standard terminal behavior).
 */
export function executeInline(command: string, cwd?: string): InlineExecution {
  let ptyId: number | null = null
  let killed = false
  let resolved = false

  // Resolve cwd — fall back to home directory
  const effectiveCwd = cwd || (typeof process !== 'undefined' ? process.env.HOME : undefined) || '/tmp'

  let resolvePtyId: (id: number) => void
  const ptyIdReady = new Promise<number>((resolve) => { resolvePtyId = resolve })

  const exitPromise = new Promise<number>((resolve) => {
    let unlistenExit: UnlistenFn | null = null
    let pendingExit: { id: number; exitCode: number } | null = null

    const doResolve = (code: number) => {
      if (resolved) return // Double-resolve protection
      resolved = true
      unlistenExit?.()
      resolve(code)
    }

    const setup = async () => {
      try {
        // Register exit listener BEFORE spawn to catch fast-exiting commands.
        // Data events are NOT listened here — useInlineTerminal handles them via xterm.js.
        unlistenExit = await onPtyExit((payload) => {
          if (ptyId !== null) {
            if (payload.id === ptyId) {
              doResolve(payload.exitCode)
            }
          } else {
            // Buffer — ptyId not yet assigned
            pendingExit = payload
          }
        })

        // Spawn with shell -c for one-shot execution
        const { shell } = getDefaultShell()
        const id = await spawnPty(shell, ['-c', command], effectiveCwd, 120, 24)
        ptyId = id
        resolvePtyId(id)

        // Replay buffered exit if it arrived before ptyId was set
        if (pendingExit && pendingExit.id === id) {
          doResolve(pendingExit.exitCode)
          return
        }

        // If kill() was called before spawn completed, kill immediately
        if (killed) {
          killPty(id).catch(() => {})
          doResolve(-1)
        }
      } catch (err) {
        unlistenExit?.()
        doResolve(1)
      }
    }

    setup()
  })

  return {
    kill: () => {
      killed = true
      if (ptyId !== null) {
        killPty(ptyId).catch(() => {})
      }
    },
    exitCode: exitPromise,
    ptyIdReady,
  }
}
