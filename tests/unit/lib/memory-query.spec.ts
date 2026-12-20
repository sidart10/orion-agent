import { describe, expect, it } from "vitest";

import {
  DEFAULT_MEMORY_QUERY,
  EDGE_TYPE_INACTIVE_TODAY,
  defaultMemoryQuery,
  isActiveFacet,
  serializeMemoryQuery,
} from "@/lib/memory/MemoryQuery";

describe("MemoryQuery helpers", () => {
  it("returns a fresh default query with all facets inactive", () => {
    const query = defaultMemoryQuery();

    expect(query).toEqual({
      para: [],
      edgeType: [],
      timeWindow: "all",
      source: [],
      minStrength: 0,
    });
    expect(query).not.toBe(DEFAULT_MEMORY_QUERY);
    expect(query.para).not.toBe(DEFAULT_MEMORY_QUERY.para);
    expect(query.edgeType).not.toBe(DEFAULT_MEMORY_QUERY.edgeType);
    expect(query.source).not.toBe(DEFAULT_MEMORY_QUERY.source);
  });

  it("serializes the default query as all memory", () => {
    expect(serializeMemoryQuery(defaultMemoryQuery())).toBe("all memory");
  });

  it("serializes active para, time, and enrichment source facets", () => {
    expect(
      serializeMemoryQuery({
        para: ["projects"],
        edgeType: [],
        timeWindow: "30d",
        source: ["inferred"],
        minStrength: 0,
      }),
    ).toBe("PARA=Projects · time=last 30 days · source=enrichment");
  });

  it("joins multiple para values in order", () => {
    expect(
      serializeMemoryQuery({
        para: ["projects", "areas"],
        edgeType: [],
        timeWindow: "all",
        source: [],
        minStrength: 0,
      }),
    ).toBe("PARA=Projects,Areas");
  });

  it("supports edge, source, and minStrength serialization together", () => {
    expect(
      serializeMemoryQuery({
        para: [],
        edgeType: ["related_to"],
        timeWindow: "7d",
        source: ["user", "agent"],
        minStrength: 0.5,
      }),
    ).toBe(
      "edge=related_to · time=last 7 days · source=user,agent · strength>=0.5",
    );
  });

  it("reports active state for array and scalar facets", () => {
    const query = {
      para: ["projects"],
      edgeType: ["related_to"],
      timeWindow: "90d",
      source: ["inferred"],
      minStrength: 0.5,
    } as const;

    expect(isActiveFacet(query, "para", "projects")).toBe(true);
    expect(isActiveFacet(query, "para", "archive")).toBe(false);
    expect(isActiveFacet(query, "timeWindow", "90d")).toBe(true);
    expect(isActiveFacet(query, "minStrength", 0.5)).toBe(true);
    expect(isActiveFacet(query, "minStrength", 0)).toBe(false);
  });

  it("marks all edge types live after ISS-20260419-023 classifier flip", () => {
    // T7: after T2-T6 shipped + classifier preference default-off, all 6
    // edge types are technically populatable — chips activate immediately.
    expect(EDGE_TYPE_INACTIVE_TODAY).toHaveLength(0);
  });
});
