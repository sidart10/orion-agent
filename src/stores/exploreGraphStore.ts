/**
 * Explore Graph Store — stale-while-revalidate cache for the Explore page's
 * memory-graph snapshot.
 *
 * AppShell swaps React trees on page switch, so <ExploreView /> unmounts and
 * remounts on every visit. Keeping the snapshot here means a revisit renders
 * the last graph instantly while `load` refreshes it silently in the
 * background (the same pattern as libraryStore pins). First-ever visit keeps
 * today's behavior: the empty placeholder until the initial fetch lands.
 *
 * The fetcher is passed in by the view (tests/Storybook inject their own),
 * so this store never imports the IPC layer directly. No persistence — the
 * snapshot can be large; it lives in memory only.
 */

import { create } from 'zustand';
import type { MemoryGraphSnapshot } from '@/lib/memory/graph';
import type { MemoryQuery } from '@/lib/memory/MemoryQuery';

/** Empty snapshot placeholder (shown while the first-ever fetch resolves). */
export const EMPTY_SNAPSHOT: MemoryGraphSnapshot = {
  nodes: [],
  edges: [],
  truncated: false,
  totalNodes: 0,
  totalEdges: 0,
};

interface ExploreGraphState {
  snapshot: MemoryGraphSnapshot;
  /** When the cached snapshot was fetched (drives the status caption). */
  fetchedAt: Date | null;
  /** True once any fetch has landed — revisits render from cache. */
  loaded: boolean;

  /**
   * Fetch the graph and cache it. Deduped per query — rapid page toggling
   * shares one in-flight IPC call. Only the LATEST request may write, so a
   * slow stale fetch never clobbers a newer query's result. Rejects on
   * fetch failure (callers surface the error).
   */
  load: (
    query: MemoryQuery,
    fetcher: (q: MemoryQuery) => Promise<MemoryGraphSnapshot>,
  ) => Promise<void>;
  /** Sign-out reset (wired in lib/store-reset.ts). */
  reset: () => void;
}

/** In-flight dedupe, keyed by the serialized query. */
const inflight = new Map<string, Promise<void>>();
/** Monotonic request counter — reset() bumps it to drop pending writes. */
let latestRequest = 0;

export const useExploreGraphStore = create<ExploreGraphState>((set) => ({
  snapshot: EMPTY_SNAPSHOT,
  fetchedAt: null,
  loaded: false,

  load: (query, fetcher) => {
    const key = JSON.stringify(query);
    const existing = inflight.get(key);
    if (existing) return existing;

    const requestId = ++latestRequest;
    const promise = fetcher(query)
      .then((snap) => {
        if (requestId === latestRequest) {
          set({ snapshot: snap, fetchedAt: new Date(), loaded: true });
        }
      })
      .finally(() => {
        inflight.delete(key);
      });
    inflight.set(key, promise);
    return promise;
  },

  reset: () => {
    latestRequest += 1;
    inflight.clear();
    set({ snapshot: EMPTY_SNAPSHOT, fetchedAt: null, loaded: false });
  },
}));
