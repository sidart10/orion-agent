/**
 * OrionBridge — HtmlPreview deps-wiring tests (FIX: IMPL-018 ↔ IMPL-019b bridge)
 *
 * Proves the gap closed: HtmlPreview's bridge-deps builder now supplies the
 * IMPL-019b state/event scoping coordinates (`sessionId` + `artifactId`) so
 * `createParentEndpoint(deps)` passes the `hasStateContext` gate and the
 * state.save / state.load + events.emit / events.on handlers go LIVE end-to-end
 * (NOT the `notImplemented` stubs they fell back to before this fix), while
 * tools.invoke + selection.select STAY `notImplemented` (IMPL-019c, out of
 * scope), and two different artifactIds get ISOLATED state.
 *
 * The deps shape under test is exactly what `buildBridgeDeps(sessionId,
 * artifactId)` in HtmlPreview.tsx returns when both coordinates are present:
 *   { vaultRoot, listMedia, sessionId, artifactId }
 * (createParentEndpoint then internally constructs the StateStore +
 * EventEmitter — the caller passes neither). Two flavors are exercised:
 *   1. An EXPLICIT in-memory StateStore (deterministic, no IDB dependency) —
 *      proves isolation + liveness of the handler logic.
 *   2. The DEFAULT path (no stateStore supplied) backed by `fake-indexeddb`
 *      `createStateStore()` — proves the EXACT path HtmlPreview uses is live.
 *
 * SECURITY: state.save/load remain behind the IMPL-017 Zod gate
 * (StateKeySchema / StateSaveInputSchema). An invalid key still returns
 * `invalidInput`, NOT a stub — i.e. liveness does not bypass validation. State
 * is scoped per `canvas:{sessionId}:{artifactId}:{userKey}` so one artifact can
 * never read another's value.
 *
 * Environment: vitest `jsdom` (per vitest config for tests/unit). `fake-indexeddb/auto`
 * installs a spec-compliant global `indexedDB` so the default `createStateStore()`
 * has a backing store.
 */
import "fake-indexeddb/auto";
import { describe, it, expect, beforeEach } from "vitest";
import {
  createParentEndpoint,
  resetApprovalsForTests,
  type ParentEndpointDeps,
  type StateStore,
  type StateLoadResult,
  type OrionBridgeState,
  type OrionBridgeEvents,
  type OrionBridgeTools,
  type OrionBridgeSelection,
  type RawMediaItem,
} from "@/lib/canvas/bridge";

// IMPL-021: DEFAULT_DENY methods (state.save, events.emit, selection.select)
// require an approval seam. This wiring test focuses on liveness, so liveDeps()
// supplies an auto-approve requestApproval. Reset the per-session cache per test.
const autoApprove = async () => true;
beforeEach(() => resetApprovalsForTests());

const VAULT_ROOT = "/Users/test/Orion/vaults/uid123";
const SESSION_ID = "conv-abc";
const ARTIFACT_A = "tab-1700000000000-1";
const ARTIFACT_B = "tab-1700000000000-2";

/** A trivial in-memory StateStore (Map-backed) mirroring the StateStore surface. */
function makeInMemoryStore(): StateStore {
  const map = new Map<string, unknown>();
  return {
    async save(scopedKey: string, value: unknown): Promise<void> {
      map.set(scopedKey, value);
    },
    async load(scopedKey: string): Promise<StateLoadResult> {
      return map.has(scopedKey)
        ? { found: true, value: map.get(scopedKey) }
        : { found: false };
    },
    async delete(scopedKey: string): Promise<void> {
      map.delete(scopedKey);
    },
    async list(prefix: string): Promise<string[]> {
      return Array.from(map.keys())
        .filter((k) => k.startsWith(prefix))
        .sort();
    },
  };
}

/**
 * Build the SAME deps shape HtmlPreview's buildBridgeDeps(sessionId, artifactId)
 * returns when both coordinates are present. `stateStore` is optional — when
 * omitted, createParentEndpoint builds its own (the HtmlPreview path).
 */
function liveDeps(
  artifactId: string,
  stateStore?: StateStore,
): ParentEndpointDeps {
  return {
    vaultRoot: VAULT_ROOT,
    listMedia: async (): Promise<RawMediaItem[]> => [],
    sessionId: SESSION_ID,
    artifactId,
    // IMPL-021: auto-approve so the DEFAULT_DENY methods this test exercises run.
    requestApproval: autoApprove,
    ...(stateStore ? { stateStore } : {}),
  };
}

// Typed sub-namespace accessors (createParentEndpoint returns a flat OrionBridge).
const stateOf = (b: ReturnType<typeof createParentEndpoint>) =>
  b.state as OrionBridgeState;
const eventsOf = (b: ReturnType<typeof createParentEndpoint>) =>
  b.events as OrionBridgeEvents;
const toolsOf = (b: ReturnType<typeof createParentEndpoint>) =>
  b.tools as OrionBridgeTools;
const selectionOf = (b: ReturnType<typeof createParentEndpoint>) =>
  b.selection as OrionBridgeSelection;

describe("HtmlPreview bridge wiring — state/events go LIVE with sessionId+artifactId", () => {
  it("state.save + state.load are LIVE (not notImplemented) when both coordinates are present", async () => {
    const store = makeInMemoryStore();
    const bridge = createParentEndpoint(liveDeps(ARTIFACT_A, store));

    const saved = await stateOf(bridge).save({ key: "draft", value: { a: 1 } });
    expect(saved.ok).toBe(true);
    if (saved.ok) expect(saved.saved).toBe(true);

    const loaded = await stateOf(bridge).load({ key: "draft" });
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.found).toBe(true);
      if (loaded.found) expect(loaded.value).toEqual({ a: 1 });
    }
  });

  it("events.emit + events.on are LIVE (not notImplemented) when both coordinates are present", async () => {
    const bridge = createParentEndpoint(liveDeps(ARTIFACT_A));

    let received: unknown = undefined;
    const sub = await eventsOf(bridge).on({ name: "formSubmit" }, (payload) => {
      received = payload;
    });
    expect(sub.ok).toBe(true);
    if (sub.ok) expect(typeof sub.subscriptionId).toBe("string");

    const emitted = await eventsOf(bridge).emit({
      name: "formSubmit",
      payload: { hello: "world" },
    });
    expect(emitted.ok).toBe(true);
    if (emitted.ok) expect(emitted.emitted).toBe(true);
    // The parent-side subscriber registered via events.on received the payload —
    // proving the in-memory emitter is wired, not stubbed.
    expect(received).toEqual({ hello: "world" });
  });

  it("uses the DEFAULT (HtmlPreview) path — no explicit stateStore — and is still LIVE via IndexedDB", async () => {
    // No stateStore in deps → createParentEndpoint builds createStateStore()
    // over the (fake-indexeddb) global. This is the EXACT path HtmlPreview hits.
    const bridge = createParentEndpoint(liveDeps("tab-default-path"));

    const saved = await stateOf(bridge).save({
      key: "persisted",
      value: 42,
    });
    expect(saved.ok).toBe(true);

    const loaded = await stateOf(bridge).load({ key: "persisted" });
    expect(loaded.ok).toBe(true);
    if (loaded.ok && loaded.found) expect(loaded.value).toBe(42);
  });

  it("two different artifactIds get ISOLATED state (same key, same session)", async () => {
    // A shared underlying store proves the per-artifact KEY SCOPING does the
    // isolation (canvas:{session}:{artifact}:{key}), not separate stores.
    const shared = makeInMemoryStore();
    const bridgeA = createParentEndpoint(liveDeps(ARTIFACT_A, shared));
    const bridgeB = createParentEndpoint(liveDeps(ARTIFACT_B, shared));

    await stateOf(bridgeA).save({ key: "doc", value: "A-value" });
    await stateOf(bridgeB).save({ key: "doc", value: "B-value" });

    const fromA = await stateOf(bridgeA).load({ key: "doc" });
    const fromB = await stateOf(bridgeB).load({ key: "doc" });

    expect(fromA.ok && fromA.found && fromA.value).toBe("A-value");
    expect(fromB.ok && fromB.found && fromB.value).toBe("B-value");

    // Artifact A never sees Artifact B's value for the same user key.
    if (fromA.ok && fromA.found) expect(fromA.value).not.toBe("B-value");

    // Underlying keys are distinct + carry both coordinates (scope discipline).
    const keys = await shared.list("canvas:");
    expect(keys).toContain(`canvas:${SESSION_ID}:${ARTIFACT_A}:doc`);
    expect(keys).toContain(`canvas:${SESSION_ID}:${ARTIFACT_B}:doc`);
  });

  it("state.save still enforces the Zod gate (invalidInput, NOT notImplemented) — liveness does not bypass validation", async () => {
    const bridge = createParentEndpoint(liveDeps(ARTIFACT_A, makeInMemoryStore()));
    // An empty key violates StateKeySchema → invalidInput from the LIVE handler
    // (a stubbed handler would return notImplemented instead).
    const result = await stateOf(bridge).save({ key: "", value: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("invalidInput");
      expect(result.error.code).not.toBe("notImplemented");
    }
  });

  it("tools.invoke STAYS notImplemented without an invokeToolFn seam (IMPL-019c)", async () => {
    // buildBridgeDeps(sessionId, artifactId) supplies state coordinates but no
    // invokeToolFn IPC seam, so tools.invoke remains a stub.
    const bridge = createParentEndpoint(liveDeps(ARTIFACT_A, makeInMemoryStore()));

    const invoked = await toolsOf(bridge).invoke({
      name: "mcp__canvas__canvas",
      args: {},
    });
    expect(invoked.ok).toBe(false);
    if (!invoked.ok) expect(invoked.error.code).toBe("notImplemented");
  });

  it("selection.select is LIVE (no-op ok:true) with state coordinates present (IMPL-019c)", async () => {
    // selection.select shares the state-context gate; with sessionId+artifactId
    // it goes LIVE and is a graceful no-op (no onSelectionEvent dep here).
    const bridge = createParentEndpoint(liveDeps(ARTIFACT_A, makeInMemoryStore()));

    const selected = await selectionOf(bridge).select({ selector: "#root > p" });
    expect(selected.ok).toBe(true);
    if (selected.ok) expect(selected.accepted).toBe(true);
  });

  it("WITHOUT a sessionId/artifactId pair, state/events FALL BACK to notImplemented (read-only deps)", async () => {
    // Mirrors buildBridgeDeps returning read-only deps when a coordinate is
    // missing — the no-fabrication fallback. createParentEndpoint sees no
    // state context, so the handlers stay stubbed (isolation-safe).
    const readOnly = createParentEndpoint({
      vaultRoot: VAULT_ROOT,
      listMedia: async (): Promise<RawMediaItem[]> => [],
    });

    const saved = await stateOf(readOnly).save({ key: "draft", value: 1 });
    expect(saved.ok).toBe(false);
    if (!saved.ok) expect(saved.error.code).toBe("notImplemented");

    const emitted = await eventsOf(readOnly).emit({ name: "x", payload: {} });
    expect(emitted.ok).toBe(false);
    if (!emitted.ok) expect(emitted.error.code).toBe("notImplemented");
  });
});
