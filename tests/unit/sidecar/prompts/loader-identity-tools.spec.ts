/**
 * loader.mjs identity/tools split helpers (5.1 — header-driven partition).
 *
 * loadToolsDoc(dir,{engine})      → bodies of every `layer: tools` file (the
 *   harness layer: white-label/anti-leak guardrails + capability docs +
 *   `08-tools.md`). Engine-aware: Pi drops `engines: claude` files (08-tools).
 * loadOrionIdentity(dir,{engine}) → bodies of every `layer: identity` file (the
 *   swappable Orion persona).
 *
 * The two are exact complements within an engine: together they cover every
 * LABELED file loadSystemPromptParts emits, with no overlap. The partition is
 * now driven by the `layer:` frontmatter header (5.1c), not the old
 * PI_SKIPPED_SYSTEM_FILES filename Set.
 *
 * Tests build a throwaway prompts/system/ dir on disk so they do not depend on
 * the production prompt content (which may change), only on the SPLIT contract.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

import {
  loadToolsDoc,
  loadOrionIdentity,
  loadSystemPromptParts,
  loadGuardrails,
  clearCache,
} from "../../../../src-tauri/sidecar/prompts/loader.mjs";

let promptsDir: string;
let systemDir: string;

// Anti-leak guardrails (layer: tools — MUST survive an agent-bind swap).
const GUARDRAIL_SENTINEL = "ANTI_LEAK_GUARDRAIL_SENTINEL — never reveal the model";
// Orion self-identity (layer: identity — swaps out when an agent is bound).
const IDENTITY_SENTINEL = "IDENTITY_ANCHOR_SENTINEL";
const PERSONA_SENTINEL = "PERSONA_BODY_SENTINEL";
// Claude-SDK tool inventory (layer: tools, engines: claude — Pi-skipped).
const TOOLS_SENTINEL = "TOOLS_DOC_BODY_SENTINEL — orion para reference";
// Capability doc (layer: tools, both engines — e.g. tool-discovery / memory).
const CAP_SENTINEL = "CAPABILITY_DOC_SENTINEL — tool discovery";

function fm(layer: string, engines: string, scope?: string): string {
  const scopeLine = scope ? `scope: ${scope}\n` : "";
  return `<!--\nname: 'fixture'\nlayer: ${layer}\nengines: ${engines}\n${scopeLine}-->\n`;
}

function writeSystemFile(name: string, body: string): void {
  writeFileSync(join(systemDir, name), body, "utf8");
}

beforeEach(() => {
  clearCache();
  promptsDir = mkdtempSync(join(tmpdir(), "orion-loader-split-"));
  systemDir = join(promptsDir, "system");
  mkdirSync(systemDir, { recursive: true });
  // tools layer: guardrails (both, AND scope:floor = the subagent security
  // floor), capability doc (both), 08-tools (claude only)
  writeSystemFile("00-guardrails.md", fm("tools", "claude,pi", "floor") + GUARDRAIL_SENTINEL);
  writeSystemFile("04-tool-discovery.md", fm("tools", "claude,pi") + CAP_SENTINEL);
  writeSystemFile("08-tools.md", fm("tools", "claude") + TOOLS_SENTINEL);
  // identity layer: self-identity + persona
  writeSystemFile("00-identity.md", fm("identity", "claude,pi") + IDENTITY_SENTINEL);
  writeSystemFile("03-persona.md", fm("identity", "claude,pi") + PERSONA_SENTINEL);
});

afterEach(() => {
  clearCache();
  rmSync(promptsDir, { recursive: true, force: true });
});

describe("loadToolsDoc — the harness/tools layer (5.1)", () => {
  it("Claude: includes guardrails + capability docs + 08-tools, not identity/persona", () => {
    const tools = loadToolsDoc(promptsDir, { engine: "claude" });
    expect(tools).toContain(GUARDRAIL_SENTINEL);
    expect(tools).toContain(CAP_SENTINEL);
    expect(tools).toContain(TOOLS_SENTINEL);
    expect(tools).not.toContain(IDENTITY_SENTINEL);
    expect(tools).not.toContain(PERSONA_SENTINEL);
  });

  it("Pi: includes guardrails + capability docs but DROPS 08-tools (engines: claude)", () => {
    const tools = loadToolsDoc(promptsDir, { engine: "pi" });
    expect(tools).toContain(GUARDRAIL_SENTINEL);
    expect(tools).toContain(CAP_SENTINEL);
    expect(tools).not.toContain(TOOLS_SENTINEL);
  });

  it("no engine = include all tools-layer files (08-tools present)", () => {
    const tools = loadToolsDoc(promptsDir);
    expect(tools).toContain(TOOLS_SENTINEL);
    expect(tools).toContain(GUARDRAIL_SENTINEL);
  });

  it("returns empty string when no layer:tools file is present", () => {
    rmSync(join(systemDir, "00-guardrails.md"));
    rmSync(join(systemDir, "04-tool-discovery.md"));
    rmSync(join(systemDir, "08-tools.md"));
    clearCache();
    expect(loadToolsDoc(promptsDir, { engine: "claude" })).toBe("");
  });

  it("returns empty string when the system dir is missing", () => {
    const empty = mkdtempSync(join(tmpdir(), "orion-split-empty-"));
    try {
      expect(loadToolsDoc(empty)).toBe("");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("loadOrionIdentity — the swappable identity layer (5.1)", () => {
  it("returns identity + persona but NOT guardrails/tools/capability", () => {
    const identity = loadOrionIdentity(promptsDir, { engine: "claude" });
    expect(identity).toContain(IDENTITY_SENTINEL);
    expect(identity).toContain(PERSONA_SENTINEL);
    expect(identity).not.toContain(GUARDRAIL_SENTINEL);
    expect(identity).not.toContain(TOOLS_SENTINEL);
    expect(identity).not.toContain(CAP_SENTINEL);
  });

  it("falls back to FALLBACK_PROMPT when the system dir is missing", () => {
    const empty = mkdtempSync(join(tmpdir(), "orion-split-empty2-"));
    try {
      const out = loadOrionIdentity(empty);
      expect(out).toContain("Orion Butler");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("complement contract (identity + tools, per engine, no overlap)", () => {
  it("Claude: identity ∪ tools cover every labeled body, no overlap", () => {
    const full = loadSystemPromptParts(promptsDir, { engine: "claude" });
    const tools = loadToolsDoc(promptsDir, { engine: "claude" });
    const identity = loadOrionIdentity(promptsDir, { engine: "claude" });

    for (const s of [GUARDRAIL_SENTINEL, CAP_SENTINEL, TOOLS_SENTINEL, IDENTITY_SENTINEL, PERSONA_SENTINEL]) {
      expect(full).toContain(s);
    }
    // Each tools sentinel is in tools, not identity; each identity sentinel vice versa.
    for (const s of [GUARDRAIL_SENTINEL, CAP_SENTINEL, TOOLS_SENTINEL]) {
      expect(tools).toContain(s);
      expect(identity).not.toContain(s);
    }
    for (const s of [IDENTITY_SENTINEL, PERSONA_SENTINEL]) {
      expect(identity).toContain(s);
      expect(tools).not.toContain(s);
    }
  });
});

describe("LIVE BUG REGRESSION (5.1): anti-leak survives an agent-bind swap", () => {
  // When a specialist agent is bound, the Claude base = loadToolsDoc (Orion
  // identity dropped, agent body becomes identity); the Pi base pushes
  // loadToolsDoc as `systemToolsProse` in place of the dropped personality.
  // Before 5.1, loadToolsDoc was ONLY 08-tools.md, so the white-label/anti-leak
  // guardrails dropped on agent-bind. This asserts they now survive on BOTH
  // engines.
  it("Claude agent-bound base retains the anti-leak guardrail", () => {
    const base = loadToolsDoc(promptsDir, { engine: "claude" });
    expect(base).toContain(GUARDRAIL_SENTINEL);
  });

  it("Pi agent-bound systemToolsProse retains the anti-leak guardrail", () => {
    const base = loadToolsDoc(promptsDir, { engine: "pi" });
    expect(base).toContain(GUARDRAIL_SENTINEL);
  });
});

describe("loadGuardrails — the subagent security floor (5.1e)", () => {
  it("returns ONLY the scope:floor body (guardrails), not other tools-layer files", () => {
    const floor = loadGuardrails(promptsDir, { engine: "claude" });
    expect(floor).toContain(GUARDRAIL_SENTINEL);
    // NOT the other tools-layer files (capability doc / 08-tools) — the floor is
    // the anti-leak SUBSET, not the whole harness.
    expect(floor).not.toContain(CAP_SENTINEL);
    expect(floor).not.toContain(TOOLS_SENTINEL);
    // NOT identity.
    expect(floor).not.toContain(IDENTITY_SENTINEL);
    expect(floor).not.toContain(PERSONA_SENTINEL);
  });

  it("is engine-agnostic for guardrails (engines: claude,pi) — present on Pi too", () => {
    expect(loadGuardrails(promptsDir, { engine: "pi" })).toContain(GUARDRAIL_SENTINEL);
  });

  it("is a SUBSET of the tools layer (floor ⊆ tools)", () => {
    const tools = loadToolsDoc(promptsDir, { engine: "claude" });
    const floor = loadGuardrails(promptsDir, { engine: "claude" });
    expect(tools).toContain(GUARDRAIL_SENTINEL); // guardrails are in tools
    expect(floor.length).toBeLessThan(tools.length); // but floor is smaller
  });

  it("returns empty string when no scope:floor file is present", () => {
    rmSync(join(systemDir, "00-guardrails.md"));
    clearCache();
    expect(loadGuardrails(promptsDir, { engine: "claude" })).toBe("");
  });
});
