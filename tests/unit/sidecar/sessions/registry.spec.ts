/**
 * Unit tests — sessions/registry.mjs (IMPL-005)
 *
 * Coverage:
 *   - feature flag on path:  CRUD + state transitions + filter shapes
 *   - feature flag off path: every method is a no-op shim returning a benign value
 *   - singleton getRegistry(): rebuilds when flag flips (with reset helper)
 *   - PLAN §3.2 risk mitigation: updateState('idle') clears currentTool +
 *     bumps messageCount (covers "complete may fire before toolComplete")
 *   - returned entries are clones (mutation isolation)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// ---------------------------------------------------------------------------
// Module-under-test: dynamic import after vi.stubEnv calls so the flag is
// observed at construction time. We re-import per-block via the singleton
// reset helper.
// ---------------------------------------------------------------------------
const REGISTRY_PATH = "../../../../src-tauri/sidecar/sessions/registry.mjs";

// Snapshot the original env so we can restore it after each test. vi.stubEnv
// + vi.unstubAllEnvs handles most cases, but we also want a hard reset of
// the module-level singleton between tests.
type RegistryModule =
  typeof import("../../../../src-tauri/sidecar/sessions/registry.mjs");

async function loadRegistryModuleEnabled(): Promise<RegistryModule> {
  vi.stubEnv("ORION_ACTIVE_SESSIONS_REGISTRY", "1");
  const mod = (await import(REGISTRY_PATH)) as RegistryModule;
  // Reset singleton so any prior load (in another test) doesn't leak.
  mod.__resetRegistryForTests();
  return mod;
}

async function loadRegistryModuleDisabled(): Promise<RegistryModule> {
  vi.stubEnv("ORION_ACTIVE_SESSIONS_REGISTRY", "0");
  const mod = (await import(REGISTRY_PATH)) as RegistryModule;
  mod.__resetRegistryForTests();
  return mod;
}

// Standard fixture entry — referenced from many tests.
function fixtureEntry(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: "sess-1",
    conversationId: "conv-1",
    agentId: "orion",
    projectId: "proj-1",
    state: "running",
    startedAt: 1_700_000_000_000,
    lastMessageAt: 1_700_000_000_000,
    currentTool: null,
    messageCount: 0,
    spawnDepth: 0,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

// ===========================================================================
// isRegistryEnabled
// ===========================================================================

describe("isRegistryEnabled", () => {
  it("returns true when ORION_ACTIVE_SESSIONS_REGISTRY=1", async () => {
    const mod = await loadRegistryModuleEnabled();
    expect(mod.isRegistryEnabled()).toBe(true);
  });

  it("returns false when env var is unset", async () => {
    vi.stubEnv("ORION_ACTIVE_SESSIONS_REGISTRY", "");
    const mod = (await import(REGISTRY_PATH)) as RegistryModule;
    expect(mod.isRegistryEnabled()).toBe(false);
  });

  it("returns false when env var is anything other than '1'", async () => {
    vi.stubEnv("ORION_ACTIVE_SESSIONS_REGISTRY", "true");
    const mod = (await import(REGISTRY_PATH)) as RegistryModule;
    expect(mod.isRegistryEnabled()).toBe(false);
  });
});

// ===========================================================================
// Feature flag OFF — every method is a no-op shim
// ===========================================================================

describe("createRegistry — flag off (no-op shim)", () => {
  it("upsert returns null and does not store the entry", async () => {
    const mod = await loadRegistryModuleDisabled();
    const r = mod.createRegistry();
    const result = r.upsert(fixtureEntry());
    expect(result).toBeNull();
    expect(r.get("sess-1")).toBeNull();
    expect(r.size()).toBe(0);
  });

  it("updateState returns null", async () => {
    const mod = await loadRegistryModuleDisabled();
    const r = mod.createRegistry();
    expect(r.updateState("sess-1", "idle")).toBeNull();
  });

  it("setTool returns null", async () => {
    const mod = await loadRegistryModuleDisabled();
    const r = mod.createRegistry();
    expect(r.setTool("sess-1", "Bash")).toBeNull();
  });

  it("clearTool returns null", async () => {
    const mod = await loadRegistryModuleDisabled();
    const r = mod.createRegistry();
    expect(r.clearTool("sess-1")).toBeNull();
  });

  it("get returns null", async () => {
    const mod = await loadRegistryModuleDisabled();
    const r = mod.createRegistry();
    expect(r.get("sess-1")).toBeNull();
  });

  it("list returns an empty array", async () => {
    const mod = await loadRegistryModuleDisabled();
    const r = mod.createRegistry();
    expect(r.list()).toEqual([]);
    expect(r.list({ state: "running" })).toEqual([]);
  });

  it("remove returns false", async () => {
    const mod = await loadRegistryModuleDisabled();
    const r = mod.createRegistry();
    expect(r.remove("sess-1")).toBe(false);
  });

  it("size and clear are safe no-ops", async () => {
    const mod = await loadRegistryModuleDisabled();
    const r = mod.createRegistry();
    expect(r.size()).toBe(0);
    expect(() => r.clear()).not.toThrow();
  });

  it("getRegistry returns a no-op shim too", async () => {
    const mod = await loadRegistryModuleDisabled();
    const r = mod.getRegistry();
    expect(r.upsert(fixtureEntry())).toBeNull();
    expect(r.get("sess-1")).toBeNull();
  });
});

// ===========================================================================
// upsert
// ===========================================================================

describe("upsert", () => {
  it("creates a new entry with all fields normalized", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    const entry = r.upsert(fixtureEntry());

    expect(entry).toMatchObject({
      sessionId: "sess-1",
      conversationId: "conv-1",
      agentId: "orion",
      projectId: "proj-1",
      state: "running",
      currentTool: null,
      messageCount: 0,
      spawnDepth: 0,
    });
    expect(typeof entry?.startedAt).toBe("number");
    expect(typeof entry?.lastMessageAt).toBe("number");
    expect(r.size()).toBe(1);
  });

  it("defaults projectId to null, currentTool to null, spawnDepth to 0", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    const entry = r.upsert({
      sessionId: "sess-2",
      conversationId: "conv-2",
      agentId: "orion",
      state: "running",
    });
    expect(entry?.projectId).toBeNull();
    expect(entry?.currentTool).toBeNull();
    expect(entry?.spawnDepth).toBe(0);
    expect(entry?.messageCount).toBe(0);
  });

  it("merges partial updates without clobbering existing fields", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ messageCount: 5, currentTool: "Bash" }));
    // Partial update — only state changes; messageCount + currentTool preserved.
    const updated = r.upsert({
      sessionId: "sess-1",
      state: "blocked",
    } as never);
    expect(updated?.state).toBe("blocked");
    expect(updated?.messageCount).toBe(5);
    expect(updated?.currentTool).toBe("Bash");
  });

  it("throws on missing sessionId", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    expect(() =>
      r.upsert({
        conversationId: "c",
        agentId: "orion",
        state: "running",
      } as never),
    ).toThrow(/sessionId is required/);
  });

  it("throws on invalid state", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    expect(() => r.upsert(fixtureEntry({ state: "frobnicating" }))).toThrow(
      /state must be one of/,
    );
  });

  it("returns a clone — mutating the return value does not change registry", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    const entry = r.upsert(fixtureEntry());
    if (entry) entry.state = "completed";
    expect(r.get("sess-1")?.state).toBe("running");
  });
});

// ===========================================================================
// updateState
// ===========================================================================

describe("updateState", () => {
  it("transitions running → idle and clears currentTool", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ currentTool: "Bash" }));
    const updated = r.updateState("sess-1", "idle");
    expect(updated?.state).toBe("idle");
    // PLAN §3.2 risk: 'idle' clears currentTool defensively in case
    // toolComplete was missed.
    expect(updated?.currentTool).toBeNull();
  });

  it("bumps messageCount on idle (assistant turn finished)", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ messageCount: 3 }));
    const updated = r.updateState("sess-1", "idle");
    expect(updated?.messageCount).toBe(4);
  });

  it("does NOT bump messageCount on blocked", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ messageCount: 3 }));
    const updated = r.updateState("sess-1", "blocked");
    expect(updated?.messageCount).toBe(3);
  });

  it("transitions running → blocked without clearing currentTool", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ currentTool: "Bash" }));
    const updated = r.updateState("sess-1", "blocked");
    expect(updated?.state).toBe("blocked");
    expect(updated?.currentTool).toBe("Bash");
  });

  it("completed also clears currentTool", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ currentTool: "Read" }));
    const updated = r.updateState("sess-1", "completed");
    expect(updated?.state).toBe("completed");
    expect(updated?.currentTool).toBeNull();
  });

  it("returns null when sessionId does not exist", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    expect(r.updateState("missing", "idle")).toBeNull();
  });

  it("throws on invalid state", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry());
    expect(() => r.updateState("sess-1", "exploded")).toThrow(
      /state must be one of/,
    );
  });

  it("bumps lastMessageAt on every transition", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ lastMessageAt: 1 }));
    const updated = r.updateState("sess-1", "idle");
    expect(updated?.lastMessageAt).toBeGreaterThan(1);
  });
});

// ===========================================================================
// setTool / clearTool
// ===========================================================================

describe("setTool", () => {
  it("sets currentTool and bumps lastMessageAt", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ lastMessageAt: 1 }));
    const updated = r.setTool("sess-1", "Bash");
    expect(updated?.currentTool).toBe("Bash");
    expect(updated?.lastMessageAt).toBeGreaterThan(1);
  });

  it("does not change state (running stays running)", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry());
    const updated = r.setTool("sess-1", "Bash");
    expect(updated?.state).toBe("running");
  });

  it("returns null when sessionId does not exist", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    expect(r.setTool("missing", "Bash")).toBeNull();
  });

  it("throws on empty toolName", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry());
    expect(() => r.setTool("sess-1", "")).toThrow(/non-empty string/);
  });
});

describe("clearTool", () => {
  it("clears currentTool back to null", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ currentTool: "Bash" }));
    const updated = r.clearTool("sess-1");
    expect(updated?.currentTool).toBeNull();
  });

  it("returns null when sessionId does not exist", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    expect(r.clearTool("missing")).toBeNull();
  });

  it("does not change state", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ currentTool: "Bash" }));
    const updated = r.clearTool("sess-1");
    expect(updated?.state).toBe("running");
  });
});

// ===========================================================================
// get
// ===========================================================================

describe("get", () => {
  it("returns null for missing sessionId", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    expect(r.get("missing")).toBeNull();
  });

  it("returns a clone — mutation does not leak into registry", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry());
    const got = r.get("sess-1");
    if (got) got.currentTool = "tampered";
    expect(r.get("sess-1")?.currentTool).toBeNull();
  });
});

// ===========================================================================
// list
// ===========================================================================

describe("list", () => {
  beforeEach(() => undefined);

  it("returns all entries when no filter is provided", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ sessionId: "a" }));
    r.upsert(fixtureEntry({ sessionId: "b" }));
    expect(r.list()).toHaveLength(2);
  });

  it("filters by state", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ sessionId: "a", state: "running" }));
    r.upsert(fixtureEntry({ sessionId: "b", state: "blocked" }));
    r.upsert(fixtureEntry({ sessionId: "c", state: "running" }));
    const running = r.list({ state: "running" });
    expect(running).toHaveLength(2);
    expect(running.map((e) => e.sessionId).sort()).toEqual(["a", "c"]);
  });

  it("filters by projectId (including null match)", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ sessionId: "a", projectId: "p1" }));
    r.upsert(fixtureEntry({ sessionId: "b", projectId: "p2" }));
    r.upsert(fixtureEntry({ sessionId: "c", projectId: null }));
    expect(r.list({ projectId: "p1" })).toHaveLength(1);
    expect(r.list({ projectId: null })).toHaveLength(1);
  });

  it("filters by agentId", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry({ sessionId: "a", agentId: "orion" }));
    r.upsert(fixtureEntry({ sessionId: "b", agentId: "email-drafter" }));
    expect(r.list({ agentId: "email-drafter" })).toHaveLength(1);
  });

  it("AND-combines filters", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(
      fixtureEntry({ sessionId: "a", agentId: "orion", state: "running" }),
    );
    r.upsert(
      fixtureEntry({ sessionId: "b", agentId: "orion", state: "blocked" }),
    );
    r.upsert(
      fixtureEntry({
        sessionId: "c",
        agentId: "email-drafter",
        state: "running",
      }),
    );
    const result = r.list({ agentId: "orion", state: "running" });
    expect(result).toHaveLength(1);
    expect(result[0].sessionId).toBe("a");
  });

  it("returned array contains clones (no mutation leak)", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry());
    const list = r.list();
    list[0].currentTool = "tampered";
    expect(r.get("sess-1")?.currentTool).toBeNull();
  });
});

// ===========================================================================
// remove
// ===========================================================================

describe("remove", () => {
  it("returns true when an entry was removed", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry());
    expect(r.remove("sess-1")).toBe(true);
    expect(r.get("sess-1")).toBeNull();
    expect(r.size()).toBe(0);
  });

  it("returns false when no entry existed", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    expect(r.remove("missing")).toBe(false);
  });
});

// ===========================================================================
// getRegistry singleton
// ===========================================================================

describe("getRegistry singleton", () => {
  it("returns the same instance across calls", async () => {
    const mod = await loadRegistryModuleEnabled();
    const a = mod.getRegistry();
    const b = mod.getRegistry();
    expect(a).toBe(b);
  });

  it("__resetRegistryForTests rebuilds with the current flag value", async () => {
    const mod = await loadRegistryModuleEnabled();
    const enabled = mod.getRegistry();
    enabled.upsert(fixtureEntry());
    expect(enabled.get("sess-1")).not.toBeNull();

    // Flip the flag and reset — next getRegistry() must return the no-op shim.
    vi.stubEnv("ORION_ACTIVE_SESSIONS_REGISTRY", "0");
    mod.__resetRegistryForTests();
    const disabled = mod.getRegistry();
    expect(disabled.upsert(fixtureEntry({ sessionId: "sess-2" }))).toBeNull();
    expect(disabled.get("sess-2")).toBeNull();
  });
});

// ===========================================================================
// Lifecycle integration scenario (event ordering simulation)
// ===========================================================================

describe("lifecycle integration — event ordering simulation", () => {
  it("simulates streamStart → toolStart → toolComplete → complete (happy path)", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    // streamStart
    r.upsert(fixtureEntry());
    expect(r.get("sess-1")?.state).toBe("running");
    // toolStart
    r.setTool("sess-1", "Bash");
    expect(r.get("sess-1")?.currentTool).toBe("Bash");
    // toolComplete
    r.clearTool("sess-1");
    expect(r.get("sess-1")?.currentTool).toBeNull();
    // complete
    const final = r.updateState("sess-1", "idle");
    expect(final?.state).toBe("idle");
    expect(final?.messageCount).toBe(1);
  });

  it("simulates complete-fires-before-toolComplete edge case (PLAN §3.2 risk)", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry());
    r.setTool("sess-1", "Bash");
    // complete fires before toolComplete — currentTool should still be cleared
    // by updateState('idle') as a defensive measure.
    const updated = r.updateState("sess-1", "idle");
    expect(updated?.currentTool).toBeNull();
  });

  it("simulates permissionRequest pause/resume (blocked → running)", async () => {
    const mod = await loadRegistryModuleEnabled();
    const r = mod.createRegistry();
    r.upsert(fixtureEntry());
    // permissionRequest
    let updated = r.updateState("sess-1", "blocked");
    expect(updated?.state).toBe("blocked");
    // user approves; back to running
    updated = r.updateState("sess-1", "running");
    expect(updated?.state).toBe("running");
    // messageCount must NOT have been bumped — only idle bumps.
    expect(updated?.messageCount).toBe(0);
  });
});

// ===========================================================================
// IMPL-007: sessionBroadcast emission semantics
// ===========================================================================
//
// Verify the emit-on-state-transition contract:
//   - upsert (new entry) → emit
//   - upsert (same state) → NO emit
//   - upsert (different state) → emit
//   - updateState (different state) → emit
//   - updateState (same state) → NO emit
//   - setTool / clearTool → NO emit (intra-state)
//   - remove (existing) → emit with state='completed'
//   - remove (no entry) → NO emit
//
// Uses the createRegistry({emit}) test seam so the spy never touches stdout.

describe("IMPL-007 sessionBroadcast emission", () => {
  function setupSpy(mod: RegistryModule) {
    const events: Array<{
      type: string;
      sessionId: string;
      conversationId: string;
      state: string;
      currentTool: string | null;
      at: number;
    }> = [];
    const emit = (e: any) => events.push(e);
    return { events, registry: mod.createRegistry({ emit }) };
  }

  it("emits sessionBroadcast on first upsert (new entry)", async () => {
    const mod = await loadRegistryModuleEnabled();
    const { events, registry } = setupSpy(mod);
    registry.upsert(fixtureEntry());
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("sessionBroadcast");
    expect(events[0].sessionId).toBe("sess-1");
    expect(events[0].conversationId).toBe("conv-1");
    expect(events[0].state).toBe("running");
    expect(events[0].currentTool).toBeNull();
    expect(typeof events[0].at).toBe("number");
  });

  it("does NOT emit on upsert that re-asserts the same state", async () => {
    const mod = await loadRegistryModuleEnabled();
    const { events, registry } = setupSpy(mod);
    registry.upsert(fixtureEntry()); // 1st emit
    registry.upsert(fixtureEntry()); // same state → no emit
    expect(events).toHaveLength(1);
  });

  it("emits on upsert that changes state", async () => {
    const mod = await loadRegistryModuleEnabled();
    const { events, registry } = setupSpy(mod);
    registry.upsert(fixtureEntry()); // running
    registry.upsert({ sessionId: "sess-1", state: "blocked" });
    expect(events).toHaveLength(2);
    expect(events[1].state).toBe("blocked");
  });

  it("emits on updateState when state actually changes", async () => {
    const mod = await loadRegistryModuleEnabled();
    const { events, registry } = setupSpy(mod);
    registry.upsert(fixtureEntry()); // emit running
    registry.updateState("sess-1", "blocked"); // emit blocked
    registry.updateState("sess-1", "running"); // emit running
    registry.updateState("sess-1", "idle"); // emit idle
    expect(events.map((e) => e.state)).toEqual([
      "running",
      "blocked",
      "running",
      "idle",
    ]);
  });

  it("does NOT emit on updateState that re-asserts the same state", async () => {
    const mod = await loadRegistryModuleEnabled();
    const { events, registry } = setupSpy(mod);
    registry.upsert(fixtureEntry()); // 1st emit (running)
    registry.updateState("sess-1", "running"); // same → no emit
    expect(events).toHaveLength(1);
  });

  it("does NOT emit on setTool (intra-state currentTool change)", async () => {
    const mod = await loadRegistryModuleEnabled();
    const { events, registry } = setupSpy(mod);
    registry.upsert(fixtureEntry()); // emit running
    registry.setTool("sess-1", "Bash"); // no emit
    registry.setTool("sess-1", "Read"); // no emit
    expect(events).toHaveLength(1);
  });

  it("does NOT emit on clearTool", async () => {
    const mod = await loadRegistryModuleEnabled();
    const { events, registry } = setupSpy(mod);
    registry.upsert(fixtureEntry()); // emit running
    registry.setTool("sess-1", "Bash");
    registry.clearTool("sess-1"); // no emit
    expect(events).toHaveLength(1);
  });

  it("emits state='completed' on remove of an existing entry", async () => {
    const mod = await loadRegistryModuleEnabled();
    const { events, registry } = setupSpy(mod);
    registry.upsert(fixtureEntry()); // emit running
    const removed = registry.remove("sess-1");
    expect(removed).toBe(true);
    expect(events).toHaveLength(2);
    expect(events[1].state).toBe("completed");
    expect(events[1].sessionId).toBe("sess-1");
    expect(events[1].currentTool).toBeNull();
  });

  it("does NOT emit on remove of a non-existent entry", async () => {
    const mod = await loadRegistryModuleEnabled();
    const { events, registry } = setupSpy(mod);
    const removed = registry.remove("ghost");
    expect(removed).toBe(false);
    expect(events).toHaveLength(0);
  });

  it("survives an emit that throws (registry must not crash)", async () => {
    const mod = await loadRegistryModuleEnabled();
    const throwingEmit = () => {
      throw new Error("EPIPE simulated");
    };
    const registry = mod.createRegistry({ emit: throwingEmit });
    // Must not throw — the registry catches and continues.
    expect(() => registry.upsert(fixtureEntry())).not.toThrow();
    expect(registry.get("sess-1")?.state).toBe("running");
  });
});

// ===========================================================================
// IMPL-009: countActiveChildren + countRecentSpawns (cap support)
// ===========================================================================
//
// These two helpers back the spawn_session tool's breadth + rate caps.
// Both work over the registry's existing entries — countActiveChildren
// filters by parentSessionId + non-completed state, countRecentSpawns
// filters by parentSessionId + startedAt within window.

describe("IMPL-009 countActiveChildren", () => {
  function makeRegistryWithSilentEmit(mod: RegistryModule) {
    return mod.createRegistry({ emit: () => {} });
  }

  it("returns 0 when there are no entries", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    expect(registry.countActiveChildren("parent-1")).toBe(0);
  });

  it("returns 0 when no entries match the parentSessionId", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    registry.upsert(
      fixtureEntry({ sessionId: "child-1", parentSessionId: "other-parent" }),
    );
    expect(registry.countActiveChildren("parent-1")).toBe(0);
  });

  it("counts children whose parentSessionId matches and state is running", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    registry.upsert(
      fixtureEntry({
        sessionId: "child-1",
        parentSessionId: "parent-1",
        state: "running",
      }),
    );
    registry.upsert(
      fixtureEntry({
        sessionId: "child-2",
        parentSessionId: "parent-1",
        state: "running",
      }),
    );
    expect(registry.countActiveChildren("parent-1")).toBe(2);
  });

  it("counts idle and blocked children but excludes completed", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    registry.upsert(
      fixtureEntry({
        sessionId: "c-running",
        parentSessionId: "parent-1",
        state: "running",
      }),
    );
    registry.upsert(
      fixtureEntry({
        sessionId: "c-idle",
        parentSessionId: "parent-1",
        state: "idle",
      }),
    );
    registry.upsert(
      fixtureEntry({
        sessionId: "c-blocked",
        parentSessionId: "parent-1",
        state: "blocked",
      }),
    );
    registry.upsert(
      fixtureEntry({
        sessionId: "c-completed",
        parentSessionId: "parent-1",
        state: "completed",
      }),
    );
    // running + idle + blocked = 3; completed excluded
    expect(registry.countActiveChildren("parent-1")).toBe(3);
  });

  it("does NOT count entries belonging to a different parent", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    registry.upsert(
      fixtureEntry({
        sessionId: "mine",
        parentSessionId: "parent-1",
        state: "running",
      }),
    );
    registry.upsert(
      fixtureEntry({
        sessionId: "yours",
        parentSessionId: "parent-2",
        state: "running",
      }),
    );
    expect(registry.countActiveChildren("parent-1")).toBe(1);
    expect(registry.countActiveChildren("parent-2")).toBe(1);
  });

  it("does NOT count top-level entries (parentSessionId=null)", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    // Top-level session — no parent
    registry.upsert(fixtureEntry({ sessionId: "top", parentSessionId: null }));
    expect(registry.countActiveChildren("top")).toBe(0);
  });

  it("returns 0 for empty/invalid parentId", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    registry.upsert(
      fixtureEntry({ sessionId: "child", parentSessionId: "parent-1" }),
    );
    expect(registry.countActiveChildren("")).toBe(0);
    expect(registry.countActiveChildren(null)).toBe(0);
    expect(registry.countActiveChildren(undefined)).toBe(0);
  });

  it("flag-off no-op shim returns 0", async () => {
    const mod = await loadRegistryModuleDisabled();
    const registry = mod.createRegistry();
    expect(registry.countActiveChildren("parent-1")).toBe(0);
  });
});

describe("IMPL-009 countRecentSpawns", () => {
  function makeRegistryWithSilentEmit(mod: RegistryModule) {
    return mod.createRegistry({ emit: () => {} });
  }

  it("returns 0 when there are no entries", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    expect(registry.countRecentSpawns("parent-1", 60_000)).toBe(0);
  });

  it("counts entries with parentSessionId match AND startedAt within window", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    const now = Date.now();
    registry.upsert(
      fixtureEntry({
        sessionId: "fresh-1",
        parentSessionId: "parent-1",
        startedAt: now - 1_000, // 1s ago
      }),
    );
    registry.upsert(
      fixtureEntry({
        sessionId: "fresh-2",
        parentSessionId: "parent-1",
        startedAt: now - 30_000, // 30s ago
      }),
    );
    expect(registry.countRecentSpawns("parent-1", 60_000)).toBe(2);
  });

  it("excludes entries older than the window", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    const now = Date.now();
    registry.upsert(
      fixtureEntry({
        sessionId: "fresh",
        parentSessionId: "parent-1",
        startedAt: now - 30_000, // 30s ago — within
      }),
    );
    registry.upsert(
      fixtureEntry({
        sessionId: "stale",
        parentSessionId: "parent-1",
        startedAt: now - 120_000, // 2 min ago — outside 60s window
      }),
    );
    expect(registry.countRecentSpawns("parent-1", 60_000)).toBe(1);
  });

  it("excludes entries belonging to a different parent", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    const now = Date.now();
    registry.upsert(
      fixtureEntry({
        sessionId: "mine",
        parentSessionId: "parent-1",
        startedAt: now,
      }),
    );
    registry.upsert(
      fixtureEntry({
        sessionId: "yours",
        parentSessionId: "parent-2",
        startedAt: now,
      }),
    );
    expect(registry.countRecentSpawns("parent-1", 60_000)).toBe(1);
  });

  it("counts entries regardless of state (rate is about spawn frequency)", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    const now = Date.now();
    // Even completed children count toward rate — they were spawned recently.
    registry.upsert(
      fixtureEntry({
        sessionId: "done",
        parentSessionId: "parent-1",
        state: "completed",
        startedAt: now - 5_000,
      }),
    );
    registry.upsert(
      fixtureEntry({
        sessionId: "running",
        parentSessionId: "parent-1",
        state: "running",
        startedAt: now - 10_000,
      }),
    );
    expect(registry.countRecentSpawns("parent-1", 60_000)).toBe(2);
  });

  it("returns 0 for empty/invalid parentId", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    registry.upsert(
      fixtureEntry({ sessionId: "child", parentSessionId: "parent-1" }),
    );
    expect(registry.countRecentSpawns("", 60_000)).toBe(0);
    expect(registry.countRecentSpawns(null, 60_000)).toBe(0);
  });

  it("returns 0 for non-positive sinceMs", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = makeRegistryWithSilentEmit(mod);
    registry.upsert(
      fixtureEntry({ sessionId: "child", parentSessionId: "parent-1" }),
    );
    expect(registry.countRecentSpawns("parent-1", 0)).toBe(0);
    expect(registry.countRecentSpawns("parent-1", -1000)).toBe(0);
    expect(registry.countRecentSpawns("parent-1", "60000")).toBe(0);
  });

  it("flag-off no-op shim returns 0", async () => {
    const mod = await loadRegistryModuleDisabled();
    const registry = mod.createRegistry();
    expect(registry.countRecentSpawns("parent-1", 60_000)).toBe(0);
  });
});

// ===========================================================================
// IMPL-009: parentSessionId field on entry shape
// ===========================================================================

describe("IMPL-009 parentSessionId field", () => {
  it("defaults parentSessionId to null when not provided", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = mod.createRegistry({ emit: () => {} });
    const stored = registry.upsert(fixtureEntry());
    expect(stored?.parentSessionId).toBeNull();
  });

  it("stores parentSessionId when provided", async () => {
    const mod = await loadRegistryModuleEnabled();
    const registry = mod.createRegistry({ emit: () => {} });
    const stored = registry.upsert(
      fixtureEntry({
        sessionId: "child-1",
        parentSessionId: "parent-1",
      }),
    );
    expect(stored?.parentSessionId).toBe("parent-1");
  });
});
