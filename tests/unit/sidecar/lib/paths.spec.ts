/**
 * Tests for lib/paths.mjs path helpers.
 *
 * Focus: userSkillsDirFor — the single source of truth for the user-created
 * skills subpath. Both engines derive it here so the Claude (session-config) and
 * Pi (run-pi-engine) skill-discovery roots can never drift again. The 2026-06-16
 * parity fix: Pi previously read bare `{vault}/skills/` (always empty → user
 * skills never loaded on Pi); the canonical path is `{vault}/.orion/skills/`.
 */
import { describe, it, expect } from "vitest";
import {
  skillDiscoveryRootsFor,
  userSkillsDirFor,
} from "../../../../src-tauri/sidecar/lib/paths.mjs";

describe("lib/paths — userSkillsDirFor", () => {
  it("returns {vaultRoot}/.orion/skills (the canonical user-skills subpath)", () => {
    expect(userSkillsDirFor("/Users/example/Orion")).toBe("/Users/example/Orion/.orion/skills");
  });

  it("works for a per-user vault root", () => {
    expect(userSkillsDirFor("/Users/example/Orion/vaults/uid123")).toBe(
      "/Users/example/Orion/vaults/uid123/.orion/skills",
    );
  });

  it("does NOT return the bare {vaultRoot}/skills path (the pre-fix Pi bug)", () => {
    expect(userSkillsDirFor("/v")).not.toBe("/v/skills");
    expect(userSkillsDirFor("/v")).toBe("/v/.orion/skills");
  });
});

describe("lib/paths — skillDiscoveryRootsFor", () => {
  it("returns bundled skills plus canonical vault .orion/skills", () => {
    expect(skillDiscoveryRootsFor("/app/orion", "/vault")).toEqual([
      "/app/orion/prompts/skills",
      "/vault/.orion/skills",
    ]);
  });

  it("never includes the old bare vault skills root", () => {
    const paths = skillDiscoveryRootsFor("/app/orion", "/vault");
    expect(paths).not.toContain("/vault/skills");
  });
});
