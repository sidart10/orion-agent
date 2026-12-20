/**
 * cli-tools-section — the shared <installed_cli_tools> system-prompt builder
 * (Claude assemble-system-prompt.mjs layer 3.5 + Pi pi-system-prompt.mjs §10).
 *
 * Guards the prompt-source-parity fix from 2026-06-09: the model was blind to
 * the installed native/custom CLI tools and answered "no Apple Notes
 * integration is connected" while the Tools tab said Connected. Drift here
 * (snapshot shape, disabled filtering, availability resolution order)
 * silently reintroduces that bug on BOTH engines.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  buildCliToolsSection,
  __resetCliToolsSectionCacheForTests,
} from "../../../../src-tauri/sidecar/lib/cli-tools-section.mjs";

interface SnapshotTool {
  slug: string;
  displayName: string;
  description: string;
  binaryName: string;
  binaryPath?: string | null;
  capabilities?: string[];
  custom?: boolean;
  /** "native" (default when absent) | "delegation" (AI coding CLIs). */
  toolKind?: "native" | "delegation";
  docsUrl?: string | null;
  /** Pinned/resolved version (T1-drift) — null for delegation/custom tools. */
  version?: string | null;
}

let appDataDir: string;
let toolsDir: string;

function writeSnapshot(tools: SnapshotTool[]) {
  writeFileSync(
    join(toolsDir, "catalog-snapshot.json"),
    JSON.stringify({ tools }),
  );
}

function writeRegistry(disabledTools: string[]) {
  writeFileSync(
    join(toolsDir, "registry.json"),
    JSON.stringify({ tools: [], disabledTools, hiddenTools: [] }),
  );
}

/** A tool whose binary provably exists — via an explicit path to a temp file. */
function existingTool(overrides: Partial<SnapshotTool> = {}): SnapshotTool {
  const binPath = join(toolsDir, "fake-bin");
  writeFileSync(binPath, "#!/bin/sh\n");
  return {
    slug: "fake",
    displayName: "Fake Tool",
    description: "Does fake things",
    binaryName: "fake-bin-name-not-on-path",
    binaryPath: binPath,
    capabilities: ["Cap one", "Cap two"],
    custom: true,
    ...overrides,
  };
}

beforeEach(() => {
  appDataDir = mkdtempSync(join(tmpdir(), "orion-test-cli-section-"));
  toolsDir = join(appDataDir, "tools");
  mkdirSync(toolsDir, { recursive: true });
  __resetCliToolsSectionCacheForTests();
});

afterEach(() => {
  rmSync(appDataDir, { recursive: true, force: true });
  __resetCliToolsSectionCacheForTests();
});

describe("buildCliToolsSection", () => {
  it("returns null when appDataDir is not provided", () => {
    expect(buildCliToolsSection({ appDataDir: undefined })).toBeNull();
  });

  it("returns null when the snapshot file is missing (first boot)", () => {
    expect(buildCliToolsSection({ appDataDir })).toBeNull();
  });

  it("returns null when no listed binary exists anywhere", () => {
    writeSnapshot([
      {
        slug: "ghost",
        displayName: "Ghost",
        description: "Not installed",
        binaryName: "definitely-not-a-real-binary-xyz-123",
      },
    ]);
    expect(buildCliToolsSection({ appDataDir })).toBeNull();
  });

  it("builds the section for a tool with an existing explicit binaryPath", () => {
    const tool = existingTool();
    writeSnapshot([tool]);
    const section = buildCliToolsSection({ appDataDir });
    expect(section).toContain("<installed_cli_tools>");
    expect(section).toContain("</installed_cli_tools>");
    // Explicit path is the invocation the agent should type.
    expect(section).toContain(`Fake Tool (\`${tool.binaryPath}\`)`);
    expect(section).toContain("Can: Cap one; Cap two.");
    // The anti-confabulation instruction must survive verbatim-ish.
    expect(section).toContain("they ARE");
  });

  it("surfaces the pinned version when present (T1-drift), omits it when absent", () => {
    writeSnapshot([existingTool({ version: "2.3.1" })]);
    const withVer = buildCliToolsSection({ appDataDir });
    expect(withVer).toContain("(pinned v2.3.1)");
    // displayName-(backtick adjacency is preserved — version is appended at the end.
    expect(withVer).toContain(`Fake Tool (\``);

    __resetCliToolsSectionCacheForTests();
    writeSnapshot([existingTool({ version: null })]);
    const noVer = buildCliToolsSection({ appDataDir });
    expect(noVer).not.toContain("(pinned v");
  });

  it("terminates descriptions with a period exactly once", () => {
    writeSnapshot([
      existingTool({ description: "No trailing punctuation" }),
    ]);
    const section = buildCliToolsSection({ appDataDir });
    expect(section).toContain("No trailing punctuation. Can:");
    __resetCliToolsSectionCacheForTests();
    writeSnapshot([
      existingTool({ description: "Already punctuated." }),
    ]);
    const section2 = buildCliToolsSection({ appDataDir });
    expect(section2).toContain("Already punctuated. Can:");
    expect(section2).not.toContain("Already punctuated.. Can:");
  });

  it("resolves managed-dir installs to the FULL path (managed dir is not on PATH)", () => {
    const managedPath = join(toolsDir, "managed-bin");
    writeFileSync(managedPath, "#!/bin/sh\n");
    writeSnapshot([
      {
        slug: "managed",
        displayName: "Managed",
        description: "Managed install",
        binaryName: "managed-bin",
      },
    ]);
    const section = buildCliToolsSection({ appDataDir });
    expect(section).toContain(`(\`${managedPath}\`)`);
  });

  it("resolves PATH-installed binaries to the bare name", () => {
    // `ls` is on PATH in every CI/dev environment this suite runs in.
    writeSnapshot([
      {
        slug: "ls-tool",
        displayName: "Lister",
        description: "Lists things",
        binaryName: "ls",
      },
    ]);
    const section = buildCliToolsSection({ appDataDir });
    expect(section).toContain("Lister (`ls`)");
  });

  it("excludes disabled tools via registry.json disabledTools", () => {
    writeSnapshot([
      existingTool({ slug: "enabled-one", displayName: "Enabled One" }),
      existingTool({ slug: "disabled-one", displayName: "Disabled One" }),
    ]);
    writeRegistry(["disabled-one"]);
    const section = buildCliToolsSection({ appDataDir });
    expect(section).toContain("Enabled One");
    expect(section).not.toContain("Disabled One");
  });

  it("returns null when ALL tools are disabled", () => {
    writeSnapshot([existingTool({ slug: "only", displayName: "Only" })]);
    writeRegistry(["only"]);
    expect(buildCliToolsSection({ appDataDir })).toBeNull();
  });

  it("skips malformed entries without slug/binaryName instead of throwing", () => {
    writeSnapshot([
      // @ts-expect-error — deliberately malformed
      { displayName: "No slug" },
      existingTool({ slug: "good", displayName: "Good Tool" }),
    ]);
    const section = buildCliToolsSection({ appDataDir });
    expect(section).toContain("Good Tool");
    expect(section).not.toContain("No slug");
  });

  // ---------------------------------------------------------------------
  // Delegation sub-list (toolKind: "delegation" — gemini/codex/claude/...)
  // ---------------------------------------------------------------------

  it("renders the delegation sub-list when a delegation CLI binary is discoverable", () => {
    // `ls` stands in for an installed delegation CLI (on PATH everywhere).
    writeSnapshot([
      {
        slug: "gemini",
        displayName: "Gemini CLI",
        description: "Google's AI coding CLI",
        binaryName: "ls",
        toolKind: "delegation",
        docsUrl: "https://example.com/gemini",
      },
    ]);
    const section = buildCliToolsSection({ appDataDir });
    expect(section).toContain("<installed_cli_tools>");
    expect(section).toContain("AI coding CLIs installed on this machine");
    expect(section).toContain("`delegate_to_cli`");
    expect(section).toContain("Gemini CLI (`ls`)");
    // No native tools → the native intro must NOT appear.
    expect(section).not.toContain("pre-approved — run them with the Bash tool:");
  });

  it("omits a delegation CLI entirely when its binary is NOT discoverable", () => {
    writeSnapshot([
      existingTool({ slug: "native-one", displayName: "Native One" }),
      {
        slug: "qwen",
        displayName: "Qwen CLI",
        description: "Not installed",
        binaryName: "definitely-not-a-real-delegation-cli-xyz",
        toolKind: "delegation",
      },
    ]);
    const section = buildCliToolsSection({ appDataDir });
    expect(section).toContain("Native One");
    expect(section).not.toContain("Qwen CLI");
    expect(section).not.toContain("AI coding CLIs installed on this machine");
    expect(section).not.toContain("delegate_to_cli");
  });

  it("returns null when the ONLY tool is an undiscoverable delegation CLI", () => {
    writeSnapshot([
      {
        slug: "opencode",
        displayName: "OpenCode",
        description: "Not installed",
        binaryName: "definitely-not-a-real-delegation-cli-xyz",
        toolKind: "delegation",
      },
    ]);
    expect(buildCliToolsSection({ appDataDir })).toBeNull();
  });

  it("renders native first, then delegation, when both kinds are discoverable", () => {
    writeSnapshot([
      {
        slug: "codex",
        displayName: "Codex CLI",
        description: "OpenAI coding CLI",
        binaryName: "ls",
        toolKind: "delegation",
      },
      existingTool({ slug: "memo", displayName: "Memo" }),
    ]);
    const section = buildCliToolsSection({ appDataDir })!;
    const nativeIdx = section.indexOf("Memo");
    const delegationIntroIdx = section.indexOf("AI coding CLIs installed on this machine");
    const delegationIdx = section.indexOf("Codex CLI");
    expect(nativeIdx).toBeGreaterThan(-1);
    expect(delegationIntroIdx).toBeGreaterThan(nativeIdx);
    expect(delegationIdx).toBeGreaterThan(delegationIntroIdx);
    // Footer + closing tag contract preserved.
    expect(section.endsWith("</installed_cli_tools>")).toBe(true);
    expect(section).toContain("If the user asks whether any of these capabilities");
  });

  it("treats entries MISSING toolKind as native (pre-field snapshots)", () => {
    const tool = existingTool({ slug: "legacy", displayName: "Legacy Tool" });
    delete (tool as Partial<SnapshotTool>).toolKind; // explicit: no toolKind field
    writeSnapshot([tool]);
    const section = buildCliToolsSection({ appDataDir })!;
    expect(section).toContain("Legacy Tool");
    expect(section).not.toContain("AI coding CLIs installed on this machine");
    expect(section).not.toContain("delegate_to_cli");
  });

  it("produces EXACTLY the pre-split output for a native-only snapshot (no behavior change)", () => {
    const tool = existingTool();
    writeSnapshot([tool]);
    const section = buildCliToolsSection({ appDataDir });
    expect(section).toBe(
      [
        "<installed_cli_tools>",
        "These command-line tools are INSTALLED on this machine and pre-approved — run them with the Bash tool:",
        "",
        `- Fake Tool (\`${tool.binaryPath}\`) — Does fake things. Can: Cap one; Cap two.`,
        "",
        "If the user asks whether any of these capabilities are connected or available: they ARE — use the binary via Bash instead of claiming no integration exists. Run the binary with `--help` before first use if its flags are unclear.",
        "</installed_cli_tools>",
      ].join("\n"),
    );
  });

  it("caches the built section within the TTL (snapshot edits invisible until reset)", () => {
    writeSnapshot([existingTool({ displayName: "First Name" })]);
    const first = buildCliToolsSection({ appDataDir });
    expect(first).toContain("First Name");

    // Mutate the snapshot — cached result must still be served.
    writeSnapshot([existingTool({ displayName: "Second Name" })]);
    const cached = buildCliToolsSection({ appDataDir });
    expect(cached).toBe(first);

    // After a cache reset the new snapshot is picked up.
    __resetCliToolsSectionCacheForTests();
    const fresh = buildCliToolsSection({ appDataDir });
    expect(fresh).toContain("Second Name");
  });
});
