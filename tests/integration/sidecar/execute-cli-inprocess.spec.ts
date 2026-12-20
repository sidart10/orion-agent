import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { randomUUID } from "crypto";

const executeMock = vi.fn();
const killQueryProcessesMock = vi.fn();

vi.mock("../../../src-tauri/sidecar/ccw/cli/executor.mjs", () => ({
  execute: (...args: unknown[]) => executeMock(...args),
  killQueryProcesses: (...args: unknown[]) => killQueryProcessesMock(...args),
}));

function makeTmpDir(): string {
  const dir = join(
    tmpdir(),
    `execute-cli-inprocess-test-${randomUUID().slice(0, 8)}`,
  );
  mkdirSync(dir, { recursive: true });
  return dir;
}

function makeResult(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    executionId: "exec-int",
    tool: "codex",
    exitCode: 0,
    durationMs: 10,
    parsedOutput: "parsed",
    agentOutput: "agent",
    stdout: "",
    stderr: "",
    outputUnitsCount: 1,
    ...overrides,
  };
}

function collectEvents(chunks: string[]) {
  return chunks
    .flatMap((chunk) => chunk.split("\n"))
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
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

function loadCancelActiveCliRunsForRequest(
  listActiveRuns: () => Array<{
    runId: string;
    requestId: string;
    status: string;
  }>,
  cancelCliRun: (runId: string) => boolean,
) {
  const handlerPath = resolve(
    process.cwd(),
    "src-tauri/sidecar/query/handler.mjs",
  );
  const source = readFileSync(handlerPath, "utf8");
  const marker = "function cancelActiveCliRunsForRequest(requestId) {";
  const start = source.indexOf(marker);

  if (start === -1) {
    throw new Error(
      "Failed to locate cancelActiveCliRunsForRequest in handler.mjs",
    );
  }

  let depth = 0;
  let end = -1;
  for (let index = start; index < source.length; index++) {
    const ch = source[index];
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        end = index + 1;
        break;
      }
    }
  }

  if (end === -1) {
    throw new Error("Failed to parse cancelActiveCliRunsForRequest body");
  }

  const fnSource = source.slice(start, end);
  const factory = new Function(
    "listActiveRuns",
    "cancelCliRun",
    `${fnSource}\nreturn cancelActiveCliRunsForRequest;`,
  ) as (
    listActiveRunsRef: typeof listActiveRuns,
    cancelCliRunRef: typeof cancelCliRun,
  ) => (requestId: string) => boolean;

  return factory(listActiveRuns, cancelCliRun);
}

async function loadExecuteCliTool(tmpVault: string, requestId: string) {
  const { createOrionToolsMcpServer } =
    await import("../../../src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs");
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
    getRequestId: () => requestId,
  }) as {
    tools: Array<{ name: string; handler: (input: any) => Promise<any> }>;
  };

  const executeCliInprocess = server.tools.find(
    (tool) => tool.name === "execute_cli_inprocess",
  );
  if (!executeCliInprocess) {
    throw new Error("execute_cli_inprocess tool was not registered");
  }
  return executeCliInprocess;
}

let tmpVault: string;
let stdoutChunks: string[];
let stdoutWriteSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  tmpVault = makeTmpDir();
  process.env.ORION_VAULT_ROOT = tmpVault;
  stdoutChunks = [];
  killQueryProcessesMock.mockReturnValue(true);
  // Intentional white-box coupling: emit.mjs writes JSON-line events to process.stdout
  // which is the Rust IPC pipe in production. We spy here (not vi.mock the module) so the
  // assertion verifies the actual stdout write contract — the event SHAPE that Rust
  // SidecarEvent::CcwCliOutput deserializes (events.rs:430). If emit.mjs is ever
  // refactored to buffer/batch writes, update this spy intentionally — do not "clean up"
  // by switching to vi.mock, which would lose the contract assertion.
  stdoutWriteSpy = vi.spyOn(process.stdout, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
    return true;
  }) as typeof process.stdout.write);
});

afterEach(() => {
  delete process.env.ORION_VAULT_ROOT;
  stdoutWriteSpy.mockRestore();
});

describe("execute_cli_inprocess integration", () => {
  it("emits camelCase orionCliOutput events over stdout IPC", async () => {
    executeMock.mockImplementationOnce(async (params, deps) => {
      deps.emit({
        type: "orionCliOutput",
        id: "executor-local-id",
        tool: params.tool,
        unit: { kind: "stdout", text: "hello world" },
      });
      return makeResult({ tool: params.tool });
    });

    const executeCliInprocess = await loadExecuteCliTool(tmpVault, "req-camel");
    const response = await executeCliInprocess.handler({
      tool: "codex",
      prompt: "stream some output",
      mode: "analysis",
    });

    const events = collectEvents(stdoutChunks);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => event.type === "orionCliOutput")).toBe(true);
    expect(stdoutChunks.join("")).toContain('"type":"orionCliOutput"');
    expect(stdoutChunks.join("")).not.toContain("orion_cli_output");

    const payload = JSON.parse(response.content[0].text);
    expect(payload).toMatchObject({
      success: true,
      tool: "codex",
      exitCode: 0,
    });
  });

  it("propagates the parent requestId instead of the executor event id", async () => {
    executeMock.mockImplementationOnce(async (params, deps) => {
      deps.emit({
        type: "orionCliOutput",
        id: "inner-executor-id",
        tool: params.tool,
        unit: { kind: "stdout", text: "chunk-1" },
      });
      return makeResult({ tool: params.tool });
    });

    const executeCliInprocess = await loadExecuteCliTool(
      tmpVault,
      "req-parent-42",
    );
    await executeCliInprocess.handler({
      tool: "claude",
      prompt: "verify request routing",
      mode: "review",
    });

    const events = collectEvents(stdoutChunks);
    const streamedEvent = events.find(
      (event) => event.unit?.text === "chunk-1",
    );
    expect(streamedEvent).toBeTruthy();
    expect(streamedEvent.id).toBe("req-parent-42");
    expect(streamedEvent.id).not.toBe("inner-executor-id");
    expect(streamedEvent.executionId).toMatch(/^cli-/);
  });

  it("propagates handler cancellation to cli-runner children and kills the request processes", async () => {
    const deferred = createDeferred<ReturnType<typeof makeResult>>();
    executeMock.mockImplementationOnce(() => deferred.promise);

    const cliRunner =
      await import("../../../src-tauri/sidecar/ccw/services/cli-runner.mjs");
    const cancelActiveCliRunsForRequest = loadCancelActiveCliRunsForRequest(
      cliRunner.listActiveRuns,
      cliRunner.cancelCliRun,
    );

    const runPromise = cliRunner.startCliRun(
      {
        tool: "codex",
        prompt: "hang forever",
        mode: "analysis",
      },
      "req-cancel-propagates",
    );

    let statusAtKill: string | undefined;
    killQueryProcessesMock.mockImplementationOnce((requestId: string) => {
      statusAtKill = cliRunner.listActiveRuns()[0]?.status;
      expect(requestId).toBe("req-cancel-propagates");
      deferred.resolve(
        makeResult({
          success: false,
          exitCode: 130,
          executionId: "exec-cancel-propagates",
        }),
      );
      return true;
    });

    expect(cancelActiveCliRunsForRequest("req-cancel-propagates")).toBe(true);
    expect(statusAtKill).toBe("stopping");
    expect(killQueryProcessesMock).toHaveBeenCalledWith(
      "req-cancel-propagates",
    );

    await runPromise;
  });

  it("frees the active run slot after handler-driven cancellation settles", async () => {
    const deferred = createDeferred<ReturnType<typeof makeResult>>();
    executeMock.mockImplementationOnce(() => deferred.promise);

    const cliRunner =
      await import("../../../src-tauri/sidecar/ccw/services/cli-runner.mjs");
    const cancelActiveCliRunsForRequest = loadCancelActiveCliRunsForRequest(
      cliRunner.listActiveRuns,
      cliRunner.cancelCliRun,
    );

    const runPromise = cliRunner.startCliRun(
      {
        tool: "claude",
        prompt: "block until cancelled",
        mode: "review",
      },
      "req-free-slot",
    );

    expect(
      cliRunner
        .listActiveRuns()
        .some((entry) => entry.requestId === "req-free-slot"),
    ).toBe(true);

    killQueryProcessesMock.mockImplementationOnce(() => {
      deferred.resolve(
        makeResult({
          success: false,
          exitCode: 130,
          executionId: "exec-free-slot",
          tool: "claude",
        }),
      );
      return true;
    });

    expect(cancelActiveCliRunsForRequest("req-free-slot")).toBe(true);

    await runPromise;

    expect(
      cliRunner
        .listActiveRuns()
        .some((entry) => entry.requestId === "req-free-slot"),
    ).toBe(false);
  });
});
