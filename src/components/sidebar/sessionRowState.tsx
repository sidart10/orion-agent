/**
 * Session-row visual state — shared 4-state treatment for the LEFT sidebar
 * session list (nested `.sess` rows in ProjectsSection + Recent rows in
 * SessionSelector). Keeps both surfaces visually consistent.
 *
 * Priority order (resolved by the caller): live > needsResponse > active >
 * archived > default. LIVE + ACTIVE are wired to real data today; NEEDS-RESPONSE
 * and ARCHIVED are DORMANT (no data source yet) and default false — ready for a
 * future field on SessionMetadata.
 *
 * Orion tokens only (orion-fg / fg-subtle / fg-faint, orion-gold, orion-success).
 * Dots use `rounded-dot` (→50%) — never `rounded-full`/`rounded-[Npx]` which
 * Tailwind v4 strips/zeros here.
 */

"use client";

export type SessionRowState =
  | "live"
  | "needsResponse"
  | "active"
  | "archived"
  | "default";

/**
 * Pure priority resolver — the single source of truth for the precedence order
 * (live > needsResponse > active > archived > default), co-located with the
 * `sessionRowClass` map it feeds so the documented order and the implementing
 * logic can never drift. Consumed by every session-row surface (was previously
 * an identical inline ternary copy-pasted into ProjectsSection + SessionSelector
 * — see review SYS-2 / arch-002).
 */
export function resolveSessionRowState({
  isRunning,
  needsResponse,
  isActive,
  isArchived,
}: {
  isRunning: boolean;
  needsResponse: boolean;
  isActive: boolean;
  isArchived: boolean;
}): SessionRowState {
  return isRunning
    ? "live"
    : needsResponse
      ? "needsResponse"
      : isActive
        ? "active"
        : isArchived
          ? "archived"
          : "default";
}

/**
 * Row-level text + background treatment for each state.
 */
export function sessionRowClass(state: SessionRowState): string {
  switch (state) {
    case "live":
      // Running — name reads at full strength; hover keeps gold tint.
      return "text-orion-fg hover:bg-orion-gold/[0.04]";
    case "needsResponse":
      // Awaiting the user — emphasized name (dormant; no data source yet).
      return "text-orion-fg font-medium hover:bg-orion-gold/[0.04]";
    case "active":
      // Selected — gold fill conveys selection (no leading dot).
      return "bg-orion-gold/15 text-orion-gold";
    case "archived":
      // Archived / archiving transient — faint, no hover emphasis.
      return "text-orion-fg-faint opacity-60";
    case "default":
    default:
      // Resting session name. fg-muted (not the fainter fg-subtle ~40%) gives
      // enough contrast on the near-black sidebar that thin Inter stops reading
      // "grainy"; hover lifts it to full strength.
      return "text-orion-fg-muted hover:bg-orion-gold/[0.04] hover:text-orion-fg";
  }
}

/**
 * Fixed-width leading slot so names align whether or not a state dot renders.
 *
 * - LIVE: green pulse dot (reuses the existing `animate-pulse` running pattern).
 * - NEEDS-RESPONSE: solid gold dot (dormant).
 * - ACTIVE / ARCHIVED / DEFAULT: empty slot (the active bg fill carries it).
 */
export function SessionRowLeadingDot({ state }: { state: SessionRowState }) {
  return (
    <span className="w-2 flex items-center justify-center shrink-0">
      {state === "live" && (
        <span className="w-1.5 h-1.5 rounded-dot bg-orion-success animate-pulse" />
      )}
      {state === "needsResponse" && (
        <span className="w-1.5 h-1.5 rounded-dot bg-orion-gold" />
      )}
    </span>
  );
}
