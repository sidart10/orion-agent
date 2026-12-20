/**
 * ContributionSummary — one-line "N agents · N skills · N connectors" manifest.
 *
 * The honest contribution count for a plugin (what it ADDS to the runtime).
 * Commands are deliberately EXCLUDED — commands are being purged from the
 * product, so this primitive never renders a command count even if a caller has
 * the number (keeps the marketplace surfaces from re-introducing the concept).
 *
 * Only non-zero segments render; if everything is zero it shows a muted
 * "No contributions" so the line is never empty/misleading.
 *
 * Pure presentational: props in → JSX out. No data fetching, no IPC.
 *
 * @module components/marketplace/trust/ContributionSummary
 */

"use client";

import { cn } from "@/lib/utils";

export interface ContributionSummaryProps {
  /** Number of agents the plugin contributes. */
  agentCount?: number;
  /** Number of skills the plugin contributes. */
  skillCount?: number;
  /** Number of MCP connectors the plugin wires. */
  connectorCount?: number;
  /**
   * Render connector counts with a leading "~" (the mockups show "~5 connectors"
   * because connector counts are approximate at browse time). Default true.
   */
  approximateConnectors?: boolean;
  /** Bold the first (most significant) segment, matching the browse-card style. */
  emphasizeFirst?: boolean;
  className?: string;
}

interface Segment {
  count: number;
  label: string;
  approximate?: boolean;
}

/** Pluralize a noun by count (agent → agents). ASCII-only. */
function plural(count: number, noun: string): string {
  return `${noun}${count === 1 ? "" : "s"}`;
}

/**
 * One-line contribution manifest. Renders only the non-zero segments joined by
 * a middot. NO commands segment (commands are purged).
 *
 * States:
 *   - has contributions → "2 agents · 5 skills · ~5 connectors"
 *   - all zero          → "No contributions" (muted)
 */
export function ContributionSummary({
  agentCount = 0,
  skillCount = 0,
  connectorCount = 0,
  approximateConnectors = true,
  emphasizeFirst = false,
  className,
}: ContributionSummaryProps) {
  const segments: Segment[] = [];
  if (agentCount > 0) segments.push({ count: agentCount, label: plural(agentCount, "agent") });
  if (skillCount > 0) segments.push({ count: skillCount, label: plural(skillCount, "skill") });
  if (connectorCount > 0) {
    segments.push({
      count: connectorCount,
      label: plural(connectorCount, "connector"),
      approximate: approximateConnectors,
    });
  }

  const text =
    segments.length === 0
      ? "No contributions"
      : segments
          .map((s) => `${s.approximate ? "~" : ""}${s.count} ${s.label}`)
          .join(" · ");

  return (
    <span
      className={cn(
        "text-[12px] tabular-nums",
        segments.length === 0 ? "text-orion-fg-subtle" : "text-orion-fg-muted",
        className,
      )}
      aria-label={text}
    >
      {segments.length === 0 ? (
        text
      ) : (
        segments.map((s, i) => (
          <span key={s.label}>
            {i > 0 ? <span aria-hidden="true"> · </span> : null}
            <span className={emphasizeFirst && i === 0 ? "font-semibold text-orion-fg" : undefined}>
              {s.approximate ? "~" : ""}
              {s.count} {s.label}
            </span>
          </span>
        ))
      )}
    </span>
  );
}
