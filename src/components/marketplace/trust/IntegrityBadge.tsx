/**
 * IntegrityBadge — verify-on-load integrity status for an installed plugin (P4).
 *
 * Maps the P4 `IntegrityResult` (`valid` + modified/missing file lists) onto a
 * status badge. Two states:
 *   - OK:     "Integrity: verified" (neutral/gold check — affirmative, not loud)
 *   - FAILED: "Integrity check failed — disabled" (this is the ONE place a
 *             warning/error tone is acceptable — a tampered plugin is excluded
 *             from load, so the user should see it clearly).
 *
 * Per P4: only `modified`/`missing` of MANIFESTED files = tamper; `added` files
 * are NOT tamper (a plugin writing its own logs/caches). This component takes a
 * resolved boolean so callers apply that rule from the `IntegrityResult`.
 *
 * Pure presentational: props in → JSX out. No data fetching, no IPC.
 *
 * @module components/marketplace/trust/IntegrityBadge
 */

"use client";

import { cn } from "@/lib/utils";
import { CheckIcon, AlertTriangleIcon } from "./icons";

export interface IntegrityBadgeProps {
  /**
   * Whether the plugin passed verify-on-load. Resolve from an `IntegrityResult`
   * via the P4 tamper rule: `valid && modified.length === 0 && missing.length === 0`
   * (added files are NOT tamper).
   */
  valid: boolean;
  /**
   * Optional count of tampered (modified + missing) files, surfaced in the
   * failed-state label when > 1 (e.g. "Integrity check failed — disabled (3 files)").
   */
  tamperedCount?: number;
  className?: string;
}

/**
 * Integrity status badge.
 *
 * States:
 *   - valid=true  → "Integrity: verified" — neutral text + a gold check.
 *   - valid=false → "Integrity check failed — disabled" — orion-error tone
 *     (the sanctioned warning surface) with an alert glyph.
 */
export function IntegrityBadge({ valid, tamperedCount, className }: IntegrityBadgeProps) {
  if (valid) {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1.5 text-[10.5px] text-orion-fg-subtle",
          className,
        )}
        role="status"
        aria-label="Integrity verified"
      >
        <CheckIcon className="text-[11px] text-orion-gold" />
        Integrity: verified
      </span>
    );
  }

  const suffix =
    tamperedCount && tamperedCount > 1 ? ` (${tamperedCount} files)` : "";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-[10.5px] font-medium text-orion-error",
        className,
      )}
      role="status"
      aria-label="Integrity check failed — plugin disabled"
    >
      <AlertTriangleIcon className="text-[11px]" />
      Integrity check failed — disabled{suffix}
    </span>
  );
}
