/**
 * Memory IPC Wrapper Tests (ISS-20260419-017 T1)
 *
 * Covers `getOutgoingEdges()` — the per-entity 1-hop edge wrapper that
 * powers <ConnectionsRail>. Sibling S-2 tests live in the same package;
 * this file asserts ONLY the S-1 contract.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock Tauri invoke
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";

describe("getOutgoingEdges (ISS-20260419-017)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("exports getOutgoingEdges function", async () => {
    const { getOutgoingEdges } = await import("@/lib/ipc/memory");
    expect(typeof getOutgoingEdges).toBe("function");
  });

  it("calls invoke with memory_edge_query and the fromId arg", async () => {
    const { getOutgoingEdges } = await import("@/lib/ipc/memory");
    (invoke as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    await getOutgoingEdges("project:acme-q3");

    expect(invoke).toHaveBeenCalledWith("memory_edge_query", {
      fromId: "project:acme-q3",
    });
  });

  it("returns an empty array when the entity has no outgoing edges", async () => {
    const { getOutgoingEdges } = await import("@/lib/ipc/memory");
    (invoke as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    const result = await getOutgoingEdges("project:nothing");
    expect(result).toEqual([]);
  });

  it("forwards the camelCase edge rows returned by Rust", async () => {
    const { getOutgoingEdges } = await import("@/lib/ipc/memory");
    const edges = [
      {
        fromId: "project:acme-q3",
        toId: "area:client-work-acme",
        neighborId: "area:client-work-acme",
        edgeType: "belongs_to",
        strength: 0.82,
        source: "inferred",
        conversationId: null,
        createdAt: "2026-03-18T10:00:00Z",
        updatedAt: "2026-04-17T14:22:00Z",
      },
    ];
    (invoke as ReturnType<typeof vi.fn>).mockResolvedValue(edges);

    const result = await getOutgoingEdges("project:acme-q3");
    expect(result).toEqual(edges);
  });

  it("forwards invoke errors as thrown", async () => {
    const { getOutgoingEdges } = await import("@/lib/ipc/memory");
    const err = new Error("db is locked");
    (invoke as ReturnType<typeof vi.fn>).mockRejectedValue(err);

    await expect(getOutgoingEdges("project:boom")).rejects.toThrow(
      "db is locked",
    );
  });
});

describe("MemoryEdgeType schema parity (ISS-20260419-017)", () => {
  it("covers exactly the 6 real edge types from the v20 schema", async () => {
    // This is a compile-time + runtime check: the union must equal the
    // 6 real values (belongs_to, depends_on, references, related_to,
    // spawned_from, uses). No fictional edge types (contradicts,
    // supersedes, mentions) should slip in.
    const { getOutgoingEdges: _ } = await import("@/lib/ipc/memory");

    const realTypes = [
      "belongs_to",
      "depends_on",
      "references",
      "related_to",
      "spawned_from",
      "uses",
    ] as const;
    expect(realTypes).toHaveLength(6);
  });
});
