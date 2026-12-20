/**
 * VAL-A5: handler-agent-body integration tests
 *
 * Verifies that the shared `resolveTopLevelAgentBody` helper produces a
 * body that, when appended to the default Orion preset (Claude path) or
 * passed as `agentBody` (Pi path), exposes the agent's SOUL.md / MEMORY.md
 * content in the FINAL system prompt the model sees.
 *
 * Approach: this is an end-to-end of the system-prompt assembly logic
 * (NOT a handler.mjs spawn test — handler.mjs is too tightly coupled to
 * subprocess + SDK init to unit-test in isolation; spinning it up would
 * require mocking ~30 modules). Both engine code paths in handler.mjs are
 * thin glue around two functions:
 *   - Claude: `{...getDefaultSystemPrompt(), append: append + "\n\n" + body}`
 *   - Pi:     `buildOrionSystemPrompt({..., agentBody: body})`
 *
 * Those two assembly steps are each tested elsewhere
 * (handler.mjs is exercised through the production sidecar). This spec
 * verifies the CONTRACT both engine paths depend on: the helper, given a
 * valid agent slug, returns a body that contains SOUL.md and MEMORY.md
 * content, and returns null for unknown slugs so handler.mjs's
 * back-compat fall-through fires.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

import { resolveTopLevelAgentBody } from "../../../../src-tauri/sidecar/agents/loader.mjs";
import { buildOrionSystemPrompt } from "../../../../src-tauri/sidecar/engine/pi-system-prompt.mjs";

let tempDir: string;
let builtinDir: string;
let vaultDir: string;

const MIN_CONFIG = `name: val-a5-test-agent
description: Test agent for VAL-A5 wiring
`;

function makeAgent(
  parent: string,
  slug: string,
  files: { agents?: string; soul?: string; memory?: string; config?: string } = {},
): string {
  const dir = join(parent, slug);
  mkdirSync(dir, { recursive: true });
  if (files.agents !== undefined) {
    writeFileSync(join(dir, "AGENTS.md"), files.agents, "utf8");
  }
  if (files.config !== undefined) {
    writeFileSync(join(dir, "config.yaml"), files.config, "utf8");
  }
  if (files.soul) writeFileSync(join(dir, "SOUL.md"), files.soul, "utf8");
  if (files.memory) writeFileSync(join(dir, "MEMORY.md"), files.memory, "utf8");
  return dir;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-val-a5-handler-"));
  builtinDir = join(tempDir, "builtin");
  vaultDir = join(tempDir, "vault");
  mkdirSync(builtinDir, { recursive: true });
  mkdirSync(vaultDir, { recursive: true });
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("VAL-A5 Claude path: body assembly", () => {
  it("produces system prompt body containing SECRET_VOICE_TOKEN_VAL_A5 when agentSlug resolves", () => {
    makeAgent(builtinDir, "val-a5-test-agent", {
      agents: "You are val-a5-test-agent. Your job is testing.",
      soul: "SECRET_VOICE_TOKEN_VAL_A5 — be opinionated, never hedge.",
      memory: "User context: integration test fixture.",
      config: MIN_CONFIG,
    });

    const resolved = resolveTopLevelAgentBody("val-a5-test-agent", {
      builtinDir,
      vaultDir: null,
    });

    // Simulate Claude path: getDefaultSystemPrompt returns
    // {type, preset, append}; handler appends body with "\n\n" separator.
    const baseAppend = "ORION_DEFAULT_BASE_APPEND";
    const sdkPrompt = {
      type: "preset" as const,
      preset: "claude_code" as const,
      append: baseAppend + "\n\n" + resolved!.body,
    };

    expect(sdkPrompt.append).toContain("SECRET_VOICE_TOKEN_VAL_A5");
    expect(sdkPrompt.append).toContain("You are val-a5-test-agent");
    expect(sdkPrompt.append).toContain("User context: integration test fixture");
    expect(sdkPrompt.append.startsWith(baseAppend)).toBe(true);
  });

  it("returns null for unknown agentSlug so handler falls back to default", () => {
    makeAgent(builtinDir, "real-agent", {
      agents: "real",
      config: MIN_CONFIG,
    });

    const resolved = resolveTopLevelAgentBody("nonexistent-slug", {
      builtinDir,
      vaultDir: null,
    });

    expect(resolved).toBeNull();
    // Caller in handler.mjs uses this null to take the "fall back to
    // default-only" branch.
  });
});

describe("VAL-A5 Pi path: body injection via buildOrionSystemPrompt", () => {
  it("Pi system prompt contains SECRET_VOICE_TOKEN_VAL_A5 when agentBody passed", () => {
    makeAgent(builtinDir, "val-a5-test-agent", {
      agents: "You are val-a5-test-agent.",
      soul: "SECRET_VOICE_TOKEN_VAL_A5 — Pi voice persists.",
      memory: "Pi memory seed.",
      config: MIN_CONFIG,
    });

    const resolved = resolveTopLevelAgentBody("val-a5-test-agent", {
      builtinDir,
      vaultDir: null,
    });
    expect(resolved).not.toBeNull();

    const prompt = buildOrionSystemPrompt({
      personality: "Base Orion personality",
      webServers: [],
      agentBody: resolved!.body,
    });

    // VAL-009 SWAP: the agent body IS the identity now — no "## Active Agent
    // Identity" wrapper, and the base Orion personality is dropped.
    expect(prompt).not.toContain("## Active Agent Identity");
    expect(prompt).not.toContain("Base Orion personality");
    expect(prompt).toContain("SECRET_VOICE_TOKEN_VAL_A5");
    expect(prompt).toContain("Pi memory seed");
  });

  it("Pi system prompt does NOT contain agent body when agentBody is omitted (back-compat)", () => {
    const prompt = buildOrionSystemPrompt({
      personality: "Base Orion personality",
      webServers: [],
    });

    expect(prompt).not.toContain("## Active Agent Identity");
    expect(prompt).not.toContain("SECRET_VOICE_TOKEN_VAL_A5");
    // Personality still present (back-compat).
    expect(prompt).toContain("Base Orion personality");
  });
});

describe("VAL-A5 parity: same body content reaches both engines", () => {
  it("the body produced by the shared helper is identical content across both paths", () => {
    makeAgent(builtinDir, "parity-agent", {
      agents: "Parity agent body.",
      soul: "Parity voice. SECRET_VOICE_TOKEN_VAL_A5",
      memory: "Parity memory.",
      config: `name: parity-agent
description: Parity test
`,
    });

    const resolved = resolveTopLevelAgentBody("parity-agent", {
      builtinDir,
      vaultDir: null,
    });
    expect(resolved).not.toBeNull();

    // Claude path append
    const claudeAppend = "BASE\n\n" + resolved!.body;
    // Pi path: agent body swapped in as the identity (VAL-009)
    const piPrompt = buildOrionSystemPrompt({
      personality: "p",
      webServers: [],
      agentBody: resolved!.body,
    });

    // Both surfaces contain the exact body text.
    expect(claudeAppend).toContain(resolved!.body);
    expect(piPrompt).toContain(resolved!.body);
    // Same SECRET token visible to both engines on first turn.
    expect(claudeAppend).toContain("SECRET_VOICE_TOKEN_VAL_A5");
    expect(piPrompt).toContain("SECRET_VOICE_TOKEN_VAL_A5");
  });
});
