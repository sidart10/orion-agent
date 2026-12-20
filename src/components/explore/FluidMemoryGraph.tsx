/**
 * <FluidMemoryGraph /> — fluid, force-directed, interactive memory graph
 * (Stream A — Memory Graph rebuild, TASK-008 + TASK-009).
 *
 * A custom `<canvas>` force simulation. `ExploreView` renders
 * `<MemoryGraph2D />`; this component and the static `<ExploreGraphSvg />`
 * are exported from `src/components/explore/index.ts` and have no other
 * importer under `src/`.
 *
 * Physics (copied 1:1 from the mockup's `tick()`):
 *   • Cluster gravity 0.012 toward the node's PARA anchor + mild 0.0008 center.
 *   • Inverse-square charge repulsion, coefficient 1100/d².
 *   • Link springs, rest = 70 + (1−strength)·60, coefficient 0.02.
 *   • Velocity damping 0.85; `born` entrance scale-in 0.08/frame.
 *   • Cooling `alpha *= 0.985`, floor 0.02.
 *
 * Gestures (spec §3): hover lights neighbors + dims non-neighbors to ~35%;
 * drag node pins + reheats (alpha→0.6); drag background pans; wheel zooms
 * anchored at cursor (clamp 0.45×–3×); click node focuses (gold ring + gold
 * incident edges) + opens the info card; click background clears.
 *
 * Color law (spec §6): Orion dark tokens only — bg #121212, cream nodes
 * #D8D2C6, hover #EDE8DF, faded ~35%, GOLD #D4AF37 reserved for the focused
 * node + its incident edges + the one info-card action. No per-cluster
 * rainbow. Canvas fills use literal token hex constants (canvas cannot use
 * CSS classes) — these mirror the design-system dark tokens.
 *
 * Motion (spec §5): entrance/settle via `born` scale-in + alpha cooling, no
 * springs/bounce. `useReducedMotion()` is MANDATORY → when reduced, the sim
 * settles synchronously (no rAF tick) and expansions appear instantly.
 *
 * Scale (spec §7a): the live working set is capped at `MAX_LIVE_NODES = 600`.
 * Click-to-expand merges a 2-hop neighborhood deduped; if an expansion would
 * exceed the cap, the oldest/most-distant non-focused expanded nodes are
 * evicted first. The 200-node entry cap is the backend's and is never raised.
 */

"use client";

import type { JSX } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getSurroundingNeighborhood } from "@/lib/ipc/memory";
import type { MemoryGraphSnapshot } from "@/lib/memory/graph";
import { useReducedMotion } from "@/lib/motion";

import {
  CLUSTER_TYPE_LABEL,
  MAX_LIVE_NODES,
  clusterKeyForId,
  clusterKeyForNode,
  labelForId,
  planEviction,
  seedOffset,
  seededJitter,
  type ClusterKey,
} from "./fluidGraphHelpers";

export { MAX_LIVE_NODES } from "./fluidGraphHelpers";

// ---------------------------------------------------------------------------
// Color constants — mirror the design-system DARK tokens. The canvas cannot
// use Tailwind classes, so the spec explicitly exempts these literal hex
// values (they are named to match `--orion-*` so drift is reviewable).
// ---------------------------------------------------------------------------

const COLOR = {
  /** --orion-gold — focus only (node + incident edges + card action). */
  gold: "#D4AF37",
  /** --orion-bg (dark) — canvas backdrop. */
  bg: "#121212",
  /** Default node fill (cream). */
  cream: "#D8D2C6",
  /** Hovered node brighten (--orion-fg dark). */
  fg: "#EDE8DF",
  /** Muted edge/legend base — mirrors the canvas-drawn edge color
   * `rgba(110,105,98,…)`. Used by the legend swatches so the in-DOM legend
   * matches the canvas exactly (a functional indicator, like a chart key). */
  edgeMuted: "#6E6962",
} as const;

const FONT = "-apple-system,BlinkMacSystemFont,'Inter',sans-serif";

/** Canvas surface height (matches the mockup's 460px stage). */
const CANVAS_HEIGHT = 460;

// ---------------------------------------------------------------------------
// Force-sim tuning (within the LOCKED spec's physics model — see file header).
//
// The mockup constants were tuned for its ~20-40-node demo; a real 200-node
// vault froze into one unreadable blob because (a) there was NO collision force
// and (b) charge/gravity were multiplied by the cooling `alpha`, so repulsion
// died to ~2% before 200 nodes could spread. These constants keep the same
// model but (1) add a collision force that holds at rest and (2) FLOOR charge +
// gravity so they never fully die as the sim cools.
// ---------------------------------------------------------------------------

/** Inverse-square charge coefficient (mockup `1100/d²`). */
const CHARGE = 1100;
/** Fraction of charge retained at full cooling (decouples spread from alpha). */
const CHARGE_REST = 0.15;
/** Cluster gravity toward the node's anchor (mockup 0.012). */
const GRAVITY = 0.012;
/** Mild pull toward world origin (mockup 0.0008). */
const CENTER_PULL = 0.0008;
/** Fraction of gravity/center retained at rest (containment vs the floored charge). */
const GRAVITY_REST = 0.35;
/** Extra world-px kept between two node rims (collision padding). */
const COLLIDE_PAD = 6;
/** Per-tick position-correction fraction for overlapping pairs (soft). */
const COLLIDE_STRENGTH = 0.5;
/** Velocity damping (mockup 0.85). */
const DAMPING = 0.85;

/**
 * Max always-on labels by global degree. The mockup drew a label for EVERY
 * `deg>=5` node which, at 200 nodes, stacked into illegible overlap. We now
 * label only the top-N hubs (+ focus/hover/neighbors), declutter overlaps with
 * an occupied-rect test, and reveal all labels past the 1.6× zoom. */
const LABEL_TOP_N = 16;
/** Zoom past which every label shows (the mockup's `s > 1.6` reveal). */
const LABEL_SHOW_ALL_ZOOM = 1.6;

// ---------------------------------------------------------------------------
// Cluster anchors — the 5 PARA regions + a misc fallback, from the mockup's
// `clusters` map. Faint uppercase labels float near each region. (The cluster
// KEY mapping + the misc fallback live in ./fluidGraphHelpers so they can be
// unit-tested; the anchor GEOMETRY is component-local, ported from the mockup.)
// ---------------------------------------------------------------------------

interface ClusterAnchor {
  x: number;
  y: number;
  label: string;
}

const CLUSTERS: Record<ClusterKey, ClusterAnchor> = {
  // PARA rooms widened to the four corners so the small filed clusters stay
  // visually distinct from the large central concept mass (vs the mockup's
  // ±250/±130, tuned for ~20-40 nodes — too tight for a 200-node vault).
  projects: { x: -340, y: -150, label: "PROJECTS" },
  areas: { x: 340, y: -150, label: "AREAS" },
  resources: { x: -340, y: 140, label: "RESOURCES" },
  archive: { x: 340, y: 140, label: "ARCHIVE" },
  inbox: { x: 340, y: -5, label: "INBOX" },
  // Free-text LLM concept slugs (no PARA home) get their OWN room — the
  // dominant mass (~80% of `related_to` endpoints) occupies the central core
  // (see clusterKeyForNode in ./fluidGraphHelpers).
  concepts: { x: 0, y: -5, label: "CONCEPTS" },
  // Unfiled remainder (tasks + mangled PARA-entity ids) → a small "OTHER"
  // region pulled OFF dead-center (was (0,-20), where it overlapped the
  // central mass and pooled every unfiled node at the middle of the graph).
  misc: { x: -340, y: -5, label: "OTHER" },
};

// ---------------------------------------------------------------------------
// Live simulation node/edge shapes (the mockup's mutable `nodes`/`edges`).
// ---------------------------------------------------------------------------

interface SimNode {
  id: string;
  label: string;
  cl: ClusterKey;
  deg: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** entrance scale-in 0→1. */
  born: number;
  /** Was this node introduced by a click-to-expand (vs the entry snapshot)? */
  expanded: boolean;
  /** Monotonic insertion order — used for LOD eviction (oldest-first). */
  order: number;
  /** Has this node's 2-hop neighborhood been fetched + merged already? */
  fetched: boolean;
}

interface SimEdge {
  a: string;
  b: string;
  /** Provenance source — drives line style. */
  src: string;
  str: number;
}

interface ViewState {
  s: number;
  tx: number;
  ty: number;
}

// ---------------------------------------------------------------------------
// Info-card model (rendered as an inline overlay per the mockup's #og-info).
// ---------------------------------------------------------------------------

interface InfoCardModel {
  id: string;
  label: string;
  typeLabel: string;
  deg: number;
  /** Provenance breakdown: source → incident-edge count. */
  provenance: Array<{ source: string; count: number }>;
}

// ---------------------------------------------------------------------------
// Props — drop-in superset of ExploreGraphSvgProps.
// ---------------------------------------------------------------------------

export interface FluidMemoryGraphProps {
  snapshot: MemoryGraphSnapshot;
  focusedNodeId: string | null;
  onNodeClick: (entityId: string) => void;
  /** Navigate to the entity (mirrors ExploreView's `orion:navigate-entity`). */
  onOpenEntity?: (entityId: string) => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function FluidMemoryGraph({
  snapshot,
  focusedNodeId,
  onNodeClick,
  onOpenEntity,
}: FluidMemoryGraphProps): JSX.Element {
  const reduce = useReducedMotion();

  const canvasRef = useRef<HTMLCanvasElement>(null);

  // ── Mutable simulation state (refs so the rAF loop reads live values
  // without re-subscribing). The mockup kept these as closure vars. ──
  const nodesRef = useRef<SimNode[]>([]);
  const edgesRef = useRef<SimEdge[]>([]);
  const byIdRef = useRef<Map<string, SimNode>>(new Map());
  const orderRef = useRef(0);

  const viewRef = useRef<ViewState>({ s: 1, tx: 0, ty: 0 });
  const alphaRef = useRef(1);
  const hoveredRef = useRef<SimNode | null>(null);
  const focusRef = useRef<string | null>(null);
  const neighRef = useRef<Set<string>>(new Set());
  const draggingRef = useRef<SimNode | null>(null);
  const panningRef = useRef(false);
  const lastRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const movedRef = useRef(false);
  const sizeRef = useRef<{ w: number; h: number; dpr: number }>({
    w: 0,
    h: 0,
    dpr: 1,
  });
  const reduceRef = useRef(reduce);
  reduceRef.current = reduce ?? false;

  // React-rendered chrome (info card). The canvas owns everything else.
  const [infoCard, setInfoCard] = useState<InfoCardModel | null>(null);
  const [canExpand, setCanExpand] = useState(false);

  // ── Build the live working set from the snapshot prop. Resets the sim
  // whenever the snapshot identity changes (filter chips → new snapshot). ──
  useEffect(() => {
    const nodes: SimNode[] = [];
    const byId = new Map<string, SimNode>();
    orderRef.current = 0;

    for (const n of snapshot.nodes) {
      const cl = clusterKeyForNode(n);
      const anchor = CLUSTERS[cl];
      const off = seedOffset(n.entityId);
      const node: SimNode = {
        id: n.entityId,
        label: n.entityName,
        cl,
        deg: n.degree,
        x: anchor.x + off.dx,
        y: anchor.y + off.dy,
        vx: 0,
        vy: 0,
        born: 1, // entry nodes are present from the start (mockup `fixed`)
        expanded: false,
        order: orderRef.current++,
        fetched: false,
      };
      nodes.push(node);
      byId.set(node.id, node);
    }

    const edges: SimEdge[] = snapshot.edges.map((e) => ({
      a: e.fromId,
      b: e.toId,
      src: e.source,
      str: e.strength,
    }));

    nodesRef.current = nodes;
    edgesRef.current = edges;
    byIdRef.current = byId;
    focusRef.current = null;
    neighRef.current.clear();
    hoveredRef.current = null;
    draggingRef.current = null;
    panningRef.current = false;
    alphaRef.current = 1;
    setInfoCard(null);
    setCanExpand(false);

    // When reduced motion is on, settle synchronously so the first paint is
    // at (near) equilibrium with no animation (mirrors mockup `settle()`).
    if (reduceRef.current) {
      runSettle();
    }
  }, [snapshot]);

  // ── External focus sync (ExploreView owns focusedNodeId). Keep the canvas
  // focus + info card in step when the prop changes (e.g. mini-rail click). ──
  useEffect(() => {
    if (focusedNodeId === focusRef.current) return;
    focusRef.current = focusedNodeId;
    recomputeNeigh();
    if (focusedNodeId) {
      const node = byIdRef.current.get(focusedNodeId);
      if (node) {
        openInfoFor(node);
        alphaRef.current = Math.max(alphaRef.current, 0.5);
        if (reduceRef.current) runSettle();
      } else {
        setInfoCard(null);
        setCanExpand(false);
      }
    } else {
      setInfoCard(null);
      setCanExpand(false);
    }
  }, [focusedNodeId]);

  // ── Helpers (stable refs to mutable state — declared as callbacks so the
  // canvas event handlers and rAF loop share one implementation). ──

  const radius = useCallback((n: SimNode): number => 4.5 + n.deg * 1.4, []);

  const recomputeNeigh = useCallback(() => {
    const neigh = neighRef.current;
    neigh.clear();
    const focus = focusRef.current;
    if (!focus) return;
    for (const e of edgesRef.current) {
      if (e.a === focus) neigh.add(e.b);
      if (e.b === focus) neigh.add(e.a);
    }
  }, []);

  const visible = useCallback((n: SimNode): boolean => {
    // The entry/expanded working set is already the scoped graph (filters are
    // applied server-side via the snapshot); always visible unless a future
    // facet hides it. Focus/neighbor are always shown.
    const focus = focusRef.current;
    if (focus && (n.id === focus || neighRef.current.has(n.id))) return true;
    return true;
  }, []);

  const edgeTouch = useCallback((a: string, b: string): boolean => {
    for (const e of edgesRef.current) {
      if ((e.a === a && e.b === b) || (e.a === b && e.b === a)) return true;
    }
    return false;
  }, []);

  // World → screen (mockup W2S).
  const w2s = useCallback((x: number, y: number): [number, number] => {
    const v = viewRef.current;
    return [x * v.s + v.tx, y * v.s + v.ty];
  }, []);

  // ── Physics tick — the mockup model, FLOORED so it survives a 200-node
  // vault (collision + alpha-decoupled charge/gravity; see the tuning block). ──
  const tick = useCallback(() => {
    const nodes = nodesRef.current;
    const edges = edgesRef.current;
    const byId = byIdRef.current;
    const dragging = draggingRef.current;
    const k = alphaRef.current;

    // Alpha-floored coefficients: at full cooling charge keeps CHARGE_REST and
    // gravity keeps GRAVITY_REST of their warm strength, so nodes stay spread
    // (charge) AND contained (gravity) instead of freezing mid-collapse.
    const chargeK = CHARGE * (CHARGE_REST + (1 - CHARGE_REST) * k);
    const gravK = GRAVITY * (GRAVITY_REST + (1 - GRAVITY_REST) * k);
    const centerK = CENTER_PULL * (GRAVITY_REST + (1 - GRAVITY_REST) * k);

    // Cluster gravity + mild center.
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n === dragging) continue;
      const c = CLUSTERS[n.cl];
      n.vx += (c.x - n.x) * gravK;
      n.vy += (c.y - n.y) * gravK;
      n.vx += -n.x * centerK;
      n.vy += -n.y * centerK;
    }

    // Charge repulsion (inverse-square, O(n²)) + collision in the SAME pass.
    // Collision is NOT scaled by alpha — it enforces a hard minimum separation
    // (rims + COLLIDE_PAD) that holds even after the sim cools, which is what
    // actually breaks the blob apart.
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = dx * dx + dy * dy + 0.01;
        const d = Math.sqrt(d2);
        const ux = dx / d;
        const uy = dy / d;
        let f = chargeK / d2;
        const minD = radius(a) + radius(b) + COLLIDE_PAD;
        if (d < minD) f += (minD - d) * COLLIDE_STRENGTH;
        if (a !== dragging) {
          a.vx += ux * f;
          a.vy += uy * f;
        }
        if (b !== dragging) {
          b.vx -= ux * f;
          b.vy -= uy * f;
        }
      }
    }

    // Link springs (kept alpha-scaled — settling pull, not a rest constraint).
    for (const e of edges) {
      const a = byId.get(e.a);
      const b = byId.get(e.b);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) + 0.01;
      const rest = 70 + (1 - e.str) * 60;
      const f = (d - rest) * 0.02 * k;
      const ux = dx / d;
      const uy = dy / d;
      if (a !== dragging) {
        a.vx += ux * f;
        a.vy += uy * f;
      }
      if (b !== dragging) {
        b.vx -= ux * f;
        b.vy -= uy * f;
      }
    }

    // Damping + integrate + entrance scale-in.
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n === dragging) continue;
      n.vx *= DAMPING;
      n.vy *= DAMPING;
      n.x += n.vx;
      n.y += n.vy;
      if (n.born < 1) n.born = Math.min(1, n.born + 0.08);
    }

    alphaRef.current *= 0.985;
    if (alphaRef.current < 0.02) alphaRef.current = 0.02;
  }, [radius]);

  // ── Synchronous settle (reduced-motion / instant). Mirrors mockup
  // `settle()`: run several ticks, snap alpha to floor, finish entrance. ──
  const runSettle = useCallback(() => {
    for (let i = 0; i < 6; i++) tick();
    alphaRef.current = 0.02;
    for (const n of nodesRef.current) n.born = 1;
  }, [tick]);

  // ── Render — copied faithfully from the mockup `draw()`. ──
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { w: W, h: H } = sizeRef.current;
    const nodes = nodesRef.current;
    const edges = edgesRef.current;
    const byId = byIdRef.current;
    const hovered = hoveredRef.current;
    const focus = focusRef.current;
    const neigh = neighRef.current;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = COLOR.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.font = "10px " + FONT;
    ctx.textAlign = "center";

    // Faint cluster labels.
    for (const key of Object.keys(CLUSTERS) as ClusterKey[]) {
      const c = CLUSTERS[key];
      const p = w2s(c.x, c.y - 110);
      ctx.fillStyle = "rgba(140,133,124,0.45)";
      ctx.fillText(c.label, p[0], p[1]);
    }

    // Edges (z-order under nodes). Provenance → line style; opacity ∝ strength.
    for (const e of edges) {
      const a = byId.get(e.a);
      const b = byId.get(e.b);
      if (!a || !b) continue;
      if (!visible(a) || !visible(b)) continue;
      const pa = w2s(a.x, a.y);
      const pb = w2s(b.x, b.y);
      const hot = focus && (e.a === focus || e.b === focus);
      const near = hovered && (e.a === hovered.id || e.b === hovered.id);
      ctx.beginPath();
      ctx.moveTo(pa[0], pa[1]);
      ctx.lineTo(pb[0], pb[1]);
      if (e.src === "inferred") ctx.setLineDash([4, 4]);
      else if (e.src === "agent" || e.src === "yaml" || e.src === "yaml_sync")
        ctx.setLineDash([1.5, 3]);
      else ctx.setLineDash([]);
      if (hot) {
        ctx.strokeStyle = "rgba(212,175,55,0.7)";
        ctx.lineWidth = 1.4;
      } else if (near) {
        ctx.strokeStyle = "rgba(216,210,198,0.5)";
        ctx.lineWidth = 1.1;
      } else if (hovered || focus) {
        ctx.strokeStyle = "rgba(72,68,62,0.5)";
        ctx.lineWidth = 0.7;
      } else {
        ctx.strokeStyle = "rgba(110,105,98," + (0.18 + e.str * 0.3) + ")";
        ctx.lineWidth = 0.7 + e.str * 0.6;
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Top-N hubs by global degree get an always-on label (the decluttered
    // replacement for the mockup's "every deg>=5 node"). Computed once/frame.
    const topDegreeIds = new Set<string>(
      nodes
        .slice()
        .sort((a, b) =>
          b.deg !== a.deg ? b.deg - a.deg : a.id.localeCompare(b.id),
        )
        .slice(0, LABEL_TOP_N)
        .map((n) => n.id),
    );
    const showAll = viewRef.current.s > LABEL_SHOW_ALL_ZOOM;

    // Nodes. Draw the circles; collect label candidates for a second,
    // collision-decluttered pass so labels never stack into illegible overlap.
    interface LabelCandidate {
      label: string;
      x: number;
      y: number;
      r: number;
      priority: number; // lower = placed first (claims space)
      isFocus: boolean;
      isHover: boolean;
    }
    const labelQueue: LabelCandidate[] = [];

    for (const n of nodes) {
      if (!visible(n)) continue;
      const p = w2s(n.x, n.y);
      const r = radius(n) * viewRef.current.s * (0.5 + 0.5 * n.born);
      const isFocus = n.id === focus;
      const isNeigh = neigh.has(n.id);
      const isHover = hovered != null && hovered.id === n.id;
      const faded =
        (hovered && !isHover && !edgeTouch(hovered.id, n.id)) ||
        (focus != null && !isFocus && !isNeigh);
      ctx.beginPath();
      ctx.arc(p[0], p[1], r, 0, 6.2832);
      if (isFocus) ctx.fillStyle = COLOR.gold;
      else if (isHover) ctx.fillStyle = COLOR.fg;
      else if (faded) ctx.fillStyle = "rgba(120,114,105,0.35)";
      else ctx.fillStyle = COLOR.cream;
      ctx.fill();
      if (isFocus) {
        ctx.beginPath();
        ctx.arc(p[0], p[1], r + 4, 0, 6.2832);
        ctx.strokeStyle = "rgba(212,175,55,0.45)";
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
      const eligible =
        isFocus ||
        isHover ||
        (focus != null && isNeigh) ||
        topDegreeIds.has(n.id) ||
        showAll;
      if (eligible && !faded) {
        const priority = isFocus
          ? 0
          : isHover
            ? 1
            : focus != null && isNeigh
              ? 2
              : 3;
        labelQueue.push({
          label: n.label,
          x: p[0],
          y: p[1] + r + 12,
          r,
          priority,
          isFocus,
          isHover,
        });
      }
    }

    // Label pass — priority order, occupied-rect declutter. Focus/hover always
    // draw (they're the user's current move); other labels skip if they would
    // collide with an already-placed one, except when zoomed past the reveal.
    labelQueue.sort((a, b) => a.priority - b.priority);
    const placed: Array<[number, number, number, number]> = [];
    const overlaps = (r: [number, number, number, number]) =>
      placed.some(
        (q) => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1],
      );
    for (const c of labelQueue) {
      const emphasized = c.isFocus || c.isHover;
      ctx.font = (emphasized ? "600 " : "") + "11px " + FONT;
      const halfW = ctx.measureText(c.label).width / 2 + 2;
      const rect: [number, number, number, number] = [
        c.x - halfW,
        c.y - 11,
        c.x + halfW,
        c.y + 4,
      ];
      const mustDraw = emphasized || showAll;
      if (!mustDraw && overlaps(rect)) continue;
      ctx.fillStyle = c.isFocus
        ? COLOR.gold
        : c.isHover
          ? COLOR.fg
          : "rgba(168,162,154,0.92)";
      ctx.fillText(c.label, c.x, c.y);
      placed.push(rect);
    }
  }, [edgeTouch, radius, visible, w2s]);

  // ── Pick (hit-test) — mockup `pick()`. ──
  const pick = useCallback(
    (mx: number, my: number): SimNode | null => {
      let best: SimNode | null = null;
      let bestD = Infinity;
      const bd = 18;
      for (const n of nodesRef.current) {
        if (!visible(n)) continue;
        const p = w2s(n.x, n.y);
        const d = Math.hypot(p[0] - mx, p[1] - my);
        if (d < bd + radius(n) * viewRef.current.s) {
          if (d < bestD) {
            best = n;
            bestD = d;
          }
        }
      }
      return best;
    },
    [radius, visible, w2s],
  );

  // ── Info card population (mirrors mockup `showInfo`). ──
  const openInfoFor = useCallback((n: SimNode) => {
    const srcs: Record<string, number> = {};
    for (const e of edgesRef.current) {
      if (e.a === n.id || e.b === n.id) {
        srcs[e.src] = (srcs[e.src] ?? 0) + 1;
      }
    }
    const provenance = Object.keys(srcs).map((s) => ({
      source: s === "yaml" || s === "yaml_sync" ? "yaml-sync" : s,
      count: srcs[s],
    }));
    setInfoCard({
      id: n.id,
      label: n.label,
      typeLabel: CLUSTER_TYPE_LABEL[n.cl],
      deg: n.deg,
      provenance,
    });
    // Expand offered when the node hasn't had its neighborhood fetched yet.
    setCanExpand(!n.fetched);
  }, []);

  // ── Click-to-expand 2-hop + LOD cap (TASK-009). ──
  const expand = useCallback(
    async (entityId: string) => {
      const target = byIdRef.current.get(entityId);
      if (!target || target.fetched) return;
      target.fetched = true; // optimistic — prevents double-fetch on rapid clicks
      setCanExpand(false);

      let neighborhood;
      try {
        neighborhood = await getSurroundingNeighborhood(entityId);
      } catch {
        target.fetched = false; // allow retry on failure
        return;
      }

      const byId = byIdRef.current;
      const edges = edgesRef.current;

      // Collect (id → best metadata) from the 2-hop payload. The neighborhood
      // returns raw edge rows; we synthesize graph nodes from the edge
      // endpoints (the snapshot already carried real names for entry nodes;
      // for brand-new ids we fall back to the id tail as a label).
      const newEdges: SimEdge[] = [];
      const seenNode = new Map<string, { label: string; cl: ClusterKey }>();

      const considerEdge = (
        fromId: string,
        toId: string,
        source: string,
        strength: number,
      ) => {
        // Dedupe edges by undirected endpoints + provenance source.
        const exists = edges.some(
          (e) =>
            ((e.a === fromId && e.b === toId) ||
              (e.a === toId && e.b === fromId)) &&
            e.src === source,
        );
        if (!exists) {
          newEdges.push({ a: fromId, b: toId, src: source, str: strength });
        }
        for (const id of [fromId, toId]) {
          if (!byId.has(id) && !seenNode.has(id)) {
            seenNode.set(id, {
              label: labelForId(id),
              cl: clusterKeyForId(id),
            });
          }
        }
      };

      for (const row of neighborhood.hop1) {
        considerEdge(row.fromId, row.toId, row.source, row.strength);
      }
      for (const parentId of Object.keys(neighborhood.hop2ByParent)) {
        for (const row of neighborhood.hop2ByParent[parentId]) {
          considerEdge(row.fromId, row.toId, row.source, row.strength);
        }
      }

      // Materialize the new nodes near the clicked node.
      const additions: SimNode[] = [];
      for (const [id, meta] of seenNode) {
        if (byId.has(id)) continue;
        const node: SimNode = {
          id,
          label: meta.label,
          cl: meta.cl,
          deg: 1,
          x: target.x + (seededJitter(id) - 0.5) * 30,
          y: target.y + (seededJitter(id + "y") - 0.5) * 30,
          vx: 0,
          vy: 0,
          born: reduceRef.current ? 1 : 0,
          expanded: true,
          order: orderRef.current++,
          fetched: false,
        };
        additions.push(node);
      }

      // ── LOD cap (spec §7a): if adding would exceed MAX_LIVE_NODES, evict the
      // oldest/most-distant non-focused EXPANDED nodes first. ──
      enforceLiveCap(additions.length, entityId);

      for (const node of additions) {
        nodesRef.current.push(node);
        byIdRef.current.set(node.id, node);
      }
      for (const e of newEdges) {
        // Only keep edges whose endpoints both survive the cap.
        if (byIdRef.current.has(e.a) && byIdRef.current.has(e.b)) {
          edgesRef.current.push(e);
        }
      }

      // Bump incident degree for the focus + its new neighbors so labels show.
      for (const e of newEdges) {
        const a = byIdRef.current.get(e.a);
        const b = byIdRef.current.get(e.b);
        if (a) a.deg = Math.max(a.deg, 1);
        if (b) b.deg = Math.max(b.deg, 1);
      }

      focusRef.current = entityId;
      recomputeNeigh();
      openInfoFor(target);
      alphaRef.current = 1;
      if (reduceRef.current) runSettle();
    },
    [openInfoFor, recomputeNeigh, runSettle],
  );

  // Evict oldest/most-distant non-focused EXPANDED nodes until there is room
  // for `incoming` new nodes under the cap. Never touches entry-snapshot nodes
  // or the focused node. Drops now-dangling edges. Eviction PLANNING is the
  // pure `planEviction` helper (unit-tested); this just applies the result.
  const enforceLiveCap = useCallback((incoming: number, focusId: string) => {
    const nodes = nodesRef.current;
    const evictIds = planEviction(nodes, incoming, focusId, MAX_LIVE_NODES);
    if (evictIds.size === 0) return;

    nodesRef.current = nodes.filter((n) => !evictIds.has(n.id));
    const byId = byIdRef.current;
    for (const id of evictIds) byId.delete(id);
    edgesRef.current = edgesRef.current.filter(
      (e) => byId.has(e.a) && byId.has(e.b),
    );
  }, []);

  // ── rAF loop + ResizeObserver + DPR handling. ──
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = rect.width;
      const h = rect.height || CANVAS_HEIGHT;
      sizeRef.current = { w, h, dpr };
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Center the world on first size (mockup `center()`).
      viewRef.current.tx = w / 2;
      viewRef.current.ty = h / 2;
    };

    resize();
    const ro = new ResizeObserver(() => resize());
    ro.observe(canvas);

    const loop = () => {
      if (!reduceRef.current) tick();
      draw();
      raf = requestAnimationFrame(loop);
    };
    // Reduced motion: settle once, then a static draw loop (no physics).
    if (reduceRef.current) runSettle();
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [draw, runSettle, tick]);

  // ── Pointer + wheel handlers. ──
  const onMouseMove = useCallback(
    (ev: React.MouseEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const r = canvas.getBoundingClientRect();
      const mx = ev.clientX - r.left;
      const my = ev.clientY - r.top;
      const view = viewRef.current;

      if (draggingRef.current) {
        const wx = (mx - view.tx) / view.s;
        const wy = (my - view.ty) / view.s;
        draggingRef.current.x = wx;
        draggingRef.current.y = wy;
        draggingRef.current.vx = 0;
        draggingRef.current.vy = 0;
        alphaRef.current = Math.max(alphaRef.current, 0.6);
        movedRef.current = true;
        return;
      }
      if (panningRef.current) {
        view.tx += mx - lastRef.current.x;
        view.ty += my - lastRef.current.y;
        lastRef.current = { x: mx, y: my };
        movedRef.current = true;
        return;
      }
      const h = pick(mx, my);
      if (h !== hoveredRef.current) {
        hoveredRef.current = h;
        canvas.style.cursor = h ? "pointer" : "grab";
      }
    },
    [pick],
  );

  const onMouseDown = useCallback(
    (ev: React.MouseEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const r = canvas.getBoundingClientRect();
      const mx = ev.clientX - r.left;
      const my = ev.clientY - r.top;
      movedRef.current = false;
      const h = pick(mx, my);
      if (h) {
        draggingRef.current = h;
        canvas.style.cursor = "grabbing";
      } else {
        panningRef.current = true;
        lastRef.current = { x: mx, y: my };
        canvas.style.cursor = "grabbing";
      }
    },
    [pick],
  );

  // mouseup is on window (mockup) so a drag that leaves the canvas still ends.
  useEffect(() => {
    const onUp = () => {
      const canvas = canvasRef.current;
      const dragging = draggingRef.current;
      if (dragging && !movedRef.current) {
        // Click on a node → focus + info + bubble to ExploreView.
        focusRef.current = dragging.id;
        recomputeNeigh();
        alphaRef.current = Math.max(alphaRef.current, 0.5);
        openInfoFor(dragging);
        onNodeClick(dragging.id);
      } else if (panningRef.current && !movedRef.current) {
        // Click on background → clear focus + close card.
        focusRef.current = null;
        neighRef.current.clear();
        setInfoCard(null);
        setCanExpand(false);
        if (focusedNodeIdRef.current) onNodeClick(focusedNodeIdRef.current);
      }
      draggingRef.current = null;
      panningRef.current = false;
      if (canvas) canvas.style.cursor = "grab";
    };
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, [onNodeClick, openInfoFor, recomputeNeigh]);

  // Keep a ref of the current external focus so the background-click handler
  // can toggle it off via onNodeClick (which toggles in ExploreView).
  const focusedNodeIdRef = useRef<string | null>(focusedNodeId);
  focusedNodeIdRef.current = focusedNodeId;

  const onWheel = useCallback((ev: React.WheelEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const r = canvas.getBoundingClientRect();
    const mx = ev.clientX - r.left;
    const my = ev.clientY - r.top;
    const view = viewRef.current;
    const f = ev.deltaY < 0 ? 1.12 : 0.89;
    const ns = Math.min(3, Math.max(0.45, view.s * f));
    const wx = (mx - view.tx) / view.s;
    const wy = (my - view.ty) / view.s;
    view.s = ns;
    view.tx = mx - wx * ns;
    view.ty = my - wy * ns;
  }, []);

  // ── Zoom / reset chrome controls. ──
  const zoomIn = useCallback(() => {
    viewRef.current.s = Math.min(3, viewRef.current.s * 1.2);
  }, []);
  const zoomOut = useCallback(() => {
    viewRef.current.s = Math.max(0.45, viewRef.current.s * 0.83);
  }, []);
  const reset = useCallback(() => {
    // Drop expanded nodes/edges, recenter, clear focus (mockup #og-reset).
    nodesRef.current = nodesRef.current.filter((n) => !n.expanded);
    const byId = byIdRef.current;
    byId.clear();
    for (const n of nodesRef.current) {
      byId.set(n.id, n);
      n.fetched = false;
    }
    edgesRef.current = edgesRef.current.filter(
      (e) => byId.has(e.a) && byId.has(e.b),
    );
    focusRef.current = null;
    hoveredRef.current = null;
    neighRef.current.clear();
    const { w, h } = sizeRef.current;
    viewRef.current = { s: 1, tx: w / 2, ty: h / 2 };
    alphaRef.current = 1;
    setInfoCard(null);
    setCanExpand(false);
    if (focusedNodeIdRef.current) onNodeClick(focusedNodeIdRef.current);
    if (reduceRef.current) runSettle();
  }, [onNodeClick, runSettle]);

  const closeInfo = useCallback(() => {
    setInfoCard(null);
    setCanExpand(false);
    focusRef.current = null;
    neighRef.current.clear();
    if (focusedNodeIdRef.current) onNodeClick(focusedNodeIdRef.current);
  }, [onNodeClick]);

  const handleAction = useCallback(() => {
    if (!infoCard) return;
    if (canExpand) {
      void expand(infoCard.id);
    } else {
      onOpenEntity?.(infoCard.id);
    }
  }, [canExpand, expand, infoCard, onOpenEntity]);

  const provenanceText = useMemo(() => {
    if (!infoCard) return "";
    if (infoCard.provenance.length === 0) return "no edges yet";
    return infoCard.provenance.map((p) => `${p.count} ${p.source}`).join(" · ");
  }, [infoCard]);

  // -------------------------------------------------------------------------
  // Render — canvas + overlay chrome (info card, legend, zoom controls).
  // -------------------------------------------------------------------------

  return (
    <div
      data-testid="fluid-memory-graph"
      className="relative w-full overflow-hidden border border-orion-border bg-orion-bg rounded-card"
      style={{ height: CANVAS_HEIGHT }}
    >
      <canvas
        ref={canvasRef}
        role="img"
        aria-label="Knowledge graph — fluid"
        className="block w-full cursor-grab"
        style={{ height: CANVAS_HEIGHT }}
        onMouseMove={onMouseMove}
        onMouseDown={onMouseDown}
        onWheel={onWheel}
      />

      {/* Info card (mockup #og-info) */}
      {infoCard && (
        <aside
          data-testid="fluid-graph-info-card"
          aria-label="Focused entity info"
          className="absolute top-3 left-3 w-[236px] bg-orion-surface border border-orion-border p-3 flex flex-col rounded-card"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[14px] font-medium text-orion-fg leading-tight">
              {infoCard.label}
            </span>
            <button
              type="button"
              onClick={closeInfo}
              aria-label="Close info card"
              className="text-orion-fg-faint hover:text-orion-fg-muted transition-colors text-[15px] leading-none"
            >
              ×
            </button>
          </div>
          <div className="text-[11px] text-orion-fg-muted mt-0.5">
            {infoCard.typeLabel} · {infoCard.deg} link
            {infoCard.deg === 1 ? "" : "s"}
          </div>
          <div className="text-[11px] text-orion-fg-muted mt-2.5 pt-2 border-t border-orion-border-muted leading-relaxed">
            <span className="text-orion-fg-faint">Provenance</span>
            <br />
            {provenanceText}
          </div>
          <button
            type="button"
            onClick={handleAction}
            className="mt-2.5 text-[12px] text-orion-gold text-left hover:opacity-80 transition-opacity"
          >
            {canExpand ? "⤢ expand neighborhood" : "↳ open in chat"}
          </button>
        </aside>
      )}

      {/* Provenance legend (mockup .legend) */}
      <div
        aria-hidden="true"
        className="absolute bottom-3 left-3 flex flex-col gap-1.5 text-[11px] text-orion-fg-muted"
      >
        <div className="flex items-center gap-2">
          <span
            className="inline-block w-[22px] border-t-[1.5px] border-solid"
            style={{ borderColor: COLOR.edgeMuted }}
          />
          user link
        </div>
        <div className="flex items-center gap-2">
          <span
            className="inline-block w-[22px] border-t-[1.5px] border-dashed"
            style={{ borderColor: COLOR.edgeMuted }}
          />
          inferred
        </div>
        <div className="flex items-center gap-2">
          <span
            className="inline-block w-[22px] border-t-[1.5px] border-dotted"
            style={{ borderColor: COLOR.edgeMuted }}
          />
          agent / yaml-sync
        </div>
      </div>

      {/* Zoom / reset controls (mockup .controls) */}
      <div className="absolute bottom-3 right-3 flex gap-1.5">
        <button
          type="button"
          onClick={reset}
          title="Reset"
          aria-label="Reset view"
          className="w-[30px] h-[30px] bg-orion-surface border border-orion-border text-orion-fg-muted hover:text-orion-gold hover:border-orion-gold/35 transition-colors rounded-2 text-[15px] leading-none"
        >
          ⟲
        </button>
        <button
          type="button"
          onClick={zoomIn}
          title="Zoom in"
          aria-label="Zoom in"
          className="w-[30px] h-[30px] bg-orion-surface border border-orion-border text-orion-fg-muted hover:text-orion-gold hover:border-orion-gold/35 transition-colors rounded-2 text-[16px] leading-none"
        >
          +
        </button>
        <button
          type="button"
          onClick={zoomOut}
          title="Zoom out"
          aria-label="Zoom out"
          className="w-[30px] h-[30px] bg-orion-surface border border-orion-border text-orion-fg-muted hover:text-orion-gold hover:border-orion-gold/35 transition-colors rounded-2 text-[16px] leading-none"
        >
          −
        </button>
      </div>
    </div>
  );
}
