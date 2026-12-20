/**
 * IMPL-019c — tools.invoke handler tests.
 *
 * Covers createInvokeToolHandler (the iframe -> parent -> sidecar direction)
 * via a mocked invokeToolFn (the canvasBridgeToolCall IPC seam). Asserts:
 *   - happy path: an approved tool call returns { ok:true, result }
 *   - denial path: a canUseTool denial maps to a `denied` BridgeError
 *   - schema rejection on bad input (invalidInput)
 *   - IPC error (incl. the explicit 'no active canUseTool for conversation'
 *     lookup-miss) propagated as an `internal` BridgeError — NEVER silently
 *     allowed (the Codex #4152 mitigation)
 *   - latency tracking: invokeToolFn is awaited (measurable round-trip)
 *   - invokeToolFn receives the right coordinates (tool/args/sessionId/convId)
 *   - createParentEndpoint wiring: tools.invoke LIVE only when invokeToolFn is
 *     supplied; a stub (notImplemented) when it is absent
 *
 * There is NO renderer-side canUseTool — the permission decision happens in the
 * sidecar against the SAME bound function the SDK query uses (FIND-001/003).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  createInvokeToolHandler,
  type ToolsHandlerDeps,
  type InvokeToolFn,
} from '@/lib/canvas/bridge/handlers';
import { createParentEndpoint } from '@/lib/canvas/bridge';
import { createStateStore } from '@/lib/canvas/bridge/state-store';
import { createEventEmitter } from '@/lib/canvas/bridge/event-emitter';
import { resetApprovalsForTests } from '@/lib/canvas/bridge/policy';
import { IDBFactory } from 'fake-indexeddb';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SESSION = 'conv-abc';
const CONVERSATION = 'conv-abc';
const VAULT_ROOT = '/Users/test/Orion/vaults/uid-123';

// IMPL-021: tools.invoke is DEFAULT_DENY and gated PER-TOOLNAME. These tests
// exercise the IMPL-019c IPC seam, so they supply an auto-approve
// `requestApproval` so the policy gate is satisfied and the IPC logic runs.
// (The fail-closed + per-toolName re-prompt behavior is covered by policy.spec.ts.)
const autoApprove = async () => true;

beforeEach(() => resetApprovalsForTests());

function makeDeps(invokeToolFn: InvokeToolFn): ToolsHandlerDeps {
  return {
    sessionId: SESSION,
    conversationId: CONVERSATION,
    invokeToolFn,
    requestApproval: autoApprove,
  };
}

// ---------------------------------------------------------------------------
// createInvokeToolHandler
// ---------------------------------------------------------------------------

describe('createInvokeToolHandler (IMPL-019c)', () => {
  it('happy path: approved tool call returns { ok:true, result }', async () => {
    const invokeToolFn = vi.fn(async () => ({ approved: true, updatedInput: { category: 'images' } }));
    const handler = createInvokeToolHandler(makeDeps(invokeToolFn));

    const out = await handler({ name: 'mcp__canvas__list_media', args: { category: 'images' } });

    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.result).toEqual({ approved: true, updatedInput: { category: 'images' } });
    }
    expect(invokeToolFn).toHaveBeenCalledTimes(1);
  });

  it('passes the right coordinates (tool/args/sessionId/conversationId) to invokeToolFn', async () => {
    const invokeToolFn = vi.fn(async () => ({ approved: true }));
    const handler = createInvokeToolHandler(makeDeps(invokeToolFn));

    await handler({ name: 'mcp__canvas__canvas', args: { action: 'html' } });

    expect(invokeToolFn).toHaveBeenCalledWith({
      tool: 'mcp__canvas__canvas',
      args: { action: 'html' },
      sessionId: SESSION,
      conversationId: CONVERSATION,
    });
  });

  it('defaults args to {} when omitted', async () => {
    const invokeToolFn = vi.fn(async () => ({ approved: true }));
    const handler = createInvokeToolHandler(makeDeps(invokeToolFn));

    await handler({ name: 'mcp__canvas__list_media' });

    expect(invokeToolFn).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'mcp__canvas__list_media', args: {} }),
    );
  });

  it('denial path: a canUseTool denial maps to a `denied` BridgeError', async () => {
    const invokeToolFn = vi.fn(async () => {
      throw new Error('User denied permission');
    });
    const handler = createInvokeToolHandler(makeDeps(invokeToolFn));

    const out = await handler({ name: 'mcp__canvas__canvas', args: {} });

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('denied');
  });

  it('schema rejection on bad input (empty tool name -> invalidInput)', async () => {
    const invokeToolFn = vi.fn(async () => ({ approved: true }));
    const handler = createInvokeToolHandler(makeDeps(invokeToolFn));

    // Empty name violates ToolNameSchema min(1).
    const out = await handler({ name: '', args: {} } as never);

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
    // The handler must NOT reach the IPC seam on a schema failure.
    expect(invokeToolFn).not.toHaveBeenCalled();
  });

  it('lookup-miss IPC error is surfaced as `internal` (NEVER a silent allow)', async () => {
    // The sidecar throws this verbatim when no active canUseTool exists for the
    // conversation. The renderer handler must surface it as a non-ok result.
    const invokeToolFn = vi.fn(async () => {
      throw new Error('no active canUseTool for conversation');
    });
    const handler = createInvokeToolHandler(makeDeps(invokeToolFn));

    const out = await handler({ name: 'mcp__canvas__list_media', args: {} });

    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.code).toBe('internal');
      expect(out.error.message).toContain('no active canUseTool for conversation');
    }
  });

  it('generic IPC error propagated as an `internal` BridgeError', async () => {
    const invokeToolFn = vi.fn(async () => {
      throw new Error('sidecar channel closed');
    });
    const handler = createInvokeToolHandler(makeDeps(invokeToolFn));

    const out = await handler({ name: 'mcp__canvas__canvas', args: {} });

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('internal');
  });

  it('latency: invokeToolFn is awaited (measurable round-trip)', async () => {
    const invokeToolFn = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 5));
      return { approved: true };
    });
    const handler = createInvokeToolHandler(makeDeps(invokeToolFn));

    const t0 = performance.now();
    const out = await handler({ name: 'mcp__canvas__list_media', args: {} });
    const elapsed = performance.now() - t0;

    expect(out.ok).toBe(true);
    // The handler genuinely awaits the IPC seam (not a fire-and-forget).
    expect(elapsed).toBeGreaterThanOrEqual(4);
  });
});

// ---------------------------------------------------------------------------
// createParentEndpoint wiring — tools.invoke
// ---------------------------------------------------------------------------

describe('createParentEndpoint tools.invoke wiring (IMPL-019c)', () => {
  function liveDepsWithInvoke(invokeToolFn: InvokeToolFn) {
    return {
      vaultRoot: VAULT_ROOT,
      listMedia: async () => [],
      sessionId: SESSION,
      artifactId: 'artifact-1',
      stateStore: createStateStore({ indexedDB: new IDBFactory() }),
      eventEmitter: createEventEmitter(),
      invokeToolFn,
      // IMPL-021: auto-approve the bridge policy gate so tools.invoke runs.
      requestApproval: autoApprove,
    };
  }

  it('makes tools.invoke LIVE when invokeToolFn is supplied', async () => {
    const invokeToolFn = vi.fn(async () => ({ approved: true }));
    const endpoint = createParentEndpoint(liveDepsWithInvoke(invokeToolFn));

    const out = await endpoint.tools.invoke({ name: 'mcp__canvas__list_media', args: {} });

    expect(out.ok).toBe(true);
    expect(invokeToolFn).toHaveBeenCalledTimes(1);
  });

  it('routes invokeToolFn with conversationId = sessionId by default', async () => {
    const invokeToolFn = vi.fn(async () => ({ approved: true }));
    const endpoint = createParentEndpoint(liveDepsWithInvoke(invokeToolFn));

    await endpoint.tools.invoke({ name: 'mcp__canvas__canvas', args: {} });

    expect(invokeToolFn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: SESSION, conversationId: SESSION }),
    );
  });

  it('KEEPS tools.invoke as notImplemented when invokeToolFn is absent', async () => {
    const endpoint = createParentEndpoint({
      vaultRoot: VAULT_ROOT,
      listMedia: async () => [],
      sessionId: SESSION,
      artifactId: 'artifact-1',
      stateStore: createStateStore({ indexedDB: new IDBFactory() }),
      eventEmitter: createEventEmitter(),
      // no invokeToolFn
    });

    const out = await endpoint.tools.invoke({ name: 'mcp__canvas__list_media', args: {} });

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('notImplemented');
  });
});
