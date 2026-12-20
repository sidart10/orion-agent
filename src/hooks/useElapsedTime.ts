import { useCallback, useSyncExternalStore } from 'react'

// Shared 1-second tick: one interval serves all useElapsedTime instances.
// tickTime is captured once per tick so getSnapshot is stable between calls
// within the same render cycle.
//
// tickTime is initialized lazily — either on first subscribe (commit phase)
// or on first getSnapshot read (initial render, before subscribe runs). This
// is necessary because capturing Date.now() at module load makes the value
// stale by the time any component mounts (real-time) and ignores
// vi.setSystemTime() (test-time).
let tick = 0
let tickTime = 0 // 0 = uninitialized sentinel
let listenerCount = 0
let intervalId: ReturnType<typeof setInterval> | null = null
const listeners = new Set<() => void>()

function ensureTickTime() {
  if (tickTime === 0) {
    tickTime = Date.now()
  }
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  listenerCount++
  if (listenerCount === 1) {
    // Fresh subscription cycle: refresh tickTime to current wall-clock.
    // Between subscription cycles (all subscribers unmounted, then a new one
    // mounts) tickTime would otherwise be stale from the previous cycle's
    // last interval tick. Refreshing here keeps initial-render elapsed
    // correct under both real-time (component remount minutes later) and
    // test-time (vi.setSystemTime between tests).
    tickTime = Date.now()
    intervalId = setInterval(() => {
      tick++
      tickTime = Date.now()
      listeners.forEach((fn) => fn())
    }, 1000)
  }
  return () => {
    listeners.delete(cb)
    listenerCount--
    if (listenerCount === 0 && intervalId !== null) {
      clearInterval(intervalId)
      intervalId = null
    }
  }
}

export function useElapsedTime(
  startedAt: number | undefined | null,
  isRunning: boolean
): number {
  const getSnapshot = useCallback(() => {
    if (!isRunning || startedAt == null) return 0
    // Covers the initial-render-before-subscribe path in React's
    // useSyncExternalStore lifecycle (render → getSnapshot → commit → subscribe).
    ensureTickTime()
    // tickTime is captured once per interval tick, so consecutive calls
    // within the same render cycle return the same value
    void tick
    const elapsed = tickTime - startedAt
    return elapsed < 0 ? 0 : elapsed
  }, [startedAt, isRunning])

  return useSyncExternalStore(
    isRunning ? subscribe : noopSubscribe,
    getSnapshot,
    getSnapshot
  )
}

const noopSubscribe = (_cb: () => void) => () => {}
