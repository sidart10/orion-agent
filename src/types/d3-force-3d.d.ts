/**
 * Minimal ambient types for `d3-force-3d` (used by `force-graph` /
 * `react-force-graph-2d`; ships no `.d.ts`). We only consume the three force
 * constructors needed to cluster the Explore graph by PARA room
 * (memory-graph-consolidation, Task 3). This is the standard "untyped 3rd-party
 * lib" ambient-declaration exception to the no-`any` rule.
 */
declare module 'd3-force-3d' {
  interface Force {
    (alpha: number): void;
    initialize?: (nodes: unknown[]) => void;
    [key: string]: unknown;
  }

  interface PositioningForce extends Force {
    strength(strength: number | ((d: unknown) => number)): PositioningForce;
  }

  interface CollideForce extends Force {
    radius(radius: number | ((d: unknown) => number)): CollideForce;
    strength(strength: number): CollideForce;
    iterations(iterations: number): CollideForce;
  }

  interface ManyBodyForce extends Force {
    strength(strength: number | ((d: unknown) => number)): ManyBodyForce;
    distanceMax(distance: number): ManyBodyForce;
  }

  export function forceX(x?: number | ((d: unknown) => number)): PositioningForce;
  export function forceY(y?: number | ((d: unknown) => number)): PositioningForce;
  export function forceCollide(radius?: number | ((d: unknown) => number)): CollideForce;
  export function forceManyBody(): ManyBodyForce;
}
