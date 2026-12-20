/**
 * Pure-helper tests for <FluidMemoryGraph /> (Stream A — Memory Graph rebuild,
 * TASK-008 + TASK-009).
 *
 * The fluid graph's PHYSICS is non-deterministic (a force layout), so — per the
 * spec's determinism note — we test the SIM'S INVARIANTS via its pure helpers
 * rather than asserting node positions. No DOM, no canvas, no tauri.
 *
 *   • Data mapping: paraCategory / id-prefix → cluster key (incl. misc fallback)
 *   • Label derivation from `<type>:<slug>` ids
 *   • Seeded jitter is deterministic + in range (placement stability)
 *   • LOD eviction (spec §7a): cap respected, only expanded+non-focus evicted,
 *     oldest-first ordering
 */

import { describe, it, expect } from "vitest";

import {
  CLUSTER_ROOM_LABEL,
  CLUSTER_TYPE_LABEL,
  MAX_LIVE_NODES,
  clusterKeyFor,
  clusterKeyForId,
  clusterKeyForNode,
  isParaEntityId,
  labelForId,
  planEviction,
  seedOffset,
  seededJitter,
  type EvictableNode,
  type RoomNode,
} from "@/components/explore/fluidGraphHelpers";

describe("clusterKeyFor (paraCategory → cluster key)", () => {
  it("maps the 5 PARA labels", () => {
    expect(clusterKeyFor("Projects")).toBe("projects");
    expect(clusterKeyFor("Areas")).toBe("areas");
    expect(clusterKeyFor("Resources")).toBe("resources");
    expect(clusterKeyFor("Archive")).toBe("archive");
    expect(clusterKeyFor("Inbox")).toBe("inbox");
  });

  it("falls back to misc for null / unknown", () => {
    expect(clusterKeyFor(null)).toBe("misc");
    expect(clusterKeyFor("Something")).toBe("misc");
    expect(clusterKeyFor("")).toBe("misc");
  });

  it("has a type + room label for every cluster key", () => {
    for (const key of [
      "projects",
      "areas",
      "resources",
      "archive",
      "inbox",
      "concepts",
      "misc",
    ] as const) {
      expect(typeof CLUSTER_TYPE_LABEL[key]).toBe("string");
      expect(CLUSTER_TYPE_LABEL[key].length).toBeGreaterThan(0);
      expect(typeof CLUSTER_ROOM_LABEL[key]).toBe("string");
      expect(CLUSTER_ROOM_LABEL[key].length).toBeGreaterThan(0);
    }
    expect(CLUSTER_TYPE_LABEL.concepts).toBe("Concept");
    expect(CLUSTER_ROOM_LABEL.concepts).toBe("Concepts");
  });
});

describe("clusterKeyForId (id prefix → cluster key)", () => {
  it("reads the `<paraType>:` prefix singular OR plural", () => {
    expect(clusterKeyForId("project:q3-launch")).toBe("projects");
    expect(clusterKeyForId("projects:q3-launch")).toBe("projects");
    expect(clusterKeyForId("area:health")).toBe("areas");
    expect(clusterKeyForId("resource:sarah")).toBe("resources");
    expect(clusterKeyForId("archive:2025-retro")).toBe("archive");
    expect(clusterKeyForId("inbox:reply")).toBe("inbox");
    expect(clusterKeyForId("task:reply-sarah")).toBe("misc");
  });

  it("routes a real/mangled PARA-entity id to misc (not concepts)", () => {
    expect(clusterKeyForId("proj_0yLhiEqTg8uy")).toBe("misc");
    expect(clusterKeyForId("task_05ntzADZUFWS")).toBe("misc");
    expect(clusterKeyForId("project-proj-orl2026-master")).toBe("misc");
    expect(clusterKeyForId("res-48026d40")).toBe("misc");
  });

  it("routes a free-text slug (no PARA prefix) to the Concepts room", () => {
    // The ~80% case: LLM `related_to` endpoints surfaced by a 2-hop expansion.
    expect(clusterKeyForId("chatbots")).toBe("concepts");
    expect(clusterKeyForId("no-colon-id")).toBe("concepts");
    expect(clusterKeyForId("weird:thing")).toBe("concepts");
    // A concept slug that merely STARTS with a PARA word stays a concept.
    expect(clusterKeyForId("project-archiving")).toBe("concepts");
    expect(clusterKeyForId("resource-categorization")).toBe("concepts");
  });
});

describe("isParaEntityId (real/mangled PARA-entity id vs concept slug)", () => {
  it("matches canonical underscore ids + the two mangled forms", () => {
    for (const id of [
      "proj_0yLhiEqTg8uy",
      "task_05ntzADZUFWS",
      "area_x",
      "res_session_logs",
      "inbox_x",
      "archive_x",
      "project-proj-h1b-imm-9k2v",
      "res-48026d40",
    ]) {
      expect(isParaEntityId(id)).toBe(true);
    }
  });

  it("does NOT match free-text concept slugs", () => {
    for (const id of [
      "ai",
      "chatbots",
      "project-archiving", // hyphen after `project`, no `_` → concept
      "resource-categorization",
      "task-management",
      "finances-area",
      "resources",
    ]) {
      expect(isParaEntityId(id)).toBe(false);
    }
  });
});

describe("clusterKeyForNode (canonical room classifier — data-verified)", () => {
  const mk = (
    paraCategory: RoomNode["paraCategory"],
    entityType: string,
    entityId: string,
  ): RoomNode => ({ paraCategory, entityType, entityId });

  it("routes filed PARA entities to their room", () => {
    expect(clusterKeyForNode(mk("Projects", "project", "proj_x"))).toBe(
      "projects",
    );
    expect(clusterKeyForNode(mk("Areas", "area", "area_x"))).toBe("areas");
    expect(clusterKeyForNode(mk("Resources", "resource", "res_x"))).toBe(
      "resources",
    );
    expect(clusterKeyForNode(mk("Archive", "archive", "archive_x"))).toBe(
      "archive",
    );
    expect(clusterKeyForNode(mk("Inbox", "inbox", "inbox_x"))).toBe("inbox");
  });

  it("keeps unfiled tasks in misc (entityType 'task', null paraCategory)", () => {
    expect(clusterKeyForNode(mk(null, "task", "task_05ntzADZUFWS"))).toBe(
      "misc",
    );
  });

  it("keeps mangled PARA-entity ids in misc, NOT concepts", () => {
    expect(clusterKeyForNode(mk(null, "", "project-proj-orl2026-master"))).toBe(
      "misc",
    );
    expect(clusterKeyForNode(mk(null, "", "res-48026d40"))).toBe("misc");
    expect(clusterKeyForNode(mk(null, "", "proj_orion-launch-2026"))).toBe(
      "misc",
    );
  });

  it("routes PARA-less concept slugs to the Concepts room", () => {
    for (const slug of [
      "ai",
      "chatbots",
      "composio",
      "financial-model",
      "project-archiving", // concept that looks project-ish — stays concept
      "resource-categorization",
      "task-management",
    ]) {
      expect(clusterKeyForNode(mk(null, "", slug))).toBe("concepts");
    }
  });
});

describe("labelForId", () => {
  it("strips the type prefix and humanizes slug separators", () => {
    expect(labelForId("project:q3-product-launch")).toBe("q3 product launch");
    expect(labelForId("resource:brand_voice_notes")).toBe("brand voice notes");
  });

  it("returns the id unchanged when there is no prefix", () => {
    expect(labelForId("plainid")).toBe("plainid");
  });
});

describe("seededJitter (deterministic placement)", () => {
  it("is deterministic for the same seed", () => {
    expect(seededJitter("project:x")).toBe(seededJitter("project:x"));
  });

  it("is in [0, 1)", () => {
    for (const s of ["a", "project:q3", "resource:sarah", "", "z".repeat(40)]) {
      const v = seededJitter(s);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("differs for different seeds (no collapse to one value)", () => {
    const a = seededJitter("project:a");
    const b = seededJitter("project:b");
    const c = seededJitter("area:c");
    // At least two of the three should differ.
    expect(new Set([a, b, c]).size).toBeGreaterThan(1);
  });
});

describe("seedOffset (entry-node placement, RNG-free)", () => {
  it("is deterministic and bounded to the ±60 cluster halo", () => {
    const o1 = seedOffset("project:q3");
    const o2 = seedOffset("project:q3");
    expect(o1).toEqual(o2);
    expect(Math.abs(o1.dx)).toBeLessThanOrEqual(60);
    expect(Math.abs(o1.dy)).toBeLessThanOrEqual(60);
  });
});

describe("planEviction (LOD cap — spec §7a)", () => {
  function mk(
    id: string,
    expanded: boolean,
    order: number,
    x = 0,
    y = 0,
  ): EvictableNode {
    return { id, expanded, order, x, y };
  }

  it("returns an empty set when under the cap", () => {
    const nodes = [mk("a", false, 0), mk("b", true, 1)];
    expect(planEviction(nodes, 1, "a", 10).size).toBe(0);
  });

  it("evicts exactly enough to fit incoming under the cap", () => {
    // cap 5, 5 live, +2 incoming → must evict 2.
    const nodes = [
      mk("entry", false, 0),
      mk("e1", true, 1),
      mk("e2", true, 2),
      mk("e3", true, 3),
      mk("e4", true, 4),
    ];
    const evict = planEviction(nodes, 2, "e4", 5);
    expect(evict.size).toBe(2);
    // oldest-first → e1, e2 (e3 newer is kept; e4 is the focus).
    expect(evict.has("e1")).toBe(true);
    expect(evict.has("e2")).toBe(true);
  });

  it("never evicts entry-snapshot nodes or the focus", () => {
    const nodes = [
      mk("entry1", false, 0),
      mk("entry2", false, 1),
      mk("focus", true, 2),
      mk("e1", true, 3),
    ];
    // Force a large eviction need: cap 1, +0 incoming → must drop 3.
    const evict = planEviction(nodes, 0, "focus", 1);
    expect(evict.has("entry1")).toBe(false);
    expect(evict.has("entry2")).toBe(false);
    expect(evict.has("focus")).toBe(false);
    // Only the one eligible expanded non-focus node can go.
    expect(evict.has("e1")).toBe(true);
  });

  it("uses MAX_LIVE_NODES=600 as the default cap", () => {
    expect(MAX_LIVE_NODES).toBe(600);
    const nodes = Array.from({ length: 600 }, (_, i) =>
      mk(`n${i}`, i > 0, i),
    );
    // 600 live + 1 incoming with the default cap → exactly 1 eviction.
    expect(planEviction(nodes, 1, "n0").size).toBe(1);
  });
});
