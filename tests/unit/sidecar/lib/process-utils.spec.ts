/**
 * Process Utils Tests
 * Cross-platform process signal handling.
 *
 * Tests for `src-tauri/sidecar/lib/process-utils.mjs`
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'

describe('process-utils', () => {
  let gracefulKill: typeof import('../../../../src-tauri/sidecar/lib/process-utils.mjs').gracefulKill
  let onShutdown: typeof import('../../../../src-tauri/sidecar/lib/process-utils.mjs').onShutdown

  beforeEach(async () => {
    vi.clearAllMocks()
    const mod = await import('../../../../src-tauri/sidecar/lib/process-utils.mjs')
    gracefulKill = mod.gracefulKill
    onShutdown = mod.onShutdown
  })

  // ──────────────────────────────────────────────
  // gracefulKill
  // ──────────────────────────────────────────────

  describe('gracefulKill', () => {
    test('does nothing when child is null', () => {
      expect(() => gracefulKill(null as any)).not.toThrow()
    })

    test('does nothing when child is undefined', () => {
      expect(() => gracefulKill(undefined as any)).not.toThrow()
    })

    test('does nothing when child is already killed', () => {
      const child = { killed: true, kill: vi.fn() } as any
      gracefulKill(child)
      expect(child.kill).not.toHaveBeenCalled()
    })

    test('calls kill with SIGTERM on non-Windows', () => {
      // process.platform is 'darwin' in test env (macOS)
      const child = { killed: false, kill: vi.fn() } as any
      gracefulKill(child)
      if (process.platform !== 'win32') {
        expect(child.kill).toHaveBeenCalledWith('SIGTERM')
      }
    })

    test('force kills with SIGKILL after timeout when child still running', async () => {
      vi.useFakeTimers()
      const child = {
        killed: false,
        exitCode: null,
        kill: vi.fn(),
      } as any

      gracefulKill(child, { forceDelayMs: 100 })

      // First call should be SIGTERM (on non-Windows)
      if (process.platform !== 'win32') {
        expect(child.kill).toHaveBeenCalledWith('SIGTERM')
      }

      // Advance past the force timeout
      vi.advanceTimersByTime(150)

      // Second call should be SIGKILL
      expect(child.kill).toHaveBeenCalledWith('SIGKILL')

      vi.useRealTimers()
    })

    test('does not throw when kill fails (child already dead)', () => {
      const child = {
        killed: false,
        kill: vi.fn().mockImplementation(() => {
          throw new Error('kill ESRCH')
        }),
      } as any
      expect(() => gracefulKill(child)).not.toThrow()
    })
  })

  // ──────────────────────────────────────────────
  // onShutdown
  // ──────────────────────────────────────────────

  describe('onShutdown', () => {
    const listeners: Array<{ event: string; handler: Function }> = []
    let originalOn: typeof process.on

    beforeEach(() => {
      listeners.length = 0
      originalOn = process.on
      process.on = vi.fn().mockImplementation((event: string, handler: Function) => {
        listeners.push({ event, handler })
        return process
      }) as any
    })

    afterEach(() => {
      process.on = originalOn
    })

    test('registers SIGTERM handler', () => {
      const handler = vi.fn()
      onShutdown(handler)
      const sigterm = listeners.find(l => l.event === 'SIGTERM')
      expect(sigterm).toBeDefined()
      expect(sigterm!.handler).toBe(handler)
    })

    test('registers SIGINT handler', () => {
      const handler = vi.fn()
      onShutdown(handler)
      const sigint = listeners.find(l => l.event === 'SIGINT')
      expect(sigint).toBeDefined()
      expect(sigint!.handler).toBe(handler)
    })
  })
})
