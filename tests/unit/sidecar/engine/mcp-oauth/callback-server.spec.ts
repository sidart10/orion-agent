/**
 * CallbackServer unit tests (IMPL-004 — WFS-mcp-http-oauth-full-setup).
 *
 * Covers the convergence criteria for the OAuth callback HTTP server:
 *   - PORT 19876 EXACTLY (no scan loop, no env override)
 *   - 127.0.0.1 ONLY bind (loopback)
 *   - Happy path: GET /callback?code=X&state=Y resolves the matching waiter
 *   - CSRF: mismatched state rejects (no waiter resolved, no leak)
 *   - Timeout: rejects with OAUTH_CALLBACK_TIMEOUT, clears entry
 *   - Multiplex: multiple concurrent flows demuxed by state parameter
 *   - stop() releases the port (rebind succeeds)
 *   - Success HTML auto-closes browser via setTimeout window.close()
 *   - ISS-006 Option A (D8): EADDRINUSE on 19876 throws McpToolError with
 *     code='OAUTH_CALLBACK_PORT_HELD' and a message containing 'Claude Code',
 *     'Cursor', and '19876'. NO fallback to 19877+.
 *
 * The .mjs default-arg shapes (`{ log } = {}`, `code = null`, …) cause TS to
 * infer option types as `null | undefined`, which would reject the assertion
 * accessors. We import via wildcard + `as any` (same pattern as
 * `mcp-bridge.spec.ts`) so the tests assert real runtime behavior without
 * fighting TS over .mjs type inference.
 */
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { AddressInfo } from 'node:net';

import * as cb from '../../../../../src-tauri/sidecar/engine/mcp-oauth/callback-server.mjs';
import * as mcpBridge from '../../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';

const { CallbackServer, OAUTH_CALLBACK_PORT, OAUTH_CALLBACK_REDIRECT_URI } =
  cb as any;
const { McpToolError } = mcpBridge as any;

const PORT = 19876;
const HOST = '127.0.0.1';

/**
 * vitest runs both the `unit` and `xstate-tests` projects against this spec
 * (the global `include` in vitest.config.ts matches `**\/*.spec.ts`).
 * Every test here binds the pinned port 19876, which collides when both
 * projects run in parallel. Gate the port-bound suites to the `unit` project
 * only. Pure-logic assertions (constants) run everywhere.
 *
 * Detection: `__vitest_worker__.config.name` is `'unit'` or `'xstate-tests'`.
 */
function isUnitProject(): boolean {
  const worker = (globalThis as any).__vitest_worker__;
  return worker?.config?.name === 'unit';
}
const describeUnit = isUnitProject() ? describe : describe.skip;

/** Issue a GET against the running callback server and resolve to the response shape. */
function getCallback(
  path: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: HOST, port: PORT, path, method: 'GET' },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode || 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/**
 * Stop a server gracefully even if some sockets are lingering.
 * Returns a promise that always resolves so afterEach can fall through cleanly.
 */
function safeClose(s: Server): Promise<void> {
  return new Promise((resolve) => {
    s.close(() => resolve());
    setTimeout(() => resolve(), 200).unref();
  });
}

describe('CallbackServer — exported constants', () => {
  it('OAUTH_CALLBACK_PORT === 19876 (pinned, no env override)', () => {
    expect(OAUTH_CALLBACK_PORT).toBe(19876);
  });

  it('OAUTH_CALLBACK_REDIRECT_URI is the single fixed redirect_uri (D8 Option A)', () => {
    expect(OAUTH_CALLBACK_REDIRECT_URI).toBe('http://localhost:19876/callback');
  });
});

describeUnit('CallbackServer — start / stop lifecycle', () => {
  let server: any;

  afterEach(async () => {
    if (server) {
      await server.stop();
      server = null;
    }
  });

  it('start() resolves to 19876 and binds 127.0.0.1 ONLY (loopback)', async () => {
    server = new CallbackServer({ log: () => {} });
    const port = await server.start();

    expect(port).toBe(19876);
    expect(server.isListening).toBe(true);

    // Verify the bind address is 127.0.0.1 (not 0.0.0.0 / ::).
    // Reach into the underlying http.Server to inspect address().
    const inner: Server | null = server._server;
    expect(inner).toBeTruthy();
    const addr = inner!.address() as AddressInfo;
    expect(addr.address).toBe('127.0.0.1');
    expect(addr.port).toBe(19876);
  });

  it('start() is idempotent — second call resolves to 19876 without rebinding', async () => {
    server = new CallbackServer({ log: () => {} });
    const port1 = await server.start();
    const port2 = await server.start();
    expect(port1).toBe(19876);
    expect(port2).toBe(19876);
    expect(server.isListening).toBe(true);
  });

  it('stop() releases port 19876 — a fresh CallbackServer can rebind', async () => {
    server = new CallbackServer({ log: () => {} });
    await server.start();
    await server.stop();
    expect(server.isListening).toBe(false);

    // A second instance should be able to claim the port.
    const second = new CallbackServer({ log: () => {} });
    const port = await second.start();
    expect(port).toBe(19876);
    await second.stop();
  });
});

describeUnit('CallbackServer — EADDRINUSE on 19876 (ISS-006 Option A: fail loud, NO port scan)', () => {
  let stub: Server | null = null;

  afterEach(async () => {
    if (stub) {
      await safeClose(stub);
      stub = null;
    }
  });

  it('throws McpToolError with code OAUTH_CALLBACK_PORT_HELD when 19876 is taken — does NOT scan to 19877+', async () => {
    // Occupy 19876 with a stub HTTP server first.
    stub = createServer(() => {});
    await new Promise<void>((resolve, reject) => {
      stub!.once('error', reject);
      stub!.listen(PORT, HOST, () => resolve());
    });

    const server = new CallbackServer({ log: () => {} });

    let caught: any = null;
    try {
      await server.start();
    } catch (e) {
      caught = e;
    }

    // start() must throw — NOT scan to 19877+.
    expect(caught).not.toBeNull();
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_CALLBACK_PORT_HELD');
    expect(caught.source).toBe('mcp-oauth');
    expect(caught.retryable).toBe(true);

    // Convergence criterion #11: error message must name the typical port
    // holders so the UI can render an actionable banner.
    expect(caught.message).toContain('Claude Code');
    expect(caught.message).toContain('Cursor');
    expect(caught.message).toContain('19876');

    // The cause is the original EADDRINUSE error from Node.
    expect(caught.cause).toBeTruthy();
    expect((caught.cause as any).code).toBe('EADDRINUSE');

    // After the failure, isListening must remain false (no zombie listener).
    expect(server.isListening).toBe(false);
  });

  it(
    'D8 Option A: start() does NOT attempt port 19877 after EADDRINUSE on 19876 (no scan loop)',
    async () => {
      // Occupy 19876.
      stub = createServer(() => {});
      await new Promise<void>((resolve, reject) => {
        stub!.once('error', reject);
        stub!.listen(PORT, HOST, () => resolve());
      });

      // Also try to occupy 19877 to ensure that if the server attempted to fall
      // back to it we'd see EADDRINUSE on 19877 too (rather than a successful
      // listen). If start() attempts 19877, it would throw a SECOND
      // OAUTH_CALLBACK_PORT_HELD with cause.code === 'EADDRINUSE' against 19877.
      // If start() does NOT attempt 19877, the first throw is the only one and
      // 19877 remains free (which we can verify by binding to it ourselves
      // afterwards — no conflict).
      const server = new CallbackServer({ log: () => {} });
      let caught: any = null;
      try {
        await server.start();
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(McpToolError);
      expect(caught.code).toBe('OAUTH_CALLBACK_PORT_HELD');

      // Verify 19877 is still bindable — proves the server did not attempt to
      // claim 19877 as a fallback (D8 Option A: pinned, no scan).
      const probe = createServer(() => {});
      try {
        await new Promise<void>((resolve, reject) => {
          probe.once('error', reject);
          probe.listen(19877, HOST, () => resolve());
        });
        expect((probe.address() as AddressInfo).port).toBe(19877);
      } finally {
        await safeClose(probe);
      }

      // The CallbackServer instance state remains 'not listening'.
      expect(server.isListening).toBe(false);
    },
  );
});

describeUnit('CallbackServer — request handling', () => {
  let server: any;

  beforeAll(async () => {
    server = new CallbackServer({ log: () => {} });
    await server.start();
  });

  afterAll(async () => {
    if (server) await server.stop();
  });

  it('happy path: GET /callback?code=X&state=Y resolves the matching waiter', async () => {
    const state = 'state-happy-' + Math.random().toString(36).slice(2);
    const waitP = server.waitForCallback(state, 5_000);

    const res = await getCallback(
      `/callback?code=auth-code-abc&state=${encodeURIComponent(state)}`,
    );

    expect(res.status).toBe(200);
    // Convergence criterion #9: success HTML auto-closes browser via setTimeout window.close().
    expect(res.body).toMatch(/Authorization successful/i);
    expect(res.body).toMatch(/setTimeout\(function\(\)\{window\.close\(\);\}/);

    const result = await waitP;
    expect(result.code).toBe('auth-code-abc');
    expect(result.state).toBe(state);
  });

  it('CSRF / mismatched state: callback for unknown state returns 400 and does NOT resolve any waiter', async () => {
    const realState = 'real-state-' + Math.random().toString(36).slice(2);
    const waitP = server.waitForCallback(realState, 1_000);
    waitP.catch(() => {}); // suppress synchronous unhandled-rejection window

    // Send a callback with a state that is NOT registered.
    const res = await getCallback('/callback?code=xxx&state=imposter-state');
    expect(res.status).toBe(400);
    expect(res.body).toMatch(/State mismatch/i);

    // The legitimate waiter must still time out (not resolve from the imposter
    // request). This is the multiplex isolation guarantee.
    let timedOut = false;
    try {
      await waitP;
    } catch (e: any) {
      timedOut = e.code === 'OAUTH_CALLBACK_TIMEOUT';
    }
    expect(timedOut).toBe(true);
  });

  it('timeout: waitForCallback rejects with OAUTH_CALLBACK_TIMEOUT and cleans the entry', async () => {
    const state = 'timeout-state-' + Math.random().toString(36).slice(2);
    const start = Date.now();

    let caught: any = null;
    try {
      await server.waitForCallback(state, 50);
    } catch (e) {
      caught = e;
    }

    const elapsed = Date.now() - start;
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_CALLBACK_TIMEOUT');
    // Allow some scheduler jitter — testTimeout is enforced separately.
    expect(elapsed).toBeGreaterThanOrEqual(20);

    // Entry must be cleared so the same state can be re-registered later
    // without tripping the duplicate-state guard.
    const reusable = server.waitForCallback(state, 50);
    let secondCaught: any = null;
    try {
      await reusable;
    } catch (e) {
      secondCaught = e;
    }
    expect(secondCaught.code).toBe('OAUTH_CALLBACK_TIMEOUT');
  });

  it('multiplex: two concurrent flows resolve independently by state parameter', async () => {
    const stateA = 'multiplex-A-' + Math.random().toString(36).slice(2);
    const stateB = 'multiplex-B-' + Math.random().toString(36).slice(2);

    const waitA = server.waitForCallback(stateA, 5_000);
    const waitB = server.waitForCallback(stateB, 5_000);

    // Resolve B first — A must still be pending.
    await getCallback(
      `/callback?code=code-B&state=${encodeURIComponent(stateB)}`,
    );
    const resultB = await waitB;
    expect(resultB).toEqual({ code: 'code-B', state: stateB });

    // Now resolve A.
    await getCallback(
      `/callback?code=code-A&state=${encodeURIComponent(stateA)}`,
    );
    const resultA = await waitA;
    expect(resultA).toEqual({ code: 'code-A', state: stateA });
  });

  it('error response from auth server: ?error=access_denied rejects the waiter', async () => {
    const state = 'err-state-' + Math.random().toString(36).slice(2);
    const waitP = server.waitForCallback(state, 5_000);
    // Attach a no-op catch synchronously so Node doesn't fire
    // 'unhandledRejection' between the HTTP handler's reject() and the
    // test's `await waitP` below. The await still rethrows.
    waitP.catch(() => {});

    await getCallback(
      `/callback?error=access_denied&error_description=user+declined&state=${encodeURIComponent(state)}`,
    );

    let caught: any = null;
    try {
      await waitP;
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_AUTHORIZATION_DENIED');
    expect(caught.message).toMatch(/access_denied/);
  });

  it('duplicate state registration is rejected loudly (caller bug guard)', async () => {
    const state = 'dup-state-' + Math.random().toString(36).slice(2);
    // Register but don't await — keeps it pending.
    const first = server.waitForCallback(state, 5_000);
    first.catch(() => {}); // safety in case of unexpected reject path

    const dup = server.waitForCallback(state, 5_000);
    dup.catch(() => {}); // synchronous reject — suppress unhandled

    let caught: any = null;
    try {
      await dup;
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_CALLBACK_DUPLICATE_STATE');

    // Resolve the first so the test doesn't leak.
    await getCallback(
      `/callback?code=cleanup-code&state=${encodeURIComponent(state)}`,
    );
    await first;
  });

  it('rejects non-GET methods with 405', async () => {
    const res: { status: number; body: string } = await new Promise(
      (resolve, reject) => {
        const req = httpRequest(
          { host: HOST, port: PORT, path: '/callback', method: 'POST' },
          (r) => {
            const chunks: Buffer[] = [];
            r.on('data', (c) => chunks.push(c));
            r.on('end', () =>
              resolve({
                status: r.statusCode || 0,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      },
    );
    expect(res.status).toBe(405);
  });

  it('rejects unknown paths with 404', async () => {
    const res = await getCallback('/not-the-callback');
    expect(res.status).toBe(404);
  });

  it('cancelWaiter() removes a pending entry and clears its timer', async () => {
    const state = 'cancel-state-' + Math.random().toString(36).slice(2);

    // Register a waiter — long timeout so it doesn't resolve on its own.
    const waitP = server.waitForCallback(state, 30_000);
    waitP.catch(() => {}); // orphan after cancelWaiter; suppress
    const removed = server.cancelWaiter(state);
    expect(removed).toBe(true);

    // Re-registering the same state must succeed (entry was cleared).
    const reusable = server.waitForCallback(state, 50);
    let caught: any = null;
    try {
      await reusable;
    } catch (e) {
      caught = e;
    }
    expect(caught.code).toBe('OAUTH_CALLBACK_TIMEOUT');

    // The original waitP still hangs because cancelWaiter does NOT
    // resolve/reject — it only removes the entry. The Promise is now an
    // unresolvable orphan, which is the documented contract. We don't await
    // it (vitest would hang). The test ends and the promise is GC'd.
    void waitP;
  });
});

describeUnit('CallbackServer — stop() drains pending waiters', () => {
  it('stop() rejects every pending waiter with OAUTH_CALLBACK_SERVER_STOPPED', async () => {
    const server = new CallbackServer({ log: () => {} });
    await server.start();

    const stateA = 'drain-A-' + Math.random().toString(36).slice(2);
    const stateB = 'drain-B-' + Math.random().toString(36).slice(2);
    const a = server.waitForCallback(stateA, 30_000);
    const b = server.waitForCallback(stateB, 30_000);
    a.catch(() => {});
    b.catch(() => {});

    await server.stop();

    let caughtA: any, caughtB: any;
    try { await a; } catch (e) { caughtA = e; }
    try { await b; } catch (e) { caughtB = e; }

    expect(caughtA).toBeInstanceOf(McpToolError);
    expect(caughtA.code).toBe('OAUTH_CALLBACK_SERVER_STOPPED');
    expect(caughtB).toBeInstanceOf(McpToolError);
    expect(caughtB.code).toBe('OAUTH_CALLBACK_SERVER_STOPPED');
  });
});
