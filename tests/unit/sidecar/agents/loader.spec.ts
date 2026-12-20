/**
 * agents/loader.mjs — unit tests
 *
 * Exercises all 5 task-JSON convergence functions plus the helper surface
 * that IMPL-002 will consume:
 *   - scanAgentDir
 *   - loadAgent
 *   - parseConfigYaml
 *   - filterBootstrapFilesForSession
 *   - resolveAgentLayered
 *   - readAgentWorkspace
 *   - assembleAgentBody
 *   - writeFileIfMissing
 *   - resolveAgentDir
 *
 * Locked invariants under test:
 *   D4: vault overrides bundle by slug at query time (no merge)
 *   D9: subagent body = AGENTS.md only (drop SOUL+MEMORY)
 *   atomic create: writeFileIfMissing never overwrites existing files
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  existsSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";

import {
  ORION_AGENTS_FILENAME,
  ORION_SOUL_FILENAME,
  ORION_MEMORY_FILENAME,
  ORION_CONFIG_FILENAME,
  parseConfigYaml,
  readAgentWorkspace,
  assembleAgentBody,
  writeFileIfMissing,
  resolveAgentDir,
  loadAgent,
  scanAgentDir,
  resolveAgentLayered,
  resolveTopLevelAgentBody,
  filterBootstrapFilesForSession,
  workspaceToBootstrapFiles,
} from "../../../../src-tauri/sidecar/agents/loader.mjs";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-agents-loader-test-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

/**
 * Materialize one agent folder under `parent` with the requested files.
 * Returns the absolute path to the agent folder.
 */
function makeAgent(
  parent: string,
  slug: string,
  files: {
    agents?: string;
    soul?: string | null;
    memory?: string | null;
    config?: string;
  } = {},
): string {
  const dir = join(parent, slug);
  mkdirSync(dir, { recursive: true });
  if (files.agents !== undefined) {
    writeFileSync(join(dir, ORION_AGENTS_FILENAME), files.agents, "utf8");
  }
  if (files.config !== undefined) {
    writeFileSync(join(dir, ORION_CONFIG_FILENAME), files.config, "utf8");
  }
  if (files.soul) {
    writeFileSync(join(dir, ORION_SOUL_FILENAME), files.soul, "utf8");
  }
  if (files.memory) {
    writeFileSync(join(dir, ORION_MEMORY_FILENAME), files.memory, "utf8");
  }
  return dir;
}

const FULL_CONFIG = `name: tester
description: A tester agent for unit tests
avatar_emoji: "🧪"
provider: anthropic
model: claude-sonnet-4-6
tools:
  - Read
  - Write
color: gold
thinking: high
fallback_models:
  - claude-haiku-4-5-20251001
output: out.md
default_reads:
  - README.md
default_progress: true
max_subagent_depth: 2
`;

const MIN_CONFIG = `name: minimal
description: Minimal config
`;

// TASK-001 — type/identity/lineage/provisioning fields on a persona config.
const EXTENDED_CONFIG = `name: zoe
description: Creative persona
type: persona
vibe: warm, decisive, visual-first
role: Creative Director
born: "2026-06-21"
version: 1.0.0
connectors:
  - notion
  - gemini
home: Projects/zoe-studio
`;

// ---------------------------------------------------------------------------
// readAgentWorkspace
// ---------------------------------------------------------------------------

describe("readAgentWorkspace", () => {
  it("returns full workspace when AGENTS+SOUL+MEMORY+config.yaml all present", () => {
    const dir = makeAgent(tempDir, "alpha", {
      agents: "Hello from AGENTS.md",
      soul: "Persona text",
      memory: "Seed memory text",
      config: FULL_CONFIG,
    });

    const ws = readAgentWorkspace(dir);

    expect(ws).not.toBeNull();
    expect(ws!.slug).toBe("alpha");
    expect(ws!.dir).toBe(dir);
    expect(ws!.agents).toBe("Hello from AGENTS.md");
    expect(ws!.soul).toBe("Persona text");
    expect(ws!.memory).toBe("Seed memory text");
    expect(ws!.config.name).toBe("tester");
    expect(ws!.config.tools).toEqual(["Read", "Write"]);
    expect(ws!.config.thinking).toBe("high");
  });

  it("returns workspace with soul:null + memory:null when only AGENTS.md + config.yaml present", () => {
    const dir = makeAgent(tempDir, "minimal", {
      agents: "Just the agents body",
      config: MIN_CONFIG,
    });

    const ws = readAgentWorkspace(dir);

    expect(ws).not.toBeNull();
    expect(ws!.slug).toBe("minimal");
    expect(ws!.soul).toBeNull();
    expect(ws!.memory).toBeNull();
    expect(ws!.config.name).toBe("minimal");
    expect(ws!.config.description).toBe("Minimal config");
  });

  it("returns null when AGENTS.md is missing", () => {
    const dir = makeAgent(tempDir, "no-agents", {
      config: MIN_CONFIG,
    });

    expect(readAgentWorkspace(dir)).toBeNull();
  });

  it("returns null when config.yaml is missing", () => {
    const dir = makeAgent(tempDir, "no-config", {
      agents: "body only",
    });

    expect(readAgentWorkspace(dir)).toBeNull();
  });

  it("returns null when config.yaml is missing required fields", () => {
    const dir = makeAgent(tempDir, "bad-config", {
      agents: "body",
      config: "model: claude-sonnet-4-6\n",
    });

    expect(readAgentWorkspace(dir)).toBeNull();
  });

  // TASK-002: a utility agent has no soul — the load-time guard forces it null
  // even if a stray SOUL.md is on disk.
  it("TASK-002: drops SOUL.md when type:utility (soul forced null)", () => {
    const dir = makeAgent(tempDir, "util", {
      agents: "Utility body",
      soul: "Stray soul that should be ignored",
      config: "name: util\ndescription: A utility helper\ntype: utility\n",
    });

    const ws = readAgentWorkspace(dir);

    expect(ws).not.toBeNull();
    expect(ws!.config.type).toBe("utility");
    expect(ws!.soul).toBeNull();
  });

  it("TASK-002: keeps SOUL.md when type:persona", () => {
    const dir = makeAgent(tempDir, "persona", {
      agents: "Persona body",
      soul: "I have a voice.",
      config: "name: persona\ndescription: A persona\ntype: persona\n",
    });

    const ws = readAgentWorkspace(dir);

    expect(ws).not.toBeNull();
    expect(ws!.config.type).toBe("persona");
    expect(ws!.soul).toBe("I have a voice.");
  });
});

// ---------------------------------------------------------------------------
// parseConfigYaml
// ---------------------------------------------------------------------------

describe("parseConfigYaml", () => {
  it("extracts the full typed config (all 13 fields)", () => {
    const path = join(tempDir, "config.yaml");
    writeFileSync(path, FULL_CONFIG, "utf8");

    const cfg = parseConfigYaml(path);

    expect(cfg).not.toBeNull();
    expect(cfg!.name).toBe("tester");
    expect(cfg!.description).toBe("A tester agent for unit tests");
    expect(cfg!.avatarEmoji).toBe("🧪");
    expect(cfg!.provider).toBe("anthropic");
    expect(cfg!.model).toBe("claude-sonnet-4-6");
    expect(cfg!.tools).toEqual(["Read", "Write"]);
    expect(cfg!.color).toBe("gold");
    expect(cfg!.thinking).toBe("high");
    expect(cfg!.fallbackModels).toEqual(["claude-haiku-4-5-20251001"]);
    expect(cfg!.output).toBe("out.md");
    expect(cfg!.defaultReads).toEqual(["README.md"]);
    expect(cfg!.defaultProgress).toBe(true);
    expect(cfg!.maxSubagentDepth).toBe(2);
  });

  it("returns null on missing required fields", () => {
    const path = join(tempDir, "bad.yaml");
    writeFileSync(path, "model: claude-sonnet-4-6\n", "utf8");
    expect(parseConfigYaml(path)).toBeNull();
  });

  it("returns null on malformed YAML", () => {
    const path = join(tempDir, "broken.yaml");
    writeFileSync(path, "name: x\n  bad:\n: indent\n", "utf8");
    // YAML parse fail OR missing description ⇒ either way null.
    expect(parseConfigYaml(path)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// parseConfigYaml — TASK-001 extended fields (type/identity/lineage/provisioning)
// ---------------------------------------------------------------------------

describe("parseConfigYaml — TASK-001 fields", () => {
  it("parses type/vibe/role/born/version/connectors/home", () => {
    const path = join(tempDir, "config.yaml");
    writeFileSync(path, EXTENDED_CONFIG, "utf8");

    const cfg = parseConfigYaml(path);

    expect(cfg).not.toBeNull();
    expect(cfg!.type).toBe("persona");
    expect(cfg!.vibe).toBe("warm, decisive, visual-first");
    expect(cfg!.role).toBe("Creative Director");
    expect(cfg!.born).toBe("2026-06-21");
    expect(cfg!.version).toBe("1.0.0");
    expect(cfg!.connectors).toEqual(["notion", "gemini"]);
    expect(cfg!.home).toBe("Projects/zoe-studio");
  });

  it("coerces an invalid type value to null (no crash), like asVisibility", () => {
    const path = join(tempDir, "bad-type.yaml");
    writeFileSync(
      path,
      "name: x\ndescription: y\ntype: superhero\n",
      "utf8",
    );

    const cfg = parseConfigYaml(path);

    expect(cfg).not.toBeNull();
    expect(cfg!.type).toBeNull();
  });

  it("leaves new fields null when absent (back-compat with existing configs)", () => {
    const path = join(tempDir, "min.yaml");
    writeFileSync(path, MIN_CONFIG, "utf8");

    const cfg = parseConfigYaml(path);

    expect(cfg).not.toBeNull();
    // Existing fields untouched.
    expect(cfg!.name).toBe("minimal");
    expect(cfg!.visibility).toBeNull();
    // New TASK-001 fields default to null.
    expect(cfg!.type).toBeNull();
    expect(cfg!.vibe).toBeNull();
    expect(cfg!.role).toBeNull();
    expect(cfg!.born).toBeNull();
    expect(cfg!.version).toBeNull();
    expect(cfg!.connectors).toBeNull();
    expect(cfg!.home).toBeNull();
  });

  it("still ignores unknown keys (allow-list-by-spread)", () => {
    const path = join(tempDir, "unknown.yaml");
    writeFileSync(
      path,
      "name: x\ndescription: y\ntotally_unknown_key: 123\n",
      "utf8",
    );

    const cfg = parseConfigYaml(path);

    expect(cfg).not.toBeNull();
    expect(cfg as Record<string, unknown>).not.toHaveProperty("totally_unknown_key");
  });

  it("accepts connectors as a comma-string (asStringArray tolerance)", () => {
    const path = join(tempDir, "csv-connectors.yaml");
    writeFileSync(
      path,
      "name: x\ndescription: y\nconnectors: notion, gemini\n",
      "utf8",
    );

    const cfg = parseConfigYaml(path);

    expect(cfg!.connectors).toEqual(["notion", "gemini"]);
  });
});

// ---------------------------------------------------------------------------
// assembleAgentBody  (covers D9 invariant)
// ---------------------------------------------------------------------------

describe("assembleAgentBody", () => {
  const parts = {
    agents: "Top-level body",
    soul: "Persona",
    memory: "Seed",
  };

  it("includes Voice + Memory sections when isSubagent is false", () => {
    const body = assembleAgentBody(parts, { isSubagent: false });
    expect(body).toContain("Top-level body");
    expect(body).toContain("## Voice");
    expect(body).toContain("Persona");
    expect(body).toContain("## Memory");
    expect(body).toContain("Seed");
  });

  it("drops Voice + Memory when isSubagent is true (D9)", () => {
    const body = assembleAgentBody(parts, { isSubagent: true });
    expect(body).toBe("Top-level body");
    expect(body).not.toContain("## Voice");
    expect(body).not.toContain("## Memory");
  });

  it("omits sections when soul/memory are absent", () => {
    const body = assembleAgentBody({ agents: "X", soul: null, memory: null });
    expect(body).toBe("X");
  });

  // TASK-002 belt-and-braces: a workspace constructed (outside readAgentWorkspace)
  // with type:utility AND a stray soul must still drop the Voice section.
  it("TASK-002: drops ## Voice when config.type is 'utility' even with soul present", () => {
    const body = assembleAgentBody(
      { agents: "Body", soul: "Voice text", memory: "Mem", config: { type: "utility" } },
      { isSubagent: false },
    );
    expect(body).toContain("Body");
    expect(body).not.toContain("## Voice");
    expect(body).not.toContain("Voice text");
    // Memory still flows — TASK-002 enforces the SOUL invariant only.
    expect(body).toContain("## Memory");
  });

  it("includes ## Voice when config.type is 'persona'", () => {
    const body = assembleAgentBody(
      { agents: "Body", soul: "Voice text", memory: null, config: { type: "persona" } },
      { isSubagent: false },
    );
    expect(body).toContain("## Voice");
    expect(body).toContain("Voice text");
  });
});

// ---------------------------------------------------------------------------
// filterBootstrapFilesForSession  (covers D9 invariant on file-array shape)
// ---------------------------------------------------------------------------

describe("filterBootstrapFilesForSession", () => {
  it("returns only AGENTS.md when isSubagent is true", () => {
    const dir = makeAgent(tempDir, "filt", {
      agents: "A",
      soul: "S",
      memory: "M",
      config: MIN_CONFIG,
    });
    const ws = readAgentWorkspace(dir);
    const files = workspaceToBootstrapFiles(ws!);

    const filtered = filterBootstrapFilesForSession(files, true);

    expect(filtered).toHaveLength(1);
    expect(filtered[0].name).toBe(ORION_AGENTS_FILENAME);
  });

  it("returns all files when isSubagent is false", () => {
    const dir = makeAgent(tempDir, "filt2", {
      agents: "A",
      soul: "S",
      memory: "M",
      config: MIN_CONFIG,
    });
    const ws = readAgentWorkspace(dir);
    const files = workspaceToBootstrapFiles(ws!);

    const filtered = filterBootstrapFilesForSession(files, false);

    expect(filtered).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// writeFileIfMissing  (atomic create-only)
// ---------------------------------------------------------------------------

describe("writeFileIfMissing", () => {
  it("creates a new file when target does not exist", () => {
    const path = join(tempDir, "fresh.md");
    const wrote = writeFileIfMissing(path, "fresh");
    expect(wrote).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("fresh");
  });

  it("is a no-op when target exists, preserving user edits", () => {
    const path = join(tempDir, "existing.md");
    writeFileSync(path, "user edited", "utf8");

    const wrote = writeFileIfMissing(path, "would clobber");

    expect(wrote).toBe(false);
    expect(readFileSync(path, "utf8")).toBe("user edited");
  });
});

// ---------------------------------------------------------------------------
// scanAgentDir
// ---------------------------------------------------------------------------

describe("scanAgentDir", () => {
  it("returns valid agent workspaces sorted by slug", () => {
    const root = join(tempDir, "agents-root");
    mkdirSync(root, { recursive: true });
    makeAgent(root, "zeta", { agents: "z", config: "name: zeta\ndescription: Z\n" });
    makeAgent(root, "alpha", { agents: "a", config: "name: alpha\ndescription: A\n" });

    const list = scanAgentDir(root);

    expect(list.map((w: { slug: string }) => w.slug)).toEqual(["alpha", "zeta"]);
  });

  it("skips folders missing AGENTS.md or config.yaml", () => {
    const root = join(tempDir, "agents-root2");
    mkdirSync(root, { recursive: true });
    makeAgent(root, "good", { agents: "g", config: "name: good\ndescription: G\n" });
    makeAgent(root, "no-config", { agents: "nc" });
    makeAgent(root, "no-agents", { config: "name: na\ndescription: NA\n" });

    const list = scanAgentDir(root);

    expect(list).toHaveLength(1);
    expect(list[0].slug).toBe("good");
  });

  it("returns [] when directory does not exist", () => {
    expect(scanAgentDir(join(tempDir, "missing"))).toEqual([]);
  });

  // Merge-gate fix #2 (REVIEW-FINAL): scanAgentDir must THROW on real
  // readdir failures (EACCES, EIO, EPERM, EMFILE, ...) so initLoader's
  // outer try/catch aborts the reconcile BEFORE the unconditional
  // DELETE-for-missing-slugs phase. Cross-platform unit test uses
  // chmod 000 on macOS/Linux. Skipped on Windows where chmod has no
  // effect on read permissions.
  it("throws when readdir fails (e.g. permission denied) instead of returning []", async () => {
    if (process.platform === "win32") {
      // chmod is a no-op on Windows; reliable readdir-fails fixture
      // would need a junction or NTFS ACL — skip rather than test
      // a different invariant.
      return;
    }
    const fs = await import("fs");
    const root = join(tempDir, "agents-eacces");
    mkdirSync(root, { recursive: true });
    fs.chmodSync(root, 0o000);
    try {
      expect(() => scanAgentDir(root)).toThrow(/scanAgentDir.*failed to read/);
    } finally {
      // Restore so afterEach() rmSync can clean up.
      fs.chmodSync(root, 0o755);
    }
  });
});

// ---------------------------------------------------------------------------
// resolveAgentDir + loadAgent  (covers D4 vault-overrides-bundle)
// ---------------------------------------------------------------------------

describe("resolveAgentDir / loadAgent (D4 layering)", () => {
  let bundleRoot: string;
  let vaultRoot: string;

  beforeEach(() => {
    bundleRoot = join(tempDir, "bundle");
    vaultRoot = join(tempDir, "vault");
    mkdirSync(bundleRoot, { recursive: true });
    mkdirSync(vaultRoot, { recursive: true });
  });

  it("resolveAgentDir returns vault path when both bundle and vault have the slug", () => {
    makeAgent(bundleRoot, "shared", {
      agents: "bundle body",
      config: "name: shared\ndescription: bundle\n",
    });
    makeAgent(vaultRoot, "shared", {
      agents: "vault body",
      config: "name: shared\ndescription: vault\n",
    });

    const dir = resolveAgentDir("shared", [vaultRoot, bundleRoot]);

    expect(dir).toBe(join(vaultRoot, "shared"));
  });

  it("resolveAgentDir falls back to bundle when only bundle has the slug", () => {
    makeAgent(bundleRoot, "only-bundle", {
      agents: "b",
      config: "name: only-bundle\ndescription: ob\n",
    });

    const dir = resolveAgentDir("only-bundle", [vaultRoot, bundleRoot]);

    expect(dir).toBe(join(bundleRoot, "only-bundle"));
  });

  it("resolveAgentDir returns null when neither layer has the slug", () => {
    expect(resolveAgentDir("ghost", [vaultRoot, bundleRoot])).toBeNull();
  });

  it("resolveAgentDir rejects path-traversal slugs", () => {
    expect(resolveAgentDir("../etc", [vaultRoot, bundleRoot])).toBeNull();
    expect(resolveAgentDir("a/b", [vaultRoot, bundleRoot])).toBeNull();
  });

  it("loadAgent returns vault workspace tagged with sourceLayer='vault'", () => {
    makeAgent(bundleRoot, "shared", {
      agents: "bundle body",
      config: "name: shared\ndescription: bundle\n",
    });
    makeAgent(vaultRoot, "shared", {
      agents: "vault body",
      config: "name: shared\ndescription: vault\n",
    });

    const ws = loadAgent("shared", [vaultRoot, bundleRoot], ["vault", "builtin"]);

    expect(ws).not.toBeNull();
    expect(ws!.agents).toBe("vault body");
    expect(ws!.config.description).toBe("vault");
    expect(ws!.sourceLayer).toBe("vault");
  });
});

// ---------------------------------------------------------------------------
// resolveAgentLayered  (catalog form — vault wins by slug)
// ---------------------------------------------------------------------------

describe("resolveAgentLayered (D4 catalog)", () => {
  it("vault entry replaces bundle entry of same slug; non-conflicting bundle entry remains", () => {
    const bundleRoot = join(tempDir, "bundle2");
    const vaultRoot = join(tempDir, "vault2");
    mkdirSync(bundleRoot, { recursive: true });
    mkdirSync(vaultRoot, { recursive: true });

    makeAgent(bundleRoot, "shared", {
      agents: "bundle",
      config: "name: shared\ndescription: bundle ver\n",
    });
    makeAgent(bundleRoot, "bundle-only", {
      agents: "bo",
      config: "name: bundle-only\ndescription: bundle-only\n",
    });
    makeAgent(vaultRoot, "shared", {
      agents: "vault",
      config: "name: shared\ndescription: vault ver\n",
    });
    makeAgent(vaultRoot, "vault-only", {
      agents: "vo",
      config: "name: vault-only\ndescription: vault-only\n",
    });

    const { bySlug, list } = resolveAgentLayered({
      builtinDir: bundleRoot,
      vaultDir: vaultRoot,
    });

    expect(list.map((w: { slug: string }) => w.slug)).toEqual([
      "bundle-only",
      "shared",
      "vault-only",
    ]);
    expect(bySlug.get("shared")!.sourceLayer).toBe("vault");
    expect(bySlug.get("shared")!.agents).toBe("vault");
    expect(bySlug.get("bundle-only")!.sourceLayer).toBe("builtin");
    expect(bySlug.get("vault-only")!.sourceLayer).toBe("vault");
  });

  it("works with builtin-only when vaultDir is null/undefined", () => {
    const bundleRoot = join(tempDir, "bundle3");
    mkdirSync(bundleRoot, { recursive: true });
    makeAgent(bundleRoot, "only", {
      agents: "x",
      config: "name: only\ndescription: only\n",
    });

    const { list } = resolveAgentLayered({ builtinDir: bundleRoot, vaultDir: null });
    expect(list).toHaveLength(1);
    expect(list[0].sourceLayer).toBe("builtin");
  });

  // P3-c (DESIGN-T3 D3): plugin layer sits BETWEEN builtin and vault.
  it("plugin layer precedence is builtin → plugin → vault (vault still wins)", () => {
    const bundleRoot = join(tempDir, "bundleP");
    const pluginRoot = join(tempDir, "pluginP");
    const vaultRoot = join(tempDir, "vaultP");
    mkdirSync(bundleRoot, { recursive: true });
    mkdirSync(pluginRoot, { recursive: true });
    mkdirSync(vaultRoot, { recursive: true });

    // "shared" exists in all three → vault wins.
    makeAgent(bundleRoot, "shared", { agents: "b", config: "name: shared\ndescription: b\n" });
    makeAgent(pluginRoot, "shared", { agents: "p", config: "name: shared\ndescription: p\n" });
    makeAgent(vaultRoot, "shared", { agents: "v", config: "name: shared\ndescription: v\n" });
    // "pluginonly" exists in builtin + plugin → plugin wins.
    makeAgent(bundleRoot, "pluginonly", { agents: "b", config: "name: pluginonly\ndescription: b\n" });
    makeAgent(pluginRoot, "pluginonly", { agents: "p", config: "name: pluginonly\ndescription: p\n" });
    // a pure plugin slug surfaces with sourceLayer 'plugin'.
    makeAgent(pluginRoot, "acme__researcher", {
      agents: "r",
      config: "name: acme__researcher\ndescription: r\nvisibility: subagent\n",
    });

    const { bySlug } = resolveAgentLayered({
      builtinDir: bundleRoot,
      pluginDir: pluginRoot,
      vaultDir: vaultRoot,
    });

    expect(bySlug.get("shared")!.sourceLayer).toBe("vault");
    expect(bySlug.get("shared")!.agents).toBe("v");
    expect(bySlug.get("pluginonly")!.sourceLayer).toBe("plugin");
    expect(bySlug.get("pluginonly")!.agents).toBe("p");
    expect(bySlug.get("acme__researcher")!.sourceLayer).toBe("plugin");
  });
});

// ---------------------------------------------------------------------------
// Sanity check: the file we created is on disk
// ---------------------------------------------------------------------------

describe("sanity", () => {
  it("loader.mjs exists at the expected path", () => {
    expect(
      existsSync(
        join(
          __dirname,
          "..",
          "..",
          "..",
          "..",
          "src-tauri",
          "sidecar",
          "agents",
          "loader.mjs",
        ),
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// VAL-A5: resolveTopLevelAgentBody — top-level agent body resolution
// ---------------------------------------------------------------------------

describe("resolveTopLevelAgentBody (VAL-A5)", () => {
  it("returns full AGENTS+SOUL+MEMORY body for a bundled agent", () => {
    const builtinDir = join(tempDir, "builtin");
    mkdirSync(builtinDir, { recursive: true });
    makeAgent(builtinDir, "val-a5-test-agent", {
      agents: "You are the test agent body.",
      soul: "SECRET_VOICE_TOKEN_VAL_A5 — speak with conviction.",
      memory: "User prefers terse responses.",
      config: MIN_CONFIG,
    });

    const result = resolveTopLevelAgentBody("val-a5-test-agent", {
      builtinDir,
      vaultDir: null,
    });

    expect(result).not.toBeNull();
    expect(result!.slug).toBe("val-a5-test-agent");
    expect(result!.sourceLayer).toBe("builtin");
    expect(result!.body).toContain("You are the test agent body.");
    expect(result!.body).toContain("SECRET_VOICE_TOKEN_VAL_A5");
    expect(result!.body).toContain("User prefers terse responses.");
    expect(result!.body).toContain("## Voice");
    expect(result!.body).toContain("## Memory");
    expect(result!.soulMemoryTokens).toBeGreaterThan(0);
  });

  it("returns AGENTS-only body when SOUL+MEMORY are absent (soulMemoryTokens=0)", () => {
    const builtinDir = join(tempDir, "builtin");
    mkdirSync(builtinDir, { recursive: true });
    makeAgent(builtinDir, "plain-agent", {
      agents: "Just the AGENTS body.",
      config: MIN_CONFIG,
    });

    const result = resolveTopLevelAgentBody("plain-agent", {
      builtinDir,
      vaultDir: null,
    });

    expect(result).not.toBeNull();
    expect(result!.body).toBe("Just the AGENTS body.");
    expect(result!.body).not.toContain("## Voice");
    expect(result!.body).not.toContain("## Memory");
    expect(result!.soulMemoryTokens).toBe(0);
  });

  it("returns null when slug is unknown in both layers", () => {
    const builtinDir = join(tempDir, "builtin");
    mkdirSync(builtinDir, { recursive: true });
    makeAgent(builtinDir, "existing", {
      agents: "Existing body",
      config: MIN_CONFIG,
    });

    const result = resolveTopLevelAgentBody("does-not-exist", {
      builtinDir,
      vaultDir: null,
    });

    expect(result).toBeNull();
  });

  it("returns null for empty/missing slug input", () => {
    expect(resolveTopLevelAgentBody("", { builtinDir: tempDir })).toBeNull();
    expect(
      resolveTopLevelAgentBody(undefined as unknown as string, {
        builtinDir: tempDir,
      }),
    ).toBeNull();
  });

  it("D4: vault layer overrides bundle layer for same slug (full replacement)", () => {
    const builtinDir = join(tempDir, "builtin");
    const vaultDir = join(tempDir, "vault");
    mkdirSync(builtinDir, { recursive: true });
    mkdirSync(vaultDir, { recursive: true });
    makeAgent(builtinDir, "shared-slug", {
      agents: "BUILTIN AGENTS body",
      soul: "BUILTIN voice",
      config: MIN_CONFIG,
    });
    makeAgent(vaultDir, "shared-slug", {
      agents: "VAULT AGENTS body",
      soul: "VAULT voice",
      config: MIN_CONFIG,
    });

    const result = resolveTopLevelAgentBody("shared-slug", {
      builtinDir,
      vaultDir,
    });

    expect(result).not.toBeNull();
    expect(result!.sourceLayer).toBe("vault");
    expect(result!.body).toContain("VAULT AGENTS body");
    expect(result!.body).toContain("VAULT voice");
    expect(result!.body).not.toContain("BUILTIN");
  });
});
