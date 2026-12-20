// @ts-nocheck — Dormant alongside its source (see WFS-ui-revert-2026-04-23, AGENTS.md (Repo workflow)). Source already has @ts-nocheck.
/**
 * <LocalGraph /> unit tests (ISS-20260419-019 T3 / T7).
 *
 * Covers render states, node shape mapping, edge hop differentiation,
 * hover + click + keyboard.
 *
 * Uses `layoutOverride` to skip the async fetch pipeline — the underlying
 * layout math is already covered by localGraph.spec.ts.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

import { LocalGraph } from "@/components/memory/LocalGraph";
import type { LayoutResult } from "@/lib/memory/localGraph";

vi.mock("@/lib/memory/buildLocalGraphData", () => ({
  buildLocalGraphData: vi.fn(),
}));

// ----------------------------------------------------------------------------
// Fixtures
// ----------------------------------------------------------------------------

const FOCUS = { x: 700, y: 400, r: 26 };

function focusOnlyLayout(): LayoutResult {
  return {
    focus: FOCUS,
    ring1: { r: 170 },
    ring2: { r: 310 },
    viewBox: { width: 1200, height: 720 },
    nodes: [
      {
        id: "project:focus",
        name: "Focus Entity",
        paraType: "project",
        x: FOCUS.x,
        y: FOCUS.y,
        ring: 0,
        degree: 0,
        r: 26,
      },
    ],
    edges: [],
  };
}

function richLayout(): LayoutResult {
  return {
    focus: FOCUS,
    ring1: { r: 170 },
    ring2: { r: 310 },
    viewBox: { width: 1200, height: 720 },
    nodes: [
      {
        id: "project:focus",
        name: "Focus",
        paraType: "project",
        x: FOCUS.x,
        y: FOCUS.y,
        ring: 0,
        degree: 3,
        r: 26,
      },
      {
        id: "project:one",
        name: "Pi Subagent",
        paraType: "project",
        x: 700,
        y: 230,
        ring: 1,
        degree: 2,
        edgeType: "depends_on",
        r: 14,
      },
      {
        id: "area:two",
        name: "BrandOps",
        paraType: "area",
        x: 860,
        y: 340,
        ring: 1,
        degree: 3,
        edgeType: "references",
        r: 15,
      },
      {
        id: "resource:three",
        name: "Editorial Patterns",
        paraType: "resource",
        x: 540,
        y: 400,
        ring: 1,
        degree: 1,
        edgeType: "belongs_to",
        r: 13,
      },
      {
        id: "resource:child",
        name: "Pi MCP Adapter",
        paraType: "resource",
        x: 600,
        y: 120,
        ring: 2,
        degree: 0,
        edgeType: "related_to",
        r: 9,
      },
    ],
    edges: [
      {
        fromId: "project:focus",
        toId: "project:one",
        hop: 1,
        edgeType: "depends_on",
        strength: 0.9,
        source: "inferred",
      },
      {
        fromId: "project:focus",
        toId: "area:two",
        hop: 1,
        edgeType: "references",
        strength: 0.8,
        source: "inferred",
      },
      {
        fromId: "project:focus",
        toId: "resource:three",
        hop: 1,
        edgeType: "belongs_to",
        strength: 0.7,
        source: "inferred",
      },
      {
        fromId: "project:one",
        toId: "resource:child",
        hop: 2,
        edgeType: "related_to",
        strength: 0.5,
        source: "inferred",
      },
    ],
  };
}

// ----------------------------------------------------------------------------
// Tests
// ----------------------------------------------------------------------------

describe("<LocalGraph /> (ISS-20260419-019 T3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders loading state when no override + fetch pending", async () => {
    const { buildLocalGraphData } =
      await import("@/lib/memory/buildLocalGraphData");
    (buildLocalGraphData as any).mockReturnValue(new Promise(() => {})); // never resolves

    render(<LocalGraph entityId="project:focus" />);
    expect(screen.getByTestId("local-graph-loading")).toBeTruthy();
  });

  it("renders empty state when only focus node survives", () => {
    render(
      <LocalGraph
        entityId="project:focus"
        layoutOverride={focusOnlyLayout()}
      />,
    );
    expect(screen.getByTestId("local-graph-empty")).toBeTruthy();
    expect(screen.queryByTestId("local-graph-kbd")).toBeNull();
  });

  it("renders the 4 sector labels + 2 ring guides", () => {
    render(
      <LocalGraph entityId="project:focus" layoutOverride={richLayout()} />,
    );
    expect(screen.getByTestId("lg-label-depends").textContent).toContain(
      "depends on",
    );
    expect(screen.getByTestId("lg-label-refs").textContent).toContain(
      "references",
    );
    expect(screen.getByTestId("lg-label-related").textContent).toContain(
      "related to",
    );
    expect(screen.getByTestId("lg-label-belongs").textContent).toContain(
      "belongs to",
    );
    expect(screen.getByTestId("lg-ring1")).toBeTruthy();
    expect(screen.getByTestId("lg-ring2")).toBeTruthy();
  });

  it("renders nodes with paraType data attribute for styling assertions", () => {
    render(
      <LocalGraph entityId="project:focus" layoutOverride={richLayout()} />,
    );
    const nodes = screen.getAllByTestId("lg-node");
    expect(nodes).toHaveLength(5);
    const paraTypes = nodes.map((el) => el.getAttribute("data-para-type"));
    expect(paraTypes).toContain("project");
    expect(paraTypes).toContain("area");
    expect(paraTypes).toContain("resource");
  });

  it("renders edges with hop=1 and hop=2 data attributes", () => {
    render(
      <LocalGraph entityId="project:focus" layoutOverride={richLayout()} />,
    );
    const edges = screen.getAllByTestId("lg-edge");
    const hops = edges.map((e) => e.getAttribute("data-hop"));
    expect(hops.filter((h) => h === "1")).toHaveLength(3);
    expect(hops.filter((h) => h === "2")).toHaveLength(1);
  });

  it("fires onNavigate when a node is clicked", () => {
    const onNavigate = vi.fn();
    render(
      <LocalGraph
        entityId="project:focus"
        layoutOverride={richLayout()}
        onNavigate={onNavigate}
      />,
    );
    const nodes = screen.getAllByTestId("lg-node");
    const ringOneNode = nodes.find(
      (n) => n.getAttribute("data-node-id") === "project:one",
    )!;
    fireEvent.click(ringOneNode);
    expect(onNavigate).toHaveBeenCalledWith("project", "project:one");
  });

  it("shows tooltip on mouse enter", () => {
    render(
      <LocalGraph entityId="project:focus" layoutOverride={richLayout()} />,
    );
    const area = screen
      .getAllByTestId("lg-node")
      .find((n) => n.getAttribute("data-node-id") === "area:two")!;
    fireEvent.mouseEnter(area);
    expect(screen.getByTestId("local-graph-tip")).toBeTruthy();
    expect(screen.getByTestId("tip-name").textContent).toBe("BrandOps");
  });

  it("j walks ring-1 nodes forward, Enter navigates", () => {
    const onNavigate = vi.fn();
    render(
      <LocalGraph
        entityId="project:focus"
        layoutOverride={richLayout()}
        onNavigate={onNavigate}
      />,
    );

    act(() => {
      fireEvent.keyDown(window, { key: "j" });
    });
    act(() => {
      fireEvent.keyDown(window, { key: "Enter" });
    });
    expect(onNavigate).toHaveBeenCalled();
  });

  it("Escape calls onBack", () => {
    const onBack = vi.fn();
    render(
      <LocalGraph
        entityId="project:focus"
        layoutOverride={richLayout()}
        onBack={onBack}
      />,
    );
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(onBack).toHaveBeenCalled();
  });

  it("has aria-label on the svg root", () => {
    render(
      <LocalGraph entityId="project:focus" layoutOverride={richLayout()} />,
    );
    const svg = screen.getByTestId("local-graph-svg");
    expect(svg.getAttribute("aria-label")).toBe("2-hop local graph");
  });

  it("renders error state when buildLocalGraphData rejects", async () => {
    const { buildLocalGraphData } =
      await import("@/lib/memory/buildLocalGraphData");
    (buildLocalGraphData as any).mockRejectedValue(new Error("DB down"));

    render(<LocalGraph entityId="project:focus" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByTestId("local-graph-error")).toBeTruthy();
  });
});
