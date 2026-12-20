/**
 * <MemoryGraph2DInner /> — the react-force-graph-2d Explore graph (client-only).
 *
 * This module imports `react-force-graph-2d` DIRECTLY (it touches `window` at
 * import), so it MUST only ever be loaded via `next/dynamic(..., {ssr:false})`
 * — which `MemoryGraph2D.tsx` does. Keeping the direct import here (rather than
 * dynamic-importing the library itself) preserves the component `ref` that
 * `next/dynamic` would otherwise swallow, so we can register clustering forces.
 *
 * It replaces the hand-rolled `<FluidMemoryGraph />` canvas sim. Design target:
 * ONE graph, soft PARA
 * corner anchors + faint floating labels (NO region boxes — Decision #5),
 * provenance-styled edges, degree-capped nodes, a focused node in gold, and a
 * floating info card with a project-only `Open →` seam.
 */

'use client';

import type { JSX, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';

import ForceGraph2D, {
  type ForceGraphMethods,
  type NodeObject,
  type LinkObject,
} from 'react-force-graph-2d';
import { forceX, forceY, forceCollide, forceManyBody } from 'd3-force-3d';

import { useReducedMotion } from '@/lib/motion';

import {
  type ForceNode,
  type ForceLink,
  snapshotToForceGraph,
  nodeRadius,
  roomColor,
  roomAnchor,
  edgeDash,
  isOpenableProjectEntityId,
} from './graphAdapters';
import { CLUSTER_TYPE_LABEL, CLUSTER_ROOM_LABEL, type ClusterKey } from './fluidGraphHelpers';
import type { MemoryGraph2DProps } from './MemoryGraph2D';

// ---------------------------------------------------------------------------
// Layout constants (world units; the lib zoom-fits to the viewport)
// ---------------------------------------------------------------------------

/** World-unit multiplier for the normalized room anchors. */
const SPREAD = 260;
/** Repulsion strength (negative = repel). Spreads the 200-node vault. */
const CHARGE_STRENGTH = -90;
/** Cap on charge reach so distant clusters don't collapse inward. */
const CHARGE_DISTANCE_MAX = 340;
/** Pull toward each node's PARA room anchor (soft — cross-edges expected). */
const ANCHOR_STRENGTH = 0.09;
/** Extra world-px kept between two node rims (collision padding). */
const COLLIDE_PAD = 5;
/** Number of top-degree hubs that always show a label. */
const LABEL_TOP_N = 16;
/** Zoom past which every node label is revealed. */
const LABEL_SHOW_ALL_ZOOM = 1.6;

const FONT = "'Inter',-apple-system,BlinkMacSystemFont,sans-serif";

// ---------------------------------------------------------------------------
// Theme colors — read the live `--orion-*` CSS vars so the canvas follows the
// token system + light/dark. Per-room accent colors are literal (graphAdapters).
// ---------------------------------------------------------------------------

interface ThemeColors {
  gold: string;
  bg: string;
  fg: string;
  fgMuted: string;
  edge: string;
  faded: string;
}

const FALLBACK_COLORS: ThemeColors = {
  gold: '#D4AF37',
  bg: '#121212',
  fg: '#EDE8DF',
  fgMuted: '#8C857C',
  edge: 'rgba(255,255,255,0.16)',
  faded: 'rgba(200,195,186,0.30)',
};

/**
 * Resolve a `--orion-*` var to concrete [r,g,b] via a probe element — the
 * browser resolves any format (hex / rgb / oklch) to rgb for us. Returns null
 * off-DOM or on failure.
 */
function resolveRgb(varName: string): [number, number, number] | null {
  if (typeof document === 'undefined') return null;
  const probe = document.createElement('span');
  probe.style.color = `var(${varName})`;
  probe.style.position = 'absolute';
  probe.style.opacity = '0';
  probe.style.pointerEvents = 'none';
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  const m = resolved.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const parts = m[1].split(',').map((s) => parseFloat(s.trim()));
  if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return null;
  return [parts[0], parts[1], parts[2]];
}

/** Perceived luminance 0..1 of an rgb triple. */
function luminance([r, g, b]: [number, number, number]): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** Resolve a var to an `rgb(r,g,b)` string the canvas can actually render. */
function resolveRgbStr(varName: string, fallback: string): string {
  const rgb = resolveRgb(varName);
  return rgb ? `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})` : fallback;
}

function readThemeColors(): ThemeColors {
  if (typeof window === 'undefined') return FALLBACK_COLORS;
  // IMPORTANT: resolve every theme var to a concrete `rgb()` string. Themes use
  // `oklch(...)` values, and the Tauri WebView's canvas 2D silently fails on an
  // `oklch()` fillStyle/backgroundColor — nodes + background would not paint.
  // `resolveRgb` lets the browser convert oklch → rgb for us.
  const fgRgb = resolveRgb('--orion-fg');
  const isDark = fgRgb ? luminance(fgRgb) > 0.5 : true;
  return {
    gold: resolveRgbStr('--orion-gold', FALLBACK_COLORS.gold),
    bg: resolveRgbStr('--orion-bg', FALLBACK_COLORS.bg),
    fg: resolveRgbStr('--orion-fg', FALLBACK_COLORS.fg),
    fgMuted: resolveRgbStr('--orion-fg-muted', FALLBACK_COLORS.fgMuted),
    // Edge + faded have no dedicated token; they must invert with the theme so
    // edges read on BOTH the dark and the cream graph backdrop (the mockup uses
    // dark translucent edges on light, light translucent on dark).
    edge: isDark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.20)',
    faded: isDark ? 'rgba(200,195,186,0.30)' : 'rgba(0,0,0,0.24)',
  };
}

function sameColors(a: ThemeColors, b: ThemeColors): boolean {
  return (
    a.gold === b.gold &&
    a.bg === b.bg &&
    a.fg === b.fg &&
    a.fgMuted === b.fgMuted &&
    a.edge === b.edge &&
    a.faded === b.faded
  );
}

// ---------------------------------------------------------------------------
// Info-card model
// ---------------------------------------------------------------------------

interface CardModel {
  id: string;
  name: string;
  typeLabel: string;
  chunkCount: number;
  degree: number;
  canOpen: boolean;
  /** Screen-space anchor (px, relative to the graph container). */
  x: number;
  y: number;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function MemoryGraph2DInner({
  snapshot,
  focusedNodeId,
  onNodeClick,
  onOpenEntity,
}: MemoryGraph2DProps): JSX.Element {
  const reduce = useReducedMotion() ?? false;

  const containerRef = useRef<HTMLDivElement>(null);
  const fgRef = useRef<ForceGraphMethods<ForceNode, ForceLink> | undefined>(undefined);
  const engineStoppedRef = useRef(false);
  const pointerDownRef = useRef<{ clientX: number; clientY: number } | null>(null);

  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 460 });
  const [colors, setColors] = useState<ThemeColors>(() => readThemeColors());
  const [card, setCard] = useState<CardModel | null>(null);
  const colorsRef = useRef(colors);
  colorsRef.current = colors;

  // Stable id for the current focus (kept in a ref for the per-frame draw).
  const focusRef = useRef<string | null>(focusedNodeId);
  focusRef.current = focusedNodeId;

  // ── graphData — plain per-snapshot memo. The flicker (a refetch→relayout
  // loop) is already fixed at the SOURCE by ExploreView's stable default
  // fetcher, so the snapshot only changes on a real query change — no need for
  // a content-key indirection here (an earlier content-key attempt left the
  // force sim without positions). ──
  const graphData = useMemo(() => snapshotToForceGraph(snapshot), [snapshot]);

  // Rooms that actually have nodes (so we only float labels for present rooms).
  const presentRooms = useMemo(() => {
    const s = new Set<ClusterKey>();
    for (const n of graphData.nodes) s.add(n.room);
    return s;
  }, [graphData]);

  // Top-N hubs by degree get an always-on label.
  const topDegreeIds = useMemo(() => {
    return new Set(
      graphData.nodes
        .slice()
        .sort((a, b) => (b.degree !== a.degree ? b.degree - a.degree : a.id.localeCompare(b.id)))
        .slice(0, LABEL_TOP_N)
        .map((n) => n.id),
    );
  }, [graphData]);

  // Neighbors of the focused node (for edge/label emphasis).
  const neighborIds = useMemo(() => {
    const s = new Set<string>();
    if (!focusedNodeId) return s;
    for (const l of graphData.links) {
      const src = typeof l.source === 'object' ? (l.source as ForceNode).id : (l.source as string);
      const tgt = typeof l.target === 'object' ? (l.target as ForceNode).id : (l.target as string);
      if (src === focusedNodeId) s.add(tgt);
      else if (tgt === focusedNodeId) s.add(src);
    }
    return s;
  }, [graphData, focusedNodeId]);

  const presentRoomsRef = useRef(presentRooms);
  presentRoomsRef.current = presentRooms;
  const topDegreeIdsRef = useRef(topDegreeIds);
  topDegreeIdsRef.current = topDegreeIds;
  const neighborIdsRef = useRef(neighborIds);
  neighborIdsRef.current = neighborIds;

  const resumeGraphRenderer = useCallback(() => {
    // Keep the force-graph render loop alive. The library auto-pauses actual
    // redraw work when nothing changes, but native wheel/pinch/pan gestures need
    // an active animation frame loop after the physics engine cools.
    fgRef.current?.resumeAnimation?.();
  }, []);

  // ── Responsive sizing via ResizeObserver. ──
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const { width, height } = e.contentRect;
        setSize((prev) =>
          prev.w === Math.round(width) && prev.h === Math.round(height)
            ? prev
            : { w: Math.round(width), h: Math.round(height) },
        );
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ── Theme sync — re-read CSS vars when the theme attribute/class flips. ──
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const update = () =>
      setColors((prev) => {
        const next = readThemeColors();
        return sameColors(prev, next) ? prev : next;
      });
    update();
    const mo = new MutationObserver(update);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });
    return () => mo.disconnect();
  }, []);

  useEffect(() => {
    if (engineStoppedRef.current) resumeGraphRenderer();
  }, [colors, resumeGraphRenderer]);

  useEffect(() => {
    if (engineStoppedRef.current) resumeGraphRenderer();
  }, [focusedNodeId, resumeGraphRenderer]);

  // ── Register the clustering forces once the graph instance exists. ──
  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;
    engineStoppedRef.current = false;

    fg.d3Force(
      'x',
      forceX((d: unknown) => roomAnchor((d as ForceNode).room).x * SPREAD).strength(
        ANCHOR_STRENGTH,
      ),
    );
    fg.d3Force(
      'y',
      forceY((d: unknown) => roomAnchor((d as ForceNode).room).y * SPREAD).strength(
        ANCHOR_STRENGTH,
      ),
    );
    fg.d3Force(
      'collide',
      forceCollide((d: unknown) => nodeRadius((d as ForceNode).degree) + COLLIDE_PAD).iterations(2),
    );
    fg.d3Force(
      'charge',
      forceManyBody().strength(CHARGE_STRENGTH).distanceMax(CHARGE_DISTANCE_MAX),
    );

    fg.d3ReheatSimulation?.();
    // Re-run when the node set changes (new snapshot → new anchors/degrees).
  }, [graphData]);

  // ── Recompute the info card's screen anchor for the focused node. ──
  const recomputeCard = useCallback(() => {
    const fg = fgRef.current;
    const focusId = focusRef.current;
    if (!fg || !focusId) {
      setCard(null);
      return;
    }
    const node = graphData.nodes.find((n) => n.id === focusId) as
      (ForceNode & { x?: number; y?: number }) | undefined;
    if (!node || node.x == null || node.y == null) {
      setCard(null);
      return;
    }
    const screen = fg.graph2ScreenCoords(node.x, node.y);
    setCard({
      id: node.id,
      name: node.name,
      typeLabel: CLUSTER_TYPE_LABEL[node.room],
      chunkCount: node.chunkCount,
      degree: node.degree,
      canOpen: isOpenableProjectEntityId(node.id),
      x: screen.x,
      y: screen.y,
    });
  }, [graphData]);

  // Sync the card to the (externally-owned) focusedNodeId prop.
  useEffect(() => {
    recomputeCard();
  }, [focusedNodeId, recomputeCard]);

  // ── Custom node draw. ──
  const drawNode = useCallback(
    (nodeObj: NodeObject<ForceNode>, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const node = nodeObj as ForceNode & { x?: number; y?: number };
      if (node.x == null || node.y == null) return;
      const colors = colorsRef.current;
      const neighborIds = neighborIdsRef.current;
      const topDegreeIds = topDegreeIdsRef.current;
      const focusId = focusRef.current;
      const r = nodeRadius(node.degree);
      const isFocus = node.id === focusId;
      const isNeighbor = neighborIds.has(node.id);
      const dim = focusId != null && !isFocus && !isNeighbor;

      // Glow + dashed ring for the focused hub (mockup's gold selection).
      if (isFocus) {
        const glow = ctx.createRadialGradient(node.x, node.y, 0, node.x, node.y, r + 18);
        glow.addColorStop(0, 'rgba(212,175,55,0.32)');
        glow.addColorStop(1, 'rgba(212,175,55,0)');
        ctx.beginPath();
        ctx.fillStyle = glow;
        ctx.arc(node.x, node.y, r + 18, 0, 2 * Math.PI);
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(node.x, node.y, r, 0, 2 * Math.PI);
      ctx.fillStyle = isFocus ? colors.gold : dim ? colors.faded : roomColor(node.room);
      ctx.fill();

      if (isFocus) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, r + 5, 0, 2 * Math.PI);
        ctx.strokeStyle = 'rgba(212,175,55,0.55)';
        ctx.lineWidth = 1.5 / globalScale;
        ctx.setLineDash([3 / globalScale, 3 / globalScale]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Labels: focus / neighbors-of-focus / top-N hubs / (all past zoom).
      const showAll = globalScale > LABEL_SHOW_ALL_ZOOM;
      const labelEligible =
        isFocus || (focusId != null && isNeighbor) || topDegreeIds.has(node.id) || showAll;
      if (labelEligible && !dim) {
        const fontPx = (isFocus ? 12 : 11) / globalScale;
        ctx.font = `${isFocus ? '600 ' : ''}${fontPx}px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = isFocus ? colors.gold : colors.fg;
        ctx.fillText(node.name, node.x, node.y + r + 3 / globalScale);
      }
    },
    [],
  );

  // Hit-test area — a filled circle matching the drawn radius.
  const drawNodePointerArea = useCallback(
    (nodeObj: NodeObject<ForceNode>, color: string, ctx: CanvasRenderingContext2D) => {
      const node = nodeObj as ForceNode & { x?: number; y?: number };
      if (node.x == null || node.y == null) return;
      ctx.beginPath();
      ctx.fillStyle = color;
      ctx.arc(node.x, node.y, nodeRadius(node.degree) + 2, 0, 2 * Math.PI);
      ctx.fill();
    },
    [],
  );

  // ── Link accessors (the lib draws links; we only style them). ──
  const linkColor = useCallback(
    (linkObj: LinkObject<ForceNode, ForceLink>) => {
      const link = linkObj as ForceLink;
      const colors = colorsRef.current;
      const focusId = focusRef.current;
      const src =
        typeof link.source === 'object' ? (link.source as ForceNode).id : (link.source as string);
      const tgt =
        typeof link.target === 'object' ? (link.target as ForceNode).id : (link.target as string);
      const incident = focusId != null && (src === focusId || tgt === focusId);
      if (incident) return 'rgba(212,175,55,0.7)';
      if (focusId != null) return 'rgba(120,114,105,0.28)';
      return colors.edge;
    },
    [],
  );

  const linkWidth = useCallback((linkObj: LinkObject<ForceNode, ForceLink>) => {
    const link = linkObj as ForceLink;
    const focusId = focusRef.current;
    const src =
      typeof link.source === 'object' ? (link.source as ForceNode).id : (link.source as string);
    const tgt =
      typeof link.target === 'object' ? (link.target as ForceNode).id : (link.target as string);
    if (focusId != null && (src === focusId || tgt === focusId)) return 1.4;
    return 0.7 + link.strength * 0.6;
  }, []);

  const linkLineDash = useCallback((linkObj: LinkObject<ForceNode, ForceLink>) => {
    const dash = edgeDash((linkObj as ForceLink).provenance);
    return dash.length ? dash : null;
  }, []);

  // ── Faint floating cluster labels (post-frame, in graph coords). ──
  const drawClusterLabels = useCallback(
    (ctx: CanvasRenderingContext2D, globalScale: number) => {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `600 ${11 / globalScale}px ${FONT}`;
      ctx.fillStyle = 'rgba(140,133,124,0.45)';
      for (const room of presentRoomsRef.current) {
        const a = roomAnchor(room);
        ctx.fillText(
          CLUSTER_ROOM_LABEL[room].toUpperCase(),
          a.x * SPREAD,
          a.y * SPREAD - SPREAD * 0.5,
        );
      }
      ctx.restore();
    },
    [],
  );

  // ── Interaction. ──
  const handleGraphPointerDownCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      resumeGraphRenderer();
      if (event.button !== 0 || isInteractiveTarget(event.target)) {
        pointerDownRef.current = null;
        return;
      }
      pointerDownRef.current = { clientX: event.clientX, clientY: event.clientY };
    },
    [resumeGraphRenderer],
  );

  const handleGraphWheelCapture = useCallback(() => {
    resumeGraphRenderer();
  }, [resumeGraphRenderer]);

  const handleGraphPointerUpCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const start = pointerDownRef.current;
      pointerDownRef.current = null;
      if (!start || event.button !== 0 || isInteractiveTarget(event.target)) return;
      if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 5) return;

      const fg = fgRef.current;
      const container = containerRef.current;
      if (!fg || !container) return;

      const rect = container.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const zoom = Number(fg.zoom()) || 1;

      let nearest: ForceNode | null = null;
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (const node of graphData.nodes) {
        const positioned = node as ForceNode & { x?: number; y?: number };
        if (positioned.x == null || positioned.y == null) continue;
        const screen = fg.graph2ScreenCoords(positioned.x, positioned.y);
        const distance = Math.hypot(screen.x - x, screen.y - y);
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearest = node;
        }
      }

      if (nearest) {
        const hitRadius = Math.max(14, nodeRadius(nearest.degree) * zoom + 8);
        if (nearestDistance <= hitRadius) {
          onNodeClick(nearest.id);
          return;
        }
      }

      // Clicking empty graph space clears focus (ExploreView toggles focusedNodeId).
      if (focusRef.current != null) onNodeClick(focusRef.current);
    },
    [graphData, onNodeClick],
  );

  const resetView = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    const duration = reduce ? 0 : 350;
    if (focusRef.current != null) onNodeClick(focusRef.current);
    fg.zoomToFit(duration, 46);
    window.setTimeout(() => {
      recomputeCard();
      resumeGraphRenderer();
    }, duration + 40);
  }, [onNodeClick, reduce, recomputeCard, resumeGraphRenderer]);

  const zoomBy = useCallback(
    (factor: number) => {
      const fg = fgRef.current;
      if (!fg) return;
      const duration = reduce ? 0 : 220;
      const current = Number(fg.zoom()) || 1;
      const center = fg.centerAt();
      fg.zoom(Math.max(0.35, Math.min(4, current * factor)), duration);
      fg.centerAt(center.x, center.y, duration);
      window.setTimeout(() => {
        recomputeCard();
        resumeGraphRenderer();
      }, duration + 40);
    },
    [reduce, recomputeCard, resumeGraphRenderer],
  );

  const handleNodeDragEnd = useCallback(
    (nodeObj: NodeObject<ForceNode>) => {
      const node = nodeObj as ForceNode & {
        x?: number;
        y?: number;
        fx?: number;
        fy?: number;
      };
      if (node.x != null) node.fx = node.x;
      if (node.y != null) node.fy = node.y;
      fgRef.current?.d3ReheatSimulation?.();
      window.requestAnimationFrame(() => {
        recomputeCard();
        resumeGraphRenderer();
      });
    },
    [recomputeCard, resumeGraphRenderer],
  );

  const handleEngineStop = useCallback(() => {
    const duration = reduce ? 0 : 500;
    engineStoppedRef.current = true;
    fgRef.current?.zoomToFit(duration, 46);
    // Recompute after the fit settles the transform, then ensure the renderer
    // remains active for subsequent native gestures.
    window.setTimeout(() => {
      recomputeCard();
      resumeGraphRenderer();
    }, duration + 40);
  }, [reduce, recomputeCard, resumeGraphRenderer]);

  const hasNodes = graphData.nodes.length > 0;

  useEffect(() => {
    if (!hasNodes || size.w <= 0 || size.h <= 0 || !engineStoppedRef.current) return;
    const duration = reduce ? 0 : 180;
    fgRef.current?.zoomToFit(duration, 46);
    window.setTimeout(() => {
      recomputeCard();
      resumeGraphRenderer();
    }, duration + 40);
  }, [hasNodes, size.w, size.h, reduce, recomputeCard, resumeGraphRenderer]);

  return (
    <div
      ref={containerRef}
      data-testid="memory-graph-2d"
      onPointerDownCapture={handleGraphPointerDownCapture}
      onPointerUpCapture={handleGraphPointerUpCapture}
      onWheelCapture={handleGraphWheelCapture}
      className="relative w-full h-full min-h-[420px] overflow-hidden bg-orion-bg"
    >
      {hasNodes && size.w > 0 ? (
        <ForceGraph2D<ForceNode, ForceLink>
          ref={fgRef}
          graphData={graphData}
          width={size.w}
          height={size.h}
          backgroundColor={colors.bg}
          nodeRelSize={1}
          nodeCanvasObject={drawNode}
          nodePointerAreaPaint={drawNodePointerArea}
          linkColor={linkColor}
          linkWidth={linkWidth}
          linkLineDash={linkLineDash}
          onRenderFramePost={drawClusterLabels}
          onZoomEnd={recomputeCard}
          onEngineStop={handleEngineStop}
          onNodeDragEnd={handleNodeDragEnd}
          enableNodeDrag
          enablePointerInteraction
          warmupTicks={reduce ? 260 : 40}
          cooldownTicks={reduce ? 0 : 90}
          d3AlphaDecay={0.035}
        />
      ) : (
        <div className="flex items-center justify-center w-full h-full text-[13px] text-orion-fg-faint">
          {hasNodes ? 'Laying out the map…' : 'Nothing to map yet.'}
        </div>
      )}

      {hasNodes && (
        <div
          data-testid="memory-graph-controls"
          className="absolute right-4 top-4 z-10 flex items-center gap-1 rounded-card border border-orion-border bg-orion-surface/90 p-1 backdrop-blur-xs"
        >
          <GraphControlButton label="Reset graph view" onClick={resetView}>
            <RotateCcw className="size-3.5" strokeWidth={1.8} aria-hidden="true" />
          </GraphControlButton>
          <GraphControlButton label="Zoom out" onClick={() => zoomBy(0.82)}>
            <Minus className="size-3.5" strokeWidth={1.9} aria-hidden="true" />
          </GraphControlButton>
          <GraphControlButton label="Zoom in" onClick={() => zoomBy(1.22)}>
            <Plus className="size-3.5" strokeWidth={1.9} aria-hidden="true" />
          </GraphControlButton>
        </div>
      )}

      {/* Floating node info card. Open only appears for nodes with a real destination. */}
      {card && (
        <div
          data-testid="memory-graph-info-card"
          className="absolute z-10 w-[230px] bg-orion-surface border border-orion-border rounded-card px-4 pt-[15px] pb-[14px] shadow-[0_18px_50px_-18px_rgba(0,0,0,0.6)]"
          style={{
            left: clampCard(card.x + 18, size.w, 230),
            top: clampCard(card.y - 20, size.h, 150),
          }}
        >
          <div className="text-[9px] uppercase tracking-[0.13em] font-semibold text-orion-gold">
            {card.typeLabel}
          </div>
          <h4 className="font-serif text-[18px] leading-tight text-orion-fg mt-1 mb-[9px]">
            {card.name}
          </h4>
          <div className="flex gap-[15px] text-[11px] text-orion-fg-muted pb-3 mb-3 border-b border-orion-border-muted">
            <span>
              <b className="text-orion-fg font-semibold">{card.chunkCount}</b> notes
            </span>
            <span>
              <b className="text-orion-fg font-semibold">{card.degree}</b> links
            </span>
            {card.degree >= 6 && <span>hub</span>}
          </div>
          <div className="flex gap-2">
            {card.canOpen && (
              <button
                type="button"
                data-testid="memory-graph-open"
                onClick={() => onOpenEntity(card.id)}
                className="flex-1 flex items-center justify-center gap-1.5 bg-orion-gold text-[#1A1A1A] text-[12px] font-semibold py-2 rounded-2 hover:opacity-[0.88] transition-opacity"
              >
                Open <span aria-hidden>→</span>
              </button>
            )}
            <button
              type="button"
              data-testid="memory-graph-neighbors"
              onClick={() => {
                const fg = fgRef.current;
                const node = graphData.nodes.find((n) => n.id === card.id) as
                  (ForceNode & { x?: number; y?: number }) | undefined;
                if (fg && node?.x != null && node?.y != null) {
                  fg.centerAt(node.x, node.y, 500);
                  fg.zoom(2.2, 500);
                }
              }}
              className={`${card.canOpen ? 'flex-1' : 'w-full'} flex items-center justify-center text-[12px] text-orion-fg py-2 rounded-2 border border-orion-border hover:bg-orion-bg-tertiary transition-colors`}
            >
              Neighbors
            </button>
          </div>
        </div>
      )}

      {/* Provenance legend (functional key — like a chart legend). */}
      <div className="absolute left-4 bottom-4 bg-orion-surface/90 border border-orion-border rounded-2 px-3 py-[11px] flex flex-col gap-[7px] text-[10.5px] text-orion-fg-muted backdrop-blur-xs">
        <div className="text-[8.5px] uppercase tracking-[0.11em] font-semibold text-orion-fg-faint">
          Connection source
        </div>
        <LegendRow dash="solid" label="you linked it" />
        <LegendRow dash="dashed" label="inferred" />
        <LegendRow dash="dotted" label="agent / metadata" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Clamp a card edge so it stays within the container. */
function clampCard(v: number, extent: number, cardSize: number): number {
  if (extent <= 0) return Math.max(8, v);
  return Math.max(8, Math.min(v, extent - cardSize - 8));
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('button, a, input, textarea, select, [role="button"], [data-skip-graph-click]') !=
      null
  );
}

function GraphControlButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <button
      type="button"
      data-testid={`memory-graph-${label.toLowerCase().replaceAll(' ', '-')}`}
      aria-label={label}
      title={label}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      }}
      className="flex size-8 items-center justify-center rounded-card text-orion-fg-muted transition-colors hover:bg-orion-bg-tertiary hover:text-orion-fg focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2"
    >
      {children}
    </button>
  );
}

function LegendRow({
  dash,
  label,
}: {
  dash: 'solid' | 'dashed' | 'dotted';
  label: string;
}): JSX.Element {
  const strokeDash = dash === 'dashed' ? '6 4' : dash === 'dotted' ? '2 3' : undefined;
  return (
    <div className="flex items-center gap-[9px]">
      <svg width="26" height="6" aria-hidden>
        <line
          x1="0"
          y1="3"
          x2="26"
          y2="3"
          stroke="currentColor"
          strokeWidth={dash === 'solid' ? 1.4 : 1}
          strokeDasharray={strokeDash}
        />
      </svg>
      {label}
    </div>
  );
}
