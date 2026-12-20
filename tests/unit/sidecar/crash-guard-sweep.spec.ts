import { beforeEach, describe, expect, it, vi } from "vitest";

const activeQueries = new Map<string, unknown>();
const activeProcesses = new Map<string, unknown>();
const emitMock = vi.fn();
const logMock = vi.fn();
const executeMock = vi.fn();
const killQueryProcessesMock = vi.fn();
const killAllRunsMock = vi.fn();
const killAllDelegationsMock = vi.fn();

vi.mock("../../../src-tauri/sidecar/query/active-queries.mjs", () => ({
  getActiveQueries: () => activeQueries,
}));

vi.mock("../../../src-tauri/sidecar/ccw/cli/executor.mjs", () => ({
  execute: (...args: unknown[]) => executeMock(...args),
  getActiveProcessesMap: () => activeProcesses,
  killQueryProcesses: (...args: unknown[]) => killQueryProcessesMock(...args),
}));

vi.mock("../../../src-tauri/sidecar/ccw/services/cli-runner.mjs", () => ({
  killAllRuns: (...args: unknown[]) => killAllRunsMock(...args),
}));

vi.mock("../../../src-tauri/sidecar/protocol/emit.mjs", () => ({
  emit: (...args: unknown[]) => emitMock(...args),
  log: (...args: unknown[]) => logMock(...args),
}));

type CrashSweepModule =
  typeof import("../../../src-tauri/sidecar/crash-sweep.mjs");
type CliRunnerModule =
  typeof import("../../../src-tauri/sidecar/ccw/services/cli-runner.mjs");
type DelegationManagerModule =
  typeof import("../../../src-tauri/sidecar/ccw/services/delegation-manager.mjs");

const baseSweepArgs = {
  reason: "SIDECAR_CRASHED",
  subreason: "uncaughtException",
  message: "boom",
} as const;

describe("crash-sweep", () => {
  let mod: CrashSweepModule;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    activeQueries.clear();
    activeProcesses.clear();
    executeMock.mockReset();
    killQueryProcessesMock.mockReset();
    killAllRunsMock.mockReset();
    killAllDelegationsMock.mockReset();
    emitMock.mockReset();
    logMock.mockReset();
    killQueryProcessesMock.mockReturnValue(true);
    killAllRunsMock.mockReturnValue(0);
    killAllDelegationsMock.mockReturnValue(0);
    vi.doMock(
      "../../../src-tauri/sidecar/ccw/services/delegation-manager.mjs",
      () => ({
        killAllDelegations: (...args: unknown[]) =>
          killAllDelegationsMock(...args),
      }),
    );
    mod = await import("../../../src-tauri/sidecar/crash-sweep.mjs");
  });

  it("sweeps active queries, orphan trackers, runs, and delegations", () => {
    activeQueries.set("q1", { requestId: "q1" });
    activeQueries.set("q2", { requestId: "q2" });
    activeQueries.set("q3", { requestId: "q3" });

    activeProcesses.set("q1", { pid: 101 });
    activeProcesses.set("q2", { pid: 102 });
    activeProcesses.set("q-orphan", { pid: 103 });

    killAllRunsMock.mockReturnValueOnce(1);
    killAllDelegationsMock.mockReturnValueOnce(1);

    const result = mod.performCrashSweep(baseSweepArgs);

    expect(emitMock.mock.calls).toEqual([
      [
        {
          type: "error",
          id: "q1",
          code: "SIDECAR_CRASHED",
          subreason: "uncaughtException",
          message: "boom",
          recoverable: false,
        },
      ],
      [
        {
          type: "error",
          id: "q2",
          code: "SIDECAR_CRASHED",
          subreason: "uncaughtException",
          message: "boom",
          recoverable: false,
        },
      ],
      [
        {
          type: "error",
          id: "q3",
          code: "SIDECAR_CRASHED",
          subreason: "uncaughtException",
          message: "boom",
          recoverable: false,
        },
      ],
    ]);
    expect(killQueryProcessesMock.mock.calls).toEqual([
      ["q1"],
      ["q2"],
      ["q3"],
      ["q-orphan"],
    ]);
    expect(killAllRunsMock).toHaveBeenCalledTimes(1);
    expect(killAllRunsMock).toHaveBeenCalledWith({
      subreason: "uncaughtException",
    });
    expect(killAllDelegationsMock).toHaveBeenCalledTimes(1);
    expect(killAllDelegationsMock).toHaveBeenCalledWith({
      subreason: "uncaughtException",
    });
    expect(result).toEqual({
      queryIds: ["q1", "q2", "q3"],
      trackerOnly: ["q-orphan"],
      runsSwept: 1,
      delegationsSwept: 1,
      fallbackEmitted: false,
      reentered: false,
    });
  });

  it("emits one crash_guard fallback when no tracked work exists", () => {
    const result = mod.performCrashSweep(baseSweepArgs);

    expect(emitMock.mock.calls).toEqual([
      [
        {
          type: "error",
          id: "crash_guard",
          code: "SIDECAR_CRASHED",
          subreason: "uncaughtException",
          message: "boom",
          recoverable: false,
        },
      ],
    ]);
    expect(killQueryProcessesMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      queryIds: [],
      trackerOnly: [],
      runsSwept: 0,
      delegationsSwept: 0,
      fallbackEmitted: true,
      reentered: false,
    });
  });

  it("suppresses recursive re-entry during an in-progress sweep", () => {
    let innerResult: ReturnType<CrashSweepModule["performCrashSweep"]> | null =
      null;

    activeQueries.set("q1", { requestId: "q1" });

    killAllDelegationsMock.mockImplementationOnce(() => {
      innerResult = mod.performCrashSweep(baseSweepArgs);
      return 1;
    });

    const result = mod.performCrashSweep(baseSweepArgs);

    expect(innerResult).toEqual({ reentered: true });
    expect(emitMock.mock.calls).toEqual([
      [
        {
          type: "error",
          id: "q1",
          code: "SIDECAR_CRASHED",
          subreason: "uncaughtException",
          message: "boom",
          recoverable: false,
        },
      ],
    ]);
    expect(killAllDelegationsMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      queryIds: ["q1"],
      trackerOnly: [],
      runsSwept: 0,
      delegationsSwept: 1,
      fallbackEmitted: false,
      reentered: false,
    });
  });

  it("continues sweeping later steps when killAllRuns throws", () => {
    activeQueries.set("q1", { requestId: "q1" });
    killAllRunsMock.mockImplementationOnce(() => {
      throw new Error("runs blew up");
    });
    killAllDelegationsMock.mockReturnValueOnce(2);

    const result = mod.performCrashSweep(baseSweepArgs);

    expect(emitMock.mock.calls).toEqual([
      [
        {
          type: "error",
          id: "q1",
          code: "SIDECAR_CRASHED",
          subreason: "uncaughtException",
          message: "boom",
          recoverable: false,
        },
      ],
    ]);
    expect(killAllDelegationsMock).toHaveBeenCalledTimes(1);
    expect(
      logMock.mock.calls.some(([message]) =>
        String(message).includes("killAllRuns failed: runs blew up"),
      ),
    ).toBe(true);
    expect(result).toEqual({
      queryIds: ["q1"],
      trackerOnly: [],
      runsSwept: 0,
      delegationsSwept: 2,
      fallbackEmitted: false,
      reentered: false,
    });
  });

  it("uses SIDECAR_CRASHED with unhandledRejection as the diagnostic subreason", () => {
    activeQueries.set("q1", { requestId: "q1" });
    activeQueries.set("q2", { requestId: "q2" });
    activeQueries.set("q3", { requestId: "q3" });

    activeProcesses.set("q1", { pid: 201 });
    activeProcesses.set("q2", { pid: 202 });
    activeProcesses.set("q-orphan", { pid: 203 });

    killAllRunsMock.mockReturnValueOnce(1);
    killAllDelegationsMock.mockReturnValueOnce(1);

    const result = mod.performCrashSweep({
      reason: "SIDECAR_CRASHED",
      subreason: "unhandledRejection",
      message: "rejected",
    });

    expect(emitMock.mock.calls).toEqual([
      [
        {
          type: "error",
          id: "q1",
          code: "SIDECAR_CRASHED",
          subreason: "unhandledRejection",
          message: "rejected",
          recoverable: false,
        },
      ],
      [
        {
          type: "error",
          id: "q2",
          code: "SIDECAR_CRASHED",
          subreason: "unhandledRejection",
          message: "rejected",
          recoverable: false,
        },
      ],
      [
        {
          type: "error",
          id: "q3",
          code: "SIDECAR_CRASHED",
          subreason: "unhandledRejection",
          message: "rejected",
          recoverable: false,
        },
      ],
    ]);
    expect(result).toEqual({
      queryIds: ["q1", "q2", "q3"],
      trackerOnly: ["q-orphan"],
      runsSwept: 1,
      delegationsSwept: 1,
      fallbackEmitted: false,
      reentered: false,
    });
  });

  it("adds no top-level process.on handlers on import", async () => {
    vi.resetModules();
    vi.clearAllMocks();
    activeQueries.clear();
    activeProcesses.clear();
    killQueryProcessesMock.mockReset();
    killAllRunsMock.mockReset();
    killAllDelegationsMock.mockReset();
    emitMock.mockReset();
    logMock.mockReset();
    killQueryProcessesMock.mockReturnValue(true);
    killAllRunsMock.mockReturnValue(0);
    killAllDelegationsMock.mockReturnValue(0);
    vi.doMock(
      "../../../src-tauri/sidecar/ccw/services/delegation-manager.mjs",
      () => ({
        killAllDelegations: (...args: unknown[]) =>
          killAllDelegationsMock(...args),
      }),
    );
    const onSpy = vi.spyOn(process, "on");

    await import("../../../src-tauri/sidecar/crash-sweep.mjs");

    expect(onSpy).not.toHaveBeenCalled();
    onSpy.mockRestore();
  });
});

describe("killAllDelegations backward compatibility", () => {
  let mod: DelegationManagerModule;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    activeQueries.clear();
    activeProcesses.clear();
    executeMock.mockReset();
    killQueryProcessesMock.mockReset();
    emitMock.mockReset();
    logMock.mockReset();
    executeMock.mockImplementation(() => new Promise(() => {}));
    killQueryProcessesMock.mockReturnValue(true);
    vi.doUnmock(
      "../../../src-tauri/sidecar/ccw/services/delegation-manager.mjs",
    );
    mod = await import(
      "../../../src-tauri/sidecar/ccw/services/delegation-manager.mjs"
    );
  });

  it("no-arg killAllDelegations deletes tracked work without synthetic emits", () => {
    mod.startDelegation(
      {
        tool: "codex",
        prompt: "delegate this",
        mode: "analysis",
        dir: "/repo/project",
      },
      "req-delegation",
    );
    expect(mod.getActiveDelegationCount()).toBe(1);

    emitMock.mockClear();
    logMock.mockClear();

    const count = mod.killAllDelegations();

    expect(count).toBe(1);
    expect(killQueryProcessesMock).toHaveBeenCalledTimes(1);
    expect(killQueryProcessesMock).toHaveBeenCalledWith("req-delegation");
    expect(emitMock).not.toHaveBeenCalled();
    expect(logMock.mock.calls).toEqual([["Killing 1 active delegation(s)"]]);
    expect(mod.getActiveDelegationCount()).toBe(0);
  });

  it("returns 0 without logging when no delegations are active", () => {
    const count = mod.killAllDelegations();

    expect(count).toBe(0);
    expect(logMock).not.toHaveBeenCalled();
    expect(emitMock).not.toHaveBeenCalled();
  });
});

describe("synthetic emit shape - real helpers with subreason", () => {
  let cliRunnerMod: CliRunnerModule;
  let delegationMod: DelegationManagerModule;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    activeQueries.clear();
    activeProcesses.clear();
    executeMock.mockReset();
    killQueryProcessesMock.mockReset();
    emitMock.mockReset();
    logMock.mockReset();
    executeMock.mockImplementation(() => new Promise(() => {}));
    killQueryProcessesMock.mockReturnValue(true);
    vi.doUnmock("../../../src-tauri/sidecar/ccw/services/cli-runner.mjs");
    vi.doUnmock(
      "../../../src-tauri/sidecar/ccw/services/delegation-manager.mjs",
    );
    cliRunnerMod = await import(
      "../../../src-tauri/sidecar/ccw/services/cli-runner.mjs"
    );
    delegationMod = await import(
      "../../../src-tauri/sidecar/ccw/services/delegation-manager.mjs"
    );
  });

  it("killAllRuns emits the canonical stopped orionCliOutput shape when subreason is provided", () => {
    void cliRunnerMod.startCliRun(
      {
        tool: "codex",
        prompt: "x",
        mode: "analysis",
        dir: "/tmp",
      },
      "req-1",
    );
    const [{ runId }] = cliRunnerMod.listActiveRuns();

    emitMock.mockClear();
    logMock.mockClear();

    const count = cliRunnerMod.killAllRuns({
      subreason: "uncaughtException",
    });

    expect(count).toBe(1);
    expect(emitMock.mock.calls).toEqual([
      [
        {
          type: "orionCliOutput",
          id: "req-1",
          tool: "codex",
          status: "stopped",
          summary: "Sidecar crash — run cancelled (uncaughtException)",
          executionId: runId,
          durationMs: expect.any(Number),
        },
      ],
    ]);
    expect(killQueryProcessesMock).toHaveBeenCalledTimes(1);
    expect(killQueryProcessesMock).toHaveBeenCalledWith("req-1");
    expect(cliRunnerMod.listActiveRuns()).toEqual([]);
  });

  it("killAllDelegations emits the canonical stopped delegationComplete shape when subreason is provided", () => {
    const { delegationId } = delegationMod.startDelegation(
      {
        tool: "gemini",
        prompt: "x",
      },
      "req-2",
    );
    expect(delegationMod.getActiveDelegationCount()).toBe(1);

    emitMock.mockClear();
    logMock.mockClear();

    const count = delegationMod.killAllDelegations({
      subreason: "unhandledRejection",
    });

    expect(count).toBe(1);
    expect(emitMock.mock.calls).toEqual([
      [
        {
          type: "delegationComplete",
          id: "req-2",
          delegationId,
          tool: "gemini",
          status: "stopped",
          summary: "Sidecar crash — delegation cancelled (unhandledRejection)",
          durationMs: expect.any(Number),
        },
      ],
    ]);
    expect(killQueryProcessesMock).toHaveBeenCalledTimes(1);
    expect(killQueryProcessesMock).toHaveBeenCalledWith("req-2");
    expect(delegationMod.getActiveDelegationCount()).toBe(0);
  });
});
