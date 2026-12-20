'use client';

/**
 * StreamingProvider
 *
 * Lifts useStreamingMachineWrapper() to the layout level so the XState
 * subscription survives route changes (e.g. / -> /settings -> /).
 *
 * Without this, navigating away from the chat page unmounts AppShell,
 * tears down the XState subscription, and on remount loadMessages()
 * overwrites the actor with stale DB data.
 *
 * Two consumption paths:
 *
 * 1. `useStreamingContext()` — the legacy context. The wrapper returns a
 *    fresh ~50-field object every render (rAF-coalesced, ~60/s during
 *    streaming), so consumers of this context re-render PER FRAME. Only the
 *    chat subtree (ChatColumnHost -> ChatColumn) should consume it.
 *
 * 2. `useStreamingStore()` / `useStreamingSelector()` — a STABLE external
 *    store handle. `getSnapshot()` reads the latest wrapper value at call
 *    time (for event handlers); `useStreamingSelector(sel, isEqual?)`
 *    subscribes to a slice and re-renders only when the selected value
 *    actually changes. Use these everywhere outside the chat subtree.
 */

import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  useStreamingMachineWrapper,
  type UseStreamingMachineReturn,
} from '@/hooks/useStreamingMachineWrapper';

const StreamingContext = createContext<UseStreamingMachineReturn | null>(null);

/** Stable external-store handle over the per-render streaming snapshot. */
export interface StreamingStore {
  /** Latest streaming snapshot (fresh read every call — safe in event handlers). */
  getSnapshot: () => UseStreamingMachineReturn;
  /** Subscribe to post-commit change notifications. Returns unsubscribe. */
  subscribe: (listener: () => void) => () => void;
  /** @internal Provider-only: notify subscribers after a commit. */
  _notify: () => void;
}

const StreamingStoreContext = createContext<StreamingStore | null>(null);

interface StreamingProviderProps {
  children: React.ReactNode;
}

export function StreamingProvider({ children }: StreamingProviderProps) {
  const streaming = useStreamingMachineWrapper();

  // Stable store handle: identity never changes, snapshot reads through a ref.
  const streamingRef = useRef(streaming);
  streamingRef.current = streaming;
  const store = useMemo<StreamingStore>(() => {
    const listeners = new Set<() => void>();
    return {
      getSnapshot: () => streamingRef.current,
      subscribe: (l: () => void) => {
        listeners.add(l);
        return () => {
          listeners.delete(l);
        };
      },
      _notify: () => {
        listeners.forEach((l) => l());
      },
    };
  }, []);

  // Notify selector subscribers after EVERY commit — the wrapper re-renders
  // this provider on every machine tick, so this is the per-tick heartbeat.
  useEffect(() => {
    store._notify();
  });

  return (
    <StreamingStoreContext.Provider value={store}>
      <StreamingContext.Provider value={streaming}>{children}</StreamingContext.Provider>
    </StreamingStoreContext.Provider>
  );
}

/**
 * Hook to consume the streaming machine from context.
 * Must be used within StreamingProvider.
 *
 * WARNING: re-renders the consumer on every stream tick (~60/s while
 * streaming). Outside the chat subtree, prefer useStreamingSelector.
 */
export function useStreamingContext(): UseStreamingMachineReturn {
  const ctx = useContext(StreamingContext);
  if (!ctx) {
    throw new Error('useStreamingContext must be used within <StreamingProvider>');
  }
  return ctx;
}

/**
 * Hook returning the STABLE streaming store handle. The handle's identity
 * never changes, so it is safe in dependency arrays and memoized callbacks;
 * read the live snapshot with `store.getSnapshot()` at call time.
 * Must be used within StreamingProvider.
 */
export function useStreamingStore(): StreamingStore {
  const store = useContext(StreamingStoreContext);
  if (!store) {
    throw new Error('useStreamingStore must be used within <StreamingProvider>');
  }
  return store;
}

/** Shallow array equality: same length + Object.is per element. */
export function shallowArrayEqual<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

/**
 * Subscribe to a slice of the streaming snapshot. Re-renders the consumer
 * ONLY when the selected value changes per `isEqual` (default Object.is) —
 * React bails out of the setState when the value is unchanged.
 *
 * The latest selector/isEqual are kept in refs, so inline selectors do not
 * re-subscribe per render.
 */
export function useStreamingSelector<T>(
  selector: (s: UseStreamingMachineReturn) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const store = useStreamingStore();
  const [selected, setSelected] = useState<T>(() => selector(store.getSnapshot()));

  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const isEqualRef = useRef(isEqual);
  isEqualRef.current = isEqual;

  useEffect(() => {
    const update = () => {
      setSelected((prev) => {
        const next = selectorRef.current(store.getSnapshot());
        return isEqualRef.current(prev, next) ? prev : next;
      });
    };
    // Catch anything that changed between first render and subscription.
    update();
    return store.subscribe(update);
  }, [store]);

  return selected;
}
