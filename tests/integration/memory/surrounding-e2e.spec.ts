/**
 * Surrounding-hover end-to-end flow (ISS-20260419-021 / S-6).
 *
 * Covers the JS pipeline:
 *   entityId
 *     → getSurroundingNeighborhood (Tauri, mocked)
 *     → resolveEntity (mocked)
 *     → hash + LRU cache check
 *     → LLM call (stubbed)
 *     → parseLlmOutput extracts `// cited: a, b, c`
 *     → cache stores + returns
 *
 * Second call: cached. forceRegenerate: bypasses cache.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ---- Mocks ----
vi.mock("@/lib/ipc/memory", async () => {
  const actual =
    await vi.importActual<Record<string, unknown>>("@/lib/ipc/memory");
  return {
    ...actual,
    getSurroundingNeighborhood: vi.fn(),
    pinSurroundingProse: vi.fn(),
  };
});
vi.mock("@/lib/memory/resolveEntity", () => ({
  resolveEntity: vi.fn(),
  clearEntityCache: vi.fn(),
}));

import {
  getSurroundingNeighborhood,
  type MemorySurroundingNeighborhood,
} from "@/lib/ipc/memory";
import { resolveEntity } from "@/lib/memory/resolveEntity";
import {
  clearNeighborhoodProseCache,
  getNeighborhoodProse,
  parseLlmOutput,
  __setSurroundingPromptForTest,
} from "@/lib/memory/neighborhoodProse";

function fakeNeighborhood(): MemorySurroundingNeighborhood {
  return {
    focusEntityId: "decision:sams-proposal",
    hop1: [
      {
        fromId: "decision:sams-proposal",
        toId: "project:butler-launch",
        neighborId: "project:butler-launch",
        edgeType: "references",
        strength: 0.8,
        source: "user",
        conversationId: null,
        createdAt: "2026-03-01T00:00:00Z",
        updatedAt: "2026-03-01T00:00:00Z",
      },
      {
        fromId: "decision:sams-proposal",
        toId: "area:billing",
        neighborId: "area:billing",
        edgeType: "belongs_to",
        strength: 0.6,
        source: "inferred",
        conversationId: null,
        createdAt: "2026-03-01T00:00:00Z",
        updatedAt: "2026-03-01T00:00:00Z",
      },
    ],
    hop2ByParent: {
      "project:butler-launch": [
        {
          fromId: "project:butler-launch",
          toId: "decision:engine-routing",
          neighborId: "decision:engine-routing",
          edgeType: "references",
          strength: 0.7,
          source: "user",
          conversationId: null,
          createdAt: "2026-03-01T00:00:00Z",
          updatedAt: "2026-03-01T00:00:00Z",
        },
      ],
      "area:billing": [],
    },
    chunks: [
      {
        chunkId: "chunk-abc123",
        entityId: "project:butler-launch",
        text: "Butler launch kickoff notes from March 12th meeting with Sam.",
      },
      {
        chunkId: "chunk-def456",
        entityId: "decision:sams-proposal",
        text: "The proposal argued for split client/server billing paths.",
      },
    ],
  };
}

describe("getNeighborhoodProse (ISS-20260419-021 S-6)", () => {
  beforeEach(() => {
    clearNeighborhoodProseCache();
    __setSurroundingPromptForTest("SYSTEM: test prompt");
    vi.mocked(getSurroundingNeighborhood).mockResolvedValue(fakeNeighborhood());
    vi.mocked(resolveEntity).mockResolvedValue({
      id: "decision:sams-proposal",
      name: "Sam's proposal",
      paraType: "project", // archive/resource/project all exercise the same path
      route: "decision://sams-proposal",
    });
  });

  it("fetches the neighborhood, calls the LLM, parses prose + cited ids", async () => {
    const callLlm = vi.fn(async () => {
      return `This decision sits at the center of your **Butler launch** work — it connects to **seven** chunks and anchors most recent thinking on cancellation. Closest sibling is the engine-routing decision.
// cited: chunk-abc123, chunk-def456, chunk-xyz789`;
    });

    const result = await getNeighborhoodProse("decision:sams-proposal", false, {
      callLlm,
    });

    expect(getSurroundingNeighborhood).toHaveBeenCalledWith(
      "decision:sams-proposal",
    );
    expect(callLlm).toHaveBeenCalledTimes(1);
    expect(result.prose).toContain("Butler launch");
    expect(result.prose).not.toMatch(/\/\/ cited:/);
    expect(result.citedChunkIds).toEqual([
      "chunk-abc123",
      "chunk-def456",
      "chunk-xyz789",
    ]);
    expect(result.fromCache).toBe(false);
    expect(result.neighborhoodContentHash.length).toBeGreaterThan(8);
  });

  it("returns cached result on second call (fromCache=true, no second LLM call)", async () => {
    const callLlm = vi.fn(async () => "The prose. \n// cited: c1");

    const first = await getNeighborhoodProse("decision:sams-proposal", false, {
      callLlm,
    });
    expect(first.fromCache).toBe(false);

    const second = await getNeighborhoodProse("decision:sams-proposal", false, {
      callLlm,
    });
    expect(callLlm).toHaveBeenCalledTimes(1);
    expect(second.fromCache).toBe(true);
    expect(second.prose).toBe(first.prose);
  });

  it("forceRegenerate bypasses the cache and triggers a fresh LLM call", async () => {
    const callLlm = vi
      .fn()
      .mockResolvedValueOnce("Prose one.\n// cited: c1")
      .mockResolvedValueOnce("Prose two.\n// cited: c2");

    const a = await getNeighborhoodProse("decision:sams-proposal", false, {
      callLlm,
    });
    const b = await getNeighborhoodProse(
      "decision:sams-proposal",
      true, // force
      { callLlm },
    );

    expect(callLlm).toHaveBeenCalledTimes(2);
    expect(a.prose).toBe("Prose one.");
    expect(b.prose).toBe("Prose two.");
    expect(b.fromCache).toBe(false);
  });

  it("handles a missing cited appendix gracefully (empty array)", async () => {
    const callLlm = vi.fn(async () => "Just the prose, no citations.");
    const result = await getNeighborhoodProse("decision:sams-proposal", false, {
      callLlm,
    });
    expect(result.prose).toBe("Just the prose, no citations.");
    expect(result.citedChunkIds).toEqual([]);
  });
});

describe("parseLlmOutput", () => {
  it("extracts prose + citedChunkIds when appendix present", () => {
    const raw = `First line.\nSecond line.\n// cited: a, b, c`;
    const { prose, citedChunkIds } = parseLlmOutput(raw);
    expect(prose).toBe("First line.\nSecond line.");
    expect(citedChunkIds).toEqual(["a", "b", "c"]);
  });

  it("tolerates extra whitespace in appendix", () => {
    const raw = `Body.\n//   cited:  chunk-1 ,  chunk-2  , chunk-3`;
    const { citedChunkIds } = parseLlmOutput(raw);
    expect(citedChunkIds).toEqual(["chunk-1", "chunk-2", "chunk-3"]);
  });

  it("returns empty array when no appendix present", () => {
    const { prose, citedChunkIds } = parseLlmOutput("Plain prose.");
    expect(prose).toBe("Plain prose.");
    expect(citedChunkIds).toEqual([]);
  });

  it("keeps leading whitespace inside prose but trims end", () => {
    const raw = `   Intro.\n// cited: a`;
    const { prose } = parseLlmOutput(raw);
    expect(prose).toBe("Intro.");
  });
});
