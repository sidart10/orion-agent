/**
 * useCopyState Hook Tests
 * TDD: Copy-to-clipboard state management
 *
 * Test IDs: COPYSTATE-UNIT-001 through COPYSTATE-UNIT-007
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useCopyState } from '@/hooks/useCopyState'

vi.mock('@/lib/utils/clipboard', () => ({
  copyToClipboard: vi.fn(),
}))

describe('useCopyState Hook', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('COPYSTATE-UNIT-001: initial state is idle', () => {
    const { result } = renderHook(() => useCopyState())
    expect(result.current.state).toBe('idle')
  })

  it('COPYSTATE-UNIT-002: state changes to copied after successful copy', async () => {
    const { copyToClipboard } = await import('@/lib/utils/clipboard')
    vi.mocked(copyToClipboard).mockResolvedValue(undefined)

    const { result } = renderHook(() => useCopyState())

    await act(async () => {
      await result.current.copy('hello world')
    })

    expect(result.current.state).toBe('copied')
    expect(copyToClipboard).toHaveBeenCalledWith('hello world')
  })

  it('COPYSTATE-UNIT-003: state resets to idle after 2s', async () => {
    const { copyToClipboard } = await import('@/lib/utils/clipboard')
    vi.mocked(copyToClipboard).mockResolvedValue(undefined)

    const { result } = renderHook(() => useCopyState())

    await act(async () => {
      await result.current.copy('hello')
    })
    expect(result.current.state).toBe('copied')

    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(result.current.state).toBe('idle')
  })

  it('COPYSTATE-UNIT-004: state changes to error on clipboard failure', async () => {
    const { copyToClipboard } = await import('@/lib/utils/clipboard')
    vi.mocked(copyToClipboard).mockRejectedValue(new Error('Clipboard denied'))

    const { result } = renderHook(() => useCopyState())

    await act(async () => {
      await result.current.copy('will fail')
    })

    expect(result.current.state).toBe('error')
  })

  it('COPYSTATE-UNIT-005: timer is cleared on unmount (no act warnings)', async () => {
    const { copyToClipboard } = await import('@/lib/utils/clipboard')
    vi.mocked(copyToClipboard).mockResolvedValue(undefined)

    const { result, unmount } = renderHook(() => useCopyState())

    await act(async () => {
      await result.current.copy('hello')
    })

    // Unmount before timer fires — should not produce warnings
    unmount()

    // Advancing timers should not throw
    act(() => {
      vi.advanceTimersByTime(2000)
    })
  })

  it('COPYSTATE-UNIT-006: rapid re-copy resets the timer', async () => {
    const { copyToClipboard } = await import('@/lib/utils/clipboard')
    vi.mocked(copyToClipboard).mockResolvedValue(undefined)

    const { result } = renderHook(() => useCopyState())

    // First copy
    await act(async () => {
      await result.current.copy('first')
    })
    expect(result.current.state).toBe('copied')

    // Advance 1.5s (timer hasn't fired yet)
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(result.current.state).toBe('copied')

    // Second copy — should reset the 2s timer
    await act(async () => {
      await result.current.copy('second')
    })
    expect(result.current.state).toBe('copied')

    // Advance 1.5s from second copy — still copied (timer was reset)
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(result.current.state).toBe('copied')

    // Advance remaining 0.5s — now resets
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(result.current.state).toBe('idle')
  })

  it('COPYSTATE-UNIT-007: successful copy after error transitions back to copied', async () => {
    const { copyToClipboard } = await import('@/lib/utils/clipboard')

    // First: fail
    vi.mocked(copyToClipboard).mockRejectedValueOnce(new Error('Clipboard denied'))
    const { result } = renderHook(() => useCopyState())

    await act(async () => {
      await result.current.copy('will fail')
    })
    expect(result.current.state).toBe('error')

    // Second: succeed — should recover to 'copied'
    vi.mocked(copyToClipboard).mockResolvedValueOnce(undefined)

    await act(async () => {
      await result.current.copy('will succeed')
    })
    expect(result.current.state).toBe('copied')

    // Timer fires — back to idle
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(result.current.state).toBe('idle')
  })
})
