/**
 * <SurroundingPopover /> (ISS-20260419-021 / S-6)
 *
 * The quiet editorial popover that appears on hover of an entity mention
 * (`span[data-entity-id]`). Renders a 50-70 word prose summary of the
 * 2-hop neighborhood around the entity, with two AI-WITH-You seams:
 *
 *   - Pin:        saves the prose as a memory chunk (source='user_pinned_surrounding')
 *   - Regenerate: bypasses cache + forces a fresh LLM call
 *
 * This component is purely presentational — it is mounted and positioned
 * by <GlobalSurroundingPopoverHost /> which listens for global mouseenter
 * events on entity spans and owns the 300ms / 200ms hover timers.
 *
 * Token rules: NO italics (BRAND rule_no_italics), Cardo forbidden here,
 * gold only on the `Open` link.
 */

"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, Pin, RefreshCw } from "lucide-react";

import type { NeighborhoodProseResult } from "@/lib/memory/neighborhoodProse";
import type { ParaKind } from "@/lib/memory/resolveEntity";

export type SurroundingPopoverState =
  | { kind: "loading" }
  | { kind: "ready"; result: NeighborhoodProseResult }
  | { kind: "error"; message: string };

export interface SurroundingPopoverProps {
  entityId: string;
  entityName: string;
  entityKind: ParaKind | string;
  state: SurroundingPopoverState;
  /** Rect of the trigger element in viewport coords (e.getBoundingClientRect). */
  anchorRect: DOMRect | null;
  onOpen: () => void;
  onPin: () => void;
  onRegenerate: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}

/** Tiny parser: renders `**tokens**` as <strong>. No other markdown. */
function renderProse(prose: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const parts = prose.split(/(\*\*[^*]+\*\*)/g);
  parts.forEach((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      out.push(
        <strong key={i} style={{ color: "var(--fg)", fontWeight: 600 }}>
          {part.slice(2, -2)}
        </strong>,
      );
    } else if (part.length > 0) {
      out.push(<span key={i}>{part}</span>);
    }
  });
  return out;
}

export function SurroundingPopover({
  entityId,
  entityName,
  entityKind,
  state,
  anchorRect,
  onOpen,
  onPin,
  onRegenerate,
  onMouseEnter,
  onMouseLeave,
}: SurroundingPopoverProps) {
  const [pinToastUntil, setPinToastUntil] = useState<number>(0);
  const [pinCoolingUntil, setPinCoolingUntil] = useState<number>(0);
  const [, forceRerender] = useState(0);

  // Re-render when toast expires so the label flips back.
  useEffect(() => {
    if (pinToastUntil === 0 && pinCoolingUntil === 0) return;
    const now = Date.now();
    const next = Math.max(pinToastUntil, pinCoolingUntil);
    if (next <= now) return;
    const t = setTimeout(() => forceRerender((n) => n + 1), next - now + 50);
    return () => clearTimeout(t);
  }, [pinToastUntil, pinCoolingUntil]);

  if (!anchorRect) return null;

  const popoverWidth = 300;
  const spacing = 14;
  const viewportH = typeof window !== "undefined" ? window.innerHeight : 800;
  const preferTop = anchorRect.top > 220;
  const top = preferTop
    ? Math.max(8, anchorRect.top - spacing)
    : anchorRect.bottom + spacing;
  const left = Math.max(
    8,
    Math.min(
      anchorRect.left + anchorRect.width / 2 - popoverWidth / 2,
      typeof window !== "undefined"
        ? window.innerWidth - popoverWidth - 8
        : 1200 - popoverWidth - 8,
    ),
  );
  const maxHeight = preferTop ? top - 8 : viewportH - top - 8;

  // Popover label logic — "Pinned" briefly, then "Pin", disabled while cooling.
  const now = Date.now();
  const showPinned = pinToastUntil > now;
  const pinDisabled = pinCoolingUntil > now;

  const handlePin = () => {
    onPin();
    setPinToastUntil(Date.now() + 1500);
    setPinCoolingUntil(Date.now() + 3000);
  };

  return (
    <div
      data-testid="surrounding-popover"
      role="tooltip"
      aria-label={`About ${entityName}`}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{
        position: "fixed",
        top,
        left,
        width: popoverWidth,
        maxHeight,
        overflow: "hidden",
        transform: preferTop ? "translateY(-100%)" : undefined,
        background: "var(--popover-bg, var(--bg-2, #1a1a1a))",
        border: "1px solid var(--border-strong, rgba(255,255,255,0.1))",
        boxShadow:
          "0 12px 36px rgba(0,0,0,0.55), 0 2px 6px rgba(0,0,0,0.35), 0 0 0 1px rgba(255,255,255,0.04)",
        padding: "16px 18px 13px",
        zIndex: 50,
        fontSize: 13,
        lineHeight: 1.55,
        color: "var(--fg, #e8e6e3)",
        // No rounding — editorial aesthetic.
      }}
    >
      {/* Name row */}
      <div
        data-testid="popover-name"
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 12,
          marginBottom: 8,
          fontSize: 13.5,
          fontWeight: 600,
          color: "var(--fg)",
        }}
      >
        <span>{entityName || entityId}</span>
        <span
          style={{
            fontSize: 10,
            fontWeight: 500,
            letterSpacing: "0.1em",
            textTransform: "uppercase",
            color: "var(--fg-4, #3d3d3d)",
          }}
        >
          {entityKind}
        </span>
      </div>

      {/* Body */}
      {state.kind === "loading" && (
        <div
          data-testid="popover-loading"
          style={{
            fontSize: 12.5,
            color: "var(--fg-3, #6a6a6a)",
            marginBottom: 12,
          }}
        >
          Reading your archive…
        </div>
      )}

      {state.kind === "error" && (
        <div
          data-testid="popover-error"
          style={{
            fontSize: 12.5,
            color: "var(--fg-3, #6a6a6a)",
            marginBottom: 12,
          }}
        >
          Connections summary unavailable right now.{" "}
          <button
            type="button"
            onClick={onRegenerate}
            style={{
              background: "transparent",
              border: "none",
              padding: 0,
              color: "var(--fg-2, #a0a0a0)",
              cursor: "pointer",
              textDecoration: "underline",
              font: "inherit",
            }}
          >
            Retry
          </button>
        </div>
      )}

      {state.kind === "ready" && (
        <div
          data-testid="popover-body"
          style={{
            fontSize: 13,
            lineHeight: 1.58,
            color: "var(--fg-2, #a0a0a0)",
            marginBottom: 12,
          }}
        >
          {renderProse(state.result.prose)}
        </div>
      )}

      {/* Foot — provenance + Open link */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          paddingTop: 10,
          borderTop: "1px solid var(--border, rgba(255,255,255,0.06))",
        }}
      >
        <span
          data-testid="popover-provenance"
          style={{
            fontSize: 10.5,
            color: "var(--fg-4, #3d3d3d)",
            letterSpacing: "0.02em",
          }}
        >
          {state.kind === "ready"
            ? `generated from ${state.result.citedChunkIds.length || "a few"} chunks · 2 hops`
            : "2-hop neighborhood"}
        </span>
        <button
          type="button"
          data-testid="popover-open"
          onClick={onOpen}
          style={{
            background: "transparent",
            border: "none",
            padding: 0,
            fontSize: 11.5,
            color: "var(--gold, #d4af37)",
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            cursor: "pointer",
            font: "inherit",
          }}
        >
          Open <ArrowUpRight size={10} strokeWidth={1.5} />
        </button>
      </div>

      {/* Pin + Regenerate seams — only when a result exists */}
      {state.kind === "ready" && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 18,
            marginTop: 8,
            paddingTop: 8,
          }}
        >
          <button
            type="button"
            data-testid="popover-pin"
            onClick={handlePin}
            disabled={pinDisabled}
            style={{
              background: "transparent",
              border: "none",
              padding: 0,
              fontSize: 11,
              color: pinDisabled
                ? "var(--fg-4, #3d3d3d)"
                : "var(--fg-3, #6a6a6a)",
              cursor: pinDisabled ? "default" : "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              font: "inherit",
            }}
          >
            <Pin size={11} strokeWidth={1.5} />
            {showPinned ? "Pinned" : "Pin"}
          </button>
          <button
            type="button"
            data-testid="popover-regenerate"
            onClick={onRegenerate}
            style={{
              background: "transparent",
              border: "none",
              padding: 0,
              fontSize: 11,
              color: "var(--fg-3, #6a6a6a)",
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              font: "inherit",
            }}
          >
            <RefreshCw size={11} strokeWidth={1.5} />
            Regenerate
          </button>
        </div>
      )}
    </div>
  );
}
