/**
 * ConnectionsRail unit tests (ISS-20260419-017 T3).
 *
 * Covers rendering + sort + keyboard + empty/loading/error + footer.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  act,
  fireEvent,
} from "@testing-library/react";
import type { MemoryEdgeRow } from "@/lib/ipc/memory";

// ---- Mocks ----
vi.mock("@/lib/ipc/memory", async () => {
  const actual = await vi.importActual<any>("@/lib/ipc/memory");
  return {
    ...actual,
    getOutgoingEdges: vi.fn(),
  };
});
vi.mock("@/lib/memory/resolveEntity", () => ({
  resolveEntity: vi.fn(),
  clearEntityCache: vi.fn(),
}));

import { getOutgoingEdges } from "@/lib/ipc/memory";
import { resolveEntity } from "@/lib/memory/resolveEntity";
import { ConnectionsRail } from "@/components/memory/ConnectionsRail";

// ---- Fixtures ----

function makeEdge(
  toId: string,
  edgeType: MemoryEdgeRow["edgeType"],
  strength: number,
  updatedAt = "2026-04-17T10:00:00Z",
  source: MemoryEdgeRow["source"] = "inferred",
): MemoryEdgeRow {
  return {
    fromId: "project:acme-q3",
    toId,
    edgeType,
    strength,
    source,
    conversationId: null,
    createdAt: "2026-03-01T10:00:00Z",
    updatedAt,
    // 2e: forward mock (focus is `fromId`) → neighbor opposite focus is `toId`.
    neighborId: toId,
  };
}

// Real resolver signature: { id, name, paraType, route } where `id` equals
// the entityId we were asked to resolve. Tests must mirror that contract
// because the component passes `entity.id` to `onNavigate`.
const mockResolve = (id: string, name: string, paraType: any) => ({
  id,
  name,
  paraType,
  route: `${paraType}://${id.split(":").slice(1).join(":")}`,
});

// Stamp each asked-for id onto the resolve result — used by
// `.mockResolvedValue(mockMatchingId(...))` pattern which only sees one id
// at a time per-test. The old 2-arg form is forwarded through a wrapper
// that auto-derives a stable id from the name when tests don't care.
const mockResolveByName = (name: string, paraType: any) =>
  mockResolve(
    `${paraType}:${name.toLowerCase().replace(/\s+/g, "-")}`,
    name,
    paraType,
  );

// 8-edge fixture.
function eightEdges(): MemoryEdgeRow[] {
  return [
    makeEdge(
      "project:pi-subagent-pipeline",
      "depends_on",
      0.9,
      "2026-04-17T10:00:00Z",
    ),
    makeEdge(
      "area:motion-token-library",
      "depends_on",
      0.85,
      "2026-04-16T10:00:00Z",
    ),
    makeEdge(
      "project:q2-acme-onboarding-retro",
      "related_to",
      0.6,
      "2026-04-17T09:00:00Z",
    ),
    makeEdge(
      "resource:editorial-layout-patterns",
      "related_to",
      0.55,
      "2026-04-15T10:00:00Z",
    ),
    makeEdge("contact:priya", "references", 0.5, "2026-04-14T10:00:00Z"),
    makeEdge(
      "resource:acme-brand-guidelines-2026",
      "references",
      0.48,
      "2026-04-13T10:00:00Z",
    ),
    makeEdge(
      "area:brand-refresh-kickoff-feb-24",
      "spawned_from",
      0.45,
      "2026-04-12T10:00:00Z",
    ),
    makeEdge(
      "area:client-work-acme",
      "belongs_to",
      0.4,
      "2026-04-11T10:00:00Z",
    ),
  ];
}

const eightResolveSetup = () => {
  (resolveEntity as any).mockImplementation(async (id: string) => {
    const map: Record<string, { name: string; paraType: string }> = {
      "project:pi-subagent-pipeline": {
        name: "Pi Subagent Pipeline",
        paraType: "project",
      },
      "area:motion-token-library": {
        name: "Motion Token Library",
        paraType: "area",
      },
      "project:q2-acme-onboarding-retro": {
        name: "Q2 Acme onboarding retro",
        paraType: "project",
      },
      "resource:editorial-layout-patterns": {
        name: "Editorial Layout Patterns",
        paraType: "resource",
      },
      "contact:priya": {
        name: "Priya — stakeholder profile",
        paraType: "contact",
      },
      "resource:acme-brand-guidelines-2026": {
        name: "Acme Brand Guidelines 2026",
        paraType: "resource",
      },
      "area:brand-refresh-kickoff-feb-24": {
        name: "Brand refresh kickoff — Feb 24",
        paraType: "area",
      },
      "area:client-work-acme": { name: "Client Work — Acme", paraType: "area" },
    };
    const entry = map[id];
    if (!entry) return null;
    return mockResolve(id, entry.name, entry.paraType);
  });
};

// ---- Tests ----

describe("ConnectionsRail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders loading state before edges arrive", () => {
    (getOutgoingEdges as any).mockReturnValue(new Promise(() => {})); // never resolves
    render(<ConnectionsRail entityId="project:acme-q3" entityType="project" />);
    expect(screen.getByTestId("rail-loading")).toBeInTheDocument();
  });

  it("renders empty state when zero edges", async () => {
    (getOutgoingEdges as any).mockResolvedValue([]);
    render(<ConnectionsRail entityId="project:acme-q3" entityType="project" />);
    await waitFor(() => {
      expect(screen.getByTestId("rail-empty")).toBeInTheDocument();
    });
    expect(screen.getByTestId("rail-empty").textContent).toMatch(
      /No connections yet/i,
    );
  });

  it("renders error state when getOutgoingEdges rejects", async () => {
    (getOutgoingEdges as any).mockRejectedValue(new Error("db locked"));
    render(<ConnectionsRail entityId="project:acme-q3" entityType="project" />);
    await waitFor(() => {
      expect(screen.getByTestId("rail-error")).toBeInTheDocument();
    });
  });

  it("renders 8 rows when 8 edges resolve (top-N ranking)", async () => {
    (getOutgoingEdges as any).mockResolvedValue(eightEdges());
    eightResolveSetup();

    render(<ConnectionsRail entityId="project:acme-q3" entityType="project" />);

    await waitFor(() => {
      expect(screen.getAllByTestId("bl-row")).toHaveLength(8);
    });
  });

  it("caps rendering to limit prop", async () => {
    (getOutgoingEdges as any).mockResolvedValue(eightEdges());
    eightResolveSetup();

    render(
      <ConnectionsRail
        entityId="project:acme-q3"
        entityType="project"
        limit={3}
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId("bl-row")).toHaveLength(3);
    });
  });

  it("renders partial list when edges.length < 8", async () => {
    const edges = eightEdges().slice(0, 3);
    (getOutgoingEdges as any).mockResolvedValue(edges);
    eightResolveSetup();

    render(<ConnectionsRail entityId="project:acme-q3" entityType="project" />);

    await waitFor(() => {
      expect(screen.getAllByTestId("bl-row")).toHaveLength(3);
    });
  });

  it("resolves raw PARA neighbor ids through typed keys", async () => {
    (getOutgoingEdges as any).mockResolvedValue([
      makeEdge("area_launch", "related_to", 0.5),
    ]);
    (resolveEntity as any).mockImplementation(async (id: string) => {
      if (id === "area_launch") return null;
      if (id === "area:area_launch") {
        return mockResolve("area:area_launch", "Launch Area", "area");
      }
      return null;
    });

    render(
      <ConnectionsRail
        entityId="proj_focus"
        entityType="project"
        focusName="Focus"
        variant="explore"
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId("bl-row")).toHaveLength(1);
    });
    expect(getOutgoingEdges).toHaveBeenCalledWith("proj_focus");
    expect(resolveEntity).toHaveBeenCalledWith("area_launch");
    expect(resolveEntity).toHaveBeenCalledWith("area:area_launch");
    expect(screen.getByTestId("bl-name").textContent).toBe("Launch Area");
  });

  it("uses the compact Explore rail presentation", async () => {
    (getOutgoingEdges as any).mockResolvedValue([
      makeEdge("resource:r", "references", 0.6),
    ]);
    (resolveEntity as any).mockResolvedValue(
      mockResolve("resource:r", "Reference Library", "resource"),
    );

    const { container } = render(
      <ConnectionsRail
        entityId="project:focus"
        entityType="project"
        focusName="Orion Launch 2026"
        variant="explore"
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId("bl-row")).toHaveLength(1);
    });
    expect(screen.getByTestId("rail-title").textContent).toBe("Connections");
    expect(screen.getByTestId("rail-focus-name").textContent).toBe("Orion Launch 2026");
    expect(screen.queryByTestId("rail-near-link")).not.toBeInTheDocument();
    expect(screen.queryByTestId("para-chip")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rail-kbd")).not.toBeInTheDocument();
    expect(container.textContent).not.toMatch(/every 6 hours|enrichment pass/i);
  });

  it("sorts by strength DESC then updated_at DESC", async () => {
    // Two edges with identical strength; the newer updated_at wins.
    const edges: MemoryEdgeRow[] = [
      makeEdge("project:older", "depends_on", 0.5, "2026-01-01T00:00:00Z"),
      makeEdge("project:newer", "depends_on", 0.5, "2026-04-17T00:00:00Z"),
      makeEdge("project:top", "depends_on", 0.9, "2026-01-01T00:00:00Z"),
    ];
    (getOutgoingEdges as any).mockResolvedValue(edges);
    (resolveEntity as any).mockImplementation(async (id: string) => {
      if (id.endsWith("older")) return mockResolve(id, "Older", "project");
      if (id.endsWith("newer")) return mockResolve(id, "Newer", "project");
      return mockResolve(id, "Top", "project");
    });

    render(<ConnectionsRail entityId="project:acme-q3" entityType="project" />);

    await waitFor(() => {
      expect(screen.getAllByTestId("bl-row")).toHaveLength(3);
    });
    const names = screen.getAllByTestId("bl-name").map((n) => n.textContent);
    expect(names).toEqual(["Top", "Newer", "Older"]);
  });

  it("PARA chip uses project styling for project paraType", async () => {
    (getOutgoingEdges as any).mockResolvedValue([
      makeEdge("project:p", "references", 0.5),
    ]);
    (resolveEntity as any).mockResolvedValue(mockResolveByName("P", "project"));

    render(<ConnectionsRail entityId="project:acme-q3" entityType="project" />);
    await waitFor(() => {
      expect(screen.getByTestId("para-chip")).toBeInTheDocument();
    });
    const chip = screen.getByTestId("para-chip");
    expect(chip.getAttribute("data-para-type")).toBe("project");
    expect(chip.textContent).toBe("Project");
  });

  it("PARA chip labels match paraType for area/resource/contact", async () => {
    (getOutgoingEdges as any).mockResolvedValue([
      makeEdge("area:a", "references", 0.7),
      makeEdge("resource:r", "references", 0.6),
      makeEdge("contact:c", "references", 0.5),
    ]);
    (resolveEntity as any).mockImplementation(async (id: string) => {
      if (id.startsWith("area")) return mockResolveByName("AName", "area");
      if (id.startsWith("resource"))
        return mockResolveByName("RName", "resource");
      return mockResolveByName("CName", "contact");
    });

    render(<ConnectionsRail entityId="project:x" entityType="project" />);
    await waitFor(() => {
      expect(screen.getAllByTestId("para-chip")).toHaveLength(3);
    });
    const chips = screen.getAllByTestId("para-chip");
    expect(chips.map((c) => c.getAttribute("data-para-type"))).toEqual([
      "area",
      "resource",
      "contact",
    ]);
    expect(chips.map((c) => c.textContent)).toEqual([
      "Area",
      "Resource",
      "Contact",
    ]);
  });

  it("footer renders only when proposed inferred edges exist past baseline", async () => {
    (getOutgoingEdges as any).mockResolvedValue([
      makeEdge(
        "project:p",
        "related_to",
        0.5,
        "2026-04-17T10:00:00Z",
        "inferred",
      ),
    ]);
    (resolveEntity as any).mockResolvedValue(mockResolveByName("P", "project"));

    // Baseline older than the edge → should render footer
    const { unmount } = render(
      <ConnectionsRail
        entityId="project:x"
        entityType="project"
        inferredBaseline="2026-01-01T00:00:00Z"
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("rail-foot")).toBeInTheDocument();
    });
    expect(screen.getByTestId("rail-foot-title").textContent).toMatch(
      /1 new connection proposed/,
    );
    unmount();
  });

  it("footer hidden when baseline is newer than edges", async () => {
    (getOutgoingEdges as any).mockResolvedValue([
      makeEdge(
        "project:p",
        "related_to",
        0.5,
        "2026-01-01T00:00:00Z",
        "inferred",
      ),
    ]);
    (resolveEntity as any).mockResolvedValue(mockResolveByName("P", "project"));

    render(
      <ConnectionsRail
        entityId="project:x"
        entityType="project"
        inferredBaseline="2026-04-17T00:00:00Z"
      />,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("bl-row")).toHaveLength(1);
    });
    expect(screen.queryByTestId("rail-foot")).not.toBeInTheDocument();
  });

  it("footer hidden when all edges are user/agent (not inferred)", async () => {
    (getOutgoingEdges as any).mockResolvedValue([
      makeEdge("project:p", "references", 0.5, "2026-04-17T10:00:00Z", "user"),
    ]);
    (resolveEntity as any).mockResolvedValue(mockResolveByName("P", "project"));

    render(
      <ConnectionsRail
        entityId="project:x"
        entityType="project"
        inferredBaseline="2026-01-01T00:00:00Z"
      />,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("bl-row")).toHaveLength(1);
    });
    expect(screen.queryByTestId("rail-foot")).not.toBeInTheDocument();
  });

  it("keyboard j walks focus to next row", async () => {
    (getOutgoingEdges as any).mockResolvedValue(eightEdges());
    eightResolveSetup();

    render(<ConnectionsRail entityId="project:x" entityType="project" />);
    await waitFor(() => {
      expect(screen.getAllByTestId("bl-row")).toHaveLength(8);
    });

    // Focus first row
    const rows = screen.getAllByTestId("bl-row");
    act(() => {
      rows[0].focus();
    });

    act(() => {
      fireEvent.keyDown(window, { key: "j" });
    });
    expect(document.activeElement).toBe(rows[1]);
  });

  it("Enter dispatches onNavigate with focused row entity", async () => {
    (getOutgoingEdges as any).mockResolvedValue(eightEdges().slice(0, 2));
    eightResolveSetup();

    const onNavigate = vi.fn();
    render(
      <ConnectionsRail
        entityId="project:x"
        entityType="project"
        onNavigate={onNavigate}
      />,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("bl-row")).toHaveLength(2);
    });

    const rows = screen.getAllByTestId("bl-row");
    act(() => {
      rows[0].focus();
    });
    act(() => {
      fireEvent.keyDown(window, { key: "Enter" });
    });
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith(
      "project",
      "project:pi-subagent-pipeline",
    );
  });

  it("click on a row triggers navigate", async () => {
    (getOutgoingEdges as any).mockResolvedValue(eightEdges().slice(0, 1));
    eightResolveSetup();

    const onNavigate = vi.fn();
    render(
      <ConnectionsRail
        entityId="project:x"
        entityType="project"
        onNavigate={onNavigate}
      />,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("bl-row")).toHaveLength(1);
    });

    fireEvent.click(screen.getByTestId("bl-row"));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith(
      "project",
      "project:pi-subagent-pipeline",
    );
  });

  it("without onNavigate prop, falls back to window event", async () => {
    (getOutgoingEdges as any).mockResolvedValue(eightEdges().slice(0, 1));
    eightResolveSetup();

    const listener = vi.fn();
    window.addEventListener("orion:navigate-entity", listener as any);

    render(<ConnectionsRail entityId="project:x" entityType="project" />);
    await waitFor(() => {
      expect(screen.getAllByTestId("bl-row")).toHaveLength(1);
    });

    fireEvent.click(screen.getByTestId("bl-row"));
    expect(listener).toHaveBeenCalled();
    window.removeEventListener("orion:navigate-entity", listener as any);
  });

  it("has keyboard legend when rows present", async () => {
    (getOutgoingEdges as any).mockResolvedValue(eightEdges());
    eightResolveSetup();
    render(<ConnectionsRail entityId="project:x" entityType="project" />);
    await waitFor(() => {
      expect(screen.getByTestId("rail-kbd")).toBeInTheDocument();
    });
    const legend = screen.getByTestId("rail-kbd").textContent;
    expect(legend).toMatch(/j/);
    expect(legend).toMatch(/k/);
    expect(legend).toMatch(/walk/);
    expect(legend).toMatch(/open/);
    expect(legend).toMatch(/focus rail/);
    expect(legend).toMatch(/exit/);
  });

  it('rail-title reads "Connected to"', async () => {
    (getOutgoingEdges as any).mockResolvedValue([]);
    render(<ConnectionsRail entityId="project:x" entityType="project" />);
    await waitFor(() => {
      expect(screen.getByTestId("rail-empty")).toBeInTheDocument();
    });
    expect(screen.getByTestId("rail-title").textContent).toBe("Connected to");
  });

  it("rail-count reads the resolved row count", async () => {
    (getOutgoingEdges as any).mockResolvedValue(eightEdges().slice(0, 3));
    eightResolveSetup();
    render(<ConnectionsRail entityId="project:x" entityType="project" />);
    await waitFor(() => {
      expect(screen.getByTestId("rail-count").textContent).toBe("3");
    });
  });
});
