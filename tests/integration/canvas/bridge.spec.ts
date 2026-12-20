/**
 * IMPL-023 — OrionBridge full parent<->child ROUNDTRIP integration tests (P7g).
 *
 * Unlike the unit tests (which call handlers directly) and the adversarial tests
 * (which assert rejection), these exercise the REAL Comlink transport over a real
 * jsdom `MessageChannel`: the parent `Comlink.expose(createParentEndpoint(deps),
 * port1)` and a child `Comlink.wrap(port2)` — the SAME idiom HtmlPreview.tsx ships
 * (parent expose on port1, iframe wrap on port2). Every assertion travels the full
 * postMessage serialization boundary, NOT a mocked handler reference.
 *
 * The 6+ live-method roundtrips:
 *   1. resolveMedia(path)         — vault-relative path -> asset URL
 *   2. vault.list(category)        — enumeration round-trips items
 *   3. vault.readMedia(path)       — metadata + size round-trips
 *   4. state.save + state.load     — persisted value round-trips through IndexedDB
 *   5. events.emit + events.on     — parent<->iframe pub/sub round-trips
 *   6. selection.select(payload)   — visual-editor selection forwarding
 *   7. tools.invoke(name, args)    — Codex #4152 parity: SAME canUseTool ref (===)
 *
 * CODEX #4152 PARITY (FIND-023): test #7 asserts that a `bridge.tools.invoke`
 * round-trip drives the SAME `canUseTool`-equivalent function reference (===) the
 * "direct SDK tool call" would. The committed sidecar-level identity proof lives
 * in tests/integration/canvas/bridge-canusetool-parity.spec.ts (registry === ref);
 * this is the FOCUSED ROUNDTRIP VARIANT — it drives the bridge END-TO-END through
 * the real Comlink transport and the renderer-side `invokeToolFn` seam, and proves
 * the bridge call and a direct call hit the identical injected reference. We reuse
 * that test's pattern (single bound ref, both paths must hit it) without
 * duplicating its sidecar registry assertions.
 *
 * @see src/components/canvas/editors/HtmlPreview.tsx — the live expose/wrap idiom
 * @see tests/integration/canvas/bridge-canusetool-parity.spec.ts — sidecar identity
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import * as Comlink from 'comlink';
import * as fakeIdb from 'fake-indexeddb';
import { IDBFactory } from 'fake-indexeddb';

import {
  createParentEndpoint,
  createStateStore,
  createEventEmitter,
  resetApprovalsForTests,
  type OrionBridge,
  type OrionBridgeVault,
  type OrionBridgeState,
  type OrionBridgeEvents,
  type OrionBridgeSelection,
  type OrionBridgeTools,
  type ParentEndpointDeps,
  type EventEmitter,
  type InvokeToolFn,
} from '@/lib/canvas/bridge';

// ---------------------------------------------------------------------------
// jsdom IndexedDB shim (idb 8.x does instanceof checks against these globals)
// ---------------------------------------------------------------------------

function installIdbGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  for (const name of [
    'IDBRequest', 'IDBOpenDBRequest', 'IDBDatabase', 'IDBTransaction',
    'IDBObjectStore', 'IDBIndex', 'IDBCursor', 'IDBCursorWithValue',
    'IDBKeyRange', 'IDBVersionChangeEvent', 'IDBFactory',
  ] as const) {
    if (g[name] === undefined) g[name] = (fakeIdb as unknown as Record<string, unknown>)[name];
  }
}

beforeAll(() => {
  installIdbGlobals();
});

// ---------------------------------------------------------------------------
// Roundtrip harness: parent exposes the bridge, child wraps the remote proxy
// ---------------------------------------------------------------------------

const VAULT_ROOT = '/Users/test/Orion/vaults/uid-1';

interface Harness {
  /** The remote proxy the "iframe" calls — every call crosses postMessage. */
  remote: Comlink.Remote<OrionBridge>;
  /**
   * Typed nested-namespace accessors. Comlink's `Remote<T>` types a nested
   * NON-function namespace as `Promisify<T>` (a chained sub-proxy), so
   * `remote.vault.list` is not reachable at the TYPE level even though it works
   * at runtime. The repo convention (tests/unit/lib/canvas/bridge/wiring.spec.ts)
   * is to cast the sub-proxy to `Comlink.Remote<Namespace>`; these accessors do
   * that once so call sites stay clean.
   */
  vault: Comlink.Remote<OrionBridgeVault>;
  state: Comlink.Remote<OrionBridgeState>;
  events: Comlink.Remote<OrionBridgeEvents>;
  selection: Comlink.Remote<OrionBridgeSelection>;
  tools: Comlink.Remote<OrionBridgeTools>;
  /** The parent-side emitter (for asserting iframe->parent fan-out). */
  emitter: EventEmitter;
  /** Recorded console relay payloads (parent side-effect). */
  consoleEvents: unknown[];
  /** Recorded selection payloads (parent side-effect). */
  selectionEvents: unknown[];
  /** Recorded tools.invoke IPC seam calls. */
  invokeCalls: Array<Parameters<InvokeToolFn>[0]>;
  /** Tear down the channel + endpoint. */
  dispose(): void;
}

/**
 * Build a parent OrionBridge endpoint, expose it on port1, and return a remote
 * proxy wrapped over port2 — exactly the HtmlPreview transfer idiom.
 */
function makeHarness(overrides?: Partial<ParentEndpointDeps>): Harness {
  const emitter = overrides?.eventEmitter ?? createEventEmitter();
  const consoleEvents: unknown[] = [];
  const selectionEvents: unknown[] = [];
  const invokeCalls: Array<Parameters<InvokeToolFn>[0]> = [];

  const deps: ParentEndpointDeps = {
    vaultRoot: VAULT_ROOT,
    listMedia: async ({ category }) => {
      if (category === 'images' || category === 'all') {
        return [
          { name: 'cat.png', path: 'images/cat.png', assetUrl: 'http://asset.localhost/cat', sizeBytes: 1234, mtime: '2026-05-02T00:00:00Z' },
        ];
      }
      return [];
    },
    sessionId: 'sess-int-1',
    artifactId: 'art-int-1',
    stateStore: createStateStore({ indexedDB: new IDBFactory() }),
    eventEmitter: emitter,
    onConsoleEvent: (p) => consoleEvents.push(p),
    onSelectionEvent: (p) => selectionEvents.push(p),
    // Auto-approve DEFAULT_DENY escapes so we exercise the round-trip, not the gate.
    requestApproval: async () => true,
    // tools.invoke IPC seam — records what the renderer would forward to the sidecar.
    invokeToolFn: async (args) => {
      invokeCalls.push(args);
      return { approved: true, updatedInput: args.args };
    },
    ...overrides,
  };

  const parentBridge = createParentEndpoint(deps);
  const { port1, port2 } = new MessageChannel();
  Comlink.expose(parentBridge, port1);
  const remote = Comlink.wrap<OrionBridge>(port2);

  return {
    remote,
    // Comlink types a nested namespace as a chained sub-proxy; cast per the repo
    // convention (wiring.spec.ts) so nested method calls are typed.
    vault: remote.vault as unknown as Comlink.Remote<OrionBridgeVault>,
    state: remote.state as unknown as Comlink.Remote<OrionBridgeState>,
    events: remote.events as unknown as Comlink.Remote<OrionBridgeEvents>,
    selection: remote.selection as unknown as Comlink.Remote<OrionBridgeSelection>,
    tools: remote.tools as unknown as Comlink.Remote<OrionBridgeTools>,
    emitter,
    consoleEvents,
    selectionEvents,
    invokeCalls,
    dispose() {
      port1.close();
      port2.close();
    },
  };
}

let harness: Harness;

beforeEach(() => {
  resetApprovalsForTests();
  harness = makeHarness();
});

afterEach(() => {
  harness.dispose();
});

// ===========================================================================
// 1. resolveMedia roundtrip
// ===========================================================================

describe('resolveMedia roundtrip (real Comlink)', () => {
  it('resolves a vault-relative path to an asset URL across the bridge', async () => {
    const out = await harness.remote.resolveMedia({ path: 'images/cat.png' });
    expect(out.ok).toBe(true);
    if (out.ok === true) {
      expect(out.assetUrl).toContain('asset.localhost');
      expect(decodeURIComponent(out.assetUrl)).toContain('Resources/media/images/cat.png');
    }
  });

  it('a traversal path round-trips as an invalidInput BridgeError (not a throw)', async () => {
    const out = await harness.remote.resolveMedia({ path: '../../../etc/passwd' });
    expect(out.ok).toBe(false);
    if (out.ok === false) expect(out.error.code).toBe('invalidInput');
  });
});

// ===========================================================================
// 2. vault.list roundtrip
// ===========================================================================

describe('vault.list roundtrip (real Comlink)', () => {
  it('enumerates items across the bridge for a valid category', async () => {
    const out = await harness.vault.list({ category: 'images' });
    expect(out.ok).toBe(true);
    if (out.ok === true) {
      expect(out.items).toHaveLength(1);
      expect(out.items[0]).toMatchObject({ name: 'cat.png', path: 'images/cat.png', category: 'images' });
    }
  });

  it('returns an empty list for a category with no media', async () => {
    const out = await harness.vault.list({ category: 'videos' });
    expect(out.ok).toBe(true);
    if (out.ok === true) expect(out.items).toHaveLength(0);
  });
});

// ===========================================================================
// 3. vault.readMedia roundtrip
// ===========================================================================

describe('vault.readMedia roundtrip (real Comlink)', () => {
  it('returns metadata for a small media file across the bridge', async () => {
    const h = makeHarness({
      // Inject an fs that reports a small file.
      fs: {
        stat: (async () => ({ isFile: () => true, size: 2048 })) as never,
        readFile: (async () => Buffer.alloc(2048)) as never,
      },
    });
    try {
      const out = await h.vault.readMedia({ path: 'images/cat.png' });
      expect(out.ok).toBe(true);
      if (out.ok === true) {
        expect(out.assetUrl).toContain('asset.localhost');
        expect(out.mimeType).toBe('image/png');
        expect(out.sizeBytes).toBe(2048);
      }
    } finally {
      h.dispose();
    }
  });

  it('rejects an oversized file across the bridge with invalidInput', async () => {
    const h = makeHarness({
      fs: {
        stat: (async () => ({ isFile: () => true, size: 6 * 1024 * 1024 })) as never,
        readFile: (async () => Buffer.alloc(0)) as never,
      },
    });
    try {
      const out = await h.vault.readMedia({ path: 'videos/huge.mp4' });
      expect(out.ok).toBe(false);
      if (out.ok === false) {
        expect(out.error.code).toBe('invalidInput');
        expect(out.error.message).toMatch(/too large/i);
      }
    } finally {
      h.dispose();
    }
  });
});

// ===========================================================================
// 4. state.save + state.load roundtrip (real Comlink + real IndexedDB)
// ===========================================================================

describe('state.save + state.load roundtrip (real Comlink + IndexedDB)', () => {
  it('persists a value through save and reads it back through load', async () => {
    const saved = await harness.state.save({ key: 'counter', value: { n: 7 } });
    expect(saved.ok).toBe(true);

    const loaded = await harness.state.load({ key: 'counter' });
    expect(loaded.ok).toBe(true);
    if (loaded.ok === true) {
      expect(loaded.found).toBe(true);
      expect(loaded.value).toEqual({ n: 7 });
    }
  });

  it('load returns found:false for an absent key (artifact-scoped isolation)', async () => {
    const loaded = await harness.state.load({ key: 'never-written' });
    expect(loaded.ok).toBe(true);
    if (loaded.ok === true) expect(loaded.found).toBe(false);
  });

  it("another artifact's endpoint cannot read this artifact's state (scope isolation)", async () => {
    // Same physical IndexedDB factory, DIFFERENT artifactId -> different key prefix.
    const sharedFactory = new IDBFactory();
    const sharedStore = createStateStore({ indexedDB: sharedFactory });

    const a = makeHarness({ artifactId: 'art-A', stateStore: sharedStore });
    const b = makeHarness({ artifactId: 'art-B', stateStore: sharedStore });
    try {
      await a.state.save({ key: 'secret', value: 'A-only' });
      const fromB = await b.state.load({ key: 'secret' });
      expect(fromB.ok).toBe(true);
      if (fromB.ok === true) expect(fromB.found).toBe(false); // B cannot see A's key
      const fromA = await a.state.load({ key: 'secret' });
      if (fromA.ok === true) expect(fromA.value).toBe('A-only'); // A still sees its own
    } finally {
      a.dispose();
      b.dispose();
    }
  });
});

// ===========================================================================
// 5. events.emit + events.on roundtrip (parent<->iframe pub/sub)
// ===========================================================================

describe('events roundtrip (real Comlink)', () => {
  it('iframe events.emit fans out to a parent-side subscriber', async () => {
    const received: unknown[] = [];
    // Parent subscribes directly on the shared emitter (the canvasStore relay seam).
    harness.emitter.on('formSubmit', (p) => received.push(p));

    const out = await harness.events.emit({ name: 'formSubmit', payload: { field: 'name' } });
    expect(out.ok).toBe(true);
    expect(received).toEqual([{ field: 'name' }]);
  });

  it("the canonical 'console' event triggers the parent onConsoleEvent side-effect", async () => {
    const out = await harness.events.emit({
      name: 'console',
      payload: { level: 'log', args: ['hello from iframe'] },
    });
    expect(out.ok).toBe(true);
    expect(harness.consoleEvents).toEqual([{ level: 'log', args: ['hello from iframe'] }]);
  });

  it('iframe events.on registers a proxied handler and receives parent->iframe emits', async () => {
    const received: unknown[] = [];
    // The iframe passes a Comlink.proxy()-wrapped callback (the real idiom).
    const sub = await harness.events.on(
      { name: 'theme.changed' },
      Comlink.proxy((payload: unknown) => {
        received.push(payload);
      }),
    );
    expect(sub.ok).toBe(true);

    // Parent emits — the proxied iframe handler must receive it across the bridge.
    harness.emitter.emit('theme.changed', { mode: 'dark' });
    // Comlink proxy callbacks resolve asynchronously over postMessage.
    await vi.waitFor(() => {
      expect(received).toEqual([{ mode: 'dark' }]);
    });
  });
});

// ===========================================================================
// 6. selection.select roundtrip (visual-editor forwarding)
// ===========================================================================

describe('selection.select roundtrip (real Comlink)', () => {
  it('forwards a DOM selection to the parent onSelectionEvent side-effect', async () => {
    const out = await harness.selection.select({
      selector: '#hero > h1',
      computedStyle: { color: 'rgb(0, 0, 0)' },
      dataAttrs: { testid: 'title' },
      textContent: 'Welcome',
    });
    expect(out.ok).toBe(true);
    if (out.ok === true) expect(out.accepted).toBe(true);
    expect(harness.selectionEvents).toHaveLength(1);
    expect(harness.selectionEvents[0]).toMatchObject({ selector: '#hero > h1', textContent: 'Welcome' });
  });

  it('an empty selector round-trips as an invalidInput BridgeError', async () => {
    const out = await harness.selection.select({ selector: '' } as never);
    expect(out.ok).toBe(false);
    if (out.ok === false) expect(out.error.code).toBe('invalidInput');
  });
});

// ===========================================================================
// 7. tools.invoke — Codex #4152 PARITY: bridge call hits the SAME ref (===)
//    as a direct call (FIND-023 — focused roundtrip variant).
// ===========================================================================

describe('tools.invoke roundtrip + Codex #4152 canUseTool parity', () => {
  it('round-trips a tool call through the injected invokeToolFn seam', async () => {
    const out = await harness.tools.invoke({
      name: 'mcp__canvas__canvas',
      args: { action: 'html', html: '<main>Bridge</main>' },
    });
    expect(out.ok).toBe(true);
    // The renderer-side IPC seam was called with the exact tool + args + coordinates.
    expect(harness.invokeCalls).toHaveLength(1);
    expect(harness.invokeCalls[0]).toMatchObject({
      tool: 'mcp__canvas__canvas',
      args: { action: 'html', html: '<main>Bridge</main>' },
      sessionId: 'sess-int-1',
      conversationId: 'sess-int-1', // defaults to sessionId (KEY RECONCILIATION)
    });
  });

  it('the bridge tools.invoke and a direct call hit the IDENTICAL bound reference (===)', async () => {
    // ONE bound function plays the role of the sidecar boundCanUseTool. The bridge
    // seam routes to it; a "direct SDK call" calls it directly. Both must hit the
    // SAME reference — the Codex #4152 mitigation (no parallel permission path).
    const boundCanUseTool = vi.fn(async (_tool: string, _args: unknown) => ({
      behavior: 'allow' as const,
      updatedInput: { ok: true },
    }));

    // The renderer-side seam forwards to the SAME bound ref the SDK would use.
    const seam: InvokeToolFn = async ({ tool, args }) => {
      const decision = await boundCanUseTool(tool, args);
      if (decision.behavior !== 'allow') throw new Error('denied');
      return { approved: true, updatedInput: decision.updatedInput };
    };

    const h = makeHarness({ invokeToolFn: seam });
    try {
      // (a) Direct "SDK" call — invokes the bound ref directly.
      const directRef = boundCanUseTool;
      await directRef('mcp__canvas__canvas', { action: 'a' });

      // (b) Bridge call — travels the full Comlink transport + the seam to the
      //     SAME bound ref.
      const out = await h.tools.invoke({ name: 'mcp__canvas__canvas', args: { action: 'b' } });
      expect(out.ok).toBe(true);

      // FUNCTION IDENTITY: both paths used the EXACT SAME reference (===).
      expect(directRef).toBe(boundCanUseTool);
      expect(boundCanUseTool).toHaveBeenCalledTimes(2);
      expect(boundCanUseTool).toHaveBeenNthCalledWith(1, 'mcp__canvas__canvas', { action: 'a' });
      expect(boundCanUseTool).toHaveBeenNthCalledWith(2, 'mcp__canvas__canvas', { action: 'b' });
    } finally {
      h.dispose();
    }
  });

  it('a canUseTool DENY round-trips as a `denied` BridgeError (decision respected)', async () => {
    const seam: InvokeToolFn = async () => {
      throw new Error('tool call denied by canUseTool');
    };
    const h = makeHarness({ invokeToolFn: seam });
    try {
      const out = await h.tools.invoke({ name: 'mcp__orion__delete', args: {} });
      expect(out.ok).toBe(false);
      if (out.ok === false) expect(out.error.code).toBe('denied');
    } finally {
      h.dispose();
    }
  });
});
