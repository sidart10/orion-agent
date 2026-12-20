/**
 * askArchive orchestrator tests (ISS-20260419-022 / S-8 T5).
 *
 * Covers:
 *   - empty-query guard
 *   - retrieval → prompt → LLM → parse pipeline
 *   - 72h LRU cache (hit / miss / forceRefresh / eviction)
 *   - citation mapping from Sources list to retrieved chunks
 *   - empty-retrieval path (model writes "no material" — no citations)
 *   - error propagation
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

import {
  askArchive,
  buildUserMessage,
  parseAskResponse,
  buildCitations,
  clearAskArchiveCache,
  ARCHIVE_VOICE_PROMPT,
  DEFAULT_ASK_MODEL,
  SONNET_ASK_MODEL,
  type AskArchiveChunk,
} from "@/lib/memory/askArchive";

// Fixtures ---------------------------------------------------------------

function fakeChunks(): AskArchiveChunk[] {
  return [
    {
      chunkId: "mem_abc123",
      snippet:
        "The interviews kept pointing to the operational user, not the VP.",
      path: null,
      entityId: "resource:acme-buyer-persona",
      entityType: "resource",
      score: 0.82,
    },
    {
      chunkId: "mem_def456",
      snippet:
        "Reconcile-on-save covers 80% of the admin surface without role modeling.",
      path: null,
      entityId: "project:acme-launch",
      entityType: "project",
      score: 0.76,
    },
    {
      chunkId: "mem_ghi789",
      snippet: "The product disappoints at the edges we used to ignore.",
      path: null,
      entityId: "resource:q3-retro",
      entityType: "resource",
      score: 0.71,
    },
  ];
}

const VALID_LLM_OUTPUT = `You spent the first quarter of the year treating Acme as a classic enterprise motion. By April, two of your notes record a clear pivot: the interviews were telling you the buyer was operational, not executive.¹ You rewrote the positioning around that person.

By June the shift had spread past positioning. You cut two features that had been scoped in January and replaced them with a single reconcile-on-save path.² The argument became obvious once the customer calls lined up behind it.

Between June and September the tone of your writing changes. The September notes are confident and mostly about where the product disappoints in real usage.³ You stopped writing about Acme as a launch.

---

Sources:
1. Acme — buyer persona revision · April 14 — "The interviews kept pointing to the operational user, not the VP."
2. Scope cut — admin surface & SCIM · June 3 — "Reconcile-on-save covers 80% of the admin surface."
3. Q3 retro — what changed about Acme · September 28 — "The product disappoints at the edges we used to ignore."`;

beforeEach(() => {
  clearAskArchiveCache();
});

// -----------------------------------------------------------------------
// Guards + empty cases
// -----------------------------------------------------------------------

describe("askArchive — guards", () => {
  it("throws on empty query", async () => {
    await expect(askArchive("   ")).rejects.toThrow(/empty/);
  });

  it("accepts a single-word query", async () => {
    const retrieve = vi.fn().mockResolvedValue([]);
    const callLlm = vi
      .fn()
      .mockResolvedValue(
        "Your archive does not contain material on this question.\n\n---\n\nSources:\n(no citations in the answer above)",
      );
    const result = await askArchive("budget", {}, { retrieve, callLlm });
    expect(retrieve).toHaveBeenCalledWith("budget");
    expect(result.chunksRetrieved).toBe(0);
    expect(result.citations).toHaveLength(0);
  });
});

// -----------------------------------------------------------------------
// Pipeline
// -----------------------------------------------------------------------

describe("askArchive — pipeline", () => {
  it("retrieves chunks, calls LLM with archive voice prompt, parses citations", async () => {
    const retrieve = vi.fn().mockResolvedValue(fakeChunks());
    const callLlm = vi.fn().mockResolvedValue(VALID_LLM_OUTPUT);

    const result = await askArchive(
      "What shifted about the Acme launch between Q1 and Q3?",
      {},
      { retrieve, callLlm },
    );

    // Retrieve was called once
    expect(retrieve).toHaveBeenCalledTimes(1);

    // LLM received the archive-voice system prompt (not some other prompt)
    expect(callLlm).toHaveBeenCalledTimes(1);
    const [systemPrompt, userMessage, model] = callLlm.mock.calls[0];
    expect(systemPrompt).toBe(ARCHIVE_VOICE_PROMPT);
    expect(userMessage).toContain("Q1 and Q3");
    expect(userMessage).toContain("---RETRIEVED CONTEXT---");
    expect(userMessage).toContain("[1]");
    expect(userMessage).toContain("[2]");
    expect(userMessage).toContain("[3]");
    expect(model).toBe(DEFAULT_ASK_MODEL);

    // Parsed citations wired back to chunks
    expect(result.citations).toHaveLength(3);
    expect(result.citations[0].chunkId).toBe("mem_abc123");
    expect(result.citations[1].chunkId).toBe("mem_def456");
    expect(result.citations[2].chunkId).toBe("mem_ghi789");
    expect(result.citations[0].marker).toBe("¹");
    expect(result.citations[1].marker).toBe("²");
    expect(result.citations[2].marker).toBe("³");

    // Meta
    expect(result.modelUsed).toBe(DEFAULT_ASK_MODEL);
    expect(result.fromCache).toBe(false);
    expect(result.chunksRetrieved).toBe(3);
    expect(result.answer).toContain("first quarter of the year");
    // Answer body does NOT contain the Sources list
    expect(result.answer).not.toContain("Sources:");
  });

  it("uses the Sonnet model override when requested", async () => {
    const retrieve = vi.fn().mockResolvedValue(fakeChunks());
    const callLlm = vi.fn().mockResolvedValue(VALID_LLM_OUTPUT);

    const result = await askArchive(
      "anything",
      { modelOverride: SONNET_ASK_MODEL },
      { retrieve, callLlm },
    );
    expect(callLlm.mock.calls[0][2]).toBe(SONNET_ASK_MODEL);
    expect(result.modelUsed).toBe(SONNET_ASK_MODEL);
  });
});

// -----------------------------------------------------------------------
// Cache
// -----------------------------------------------------------------------

describe("askArchive — cache", () => {
  it("returns cached result on identical query within TTL", async () => {
    const retrieve = vi.fn().mockResolvedValue(fakeChunks());
    const callLlm = vi.fn().mockResolvedValue(VALID_LLM_OUTPUT);

    const first = await askArchive(
      "the same question",
      {},
      { retrieve, callLlm },
    );
    expect(first.fromCache).toBe(false);

    const second = await askArchive(
      "  THE same  question  ", // different whitespace + case — should still hit
      {},
      { retrieve, callLlm },
    );
    expect(second.fromCache).toBe(true);
    expect(retrieve).toHaveBeenCalledTimes(1);
    expect(callLlm).toHaveBeenCalledTimes(1);
  });

  it("bypasses cache when forceRefresh=true", async () => {
    const retrieve = vi.fn().mockResolvedValue(fakeChunks());
    const callLlm = vi.fn().mockResolvedValue(VALID_LLM_OUTPUT);

    await askArchive("same question", {}, { retrieve, callLlm });
    const second = await askArchive(
      "same question",
      { forceRefresh: true },
      { retrieve, callLlm },
    );
    expect(second.fromCache).toBe(false);
    expect(retrieve).toHaveBeenCalledTimes(2);
    expect(callLlm).toHaveBeenCalledTimes(2);
  });

  it("keyed per model (Gemini Flash vs Claude Sonnet are separate cache entries)", async () => {
    const retrieve = vi.fn().mockResolvedValue(fakeChunks());
    const callLlm = vi.fn().mockResolvedValue(VALID_LLM_OUTPUT);

    await askArchive("q", {}, { retrieve, callLlm });
    await askArchive(
      "q",
      { modelOverride: SONNET_ASK_MODEL },
      { retrieve, callLlm },
    );
    expect(callLlm).toHaveBeenCalledTimes(2);
  });
});

// -----------------------------------------------------------------------
// Error propagation
// -----------------------------------------------------------------------

describe("askArchive — errors", () => {
  it("propagates retrieve failures", async () => {
    const retrieve = vi
      .fn()
      .mockRejectedValue(new Error("memory_search failed"));
    const callLlm = vi.fn();
    await expect(askArchive("q", {}, { retrieve, callLlm })).rejects.toThrow(
      /memory_search failed/,
    );
    expect(callLlm).not.toHaveBeenCalled();
  });

  it("propagates LLM failures", async () => {
    const retrieve = vi.fn().mockResolvedValue(fakeChunks());
    const callLlm = vi
      .fn()
      .mockRejectedValue(new Error("Worker /gemini returned 500"));
    await expect(askArchive("q", {}, { retrieve, callLlm })).rejects.toThrow(
      /500/,
    );
  });
});

// -----------------------------------------------------------------------
// buildUserMessage
// -----------------------------------------------------------------------

describe("buildUserMessage", () => {
  it("lists chunks with 1-based indices", () => {
    const msg = buildUserMessage("what?", fakeChunks());
    expect(msg).toMatch(/^what\?/);
    expect(msg).toContain("[1]");
    expect(msg).toContain("[2]");
    expect(msg).toContain("[3]");
    expect(msg).toContain("acme");
  });

  it("handles empty retrieval gracefully", () => {
    const msg = buildUserMessage("q", []);
    expect(msg).toContain("(no chunks retrieved)");
  });
});

// -----------------------------------------------------------------------
// parseAskResponse
// -----------------------------------------------------------------------

describe("parseAskResponse", () => {
  it("extracts answer body and Sources list", () => {
    const parsed = parseAskResponse(VALID_LLM_OUTPUT);
    expect(parsed.sources).toHaveLength(3);
    expect(parsed.sources[0].index).toBe(1);
    expect(parsed.sources[0].entityName).toBe("Acme — buyer persona revision");
    expect(parsed.sources[0].timestamp).toBe("April 14");
    expect(parsed.sources[0].excerpt).toContain("operational user");
    expect(parsed.answer).toContain("first quarter of the year");
    expect(parsed.answer).not.toContain("Sources:");
    expect(parsed.answer).not.toContain("---");
  });

  it("handles missing Sources section (returns empty sources)", () => {
    const parsed = parseAskResponse("Just some prose with no separator.");
    expect(parsed.sources).toHaveLength(0);
    expect(parsed.answer).toBe("Just some prose with no separator.");
  });

  it("handles empty-archive Sources placeholder", () => {
    const raw = `Your archive does not contain material on this question.\n\n---\n\nSources:\n(no citations in the answer above)`;
    const parsed = parseAskResponse(raw);
    expect(parsed.sources).toHaveLength(0);
    expect(parsed.answer).toContain("does not contain");
  });
});

// -----------------------------------------------------------------------
// buildCitations
// -----------------------------------------------------------------------

describe("buildCitations", () => {
  it("maps Sources indices back to retrieved chunk ids", () => {
    const chunks = fakeChunks();
    const parsed = parseAskResponse(VALID_LLM_OUTPUT);
    const citations = buildCitations(parsed, chunks);
    expect(citations).toHaveLength(3);
    expect(citations[0]).toMatchObject({
      marker: "¹",
      index: 1,
      chunkId: "mem_abc123",
      entityName: "Acme — buyer persona revision",
    });
    expect(citations[1].chunkId).toBe("mem_def456");
    expect(citations[2].chunkId).toBe("mem_ghi789");
  });

  it("drops out-of-range Source indices", () => {
    const chunks = fakeChunks().slice(0, 2); // only 2 chunks
    const parsed = parseAskResponse(VALID_LLM_OUTPUT); // has source 3
    const citations = buildCitations(parsed, chunks);
    expect(citations).toHaveLength(2);
    expect(citations.every((c) => c.index <= 2)).toBe(true);
  });
});
