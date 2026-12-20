/**
 * IMPL-4 — createCronEmit + computeCronEventsPath unit tests.
 *
 * Guards the contract that the cron Pi executor's emit function:
 *   1. Returns synchronously (Pi subscribe callback must not block on I/O)
 *   2. Appends JSONL lines in-order (serialized write queue — F-02)
 *   3. Forwards each event to parentEmit wrapped as cronRunEvent
 *   4. flush() resolves after pending writes land
 *   5. appendFile failures don't poison later writes
 *   6. ORION_APP_DATA_DIR missing → eventsPath null (disk writes skipped)
 *
 * No real Pi session involved — we test the emit factory in isolation.
 */

import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
  type MockInstance,
} from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// SUT — imported AFTER mocks
// ---------------------------------------------------------------------------
// createCronEmit / computeCronEventsPath / ensureCronEventsDir are plain
// functions in executor.mjs — no mocking of SDK/session needed.
import {
  createCronEmit,
  computeCronEventsPath,
  ensureCronEventsDir,
} from "../../../../src-tauri/sidecar/cron/executor.mjs";

let tempRoot: string;
let originalAppDataDir: string | undefined;

beforeEach(() => {
  // Per-test temp dir so JSONL writes are isolated.
  tempRoot = mkdtempSync(join(tmpdir(), "orion-impl4-test-"));
  originalAppDataDir = process.env.ORION_APP_DATA_DIR;
  process.env.ORION_APP_DATA_DIR = tempRoot;
});

afterEach(() => {
  if (originalAppDataDir !== undefined) {
    process.env.ORION_APP_DATA_DIR = originalAppDataDir;
  } else {
    delete process.env.ORION_APP_DATA_DIR;
  }
  try {
    rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
  vi.restoreAllMocks();
});

// =============================================================================
// computeCronEventsPath
// =============================================================================

describe("computeCronEventsPath (IMPL-4)", () => {
  it("returns null when ORION_APP_DATA_DIR is unset", () => {
    delete process.env.ORION_APP_DATA_DIR;
    expect(computeCronEventsPath("run_abc")).toBeNull();
  });

  it("returns null when runId is empty / non-string", () => {
    expect(computeCronEventsPath(null)).toBeNull();
    expect(computeCronEventsPath("")).toBeNull();
  });

  it("joins {ORION_APP_DATA_DIR}/cron-run-events/{runId}.jsonl", () => {
    const path = computeCronEventsPath("abc-123");
    expect(path).toBe(join(tempRoot, "cron-run-events", "abc-123.jsonl"));
  });
});

// =============================================================================
// ensureCronEventsDir
// =============================================================================

describe("ensureCronEventsDir (IMPL-4)", () => {
  it("creates {ORION_APP_DATA_DIR}/cron-run-events idempotently", () => {
    const dir = ensureCronEventsDir();
    expect(dir).toBe(join(tempRoot, "cron-run-events"));
    expect(existsSync(dir!)).toBe(true);

    // Second call — no throw, still exists
    const second = ensureCronEventsDir();
    expect(second).toBe(dir);
    expect(existsSync(dir!)).toBe(true);
  });

  it("returns null when ORION_APP_DATA_DIR is unset", () => {
    delete process.env.ORION_APP_DATA_DIR;
    expect(ensureCronEventsDir()).toBeNull();
  });
});

// =============================================================================
// createCronEmit — core contract
// =============================================================================

describe("createCronEmit (IMPL-4)", () => {
  it("returns synchronously even when JSONL append is pending", () => {
    const eventsPath = computeCronEventsPath("run-sync-test")!;
    ensureCronEventsDir();
    const parentEmit = vi.fn();
    const { emit, flush } = createCronEmit({
      runId: "run-sync-test",
      eventsPath,
      parentEmit,
    });

    const before = Date.now();
    emit({ type: "toolStart", toolId: "t1", name: "Read" });
    emit({ type: "toolComplete", toolId: "t1", isError: false });
    emit({ type: "text", content: "hello" });
    const after = Date.now();

    // emit() is fire-and-forget — three calls + flush promise setup take <50ms
    // even on a slow CI box. If we accidentally await inside emit, this
    // spikes to hundreds of ms. Keep headroom conservative.
    expect(after - before).toBeLessThan(50);

    // parentEmit fires synchronously — all three events forwarded already
    expect(parentEmit).toHaveBeenCalledTimes(3);

    // Flush resolves so the test can clean up without leaking pending writes.
    return flush();
  });

  it("persists events to JSONL in emit order (serialized writes)", async () => {
    const runId = "run-order-test";
    const eventsPath = computeCronEventsPath(runId)!;
    ensureCronEventsDir();
    const { emit, flush } = createCronEmit({
      runId,
      eventsPath,
      parentEmit: () => {},
    });

    // Fire 5 events synchronously. If appendFile serialization works, the
    // on-disk order must match the emit order regardless of how Node
    // schedules the async work.
    emit({ type: "a", seq: 1 });
    emit({ type: "b", seq: 2 });
    emit({ type: "c", seq: 3 });
    emit({ type: "d", seq: 4 });
    emit({ type: "e", seq: 5 });

    await flush();

    const content = readFileSync(eventsPath, "utf8");
    const lines = content.split("\n").filter(Boolean);
    expect(lines).toHaveLength(5);

    const parsed = lines.map((l) => JSON.parse(l));
    expect(parsed.map((p) => p.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(parsed.map((p) => p.type)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("forwards each event to parentEmit wrapped as cronRunEvent", () => {
    const runId = "run-ipc-test";
    const eventsPath = computeCronEventsPath(runId)!;
    ensureCronEventsDir();
    const parentEmit = vi.fn();
    const { emit, flush } = createCronEmit({ runId, eventsPath, parentEmit });

    const innerEvent = {
      type: "toolStart",
      toolId: "t-xyz",
      name: "Bash",
      input: { command: "ls" },
    };

    emit(innerEvent);

    expect(parentEmit).toHaveBeenCalledTimes(1);
    const forwarded = parentEmit.mock.calls[0][0];
    expect(forwarded).toEqual({
      type: "cronRunEvent",
      runId,
      event: innerEvent,
    });

    return flush();
  });

  it("skips disk write when eventsPath is null (no ORION_APP_DATA_DIR)", async () => {
    const parentEmit = vi.fn();
    const { emit, flush } = createCronEmit({
      runId: "no-disk",
      eventsPath: null,
      parentEmit,
    });

    emit({ type: "text", content: "no disk here" });
    await flush();

    // IPC still fired
    expect(parentEmit).toHaveBeenCalledTimes(1);
    // No file got created because eventsPath was null
    const candidate = join(tempRoot, "cron-run-events", "no-disk.jsonl");
    expect(existsSync(candidate)).toBe(false);
  });

  it("swallows individual appendFile failures without blocking later writes", async () => {
    const runId = "run-err-test";
    // Intentionally broken path — a non-existent parent dir. appendFile will
    // fail on every call, but the chain should keep accepting new events.
    const eventsPath = join(
      tempRoot,
      "definitely",
      "nonexistent",
      "dir",
      "file.jsonl",
    );
    const parentEmit = vi.fn();
    const logCalls: string[] = [];
    const log = (msg: string) => {
      logCalls.push(msg);
    };

    const { emit, flush } = createCronEmit({
      runId,
      eventsPath,
      parentEmit,
      log,
    });

    // Emit several events — every write rejects but emit() still returns
    // synchronously and parentEmit still fires for each.
    emit({ type: "a" });
    emit({ type: "b" });
    emit({ type: "c" });

    // flush resolves even with per-write rejections (chain catches them).
    await flush();

    // IPC went through for all three.
    expect(parentEmit).toHaveBeenCalledTimes(3);

    // At least one log call — "appendFile failed" from the catch handler.
    expect(logCalls.some((m) => m.includes("appendFile failed"))).toBe(true);
  });

  it("ignores non-object events without throwing or writing", async () => {
    const runId = "run-bad-input";
    const eventsPath = computeCronEventsPath(runId)!;
    ensureCronEventsDir();
    const parentEmit = vi.fn();
    const { emit, flush } = createCronEmit({ runId, eventsPath, parentEmit });

    emit(null);
    emit(undefined);
    emit("a string");

    emit({ type: "valid" });

    await flush();
    expect(parentEmit).toHaveBeenCalledTimes(1);
    expect(parentEmit.mock.calls[0][0].event).toEqual({ type: "valid" });

    const content = readFileSync(eventsPath, "utf8");
    const lines = content.split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
  });

  it("tolerates parentEmit throwing — run must never fail on IPC", async () => {
    const runId = "run-parentemit-throws";
    const eventsPath = computeCronEventsPath(runId)!;
    ensureCronEventsDir();
    const parentEmit = vi.fn().mockImplementation(() => {
      throw new Error("stdout closed");
    });

    const { emit, flush } = createCronEmit({ runId, eventsPath, parentEmit });

    // Emit should NOT throw even though parentEmit does every time.
    expect(() => {
      emit({ type: "a" });
      emit({ type: "b" });
    }).not.toThrow();

    await flush();

    // Disk write still happened — the IPC failure doesn't block persistence.
    const content = readFileSync(eventsPath, "utf8");
    const lines = content.split("\n").filter(Boolean);
    expect(lines).toHaveLength(2);
  });
});
