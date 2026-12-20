/**
 * IMPL-009 — cli-context-generator.mjs unit tests.
 *
 * Covers the 7 convergence criteria:
 *   (1) engineer persona → snapshot
 *   (2) pm persona → snapshot (differs in persona-hint section)
 *   (3) vault_path substituted with tmpdir path
 *   (4) orion_version matches root package.json version
 *   (5) target=gemini writes GEMINI.md
 *   (6) target=qwen writes QWEN.md
 *   (7) malformed invocation / missing template → throws
 *
 * Fixture: every test creates a fresh `mkdtempSync` under `os.tmpdir()` with
 * the `orion-test-` prefix (temp-file-conventions.md tier 4) and tears it
 * down in `afterEach`.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// Import the generator module. Path is relative from tests/unit/sidecar/onboarding/
// to src-tauri/sidecar/onboarding/.
import { runGenerator } from "../../../../src-tauri/sidecar/onboarding/cli-context-generator.mjs";

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

interface Fixture {
  vaultRoot: string;
}

function makeFixture(): Fixture {
  const vaultRoot = mkdtempSync(join(tmpdir(), "orion-test-cli-ctx-"));
  return { vaultRoot };
}

function cleanup(fx: Fixture) {
  try {
    rmSync(fx.vaultRoot, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

/**
 * Resolve orion-butler root package.json version. The generator reads the
 * same file so tests can assert the substituted value matches.
 */
function readOrionVersion(): string {
  // Tests file is at tests/unit/sidecar/onboarding/, root is 4 dirs up.
  const here = dirname(new URL(import.meta.url).pathname);
  const pkgPath = resolve(here, "..", "..", "..", "..", "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  if (typeof pkg.version !== "string") {
    throw new Error(`no version in ${pkgPath}`);
  }
  return pkg.version;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("cli-context-generator (IMPL-009)", () => {
  let fx: Fixture;

  beforeEach(() => {
    fx = makeFixture();
  });

  afterEach(() => {
    cleanup(fx);
  });

  it("target=gemini writes GEMINI.md to vault root", async () => {
    const outputPath = await runGenerator({
      target: "gemini",
      persona: "engineer",
      vaultRoot: fx.vaultRoot,
    });

    expect(outputPath).toBe(join(fx.vaultRoot, "GEMINI.md"));
    expect(existsSync(outputPath)).toBe(true);
  });

  it("target=qwen writes QWEN.md to vault root", async () => {
    const outputPath = await runGenerator({
      target: "qwen",
      persona: "engineer",
      vaultRoot: fx.vaultRoot,
    });

    expect(outputPath).toBe(join(fx.vaultRoot, "QWEN.md"));
    expect(existsSync(outputPath)).toBe(true);
  });

  it("vault_path template var is substituted with the vault root", async () => {
    const outputPath = await runGenerator({
      target: "gemini",
      persona: "engineer",
      vaultRoot: fx.vaultRoot,
    });

    const content = readFileSync(outputPath, "utf8");
    expect(content).toContain(fx.vaultRoot);
    // Sanity: raw placeholder must not leak through.
    expect(content).not.toContain("{{vault_path}}");
  });

  it("orion_version template var matches root package.json version", async () => {
    const outputPath = await runGenerator({
      target: "gemini",
      persona: "engineer",
      vaultRoot: fx.vaultRoot,
    });

    const content = readFileSync(outputPath, "utf8");
    const version = readOrionVersion();
    expect(content).toContain(version);
    expect(content).not.toContain("{{orion_version}}");
  });

  it("engineer persona includes engineer-specific guidance and omits others", async () => {
    const outputPath = await runGenerator({
      target: "gemini",
      persona: "engineer",
      vaultRoot: fx.vaultRoot,
    });
    const content = readFileSync(outputPath, "utf8");

    // Engineer block fragment (unique to engineer):
    expect(content).toContain("Favor code blocks");
    // PM block fragment must be stripped:
    expect(content).not.toContain("Favor crisp written artifacts");
    // Designer block fragment must be stripped:
    expect(content).not.toContain("Figma");
    // No raw conditional markers left behind:
    expect(content).not.toMatch(/\{\{#if /);
    expect(content).not.toMatch(/\{\{\/if\}\}/);
  });

  it("pm persona differs from engineer persona in the persona-hint section", async () => {
    const pmPath = await runGenerator({
      target: "gemini",
      persona: "pm",
      vaultRoot: fx.vaultRoot,
    });
    const pmContent = readFileSync(pmPath, "utf8");

    // PM block fragment present:
    expect(pmContent).toContain("Favor crisp written artifacts");
    // Engineer block fragment absent:
    expect(pmContent).not.toContain("Favor code blocks");

    // Snapshot the normalized structural layout so future template
    // changes surface in PR review. We mask the two per-invocation-variant
    // lines (vault_path = tmpdir, orion_version = live package.json) so
    // the snapshot is deterministic across machines.
    const version = readOrionVersion();
    const normalized = pmContent
      .split(fx.vaultRoot)
      .join("<VAULT_ROOT>")
      .split(version)
      .join("<ORION_VERSION>");
    expect(normalized).toMatchSnapshot("pm-gemini");
  });

  it("engineer persona produces a stable snapshot", async () => {
    const outputPath = await runGenerator({
      target: "gemini",
      persona: "engineer",
      vaultRoot: fx.vaultRoot,
    });
    const content = readFileSync(outputPath, "utf8");
    const version = readOrionVersion();
    const normalized = content
      .split(fx.vaultRoot)
      .join("<VAULT_ROOT>")
      .split(version)
      .join("<ORION_VERSION>");
    expect(normalized).toMatchSnapshot("engineer-gemini");
  });

  it("rejects invalid target slug", async () => {
    await expect(
      runGenerator({
        target: "claude",
        persona: "engineer",
        vaultRoot: fx.vaultRoot,
      }),
    ).rejects.toThrow(/Invalid --target/);
  });

  it("rejects invalid persona slug", async () => {
    await expect(
      runGenerator({
        target: "gemini",
        persona: "ceo",
        vaultRoot: fx.vaultRoot,
      }),
    ).rejects.toThrow(/Invalid --persona/);
  });

  it("rejects missing vault root", async () => {
    await expect(
      runGenerator({
        target: "gemini",
        persona: "engineer",
        vaultRoot: "",
      }),
    ).rejects.toThrow(/--vault-root/);
  });

  it("qwen header differs from gemini header", async () => {
    const geminiPath = await runGenerator({
      target: "gemini",
      persona: "engineer",
      vaultRoot: fx.vaultRoot,
    });
    const geminiContent = readFileSync(geminiPath, "utf8");
    expect(geminiContent).toContain("You are Gemini operating inside");

    // Regenerate into a fresh fixture so both files coexist for comparison.
    const fx2 = makeFixture();
    try {
      const qwenPath = await runGenerator({
        target: "qwen",
        persona: "engineer",
        vaultRoot: fx2.vaultRoot,
      });
      const qwenContent = readFileSync(qwenPath, "utf8");
      expect(qwenContent).toContain("You are Qwen operating inside");
      expect(qwenContent).not.toContain("You are Gemini operating inside");
    } finally {
      cleanup(fx2);
    }
  });
});
