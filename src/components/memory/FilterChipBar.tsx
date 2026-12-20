/**
 * FilterChipBar — composable filter chip bar for MemoryQuery (ISS-20260419-020 T4).
 *
 * Controlled component. Parent owns the MemoryQuery state; this renders the 4
 * visible facet groups (PARA, Edge, Time, Source) and emits `onChange(next)` on
 * every chip toggle.
 *
 * Schema reality (verified against memory_edges schema):
 * - Edge-type chips are disabled only for values listed in
 *   EDGE_TYPE_INACTIVE_TODAY (MemoryQuery.ts), which is currently empty, so
 *   all six render active.
 * - The visible chip bar has no `minStrength` slider; the underlying
 *   MemoryQuery still carries the value through to the backend.
 *
 * Per ai-with-you-gate.md:
 * - One gold action per view → the Reset link (tertiary Button uses gold
 *   underline). Chips themselves are neutral.
 * - "Save preset" is NOT in this component (Phase 2 / future work).
 *
 * Per orion-design-tokens / orion-component-standards:
 * - All colors are Orion tokens (zero raw Tailwind colors / dark: variants).
 * - All clickable controls are <Button> from @/components/ui (not raw <button>).
 * - No `rounded-*` classes (globally enforced 0px border-radius).
 * - No italic classes anywhere; no monospace fonts.
 */
"use client";

import type { JSX } from "react";

import { Button } from "@/components/ui";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  EDGE_TYPE_INACTIVE_TODAY,
  EDGE_TYPE_LABELS,
  EDGE_TYPE_VALUES,
  PARA_LABELS,
  PARA_VALUES,
  SOURCE_LABELS,
  SOURCE_VALUES,
  TIME_WINDOW_LABELS,
  TIME_WINDOW_VALUES,
  defaultMemoryQuery,
  isActiveFacet,
  serializeMemoryQuery,
  type EdgeSource,
  type EdgeType,
  type MemoryQuery,
  type PARACategory,
  type TimeWindow,
} from "@/lib/memory/MemoryQuery";
import { cn } from "@/lib/utils";

const INACTIVE_EDGE_TYPE_TOOLTIP =
  "Currently one edge type. Varies after enrichment upgrade (ISS-20260419-023).";

export interface FilterChipBarProps {
  query: MemoryQuery;
  onChange: (next: MemoryQuery) => void;
  className?: string;
}

export function FilterChipBar({
  query,
  onChange,
  className,
}: FilterChipBarProps): JSX.Element {
  // Toggle membership in an array facet (idempotent — clicking an already-
  // active value REMOVES it; clicking an inactive one ADDS it).
  function toggleArrayFacet<K extends "para" | "edgeType" | "source">(
    key: K,
    value: MemoryQuery[K] extends Array<infer Item> ? Item : never,
  ): void {
    const current = query[key] as Array<typeof value>;
    const next = current.includes(value)
      ? current.filter((v) => v !== value)
      : [...current, value];
    onChange({ ...query, [key]: next });
  }

  function setTimeWindow(value: TimeWindow): void {
    onChange({ ...query, timeWindow: value });
  }

  function reset(): void {
    onChange(defaultMemoryQuery());
  }

  const activeCount =
    query.para.length +
    query.edgeType.length +
    (query.timeWindow !== "all" ? 1 : 0) +
    query.source.length +
    (query.minStrength > 0 ? 1 : 0);

  const inactiveCount =
    PARA_VALUES.length +
    EDGE_TYPE_VALUES.length +
    TIME_WINDOW_VALUES.length +
    SOURCE_VALUES.length +
    1 -
    activeCount;

  return (
    <TooltipProvider delayDuration={150}>
      <div className={cn("w-full", className)}>
        <div
          role="toolbar"
          aria-label="Memory query chips"
          className={cn(
            "flex flex-wrap items-center gap-0",
            "border-t border-b border-orion-border",
            "py-[10px] mb-[10px]",
          )}
        >
          {/* PARA facet group */}
          <FacetGroup label="Para">
            {PARA_VALUES.map((value) => (
              <Chip
                key={value}
                active={isActiveFacet(query, "para", value)}
                onClick={() => toggleArrayFacet("para", value as PARACategory)}
              >
                {PARA_LABELS[value]}
              </Chip>
            ))}
          </FacetGroup>

          <FacetDivider />

          {/* Edge facet group — values in EDGE_TYPE_INACTIVE_TODAY render disabled */}
          <FacetGroup label="Edge">
            {EDGE_TYPE_VALUES.map((value) => {
              const inactiveToday = EDGE_TYPE_INACTIVE_TODAY.includes(value);
              const active = isActiveFacet(query, "edgeType", value);

              if (inactiveToday) {
                return (
                  <InactiveTodayChip
                    key={value}
                    label={EDGE_TYPE_LABELS[value]}
                  />
                );
              }

              return (
                <Chip
                  key={value}
                  active={active}
                  onClick={() =>
                    toggleArrayFacet("edgeType", value as EdgeType)
                  }
                >
                  {EDGE_TYPE_LABELS[value]}
                </Chip>
              );
            })}
          </FacetGroup>

          <FacetDivider />

          {/* Time facet group — scalar, click replaces */}
          <FacetGroup label="Time">
            {TIME_WINDOW_VALUES.map((value) => (
              <Chip
                key={value}
                active={isActiveFacet(query, "timeWindow", value)}
                onClick={() => setTimeWindow(value as TimeWindow)}
              >
                {TIME_WINDOW_LABELS[value]}
              </Chip>
            ))}
          </FacetGroup>

          <FacetDivider />

          {/* Source facet group */}
          <FacetGroup label="Source">
            {SOURCE_VALUES.map((value) => (
              <Chip
                key={value}
                active={isActiveFacet(query, "source", value)}
                onClick={() => toggleArrayFacet("source", value as EdgeSource)}
              >
                {SOURCE_LABELS[value]}
              </Chip>
            ))}
          </FacetGroup>

          <div className="ml-auto pl-3">
            <Button variant="tertiary" size="sm" onClick={reset}>
              Reset
            </Button>
          </div>
        </div>

        <p className="text-[11.5px] text-orion-fg-faint leading-[1.55] py-1 pb-[22px] max-w-[700px]">
          Chips compose. Remove one and the results widen; add one and they
          narrow.{" "}
          <strong className="text-orion-fg-muted font-medium">
            {activeCount} facets active, {inactiveCount} inactive.
          </strong>
        </p>

        {/* Permanent expression panel — shows the serialized query */}
        <div
          className={cn(
            "flex items-center gap-[14px]",
            "px-4 py-3 mb-6",
            "bg-orion-bg-secondary border border-orion-border",
          )}
        >
          <span
            className={cn(
              "text-[10px] font-semibold uppercase shrink-0",
              "tracking-[0.14em] text-orion-fg-faint",
            )}
          >
            Query
          </span>
          <code
            className={cn(
              "flex-1 text-[12px] leading-[1.55] text-orion-fg-muted",
            )}
            style={{ fontFamily: "inherit" }}
            data-testid="filter-chip-bar-expression"
          >
            {serializeMemoryQuery(query)}
          </code>
        </div>
      </div>
    </TooltipProvider>
  );
}

// ─── Internal building blocks ─────────────────────────────────────────────

function FacetGroup({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <div
      className={cn("flex items-center gap-[6px] px-3 py-1")}
      data-facet-group={label}
    >
      <span
        className={cn(
          "text-[10px] font-semibold uppercase pr-1 shrink-0",
          "tracking-[0.12em] text-orion-fg-faint",
        )}
      >
        {label}
      </span>
      {children}
    </div>
  );
}

function FacetDivider(): JSX.Element {
  return (
    <span aria-hidden="true" className="w-px h-[22px] bg-orion-border mx-1" />
  );
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <Button
      variant="tertiary"
      size="sm"
      onClick={onClick}
      data-active={active}
      className={cn(
        // Override the tertiary defaults: chips are neutral surfaces, not
        // gold-text underlines. We re-style via className with !important-
        // adjacent precedence (cn last-wins).
        "h-auto px-[11px] py-[5px] text-[11.5px] no-underline",
        "inline-flex items-center gap-[7px] select-none",
        "border border-orion-border border-l-2 border-l-transparent",
        "bg-orion-bg-tertiary",
        active
          ? "text-orion-fg border-l-orion-gold"
          : "text-orion-fg-muted hover:text-orion-fg",
      )}
    >
      {active && (
        <span
          aria-hidden="true"
          className="w-[5px] h-[5px] bg-orion-gold inline-block"
        />
      )}
      <span>{children}</span>
    </Button>
  );
}

function InactiveTodayChip({ label }: { label: string }): JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          aria-disabled="true"
          data-inactive-today="true"
          className={cn(
            "inline-flex items-center gap-[7px] select-none",
            "h-auto px-[11px] py-[5px] text-[11.5px]",
            "bg-transparent text-orion-fg-faint",
            "border border-dashed border-orion-border-muted",
            "border-l-2 border-l-orion-border-muted",
            "cursor-not-allowed",
          )}
        >
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {INACTIVE_EDGE_TYPE_TOOLTIP}
      </TooltipContent>
    </Tooltip>
  );
}
