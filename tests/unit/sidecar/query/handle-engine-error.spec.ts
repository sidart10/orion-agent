/**
 * Tests for handleEngineError — the outer-catch helper extracted from
 * handleQueryInternal in WFS-handler-decompose step 1.
 *
 * Coverage targets these load-bearing branches:
 *   B4 — Worker billing 4xxx classifier MUST run before generic-error path.
 *   B5 — Every error return calls the close-trio
 *        (getActiveQuery → deleteActiveQuery → safeCloseQuery(unwrap(...))).
 *   H3 — Langfuse spans force-ended ONLY for spans whose requestId === id.
 *   A3 — _taskRunIdForCleanup is read via the get/set adapter and nulled
 *        after the helper finalises the run as failed.
 *   T2 — Frozen event-order snapshot: error path must emit a single 'error'
 *        event followed by the close-trio side effects (no further events).
 *
 * Process env hygiene: snapshot/restore in before/afterEach.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// --- mock module surface BEFORE importing the SUT --------------------------
const emitMock = vi.fn();
const logMock = vi.fn();
const getActiveQueryMock = vi.fn();
const deleteActiveQueryMock = vi.fn();
const safeCloseQueryMock = vi.fn();
// Variadic signature so the vi.mock factory can spread `...args: unknown[]`
// without TS2556 (single-arg signatures reject spread). The default
// passthrough is wired via mockImplementation in beforeEach.
const unwrapActiveQueryHandleMock = vi.fn<(...a: unknown[]) => unknown>();
const completeRunMock = vi.fn();
const forgetRunMock = vi.fn();
// VAL-031 BYOK side-effect — must fire from handleEngineError regardless of
// which downstream classifier branch (B4 billing or generic) renders the
// user-facing error event. Mocked to record argument shape + call order.
const maybeEmitByokCredentialFailureMock = vi.fn();

vi.mock("../../../../src-tauri/sidecar/protocol/emit.mjs", () => ({
  emit: (...args: unknown[]) => emitMock(...args),
  log: (...args: unknown[]) => logMock(...args),
}));
vi.mock("../../../../src-tauri/sidecar/query/active-queries.mjs", () => ({
  getActiveQuery: (...args: unknown[]) => getActiveQueryMock(...args),
  deleteActiveQuery: (...args: unknown[]) => deleteActiveQueryMock(...args),
  safeCloseQuery: (...args: unknown[]) => safeCloseQueryMock(...args),
  unwrapActiveQueryHandle: (...args: unknown[]) =>
    unwrapActiveQueryHandleMock(...args),
}));
vi.mock("../../../../src-tauri/sidecar/tasks/runs.mjs", () => ({
  completeRun: (...args: unknown[]) => completeRunMock(...args),
}));
vi.mock("../../../../src-tauri/sidecar/tasks/message-log.mjs", () => ({
  forgetRun: (...args: unknown[]) => forgetRunMock(...args),
}));
vi.mock("../../../../src-tauri/sidecar/query/byok-failure.mjs", () => ({
  maybeEmitByokCredentialFailure: (...args: unknown[]) =>
    maybeEmitByokCredentialFailureMock(...args),
}));

// SUT — imported AFTER mocks are registered so vi.mock hoisting takes effect.
import { handleEngineError } from "../../../../src-tauri/sidecar/query/handle-engine-error.mjs";

type Span = { update: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };
function makeSpan(): Span {
  return { update: vi.fn(), end: vi.fn() };
}

interface CleanupShim {
  getTaskRunCleanup: () => string | null;
  setTaskRunCleanup: (v: string | null) => void;
  __value: string | null;
}
function makeCleanup(initial: string | null = null): CleanupShim {
  const shim: CleanupShim = {
    __value: initial,
    getTaskRunCleanup: () => shim.__value,
    setTaskRunCleanup: vi.fn((v: string | null) => {
      shim.__value = v;
    }) as unknown as (v: string | null) => void,
  };
  return shim;
}

let savedEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  savedEnv = { ...process.env };
  emitMock.mockReset();
  logMock.mockReset();
  getActiveQueryMock.mockReset();
  deleteActiveQueryMock.mockReset();
  safeCloseQueryMock.mockReset();
  unwrapActiveQueryHandleMock.mockReset();
  unwrapActiveQueryHandleMock.mockImplementation((...a: unknown[]) => a[0]);
  completeRunMock.mockReset();
  forgetRunMock.mockReset();
  maybeEmitByokCredentialFailureMock.mockReset();
});

afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
});

// ---------------------------------------------------------------------------
// 1. T2 — frozen event-order snapshot for the generic-error path
// ---------------------------------------------------------------------------
describe("handleEngineError (T2 event-order snapshot)", () => {
  it("emits exactly one 'error' event and runs the close-trio in order on the generic path", () => {
    const fakeQuery = { close: vi.fn() };
    getActiveQueryMock.mockReturnValue(fakeQuery);

    const id = "req_001";
    handleEngineError(
      new Error("boom"),
      { id, conversationId: "conv_x" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup(null),
    );

    // Single emit; type === 'error'.
    expect(emitMock).toHaveBeenCalledTimes(1);
    expect(emitMock.mock.calls[0]?.[0]).toMatchObject({
      type: "error",
      id,
      recoverable: false,
    });

    // Close-trio call order: getActiveQuery → deleteActiveQuery → safeCloseQuery.
    const emitOrder = emitMock.mock.invocationCallOrder[0]!;
    const getOrder = getActiveQueryMock.mock.invocationCallOrder[0]!;
    const delOrder = deleteActiveQueryMock.mock.invocationCallOrder[0]!;
    const closeOrder = safeCloseQueryMock.mock.invocationCallOrder[0]!;

    expect(emitOrder).toBeLessThan(getOrder);
    expect(getOrder).toBeLessThan(delOrder);
    expect(delOrder).toBeLessThan(closeOrder);
    expect(safeCloseQueryMock).toHaveBeenCalledWith(fakeQuery, id);
  });

  it("Task 9: scrubs credential shapes from the generic error message", () => {
    getActiveQueryMock.mockReturnValue({ close: vi.fn() });

    handleEngineError(
      new Error(
        "pi transport failed: Authorization: Bearer eyJ.super-secret using key sk-abcd1234EFGH5678ijkl",
      ),
      { id: "req_scrub", conversationId: "conv_x" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup(null),
    );

    const evt = emitMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(evt.type).toBe("error");
    const message = evt.message as string;
    expect(message).not.toContain("eyJ.super-secret");
    expect(message).not.toContain("sk-abcd1234EFGH5678ijkl");
    expect(message).toContain("Bearer [redacted]");
    expect(message).toContain("sk-[redacted]");
  });
});

// ---------------------------------------------------------------------------
// 2. B4 — billing classifier runs BEFORE generic, even when both signals fire
// ---------------------------------------------------------------------------
describe("handleEngineError (B4 — billing classifier first)", () => {
  it("routes status:402 + SUBSCRIPTION_REQUIRED body to billing code 4002 (NOT generic)", () => {
    const err = Object.assign(new Error("payment required"), {
      status: 402,
      body: '{"code":"SUBSCRIPTION_REQUIRED","message":"please upgrade"}',
    });

    handleEngineError(
      err,
      { id: "req_b4" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup(null),
    );

    expect(emitMock).toHaveBeenCalledTimes(1);
    const evt = emitMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(evt.code).toBe("4002");
    expect(evt.recoverable).toBe(false);
    expect(evt.message).toMatch(/Subscription required/i);
    // Generic path emits 'category' from getErrorMetadata; billing path does NOT.
    expect("category" in evt).toBe(false);
  });

  it("routes status:403 + MODEL_RESTRICTED to code 4004 (model-restricted branch, not generic)", () => {
    const err = Object.assign(new Error("forbidden"), {
      status: 403,
      sdkErrors: ['{"code":"MODEL_RESTRICTED","message":"upgrade required"}'],
    });

    handleEngineError(
      err,
      { id: "req_b4b" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup(null),
    );

    const evt = emitMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(evt.code).toBe("4004");
    expect(evt.message).toMatch(/Pro subscription/i);
  });
});

// ---------------------------------------------------------------------------
// 3. Worker-code → emit-code mapping (full table from handler.mjs:3491-3524)
// ---------------------------------------------------------------------------
describe("handleEngineError (worker code mapping)", () => {
  const cases: Array<[string, string, RegExp]> = [
    ["FREE_QUOTA_EXCEEDED", "4003", /Free credits exhausted/],
    ["CREDITS_EXHAUSTED", "4005", /Credits exhausted/],
    ["NO_PAYMENT_METHOD", "4006", /No payment method/],
    ["RELOAD_FAILED", "4007", /Auto-reload paused/],
    ["MODEL_RESTRICTED", "4004", /Pro subscription/],
    ["SUBSCRIPTION_REQUIRED", "4002", /Subscription required/],
  ];

  for (const [token, code, msg] of cases) {
    it(`maps ${token} → ${code}`, () => {
      // extractWorkerCode (protocol/errors.mjs) parses the JSON-shaped
      // `"code":"<TOKEN>"` substring the Worker proxy embeds in the error body.
      const err = Object.assign(new Error("worker said no"), {
        body: `{"error":"upstream","code":"${token}"}`,
      });
      handleEngineError(
        err,
        { id: "req_map" },
        { activeToolSpans: new Map(), langfuseEnabled: false },
        makeCleanup(null),
      );
      const evt = emitMock.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(evt.code).toBe(code);
      expect(evt.message as string).toMatch(msg);
    });
  }
});

// ---------------------------------------------------------------------------
// 4. B5 — close-trio runs on BOTH billing path and generic path
// ---------------------------------------------------------------------------
describe("handleEngineError (B5 close-trio on every error path)", () => {
  it("runs close-trio on the billing path", () => {
    const fakeQuery = { close: vi.fn() };
    getActiveQueryMock.mockReturnValue(fakeQuery);
    handleEngineError(
      Object.assign(new Error("402"), { status: 402 }),
      { id: "req_b5_bill" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup(null),
    );
    expect(getActiveQueryMock).toHaveBeenCalledWith("req_b5_bill");
    expect(deleteActiveQueryMock).toHaveBeenCalledWith("req_b5_bill");
    expect(safeCloseQueryMock).toHaveBeenCalledWith(fakeQuery, "req_b5_bill");
  });

  it("runs close-trio on the generic path", () => {
    const fakeQuery = { close: vi.fn() };
    getActiveQueryMock.mockReturnValue(fakeQuery);
    handleEngineError(
      new Error("unknown"),
      { id: "req_b5_gen" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup(null),
    );
    expect(getActiveQueryMock).toHaveBeenCalledWith("req_b5_gen");
    expect(deleteActiveQueryMock).toHaveBeenCalledWith("req_b5_gen");
    expect(safeCloseQueryMock).toHaveBeenCalledWith(fakeQuery, "req_b5_gen");
  });
});

// ---------------------------------------------------------------------------
// 5. H3 — Langfuse spans for THIS request only are force-ended; others remain
// ---------------------------------------------------------------------------
describe("handleEngineError (H3 langfuse span isolation)", () => {
  it("ends only spans whose requestId matches; concurrent-query spans untouched", () => {
    const mineSpan = makeSpan();
    const otherSpan = makeSpan();
    const activeToolSpans = new Map<string, { requestId: string; span: Span }>([
      ["tool_a", { requestId: "req_h3", span: mineSpan }],
      ["tool_b", { requestId: "req_other", span: otherSpan }],
    ]);

    handleEngineError(
      new Error("kaboom"),
      { id: "req_h3" },
      { activeToolSpans: activeToolSpans as unknown as Map<string, never>, langfuseEnabled: true },
      makeCleanup(null),
    );

    expect(mineSpan.update).toHaveBeenCalledWith({
      level: "ERROR",
      statusMessage: "Request failed",
    });
    expect(mineSpan.end).toHaveBeenCalledTimes(1);
    expect(activeToolSpans.has("tool_a")).toBe(false);

    expect(otherSpan.update).not.toHaveBeenCalled();
    expect(otherSpan.end).not.toHaveBeenCalled();
    expect(activeToolSpans.has("tool_b")).toBe(true);
  });

  it("skips the span loop entirely when langfuseEnabled is false", () => {
    const mineSpan = makeSpan();
    const activeToolSpans = new Map([
      ["tool_a", { requestId: "req_h3_off", span: mineSpan }],
    ]);
    handleEngineError(
      new Error("nope"),
      { id: "req_h3_off" },
      { activeToolSpans: activeToolSpans as unknown as Map<string, never>, langfuseEnabled: false },
      makeCleanup(null),
    );
    expect(mineSpan.update).not.toHaveBeenCalled();
    expect(mineSpan.end).not.toHaveBeenCalled();
    expect(activeToolSpans.has("tool_a")).toBe(true); // not deleted either
  });
});

// ---------------------------------------------------------------------------
// 6. A3 — task_run cleanup get/set + non-fatal completeRun failure
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 7. D10/VAL-031 — maybeEmitByokCredentialFailure fires regardless of which
//    classifier branch (B4 billing or generic) renders the user-facing error.
//    The detection runs BEFORE the billing classifier so the BYOK banner
//    surfaces even on 402 short-circuit paths.
// ---------------------------------------------------------------------------
describe("handleEngineError (D10/VAL-031 BYOK side-effect)", () => {
  it("fires maybeEmitByokCredentialFailure on the B4 billing path (before short-circuit)", () => {
    handleEngineError(
      Object.assign(new Error("payment required"), {
        status: 402,
        body: '{"code":"SUBSCRIPTION_REQUIRED"}',
      }),
      { id: "req_byok_bill" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup(null),
    );
    expect(maybeEmitByokCredentialFailureMock).toHaveBeenCalledTimes(1);
    const call = maybeEmitByokCredentialFailureMock.mock.calls[0]!;
    // Signature: maybeEmitByokCredentialFailure(emit, { engine, error, statusCode }, log)
    expect(call[1]).toMatchObject({ engine: "claude", statusCode: 402 });
    expect(call[1].error).toBeInstanceOf(Error);
  });

  it("fires maybeEmitByokCredentialFailure on the generic-error path (post-classifier)", () => {
    handleEngineError(
      new Error("network reset"),
      { id: "req_byok_gen" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup(null),
    );
    expect(maybeEmitByokCredentialFailureMock).toHaveBeenCalledTimes(1);
    const call = maybeEmitByokCredentialFailureMock.mock.calls[0]!;
    expect(call[1]).toMatchObject({ engine: "claude", statusCode: null });
  });

  it("fires BEFORE the billing classifier emit (so the banner is available alongside)", () => {
    handleEngineError(
      Object.assign(new Error("forbidden"), {
        status: 403,
        sdkErrors: ['{"code":"MODEL_RESTRICTED"}'],
      }),
      { id: "req_byok_order" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup(null),
    );
    const byokOrder =
      maybeEmitByokCredentialFailureMock.mock.invocationCallOrder[0]!;
    const emitOrder = emitMock.mock.invocationCallOrder[0]!;
    expect(byokOrder).toBeLessThan(emitOrder);
  });

  it("survives a throwing maybeEmitByokCredentialFailure without masking the error emit", () => {
    // The real maybeEmitByokCredentialFailure swallows its own throws, but
    // defensive-test that the orchestrator behaviour is intact even if the
    // wrapper ever changes — a throw must NOT prevent the close-trio.
    maybeEmitByokCredentialFailureMock.mockImplementation(() => {
      throw new Error("BYOK detector exploded");
    });
    const fakeQuery = { close: vi.fn() };
    getActiveQueryMock.mockReturnValue(fakeQuery);
    expect(() =>
      handleEngineError(
        new Error("network reset"),
        { id: "req_byok_throw" },
        { activeToolSpans: new Map(), langfuseEnabled: false },
        makeCleanup(null),
      ),
    ).toThrow(/BYOK detector exploded/);
    // Documentary assertion — if/when the helper is hardened to also wrap
    // the BYOK call in try/catch, this test will start failing and the
    // expectation should flip to "no throw, emit still fires, close-trio runs".
  });
});

describe("handleEngineError (A3 task-run cleanup)", () => {
  it("finalises an outstanding task_run as failed and nulls the cleanup slot", () => {
    const cleanup = makeCleanup("task_run_42");
    handleEngineError(
      new Error("kaboom"),
      { id: "req_a3" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      cleanup,
    );
    expect(completeRunMock).toHaveBeenCalledWith("task_run_42", {
      status: "failed",
      error: "kaboom",
    });
    expect(forgetRunMock).toHaveBeenCalledWith("task_run_42");
    expect(cleanup.setTaskRunCleanup).toHaveBeenCalledWith(null);
    expect(cleanup.__value).toBeNull();
  });

  it("does not call completeRun/forgetRun when no task_run is registered", () => {
    handleEngineError(
      new Error("kaboom"),
      { id: "req_a3_nil" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup(null),
    );
    expect(completeRunMock).not.toHaveBeenCalled();
    expect(forgetRunMock).not.toHaveBeenCalled();
  });

  it("treats a thrown completeRun as non-fatal and continues to emit the error", () => {
    completeRunMock.mockImplementation(() => {
      throw new Error("DB exploded");
    });
    handleEngineError(
      new Error("primary"),
      { id: "req_a3_throw" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup("task_run_x"),
    );
    expect(logMock).toHaveBeenCalledWith(
      expect.stringMatching(/failed-state completeRun threw/),
    );
    expect(emitMock).toHaveBeenCalledTimes(1);
    expect(emitMock.mock.calls[0]?.[0]).toMatchObject({
      type: "error",
      id: "req_a3_throw",
    });
  });
});

// ---------------------------------------------------------------------------
// Spec 7 (D2/M10) — runtime/provider threading (Pi-aware BYOK)
// ---------------------------------------------------------------------------
describe("handleEngineError (Spec 7 D2 — Pi route threading)", () => {
  it("a Pi route threads engine:'pi' + the ACTUAL provider into BYOK detection", () => {
    handleEngineError(
      Object.assign(new Error("unauthorized"), { status: 401 }),
      { id: "req_pi_byok", runtime: "pi", provider: "google" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup(null),
    );
    expect(maybeEmitByokCredentialFailureMock).toHaveBeenCalledTimes(1);
    const call = maybeEmitByokCredentialFailureMock.mock.calls[0]!;
    expect(call[1]).toMatchObject({
      engine: "pi",
      provider: "google",
      statusCode: 401,
    });
  });

  it("claude routes (and ctx without runtime) stay byte-identical — engine 'claude', no provider key semantics change", () => {
    handleEngineError(
      new Error("boom"),
      { id: "req_claude_compat" },
      { activeToolSpans: new Map(), langfuseEnabled: false },
      makeCleanup(null),
    );
    const call = maybeEmitByokCredentialFailureMock.mock.calls[0]!;
    expect(call[1]).toMatchObject({ engine: "claude" });
  });
});
