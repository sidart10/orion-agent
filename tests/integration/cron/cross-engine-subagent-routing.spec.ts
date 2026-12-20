/**
 * Spec 9 — background model labels share one Pi lifecycle.
 *
 * This is the integration-level successor to the former dual-engine cron
 * routing characterization. It keeps the real model resolver and real
 * background-policy mint while mocking only the Pi host transport.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { mockSpawn, mockRunPiSession } = vi.hoisted(() => ({
  mockSpawn: vi.fn(),
  mockRunPiSession: vi.fn(),
}));

vi.mock("child_process", () => ({
  spawn: mockSpawn,
  default: { spawn: mockSpawn },
}));
vi.mock("../../../src-tauri/sidecar/engine/pi-session-host.mjs", () => ({
  runPiSession: mockRunPiSession,
}));
vi.mock("../../../src-tauri/sidecar/prompts/loader.mjs", () => ({
  loadFullSystemPrompt: vi.fn().mockReturnValue("mock personality"),
  loadToolsDoc: vi.fn().mockReturnValue("mock tools"),
}));
vi.mock("../../../src-tauri/sidecar/engine/pi-system-prompt.mjs", () => ({
  buildOrionSystemPrompt: vi.fn().mockReturnValue("mock cron system prompt"),
}));

import { routeModel } from "../../../src-tauri/sidecar/engine/model-router.mjs";
import { executeIsolated } from "../../../src-tauri/sidecar/cron/executor.mjs";

const roots: string[] = [];

function makeRoot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orion-bg-routing-")));
  roots.push(root);
  return root;
}

function makeJob(root: string, model?: string) {
  return {
    id: `job_${model ? model.replace(/[^a-z0-9]/gi, "_") : "default"}`,
    payload: JSON.stringify({
      message: "background routing test",
      ...(model ? { model } : {}),
    }),
    permission_mode: "sandbox",
    timeout_seconds: 10,
    project_id: null,
    max_budget_usd: null,
    __root: root,
  };
}

function makeDeps(root: string, overrides: Record<string, unknown> = {}) {
  return {
    log: vi.fn(),
    projectDir: root,
    orionDir: root,
    skillsPaths: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRunPiSession.mockResolvedValue({
    engine: "pi-agent",
    responseText: "background reply",
    usage: { inputTokens: 42, outputTokens: 13 },
    cost: { totalUsd: 0.00031 },
  });
});

afterAll(() => {
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true });
  }
});

describe("Spec 9 model routing primitives", () => {
  it.each([
    ["google/gemini-2.5-flash", "google", "gemini-2.5-flash"],
    ["claude-haiku-4-5-20251001", "orion-anthropic", "claude-haiku-4-5-20251001"],
    ["claude-sonnet-4-6", "orion-anthropic", "claude-sonnet-4-6"],
    ["pi:openai/gpt-4o", "openai", "gpt-4o"],
    ["", "orion-anthropic", "claude-sonnet-4-6"],
  ])("routes %j to Pi (%s/%s)", (label, provider, modelId) => {
    expect(routeModel(label)).toMatchObject({
      engine: "pi",
      provider,
      modelId,
    });
  });
});

describe("Spec 9 cron lifecycle routing", () => {
  it.each([
    ["google/gemini-2.5-flash", "google"],
    ["claude-haiku-4-5-20251001", "orion-anthropic"],
  ])("dispatches %s through exactly one Pi host call", async (model, provider) => {
    const root = makeRoot();

    const result = await executeIsolated(
      makeJob(root, model),
      makeDeps(root),
    );

    expect(mockSpawn).not.toHaveBeenCalled();
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.entrypoint).toBe("cron");
    expect(input.route).toMatchObject({ engine: "pi", provider });
    expect(result).toMatchObject({
      engine: "pi",
      provider,
      responseText: "background reply",
    });
  });

  it("routes the default model through exactly one Pi host call", async () => {
    const root = makeRoot();

    await executeIsolated(makeJob(root), makeDeps(root));

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockSpawn).not.toHaveBeenCalled();
    expect(mockRunPiSession.mock.calls[0][0].route).toMatchObject({
      engine: "pi",
      provider: "orion-anthropic",
      modelId: "claude-sonnet-4-6",
    });
  });

  it("preserves a specialized background system-prompt builder", async () => {
    const root = makeRoot();
    const specializedPrompt =
      "<heartbeat-context>entities=3 events=12</heartbeat-context>";
    const buildSystemPrompt = vi.fn().mockResolvedValue(specializedPrompt);

    await executeIsolated(
      makeJob(root, "google/gemini-2.5-flash"),
      makeDeps(root, { buildSystemPrompt }),
    );

    expect(buildSystemPrompt).toHaveBeenCalledTimes(1);
    expect(mockRunPiSession.mock.calls[0][0].deps.ctx.systemPromptOverride).toBe(
      specializedPrompt,
    );
  });
});
