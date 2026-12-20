/**
 * ExternalMcpManager — G3 #lifecycleGeneration race tests (F-004 IMPL-005 G8).
 *
 * This spec is dedicated EXCLUSIVELY to G3 (the #lifecycleGeneration counter
 * and the close→reconnect stale-discard race). G1/G2/G4/G5/G6 are covered in
 * the sibling spec external-mcp-manager.spec.ts — no assertions are duplicated
 * across the two files.
 *
 * Separating G3 keeps the timer-mock + deferred-promise ordering setup
 * isolated, and makes the F-004 regression gate command explicit:
 *
 *   npx vitest run \
 *     tests/unit/sidecar/engine/external-mcp-manager.spec.ts \
 *     tests/unit/sidecar/engine/mcp-lifecycle-generation.spec.ts
 *
 * #lifecycleGeneration is a PRIVATE field — it is tested via OBSERVABLE
 * behavior, never reflection:
 *   - `conn.generation` is a public property on the connection object the
 *     manager returns (external-mcp-manager.mjs:254). A connect() increments
 *     the generation; a closeAll() increments it again. Two connects that span
 *     a closeAll therefore yield conn.generation values more than 1 apart.
 *   - The stale-connect discard is observed via teardown side-effects
 *     (client.close + transport.close called on the orphaned handle) and the
 *     identity of the connection left in the manager's map.
 *
 * Discard contract (external-mcp-manager.mjs #doConnect) — a stale #doConnect
 * completion is discarded when EITHER race is detected:
 *   (a) closeAll race: gen < #closeGeneration — the connect was initiated
 *       before the most recent closeAll() tore the manager down.
 *   (b) supersede race: gen !== #lifecycleGeneration AND #connections.has(name)
 *       AND #connections.get(name).generation > gen — a newer connection for
 *       the SAME server has already won.
 * Either way the orphaned client + transport are closed and #doConnect returns
 * null. A connect parked across a closeAll() is discarded even when no newer
 * connect follows (race a) — it must NOT re-populate the torn-down manager.
 *
 * @module tests/unit/sidecar/engine/mcp-lifecycle-generation
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mock setup (hoisted) for @modelcontextprotocol/sdk — mirrors the pattern in
// external-mcp-manager.spec.ts. Transport classes are stubs; the Client mock
// exposes mockConnect/mockListTools/mockCallTool/mockClose so individual tests
// can swap in controllable (deferred) promises to pin await ordering.
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const mockConnect = vi.fn().mockResolvedValue(undefined);
  const mockListTools = vi.fn().mockResolvedValue({
    tools: [{ name: 'git_status', description: 'Show working tree status' }],
  });
  const mockCallTool = vi.fn().mockResolvedValue({
    content: [{ type: 'text', text: 'tool result' }],
  });
  const mockClose = vi.fn().mockResolvedValue(undefined);

  // Transport.close() per-instance spies so a test can assert the STALE
  // transport (not the live one) was torn down.
  const transportCloses: Array<ReturnType<typeof vi.fn>> = [];

  class MockClient {
    connect = mockConnect;
    listTools = mockListTools;
    callTool = mockCallTool;
    close = mockClose;
    constructor() {}
  }

  class MockStdioClientTransport {
    close: ReturnType<typeof vi.fn>;
    constructor(_opts: any) {
      this.close = vi.fn().mockResolvedValue(undefined);
      transportCloses.push(this.close);
    }
  }

  class MockStreamableHTTPClientTransport {
    close: ReturnType<typeof vi.fn>;
    constructor(_url: any, _opts?: any) {
      this.close = vi.fn().mockResolvedValue(undefined);
      transportCloses.push(this.close);
    }
  }

  class MockSSEClientTransport {
    close: ReturnType<typeof vi.fn>;
    constructor(_url: any, _opts?: any) {
      this.close = vi.fn().mockResolvedValue(undefined);
      transportCloses.push(this.close);
    }
  }

  const clientFactory = () => ({ Client: MockClient });
  const stdioFactory = () => ({ StdioClientTransport: MockStdioClientTransport });
  const httpFactory = () => ({ StreamableHTTPClientTransport: MockStreamableHTTPClientTransport });
  const sseFactory = () => ({ SSEClientTransport: MockSSEClientTransport });

  return {
    mockConnect,
    mockListTools,
    mockCallTool,
    mockClose,
    transportCloses,
    clientFactory,
    stdioFactory,
    httpFactory,
    sseFactory,
  };
});

// Bare specifiers suffice: vitest.config.ts aliases @modelcontextprotocol/sdk
// subpaths to a single physical copy, so test-side and sidecar-side resolution
// share one module id.
vi.mock('@modelcontextprotocol/sdk/client/index.js', mocks.clientFactory);
vi.mock('@modelcontextprotocol/sdk/client/stdio.js', mocks.stdioFactory);
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', mocks.httpFactory);
vi.mock('@modelcontextprotocol/sdk/client/sse.js', mocks.sseFactory);

// Import after mocks are registered.
import { ExternalMcpManager } from '../../../../src-tauri/sidecar/engine/external-mcp-manager.mjs';

// --- Helpers ---

/** Single-server manager — 'git' is the only configured stdio server. */
function makeManager(servers?: Record<string, any>) {
  return new (ExternalMcpManager as any)(
    servers ?? { git: { command: 'uvx', args: ['mcp-server-git'] } },
    { log: vi.fn() },
  );
}

/**
 * Controllable deferred — exposes resolve/reject so a test can release the
 * client.connect() await at a precise point and pin lifecycle ordering.
 */
function makeDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// =============================================================================
// G3 — #lifecycleGeneration races
// =============================================================================

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  mocks.transportCloses.length = 0;
  mocks.mockConnect.mockResolvedValue(undefined);
  mocks.mockListTools.mockResolvedValue({
    tools: [{ name: 'git_status', description: 'Show working tree status' }],
  });
  mocks.mockCallTool.mockResolvedValue({ content: [{ type: 'text', text: 'tool result' }] });
  mocks.mockClose.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// 1. #lifecycleGeneration counter monotonicity (observed via conn.generation)
// ---------------------------------------------------------------------------

describe('#lifecycleGeneration counter monotonicity', () => {
  it('a successful connect() stamps the returned conn with a generation', async () => {
    const mgr = makeManager();
    const conn = await mgr.connect('git');
    expect(conn).not.toBeNull();
    // The generation field is the public, observable proxy for the private
    // #lifecycleGeneration counter at the moment this connect captured it.
    expect(typeof conn.generation).toBe('number');
    expect(conn.generation).toBeGreaterThanOrEqual(1);
  });

  it('each fresh connect() increments the generation (monotonic, never reused)', async () => {
    const mgr = makeManager();
    const first = await mgr.connect('git');
    await mgr.disconnect('git'); // drop the cached conn so the next call rebuilds
    const second = await mgr.connect('git');

    // disconnect() does NOT bump generation; a fresh connect() does — exactly
    // one increment between two rebuilds with no closeAll in between.
    expect(second.generation).toBe(first.generation + 1);
  });

  it('closeAll() bumps the generation — a connect spanning a closeAll jumps by >1', async () => {
    const mgr = makeManager();
    const first = await mgr.connect('git'); // captures generation N

    // closeAll() increments #lifecycleGeneration once (the G3 invalidation).
    await mgr.closeAll();

    const second = await mgr.connect('git'); // captures generation N+2
    // +1 from closeAll's bump, +1 from the second connect's own capture.
    expect(second.generation).toBe(first.generation + 2);
  });
});

// ---------------------------------------------------------------------------
// 2. Stale connect completion after a closeAll-only race
//
// A connect parked inside #doConnect when closeAll() fires was initiated
// before the teardown (its gen < #closeGeneration). It MUST be discarded —
// re-populating the cleared #connections map would leak a connection and
// restart the idle-sweep timer on a torn-down manager. This holds even when
// NO newer connect follows: the per-server supersede check needs a live entry,
// and closeAll clears the map, so #closeGeneration is what catches this race.
// ---------------------------------------------------------------------------

describe('stale connect completion after closeAll-only race', () => {
  it('a connect parked across a closeAll is discarded — it does NOT re-populate the torn-down manager', async () => {
    const mgr = makeManager();

    // Park connect #1 inside #doConnect on a hung client.connect().
    const connectGate = makeDeferred();
    mocks.mockConnect.mockReturnValueOnce(connectGate.promise);

    const connectP = mgr.connect('git');
    await Promise.resolve(); // reach the client.connect await

    // closeAll() bumps generation, records #closeGeneration + clears
    // #connections while #1 is parked.
    await mgr.closeAll();
    expect(mgr.getStatus().git.status).toBe('not_connected');

    // Release #1 — it resolves into #doConnect's post-await discard check.
    connectGate.resolve();
    const staleConn = await connectP;

    // gen < #closeGeneration → discarded. The map stays empty; the dead
    // manager is not re-populated.
    expect(staleConn).toBeNull();
    expect(mgr.getStatus().git.status).toBe('not_connected');
  });

  it('the discarded post-closeAll connect tears down its orphaned client + transport', async () => {
    const mgr = makeManager();

    // Park connect #1 — captures a generation that closeAll will supersede.
    const connectGate = makeDeferred();
    mocks.mockConnect.mockReturnValueOnce(connectGate.promise);
    const connectP = mgr.connect('git');
    await Promise.resolve();
    const staleTransportClose = mocks.transportCloses[0];

    await mgr.closeAll();
    mocks.mockClose.mockClear(); // isolate the discard's close from closeAll

    // Release #1 → the discard branch closes the orphaned client + transport.
    connectGate.resolve();
    const staleConn = await connectP;

    expect(staleConn).toBeNull();
    expect(mocks.mockClose).toHaveBeenCalledTimes(1); // client.close on stale handle
    expect(staleTransportClose).toHaveBeenCalledTimes(1); // transport.close on #1's transport
  });
});

// ---------------------------------------------------------------------------
// 3. Newer connect supersedes an older in-flight init (the real discard path)
// ---------------------------------------------------------------------------

describe('newer connect supersedes older in-flight init', () => {
  it('connect #1 is discarded when a newer connect #2 has already populated the map', async () => {
    const mgr = makeManager();

    // --- connect #1: park it inside #doConnect on a hung client.connect() ---
    const gate1 = makeDeferred();
    mocks.mockConnect.mockReturnValueOnce(gate1.promise);
    const p1 = mgr.connect('git');
    await Promise.resolve(); // #1 parked at its client.connect await
    // #1 captured a transport instance (index 0 in transportCloses).
    expect(mocks.transportCloses).toHaveLength(1);

    // --- closeAll bumps generation + clears the in-flight connect-promise ---
    await mgr.closeAll();

    // --- connect #2: completes immediately with a HIGHER generation ---
    mocks.mockConnect.mockResolvedValueOnce(undefined);
    const conn2 = await mgr.connect('git');
    expect(conn2).not.toBeNull();
    // #2 captured its own transport instance (index 1).
    expect(mocks.transportCloses).toHaveLength(2);

    // --- release #1: it resolves into the stale-discard branch ---
    gate1.resolve();
    const conn1 = await p1;

    // #1 is discarded (all three discard conditions now hold: gen moved on,
    // a live entry exists, and that entry's generation is higher).
    expect(conn1).toBeNull();
    // The manager's map still holds #2 — #1 did NOT clobber the live conn.
    const live = mgr.getStatus().git;
    expect(live.status).toBe('connected');
  });

  it('the discarded connect tears down its own orphaned client + transport', async () => {
    const mgr = makeManager();

    // connect #1 — parked.
    const gate1 = makeDeferred();
    mocks.mockConnect.mockReturnValueOnce(gate1.promise);
    const p1 = mgr.connect('git');
    await Promise.resolve();
    const staleTransportClose = mocks.transportCloses[0];

    // closeAll + a fast newer connect #2.
    await mgr.closeAll();
    mocks.mockConnect.mockResolvedValueOnce(undefined);
    await mgr.connect('git');

    mocks.mockClose.mockClear(); // isolate the close call from the discard

    // Release #1 → discard branch closes the orphaned client + transport.
    gate1.resolve();
    const conn1 = await p1;
    expect(conn1).toBeNull();

    // client.close() fired on the stale handle (the shared mockClose).
    expect(mocks.mockClose).toHaveBeenCalledTimes(1);
    // transport.close() fired on the STALE transport (#1's instance).
    expect(staleTransportClose).toHaveBeenCalledTimes(1);
  });

  it('conn #2 supersedes #1 by holding a strictly greater generation', async () => {
    const mgr = makeManager();

    const gate1 = makeDeferred();
    mocks.mockConnect.mockReturnValueOnce(gate1.promise);
    const p1 = mgr.connect('git');
    await Promise.resolve();

    await mgr.closeAll();
    mocks.mockConnect.mockResolvedValueOnce(undefined);
    const conn2 = await mgr.connect('git');

    gate1.resolve();
    const conn1 = await p1;

    // #1 is discarded (returns null), but its captured generation is provably
    // lower than #2's — the ordering invariant the discard branch relies on.
    expect(conn1).toBeNull();
    expect(typeof conn2.generation).toBe('number');
    // conn2 captured its generation strictly after #1 captured + after the
    // closeAll bump, so conn2.generation > #1's captured generation.
    expect(conn2.generation).toBeGreaterThan(1);
  });
});

// ---------------------------------------------------------------------------
// 4. #lifecycleGeneration does NOT interfere with #connectPromises dedup
//
// G3 (generation) is orthogonal to the concurrent-connect dedup
// (external-mcp-manager.mjs:124-136). Two simultaneous same-server connects
// still resolve to the SAME connection. This is a regression fence.
// ---------------------------------------------------------------------------

describe('lifecycleGeneration does NOT interfere with #connectPromises dedup', () => {
  it('two simultaneous connect() calls for the same server resolve to one connection', async () => {
    const mgr = makeManager();

    // Hang client.connect so both connect() calls overlap inside #doConnect.
    const gate = makeDeferred();
    mocks.mockConnect.mockReturnValueOnce(gate.promise);

    const p1 = mgr.connect('git');
    const p2 = mgr.connect('git');

    gate.resolve();
    const [conn1, conn2] = await Promise.all([p1, p2]);

    // Same generation, same object — the dedup short-circuited #2 onto #1's
    // in-flight promise; G3 did not split them.
    expect(conn1).toBe(conn2);
    expect(conn1.generation).toBe(conn2.generation);
  });

  it('the dedup means client.connect() runs exactly once for two concurrent calls', async () => {
    const mgr = makeManager();

    const gate = makeDeferred();
    mocks.mockConnect.mockReturnValueOnce(gate.promise);

    const p1 = mgr.connect('git');
    const p2 = mgr.connect('git');

    gate.resolve();
    await Promise.all([p1, p2]);

    // Only ONE underlying SDK handshake — #2 deduped onto #1's promise.
    expect(mocks.mockConnect).toHaveBeenCalledTimes(1);
  });

  it('a single generation is consumed by a deduped concurrent connect pair', async () => {
    const mgr = makeManager();

    // First, a baseline connect to anchor the generation counter.
    const baseline = await mgr.connect('git');
    await mgr.disconnect('git');

    // Two concurrent connects — they should share ONE generation bump.
    const gate = makeDeferred();
    mocks.mockConnect.mockReturnValueOnce(gate.promise);
    const p1 = mgr.connect('git');
    const p2 = mgr.connect('git');
    gate.resolve();
    const [c1, c2] = await Promise.all([p1, p2]);

    // Exactly one increment past the baseline — the deduped second caller did
    // not consume a separate generation.
    expect(c1.generation).toBe(baseline.generation + 1);
    expect(c2.generation).toBe(baseline.generation + 1);
  });
});
