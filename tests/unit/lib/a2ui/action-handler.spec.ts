/**
 * Tests for handleQuestionAction — converts A2UI UserAction events to AskUserQuestion callbacks.
 *
 * Follows TDD: these tests are written BEFORE the implementation.
 */
import { describe, it, expect, vi } from 'vitest'
import { handleQuestionAction } from '@/lib/a2ui/action-handler'
import type { ActionCallbacks } from '@/lib/a2ui/action-handler'
import type { UserAction } from '@a2ui-runtime/core/types'

// ─── Helper ─────────────────────────────────────────────────

function makeCallbacks(overrides: Partial<ActionCallbacks> = {}): ActionCallbacks {
  return {
    onConfirm: vi.fn(),
    onSkip: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
  }
}

// ─── Tests ──────────────────────────────────────────────────

describe('handleQuestionAction', () => {
  describe('confirm action', () => {
    it('calls onConfirm with selections array from action context', () => {
      const callbacks = makeCallbacks()
      const action: UserAction = {
        name: 'confirm',
        context: { selections: ['react', 'vue'] },
      }
      handleQuestionAction(action, callbacks)
      expect(callbacks.onConfirm).toHaveBeenCalledWith(['react', 'vue'], undefined)
    })

    it('calls onConfirm with customValue when present in context', () => {
      const callbacks = makeCallbacks()
      const action: UserAction = {
        name: 'confirm',
        context: { selections: ['react'], customValue: 'Angular' },
      }
      handleQuestionAction(action, callbacks)
      expect(callbacks.onConfirm).toHaveBeenCalledWith(['react'], 'Angular')
    })

    it('calls onConfirm with empty array when selections is missing from context', () => {
      const callbacks = makeCallbacks()
      const action: UserAction = {
        name: 'confirm',
        context: {},
      }
      handleQuestionAction(action, callbacks)
      expect(callbacks.onConfirm).toHaveBeenCalledWith([], undefined)
    })

    it('calls onConfirm with empty array when context is undefined', () => {
      const callbacks = makeCallbacks()
      const action: UserAction = {
        name: 'confirm',
      }
      handleQuestionAction(action, callbacks)
      expect(callbacks.onConfirm).toHaveBeenCalledWith([], undefined)
    })

    it('converts empty string customValue to undefined', () => {
      const callbacks = makeCallbacks()
      const action: UserAction = {
        name: 'confirm',
        context: { selections: [], customValue: '' },
      }
      handleQuestionAction(action, callbacks)
      expect(callbacks.onConfirm).toHaveBeenCalledWith([], undefined)
    })
  })

  describe('skip action', () => {
    it('calls onSkip', () => {
      const callbacks = makeCallbacks()
      const action: UserAction = { name: 'skip' }
      handleQuestionAction(action, callbacks)
      expect(callbacks.onSkip).toHaveBeenCalledOnce()
    })

    it('does not call onConfirm', () => {
      const callbacks = makeCallbacks()
      const action: UserAction = { name: 'skip' }
      handleQuestionAction(action, callbacks)
      expect(callbacks.onConfirm).not.toHaveBeenCalled()
    })
  })

  describe('back action', () => {
    it('calls onBack when callback is provided', () => {
      const callbacks = makeCallbacks()
      const action: UserAction = { name: 'back' }
      handleQuestionAction(action, callbacks)
      expect(callbacks.onBack).toHaveBeenCalledOnce()
    })

    it('does not throw when onBack is undefined', () => {
      const callbacks = makeCallbacks({ onBack: undefined })
      const action: UserAction = { name: 'back' }
      expect(() => handleQuestionAction(action, callbacks)).not.toThrow()
    })
  })

  describe('unknown actions', () => {
    it('silently ignores unknown action names', () => {
      const callbacks = makeCallbacks()
      const action: UserAction = { name: 'unknown-action' }
      expect(() => handleQuestionAction(action, callbacks)).not.toThrow()
      expect(callbacks.onConfirm).not.toHaveBeenCalled()
      expect(callbacks.onSkip).not.toHaveBeenCalled()
      expect(callbacks.onBack).not.toHaveBeenCalled()
    })

    it('silently ignores empty action name', () => {
      const callbacks = makeCallbacks()
      const action: UserAction = { name: '' }
      expect(() => handleQuestionAction(action, callbacks)).not.toThrow()
    })
  })
})
