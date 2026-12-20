/**
 * VAL-008: getToolsOnlySystemPrompt mirrors getDefaultSystemPrompt's SHAPE
 * ({type:'preset', preset:'claude_code', append}) but the append is the
 * tool-doc body ONLY — never a bare string, never identity content.
 *
 * Builds a throwaway prompts/system/ dir so the test asserts the SPLIT
 * contract, independent of production prompt content.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

import {
  getDefaultSystemPrompt,
  getToolsOnlySystemPrompt,
} from "../../../../src-tauri/sidecar/observability/langfuse-helpers.mjs";
import { clearCache } from "../../../../src-tauri/sidecar/prompts/loader.mjs";

let promptsDir: string;

const IDENTITY_SENTINEL = "<orion_identity>IDENTITY_SENTINEL_VAL008</orion_identity>";
const TOOLS_SENTINEL = "TOOLS_SENTINEL_VAL008 — orion media reference";

beforeEach(() => {
  clearCache();
  promptsDir = mkdtempSync(join(tmpdir(), "orion-val008-helpers-"));
  const systemDir = join(promptsDir, "system");
  mkdirSync(systemDir, { recursive: true });
  // 5.1: the partition is now `layer:` header-driven. identity → swaps out;
  // tools → harness layer that survives the agent-bind base (getToolsOnly).
  const fm = (layer: string) => `<!--\nname: 'fixture'\nlayer: ${layer}\n-->\n`;
  writeFileSync(join(systemDir, "00-identity.md"), fm("identity") + IDENTITY_SENTINEL, "utf8");
  writeFileSync(join(systemDir, "08-tools.md"), fm("tools") + TOOLS_SENTINEL, "utf8");
});

afterEach(() => {
  clearCache();
  rmSync(promptsDir, { recursive: true, force: true });
});

describe("getToolsOnlySystemPrompt (VAL-008)", () => {
  it("preserves the {type:'preset', preset:'claude_code'} object (NEVER a bare string)", () => {
    const p = getToolsOnlySystemPrompt(promptsDir);
    expect(typeof p).toBe("object");
    expect(p).toMatchObject({ type: "preset", preset: "claude_code" });
    expect(typeof (p as { append: string }).append).toBe("string");
  });

  it("append contains the tool doc but DROPS the Orion identity sentinel", () => {
    const append = (getToolsOnlySystemPrompt(promptsDir) as { append: string })
      .append;
    expect(append).toContain("TOOLS_SENTINEL_VAL008");
    expect(append).not.toContain("IDENTITY_SENTINEL_VAL008");
  });

  it("getDefaultSystemPrompt remains UNCHANGED: identity + tools in append", () => {
    const append = (getDefaultSystemPrompt(promptsDir) as { append: string })
      .append;
    expect(append).toContain("IDENTITY_SENTINEL_VAL008");
    expect(append).toContain("TOOLS_SENTINEL_VAL008");
    // Same preset shape.
    expect(getDefaultSystemPrompt(promptsDir)).toMatchObject({
      type: "preset",
      preset: "claude_code",
    });
  });
});
