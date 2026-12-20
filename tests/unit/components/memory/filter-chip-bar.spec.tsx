/**
 * FilterChipBar component tests (ISS-20260419-020 T4).
 *
 * Verifies controlled-component behaviour, inactive-today edge chips,
 * Reset action, expression panel, and design-token compliance.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { FilterChipBar } from "@/components/memory";
import {
  DEFAULT_MEMORY_QUERY,
  defaultMemoryQuery,
  type MemoryQuery,
} from "@/lib/memory/MemoryQuery";

const COMPONENT_PATH = join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "src",
  "components",
  "memory",
  "FilterChipBar.tsx",
);

let onChange: (next: MemoryQuery) => void;

beforeEach(() => {
  onChange = vi.fn();
});

describe("FilterChipBar", () => {
  it("renders all 4 facet groups", () => {
    render(<FilterChipBar query={defaultMemoryQuery()} onChange={onChange} />);

    expect(screen.getByText("Para")).toBeInTheDocument();
    expect(screen.getByText("Edge")).toBeInTheDocument();
    expect(screen.getByText("Time")).toBeInTheDocument();
    expect(screen.getByText("Source")).toBeInTheDocument();
  });

  it("clicking an inactive PARA chip toggles it ON via onChange", async () => {
    const user = userEvent.setup();
    render(<FilterChipBar query={defaultMemoryQuery()} onChange={onChange} />);

    await user.click(screen.getByRole("button", { name: "Projects" }));

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ para: ["projects"] }),
    );
  });

  it("clicking an active PARA chip toggles it OFF via onChange", async () => {
    const user = userEvent.setup();
    const query: MemoryQuery = { ...defaultMemoryQuery(), para: ["projects"] };
    render(<FilterChipBar query={query} onChange={onChange} />);

    await user.click(screen.getByRole("button", { name: /Projects/ }));

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ para: [] }),
    );
  });

  it("after ISS-20260419-023 T7, no edge chips are data-inactive-today", () => {
    // T7: classifier + graded strength landed, so all 6 edge types are
    // populatable. EDGE_TYPE_INACTIVE_TODAY is now empty and no chip
    // should carry the disabled marker.
    render(<FilterChipBar query={defaultMemoryQuery()} onChange={onChange} />);

    const inactiveChips = document.querySelectorAll(
      '[data-inactive-today="true"]',
    );
    expect(inactiveChips).toHaveLength(0);
  });

  it("clicking any edge chip calls onChange after the ISS-023 T7 flip", async () => {
    // T7: chips are no longer disabled, so any click should toggle the facet.
    const user = userEvent.setup();
    render(<FilterChipBar query={defaultMemoryQuery()} onChange={onChange} />);

    // Find any edge chip in the Edge facet group (all chips are active now).
    const edgeGroup = document.querySelector('[data-facet-group="Edge"]');
    expect(edgeGroup).toBeTruthy();
    const firstChip = edgeGroup?.querySelector("button");
    expect(firstChip).toBeTruthy();
    await user.click(firstChip as HTMLElement);

    expect(onChange).toHaveBeenCalled();
  });

  it("Reset button restores the default MemoryQuery", async () => {
    const user = userEvent.setup();
    const query: MemoryQuery = {
      para: ["projects"],
      edgeType: ["related_to"],
      timeWindow: "30d",
      source: ["inferred"],
      minStrength: 0.5,
    };
    render(<FilterChipBar query={query} onChange={onChange} />);

    await user.click(screen.getByRole("button", { name: "Reset" }));

    expect(onChange).toHaveBeenCalledWith({
      para: [],
      edgeType: [],
      timeWindow: "all",
      source: [],
      minStrength: 0,
    });
  });

  it("expression panel renders the serialized query", () => {
    const query: MemoryQuery = {
      para: ["projects"],
      edgeType: [],
      timeWindow: "30d",
      source: ["inferred"],
      minStrength: 0,
    };
    render(<FilterChipBar query={query} onChange={onChange} />);

    const expr = screen.getByTestId("filter-chip-bar-expression");
    expect(expr).toHaveTextContent(
      "PARA=Projects · time=last 30 days · source=enrichment",
    );
  });

  it("does NOT render a Save preset button (Phase 2 scope)", () => {
    render(<FilterChipBar query={defaultMemoryQuery()} onChange={onChange} />);
    expect(screen.queryByText(/Save preset/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Save as preset/i)).not.toBeInTheDocument();
  });

  it("component source contains zero raw Tailwind colors / dark variants / italic / mono fonts", () => {
    const raw = readFileSync(COMPONENT_PATH, "utf-8");
    // Strip JSDoc/line comments so we scan ONLY effective code (class strings,
    // identifiers) — comments may legitimately mention forbidden words while
    // explaining the rule itself.
    const source = raw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");

    // Forbidden raw Tailwind color tokens (per orion-design-tokens.md)
    const forbiddenPatterns = [
      /\btext-gray-/,
      /\bbg-gray-/,
      /\btext-red-\d/,
      /\bbg-red-\d/,
      /\btext-blue-\d/,
      /\bbg-blue-\d/,
      /\btext-amber-\d/,
      /\bbg-amber-\d/,
      /\btext-zinc-\d/,
      /\bbg-zinc-\d/,
      /\bbg-emerald-\d/,
      /\bbg-yellow-\d/,
      /\btext-green-\d/,
      /\bbg-green-\d/,
      /\bdark:text-/,
      /\bdark:bg-/,
      /\bdark:border-/,
      /\bitalic\b/,
      /\bfont-mono\b/,
      /JetBrains/,
      /Menlo/,
      /\brounded-(?:xs|sm|md|lg|xl|2xl|3xl|full)/,
    ];

    for (const pattern of forbiddenPatterns) {
      expect(source).not.toMatch(pattern);
    }
  });

  it("default query has all facets inactive (sanity check on imported constant)", () => {
    expect(DEFAULT_MEMORY_QUERY.timeWindow).toBe("all");
    expect(DEFAULT_MEMORY_QUERY.minStrength).toBe(0);
  });
});
