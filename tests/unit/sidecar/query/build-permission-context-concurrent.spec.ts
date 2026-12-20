/**
 * T3 — concurrent-query isolation for buildPermissionContext.
 *
 * Mitigates the "two concurrent chats race on a shared canUseTool wrapper"
 * class of bug. This spec is the net-new concurrent coverage promised by
 * IMPL_PLAN_v2 TASK-101 step 3 (premortem-amended).
 *
 * PT-5 clarification from .process/PREMORTEM_v2.md:
 *   - Test (a) distinct boundCanUseTool wrappers IS covered by the existing
 *     `build-permission-context.spec.ts:90-99` ("two calls produce
 *     distinct..."). We replicate it here with N=10 Promise.all for
 *     self-contained readability + to stress the factory under concurrency.
 *   - Tests (b) and (c) are net-new — they cover internalServers Set
 *     cross-leak under Promise.all and throw-isolation under concurrent
 *     await respectively.
 *
 * Load-bearing invariants:
 *   C1 — createCanUseTool is a FACTORY. Each invocation returns its own
 *        closure. Concurrent calls MUST produce pairwise-distinct wrappers.
 *   C3 — internalServers is forwarded by reference. Each query's Set is
 *        passed in by the orchestrator (buildNeutralMcpCatalog populates it);
 *        two queries with two different Sets must NOT see each other's
 *        membership.
 *   Throw isolation — boundCanUseTool's try/finally ensures one query's
 *        rejection does not poison sibling queries' registry state.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const logMock = vi.fn();
// Each createCanUseTool call returns a brand-new function so two queries
// always get distinct wrappers — this is the contract C1 enforces in
// production (canUseTool.mjs's `createCanUseTool` is a factory that closes
// over its arg context). We assert the contract holds end-to-end through
// buildPermissionContext.
const createdCanUseTools: Array<{
  fn: (...a: unknown[]) => Promise<unknown>;
  capturedInternalServers: Set<string>;
}> = [];
const createCanUseToolMock = vi.fn((args: { internalServers: Set<string> }) => {
  // Default: allow everything. Individual tests override before invoking.
  const inner = vi.fn(async () => ({ behavior: "allow" }));
  createdCanUseTools.push({
    fn: inner as unknown as (...a: unknown[]) => Promise<unknown>,
    capturedInternalServers: args.internalServers,
  });
  return inner;
});
const createBypassCanUseToolMock = vi.fn(
  (inner: (...a: unknown[]) => unknown) => {
    return async (...a: unknown[]) => inner(...a);
  },
);

vi.mock("../../../../src-tauri/sidecar/protocol/emit.mjs", () => ({
  emit: vi.fn(),
  log: (...a: unknown[]) => logMock(...a),
}));
vi.mock("../../../../src-tauri/sidecar/permissions/canUseTool.mjs", () => ({
  createCanUseTool: (...a: unknown[]) =>
    createCanUseToolMock(...(a as [{ internalServers: Set<string> }])),
}));
vi.mock("../../../../src-tauri/sidecar/permissions/run-policy-context.mjs", () => ({
  assertTrustedRunPolicyContext: (context: unknown) => context,
}));
vi.mock("../../../../src-tauri/sidecar/query/handler.mjs", () => ({
  createBypassCanUseTool: (...a: unknown[]) =>
    createBypassCanUseToolMock(
      ...(a as [(...x: unknown[]) => unknown]),
    ),
}));

import { buildPermissionContext } from "../../../../src-tauri/sidecar/query/build-permission-context.mjs";

interface MutableRegistryEntry {
  state?: string;
}
interface MockRegistry {
  entries: Map<string, MutableRegistryEntry>;
  get: (id: string) => MutableRegistryEntry | null;
  updateState: (id: string, state: string) => void;
}
function makeRegistry(): MockRegistry {
  const entries = new Map<string, MutableRegistryEntry>();
  return {
    entries,
    get: (id: string) => entries.get(id) || null,
    updateState: (id: string, state: string) => {
      const existing = entries.get(id);
      if (existing) existing.state = state;
      else entries.set(id, { state });
    },
  };
}

function makeCtx(
  i: number,
  registry: MockRegistry,
): Parameters<typeof buildPermissionContext>[0] {
  registry.entries.set(`sess_${i}`, { state: "running" });
  return {
    id: `req_${i}`,
    conversationId: `conv_${i}`,
    effectiveCwd: `/work_${i}`,
    timeoutTier: "standard",
    activeSessionsRegistry:
      registry as unknown as Parameters<
        typeof buildPermissionContext
      >[0]["activeSessionsRegistry"],
    registrySessionId: `sess_${i}`,
    runPolicyContext: {
      accessMode: "sandboxed",
      projectPath: `/work_${i}`,
      containmentRoot: `/work_${i}`,
      executionCwd: `/work_${i}`,
      activeRules: [],
      userAvailable: true,
    },
  };
}

let savedEnv: NodeJS.ProcessEnv;
beforeEach(() => {
  savedEnv = { ...process.env };
  logMock.mockReset();
  createCanUseToolMock.mockClear();
  createBypassCanUseToolMock.mockClear();
  createdCanUseTools.length = 0;
});
afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
});

// ---------------------------------------------------------------------------
// (a) Distinct wrappers under Promise.all of N=10
// ---------------------------------------------------------------------------
describe("T3 (a) — Promise.all of N=10 produces pairwise-distinct wrappers", () => {
  it("10 concurrent buildPermissionContext calls produce 10 distinct boundCanUseTool identities", async () => {
    const registry = makeRegistry();
    const N = 10;
    const results = await Promise.all(
      Array.from({ length: N }, (_, i) =>
        Promise.resolve(
          buildPermissionContext(makeCtx(i, registry), {
            internalServers: new Set(["orion", "canvas"]),
          }),
        ),
      ),
    );
    const bound = new Set(results.map((r) => r.boundCanUseTool));
    expect(bound.size).toBe(N);
    expect(results.every((result) => !("bypassCanUseTool" in result))).toBe(true);
    // createCanUseTool factory called exactly N times — no caching.
    expect(createCanUseToolMock).toHaveBeenCalledTimes(N);
  });
});

// ---------------------------------------------------------------------------
// (b) No internalServers Set cross-leak between concurrent queries
// ---------------------------------------------------------------------------
describe("T3 (b) — internalServers Sets are independent across concurrent queries", () => {
  it("mutating query A's internalServers does NOT affect query B's Set", () => {
    const registry = makeRegistry();
    const setA = new Set(["orion", "canvas"]);
    const setB = new Set(["orion", "canvas"]);
    buildPermissionContext(makeCtx(0, registry), { internalServers: setA });
    buildPermissionContext(makeCtx(1, registry), { internalServers: setB });

    // After construction, mutate setA only.
    setA.add("plugin-only-in-A");

    // setB is unchanged.
    expect(setB.has("plugin-only-in-A")).toBe(false);
    expect(setB.size).toBe(2);

    // Each createCanUseTool received its OWN Set instance (not a shared
    // module-scoped reference). This is C3 in the live module.
    expect(createdCanUseTools[0]?.capturedInternalServers).toBe(setA);
    expect(createdCanUseTools[1]?.capturedInternalServers).toBe(setB);
    expect(
      createdCanUseTools[0]?.capturedInternalServers,
    ).not.toBe(createdCanUseTools[1]?.capturedInternalServers);
  });

  it("Promise.all of two concurrent queries with disjoint Sets does not contaminate either", async () => {
    const registry = makeRegistry();
    const setA = new Set(["orion", "canvas", "orion-tools"]);
    const setB = new Set(["orion", "canvas"]);
    const [a, b] = await Promise.all([
      Promise.resolve(
        buildPermissionContext(makeCtx(0, registry), {
          internalServers: setA,
        }),
      ),
      Promise.resolve(
        buildPermissionContext(makeCtx(1, registry), {
          internalServers: setB,
        }),
      ),
    ]);
    expect(a.boundCanUseTool).not.toBe(b.boundCanUseTool);
    expect(createdCanUseTools[0]?.capturedInternalServers.has("orion-tools"))
      .toBe(true);
    expect(createdCanUseTools[1]?.capturedInternalServers.has("orion-tools"))
      .toBe(false);
  });
});

// ---------------------------------------------------------------------------
// (c) Concurrent isolation under canUseTool throw
// ---------------------------------------------------------------------------
describe("T3 (c) — concurrent isolation when one query's canUseTool throws", () => {
  it("a throw from query A's wrapper does NOT poison query B's registry state", async () => {
    const registry = makeRegistry();
    // First createCanUseTool call → throw; second → allow.
    createCanUseToolMock.mockReset();
    createCanUseToolMock
      .mockImplementationOnce(() => {
        const fn = vi.fn(async () => {
          throw new Error("query A inner canUseTool exploded");
        });
        createdCanUseTools.push({
          fn: fn as unknown as (...a: unknown[]) => Promise<unknown>,
          capturedInternalServers: new Set(),
        });
        return fn;
      })
      .mockImplementationOnce(() => {
        const fn = vi.fn(async () => ({ behavior: "allow" }));
        createdCanUseTools.push({
          fn: fn as unknown as (...a: unknown[]) => Promise<unknown>,
          capturedInternalServers: new Set(),
        });
        return fn;
      });

    const a = buildPermissionContext(makeCtx(0, registry), {
      internalServers: new Set(),
    });
    const b = buildPermissionContext(makeCtx(1, registry), {
      internalServers: new Set(),
    });

    const results = await Promise.allSettled([
      a.boundCanUseTool("Bash", { command: "ls" }),
      b.boundCanUseTool("Bash", { command: "ls" }),
    ]);

    expect(results[0]?.status).toBe("rejected");
    expect(results[1]?.status).toBe("fulfilled");

    // Both registry entries reverted to their prior state ('running').
    // C2 try/finally enforces this — even on rejection, prevState is
    // restored. Query A's failure did NOT bleed into query B's entry.
    expect(registry.entries.get("sess_0")?.state).toBe("running");
    expect(registry.entries.get("sess_1")?.state).toBe("running");
  });

  it("two concurrent rejections each restore their OWN registry state independently", async () => {
    const registry = makeRegistry();
    createCanUseToolMock.mockReset();
    createCanUseToolMock.mockImplementation(() => {
      const fn = vi.fn(async () => {
        throw new Error("both throw");
      });
      createdCanUseTools.push({
        fn: fn as unknown as (...a: unknown[]) => Promise<unknown>,
        capturedInternalServers: new Set(),
      });
      return fn;
    });

    const a = buildPermissionContext(makeCtx(0, registry), {
      internalServers: new Set(),
    });
    const b = buildPermissionContext(makeCtx(1, registry), {
      internalServers: new Set(),
    });
    const results = await Promise.allSettled([
      a.boundCanUseTool("Bash", { command: "ls" }),
      b.boundCanUseTool("Bash", { command: "ls" }),
    ]);
    expect(results[0]?.status).toBe("rejected");
    expect(results[1]?.status).toBe("rejected");
    // Both reverted to prior state independently.
    expect(registry.entries.get("sess_0")?.state).toBe("running");
    expect(registry.entries.get("sess_1")?.state).toBe("running");
  });
});
