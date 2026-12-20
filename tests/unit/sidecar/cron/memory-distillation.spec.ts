/**
 * Nightly Memory-Distillation Cron Job tests — Phase 4 / 4a.
 *
 * Covers:
 *  - empty `.orion/agent-memory/` → no-op, distill NOT called
 *  - bundle UNDER threshold → skipped (distill NOT called)
 *  - bundle OVER threshold → distill called once; distilled body written back;
 *    result ≤ cap; existing `kind: fact` lines preserved; a `.backup-<ISO>.md`
 *    file exists
 *  - mock distiller returns DON'T-capture lines → stripped from the written file
 *  - mock distiller returns null / larger-than-original → ORIGINAL bundle kept
 *    (fail-safe, no write)
 *  - ORION_VAULT_ROOT unset → no-op + no throw
 *  - direct unit tests for stripDontCapture, selectBundlesForDistillation,
 *    listAgentMemoryBundles
 *
 * Uses a tempdir vault + ORION_VAULT_ROOT (mirrors stale-detection.spec.ts);
 * the distiller is ALWAYS injected via deps.distill — no real model is called.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Spec 6 (C3): defaultDistill rides runPiCompletion — mock the host seam.
const { mockRunPiCompletion, mockMintDistillPolicy } = vi.hoisted(() => ({
  mockRunPiCompletion: vi.fn(),
  mockMintDistillPolicy: vi.fn(() => ({
    __minted: true,
    policyIdentity: "distill-policy",
    executionCwd: "/tmp/distill-vault",
    userAvailable: false,
    accessMode: "sandboxed",
  })),
}));
vi.mock("../../../../src-tauri/sidecar/engine/pi-session-host.mjs", () => ({
  runPiCompletion: mockRunPiCompletion,
}));
vi.mock("../../../../src-tauri/sidecar/permissions/background-policy.mjs", () => ({
  mintBackgroundRunPolicyContext: mockMintDistillPolicy,
}));
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";

import {
  runMemoryDistillation,
  executeMemoryDistillation,
  stripDontCapture,
  selectBundlesForDistillation,
  parseBundleEntries,
  validateDistilled,
  DISTILL_MIN_EPISODES,
} from "../../../../src-tauri/sidecar/cron/memory-distillation.mjs";
import { listAgentMemoryBundles } from "../../../../src-tauri/sidecar/agents/agent-memory.mjs";

let tempDir: string;
let vaultRoot: string;
let prevVaultRoot: string | undefined;

/** Build one provenance-stamped entry block in the agent-memory.mjs format. */
function entry(kind: "fact" | "episode", body: string, date = "2026-06-10"): string {
  return `- [kind: ${kind} · date: ${date} · source: agent]\n  ${body}`;
}

/** Write a MEMORY.md bundle for `slug` with `facts` fact entries + `episodes` episode entries. */
function writeBundle(slug: string, facts: number, episodes: number): string {
  const dir = join(vaultRoot, ".orion", "agent-memory", slug);
  mkdirSync(dir, { recursive: true });
  const blocks: string[] = [];
  for (let i = 0; i < facts; i++) {
    blocks.push(entry("fact", `Durable fact number ${i} about the user.`));
  }
  for (let i = 0; i < episodes; i++) {
    blocks.push(entry("episode", `Transient episode number ${i} from a session.`));
  }
  const content = `# Agent Memory\n\n${blocks.join("\n")}\n`;
  const filePath = join(dir, "MEMORY.md");
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

/** Collect log lines for assertion. */
function makeLogCapture(): { log: (m: string) => void; lines: string[] } {
  const lines: string[] = [];
  return { log: (m: string) => lines.push(m), lines };
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-memory-distill-test-"));
  vaultRoot = join(tempDir, "vault");
  mkdirSync(vaultRoot, { recursive: true });
  prevVaultRoot = process.env.ORION_VAULT_ROOT;
  process.env.ORION_VAULT_ROOT = vaultRoot;
});

afterEach(() => {
  if (prevVaultRoot === undefined) delete process.env.ORION_VAULT_ROOT;
  else process.env.ORION_VAULT_ROOT = prevVaultRoot;
  rmSync(tempDir, { recursive: true, force: true });
});

describe("runMemoryDistillation — empty + threshold gating", () => {
  it("no-ops when .orion/agent-memory/ is empty; distill NOT called", async () => {
    const distill = vi.fn();
    const { log, lines } = makeLogCapture();
    const result = await runMemoryDistillation({ model: "google/gemini-2.5-flash" }, {
      log,
      distill,
    });

    expect(result.scanned).toBe(0);
    expect(result.distilled).toBe(0);
    expect(distill).not.toHaveBeenCalled();
    expect(result.summary).toContain("0 bundle(s) scanned");
    expect(result.summary).toContain("0 distilled");
    expect(lines.some((l) => l.includes("0 bundle(s) scanned"))).toBe(true);
  });

  it("skips a bundle UNDER threshold without calling distill", async () => {
    // Few episodes (< DISTILL_MIN_EPISODES) and tiny size → under both gates.
    writeBundle("orion", 1, 2);
    const distill = vi.fn();
    const result = await runMemoryDistillation({ model: "google/gemini-2.5-flash" }, {
      distill,
      log: () => {},
    });

    expect(result.scanned).toBe(1);
    expect(result.distilled).toBe(0);
    expect(distill).not.toHaveBeenCalled();
  });
});

describe("runMemoryDistillation — over-threshold distill + write-back", () => {
  it("distills an over-threshold bundle, writes back, backs up, preserves facts", async () => {
    const filePath = writeBundle("orion", 2, DISTILL_MIN_EPISODES + 2);
    const original = readFileSync(filePath, "utf8");

    // The distiller returns a compact body: the 2 existing facts verbatim + one
    // merged fact. Smaller than the original (which had many episode lines).
    const distill = vi.fn(async () => ({
      text:
        "# Agent Memory\n\n" +
        entry("fact", "Durable fact number 0 about the user.") +
        "\n" +
        entry("fact", "Durable fact number 1 about the user.") +
        "\n" +
        entry("fact", "Merged: the user repeatedly works on session compaction."),
      usage: { input: 500, output: 80, cost: { total: 0.0012 } },
    }));

    const result = await runMemoryDistillation({ model: "google/gemini-2.5-flash" }, {
      distill,
      log: () => {},
      now: new Date("2026-06-17T04:00:00.000Z"),
    });

    expect(distill).toHaveBeenCalledTimes(1);
    expect(result.distilled).toBe(1);
    expect(result.episodesMerged).toBe(DISTILL_MIN_EPISODES + 2);

    // Usage plumbed from the distiller.
    expect(result.inputTokens).toBe(500);
    expect(result.outputTokens).toBe(80);
    expect(result.costUsd).toBeCloseTo(0.0012, 6);

    // Written file is smaller than original and preserves the two facts.
    const written = readFileSync(filePath, "utf8");
    expect(Buffer.byteLength(written, "utf8")).toBeLessThan(
      Buffer.byteLength(original, "utf8"),
    );
    expect(written).toContain("Durable fact number 0 about the user.");
    expect(written).toContain("Durable fact number 1 about the user.");
    expect(written.startsWith("# Agent Memory")).toBe(true);

    // Result respects the cap.
    expect(written.split("\n").length).toBeLessThanOrEqual(200);
    expect(Buffer.byteLength(written, "utf8")).toBeLessThanOrEqual(50 * 1024);

    // A backup of the original exists.
    const dir = join(vaultRoot, ".orion", "agent-memory", "orion");
    const backups = readdirSync(dir).filter(
      (f) => f.startsWith(".backup-") && f.endsWith(".md"),
    );
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(dir, backups[0]), "utf8")).toBe(original);
  });

  it("strips DON'T-capture lines the distiller emitted (tool broken / Phase done / SHA / PR#)", async () => {
    const filePath = writeBundle("orion", 1, DISTILL_MIN_EPISODES);

    const distill = vi.fn(async () => ({
      text:
        "# Agent Memory\n\n" +
        entry("fact", "User prefers concise summaries.") +
        "\n" +
        entry("fact", "The Read tool is broken in the sandbox.") +
        "\n" +
        entry("fact", "Phase 3 done — handler decomposed.") +
        "\n" +
        entry("fact", "Fixed in commit a1b2c3d4e5f60718293a4b5c6d7e8f9012345678.") +
        "\n" +
        entry("fact", "Reviewed PR #123 for the cron change."),
      usage: { input: 200, output: 40, cost: { total: 0.0005 } },
    }));

    const result = await runMemoryDistillation({ model: "google/gemini-2.5-flash" }, {
      distill,
      log: () => {},
    });

    expect(result.distilled).toBe(1);
    const written = readFileSync(filePath, "utf8");

    // Kept: the clean fact.
    expect(written).toContain("User prefers concise summaries.");
    // Dropped: every DON'T-capture line.
    expect(written).not.toContain("is broken in the sandbox");
    expect(written).not.toContain("Phase 3 done");
    expect(written).not.toContain("a1b2c3d4e5f60718293a4b5c6d7e8f9012345678");
    expect(written).not.toContain("PR #123");
  });
});

describe("runMemoryDistillation — fail-safe (original preserved)", () => {
  it("keeps the ORIGINAL bundle when the distiller returns null (no write, no backup)", async () => {
    const filePath = writeBundle("orion", 2, DISTILL_MIN_EPISODES);
    const original = readFileSync(filePath, "utf8");

    const distill = vi.fn(async () => null);
    const result = await runMemoryDistillation({ model: "google/gemini-2.5-flash" }, {
      distill,
      log: () => {},
    });

    expect(distill).toHaveBeenCalledTimes(1);
    expect(result.distilled).toBe(0);
    // File unchanged.
    expect(readFileSync(filePath, "utf8")).toBe(original);
    // No backup written (validation rejected before any write).
    const dir = join(vaultRoot, ".orion", "agent-memory", "orion");
    const backups = readdirSync(dir).filter((f) => f.startsWith(".backup-"));
    expect(backups).toHaveLength(0);
  });

  it("keeps the ORIGINAL bundle when the distiller output is LARGER than the original", async () => {
    const filePath = writeBundle("orion", 1, DISTILL_MIN_EPISODES);
    const original = readFileSync(filePath, "utf8");

    // A "distilled" body that is bigger than the original → rejected.
    const bloat =
      "# Agent Memory\n\n" +
      Array.from({ length: 40 }, (_, i) =>
        entry("fact", `Verbose fabricated fact ${i} padded out to be large.`),
      ).join("\n");

    const distill = vi.fn(async () => ({ text: bloat }));
    const result = await runMemoryDistillation({ model: "google/gemini-2.5-flash" }, {
      distill,
      log: () => {},
    });

    expect(result.distilled).toBe(0);
    expect(readFileSync(filePath, "utf8")).toBe(original);
  });
});

describe("runMemoryDistillation — vault guard", () => {
  it("no-ops without throwing when ORION_VAULT_ROOT is unset", async () => {
    delete process.env.ORION_VAULT_ROOT;
    const distill = vi.fn();
    const { log, lines } = makeLogCapture();

    const result = await runMemoryDistillation({ model: "google/gemini-2.5-flash" }, {
      distill,
      log,
    });

    expect(result.skipped).toBe("no-vault-root");
    expect(result.distilled).toBe(0);
    expect(distill).not.toHaveBeenCalled();
    expect(lines.some((l) => l.includes("ORION_VAULT_ROOT not set"))).toBe(true);
  });
});

describe("executeMemoryDistillation — cron executor entry point", () => {
  it("returns the cron ExecutionResult contract with the summary in responseText", async () => {
    writeBundle("orion", 1, 2); // under threshold → no LLM
    const res: any = await executeMemoryDistillation(
      { id: "cjob_builtin_memory_distillation" },
      { type: "memory-distillation", model: "google/gemini-2.5-flash" },
      { distill: vi.fn(), log: () => {} },
    );
    expect(res.sessionId).toBeNull();
    expect(res.costUsd).toBe(0);
    expect(res.inputTokens).toBe(0);
    expect(res.outputTokens).toBe(0);
    expect(typeof res.responseText).toBe("string");
    expect(res.responseText).toContain("1 bundle(s) scanned");
    expect(res.responseText).toContain("0 distilled");
  });
});

describe("stripDontCapture", () => {
  it("drops env/setup failures, broken-tool, transient, SHA, Phase-done, PR# lines", () => {
    const input = [
      "# Agent Memory",
      "  User prefers dark mode.",
      "  Environment variable ORION_X not set during boot.",
      "  setup failure while indexing.",
      "  The grep tool is broken.",
      "  intermittent error from the proxy.",
      "  Resolved in deadbeefcafe1234567890abcdef1234567890abcd.",
      "  Phase 4 complete — distillation shipped.",
      "  See PR #42 for context.",
      "  A perfectly durable fact about the user.",
    ].join("\n");

    const out = stripDontCapture(input);
    expect(out).toContain("# Agent Memory");
    expect(out).toContain("User prefers dark mode.");
    expect(out).toContain("A perfectly durable fact about the user.");
    expect(out).not.toContain("ORION_X not set");
    expect(out).not.toContain("setup failure");
    expect(out).not.toContain("is broken");
    expect(out).not.toContain("intermittent error");
    expect(out).not.toContain("deadbeefcafe1234567890abcdef1234567890abcd");
    expect(out).not.toContain("Phase 4 complete");
    expect(out).not.toContain("PR #42");
  });

  it("preserves the header and passes through non-string/empty input", () => {
    expect(stripDontCapture("")).toBe("");
    expect(stripDontCapture(null as any)).toBe(null);
    expect(stripDontCapture("# Agent Memory")).toBe("# Agent Memory");
  });
});

describe("selectBundlesForDistillation", () => {
  it("selects over-episode-threshold bundles and skips small ones", () => {
    writeBundle("over", 1, DISTILL_MIN_EPISODES); // eligible (episodes)
    writeBundle("under", 1, 2); // skipped
    const bundles = listAgentMemoryBundles(vaultRoot);

    const { selected, skipped } = selectBundlesForDistillation(bundles);
    const selectedSlugs = selected.map((b: any) => b.slug).sort();
    const skippedSlugs = skipped.map((b: any) => b.slug).sort();

    expect(selectedSlugs).toContain("over");
    expect(skippedSlugs).toContain("under");
    const over = selected.find((b: any) => b.slug === "over")!;
    expect(over.episodeCount).toBe(DISTILL_MIN_EPISODES);
    expect(over.entries.filter((e: any) => e.kind === "episode")).toHaveLength(
      DISTILL_MIN_EPISODES,
    );
  });

  it("selects a near-cap bundle even when it has few episodes", () => {
    // 1 episode but a body that exceeds 90% of the 200-line cap → near-cap gate.
    const dir = join(vaultRoot, ".orion", "agent-memory", "big");
    mkdirSync(dir, { recursive: true });
    const manyFacts = Array.from({ length: 190 }, (_, i) =>
      entry("fact", `Fact line ${i}.`),
    ).join("\n");
    writeFileSync(
      join(dir, "MEMORY.md"),
      `# Agent Memory\n\n${manyFacts}\n${entry("episode", "one episode")}\n`,
      "utf8",
    );

    const bundles = listAgentMemoryBundles(vaultRoot);
    const { selected } = selectBundlesForDistillation(bundles);
    expect(selected.map((b: any) => b.slug)).toContain("big");
  });
});

describe("parseBundleEntries + validateDistilled (helpers)", () => {
  it("parses entries and classifies kind", () => {
    const raw =
      "# Agent Memory\n\n" +
      entry("fact", "F0") +
      "\n" +
      entry("episode", "E0\n  continued body") +
      "\n";
    const entries = parseBundleEntries(raw);
    expect(entries).toHaveLength(2);
    expect(entries[0].kind).toBe("fact");
    expect(entries[1].kind).toBe("episode");
  });

  it("rejects an empty/null/larger distill, accepts a strictly-smaller one", () => {
    const original = `# Agent Memory\n\n${Array.from({ length: 20 }, (_, i) => entry("episode", `E${i} long body line`)).join("\n")}\n`;
    expect(validateDistilled(null, original)).toBeNull();
    expect(validateDistilled("", original)).toBeNull();
    expect(validateDistilled(original + original, original)).toBeNull(); // larger
    const small = `# Agent Memory\n\n${entry("fact", "one merged fact")}`;
    const ok = validateDistilled(small, original);
    expect(ok).not.toBeNull();
    expect(ok!.startsWith("# Agent Memory")).toBe(true);
    expect(Buffer.byteLength(ok!, "utf8")).toBeLessThan(
      Buffer.byteLength(original, "utf8"),
    );
  });
});

describe("listAgentMemoryBundles", () => {
  it("returns [] for a falsy vault root", () => {
    expect(listAgentMemoryBundles(null as any)).toEqual([]);
    expect(listAgentMemoryBundles("")).toEqual([]);
  });

  it("returns [] when .orion/agent-memory/ is absent", () => {
    expect(listAgentMemoryBundles(vaultRoot)).toEqual([]);
  });

  it("enumerates only subdirs that contain MEMORY.md", () => {
    writeBundle("orion", 1, 1);
    writeBundle("architect", 2, 0);
    // A subdir WITHOUT a MEMORY.md must be ignored.
    mkdirSync(join(vaultRoot, ".orion", "agent-memory", "no-memory"), {
      recursive: true,
    });

    const bundles = listAgentMemoryBundles(vaultRoot);
    const slugs = bundles.map((b: any) => b.slug).sort();
    expect(slugs).toEqual(["architect", "orion"]);
    for (const b of bundles) {
      expect(b.filePath).toBe(join(b.dir, "MEMORY.md"));
      expect(existsSync(b.filePath)).toBe(true);
    }
  });
});


// ---------------------------------------------------------------------------
// Spec 6 (C3 — M19b/adaptation 7): defaultDistill transport contract.
// ---------------------------------------------------------------------------
describe("defaultDistill via runPiCompletion (Spec 6 C3)", () => {
  it("resolves the route unconditionally (bare claude → orion-anthropic) and maps usage to legacy field names", async () => {
    const { defaultDistill } = await import(
      "../../../../src-tauri/sidecar/cron/memory-distillation.mjs"
    );
    mockRunPiCompletion.mockClear();
    mockRunPiCompletion.mockResolvedValueOnce({
      text: "# Agent Memory\n- kind: fact\n  text: distilled",
      usage: { inputTokens: 42, outputTokens: 7 },
      cost: { totalUsd: 0.002 },
    });
    const result = await defaultDistill({
      bundleText: "# Agent Memory\n",
      episodeEntries: [{ block: "- kind: episode\n  text: hi" }],
      route: { engine: "sdk" }, // legacy Claude route — re-resolution wins
      model: "claude-haiku-4-5-20251001",
    });
    expect(mockRunPiCompletion).toHaveBeenCalledTimes(1);
    const input = mockRunPiCompletion.mock.calls[0][0];
    expect(input.route).toMatchObject({ engine: "pi", provider: "orion-anthropic" });
    expect(String(input.deps?.systemPrompt ?? "")).toBeTruthy();
    expect(result?.text).toContain("distilled");
    // Legacy usage names for the caller's token accumulation.
    expect(result?.usage).toEqual({ input: 42, output: 7, cost: { total: 0.002 } });
  });

  it("returns null (fail-safe, bundle kept) on junk models and transport errors", async () => {
    const { defaultDistill } = await import(
      "../../../../src-tauri/sidecar/cron/memory-distillation.mjs"
    );
    mockRunPiCompletion.mockClear();
    expect(
      await defaultDistill({
        bundleText: "b",
        episodeEntries: [],
        route: null,
        model: "totally!unroutable",
      }),
    ).toBeNull();
    expect(mockRunPiCompletion).not.toHaveBeenCalled();

    mockRunPiCompletion.mockRejectedValueOnce(new Error("down"));
    expect(
      await defaultDistill({
        bundleText: "b",
        episodeEntries: [],
        route: null,
        model: "google/gemini-2.5-flash",
      }),
    ).toBeNull();
  });
});
