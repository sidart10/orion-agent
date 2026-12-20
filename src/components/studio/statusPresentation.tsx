/**
 * statusPresentation — the SINGLE source of truth for how a tool-source health
 * status is presented (pip color, status chip, label). Consumed by BOTH ToolRow
 * (installed list) and ToolWorkspace (detail) so the two never diverge and the row
 * never prints a raw enum string ('authenticating' / 'error' / 'unreachable').
 *
 * Two orthogonal axes are kept separate (per the connector-UX design pass):
 *   - HEALTH (this map)  — connected · needs-auth · authenticating · error · unreachable · …
 *   - ENABLED (the toggle) — on / off
 * A connected-but-toggled-off account is "Connected · Off" (paused), NOT "gone".
 */

"use client";

import { KeyRound, CloudOff, Loader2, AlertTriangle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ToolSourceStatus } from "@/lib/studio/toolCatalog";

interface Presentation {
  /** Row chip + detail label. */
  label: string;
  /** Dot color token for the logo health pip. */
  pip: string;
  /** Chip background + text tokens. */
  chipBg: string;
  chipText: string;
  /** Detail-pane status text tone. */
  tone: string;
  /** When set, the chip leads with this icon instead of a dot (disambiguates same-color states). */
  Icon?: LucideIcon;
  /** Animate the chip lead (spinner for in-flight, pulse for checking). */
  motion?: "spin" | "pulse";
}

export const STATUS_PRESENTATION: Record<ToolSourceStatus, Presentation> = {
  "always-on": {
    label: "Always on",
    pip: "bg-orion-success",
    chipBg: "bg-orion-success/15",
    chipText: "text-orion-success",
    tone: "text-orion-success",
  },
  connected: {
    label: "Connected",
    pip: "bg-orion-success",
    chipBg: "bg-orion-success/15",
    chipText: "text-orion-success",
    tone: "text-orion-success",
  },
  needs_auth: {
    label: "Sign in",
    pip: "bg-orion-warning",
    chipBg: "bg-orion-warning/10",
    chipText: "text-orion-warning",
    tone: "text-orion-warning",
  },
  authenticating: {
    label: "Signing in…",
    pip: "bg-orion-warning",
    chipBg: "bg-orion-warning/10",
    chipText: "text-orion-warning",
    tone: "text-orion-warning",
    Icon: Loader2,
    motion: "spin",
  },
  error: {
    label: "Auth failed",
    pip: "bg-orion-error",
    chipBg: "bg-orion-error/10",
    chipText: "text-orion-error",
    tone: "text-orion-error",
    Icon: KeyRound,
  },
  unreachable: {
    label: "Unreachable",
    pip: "bg-orion-error",
    chipBg: "bg-orion-error/10",
    chipText: "text-orion-error",
    tone: "text-orion-error",
    Icon: CloudOff,
  },
  unsupported_transport: {
    label: "Config issue",
    pip: "bg-orion-warning",
    chipBg: "bg-orion-warning/10",
    chipText: "text-orion-warning",
    tone: "text-orion-warning",
    Icon: AlertTriangle,
  },
  disabled: {
    label: "Off",
    pip: "bg-orion-fg-faint",
    chipBg: "bg-orion-bg-tertiary",
    chipText: "text-orion-fg-muted",
    tone: "text-orion-fg-muted",
  },
  not_installed: {
    label: "Not added",
    pip: "bg-orion-fg-faint",
    chipBg: "bg-orion-bg-tertiary",
    chipText: "text-orion-fg-subtle",
    tone: "text-orion-fg-subtle",
  },
  unknown: {
    label: "Checking…",
    pip: "bg-orion-fg-faint",
    chipBg: "bg-orion-bg-tertiary",
    chipText: "text-orion-fg-subtle",
    tone: "text-orion-fg-subtle",
    motion: "pulse",
  },
};

export function presentationFor(status: ToolSourceStatus): Presentation {
  return STATUS_PRESENTATION[status] ?? STATUS_PRESENTATION.unknown;
}

interface StatusChipProps {
  status: ToolSourceStatus;
  /** Effective on/off (the toggle axis). A connected source that is off reads "Connected · Off". */
  enabled?: boolean;
  className?: string;
}

/**
 * The at-a-glance health chip shown on a row / in a detail pane. Leads with a
 * colored dot (or a disambiguating icon for error/unreachable), with optional
 * motion for in-flight/checking states. Connected-but-off is a neutral "Off" chip
 * that keeps a small success dot so the user knows the account is still authed.
 */
export function StatusChip({ status, enabled = true, className }: StatusChipProps) {
  const pausedConnected = status === "connected" && !enabled;
  const p = pausedConnected ? STATUS_PRESENTATION.disabled : presentationFor(status);
  const label = pausedConnected ? "Connected · Off" : p.label;

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-pill px-2 py-0.5 text-[9.5px] font-medium",
        p.chipBg,
        p.chipText,
        className,
      )}
    >
      {p.Icon ? (
        <p.Icon
          className={cn("h-2.5 w-2.5", p.motion === "spin" && "animate-spin")}
          strokeWidth={2}
          aria-hidden="true"
        />
      ) : (
        <span
          className={cn(
            "h-1.5 w-1.5 rounded-dot",
            pausedConnected ? "bg-orion-success" : p.pip,
            p.motion === "pulse" && "animate-pulse",
          )}
          aria-hidden="true"
        />
      )}
      {label}
    </span>
  );
}
