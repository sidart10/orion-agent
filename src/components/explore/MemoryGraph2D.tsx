/**
 * <MemoryGraph2D /> — public Explore-graph entry (memory-graph-consolidation,
 * Task 3). Drop-in replacement for <FluidMemoryGraph />.
 *
 * `react-force-graph-2d` touches `window` at import, and Orion builds with
 * `next.config.ts` `output: 'export'` (SSG). A top-level import would break the
 * static export ("window is not defined"). So the real component lives in
 * `MemoryGraph2DInner.tsx` (which imports the library directly) and is loaded
 * ONLY via `next/dynamic(..., { ssr: false })` here — the one SSG-safe seam.
 * Putting the direct import in Inner (not dynamic-importing the library itself)
 * also preserves the component `ref` that `next/dynamic` would swallow.
 */

'use client';

import type { JSX } from 'react';
import dynamic from 'next/dynamic';

import type { MemoryGraphSnapshot } from '@/lib/memory/graph';

export interface MemoryGraph2DProps {
  /** The graph snapshot to render (empty snapshot → honest empty state). */
  snapshot: MemoryGraphSnapshot;
  /** The currently focused entity id (owned by ExploreView; toggled on click). */
  focusedNodeId: string | null;
  /** Toggle focus for an entity id (click a node / click background to clear). */
  onNodeClick: (entityId: string) => void;
  /** Request opening the focused entity (ExploreView only routes projects out). */
  onOpenEntity: (entityId: string) => void;
}

// ssr:false is load-bearing — see the file header.
const MemoryGraph2DInner = dynamic(() => import('./MemoryGraph2DInner'), {
  ssr: false,
  loading: () => (
    <div className="relative w-full h-full min-h-[420px] bg-orion-bg flex items-center justify-center text-[13px] text-orion-fg-faint">
      Loading map…
    </div>
  ),
});

export function MemoryGraph2D(props: MemoryGraph2DProps): JSX.Element {
  return <MemoryGraph2DInner {...props} />;
}
