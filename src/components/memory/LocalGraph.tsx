/**
 * <LocalGraph /> — 2-hop radial SVG of a focus entity's neighborhood.
 *
 * ISS-20260419-019 T3. Pure inline SVG — no graph library. Layout is
 * computed upstream by `computeLocalGraphLayout` (pure, deterministic)
 * via `buildLocalGraphData(entityId)`.
 *
 * Visual contract:
 *   • 1200×720 viewBox, focus at (700, 400)
 *   • Ring 1 at r=170, ring 2 at r=310 (both shown as dashed guides)
 *   • 4 sector labels: depends on ↑ · references → · ↓ spawned from /
 *     related to · ← belongs to
 *   • Edges drawn BEFORE nodes (z-order), arrow markers, 1-hop solid
 *     strong stroke, 2-hop faint stroke
 *   • Nodes sized by degree (via layout result)
 *   • Node shape per PARA: project=gold-soft, area=bg-3, resource=bg-2,
 *     archive=bg-1, unknown=dashed
 *   • Hover tooltip (top-right), keyboard hint (bottom-right)
 *   • Empty state when only focus survives
 *
 * Design tokens: CSS variables from design-system/styles/globals.css —
 * NEVER raw Tailwind colors. No italics. No rounded-*.
 *
 * Keyboard nav:
 *   • j / k   — walk 1-hop ring
 *   • Shift+j / Shift+k — walk 2-hop ring
 *   • ⏎       — navigate to focused node
 *   • f       — refocus graph on hovered node
 *   • esc     — exit (onBack)
 */

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildLocalGraphData } from "@/lib/memory/buildLocalGraphData";
import type { LayoutNode, LayoutResult } from "@/lib/memory/localGraph";
import type { ParaKind } from "@/lib/memory/resolveEntity";

// ----------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------

export interface LocalGraphProps {
  entityId: string;
  /** Navigate to a neighbor. If omitted, a `orion:navigate-entity` CustomEvent fires. */
  onNavigate?: (paraType: ParaKind, id: string) => void;
  /** Called on Escape — usually `router.back()`. */
  onBack?: () => void;
  /** Optional override for tests to skip the async fetch. */
  layoutOverride?: LayoutResult;
}

// ----------------------------------------------------------------------------
// Node shape helpers — mirror the mockup stroke/fill tokens per PARA type.
// ----------------------------------------------------------------------------

type NodeShape = {
  fill: string;
  stroke: string;
  strokeOpacity?: number;
  strokeDasharray?: string;
};

function shapeForNode(node: LayoutNode): NodeShape {
  if (node.ring === 0) {
    return {
      fill: "var(--gold-soft)",
      stroke: "var(--gold)",
    };
  }
  switch (node.paraType) {
    case "project":
      return {
        fill: "var(--gold-soft)",
        stroke: "rgba(212,175,55,0.4)",
      };
    case "area":
      return { fill: "var(--bg-3)", stroke: "var(--border-strong)" };
    case "resource":
    case "contact":
      return { fill: "var(--bg-2)", stroke: "var(--fg-4)" };
    case "archive":
      return {
        fill: "var(--bg-1)",
        stroke: "var(--fg-4)",
        strokeOpacity: 0.5,
      };
    case "unknown":
    default:
      return {
        fill: "var(--bg-2)",
        stroke: "var(--fg-4)",
        strokeDasharray: "2 2",
      };
  }
}

/** Relative label position so text doesn't collide with the focus. */
function labelOffset(
  node: LayoutNode,
  focus: { x: number; y: number },
): { x: number; y: number; anchor: "start" | "middle" | "end" } {
  const dx = node.x - focus.x;
  const dy = node.y - focus.y;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);

  // Vertical-dominant → label above/below
  if (absDy > absDx * 1.2) {
    return {
      x: node.x,
      y: dy < 0 ? node.y - (node.r + 8) : node.y + (node.r + 16),
      anchor: "middle",
    };
  }
  // Horizontal-dominant → label to the side
  if (dx >= 0) {
    return {
      x: node.x + (node.r + 8),
      y: node.y + 4,
      anchor: "start",
    };
  }
  return {
    x: node.x - (node.r + 8),
    y: node.y + 4,
    anchor: "end",
  };
}

// ----------------------------------------------------------------------------
// Component
// ----------------------------------------------------------------------------

export function LocalGraph({
  entityId,
  onNavigate,
  onBack,
  layoutOverride,
}: LocalGraphProps) {
  const [layout, setLayout] = useState<LayoutResult | null>(
    layoutOverride ?? null,
  );
  const [loading, setLoading] = useState(!layoutOverride);
  const [hasError, setHasError] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // --------------------------------------------------------------------------
  // Fetch layout
  // --------------------------------------------------------------------------
  useEffect(() => {
    if (layoutOverride) {
      setLayout(layoutOverride);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setHasError(false);
    buildLocalGraphData(entityId)
      .then((r) => {
        if (!cancelled) {
          setLayout(r);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasError(true);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [entityId, layoutOverride]);

  // --------------------------------------------------------------------------
  // Derived collections for keyboard nav
  // --------------------------------------------------------------------------
  const ring1 = useMemo(
    () => layout?.nodes.filter((n) => n.ring === 1) ?? [],
    [layout],
  );
  const ring2 = useMemo(
    () => layout?.nodes.filter((n) => n.ring === 2) ?? [],
    [layout],
  );

  const navigate = useCallback(
    (node: LayoutNode) => {
      if (onNavigate) {
        onNavigate(node.paraType, node.id);
      } else if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("orion:navigate-entity", {
            detail: { paraType: node.paraType, id: node.id },
          }),
        );
      }
    },
    [onNavigate],
  );

  // --------------------------------------------------------------------------
  // Keyboard
  // --------------------------------------------------------------------------
  useEffect(() => {
    if (!layout) return;

    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }

      const useRing2 = e.shiftKey;
      const ring = useRing2 ? ring2 : ring1;
      if (
        ring.length === 0 &&
        (e.key === "j" || e.key === "J" || e.key === "k" || e.key === "K")
      )
        return;

      if (e.key === "j" || e.key === "J") {
        e.preventDefault();
        const currentIdx = focusedId
          ? ring.findIndex((n) => n.id === focusedId)
          : -1;
        const next = ring[(currentIdx + 1) % ring.length];
        if (next) setFocusedId(next.id);
        return;
      }
      if (e.key === "k" || e.key === "K") {
        e.preventDefault();
        const currentIdx = focusedId
          ? ring.findIndex((n) => n.id === focusedId)
          : 0;
        const prev = ring[(currentIdx - 1 + ring.length) % ring.length];
        if (prev) setFocusedId(prev.id);
        return;
      }
      if (e.key === "Enter") {
        if (!focusedId) return;
        e.preventDefault();
        const node = layout?.nodes.find((n) => n.id === focusedId);
        if (node) navigate(node);
        return;
      }
      if (e.key === "f" || e.key === "F") {
        if (!hoveredId) return;
        e.preventDefault();
        const node = layout?.nodes.find((n) => n.id === hoveredId);
        if (node) navigate(node);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        onBack?.();
        return;
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [layout, ring1, ring2, focusedId, hoveredId, navigate, onBack]);

  // --------------------------------------------------------------------------
  // Tooltip derivation
  // --------------------------------------------------------------------------
  const hoveredNode = useMemo(() => {
    if (!layout || !hoveredId) return null;
    return layout.nodes.find((n) => n.id === hoveredId) ?? null;
  }, [layout, hoveredId]);

  const hoveredEdge = useMemo(() => {
    if (!layout || !hoveredId) return null;
    return (
      layout.edges.find((e) => e.toId === hoveredId) ??
      layout.edges.find((e) => e.fromId === hoveredId) ??
      null
    );
  }, [layout, hoveredId]);

  // --------------------------------------------------------------------------
  // Render
  // --------------------------------------------------------------------------
  if (loading) {
    return (
      <div
        ref={rootRef}
        data-testid="local-graph-loading"
        style={canvasWrapStyle}
      >
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--fg-3)",
            fontSize: 12,
          }}
        >
          <span
            className="animate-spin"
            aria-label="Loading graph"
            style={{
              width: 14,
              height: 14,
              border: "1.5px solid var(--border-strong)",
              borderTopColor: "var(--gold)",
              display: "inline-block",
              marginRight: 10,
            }}
          />
          Loading connections…
        </div>
      </div>
    );
  }

  if (hasError) {
    return (
      <div
        ref={rootRef}
        data-testid="local-graph-error"
        style={canvasWrapStyle}
      >
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--fg-3)",
            fontSize: 12,
          }}
        >
          Could not load connections. The graph will refresh on the next
          enrichment pass.
        </div>
      </div>
    );
  }

  if (!layout) return null;

  const isEmpty = layout.nodes.length === 1;

  return (
    <div ref={rootRef} data-testid="local-graph" style={canvasWrapStyle}>
      <svg
        data-testid="local-graph-svg"
        viewBox={`0 0 ${layout.viewBox.width} ${layout.viewBox.height}`}
        preserveAspectRatio="xMidYMid meet"
        aria-label="2-hop local graph"
        style={{
          display: "block",
          width: "100%",
          height: 640,
          maxHeight: 720,
        }}
      >
        <defs>
          <marker
            id="lg-arrow"
            viewBox="0 0 10 10"
            refX={9}
            refY={5}
            markerWidth={5}
            markerHeight={5}
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 9 5 L 0 9 z" fill="var(--stroke-edge-strong)" />
          </marker>
          <marker
            id="lg-arrow-faint"
            viewBox="0 0 10 10"
            refX={9}
            refY={5}
            markerWidth={5}
            markerHeight={5}
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 9 5 L 0 9 z" fill="var(--stroke-edge)" />
          </marker>
        </defs>

        {/* Sector labels */}
        <text
          data-testid="lg-label-depends"
          x={700}
          y={60}
          textAnchor="middle"
          style={arcLabelStyle}
        >
          depends on ↑
        </text>
        <text
          data-testid="lg-label-refs"
          x={1110}
          y={394}
          textAnchor="end"
          style={arcLabelStyle}
        >
          references →
        </text>
        <text
          data-testid="lg-label-related"
          x={700}
          y={700}
          textAnchor="middle"
          style={arcLabelStyle}
        >
          ↓ spawned from · related to
        </text>
        <text
          data-testid="lg-label-belongs"
          x={290}
          y={394}
          textAnchor="start"
          style={arcLabelStyle}
        >
          ← belongs to
        </text>

        {/* Ring guides */}
        <circle
          data-testid="lg-ring1"
          cx={layout.focus.x}
          cy={layout.focus.y}
          r={layout.ring1.r}
          fill="none"
          stroke="var(--stroke-edge)"
          strokeDasharray="2 4"
          strokeOpacity={0.3}
        />
        <circle
          data-testid="lg-ring2"
          cx={layout.focus.x}
          cy={layout.focus.y}
          r={layout.ring2.r}
          fill="none"
          stroke="var(--stroke-edge)"
          strokeDasharray="2 4"
          strokeOpacity={0.2}
        />

        {/* Edges */}
        {layout.edges.map((e) => {
          const from = layout.nodes.find((n) => n.id === e.fromId);
          const to = layout.nodes.find((n) => n.id === e.toId);
          if (!from || !to) return null;
          const strong = e.hop === 1;
          return (
            <line
              key={`${e.fromId}->${e.toId}`}
              data-testid="lg-edge"
              data-hop={e.hop}
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke={
                strong ? "var(--stroke-edge-strong)" : "var(--stroke-edge)"
              }
              strokeWidth={strong ? 1.2 : 1}
              markerEnd={strong ? "url(#lg-arrow)" : "url(#lg-arrow-faint)"}
            />
          );
        })}

        {/* Nodes */}
        {layout.nodes.map((node) => {
          const shape = shapeForNode(node);
          const label = labelOffset(node, layout.focus);
          const focused = node.id === focusedId;
          const hovered = node.id === hoveredId;
          return (
            <g
              key={node.id}
              data-testid="lg-node"
              data-para-type={node.paraType}
              data-ring={node.ring}
              data-node-id={node.id}
              style={{ cursor: "pointer" }}
              onMouseEnter={() => setHoveredId(node.id)}
              onMouseLeave={() => setHoveredId(null)}
              onClick={() => navigate(node)}
            >
              <circle
                cx={node.x}
                cy={node.y}
                r={node.r}
                fill={shape.fill}
                stroke={shape.stroke}
                strokeWidth={node.ring === 0 ? 2 : focused || hovered ? 1.6 : 1}
                strokeOpacity={shape.strokeOpacity}
                strokeDasharray={shape.strokeDasharray}
              />
              {node.ring === 0 && (
                <circle
                  cx={node.x}
                  cy={node.y}
                  r={9}
                  fill="var(--gold)"
                  pointerEvents="none"
                />
              )}
              <text
                x={label.x}
                y={label.y}
                textAnchor={label.anchor}
                style={{
                  fontFamily: "inherit",
                  fontSize: node.ring === 0 ? 13 : node.ring === 1 ? 11 : 10,
                  fontWeight: node.ring === 0 ? 600 : 400,
                  fill:
                    node.ring === 0
                      ? "var(--fg)"
                      : node.ring === 1
                        ? "var(--fg-2)"
                        : "var(--fg-3)",
                  pointerEvents: "none",
                }}
              >
                {node.name}
              </text>
            </g>
          );
        })}
      </svg>

      {/* Empty state overlay */}
      {isEmpty && (
        <div
          data-testid="local-graph-empty"
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            pointerEvents: "none",
          }}
        >
          <div style={{ fontSize: 13, color: "var(--fg-2)" }}>
            No connections yet. The enrichment pass runs every 6h.
          </div>
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              style={{
                fontSize: 11.5,
                color: "var(--gold)",
                background: "transparent",
                border: "none",
                cursor: "pointer",
                fontFamily: "inherit",
                pointerEvents: "auto",
              }}
            >
              Back ›
            </button>
          )}
        </div>
      )}

      {/* Tooltip */}
      {hoveredNode && !isEmpty && (
        <div
          data-testid="local-graph-tip"
          role="tooltip"
          style={{
            position: "absolute",
            top: 190,
            left: 840,
            width: 240,
            background: "var(--bg-2)",
            border: "1px solid var(--border-strong)",
            padding: "12px 14px",
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              justifyContent: "space-between",
              marginBottom: 6,
            }}
          >
            <span
              data-testid="tip-name"
              style={{
                fontSize: 13,
                fontWeight: 500,
                color: "var(--fg)",
              }}
            >
              {hoveredNode.name}
            </span>
            <span
              data-testid="tip-edge"
              style={{
                fontSize: 10,
                color: "var(--fg-3)",
                letterSpacing: "0.04em",
              }}
            >
              {hoveredEdge?.edgeType ?? hoveredNode.edgeType ?? "focus"}
            </span>
          </div>
          <div
            style={{
              fontSize: 11.5,
              color: "var(--fg-3)",
              lineHeight: 1.45,
            }}
          >
            {hoveredNode.paraType === "unknown"
              ? "Unresolved entity. May have been deleted or renamed."
              : `${paraLabel(hoveredNode.paraType)} · ${hoveredNode.degree} connection${hoveredNode.degree === 1 ? "" : "s"}`}
          </div>
          <div
            style={{
              marginTop: 8,
              paddingTop: 8,
              borderTop: "1px solid var(--border)",
              fontSize: 10.5,
              color: "var(--fg-4)",
            }}
          >
            <kbd style={kbdStyle}>⏎</kbd> open · <kbd style={kbdStyle}>f</kbd>{" "}
            refocus
          </div>
        </div>
      )}

      {/* Keyboard hint */}
      {!isEmpty && (
        <div
          data-testid="local-graph-kbd"
          style={{
            position: "absolute",
            right: 20,
            bottom: 20,
            fontSize: 10.5,
            color: "var(--fg-4)",
          }}
        >
          <kbd style={kbdStyle}>j</kbd> <kbd style={kbdStyle}>k</kbd> walk ·{" "}
          <kbd style={kbdStyle}>⏎</kbd> open · <kbd style={kbdStyle}>esc</kbd>{" "}
          exit
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------
// Styles
// ----------------------------------------------------------------------------

const canvasWrapStyle: React.CSSProperties = {
  position: "relative",
  background: "var(--bg-1)",
  border: "1px solid var(--border)",
  padding: 16,
  minHeight: 660,
};

const arcLabelStyle: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  letterSpacing: "0.14em",
  textTransform: "uppercase",
  fill: "var(--fg-4)",
  fontFamily: "inherit",
};

const kbdStyle: React.CSSProperties = {
  fontFamily: "inherit",
  fontSize: 10,
  padding: "1px 5px",
  background: "var(--bg-2)",
  color: "var(--fg-3)",
  border: "1px solid var(--border)",
};

function paraLabel(kind: ParaKind): string {
  switch (kind) {
    case "project":
      return "Project";
    case "area":
      return "Area";
    case "resource":
      return "Resource";
    case "contact":
      return "Contact";
    case "archive":
      return "Archive";
    case "unknown":
    default:
      return "Entity";
  }
}
