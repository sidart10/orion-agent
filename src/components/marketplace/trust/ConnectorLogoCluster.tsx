/**
 * ConnectorLogoCluster — a cluster of real brand logos for the connectors a
 * plugin wires (the "Accesses" provenance signal).
 *
 * Wraps the production {@link ConnectorLogo} (src/components/studio/ConnectorLogo.tsx),
 * which resolves each slug to a real CC0 brand SVG (Gmail, Google Calendar,
 * GitHub, Slack, Notion, …) → near-white/tinted mono → tokenized monogram. This
 * component NEVER invents logos — built-in / no-connector plugins show an honest
 * "Built-in tools — no external accounts" note instead of fake marks (per the
 * v3 mockup's `.logo-cluster .builtin`).
 *
 * Pure presentational: props in → JSX out. No data fetching, no IPC.
 *
 * @module components/marketplace/trust/ConnectorLogoCluster
 */

"use client";

import { cn } from "@/lib/utils";
import { ConnectorLogo } from "@/components/studio/ConnectorLogo";

/**
 * One connector to render in the cluster. `slug` drives logo resolution
 * (case-insensitive) — pass the connector's tool slug (e.g. "slack", "gmail",
 * "github"). `name` is the human label, used for the accessible cluster label
 * and as the monogram fallback when no brand mark resolves.
 */
export interface ConnectorLogoItem {
  /** Connector slug (case-insensitive) — drives brand-logo resolution. */
  slug: string;
  /** Display name (accessibility + monogram fallback). */
  name?: string;
}

export interface ConnectorLogoClusterProps {
  /**
   * The connectors this plugin wires. Empty (or omitted) → the honest
   * "no external accounts" note. Map from a plugin's `ConnectorEntry[]` by using
   * each entry's `included` (tool name) as `name` and a slug derived from it.
   */
  connectors?: ConnectorLogoItem[];
  /** Tile edge length in px for each logo. Default 18 (cluster scale). */
  size?: number;
  /** Cap the number of marks shown; the rest collapse into a "+N" affordance. */
  max?: number;
  /** Copy for the empty state. Default "Built-in tools — no external accounts". */
  emptyNote?: string;
  className?: string;
}

/**
 * Renders a horizontal cluster of brand logos.
 *
 * States:
 *   - connectors present       → row of real brand tiles (+ "+N" overflow if capped)
 *   - connectors empty/omitted → muted "Built-in tools — no external accounts" note
 */
export function ConnectorLogoCluster({
  connectors,
  size = 18,
  max,
  emptyNote = "Built-in tools — no external accounts",
  className,
}: ConnectorLogoClusterProps) {
  const list = connectors ?? [];

  if (list.length === 0) {
    return (
      <span
        className={cn("inline-flex items-center text-[10.5px] text-orion-fg-faint", className)}
      >
        {emptyNote}
      </span>
    );
  }

  const shown = typeof max === "number" && max > 0 ? list.slice(0, max) : list;
  const overflow = list.length - shown.length;
  const ariaLabel = `Wires ${list.map((c) => c.name ?? c.slug).join(", ")}`;

  return (
    <span
      className={cn("inline-flex items-center gap-1.5", className)}
      aria-label={ariaLabel}
    >
      {shown.map((c, i) => (
        <ConnectorLogo
          key={`${c.slug}-${i}`}
          slug={c.slug}
          name={c.name}
          size={size}
        />
      ))}
      {overflow > 0 ? (
        <span className="text-[10.5px] tabular-nums text-orion-fg-faint" aria-hidden="true">
          +{overflow}
        </span>
      ) : null}
    </span>
  );
}
