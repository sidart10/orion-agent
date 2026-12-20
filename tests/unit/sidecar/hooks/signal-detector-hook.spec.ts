import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  extractSignalsDeterministic,
  handleSignalDetectorHook,
  shouldSkipPrompt,
} from "../../../../src-tauri/sidecar/hooks/signal-detector-hook.mjs";

describe("signal-detector-hook", () => {
  let vaultRoot: string;
  const now = new Date("2026-06-23T12:00:00.000Z");

  beforeEach(() => {
    vaultRoot = mkdtempSync(join(tmpdir(), "orion-signal-hook-"));
  });

  afterEach(() => {
    if (existsSync(vaultRoot)) rmSync(vaultRoot, { recursive: true, force: true });
  });

  it("skips short operational prompts before any extraction work", async () => {
    expect(shouldSkipPrompt("ok thanks")).toBe(true);
    let called = false;
    const result = await handleSignalDetectorHook(
      { prompt: "ok thanks", session_id: "sess_1" },
      {
        vaultRoot,
        now,
        storeSearchable: false,
        extractor: () => {
          called = true;
          return { ideas: ["should not run"], entities: [] };
        },
      },
    );

    expect(result.skipped).toBe("prefilter");
    expect(called).toBe(false);
  });

  it("extracts exact idea phrasing with the deterministic fallback", () => {
    const signals = extractSignalsDeterministic(
      "I think Orion should treat ideas as first-class memory. Also met Mira Chen about launch.",
    );

    expect(signals.ideas).toContain("I think Orion should treat ideas as first-class memory.");
    expect(signals.entities.some((entity) => entity.name === "Mira Chen")).toBe(true);
  });

  it("writes substantive ideas into the dated journal without blocking the hook output", async () => {
    const prompt = "I think Orion should remember ideas with the exact words I used.";
    const storeSearchable = vi.fn();
    const result = await handleSignalDetectorHook(
      { prompt, session_id: "sess_signal" },
      {
        vaultRoot,
        now,
        storeSearchable,
        extractor: () => ({
          ideas: [prompt],
          entities: [{ name: "Orion Memory", context: "User described the Orion Memory behavior they want." }],
        }),
      },
    );

    expect(result.captured).toBe(true);
    const journal = join(vaultRoot, ".orion", "journal", "2026-06-23.md");
    const content = readFileSync(journal, "utf8");
    expect(content).toContain("source: signal-detector");
    expect(content).toContain(`- "${prompt}"`);
    expect(content).toContain("Orion Memory: User described the Orion Memory behavior they want.");
    expect(content).toContain("> I think Orion should remember ideas with the exact words I used.");
    expect(storeSearchable).toHaveBeenCalledWith(expect.objectContaining({
      text: expect.stringContaining(prompt),
      path: journal,
      tags: "passive-capture,idea",
    }));
  });

  it("suppresses duplicate captures by stable signal hash", async () => {
    const prompt = "We should make passive capture additive before it gets structural.";
    const deps = {
      vaultRoot,
      now,
      storeSearchable: false,
      extractor: () => ({ ideas: [prompt], entities: [] }),
    };

    const first = await handleSignalDetectorHook({ prompt }, deps);
    const second = await handleSignalDetectorHook({ prompt }, deps);

    expect(first.captured).toBe(true);
    expect(second.skipped).toBe("duplicate");
    const journal = readFileSync(join(vaultRoot, ".orion", "journal", "2026-06-23.md"), "utf8");
    expect(journal.match(/Passive capture from user prompt/g)).toHaveLength(1);
  });
});
