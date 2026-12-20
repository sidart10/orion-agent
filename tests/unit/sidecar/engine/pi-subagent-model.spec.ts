/**
 * Pi subagent model honesty (IMPL-007)
 *
 * Locks the per-agent config.yaml `model` carry through the Pi engine so a
 * Pi-dispatched subagent runs on its configured model (parity with the Claude
 * path, claude-agents-map.mjs:153). Covers BOTH loader paths the fix touches:
 * the folder layout (workspaceToAgentDef) and the legacy single-file path
 * (parseLegacyAgentFile).
 *
 * NOTE: buildModelCandidates order/dedup is already covered by
 * pi-subagent-runner.spec.ts (which mocks the Pi SDK to import the runner).
 * The runSubagent precedence insert (`agentDef.model ||`) is verified by review
 * + the task grep guard; importing pi-subagent-runner here would pull the full
 * Pi TUI stack, out of scope for this loader-focused unit.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

let tempDir: string;
let agentsDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-pi-subagent-model-test-"));
  agentsDir = join(tempDir, "agents");
  mkdirSync(agentsDir, { recursive: true });
  vi.resetModules();
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  vi.resetModules();
});

function writeFolderAgent(slug: string, config: string) {
  const dir = join(agentsDir, slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "AGENTS.md"), `Agent body for ${slug}`);
  writeFileSync(join(dir, "config.yaml"), config);
}

function writeLegacyAgent(slug: string, frontmatter: string) {
  writeFileSync(
    join(agentsDir, `${slug}.md`),
    `---\n${frontmatter}\n---\nAgent body for ${slug}`,
  );
}

async function loadLoader() {
  const mod = await import(
    "../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs"
  );
  mod.clearAgentCache();
  return mod;
}

describe("IMPL-007: getAgentDefForSubagent carries config.yaml model", () => {
  it("carries the configured model (folder layout)", async () => {
    writeFolderAgent(
      "tester",
      "name: tester\ndescription: A test agent\nmodel: google/gemini-3.1-flash-lite-preview\nvisibility: both\n",
    );
    const { getAgentDefForSubagent } = await loadLoader();
    const def = getAgentDefForSubagent("tester", agentsDir);
    expect(def).not.toBeNull();
    expect(def!.model).toBe("google/gemini-3.1-flash-lite-preview");
  });

  it("is null when config.yaml omits model (folder layout)", async () => {
    writeFolderAgent(
      "nomodel",
      "name: nomodel\ndescription: No model set\nvisibility: both\n",
    );
    const { getAgentDefForSubagent } = await loadLoader();
    const def = getAgentDefForSubagent("nomodel", agentsDir);
    expect(def).not.toBeNull();
    expect(def!.model).toBeNull();
  });

  it("carries the configured model (legacy single-file)", async () => {
    writeLegacyAgent(
      "legacy",
      "name: legacy\ndescription: A legacy agent\nmodel: openai/gpt-5-mini\nvisibility: both",
    );
    const { getAgentDefForSubagent } = await loadLoader();
    const def = getAgentDefForSubagent("legacy", agentsDir);
    expect(def).not.toBeNull();
    expect(def!.model).toBe("openai/gpt-5-mini");
  });
});
