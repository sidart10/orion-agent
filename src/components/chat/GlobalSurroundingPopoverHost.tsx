/**
 * <GlobalSurroundingPopoverHost /> (ISS-20260419-021 / S-6)
 *
 * Single global listener — mount once at AppShell level. Listens for
 * `mouseover`/`mouseout` on any `span[data-entity-id]` anywhere in the
 * document and drives a single shared <SurroundingPopover /> instance.
 *
 * Why global: we'd otherwise need a React wrapper around every entity
 * mention, including Tiptap-rendered ones that are not React nodes. Using
 * delegated DOM events means WikiLink marks, AgentMessage markdown, and
 * any future surface that emits `span[data-entity-id]` get the hover for
 * free with no React tree changes.
 *
 * Exclusions:
 *   - Any element inside `[data-testid="connections-rail"]` (ConnectionsRail)
 *     does NOT trigger — entity names in the rail would cause an
 *     infinite-regress UX (hover the rail to see more of its own graph).
 *   - Spans inside a LocalGraph SVG — the graph has its own node tooltip
 *     (ISS-20260419-019 T3); we avoid two hover surfaces competing.
 *
 * Timing:
 *   - 300ms delay before loading (user intent signal)
 *   - 200ms grace after leaving trigger, giving the cursor time to cross
 *     the gap into the popover
 *   - Hover on the popover itself cancels the hide
 *
 * Recursion guard: we do not match against spans that sit inside a
 * previously-rendered popover (own hover) — the popover renders outside
 * the entity span, so the delegated listener is already scoped.
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  SurroundingPopover,
  type SurroundingPopoverState,
} from "@/components/memory/SurroundingPopover";
import {
  getNeighborhoodProse,
  type NeighborhoodProseResult,
} from "@/lib/memory/neighborhoodProse";
import { pinSurroundingProse } from "@/lib/ipc/memory";
import { resolveEntity, type ParaKind } from "@/lib/memory/resolveEntity";

const HOVER_IN_MS = 300;
const HOVER_OUT_MS = 200;

interface Target {
  entityId: string;
  entityName: string;
  entityKind: ParaKind | string;
  rect: DOMRect;
}

function shouldSkip(el: HTMLElement): boolean {
  if (el.closest('[data-testid="connections-rail"]')) return true;
  if (el.closest('[data-testid="surrounding-popover"]')) return true;
  if (el.closest("svg")) return true;
  if (el.closest('[data-no-surrounding-hover="1"]')) return true;
  return false;
}

export function GlobalSurroundingPopoverHost() {
  const [target, setTarget] = useState<Target | null>(null);
  const [state, setState] = useState<SurroundingPopoverState>({
    kind: "loading",
  });

  // Refs for timers + generation counter to guard against stale async results.
  const inTimer = useRef<number | null>(null);
  const outTimer = useRef<number | null>(null);
  const genRef = useRef(0);

  const clearInTimer = () => {
    if (inTimer.current !== null) {
      window.clearTimeout(inTimer.current);
      inTimer.current = null;
    }
  };
  const clearOutTimer = () => {
    if (outTimer.current !== null) {
      window.clearTimeout(outTimer.current);
      outTimer.current = null;
    }
  };

  const load = useCallback(async (t: Target, forceRegenerate: boolean) => {
    const myGen = ++genRef.current;
    setState({ kind: "loading" });
    try {
      const result = await getNeighborhoodProse(t.entityId, forceRegenerate);
      if (myGen !== genRef.current) return; // stale — abandon
      setState({ kind: "ready", result });
    } catch (err) {
      if (myGen !== genRef.current) return;
      const message = err instanceof Error ? err.message : "unknown error";
      setState({ kind: "error", message });
    }
  }, []);

  const close = useCallback(() => {
    clearInTimer();
    clearOutTimer();
    genRef.current++; // invalidate any in-flight result
    setTarget(null);
  }, []);

  useEffect(() => {
    const onOver = (e: MouseEvent) => {
      const raw = e.target as HTMLElement | null;
      if (!raw) return;
      const span = raw.closest("span[data-entity-id]") as HTMLElement | null;
      if (!span) return;
      if (shouldSkip(span)) return;

      const entityId = span.getAttribute("data-entity-id");
      if (!entityId) return;
      const fallbackName =
        span.getAttribute("data-label") ||
        span.getAttribute("data-entity-label") ||
        span.textContent ||
        entityId;

      clearOutTimer();
      clearInTimer();
      inTimer.current = window.setTimeout(async () => {
        // Resolve display name/kind; fall back to span text + raw prefix.
        const resolved = await resolveEntity(entityId).catch(() => null);
        const prefix = entityId.split(":")[0];
        const next: Target = {
          entityId,
          entityName: resolved?.name ?? fallbackName,
          entityKind: resolved?.paraType ?? (prefix || "entity"),
          rect: span.getBoundingClientRect(),
        };
        setTarget(next);
        load(next, false);
      }, HOVER_IN_MS);
    };

    const onOut = (e: MouseEvent) => {
      const raw = e.target as HTMLElement | null;
      if (!raw) return;
      const span = raw.closest("span[data-entity-id]") as HTMLElement | null;
      if (!span) return;
      if (shouldSkip(span)) return;

      clearInTimer();
      // Allow the user time to move to the popover before hiding.
      clearOutTimer();
      outTimer.current = window.setTimeout(() => {
        close();
      }, HOVER_OUT_MS);
    };

    // Use `mouseover`/`mouseout` (bubble through delegation) — `mouseenter`
    // doesn't bubble so it can't be delegated from document.
    document.addEventListener("mouseover", onOver);
    document.addEventListener("mouseout", onOut);
    return () => {
      document.removeEventListener("mouseover", onOver);
      document.removeEventListener("mouseout", onOut);
      clearInTimer();
      clearOutTimer();
    };
  }, [close, load]);

  const handleOpen = useCallback(() => {
    if (!target) return;
    const prefix = target.entityId.split(":")[0];
    const id = target.entityId.slice(prefix.length + 1);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("orion:navigate-entity", {
          detail: { paraType: prefix, id },
        }),
      );
    }
    close();
  }, [target, close]);

  const handlePin = useCallback(async () => {
    if (!target) return;
    if (state.kind !== "ready") return;
    try {
      await pinSurroundingProse(target.entityId, state.result.prose);
    } catch {
      // Non-fatal — the popover already showed the prose; the user can
      // retry. We don't surface an error to avoid clobbering the ready
      // state.
    }
  }, [target, state]);

  const handleRegenerate = useCallback(() => {
    if (!target) return;
    load(target, true);
  }, [target, load]);

  const handlePopoverEnter = useCallback(() => {
    clearOutTimer();
  }, []);

  const handlePopoverLeave = useCallback(() => {
    clearOutTimer();
    outTimer.current = window.setTimeout(() => {
      close();
    }, HOVER_OUT_MS);
  }, [close]);

  if (!target) return null;

  return (
    <SurroundingPopover
      entityId={target.entityId}
      entityName={target.entityName}
      entityKind={target.entityKind}
      state={state}
      anchorRect={target.rect}
      onOpen={handleOpen}
      onPin={handlePin}
      onRegenerate={handleRegenerate}
      onMouseEnter={handlePopoverEnter}
      onMouseLeave={handlePopoverLeave}
    />
  );
}

// Re-export so consumers can type-test their trigger props.
export type { NeighborhoodProseResult };
