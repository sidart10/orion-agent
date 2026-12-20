/**
 * <ExploreGraphSvg /> — bird's-eye SVG rendering of the global graph
 * (ISS-20260419-018 / S-7 T5).
 *
 * Pure inline SVG — no library. Layout is computed upstream by
 * `computeGlobalGraphLayout` in `@/lib/memory/graphLayout` (deterministic).
 *
 * Visual contract:
 *   • 1440×880 viewBox, 5 PARA cluster regions with faint tints + labels
 *   • Edges rendered before nodes (z-order), thin orion-border-muted lines,
 *     opacity scaled by endpoint degree (more-connected edges stand out)
 *   • Nodes: circles sized by degree, filled by PARA category
 *   • Focus node: gold ring at --gold-soft
 *
 * Design tokens only (no raw Tailwind colors, no italics, no rounded-*).
 */

"use client";

import type { JSX } from "react";
import { useMemo } from "react";

import type { GraphEdge, MemoryGraphSnapshot } from "@/lib/memory/graph";
import {
  VIEWPORT,
  computeGlobalGraphLayout,
  type NodePosition,
} from "@/lib/memory/graphLayout";

export interface ExploreGraphSvgProps {
  snapshot: MemoryGraphSnapshot;
  focusedNodeId: string | null;
  onNodeClick: (entityId: string) => void;
}

// ---------------------------------------------------------------------------
// Node fill + stroke per PARA category (mirrors the mockup tokens)
// ---------------------------------------------------------------------------

function paraFill(para: string | null): string {
  switch (para) {
    case "Projects":
      return "var(--gold-soft)";
    case "Areas":
      return "var(--bg-3)";
    case "Resources":
      return "var(--bg-2)";
    case "Archive":
      return "var(--bg-1)";
    case "Inbox":
      return "var(--bg-2)";
    default:
      return "var(--bg-1)";
  }
}

function paraStroke(para: string | null): string {
  switch (para) {
    case "Projects":
      return "rgba(212,175,55,0.4)";
    case "Areas":
    case "Resources":
      return "var(--border-strong)";
    case "Archive":
      return "var(--fg-4)";
    case "Inbox":
      return "var(--border)";
    default:
      return "var(--border)";
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ExploreGraphSvg({
  snapshot,
  focusedNodeId,
  onNodeClick,
}: ExploreGraphSvgProps): JSX.Element {
  const layout = useMemo(() => computeGlobalGraphLayout(snapshot), [snapshot]);

  // Lookup from entityId → position for fast edge-endpoint resolution.
  const posById = useMemo(() => {
    const map = new Map<string, NodePosition>();
    for (const p of layout.nodePositions) map.set(p.entityId, p);
    return map;
  }, [layout]);

  // Lookup from entityId → node meta (for paraCategory, name, degree).
  const nodeById = useMemo(() => {
    const map = new Map<string, MemoryGraphSnapshot["nodes"][number]>();
    for (const n of snapshot.nodes) map.set(n.entityId, n);
    return map;
  }, [snapshot]);

  const maxDegree = useMemo(
    () => snapshot.nodes.reduce((m, n) => (n.degree > m ? n.degree : m), 0),
    [snapshot],
  );

  const visibleEdges = useMemo(
    () =>
      snapshot.edges.filter(
        (e) => posById.has(e.fromId) && posById.has(e.toId),
      ),
    [snapshot, posById],
  );

  return (
    <svg
      role="img"
      aria-label="Knowledge graph"
      viewBox={`0 0 ${VIEWPORT.width} ${VIEWPORT.height}`}
      preserveAspectRatio="xMidYMid meet"
      className="block w-full h-auto"
      style={{
        background: "var(--bg-1)",
        border: "1px solid var(--border)",
      }}
    >
      {/* Cluster regions (faint tint + dashed outline + text label) */}
      <g className="regions">
        {layout.clusters.map((cluster) => (
          <g key={cluster.paraCategory}>
            <rect
              x={cluster.bounds.x}
              y={cluster.bounds.y}
              width={cluster.bounds.width}
              height={cluster.bounds.height}
              fill="var(--region-tint, rgba(255,255,255,0.018))"
              stroke="var(--region-stroke, rgba(255,255,255,0.06))"
              strokeDasharray="3 3"
              strokeWidth={1}
            />
            <text
              x={cluster.bounds.x + 14}
              y={cluster.bounds.y + 22}
              fontSize={11}
              fontWeight={600}
              letterSpacing="0.12em"
              fill="var(--fg-3)"
              style={{ textTransform: "uppercase" }}
            >
              {cluster.label}
            </text>
          </g>
        ))}
      </g>

      {/* Edges */}
      <g className="edges">
        {visibleEdges.map((edge, i) => (
          <ExploreEdgeLine
            key={`${edge.fromId}::${edge.toId}::${edge.edgeType}::${i}`}
            edge={edge}
            from={posById.get(edge.fromId)!}
            to={posById.get(edge.toId)!}
            maxDegree={maxDegree}
            fromDegree={nodeById.get(edge.fromId)?.degree ?? 0}
            toDegree={nodeById.get(edge.toId)?.degree ?? 0}
          />
        ))}
      </g>

      {/* Nodes */}
      <g className="nodes">
        {layout.nodePositions.map((pos) => {
          const node = nodeById.get(pos.entityId);
          if (!node) return null;
          const isFocused = focusedNodeId === pos.entityId;
          return (
            <g
              key={pos.entityId}
              data-node-id={pos.entityId}
              onClick={() => onNodeClick(pos.entityId)}
              style={{ cursor: "pointer" }}
            >
              {/* Focus ring (gold-soft), rendered under the node circle */}
              {isFocused && (
                <circle
                  cx={pos.x}
                  cy={pos.y}
                  r={pos.radius + 6}
                  fill="var(--gold-soft, rgba(212,175,55,0.12))"
                  stroke="var(--orion-gold, #D4AF37)"
                  strokeOpacity={0.6}
                  strokeWidth={1.5}
                />
              )}
              <circle
                cx={pos.x}
                cy={pos.y}
                r={pos.radius}
                fill={paraFill(
                  typeof node.paraCategory === "string"
                    ? node.paraCategory
                    : null,
                )}
                stroke={paraStroke(
                  typeof node.paraCategory === "string"
                    ? node.paraCategory
                    : null,
                )}
                strokeWidth={1}
              />
              {/* Show label only for hub nodes (degree in top half) to avoid clutter */}
              {node.degree >= maxDegree * 0.5 && node.degree > 0 && (
                <text
                  x={pos.x + pos.radius + 6}
                  y={pos.y + 4}
                  fontSize={11}
                  fill={isFocused ? "var(--fg)" : "var(--fg-2)"}
                  fontWeight={isFocused ? 600 : 500}
                >
                  {node.entityName}
                </text>
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Edge rendering — opacity by degree (not strength; strength is uniform today)
// ---------------------------------------------------------------------------

function ExploreEdgeLine({
  edge,
  from,
  to,
  maxDegree,
  fromDegree,
  toDegree,
}: {
  edge: GraphEdge;
  from: NodePosition;
  to: NodePosition;
  maxDegree: number;
  fromDegree: number;
  toDegree: number;
}): JSX.Element {
  // Opacity scaled by the heavier endpoint's degree — so edges between hubs
  // stand out visually without relying on the uniform strength=0.5 value.
  const avg = (fromDegree + toDegree) / 2;
  const opacity =
    maxDegree > 0 ? Math.min(0.36, 0.08 + (avg / maxDegree) * 0.28) : 0.18;

  // Inferred edges get a faint dash to match the mockup's provenance cue.
  const dasharray = edge.source === "inferred" ? "3 2" : undefined;

  return (
    <line
      x1={from.x}
      y1={from.y}
      x2={to.x}
      y2={to.y}
      stroke="var(--stroke-edge, rgba(255,255,255,0.12))"
      strokeOpacity={opacity}
      strokeWidth={1}
      strokeDasharray={dasharray}
    />
  );
}
