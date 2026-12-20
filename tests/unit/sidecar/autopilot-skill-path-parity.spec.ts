// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildAutopilotSkillsPaths } from "../../../src-tauri/sidecar/autopilot/skill-paths.mjs";

describe("autopilot skill path parity", () => {
  it("uses bundled skills plus canonical vault .orion/skills", () => {
    const paths = buildAutopilotSkillsPaths("/app/orion", "/vault");
    expect(paths).toEqual([
      "/app/orion/prompts/skills",
      "/vault/.orion/skills",
    ]);
    expect(paths).not.toContain("/vault/skills");
  });
});
