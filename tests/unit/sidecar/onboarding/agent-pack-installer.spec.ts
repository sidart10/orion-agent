/**
 * IMPL-008 — agent-pack-installer.mjs unit tests.
 *
 * Covers the 5 required scenarios from the task JSON:
 *   (1) fresh install copies N files
 *   (2) re-install with newer dest → skipped=N, errors[] has SKIPPED: entries
 *   (3) re-install with older dest → overwrites
 *   (4) target=gemini → count=0, no-op destination
 *   (5) src missing → throws / errors (captured via try/catch)
 *
 * Test isolation: every test creates a fresh `mkdtempSync` fixture under
 * `os.tmpdir()` with `orion-test-` prefix (temp-file-conventions.md tier 4)
 * and tears it down in `afterEach`.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  statSync,
  utimesSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Import the installer module. Path is relative from tests/unit/sidecar/onboarding/
// to src-tauri/sidecar/onboarding/.
import { runInstaller } from "../../../../src-tauri/sidecar/onboarding/agent-pack-installer.mjs";

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

interface Fixture {
  root: string; // tmpdir — acts as both "orion project root" and "fake HOME"
  orionRoot: string; // <root>/orion — where prompts/agents/ lives
  home: string; // <root>/home — where ~/.claude/{agents,skills}/ will land
}

function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "orion-test-agent-pack-"));
  const orionRoot = join(root, "orion");
  const home = join(root, "home");
  mkdirSync(join(orionRoot, "prompts", "agents"), { recursive: true });
  mkdirSync(home, { recursive: true });
  // Point the installer at our fake Orion root via env.
  process.env.ORION_PROJECT_DIR = orionRoot;
  // Scrub CLAUDE_PROJECT_DIR so it doesn't accidentally point at the real
  // repo (the real prompts/agents/ has 30+ files and will pollute counts).
  delete process.env.CLAUDE_PROJECT_DIR;
  return { root, orionRoot, home };
}

function writeAgent(orionRoot: string, name: string, body: string): string {
  const dest = join(orionRoot, "prompts", "agents", name);
  mkdirSync(join(dest, ".."), { recursive: true });
  writeFileSync(dest, body, "utf8");
  return dest;
}

function cleanup(fixture: Fixture) {
  try {
    rmSync(fixture.root, { recursive: true, force: true });
  } catch {
    // ignore
  }
  delete process.env.ORION_PROJECT_DIR;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("agent-pack-installer (IMPL-008)", () => {
  let fx: Fixture;

  beforeEach(() => {
    fx = makeFixture();
  });

  afterEach(() => {
    cleanup(fx);
  });

  it("fresh install copies N agent files to ~/.claude/agents/orion/", async () => {
    writeAgent(fx.orionRoot, "foo.md", "foo body");
    writeAgent(fx.orionRoot, "bar.md", "bar body");

    const report = await runInstaller({ target: "claude", home: fx.home });

    expect(report.target).toBe("claude");
    expect(report.count).toBe(2);
    expect(report.skipped).toBe(0);
    expect(report.errors).toEqual([]);
    expect(report.destination).toBe(
      join(fx.home, ".claude", "agents", "orion"),
    );

    expect(
      existsSync(join(fx.home, ".claude", "agents", "orion", "foo.md")),
    ).toBe(true);
    expect(
      existsSync(join(fx.home, ".claude", "agents", "orion", "bar.md")),
    ).toBe(true);
  });

  it("re-install with dest mtime > src mtime → skips and records SKIPPED: sentinel", async () => {
    const src = writeAgent(fx.orionRoot, "foo.md", "original body");

    // First install — populates ~/.claude/agents/orion/foo.md
    await runInstaller({ target: "claude", home: fx.home });

    const destFile = join(fx.home, ".claude", "agents", "orion", "foo.md");
    expect(existsSync(destFile)).toBe(true);

    // Simulate a user edit: bump dest mtime to strictly after src mtime.
    const srcMtime = statSync(src).mtimeMs;
    const future = new Date(srcMtime + 60_000); // +60s
    utimesSync(destFile, future, future);

    // Re-install — should skip.
    const report = await runInstaller({ target: "claude", home: fx.home });

    expect(report.count).toBe(0);
    expect(report.skipped).toBe(1);
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]).toMatch(/^SKIPPED:/);
    expect(report.errors[0]).toContain(destFile);
  });

  it("re-install with dest mtime < src mtime → overwrites (Orion upgrade case)", async () => {
    const src = writeAgent(fx.orionRoot, "foo.md", "v1 body");
    await runInstaller({ target: "claude", home: fx.home });

    const destFile = join(fx.home, ".claude", "agents", "orion", "foo.md");
    // Backdate the dest to simulate an old install.
    const past = new Date(Date.now() - 1_000_000);
    utimesSync(destFile, past, past);

    // Forward-date the src (simulates Orion source being refreshed by
    // `git pull` bumping mtime).
    const srcMtime = statSync(src).mtimeMs;
    const future = new Date(srcMtime + 60_000);
    utimesSync(src, future, future);

    const report = await runInstaller({ target: "claude", home: fx.home });

    expect(report.count).toBe(1);
    expect(report.skipped).toBe(0);
    expect(report.errors).toEqual([]);
  });

  it("target=gemini → no-op report with count=0 and placeholder destination", async () => {
    writeAgent(fx.orionRoot, "foo.md", "ignored body");

    const report = await runInstaller({ target: "gemini", home: fx.home });

    expect(report.target).toBe("gemini");
    expect(report.count).toBe(0);
    expect(report.skipped).toBe(0);
    expect(report.errors).toEqual([]);
    expect(report.destination).toBe("(not applicable — uses context file)");

    // Nothing should have been written under ~/.claude or ~/.gemini.
    expect(existsSync(join(fx.home, ".claude"))).toBe(false);
  });

  it("target=qwen → no-op report", async () => {
    const report = await runInstaller({ target: "qwen", home: fx.home });
    expect(report.count).toBe(0);
    expect(report.skipped).toBe(0);
    expect(report.destination).toContain("not applicable");
  });

  it("target=codex → STUB returns ERROR sentinel (Task 6.2 blocked)", async () => {
    writeAgent(fx.orionRoot, "foo.md", "body");
    const report = await runInstaller({ target: "codex", home: fx.home });

    expect(report.target).toBe("codex");
    expect(report.count).toBe(0);
    expect(report.errors).toHaveLength(1);
    // ERROR prefix (not SKIPPED) — UI distinguishes via prefix.
    expect(report.errors[0]).toMatch(/^ERROR:/);
    expect(report.errors[0]).toContain("md-to-toml");
    // Destination is the intended codex agents dir (even though nothing landed there).
    expect(report.destination).toBe(join(fx.home, ".codex", "agents"));
  });

  it("missing prompts/agents/ → throws (Orion root not resolvable)", async () => {
    // Nuke the prompts/agents/ dir so resolveOrionRoot can't find it.
    rmSync(join(fx.orionRoot, "prompts", "agents"), {
      recursive: true,
      force: true,
    });
    // Also clear ORION_PROJECT_DIR so it can't short-circuit to the bad dir.
    delete process.env.ORION_PROJECT_DIR;
    // Pick a deep throwaway path that won't contain prompts/agents/ at any
    // walked ancestor (so walk-up also fails).
    const isolatedRoot = mkdtempSync(join(tmpdir(), "orion-test-isolated-"));
    process.env.ORION_PROJECT_DIR = isolatedRoot;

    try {
      await expect(
        runInstaller({ target: "claude", home: fx.home }),
      ).rejects.toThrow(/Orion project root/);
    } finally {
      rmSync(isolatedRoot, { recursive: true, force: true });
    }
  });

  it("invalid target → throws", async () => {
    await expect(
      runInstaller({ target: "invalid-target", home: fx.home }),
    ).rejects.toThrow(/Invalid --target/);
  });
});
