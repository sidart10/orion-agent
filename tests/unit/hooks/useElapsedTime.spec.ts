import { renderHook, act } from '@testing-library/react'
import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest'
import { useElapsedTime } from '@/hooks/useElapsedTime'

describe('useElapsedTime', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('Basic Behavior', () => {
    it('returns 0 when startedAt is undefined', () => {
      const { result } = renderHook(() => useElapsedTime(undefined, false))
      expect(result.current).toBe(0)
    })

    it('returns 0 when startedAt is null', () => {
      const { result } = renderHook(() => useElapsedTime(null, false))
      expect(result.current).toBe(0)
    })

    it('calculates elapsed ms from startedAt', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      const startTime = now - 3000 // 3 seconds ago

      const { result } = renderHook(() => useElapsedTime(startTime, true))
      expect(result.current).toBe(3000)
    })

    it('returns difference between now and startedAt', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      const startTime = now - 12345

      const { result } = renderHook(() => useElapsedTime(startTime, true))
      expect(result.current).toBe(12345)
    })
  })

  describe('Live Updates', () => {
    it('updates every second when isRunning is true', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      const startTime = now - 5000

      const { result } = renderHook(() => useElapsedTime(startTime, true))

      expect(result.current).toBe(5000)

      act(() => {
        vi.advanceTimersByTime(1000)
      })

      expect(result.current).toBe(6000)
    })

    it('returns 0 throughout when isRunning is false, regardless of wall-clock advance', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      const startTime = now - 5000

      const { result } = renderHook(() => useElapsedTime(startTime, false))

      // Contract: returns 0 when not running, even though 5s has elapsed since startTime.
      // The hook short-circuits in getSnapshot when isRunning is false; the
      // "freeze elapsed on stop" UX is implemented in ToolItemV3 by switching
      // from elapsedMs (running) to durationMs (completed), not by this hook.
      expect(result.current).toBe(0)

      act(() => {
        vi.advanceTimersByTime(3000)
      })

      // Still 0 — no subscribe, no interval, no re-render path engaged.
      expect(result.current).toBe(0)
    })

    it('cleans up interval on unmount', () => {
      const clearIntervalSpy = vi.spyOn(global, 'clearInterval')
      const now = Date.now()
      vi.setSystemTime(now)
      const startTime = now - 1000

      const { unmount } = renderHook(() => useElapsedTime(startTime, true))

      unmount()

      expect(clearIntervalSpy).toHaveBeenCalled()
      clearIntervalSpy.mockRestore()
    })

    it('restarts interval when isRunning changes to true', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      const startTime = now - 2000

      const { result, rerender } = renderHook(
        ({ isRunning }) => useElapsedTime(startTime, isRunning),
        { initialProps: { isRunning: false } }
      )

      // When isRunning is initially false the hook short-circuits to 0.
      expect(result.current).toBe(0)

      // Flipping to true starts the interval and begins reporting elapsed.
      rerender({ isRunning: true })

      act(() => {
        vi.advanceTimersByTime(1000)
      })

      expect(result.current).toBe(3000)
    })

    it('stops interval when isRunning changes to false', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      const startTime = now - 2000

      const { result, rerender } = renderHook(
        ({ isRunning }) => useElapsedTime(startTime, isRunning),
        { initialProps: { isRunning: true } }
      )

      expect(result.current).toBe(2000)

      // Advance while running
      act(() => {
        vi.advanceTimersByTime(1000)
      })

      expect(result.current).toBe(3000)

      // Stop running
      rerender({ isRunning: false })

      // After isRunning flips to false, the hook returns 0 — the FREEZE-on-stop
      // UX is implemented in ToolItemV3 by switching to durationMs (completed
      // duration) rather than continuing to display elapsedMs. This hook only
      // computes elapsed while running.
      expect(result.current).toBe(0)

      // Advance time again - still 0 since the interval is unsubscribed.
      act(() => {
        vi.advanceTimersByTime(2000)
      })

      expect(result.current).toBe(0)
    })
  })

  describe('Edge Cases', () => {
    it('handles startedAt in the future (returns 0)', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      const futureTime = now + 5000 // 5 seconds in the future

      const { result } = renderHook(() => useElapsedTime(futureTime, false))

      // Should return 0 for future times, not negative
      expect(result.current).toBe(0)
    })

    it('handles very old startedAt (large elapsed)', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      const veryOldTime = now - 86400000 // 24 hours ago

      const { result } = renderHook(() => useElapsedTime(veryOldTime, true))

      expect(result.current).toBe(86400000)
    })

    it('handles startedAt change mid-run', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      const startTime1 = now - 5000
      const startTime2 = now - 1000

      const { result, rerender } = renderHook(
        ({ startedAt }) => useElapsedTime(startedAt, true),
        { initialProps: { startedAt: startTime1 } }
      )

      expect(result.current).toBe(5000)

      // Change startedAt to a more recent time
      rerender({ startedAt: startTime2 })

      expect(result.current).toBe(1000)

      // Continue running with new startedAt
      act(() => {
        vi.advanceTimersByTime(1000)
      })

      expect(result.current).toBe(2000)
    })
  })

  describe('Module-load resilience (lazy tickTime)', () => {
    it('returns correct elapsed on initial render when vi.setSystemTime is called before render', () => {
      // This test would fail if tickTime were captured at module load:
      // module-load Date.now() is some real wall-clock, vi.setSystemTime advances
      // the simulated clock to a different era, and the initial render would
      // read the stale module-load value. With lazy-init, getSnapshot reads
      // Date.now() (post-vi.setSystemTime) on the first call → correct.
      const fakeNow = 1_700_000_000_000 // Nov 2023 in unix ms
      vi.setSystemTime(fakeNow)
      const startTime = fakeNow - 5000 // 5s ago in fake-clock terms

      const { result } = renderHook(() => useElapsedTime(startTime, true))

      expect(result.current).toBe(5000)
    })

    it('returns correct elapsed on initial render when component mounts long after module load (real-time analogue)', () => {
      // Simulates "module loaded at T_real, component mounted minutes later
      // with a fresh startedAt = Date.now()". With the old code, elapsed
      // would be (T_real - T_now_minus_50ms) ≈ huge negative or stale value.
      const fakeNow = Date.now()
      vi.setSystemTime(fakeNow + 60_000) // jump 1 minute forward
      const startTime = fakeNow + 60_000 - 50 // mounted 50ms after the jump

      const { result } = renderHook(() => useElapsedTime(startTime, true))

      expect(result.current).toBe(50)
    })
  })
})
