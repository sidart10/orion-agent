/**
 * pendingPromptStore Tests
 *
 * Tests the cross-page prompt injection store used by the chat-driven
 * automation UX. AutomationsSection sets a pending prompt, navigates to
 * the chat page, and ChatColumn consumes it.
 *
 * @see src/stores/pendingPromptStore.ts
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { usePendingPromptStore } from '@/stores/pendingPromptStore'

describe('pendingPromptStore', () => {
  beforeEach(() => {
    // Reset store to initial state between tests
    usePendingPromptStore.setState({ pending: null })
  })

  it('initial state has pending = null', () => {
    const { pending } = usePendingPromptStore.getState()
    expect(pending).toBeNull()
  })

  it('setPending stores a prompt', () => {
    usePendingPromptStore.getState().setPending({
      message: 'Create a daily standup reminder',
    })

    const { pending } = usePendingPromptStore.getState()
    expect(pending).toEqual({
      message: 'Create a daily standup reminder',
    })
  })

  it('consume returns the pending prompt and clears it', () => {
    usePendingPromptStore.getState().setPending({
      message: 'Schedule a weekly report',
    })

    const consumed = usePendingPromptStore.getState().consume()
    expect(consumed).toEqual({
      message: 'Schedule a weekly report',
    })

    // Store should be cleared after consume
    const { pending } = usePendingPromptStore.getState()
    expect(pending).toBeNull()
  })

  it('consume returns null when no prompt is pending', () => {
    const consumed = usePendingPromptStore.getState().consume()
    expect(consumed).toBeNull()
  })

  it('consume is idempotent — second call returns null', () => {
    usePendingPromptStore.getState().setPending({
      message: 'One-time prompt',
    })

    const first = usePendingPromptStore.getState().consume()
    expect(first).toEqual({ message: 'One-time prompt' })

    const second = usePendingPromptStore.getState().consume()
    expect(second).toBeNull()
  })

  it('setPending with automationContext stores full context', () => {
    const prompt = {
      message: 'Edit this automation to run at 9am instead of 8am',
      automationContext: {
        jobId: 'cron_abc123',
        name: 'Daily Standup',
        config: JSON.stringify({
          id: 'cron_abc123',
          schedule: '0 8 * * *',
          prompt: 'Remind me about standup',
        }),
      },
    }

    usePendingPromptStore.getState().setPending(prompt)

    const { pending } = usePendingPromptStore.getState()
    expect(pending).toEqual(prompt)
    expect(pending?.automationContext?.jobId).toBe('cron_abc123')
    expect(pending?.automationContext?.name).toBe('Daily Standup')
    expect(JSON.parse(pending!.automationContext!.config)).toHaveProperty('schedule', '0 8 * * *')
  })

  it('setPending overwrites a previously set prompt', () => {
    usePendingPromptStore.getState().setPending({ message: 'first' })
    usePendingPromptStore.getState().setPending({ message: 'second' })

    const { pending } = usePendingPromptStore.getState()
    expect(pending?.message).toBe('second')
  })

  it('consume does not set pending to null when already null', () => {
    // Spy on setState to ensure no unnecessary state updates
    const setStateSpy = vi.spyOn(usePendingPromptStore, 'setState')

    usePendingPromptStore.getState().consume()

    // The internal set() should NOT be called when pending is already null
    // (the guard `if (current)` prevents it)
    expect(setStateSpy).not.toHaveBeenCalled()
    setStateSpy.mockRestore()
  })
})
