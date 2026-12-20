/**
 * Pinned-commit identity pills for the plugin marketplace (P4 model).
 *
 * `PinnedShaPill` renders the short 7-char `gitCommitSha` as the version anchor
 * ("the IDENTITY of what's installed"). `ShaAdvance` renders the
 * `updateAvailable` diff (`fromSha → toSha`) — the user-owned advance (never
 * auto-applied; AI-WITH-YOU seam).
 *
 * BRAND: SHAs are IDENTITY not authenticity. Inter + tabular-nums, NEVER a mono
 * font. The "to" SHA in an advance gets the gold tint (it is the user's last
 * move target), the rest stays neutral.
 *
 * Pure presentational: props in → JSX out. No data fetching, no IPC.
 *
 * @module components/marketplace/trust/PinnedShaPill
 */

"use client";

import { cn } from "@/lib/utils";
import { ArrowRightIcon } from "./icons";

/** Truncate a full git SHA to its short 7-char form. Non-SHA input passes through. */
export function shortSha(sha: string): string {
  return (sha ?? "").slice(0, 7);
}

// ─────────────────────────────────────────────────────────────────────────────
// PinnedShaPill
// ─────────────────────────────────────────────────────────────────────────────

export interface PinnedShaPillProps {
  /** The pinned `gitCommitSha` (P4). Rendered short (7 chars). */
  sha: string;
  /** Leading label (default "pinned"). */
  label?: string;
  className?: string;
}

/**
 * Renders `pinned · a0d4eb3` — the short SHA as a version anchor. Inter,
 * tabular-nums (no mono). The SHA segment sits in a subtle boxed tag; the
 * "pinned ·" prefix is faint.
 *
 * State: pinned (the only state). Render nothing meaningful if `sha` is empty —
 * callers should not render this when `gitCommitSha` is absent (e.g. local sources).
 */
export function PinnedShaPill({ sha, label = "pinned", className }: PinnedShaPillProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-[11px] text-orion-fg-subtle tabular-nums",
        className,
      )}
    >
      <span>
        {label} <span aria-hidden="true">·</span>
      </span>
      <span className="rounded-4 border border-orion-border bg-orion-bg-tertiary px-1.5 py-px text-orion-fg-muted">
        {shortSha(sha)}
      </span>
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ShaAdvance (update available)
// ─────────────────────────────────────────────────────────────────────────────

export interface ShaAdvanceProps {
  /** Currently-pinned SHA (`fromSha` from the P4 updateAvailable descriptor). */
  fromSha: string;
  /** Resolved upstream HEAD the advance would move to (`toSha`). */
  toSha: string;
  /** Optional leading small-caps label (default "Update available"). */
  label?: string;
  className?: string;
}

/**
 * Renders the `fromSha → toSha` advance for the update-available state. The
 * target SHA gets the gold tint (the user's pending last move); copy elsewhere
 * makes clear nothing is auto-applied — this is just the diff display.
 *
 * State: update-available (the only state — render only when `updateAvailable`).
 */
export function ShaAdvance({
  fromSha,
  toSha,
  label = "Update available",
  className,
}: ShaAdvanceProps) {
  return (
    <span
      className={cn("inline-flex items-center gap-2.5", className)}
      aria-label={`${label}: ${shortSha(fromSha)} to ${shortSha(toSha)}`}
    >
      {label ? (
        <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
          {label}
        </span>
      ) : null}
      <span className="inline-flex items-center gap-1.5 text-[12px] tabular-nums">
        <span className="rounded-pill bg-orion-bg-tertiary px-2 py-0.5 text-orion-fg-muted">
          {shortSha(fromSha)}
        </span>
        <ArrowRightIcon className="text-[12px] text-orion-fg-subtle" />
        <span className="rounded-pill bg-orion-gold/[0.12] px-2 py-0.5 font-medium text-orion-gold">
          {shortSha(toSha)}
        </span>
      </span>
    </span>
  );
}
