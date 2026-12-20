import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { randomUUID } from "crypto";

const executeMock = vi.fn();
const killQueryProcessesMock = vi.fn();
const emitMock = vi.fn();
const logMock = vi.fn();

vi.mock("../../../../src-tauri/sidecar/ccw/cli/executor.mjs", () => ({
  execute: (...args: unknown[]) => executeMock(...args),
  killQueryProcesses: (...args: unknown[]) => killQueryProcessesMock(...args),
}));

vi.mock("../../../../src-tauri/sidecar/protocol/emit.mjs", () => ({
  emit: (...args: unknown[]) => emitMock(...args),
  log: (...args: unknown[]) => logMock(...args),
}));

function makeTmpDir(): string {
  const dir = join(tmpdir(), `ccw-cli-runner-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeResult(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    executionId: "exec-123",
    tool: "codex",
    exitCode: 0,
    durationMs: 25,
    parsedOutput: "parsed output",
    agentOutput: "agent output",
    stdout: "stdout",
    stderr: "",
    outputUnitsCount: 1,
    ...overrides,
  };
}

const baseParams = {
  tool: "codex",
  prompt: "test prompt",
  mode: "write",
  model: "gpt-test",
  dir: "/repo/project",
  includeDirs: ["/repo/project/src", "/repo/project/tests"],
  rule: "stay deterministic",
};

type CliRunnerModule =
  typeof import("../../../../src-tauri/sidecar/ccw/services/cli-runner.mjs");

let mod: CliRunnerModule;
let tmpVault: string;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  tmpVault = makeTmpDir();
  process.env.ORION_VAULT_ROOT = tmpVault;
  executeMock.mockResolvedValue(makeResult());
  killQueryProcessesMock.mockReturnValue(true);
  mod =
    await import("../../../../src-tauri/sidecar/ccw/services/cli-runner.mjs");
});

afterEach(() => {
  delete process.env.ORION_VAULT_ROOT;
});

describe("cli-runner", () => {
  it("startCliRun returns the executor result envelope", async () => {
    const resultEnvelope = makeResult({
      executionId: "exec-success",
      parsedOutput: "final output",
      outputUnitsCount: 3,
    });
    executeMock.mockResolvedValueOnce(resultEnvelope);

    const result = await mod.startCliRun(baseParams, "req-success");

    expect(result).toEqual(resultEnvelope);
    expect(executeMock).toHaveBeenCalledOnce();
    expect(executeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        ...baseParams,
        include: "/repo/project/src,/repo/project/tests",
      }),
      expect.objectContaining({
        requestId: "req-success",
        emit: expect.any(Function),
        log: expect.any(Function),
      }),
    );
    expect(mod.listActiveRuns()).toEqual([]);
  });

  it("emit wrapper overrides id with parent requestId and adds executionId", async () => {
    executeMock.mockImplementationOnce(async (_params, deps) => {
      deps.emit({
        type: "orionCliOutput",
        id: "executor-local-id",
        tool: "codex",
        unit: { kind: "stdout", text: "hello" },
      });
      return makeResult({ executionId: "exec-forwarded" });
    });

    await mod.startCliRun(baseParams, "req-parent");

    expect(emitMock).toHaveBeenCalledTimes(2);
    const forwarded = emitMock.mock.calls[1][0];
    expect(forwarded).toMatchObject({
      type: "orionCliOutput",
      id: "req-parent",
      tool: "codex",
      unit: { kind: "stdout", text: "hello" },
    });
    expect(forwarded.executionId).toMatch(/^cli-/);
    expect(forwarded.executionId).not.toBe("executor-local-id");
  });

  it("registers activeRuns before awaiting execute()", async () => {
    const deferred = createDeferred<ReturnType<typeof makeResult>>();
    executeMock.mockImplementationOnce(() => deferred.promise);

    const runPromise = mod.startCliRun(baseParams, "req-active");

    const active = mod.listActiveRuns();
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      tool: "codex",
      status: "running",
      requestId: "req-active",
    });

    deferred.resolve(makeResult({ executionId: "exec-active" }));
    await runPromise;

    expect(mod.listActiveRuns()).toEqual([]);
  });

  it("cancelCliRun sets cancelled before killQueryProcesses and returns true", async () => {
    const deferred = createDeferred<ReturnType<typeof makeResult>>();
    executeMock.mockImplementationOnce(() => deferred.promise);

    const runPromise = mod.startCliRun(baseParams, "req-cancel");
    const [{ runId }] = mod.listActiveRuns();

    let statusAtKill: string | undefined;
    killQueryProcessesMock.mockImplementationOnce((requestId: string) => {
      statusAtKill = mod
        .listActiveRuns()
        .find((entry) => entry.runId === runId)?.status;
      expect(requestId).toBe("req-cancel");
      return true;
    });

    expect(mod.cancelCliRun(runId)).toBe(true);
    expect(statusAtKill).toBe("stopping");
    expect(killQueryProcessesMock).toHaveBeenCalledOnce();

    deferred.resolve(
      makeResult({
        success: false,
        exitCode: 130,
        executionId: "exec-cancelled",
      }),
    );
    await runPromise;

    expect(mod.listActiveRuns()).toEqual([]);
  });

  it("execute_cli_inprocess returns structured textResult on error instead of throwing", async () => {
    executeMock.mockRejectedValueOnce(new Error("executor blew up"));
    const { createOrionToolsMcpServer } =
      await import("../../../../src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs");

    const server = createOrionToolsMcpServer({
      log: vi.fn(),
      tool: (
        name: string,
        _description: string,
        _schema: unknown,
        handler: (input: any) => Promise<any>,
      ) => ({
        name,
        handler,
      }),
      createSdkMcpServer: (config: Record<string, unknown>) => config,
      cwd: tmpVault,
      getRequestId: () => "req-handler",
    }) as {
      tools: Array<{ name: string; handler: (input: any) => Promise<any> }>;
    };

    const executeCliInprocess = server.tools.find(
      (tool) => tool.name === "execute_cli_inprocess",
    );
    expect(executeCliInprocess).toBeTruthy();

    const response = await executeCliInprocess!.handler({
      tool: "codex",
      prompt: "fail please",
      mode: "analysis",
    });

    expect(response.isError).toBe(true);
    expect(response.content).toHaveLength(1);
    expect(response.content[0].type).toBe("text");
    const payload = JSON.parse(response.content[0].text);
    expect(payload).toMatchObject({
      success: false,
      tool: "codex",
      error: "executor blew up",
      executionId: null,
      exitCode: null,
      durationMs: null,
      output: "",
    });
  });

  it("listActiveRuns returns active entries", async () => {
    const first = createDeferred<ReturnType<typeof makeResult>>();
    const second = createDeferred<ReturnType<typeof makeResult>>();
    executeMock
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    const runA = mod.startCliRun(baseParams, "req-a");
    const runB = mod.startCliRun({ ...baseParams, tool: "qwen" }, "req-b");

    const active = mod.listActiveRuns();
    expect(active).toHaveLength(2);
    expect(active.map((entry) => entry.requestId).sort()).toEqual([
      "req-a",
      "req-b",
    ]);
    expect(active.map((entry) => entry.tool).sort()).toEqual(["codex", "qwen"]);

    first.resolve(makeResult({ executionId: "exec-a", tool: "codex" }));
    second.resolve(makeResult({ executionId: "exec-b", tool: "qwen" }));
    await Promise.all([runA, runB]);

    expect(mod.listActiveRuns()).toEqual([]);
  });

  it("cancelCliRun is idempotent", async () => {
    const deferred = createDeferred<ReturnType<typeof makeResult>>();
    executeMock.mockImplementationOnce(() => deferred.promise);

    const runPromise = mod.startCliRun(baseParams, "req-idempotent");
    const [{ runId }] = mod.listActiveRuns();

    expect(mod.cancelCliRun(runId)).toBe(true);
    expect(mod.cancelCliRun(runId)).toBe(false);
    expect(killQueryProcessesMock).toHaveBeenCalledTimes(1);

    deferred.resolve(
      makeResult({
        success: false,
        exitCode: 130,
        executionId: "exec-idempotent",
      }),
    );
    await runPromise;

    expect(mod.listActiveRuns()).toEqual([]);
  });

  it("cleans up activeRuns when execute() rejects asynchronously", async () => {
    executeMock.mockRejectedValueOnce(new Error("async explode"));

    await expect(
      mod.startCliRun(baseParams, "req-async-throw"),
    ).rejects.toThrow("async explode");

    expect(mod.listActiveRuns()).toEqual([]);
  });

  it("cleans up activeRuns when execute() throws synchronously", async () => {
    // Sync throw: execute() throws BEFORE returning a promise. The fix extends
    // the try block over execute() invocation so finally still fires and the
    // activeRuns entry does not leak.
    executeMock.mockImplementationOnce(() => {
      throw new Error("sync explode");
    });

    await expect(mod.startCliRun(baseParams, "req-sync-throw")).rejects.toThrow(
      "sync explode",
    );

    expect(mod.listActiveRuns()).toEqual([]);
  });

  it("passes executor params through without mutating the caller input", async () => {
    const params = {
      tool: "gemini",
      prompt: "X",
      mode: "analysis",
      model: "gemini-pro",
      dir: "/tmp",
      includeDirs: ["/a", "/b"],
      rule: "analysis-trace-code-execution",
    };

    await mod.startCliRun(params, "req-pass-through");

    expect(executeMock).toHaveBeenCalledOnce();
    expect(executeMock).toHaveBeenCalledWith(
      {
        tool: "gemini",
        prompt: "X",
        mode: "analysis",
        model: "gemini-pro",
        dir: "/tmp",
        includeDirs: ["/a", "/b"],
        rule: "analysis-trace-code-execution",
        include: "/a,/b",
      },
      expect.objectContaining({
        requestId: "req-pass-through",
        emit: expect.any(Function),
        log: expect.any(Function),
      }),
    );
    expect(params).toEqual({
      tool: "gemini",
      prompt: "X",
      mode: "analysis",
      model: "gemini-pro",
      dir: "/tmp",
      includeDirs: ["/a", "/b"],
      rule: "analysis-trace-code-execution",
    });
  });
});
