/**
 * Pi-only cron response mapping.
 *
 * Text event accumulation is owned by runPiSession. The executor maps that
 * lifecycle result into the stable cron result contract used by heartbeat and
 * other background callers.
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
vi.mock("../../../src-tauri/sidecar/permissions/background-policy.mjs", () => ({
  mintBackgroundRunPolicyContext: vi.fn((input: any) => ({
    __minted: true,
    policyIdentity: "bg-policy-response",
    executionCwd: input?.containmentRoot,
    userAvailable: false,
    accessMode: "sandboxed",
  })),
  buildBackgroundCanUseTool: vi.fn(() =>
    vi.fn(async () => ({ behavior: "deny" })),
  ),
}));
vi.mock("../../../src-tauri/sidecar/prompts/loader.mjs", () => ({
  loadFullSystemPrompt: vi.fn().mockReturnValue("mock personality"),
  loadToolsDoc: vi.fn().mockReturnValue("mock tools"),
}));
vi.mock("../../../src-tauri/sidecar/engine/pi-system-prompt.mjs", () => ({
  buildOrionSystemPrompt: vi.fn().mockReturnValue("mock cron system prompt"),
}));

import { executeIsolated } from "../../../src-tauri/sidecar/cron/executor.mjs";

const job = {
  id: "job_response_text",
  payload: JSON.stringify({
    message: "Test prompt",
    model: "claude-sonnet-4-6",
  }),
  permission_mode: "sandbox",
  timeout_seconds: 10,
};

const deps = {
  log: vi.fn(),
  projectDir: "/mock/project",
  orionDir: "/mock/project",
  skillsPaths: [],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("executeIsolated responseText mapping", () => {
  it("maps the lifecycle responseText field", async () => {
    mockRunPiSession.mockResolvedValue({
      responseText: "Hello world",
      usage: { inputTokens: 10, outputTokens: 20 },
      cost: { totalUsd: 0.001 },
    });

    const result = await executeIsolated(job, deps);

    expect(result).toMatchObject({
      responseText: "Hello world",
      inputTokens: 10,
      outputTokens: 20,
      costUsd: 0.001,
      engine: "pi",
    });
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("falls back to the lifecycle text field", async () => {
    mockRunPiSession.mockResolvedValue({
      text: "HEARTBEAT_OK",
      usage: { inputTokens: 1, outputTokens: 1 },
      cost: { totalUsd: 0 },
    });

    const result = await executeIsolated(job, deps);

    expect(result.responseText).toBe("HEARTBEAT_OK");
  });

  it("returns an empty string when the lifecycle has no text", async () => {
    mockRunPiSession.mockResolvedValue({
      usage: { inputTokens: 0, outputTokens: 0 },
      cost: { totalUsd: 0 },
    });

    const result = await executeIsolated(job, deps);

    expect(result.responseText).toBe("");
  });
});
