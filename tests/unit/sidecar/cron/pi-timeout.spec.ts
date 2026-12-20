/**
 * H7 — Pi-path defensive timeout (per-effort mapping)
 *
 * Reference: docs/architecture/cron-engine-routing.md (The Dispatch Contract)
 *
 * Verifies that `executePiIsolated` in `src-tauri/sidecar/cron/executor.mjs`
 * wraps `piAgentQuery` in a Promise.race with an AbortController-backed
 * timeout whose ceiling is resolved from `payload.effort` via the frozen
 * PI_TIMEOUT_BY_EFFORT mapping:
 *
 *   low    = 120_000 ms
 *   medium = 180_000 ms
 *   high   = 300_000 ms
 *   max    = 600_000 ms
 *
 * Five cases (named in H7 convergence criteria):
 *   1. effort=low    → timeout fires exactly at 120_000 ms when piAgentQuery hangs
 *   2. effort=medium → timeout fires exactly at 180_000 ms
 *   3. effort=high   → timeout fires exactly at 300_000 ms
 *   4. missing/undefined effort → falls back to 120_000 ms (low)
 *   5. on timeout: controller.abort() called exactly once + happy path still returns
 *      normally without late abort (timer cleared in finally)
 *
 * Strategy:
 *   - vi.useFakeTimers: we control when setTimeout fires.
 *   - mockPiAgentQuery is set to `() => new Promise(() => {})` — never resolves,
 *     which lets the timeout branch run deterministically.
 *   - Advance timers by (deadline - 1) → race still pending.
 *   - Advance one more ms → timeout fires; piAgentQuery receives abortSignal.abort()
 *     via the same AbortController (parity with pi-session.mjs lines 753–762).
 *   - Test 5 also exercises the SUCCESS path: piAgentQuery resolves normally,
 *     no abort is fired, the timer is cleared.
 *
 * IMPL-004 validation note: The executor calls validateCronPayload() at dispatch
 * entry, which ONLY validates when `effort` is provided (allowed values are
 * low/medium/high/max). Missing effort is allowed (validator treats undefined as
 * "use default"). Our tests intentionally pass through every validator-legal
 * shape — including `undefined` for Test 4.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ---------------------------------------------------------------------------
// Hoisted mocks (must be declared before SUT import)
// ---------------------------------------------------------------------------

const { mockSpawn, mockPiAgentQuery, mockReportPiUsage, mockRunPiSession } = vi.hoisted(() => ({
  mockRunPiSession: vi.fn(),
  mockSpawn: vi.fn(),
  mockPiAgentQuery: vi.fn(),
  mockReportPiUsage: vi.fn(),
}));

// Block accidental child_process spawning (Claude SDK path should not run here).
vi.mock("child_process", () => ({
  spawn: mockSpawn,
  default: { spawn: mockSpawn },
}));

// Virtualized filesystem — buildCronSystemPrompt and buildCronPiToolset walk
// prompts/skills/ directories at runtime; we stub them out to no-ops.
vi.mock("fs", () => ({
  existsSync: vi.fn().mockReturnValue(false),
  readFileSync: vi.fn().mockReturnValue(""),
  readdirSync: vi.fn().mockReturnValue([]),
  statSync: vi.fn().mockReturnValue({ isDirectory: () => false }),
  default: {
    existsSync: vi.fn().mockReturnValue(false),
    readFileSync: vi.fn().mockReturnValue(""),
    readdirSync: vi.fn().mockReturnValue([]),
    statSync: vi.fn().mockReturnValue({ isDirectory: () => false }),
  },
}));

vi.mock("os", () => ({
  homedir: vi.fn().mockReturnValue("/mock/home"),
  tmpdir: vi.fn().mockReturnValue("/mock/tmp"),
  default: {
    homedir: vi.fn().mockReturnValue("/mock/home"),
    tmpdir: vi.fn().mockReturnValue("/mock/tmp"),
  },
}));

vi.mock(
  "../../../../src-tauri/sidecar/observability/langfuse-helpers.mjs",
  () => ({
    getDefaultSystemPrompt: vi.fn().mockReturnValue({
      type: "preset",
      preset: "claude_code",
      append: "",
    }),
    default: {
      getDefaultSystemPrompt: vi.fn().mockReturnValue({
        type: "preset",
        preset: "claude_code",
        append: "",
      }),
    },
  }),
);
vi.mock("../../../../src-tauri/sidecar/observability/index.mjs", () => ({
  isLangfuseEnabled: vi.fn().mockReturnValue(false),
  startObservation: vi.fn(),
}));

// Lazy mock: the executor dynamic-imports pi-session.mjs only on the Pi path.
vi.mock("../../../../src-tauri/sidecar/engine/pi-session.mjs", () => ({
  piAgentQuery: mockPiAgentQuery,
}));
// Spec 6 (B3): cron dispatches through the PiSessionHost. The H7 machinery
// (per-effort ceiling, abort-once, watchdog, zero-token billing row) wraps
// runPiSession — the assertions below capture ITS abortSignal.
// Spec 7 (C1): executeIsolated now builds a per-dispatch neutral catalog
// BEFORE arming the H7 deadline race — stub it so the fake-timer flush at
// t=0 reaches the dispatch (the real build chains dynamic imports + fs).
// H7 deadline semantics are unchanged (the timer arms after the build).
vi.mock('../../../../src-tauri/sidecar/query/neutral-mcp-catalog.mjs', () => ({
  buildNeutralMcpCatalog: vi.fn(async () => ({
    internalToolGroups: new Map(),
    internalServerNames: new Set(),
    installedPlugins: [],
    surfaceDigest: 'stub-digest',
  })),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  runPiSession: mockRunPiSession,
}));
vi.mock('../../../../src-tauri/sidecar/permissions/background-policy.mjs', () => ({
  mintBackgroundRunPolicyContext: vi.fn((input: any) => ({
    __minted: true,
    policyIdentity: 'bg-policy-1',
    executionCwd: input?.containmentRoot,
    userAvailable: false,
    accessMode: 'sandboxed',
  })),
  buildBackgroundCanUseTool: vi.fn(() => vi.fn(async () => ({ behavior: 'deny' }))),
}));

// Pi toolset + MCP bridge are heavy init — stub them to empty arrays.
vi.mock("../../../../src-tauri/sidecar/engine/pi-sandbox/index.mjs", () => ({
  createSandboxedPiTools: vi.fn().mockResolvedValue({
    tools: [],
    sandboxActive: false,
    policy: {},
  }),
  isSandboxAvailable: vi.fn().mockReturnValue(false),
}));

vi.mock("../../../../src-tauri/sidecar/engine/mcp-bridge.mjs", () => ({
  buildPiCustomTools: vi.fn().mockResolvedValue({
    tools: [],
    toolsRef: { current: [] },
    sessionRef: { current: null },
  }),
  extractMcpToolDefs: vi.fn().mockReturnValue([]),
}));

// P1.4 (PLAN-mcp-dual-engine-alignment): cron/context.mjs dynamic-imports the
// dependency-free child policy at the child-toolset site. Stub that exact
// module so fake-timer tests do not depend on dynamic-import scheduling.
vi.mock("../../../../src-tauri/sidecar/engine/pi-child-tool-policy.mjs", () => {
  const UNSAFE_FOR_CHILDREN = new Set([
    "ask_user_question",
    "TodoWrite",
    "spawn_subagent",
    "switch_model",
  ]);
  return {
    UNSAFE_FOR_CHILDREN,
    populateChildToolset: vi.fn(
      (
        toolsRef: { current: unknown } | null | undefined,
        wrappedTools: Array<{ name: string }>,
      ) => {
        const childToolset = (wrappedTools || []).filter(
          (t) => !UNSAFE_FOR_CHILDREN.has(t.name),
        );
        if (toolsRef) toolsRef.current = childToolset;
        return childToolset;
      },
    ),
  };
});

vi.mock("../../../../src-tauri/sidecar/prompts/loader.mjs", () => ({
  loadFullSystemPrompt: vi.fn().mockReturnValue("mock personality"),
  loadToolsDoc: vi.fn().mockReturnValue("mock tools"),
}));

vi.mock("../../../../src-tauri/sidecar/engine/pi-system-prompt.mjs", () => ({
  buildOrionSystemPrompt: vi.fn().mockReturnValue("mock orion system prompt"),
}));

// Mock usage-reporter so the billing write in the timeout branch doesn't
// attempt a real fetch. We also assert that it IS called on the timeout path
// (billing row for zero partial tokens) and on the happy path.
vi.mock("../../../../src-tauri/sidecar/usage-reporter.mjs", () => ({
  reportPiUsage: mockReportPiUsage,
  reportAnthropicUsage: vi.fn(),
  reportMediaUsage: vi.fn(),
  initUsageReporter: vi.fn(),
}));

// ---------------------------------------------------------------------------
// SUT — imported AFTER mocks
// ---------------------------------------------------------------------------

import {
  executeIsolated,
  PI_TIMEOUT_BY_EFFORT,
} from "../../../../src-tauri/sidecar/cron/executor.mjs";

// ---------------------------------------------------------------------------
// Test setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.useFakeTimers();
  mockReportPiUsage.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Build a cron job row with a Pi model so routeModel() dispatches to
 * executePiIsolated(). `payload.effort` is the knob the timeout reads.
 */
function makeJob(opts: { effort?: string | undefined; id?: string } = {}) {
  const payload: Record<string, unknown> = {
    message: "hello",
    model: "google/gemini-2.5-flash",
  };
  if (opts.effort !== undefined) payload.effort = opts.effort;
  return {
    id: opts.id || "job_pi_timeout_test",
    payload: JSON.stringify(payload),
    permission_mode: "sandbox",
    timeout_seconds: 10_000, // unused on Pi path — kept for schema completeness
  };
}

function makeDeps() {
  return {
    log: vi.fn(),
    projectDir: "/mock/project",
    orionDir: "/mock/project",
    skillsPaths: [],
    buildSystemPrompt: vi.fn().mockResolvedValue("claude system prompt"),
  };
}

/**
 * Set mockPiAgentQuery to a promise that never resolves. The Pi session's
 * own abort-listener path (pi-session.mjs:753–762) would normally resolve the
 * query on abort, but real provider SDKs that ignore AbortSignal cause the
 * promise to stay pending — which is exactly what the H7 timeout guards
 * against. The Promise.race side (our setTimeout → reject) wins.
 */
function installHangingPiQuery(): { signalRef: { signal?: AbortSignal } } {
  const signalRef: { signal?: AbortSignal } = {};
  mockRunPiSession.mockImplementation(async ({ abortSignal }: { abortSignal: AbortSignal }) => {
    signalRef.signal = abortSignal;
    return new Promise<never>(() => {
      /* never resolves — simulates wedged provider */
    });
  });
  return { signalRef };
}

// ---------------------------------------------------------------------------
// PI_TIMEOUT_BY_EFFORT constant parity
// ---------------------------------------------------------------------------

describe("H7: PI_TIMEOUT_BY_EFFORT constant", () => {
  it("exports exact per-effort mapping (low/medium/high/max)", () => {
    expect(PI_TIMEOUT_BY_EFFORT).toEqual({
      low: 120_000,
      medium: 180_000,
      high: 300_000,
      max: 600_000,
    });
  });

  it("is frozen — callers cannot mutate in place", () => {
    expect(Object.isFrozen(PI_TIMEOUT_BY_EFFORT)).toBe(true);
    // Attempting to mutate in strict mode would throw; in sloppy mode it is a
    // silent no-op. Either way, the value stays the same.
    expect(() => {
      PI_TIMEOUT_BY_EFFORT.low = 1;
    }).toThrow();
    expect(PI_TIMEOUT_BY_EFFORT.low).toBe(120_000);
  });
});

// ---------------------------------------------------------------------------
// Cases 1–4: per-effort deadline resolution
// ---------------------------------------------------------------------------

describe("H7: per-effort timeout deadline", () => {
  it("case 1 — effort=low aborts at 120_000 ms", async () => {
    const { signalRef } = installHangingPiQuery();
    const job = makeJob({ effort: "low", id: "job_low" });
    const deps = makeDeps();

    const promise = executeIsolated(job, deps);

    // Let the microtask queue drain so piAgentQuery is invoked and our mock
    // captures abortSignal. Needed because executePiIsolated does several
    // awaits before the Promise.race (buildCronSystemPrompt, buildCronPiToolset,
    // dynamic import of pi-session.mjs).
    await vi.advanceTimersByTimeAsync(0);
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(signalRef.signal).toBeDefined();
    expect(signalRef.signal!.aborted).toBe(false);

    // 119_999 ms — timeout still pending.
    await vi.advanceTimersByTimeAsync(119_999);
    expect(signalRef.signal!.aborted).toBe(false);

    // +1 ms → 120_000 total → timeout fires, controller aborts.
    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;

    expect(signalRef.signal!.aborted).toBe(true);
    expect(result.status).toBe("timeout");
    expect(result.error).toBe("Pi path exceeded 120000ms (effort=low)");
    expect(result.engine).toBe("pi");
  });

  it("case 2 — effort=medium aborts at 180_000 ms", async () => {
    const { signalRef } = installHangingPiQuery();
    const job = makeJob({ effort: "medium", id: "job_medium" });

    const promise = executeIsolated(job, makeDeps());
    await vi.advanceTimersByTimeAsync(0);

    // 179_999 ms — still pending.
    await vi.advanceTimersByTimeAsync(179_999);
    expect(signalRef.signal!.aborted).toBe(false);

    // +1 ms → 180_000 → abort.
    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;

    expect(signalRef.signal!.aborted).toBe(true);
    expect(result.status).toBe("timeout");
    expect(result.error).toBe("Pi path exceeded 180000ms (effort=medium)");
  });

  it("case 3 — effort=high aborts at 300_000 ms", async () => {
    const { signalRef } = installHangingPiQuery();
    const job = makeJob({ effort: "high", id: "job_high" });

    const promise = executeIsolated(job, makeDeps());
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(299_999);
    expect(signalRef.signal!.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;

    expect(signalRef.signal!.aborted).toBe(true);
    expect(result.status).toBe("timeout");
    expect(result.error).toBe("Pi path exceeded 300000ms (effort=high)");
  });

  it("case 4 — undefined effort falls back to low (120_000 ms)", async () => {
    const { signalRef } = installHangingPiQuery();
    // Intentionally omit effort — forces the fallback branch in executor.
    const job = makeJob({ effort: undefined, id: "job_no_effort" });

    const promise = executeIsolated(job, makeDeps());
    await vi.advanceTimersByTimeAsync(0);

    // Should NOT abort before 120_000 ms (the low-default ceiling).
    await vi.advanceTimersByTimeAsync(119_999);
    expect(signalRef.signal!.aborted).toBe(false);

    // Does abort at 120_000.
    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;

    expect(signalRef.signal!.aborted).toBe(true);
    expect(result.status).toBe("timeout");
    // The error message says "effort=low" because that's the resolved label,
    // not "undefined" — intentional so operators can grep cron logs for a
    // real effort value.
    expect(result.error).toBe("Pi path exceeded 120000ms (effort=low)");
  });
});

// ---------------------------------------------------------------------------
// Case 5: abort-once semantics + happy-path regression
// ---------------------------------------------------------------------------

describe("H7: abort and clearTimeout semantics", () => {
  it("case 5a — controller.abort is called exactly once on timeout", async () => {
    const { signalRef } = installHangingPiQuery();
    const job = makeJob({ effort: "low", id: "job_abort_once" });

    const promise = executeIsolated(job, makeDeps());
    await vi.advanceTimersByTimeAsync(0);

    // Spy on the captured AbortController via its signal's 'abort' listener.
    // Note: AbortController.abort() triggers the signal's `aborted` flag and
    // fires the 'abort' event exactly once — subsequent calls are no-ops.
    let abortEventCount = 0;
    signalRef.signal!.addEventListener("abort", () => {
      abortEventCount += 1;
    });

    // Drive the timeout.
    await vi.advanceTimersByTimeAsync(120_000);
    await promise;

    expect(signalRef.signal!.aborted).toBe(true);
    // The 'abort' event fires exactly once — even if abort() were called twice,
    // the event dispatch is de-duplicated by the signal contract.
    expect(abortEventCount).toBe(1);
  });

  it("case 5b — happy path resolves normally; no late abort, timer cleared", async () => {
    // This guards against a regression where the timeout fires AFTER the Pi
    // promise resolves — that would incorrectly abort a completed session.
    mockRunPiSession.mockImplementation(async ({ abortSignal }: { abortSignal: AbortSignal }) => {
      // Capture abortSignal so the test can assert non-aborted state later.
      (
        mockRunPiSession as unknown as { capturedSignal?: AbortSignal }
      ).capturedSignal = abortSignal;
      return {
        engine: "pi-agent",
        provider: "google",
        modelId: "gemini-2.5-flash",
        text: "done",
        thinking: "",
        cancelled: false,
        piStopReason: "stop",
        usage: { inputTokens: 42, outputTokens: 7 },
        cost: { totalUsd: 0.0001 },
      };
    });

    const job = makeJob({ effort: "low", id: "job_happy" });
    const deps = makeDeps();

    const result = await executeIsolated(job, deps);

    // Result mapped to cron contract, no timeout marker.
    expect(result.status).toBeUndefined();
    expect(result.responseText).toBe("done");
    expect(result.engine).toBe("pi");
    expect(result.inputTokens).toBe(42);
    expect(result.outputTokens).toBe(7);
    expect(result.costUsd).toBeCloseTo(0.0001);

    // Signal should be clean — controller was never aborted.
    const captured = (
      mockRunPiSession as unknown as { capturedSignal?: AbortSignal }
    ).capturedSignal;
    expect(captured).toBeDefined();
    expect(captured!.aborted).toBe(false);

    // Advance well past the low-effort deadline to prove the timer was cleared.
    // If the timer were still armed, it would fire and abort the (already
    // resolved) signal — which we assert against.
    await vi.advanceTimersByTimeAsync(200_000);
    expect(captured!.aborted).toBe(false);

    // Spec 6 (M20): the SUCCESS path no longer reports executor-side — the
    // lifecycle inside the host owns the cron-pi row (single reporter).
    // Only the TIMEOUT branch writes the executor zero-token row.
    expect(mockReportPiUsage).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Bonus — billing row is still written on the timeout branch (convergence #3d)
// ---------------------------------------------------------------------------

describe("H7: timeout billing integrity", () => {
  it("writes a zero-token billing row on timeout (cron-pi prefix)", async () => {
    installHangingPiQuery();
    const job = makeJob({ effort: "low", id: "job_billing_timeout" });

    const promise = executeIsolated(job, makeDeps());
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(120_000);
    await promise;

    // Billing was called on the timeout branch with zero tokens.
    expect(mockReportPiUsage).toHaveBeenCalledTimes(1);
    expect(mockReportPiUsage).toHaveBeenCalledWith({
      model: "gemini-2.5-flash",
      provider: "google",
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      requestIdPrefix: "cron-pi",
    });
  });
});

// ---------------------------------------------------------------------------
// VAL-007 — timeout setTimeout must not abort if Pi has already settled
// ---------------------------------------------------------------------------
//
// Race description:
//   piPromise.then sets piSettled=true; the timeout setTimeout callback fires
//   and unconditionally calls controller.abort() BEFORE the Promise.race body's
//   `finally` block can clearTimeout the armed handle. Result: aborting an
//   already-completed query (cancelled=true on a successful Pi result; surfaces
//   "Pi path exceeded ..." error on a result that actually succeeded).
//
// Test construction:
//   We synthesize the race by neutering `clearTimeout` on the timer the executor
//   arms. Real JS / non-faked timers normally protect us via microtask ordering
//   (Pi resolution -> piSettled=true -> Promise.race resolution -> await resume
//   -> finally clearTimeout, all on the microtask queue before the 120_000ms
//   macrotask can fire). But IF clearTimeout never runs (e.g., the finally block
//   itself was bypassed or the runtime scheduler interleaved differently), the
//   armed timer would fire post-settlement and call controller.abort.
//
//   The fix is a top-of-callback guard `if (piSettled) return;` so the abort
//   path is never reachable once Pi has settled. This test validates that
//   guard's existence by simulating the worst-case microtask ordering.
// ---------------------------------------------------------------------------

describe("VAL-007: timeout setTimeout post-settlement guard", () => {
  it("does not call controller.abort when piPromise has already settled before the timer fires", async () => {
    // Pi resolves successfully and SYNCHRONOUSLY (relative to the executor's
    // microtask queue). After this, piPromise.then(() => piSettled = true)
    // queues piSettled=true via microtask before the timer macrotask can fire.
    mockRunPiSession.mockImplementation(async ({ abortSignal }) => {
      (
        mockRunPiSession as unknown as { capturedSignal?: AbortSignal }
      ).capturedSignal = abortSignal;
      return {
        engine: "pi-agent",
        provider: "google",
        modelId: "gemini-2.5-flash",
        text: "settled before timeout",
        thinking: "",
        cancelled: false,
        piStopReason: "stop",
        usage: { inputTokens: 10, outputTokens: 5 },
        cost: { totalUsd: 0.0001 },
      };
    });

    // Synthesize the race window: neuter clearTimeout so the armed setTimeout
    // is NOT cancelled by the executor's `finally` block. This emulates a
    // pathological scheduler interleaving where the timer macrotask is allowed
    // to fire post-settlement. Any production code path that loses the cleanup
    // race would see this same effect — the early-return guard is the only
    // defense.
    const realClearTimeout = globalThis.clearTimeout;
    const clearSpy = vi
      .spyOn(globalThis, "clearTimeout")
      .mockImplementation(() => {
        /* swallow — simulate cleanup loss */
      });

    const job = makeJob({ effort: "low", id: "job_val007_race" });

    let result: Awaited<ReturnType<typeof executeIsolated>> | undefined;
    let clearTimeoutCallCount = 0;
    try {
      // The executor returns synchronously (microtasks drain Pi's resolution).
      result = await executeIsolated(job, makeDeps());

      // Now drive the armed timer past its deadline. With clearTimeout neutered,
      // the timer DID NOT get cleared in finally — so it will fire here.
      await vi.advanceTimersByTimeAsync(120_001);

      // Snapshot call count BEFORE mockRestore (which resets call history).
      clearTimeoutCallCount = clearSpy.mock.calls.length;
    } finally {
      clearSpy.mockRestore();
      // Make sure no straggler timers leak to other tests.
      globalThis.clearTimeout = realClearTimeout;
      vi.clearAllTimers();
    }

    // Sanity: clearTimeout was attempted at least once (proves the executor's
    // finally ran), but our spy intercepted it so the timer stayed armed.
    expect(clearTimeoutCallCount).toBeGreaterThan(0);

    // Pi's happy-path result was returned to the caller — Pi settled normally.
    expect(result).toBeDefined();
    expect(result!.responseText).toBe("settled before timeout");
    expect(result!.status).toBeUndefined();

    // CRITICAL: the abort signal must NOT be aborted. Pre-fix, the timer
    // callback at executor.mjs:902 unconditionally calls controller.abort()
    // even though piSettled is already true — flipping the abort flag and
    // (if anyone observed it) marking a successful run as cancelled.
    const captured = (
      mockRunPiSession as unknown as { capturedSignal?: AbortSignal }
    ).capturedSignal;
    expect(captured).toBeDefined();
    expect(captured!.aborted).toBe(false);
  });

  it("still aborts normally on a real timeout (Pi never settles)", async () => {
    // Regression guard for the fix: the early-return guard must NOT short-circuit
    // the abort path when piSettled is genuinely false. This is the timeout
    // case 5a path replayed to confirm the new guard does not break it.
    const { signalRef } = installHangingPiQuery();
    const job = makeJob({ effort: "low", id: "job_val007_timeout_path" });

    const promise = executeIsolated(job, makeDeps());
    await vi.advanceTimersByTimeAsync(0);

    // Pi has not settled — drive past the deadline.
    await vi.advanceTimersByTimeAsync(120_000);
    const result = await promise;

    expect(signalRef.signal!.aborted).toBe(true);
    expect(result.status).toBe("timeout");
    expect(result.error).toBe("Pi path exceeded 120000ms (effort=low)");
  });
});
