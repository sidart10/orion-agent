/**
 * <ExploreNodeInfoCard /> — pinned info card for the focused node
 * (ISS-20260419-018 / S-7 T6).
 *
 * Floats at viewport-corner (NOT following the cursor) so the card doesn't
 * jump around during navigation. Shows:
 *
 *   • Entity name (H4, Inter 16px — not Cardo, since Cardo is reserved for
 *     the page H1 "Explore" per DESIGN.md)
 *   • PARA pill
 *   • Top 3 connections (by degree)
 *   • One gold "Open" button — THE single gold action for this page (the
 *     AI-WITH-You accept seam).
 *
 * Design tokens only, no italics, no mono, no rounded corners.
 */

"use client";

import type { JSX } from "react";
import { useMemo } from "react";

import { Button } from "@/components/ui";
import type { MemoryGraphSnapshot, GraphNode } from "@/lib/memory/graph";
import { cn } from "@/lib/utils";

export interface ExploreNodeInfoCardProps {
  snapshot: MemoryGraphSnapshot;
  focusedNodeId: string;
  onOpen: (entityId: string) => void;
  onClose: () => void;
}

export function ExploreNodeInfoCard({
  snapshot,
  focusedNodeId,
  onOpen,
  onClose,
}: ExploreNodeInfoCardProps): JSX.Element | null {
  const node = snapshot.nodes.find((n) => n.entityId === focusedNodeId);

  const topConnections = useMemo(() => {
    if (!node) return [];
    // Collect neighbour ids for this focus node, count by how many edges
    // tie them to the focus (usually 1 — covers the multi-edge future).
    const counts = new Map<string, number>();
    for (const e of snapshot.edges) {
      if (e.fromId === focusedNodeId) {
        counts.set(e.toId, (counts.get(e.toId) ?? 0) + 1);
      } else if (e.toId === focusedNodeId) {
        counts.set(e.fromId, (counts.get(e.fromId) ?? 0) + 1);
      }
    }
    const idToNode = new Map(snapshot.nodes.map((n) => [n.entityId, n]));
    const rows: Array<{ node: GraphNode; hits: number }> = [];
    for (const [id, hits] of counts) {
      const neighbour = idToNode.get(id);
      if (neighbour) rows.push({ node: neighbour, hits });
    }
    rows.sort((a, b) => {
      if (b.node.degree !== a.node.degree) {
        return b.node.degree - a.node.degree;
      }
      return a.node.entityName.localeCompare(b.node.entityName);
    });
    return rows.slice(0, 3);
  }, [snapshot, focusedNodeId, node]);

  if (!node) return null;

  return (
    <aside
      data-testid="explore-node-info-card"
      aria-label="Focused entity info"
      className={cn(
        "absolute top-4 right-4 w-[300px]",
        "bg-orion-surface border border-orion-border",
        "p-4 flex flex-col gap-3",
        "shadow-sm",
      )}
    >
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-orion-fg-faint">
          Selected
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close info card"
          className="text-orion-fg-muted hover:text-orion-fg transition-colors text-[16px] leading-none"
        >
          ×
        </button>
      </div>

      <div className="flex flex-col gap-2">
        <h4 className="text-[16px] font-semibold text-orion-fg leading-tight">
          {node.entityName}
        </h4>
        <div className="flex items-center gap-2 text-[11.5px] text-orion-fg-muted">
          <span
            className={cn(
              "px-2 py-0.5 text-[10px] font-semibold uppercase",
              "bg-orion-bg-tertiary border border-orion-border",
              "tracking-[0.1em] text-orion-fg-muted",
            )}
          >
            {typeof node.paraCategory === "string"
              ? node.paraCategory
              : "Unfiled"}
          </span>
          <span>·</span>
          <span>
            {node.degree} connection{node.degree === 1 ? "" : "s"}
          </span>
        </div>
      </div>

      {topConnections.length > 0 && (
        <>
          <div className="h-px bg-orion-border-muted" />
          <div className="flex flex-col gap-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-orion-fg-faint">
              Most connected to
            </div>
            {topConnections.map((row) => (
              <div
                key={row.node.entityId}
                className="flex items-center justify-between text-[12px] text-orion-fg-muted"
              >
                <span className="truncate pr-2">{row.node.entityName}</span>
                <span className="text-orion-fg-faint tabular-nums">
                  {row.node.degree}
                </span>
              </div>
            ))}
          </div>
        </>
      )}

      {/* The one gold action per view — AI-WITH-You accept seam */}
      <Button variant="default" onClick={() => onOpen(focusedNodeId)}>
        Open
      </Button>
    </aside>
  );
}
