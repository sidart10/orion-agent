/**
 * ToolRow — a single tool-SOURCE row in the Studio Tools list (studio-tools
 * pattern). Two orthogonal signals, never conflated into one dot:
 *   - HEALTH  → a right-aligned StatusChip (Connected / Sign in / Auth failed / …)
 *               for external connectors + CLI; a plain dot for always-on built-ins.
 *   - ENABLED → the on/off toggle (muted when the source is unhealthy so "enabled"
 *               never implies "working").
 *
 * External connectors lead with their full-color brand ConnectorLogo (no status pip
 * overlaid on the glyph — health lives in the chip, which fixed the pip-overlap bug).
 *
 * The toggle is interactive only for sources Orion can toggle (external MCP, CLI when
 * installed). Built-in SDK core + internal MCP servers are always-on (locked).
 */

"use client";

import { cn } from "@/lib/utils";
import type { ToolSource, ToolSourceStatus } from "@/lib/studio/toolCatalog";
import { ConnectorLogo } from "./ConnectorLogo";
import { StatusChip, presentationFor } from "./statusPresentation";

const UNHEALTHY: ReadonlySet<ToolSourceStatus> = new Set([
  "needs_auth",
  "authenticating",
  "error",
  "unreachable",
  "unsupported_transport",
  "unknown",
]);

interface ToggleProps {
  on: boolean;
  locked: boolean;
  /** Render dimmed/neutral so an enabled-but-unusable source doesn't read as "working". */
  muted?: boolean;
  onToggle?: () => void;
}

function Toggle({ on, locked, muted, onToggle }: ToggleProps) {
  const interactive = !locked && !!onToggle;
  const goldOn = on && !muted;
  return (
    <span
      role={interactive ? "switch" : undefined}
      aria-checked={on}
      onClick={
        interactive
          ? (e) => {
              e.stopPropagation();
              onToggle!();
            }
          : undefined
      }
      className={cn(
        "relative shrink-0 rounded-pill transition-colors",
        goldOn ? "bg-orion-gold/20" : "bg-orion-bg-tertiary",
        interactive ? "cursor-pointer" : "cursor-default opacity-80",
        muted && "opacity-50",
      )}
      style={{ width: 26, height: 15 }}
    >
      <span
        className={cn(
          "absolute rounded-dot transition-all",
          goldOn ? "bg-orion-gold" : "bg-orion-fg-subtle",
        )}
        style={{ width: 11, height: 11, top: 2, left: on ? 13 : 2 }}
      />
    </span>
  );
}

interface ToolRowProps {
  source: ToolSource;
  active: boolean;
  onSelect: () => void;
  onToggle?: () => void;
  /**
   * Show the on/off toggle. Default true. Browse-connectors (kind:'catalog')
   * rows are not installed sources, so they pass `false`.
   */
  showToggle?: boolean;
}

export function ToolRow({
  source,
  active,
  onSelect,
  onToggle,
  showToggle = true,
}: ToolRowProps) {
  const isApp = source.kind === "external-mcp";
  const isCatalog = source.kind === "catalog";
  const isBrand = isApp || isCatalog;
  const unhealthy = isApp && UNHEALTHY.has(source.status);
  const pausedConnected = isApp && source.status === "connected" && !source.enabled;
  // Dim coming-soon catalog rows + a connected-but-off connector ("paused").
  const dimmed = isCatalog
    ? !source.catalog?.addable
    : isApp
      ? pausedConnected
      : !source.enabled;

  return (
    <button
      type="button"
      data-testid={`tool-source-row-${source.key}`}
      aria-pressed={active}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-6 px-3 py-2.5 text-left transition-colors",
        active ? "bg-orion-gold/10" : "hover:bg-orion-gold/5",
      )}
    >
      {isBrand ? (
        <ConnectorLogo
          slug={source.key}
          name={source.name}
          size={28}
          className={cn(dimmed && "opacity-60")}
        />
      ) : (
        <span
          className={cn(
            "shrink-0 rounded-dot",
            source.locked ? "bg-orion-gold" : presentationFor(source.status).pip,
          )}
          style={{ width: 8, height: 8 }}
          aria-hidden="true"
        />
      )}

      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-[13px] font-medium",
            active ? "text-orion-gold" : dimmed ? "text-orion-fg-muted" : "text-orion-fg",
          )}
        >
          {source.name}
        </span>
        <span className="block truncate text-[11px] text-orion-fg-subtle">
          {source.description}
        </span>
      </span>

      {isApp ? (
        <StatusChip status={source.status} enabled={source.enabled} />
      ) : (
        source.trigger && (
          <span
            className={cn(
              "shrink-0 whitespace-nowrap rounded-pill px-2 py-0.5 text-[9px]",
              active
                ? "bg-orion-gold/15 text-orion-gold"
                : "bg-orion-bg-tertiary text-orion-fg-subtle",
            )}
          >
            {source.trigger}
          </span>
        )
      )}

      {showToggle && (
        <Toggle
          on={source.enabled}
          locked={source.locked}
          muted={unhealthy}
          onToggle={onToggle}
        />
      )}
    </button>
  );
}
