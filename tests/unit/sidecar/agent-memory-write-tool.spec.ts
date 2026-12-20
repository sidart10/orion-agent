/**
 * Agent accumulation-memory write tool (Phase 3 / 3a — MEM-01, Option 2).
 *
 * Covers these acceptance items:
 *   (a) the `remember` tool appends MARKDOWN to the per-agent bundle
 *   (b) the tool makes NO memory_chunks / DB write (invoke is never called)
 *   (c) cap enforced at write — oversized append trims w/ visible marker, never empties
 *   (d) parity: both engines' assembled prompt contains the bundle
 *   (e) D9: the subagent-dispatch body path does NOT include the bundle
 *
 * Test harness mirrors tests/unit/sidecar/memory-tools.spec.ts (mock tool()
 * captures name + handler; mock createSdkMcpServer; invoke is a spy). All temp
 * dirs are mkdtempSync + rmSync in afterEach (Tier 4 temp-file convention).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import {
  appendAgentMemory,
  appendJournalEntry,
  enforceAgentMemoryCap,
  resolveAgentMemoryDir,
  resolveAgentMemoryFile,
  resolveJournalDir,
  resolveJournalFile,
  safeAgentMemorySlug,
  buildAgentMemorySection,
  formatAgentMemoryEntry,
  AUTO_MEMORY_MAX_LINES,
  AUTO_MEMORY_MAX_BYTES,
  DEFAULT_AGENT_MEMORY_SLUG,
} from "../../../src-tauri/sidecar/agents/agent-memory.mjs";

import { createMemoryMcpServer } from "../../../src-tauri/sidecar/memory/tools.mjs";

import {
  buildOrionSystemPrompt,
} from "../../../src-tauri/sidecar/engine/pi-system-prompt.mjs";


// ---------------------------------------------------------------------------
// Mock deps for createMemoryMcpServer (memory-tools.spec.ts pattern).
// ---------------------------------------------------------------------------

interface ToolDef {
  name: string;
  handler: (input: Record<string, unknown>) => Promise<{
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  }>;
}

function createMockDeps(extra: Record<string, unknown> = {}) {
  const tools: ToolDef[] = [];
  const mockTool = (
    name: string,
    _description: string,
    _schema: unknown,
    handler: ToolDef["handler"],
  ) => {
    const toolDef = { name, handler };
    tools.push(toolDef);
    return toolDef;
  };
  const mockCreateSdkMcpServer = (config: { name: string; tools: unknown[] }) => ({
    ...config,
    _type: "mock-mcp-server",
  });
  const invoke = vi.fn();
  return {
    deps: {
      tool: mockTool,
      createSdkMcpServer: mockCreateSdkMcpServer,
      log: vi.fn(),
      invoke,
      getConversationId: () => "conv-123",
      ...extra,
    },
    tools,
    invoke,
  };
}

function getHandler(tools: ToolDef[], name: string): ToolDef["handler"] {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error(`tool ${name} not found`);
  return t.handler;
}

// ---------------------------------------------------------------------------

describe("Phase 3a — agent-memory module (shared)", () => {
  let vault: string;

  beforeEach(() => {
    vault = mkdtempSync(join(tmpdir(), "orion-agent-memory-test-"));
  });
  afterEach(() => {
    rmSync(vault, { recursive: true, force: true });
  });

  it("resolveAgentMemoryDir scopes under .orion/agent-memory/<slug>", () => {
    const dir = resolveAgentMemoryDir({ vaultRoot: vault, agentSlug: "architect" });
    expect(dir).toBe(join(vault, ".orion", "agent-memory", "architect"));
    expect(resolveAgentMemoryFile({ vaultRoot: vault, agentSlug: "architect" })).toBe(
      join(vault, ".orion", "agent-memory", "architect", "MEMORY.md"),
    );
  });

  it("safeAgentMemorySlug falls back to the default-Orion bucket for null/unsafe slugs", () => {
    expect(safeAgentMemorySlug(null)).toBe(DEFAULT_AGENT_MEMORY_SLUG);
    expect(safeAgentMemorySlug("")).toBe(DEFAULT_AGENT_MEMORY_SLUG);
    expect(safeAgentMemorySlug("../escape")).toBe(DEFAULT_AGENT_MEMORY_SLUG);
    expect(safeAgentMemorySlug("a/b")).toBe(DEFAULT_AGENT_MEMORY_SLUG);
    expect(safeAgentMemorySlug("architect")).toBe("architect");
  });

  it("resolveAgentMemoryDir returns null when no vault root", () => {
    expect(resolveAgentMemoryDir({ vaultRoot: null, agentSlug: "x" })).toBeNull();
    expect(resolveAgentMemoryFile({ vaultRoot: undefined, agentSlug: "x" })).toBeNull();
  });

  it("(a) appendAgentMemory writes MARKDOWN to the per-agent bundle (creates dir)", () => {
    const res = appendAgentMemory({
      vaultRoot: vault,
      agentSlug: "architect",
      content: "User prefers morning meetings",
      kind: "fact",
      tags: ["preference"],
      conversationId: "conv-9",
      now: new Date("2026-06-17T10:00:00Z"),
    });
    expect(res.ok).toBe(true);
    expect(res.slug).toBe("architect");
    const file = join(vault, ".orion", "agent-memory", "architect", "MEMORY.md");
    expect(existsSync(file)).toBe(true);
    const body = readFileSync(file, "utf8");
    expect(body).toContain("# Agent Memory");
    expect(body).toContain("User prefers morning meetings");
    // provenance stamp
    expect(body).toContain("kind: fact");
    expect(body).toContain("date: 2026-06-17");
    expect(body).toContain("source: agent");
    expect(body).toContain("session: conv-9");
    expect(body).toContain("tags: preference");
  });

  it("appends additional entries without clobbering the first", () => {
    appendAgentMemory({ vaultRoot: vault, agentSlug: "scribe", content: "First fact" });
    appendAgentMemory({ vaultRoot: vault, agentSlug: "scribe", content: "Second fact" });
    const body = readFileSync(
      join(vault, ".orion", "agent-memory", "scribe", "MEMORY.md"),
      "utf8",
    );
    expect(body).toContain("First fact");
    expect(body).toContain("Second fact");
    // header appears exactly once
    expect(body.match(/# Agent Memory/g)?.length).toBe(1);
  });

  it("returns no-vault reason and skips write gracefully when vault is null", () => {
    const res = appendAgentMemory({ vaultRoot: null, agentSlug: "x", content: "hi" });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no vault root");
  });

  it("null/unset agentSlug routes to the default-Orion bucket", () => {
    const res = appendAgentMemory({ vaultRoot: vault, agentSlug: null, content: "global fact" });
    expect(res.ok).toBe(true);
    expect(res.slug).toBe(DEFAULT_AGENT_MEMORY_SLUG);
    expect(
      existsSync(join(vault, ".orion", "agent-memory", DEFAULT_AGENT_MEMORY_SLUG, "MEMORY.md")),
    ).toBe(true);
  });

  // -------------------------------------------------------------------------
  // (c) Cap enforcement at the write site — visible marker, never empty.
  // -------------------------------------------------------------------------

  it("(c) enforceAgentMemoryCap trims oldest body lines with a VISIBLE marker, keeps header", () => {
    const header = "# Agent Memory";
    const body = Array.from({ length: AUTO_MEMORY_MAX_LINES + 50 }, (_, i) => `line ${i}`).join("\n");
    const text = `${header}\n${body}`;
    const capped = enforceAgentMemoryCap(text);
    const lines = capped.split("\n");
    expect(lines.length).toBeLessThanOrEqual(AUTO_MEMORY_MAX_LINES);
    expect(capped).toContain(header); // header preserved
    expect(capped).toContain("older entries trimmed"); // visible marker
    // newest line survives, oldest is gone
    expect(capped).toContain(`line ${AUTO_MEMORY_MAX_LINES + 49}`);
    expect(capped).not.toContain("\nline 0\n");
    // never empty
    expect(capped.trim().length).toBeGreaterThan(0);
  });

  it("(c) enforceAgentMemoryCap respects the BYTE cap with a visible marker, never empties", () => {
    const header = "# Agent Memory";
    // ~120KB of body across few lines (forces the byte cap, not the line cap)
    const big = "x".repeat(60 * 1024);
    const text = `${header}\n${big}\n${big}`;
    const capped = enforceAgentMemoryCap(text);
    expect(Buffer.byteLength(capped, "utf8")).toBeLessThanOrEqual(AUTO_MEMORY_MAX_BYTES);
    expect(capped).toContain(header);
    expect(capped.trim().length).toBeGreaterThan(0);
  });

  it("(c) appendAgentMemory enforces the cap at the write site and reports trimmed:true", () => {
    // Seed a near-cap file.
    const dir = join(vault, ".orion", "agent-memory", "librarian");
    mkdirSync(dir, { recursive: true });
    const seed =
      "# Agent Memory\n" +
      Array.from({ length: AUTO_MEMORY_MAX_LINES + 10 }, (_, i) => `- old entry ${i}`).join("\n") +
      "\n";
    writeFileSync(join(dir, "MEMORY.md"), seed, "utf8");

    const res = appendAgentMemory({
      vaultRoot: vault,
      agentSlug: "librarian",
      content: "brand new entry",
    });
    expect(res.ok).toBe(true);
    expect(res.trimmed).toBe(true);
    const body = readFileSync(join(dir, "MEMORY.md"), "utf8");
    expect(body.split("\n").length).toBeLessThanOrEqual(AUTO_MEMORY_MAX_LINES + 1);
    expect(body).toContain("brand new entry"); // newest kept
    expect(body).toContain("older entries trimmed"); // visible marker
    expect(body).toContain("# Agent Memory"); // header kept
    expect(body.trim().length).toBeGreaterThan(0); // never empty
  });

  it("formatAgentMemoryEntry stamps provenance and indents multi-line content", () => {
    const entry = formatAgentMemoryEntry({
      content: "line one\nline two",
      kind: "episode",
      source: "agent",
      now: new Date("2026-06-17T00:00:00Z"),
    });
    expect(entry).toContain("kind: episode");
    expect(entry).toContain("date: 2026-06-17");
    expect(entry).toContain("  line one");
    expect(entry).toContain("  line two");
  });

  // -------------------------------------------------------------------------
  // Loader.
  // -------------------------------------------------------------------------

  it("buildAgentMemorySection returns '' for empty / missing bundle", () => {
    expect(buildAgentMemorySection({ vaultRoot: vault, agentSlug: "nobody" })).toBe("");
    expect(buildAgentMemorySection({ vaultRoot: null, agentSlug: "x" })).toBe("");
  });

  it("buildAgentMemorySection emits the accumulated section after a write", () => {
    appendAgentMemory({ vaultRoot: vault, agentSlug: "seeker", content: "remembered thing" });
    const section = buildAgentMemorySection({ vaultRoot: vault, agentSlug: "seeker" });
    expect(section).toContain("Accumulated Agent Memory");
    expect(section).toContain("remembered thing");
  });

  it("buildAgentMemorySection caps an over-large hand-edited bundle with a visible marker (never empty)", () => {
    const dir = join(vault, ".orion", "agent-memory", "sorter");
    mkdirSync(dir, { recursive: true });
    const huge =
      "# Agent Memory\n" +
      Array.from({ length: AUTO_MEMORY_MAX_LINES + 100 }, (_, i) => `- entry ${i}`).join("\n");
    writeFileSync(join(dir, "MEMORY.md"), huge, "utf8");
    const section = buildAgentMemorySection({ vaultRoot: vault, agentSlug: "sorter" });
    expect(section.length).toBeGreaterThan(0);
    expect(section).toContain("truncated");
  });
});

// ---------------------------------------------------------------------------
// (a)+(b) The `remember` MCP tool — markdown write, NO DB write.
// ---------------------------------------------------------------------------

describe("Phase 3a — remember MCP tool", () => {
  let vault: string;
  beforeEach(() => {
    vault = mkdtempSync(join(tmpdir(), "orion-remember-tool-test-"));
  });
  afterEach(() => {
    rmSync(vault, { recursive: true, force: true });
  });

  it("registers the `remember` tool on the orion server (both engines bridge it)", () => {
    const { deps, tools } = createMockDeps({ vaultRoot: vault, agentSlug: "architect" });
    createMemoryMcpServer(deps);
    expect(tools.some((t) => t.name === "remember")).toBe(true);
  });

  it("(a) handler appends markdown to the per-agent bundle", async () => {
    const { deps, tools } = createMockDeps({ vaultRoot: vault, agentSlug: "architect" });
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "remember");
    const result = await handler({ content: "decided on freemium pricing", kind: "fact" });
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain("Remembered");
    const file = join(vault, ".orion", "agent-memory", "architect", "MEMORY.md");
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toContain("decided on freemium pricing");
  });

  it("(b) the remember handler makes NO memory_chunks / memory_store DB write (only the enqueue-only index_path signal)", async () => {
    const { deps, tools, invoke } = createMockDeps({ vaultRoot: vault, agentSlug: "architect" });
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "remember");
    await handler({ content: "this must not hit the DB" });
    // The old `remember` wrote into memory_chunks (memory_store) — that MUST NOT
    // happen. The ONLY bridge call allowed is the VAL-003 enqueue-only signal.
    const commands = invoke.mock.calls.map((c) => c[0]);
    expect(commands).not.toContain("memory_store");
    expect(commands).not.toContain("memoryStore");
    expect(commands).toEqual(["index_path"]);
  });

  // VAL-003: the remember write signals the VAL-001 reindex queue so the
  // remembered fact becomes searchable on the next query. appendAgentMemory
  // lives OUTSIDE the PARA body-walk, so it must target the explicit MEMORY.md
  // path with source='agent-memory'.
  it("(VAL-003) the remember handler signals index_path for the agent-memory MEMORY.md", async () => {
    const { deps, tools, invoke } = createMockDeps({ vaultRoot: vault, agentSlug: "architect" });
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "remember");
    await handler({ content: "remembered for live indexing" });

    const indexCall = invoke.mock.calls.find((c) => c[0] === "index_path");
    expect(indexCall, "remember must signal index_path").toBeTruthy();
    const args = indexCall![1] as { path: string; source: string };
    expect(args.source).toBe("agent-memory");
    expect(args.path).toBe(
      join(vault, ".orion", "agent-memory", "architect", "MEMORY.md"),
    );
  });

  it("(VAL-003) a failing index_path signal does NOT break the remember write (fail-soft)", async () => {
    const { deps, tools, invoke } = createMockDeps({ vaultRoot: vault, agentSlug: "architect" });
    invoke.mockRejectedValue(new Error("bridge down"));
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "remember");
    const result = await handler({ content: "survives a dead bridge" });
    // The markdown write still succeeded.
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain("Remembered");
    const file = join(vault, ".orion", "agent-memory", "architect", "MEMORY.md");
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toContain("survives a dead bridge");
  });

  it("(VAL-003) appendAgentMemory fires index_path directly when given an invoke bridge", async () => {
    const invoke = vi.fn().mockResolvedValue({ enqueued: true });
    const res = appendAgentMemory({
      vaultRoot: vault,
      agentSlug: "scribe",
      content: "direct append signal",
      invoke,
    });
    expect(res.ok).toBe(true);
    // allow the fire-and-forget microtask to settle
    await Promise.resolve();
    const call = invoke.mock.calls.find((c) => c[0] === "index_path");
    expect(call).toBeTruthy();
    expect((call![1] as { source: string }).source).toBe("agent-memory");
    expect((call![1] as { path: string }).path).toBe(
      join(vault, ".orion", "agent-memory", "scribe", "MEMORY.md"),
    );
  });

  it("default-Orion bucket when no agentSlug threaded", async () => {
    const { deps, tools } = createMockDeps({ vaultRoot: vault }); // no agentSlug
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "remember");
    const result = await handler({ content: "global note" });
    expect(result.isError).toBeFalsy();
    expect(
      existsSync(join(vault, ".orion", "agent-memory", "orion", "MEMORY.md")),
    ).toBe(true);
  });

  it("appendJournalEntry writes a dated append-only journal file", () => {
    expect(resolveJournalDir({ vaultRoot: vault })).toBe(join(vault, ".orion", "journal"));
    expect(
      resolveJournalFile({ vaultRoot: vault, now: new Date("2026-06-22T09:00:00Z") }),
    ).toBe(join(vault, ".orion", "journal", "2026-06-22.md"));

    const now = new Date("2026-06-22T09:00:00Z");
    const first = appendJournalEntry({
      vaultRoot: vault,
      content: "Chose journal-first synthesis for the dream cycle",
      tags: ["decision"],
      conversationId: "conv-123",
      now,
    });
    const second = appendJournalEntry({
      vaultRoot: vault,
      content: "Kept reflections staged for review",
      now,
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(first.date).toBe("2026-06-22");
    const body = readFileSync(join(vault, ".orion", "journal", "2026-06-22.md"), "utf8");
    expect(body).toContain("# Journal - 2026-06-22");
    expect(body).toContain("Chose journal-first synthesis");
    expect(body).toContain("Kept reflections staged");
    expect(body.match(/# Journal/g)?.length).toBe(1);
    expect(body).toContain("kind: episode");
    expect(body).toContain("source: journal");
    expect(body).toContain("session: conv-123");
  });

  it("appendJournalEntry fires a fail-soft journal index_path signal", async () => {
    const invoke = vi.fn().mockResolvedValue({ enqueued: true });
    const res = appendJournalEntry({
      vaultRoot: vault,
      content: "index this journal entry",
      now: new Date("2026-06-22T09:00:00Z"),
      invoke,
    });
    expect(res.ok).toBe(true);
    await Promise.resolve();
    const call = invoke.mock.calls.find((c) => c[0] === "index_path");
    expect(call).toBeTruthy();
    expect((call![1] as { source: string }).source).toBe("journal");
    expect((call![1] as { entityType: string }).entityType).toBe("document");
  });

  it("remember kind:'episode' routes to journal instead of agent-memory", async () => {
    const { deps, tools } = createMockDeps({ vaultRoot: vault, agentSlug: "architect" });
    createMemoryMcpServer(deps);
    const handler = getHandler(tools, "remember");
    const result = await handler({
      content: "Reversed the launch pricing decision after usage analysis",
      kind: "episode",
    });

    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain("journal");
    expect(existsSync(join(vault, ".orion", "journal"))).toBe(true);
    expect(
      existsSync(join(vault, ".orion", "agent-memory", "architect", "MEMORY.md")),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// (d) Dual-engine parity + (e) D9 subagent no-leak.
// ---------------------------------------------------------------------------

describe("Phase 3a — dual-engine parity + D9", () => {
  let vault: string;
  beforeEach(() => {
    vault = mkdtempSync(join(tmpdir(), "orion-mem-parity-test-"));
    appendAgentMemory({
      vaultRoot: vault,
      agentSlug: "architect",
      content: "PARITY_MARKER remembered detail",
    });
  });
  afterEach(() => {
    rmSync(vault, { recursive: true, force: true });
  });

  it("(d) Pi top-level prompt contains the per-agent bundle", () => {
    const section = buildAgentMemorySection({ vaultRoot: vault, agentSlug: "architect" });
    const prompt = buildOrionSystemPrompt({
      personality: "p",
      agentMemorySection: section,
    });
    expect(prompt).toContain("Accumulated Agent Memory");
    expect(prompt).toContain("PARITY_MARKER remembered detail");
  });

  // Spec 9 Task 15: the Claude-side half of this parity pair went with
  // query/assemble-system-prompt.mjs (Task 12 deleted its only caller). The Pi
  // case above drives the live producer; there is no second engine to compare.

  it("(e) D9: the subagent path never sees the bundle — buildOrionSystemPrompt without agentMemorySection omits it", () => {
    // The subagent runner assembles its own AGENTS.md-only body and never calls
    // these top-level builders. Simulate that path: no agentMemorySection passed.
    const prompt = buildOrionSystemPrompt({ personality: "p" });
    expect(prompt).not.toContain("Accumulated Agent Memory");
    expect(prompt).not.toContain("PARITY_MARKER");
  });
});
