/**
 * Cron executor compatibility tests for the Pi-only background runtime.
 *
 * Detailed lifecycle, policy, timeout, cancellation, task-run, and recipe
 * assertions live in tests/unit/cron/executor-routing.spec.ts. This file keeps
 * the original public-surface and prompt-builder coverage without preserving
 * the retired child-sidecar implementation contract.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { executeIsolated } from "../../../src-tauri/sidecar/cron/executor.mjs";
import { buildCronAppend } from "../../../src-tauri/sidecar/cron/context.mjs";

function makeJob(payload: Record<string, unknown>) {
  return {
    id: "cjob_abc123",
    name: "Daily review",
    payload: JSON.stringify(payload),
    permission_mode: "restricted",
    approved_tools: JSON.stringify(["Read", "Grep"]),
    max_budget_usd: "0.50",
    timeout_seconds: 10,
    schedule_kind: "cron",
    schedule_config: JSON.stringify({ expr: "0 9 * * *" }),
    project_id: null,
    area_id: null,
  };
}

function deps() {
  return {
    log: vi.fn(),
    projectDir: process.cwd(),
    orionDir: process.cwd(),
    skillsPaths: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRunPiSession.mockResolvedValue({
    engine: "pi-agent",
    responseText: "done",
    usage: { inputTokens: 10, outputTokens: 5 },
    cost: { totalUsd: 0.0001 },
  });
});

describe("Cron Executor - executeIsolated", () => {
  it("exports executeIsolated as a function", () => {
    expect(executeIsolated).toBeTypeOf("function");
  });

  it("routes the default bare Claude label through one Pi lifecycle", async () => {
    const result = await executeIsolated(
      makeJob({ message: "Review inbox", model: "claude-sonnet-4-6" }),
      deps(),
    );

    expect(mockSpawn).not.toHaveBeenCalled();
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockRunPiSession.mock.calls[0][0].route).toMatchObject({
      engine: "pi",
      provider: "orion-anthropic",
      modelId: "claude-sonnet-4-6",
    });
    expect(result).toMatchObject({
      engine: "pi",
      responseText: "done",
      inputTokens: 10,
      outputTokens: 5,
    });
  });

  it("routes recipe payloads through the same Pi lifecycle", async () => {
    await executeIsolated(
      {
        ...makeJob({
          message: "Run recipe",
          model: "claude-haiku-4-5-20251001",
          executionMode: "recipe",
        }),
        execution_mode: "recipe",
      },
      deps(),
    );

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("rejects malformed persisted payload JSON before dispatch", async () => {
    const job = {
      ...makeJob({ message: "unused" }),
      payload: "{ not valid json",
    };

    await expect(executeIsolated(job, deps())).rejects.toThrow();
    expect(mockRunPiSession).not.toHaveBeenCalled();
    expect(mockSpawn).not.toHaveBeenCalled();
  });
});

describe("buildCronAppend", () => {
  it("includes job name and schedule in scheduled-job-context", () => {
    const prompt = buildCronAppend({
      name: "Daily stock digest",
      schedule_kind: "cron",
      payload: "{}",
    });
    expect(prompt).toContain("<scheduled-job-context>");
    expect(prompt).toContain("Daily stock digest");
    expect(prompt).toContain("cron");
  });

  it("appends payload.systemPromptAppend", () => {
    const prompt = buildCronAppend({
      name: "Send summary",
      schedule_kind: "cron",
      payload: JSON.stringify({
        systemPromptAppend: "Use recipient test@example.com with subject Hello",
      }),
    });
    expect(prompt).toContain("test@example.com");
    expect(prompt).toContain("Hello");
  });

  it("handles a missing payload", () => {
    const prompt = buildCronAppend({
      name: "Daily report",
      schedule_kind: "cron",
      payload: null,
    });
    expect(prompt).toContain("Daily report");
    expect(prompt).toContain("<scheduled-job-context>");
  });

  it("handles malformed payload JSON without throwing", () => {
    const prompt = buildCronAppend({
      name: "Broken inputs",
      schedule_kind: "cron",
      payload: "{ not valid json",
    });
    expect(prompt).toContain("Broken inputs");
    expect(prompt).toContain("<scheduled-job-context>");
  });
});
