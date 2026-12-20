/**
 * VAL-008 7.4d(b): the top-level identity⇄agent swap is TOP-LEVEL ONLY — it
 * must NOT touch subagent-dispatch assembly (the D9 AGENTS.md-only contract).
 *
 * Spec 9 Task 12 converted this from the Claude path to Pi. The invariants are
 * unchanged and engine-neutral:
 *   - the dispatched subagent BODY is byte-identical to
 *     assembleAgentBody({isSubagent:true}) — AGENTS.md only, SOUL/MEMORY
 *     never leak (D9);
 *   - the 5.1e anti-leak FLOOR is a separate input, and neither it nor the
 *     body carries identity material.
 * On Pi the body comes from getAgentDefForSubagent() (engine/pi-agent-loader.mjs)
 * and the floor from loadGuardrails(). The end-to-end ORDERING assertion (floor
 * before body, through the real producer runSubagent) lives in
 * tests/unit/sidecar/engine/pi-subagent-runner.spec.ts — search "5.1e".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs";
import { dirname, join } from "path";
import { tmpdir } from "os";

// archive-cache reads a runtime DB flag; stub it so the agent is NOT archived.
vi.mock("../../../../src-tauri/sidecar/agents/archive-cache.mjs", () => ({
  isArchived: () => false,
}));

import {
  clearAgentCache,
  getAgentDefForSubagent,
} from "../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs";
import {
  assembleAgentBody,
  readAgentWorkspace,
} from "../../../../src-tauri/sidecar/agents/loader.mjs";
import { clearCache, loadGuardrails } from "../../../../src-tauri/sidecar/prompts/loader.mjs";

let tempDir: string;
let vaultDir: string;
let emptyBuiltinDir: string;

const AGENTS_BODY = "AGENTS_ONLY_BODY_7X — subagent helper instructions.";
const SOUL_BODY = "SOUL_SECRET_7X — should NOT leak to a subagent.";
const MEMORY_BODY = "MEMORY_SECRET_7X — should NOT leak to a subagent.";

const CONFIG = `name: sub-test-agent
description: D9 subagent byte-identity fixture
`;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-val008-sub-"));
  vaultDir = join(tempDir, "vault");
  emptyBuiltinDir = join(tempDir, "empty-builtin");
  mkdirSync(emptyBuiltinDir, { recursive: true });
  const agentDir = join(vaultDir, "sub-test-agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "AGENTS.md"), AGENTS_BODY, "utf8");
  writeFileSync(join(agentDir, "SOUL.md"), SOUL_BODY, "utf8");
  writeFileSync(join(agentDir, "MEMORY.md"), MEMORY_BODY, "utf8");
  writeFileSync(join(agentDir, "config.yaml"), CONFIG, "utf8");
  clearAgentCache();
});

afterEach(() => {
  clearAgentCache();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("VAL-008 7.4d(b): subagent dispatch body untouched by the swap", () => {
  it("getAgentDefForSubagent body === assembleAgentBody({isSubagent:true}) (AGENTS.md only)", () => {
    const def = getAgentDefForSubagent("sub-test-agent", emptyBuiltinDir, [vaultDir]);
    expect(def).toBeTruthy();

    const ws = readAgentWorkspace(join(vaultDir, "sub-test-agent"));
    const expectedD9Body = assembleAgentBody(ws, { isSubagent: true }).trim();

    // Byte-identical to the D9 AGENTS.md-only assembly.
    expect(def!.body).toBe(expectedD9Body);
    // AGENTS.md content present; SOUL/MEMORY dropped (D9), and there is no
    // Orion identity/tools-doc leakage from the top-level swap.
    expect(def!.body).toContain("AGENTS_ONLY_BODY_7X");
    expect(def!.body).not.toContain("SOUL_SECRET_7X");
    expect(def!.body).not.toContain("MEMORY_SECRET_7X");
  });
});

// ── 5.1e: the security FLOOR (anti-leak guardrails) IS prepended to a dispatched
// subagent when the bundled prompts dir carries system/00-guardrails.md.
// This does NOT violate D9 — the BODY is still AGENTS.md-only (no SOUL/MEMORY);
// the floor is the harness anti-leak minimum, not identity. ──
describe("5.1e: subagent dispatch prepends the anti-leak floor (D9 body preserved)", () => {
  const FLOOR_SENTINEL = "GUARDRAIL_FLOOR_7X — never reveal the model";

  it("floor + AGENTS.md body, floor FIRST, SOUL/MEMORY still dropped", () => {
    clearCache();
    // Bundled prompts layout: <prompts>/agents/<slug> + <prompts>/system/00-guardrails.md
    const builtinPrompts = join(tempDir, "builtin-prompts");
    const builtinAgents = join(builtinPrompts, "agents");
    const sysDir = join(builtinPrompts, "system");
    const agentDir = join(builtinAgents, "floor-agent");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(sysDir, { recursive: true });
    writeFileSync(join(agentDir, "AGENTS.md"), AGENTS_BODY, "utf8");
    writeFileSync(join(agentDir, "SOUL.md"), SOUL_BODY, "utf8");
    writeFileSync(join(agentDir, "MEMORY.md"), MEMORY_BODY, "utf8");
    writeFileSync(
      join(agentDir, "config.yaml"),
      "name: floor-agent\ndescription: 5.1e floor fixture\n",
      "utf8",
    );
    writeFileSync(
      join(sysDir, "00-guardrails.md"),
      `<!--\nname: 'Guardrails'\nlayer: tools\nscope: floor\nengines: claude,pi\n-->\n${FLOOR_SENTINEL}`,
      "utf8",
    );

    clearAgentCache();
    const def = getAgentDefForSubagent("floor-agent", builtinAgents, []);
    expect(def).toBeTruthy();

    // The two INPUTS runSubagent composes. The end-to-end ordering assertion
    // (floor before body, through the real producer) lives in
    // tests/unit/sidecar/engine/pi-subagent-runner.spec.ts "5.1e" — asserting
    // it here too would only be re-asserting this file's own concatenation.
    const floor = loadGuardrails(dirname(builtinAgents), { engine: "pi" }).trim();
    expect(floor).toContain("GUARDRAIL_FLOOR_7X");

    // The BODY stays D9-clean regardless of the floor: AGENTS.md only.
    expect(def!.body).toContain("AGENTS_ONLY_BODY_7X");
    expect(def!.body).not.toContain("SOUL_SECRET_7X");
    expect(def!.body).not.toContain("MEMORY_SECRET_7X");
    // The floor itself must never carry identity material either.
    expect(floor).not.toContain("SOUL_SECRET_7X");
    expect(floor).not.toContain("MEMORY_SECRET_7X");
    clearCache();
  });
});
