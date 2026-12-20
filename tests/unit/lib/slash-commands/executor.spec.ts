/**
 * Slash Command Executor Tests
 * Phase 3: Fix /clear Async Flow
 *
 * TDD Phase: RED - Tests for requiresConfirmation behavior.
 *
 * Tests that /clear no longer fires clearLocalMessages synchronously,
 * and instead returns requiresConfirmation: true to let the streaming
 * machine handle UI reset on SDK completion.
 */

import { describe, it, expect, vi } from 'vitest'
import { executeCommand, executeCommandAsync, type CommandResult } from '@/lib/slash-commands/executor'

// =============================================================================
// /clear Command - requiresConfirmation Tests
// =============================================================================

describe('executeCommand - /clear async flow (Phase 3)', () => {
  // EX-1: /clear should NOT call clearLocalMessages synchronously
  it('EX-1: /clear does not call clearLocalMessages synchronously', () => {
    const clearLocalMessages = vi.fn()
    const result = executeCommand('/clear', { clearLocalMessages })

    // clearLocalMessages must NOT be called -- the UI reset happens on COMPLETE
    expect(clearLocalMessages).not.toHaveBeenCalled()
  })

  // EX-2: /clear should return requiresConfirmation: true
  it('EX-2: /clear returns requiresConfirmation: true', () => {
    const result = executeCommand('/clear', {})

    expect(result.requiresConfirmation).toBe(true)
  })

  // EX-3: /clear should still return passToSdk: true
  it('EX-3: /clear still returns passToSdk: true', () => {
    const result = executeCommand('/clear', {})

    expect(result.passToSdk).toBe(true)
  })

  // EX-4: /clear should still return handled: true
  it('EX-4: /clear still returns handled: true', () => {
    const result = executeCommand('/clear', {})

    expect(result.handled).toBe(true)
  })

  // EX-5: /clear with extra whitespace should behave the same
  it('EX-5: /clear with leading/trailing whitespace', () => {
    const clearLocalMessages = vi.fn()
    const result = executeCommand('  /clear  ', { clearLocalMessages })

    expect(clearLocalMessages).not.toHaveBeenCalled()
    expect(result.requiresConfirmation).toBe(true)
    expect(result.passToSdk).toBe(true)
  })
})

// =============================================================================
// Non-/clear Commands - Unaffected
// =============================================================================

describe('executeCommand - non-/clear commands unaffected (Phase 3)', () => {
  // EX-6: /compact should not have requiresConfirmation
  it('EX-6: /compact does not set requiresConfirmation', () => {
    const result = executeCommand('/compact', {})

    // /compact is not frontend-handled; it goes straight to SDK
    expect(result.requiresConfirmation).toBeUndefined()
  })

  // EX-7: Regular messages should not have requiresConfirmation
  it('EX-7: regular messages do not set requiresConfirmation', () => {
    const result = executeCommand('Hello world', {})

    expect(result.requiresConfirmation).toBeUndefined()
  })
})

// =============================================================================
// CommandResult type - requiresConfirmation field exists
// =============================================================================

describe('CommandResult type (Phase 3)', () => {
  // EX-8: Verify the requiresConfirmation field is part of the interface
  it('EX-8: CommandResult can include requiresConfirmation', () => {
    const result: CommandResult = {
      handled: true,
      passToSdk: true,
      requiresConfirmation: true,
    }

    expect(result.requiresConfirmation).toBe(true)
  })
})

// =============================================================================
// executeCommandAsync - /clear behavior
// =============================================================================

describe('executeCommandAsync - /clear async flow (Phase 3)', () => {
  // EX-9: Async version also returns requiresConfirmation for /clear
  it('EX-9: async /clear returns requiresConfirmation: true', async () => {
    const result = await executeCommandAsync('/clear', {})

    expect(result.requiresConfirmation).toBe(true)
    expect(result.passToSdk).toBe(true)
    expect(result.handled).toBe(true)
  })

  // EX-10: Async version does not call clearLocalMessages for /clear
  it('EX-10: async /clear does not call clearLocalMessages', async () => {
    const clearLocalMessages = vi.fn()
    await executeCommandAsync('/clear', { clearLocalMessages })

    expect(clearLocalMessages).not.toHaveBeenCalled()
  })
})
