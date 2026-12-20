/**
 * Trust chips — provenance signals for the plugin marketplace (P4 model).
 *
 * These map the REAL P4 trust fields (`verified` boolean, `source.type`) onto
 * the v3 mockup chip visuals (`.chip-verified` / `.chip-unverified` /
 * `.chip-source`). Translated to Orion design tokens.
 *
 * Semantics (see docs/architecture/plugin-trust-model.md):
 *   - `verified` is DERIVED (marketplace + bundled → true). A gold chip — gold
 *     is scarce but chips are NOT actions, so a gold "Verified" chip is allowed.
 *   - "Unverified source" is PROVENANCE, not danger → muted neutral, never red.
 *   - `source.type` is a small lowercase label chip (marketplace/bundled/github/local).
 *
 * Pure presentational: props in → JSX out. No data fetching, no IPC.
 *
 * @module components/marketplace/trust/TrustChips
 */

"use client";

import { cn } from "@/lib/utils";
import { CheckIcon } from "./icons";

/**
 * Known plugin source types (mirrors the discriminated `PluginSource.type` plus
 * the derived `bundled` first-party tier). `source.type` from the IPC layer is
 * typed as a bare `string`, so callers may pass any value — unknown values fall
 * back to a neutral label.
 */
export type PluginSourceType = "marketplace" | "bundled" | "github" | "local";

/** Shared chip shell — pill-shaped, Inter, no italics. */
function chipBase(extra?: string) {
  return cn(
    "inline-flex items-center gap-1 rounded-pill px-2 py-0.5",
    "text-[10.5px] font-medium leading-none whitespace-nowrap",
    extra,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// VerifiedChip
// ─────────────────────────────────────────────────────────────────────────────

export interface VerifiedChipProps {
  /** P4 derived trust flag. When false, renders the neutral unverified chip instead. */
  verified?: boolean;
  /** Optional label override (default "Verified" / "Unverified source"). */
  label?: string;
  className?: string;
}

/**
 * Gold "Verified" chip with a check. Verified = curated marketplace OR
 * first-party bundled (P4 derived). If `verified` is false/undefined this
 * delegates to {@link UnverifiedSourceChip} so a single prop drives both states.
 *
 * States: verified (gold + check) · unverified (neutral, delegated).
 */
export function VerifiedChip({ verified = true, label, className }: VerifiedChipProps) {
  if (!verified) {
    return <UnverifiedSourceChip label={label} className={className} />;
  }
  return (
    <span
      className={chipBase(cn("bg-orion-gold/[0.12] text-orion-gold", className))}
      // Chip is informational, not interactive — expose the meaning to AT.
      role="img"
      aria-label={label ?? "Verified"}
    >
      <CheckIcon className="text-[11px]" />
      {label ?? "Verified"}
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// UnverifiedSourceChip
// ─────────────────────────────────────────────────────────────────────────────

export interface UnverifiedSourceChipProps {
  /** Optional label override (default "Unverified source"). */
  label?: string;
  className?: string;
}

/**
 * Neutral "Unverified source" chip. This is PROVENANCE, not danger — muted
 * foreground on a subtle fill, deliberately NOT red/alarming (P4: unverified =
 * arbitrary github / local path, reviewed-before-install, not malware).
 *
 * State: unverified (the only state).
 */
export function UnverifiedSourceChip({ label, className }: UnverifiedSourceChipProps) {
  return (
    <span
      className={chipBase(
        cn(
          "bg-orion-bg-tertiary text-orion-fg-muted border border-orion-border",
          className,
        ),
      )}
      role="img"
      aria-label={label ?? "Unverified source"}
    >
      {label ?? "Unverified source"}
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SourceTypeChip
// ─────────────────────────────────────────────────────────────────────────────

/** Human label for each known source type (lowercase, per the mockup). */
const SOURCE_TYPE_LABEL: Record<PluginSourceType, string> = {
  marketplace: "marketplace",
  bundled: "bundled",
  github: "github",
  local: "local",
};

export interface SourceTypeChipProps {
  /**
   * The plugin `source.type`. Typed as `string` upstream (InstalledPluginResult),
   * so any value is accepted; known values get a friendly lowercase label, unknown
   * values render verbatim (lowercased).
   */
  type: PluginSourceType | string;
  className?: string;
}

/**
 * Small labeled chip for `source.type` — `marketplace` (curated) · `bundled`
 * (first-party) · `github` · `local`. Neutral by design; the verified/unverified
 * chip carries the trust signal, this just states the provenance kind.
 *
 * States: marketplace · bundled · github · local · (unknown → verbatim).
 */
export function SourceTypeChip({ type, className }: SourceTypeChipProps) {
  const label =
    SOURCE_TYPE_LABEL[type as PluginSourceType] ?? String(type).toLowerCase();
  return (
    <span
      className={chipBase(
        cn(
          "bg-orion-bg-tertiary text-orion-fg-subtle border border-orion-border",
          "lowercase tracking-wide",
          className,
        ),
      )}
      role="img"
      aria-label={`Source: ${label}`}
    >
      {label}
    </span>
  );
}
