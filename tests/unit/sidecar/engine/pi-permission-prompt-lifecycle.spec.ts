/**
 * Pi permission prompt lifecycle — production-shaped seam test (#587 Phase A).
 *
 * Exercises the wrapped-tool execution boundary with the REAL pending
 * registry (`permissions/pending.mjs`) and answers every prompt through the
 * same handler the Rust→Node wire uses (`handlePermissionResponse`) with the
 * payload Rust actually sends: `{ type, requestId, allowed, message }`.
 *
 * The suites that previously mocked `waitForPermissionResponse` to resolve
 * `{ decision: 'allow' }` — a shape no producer ever emitted — are why the
 * Allow-click-equals-deny defect (B1) shipped green. Nothing here mocks the
 * response shape.
 *
 * Also pins:
 *   B2 — every middleware prompt registers its owning query, and the real
 *        `Interrupt` handler sweeps those prompts immediately.
 *   B5 — the Pi tool-call id reaches the permissionRequest event as `toolId`.
 *   B6 — the access profile reaches the event as `accessMode`.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: vi.fn(),
  log: vi.fn(),
  debugLog: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/query/active-queries.mjs', () => ({
  pauseLockTimer: vi.fn(),
  resumeLockTimer: vi.fn(),
  getActiveQuery: vi.fn(() => null),
  deleteActiveQuery: vi.fn(),
}));

import { wrapWithPermission } from '../../../../src-tauri/sidecar/engine/pi-permission-middleware.mjs';
import {
  cleanupPending,
  handlePermissionResponse,
} from '../../../../src-tauri/sidecar/permissions/pending.mjs';
import { handleInterrupt } from '../../../../src-tauri/sidecar/query/interrupts.mjs';

type EmittedPermissionRequest = {
  type: string;
  id: string;
  requestId: string;
  toolId: string | null;
  toolName: string;
  accessMode: string;
  conversationId: string | null;
};

type ToolResult = {
  content?: Array<{ type: string; text: string }>;
  details?: { denied?: boolean; reason?: string };
};

const EXECUTED: ToolResult = { content: [{ type: 'text', text: 'EXECUTED' }] };

function makeExternalMcpTool(name = 'mcp__ext__send') {
  const execute = vi.fn(async () => EXECUTED);
  return {
    execute,
    tool: {
      name,
      label: name,
      description: 'external connector tool',
      parameters: { type: 'object', properties: {} },
      execute,
    },
  };
}

function makeOpts(overrides: Record<string, unknown> = {}) {
  const emit = vi.fn();
  return {
    emit,
    opts: {
      emit,
      getRequestId: () => 'query-1',
      accessMode: 'sandboxed',
      activeRules: [],
      projectPath: '/workspace/project',
      userAvailable: true,
      conversationId: 'conv-1',
      log: vi.fn(),
      canUseTool: undefined,
      internalServers: new Set<string>(['orion', 'canvas']),
      externallyDefinedServers: new Set<string>(['ext']),
      ...overrides,
    } as Parameters<typeof wrapWithPermission>[1],
  };
}

function lastEmittedRequest(emit: ReturnType<typeof vi.fn>): EmittedPermissionRequest {
  const calls = emit.mock.calls.filter(([event]) => event?.type === 'permissionRequest');
  expect(calls.length).toBeGreaterThan(0);
  return calls[calls.length - 1][0] as EmittedPermissionRequest;
}

/** Let the wrapped execute() reach its await on the pending waiter. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function runWrapped(
  wrapped: unknown,
  toolCallId: string | undefined,
  params: unknown = {},
): Promise<ToolResult> {
  return (wrapped as {
    execute: (id: string | undefined, p: unknown, s: undefined, u: unknown, c: unknown) => Promise<ToolResult>;
  }).execute(toolCallId, params, undefined, () => {}, {});
}

describe('Pi permission prompt lifecycle (production wire shapes)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(() => {
    cleanupPending();
  });

  it('B1: a production `allowed: true` response runs the tool', async () => {
    const { tool, execute } = makeExternalMcpTool();
    const { emit, opts } = makeOpts();
    const wrapped = wrapWithPermission(tool as never, opts);

    const pending = runWrapped(wrapped, 'toolu_01', { channel: 'general' });
    await settle();
    const request = lastEmittedRequest(emit);

    expect(
      handlePermissionResponse({
        type: 'permissionResponse',
        requestId: request.requestId,
        allowed: true,
        message: null,
      }),
    ).toBe(true);

    const result = await pending;
    expect(result).toEqual(EXECUTED);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toBe('toolu_01');
  });

  it('B1: a production `allowed: false` response denies gracefully with the user message', async () => {
    const { tool, execute } = makeExternalMcpTool();
    const { emit, opts } = makeOpts();
    const wrapped = wrapWithPermission(tool as never, opts);

    const pending = runWrapped(wrapped, 'toolu_02');
    await settle();
    const request = lastEmittedRequest(emit);

    handlePermissionResponse({
      type: 'permissionResponse',
      requestId: request.requestId,
      allowed: false,
      message: 'User denied',
    });

    const result = await pending;
    expect(result.details).toMatchObject({ denied: true, reason: 'user_denied' });
    expect(result.content?.[0]?.text).toBe('User denied');
    expect(execute).not.toHaveBeenCalled();
  });

  it('B1 compat: the legacy `decision: "allow"` alias is still honoured', async () => {
    const { tool, execute } = makeExternalMcpTool();
    const { emit, opts } = makeOpts();
    const wrapped = wrapWithPermission(tool as never, opts);

    const pending = runWrapped(wrapped, 'toolu_03');
    await settle();
    const request = lastEmittedRequest(emit);

    handlePermissionResponse({ requestId: request.requestId, decision: 'allow' });

    expect(await pending).toEqual(EXECUTED);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('a duplicate or late response is ignored and never re-executes the tool', async () => {
    const { tool, execute } = makeExternalMcpTool();
    const { emit, opts } = makeOpts();
    const wrapped = wrapWithPermission(tool as never, opts);

    const pending = runWrapped(wrapped, 'toolu_04');
    await settle();
    const request = lastEmittedRequest(emit);

    const first = handlePermissionResponse({ requestId: request.requestId, allowed: true, message: null });
    await pending;
    const second = handlePermissionResponse({ requestId: request.requestId, allowed: true, message: null });

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('B5/B6: the emitted event carries the Pi tool-call id and the access profile', async () => {
    const { tool } = makeExternalMcpTool();
    const { emit, opts } = makeOpts({ accessMode: 'sandboxed' });
    const wrapped = wrapWithPermission(tool as never, opts);

    const pending = runWrapped(wrapped, 'toolu_05');
    await settle();
    const request = lastEmittedRequest(emit);

    expect(request).toMatchObject({
      type: 'permissionRequest',
      id: 'query-1',
      toolId: 'toolu_05',
      toolName: 'mcp__ext__send',
      accessMode: 'sandboxed',
      conversationId: 'conv-1',
    });

    handlePermissionResponse({ requestId: request.requestId, allowed: false, message: null });
    await pending;
  });

  it('B5: an uncorrelated prompt declares `toolId: null` rather than inventing an id', async () => {
    const { tool } = makeExternalMcpTool();
    const { emit, opts } = makeOpts();
    const wrapped = wrapWithPermission(tool as never, opts);

    const pending = runWrapped(wrapped, undefined);
    await settle();
    const request = lastEmittedRequest(emit);
    expect(request.toolId).toBeNull();

    handlePermissionResponse({ requestId: request.requestId, allowed: false, message: null });
    await pending;
  });

  it('B2: the real Interrupt handler sweeps the pending prompt of its own query', async () => {
    const { tool, execute } = makeExternalMcpTool();
    const { emit, opts } = makeOpts({ getRequestId: () => 'query-interrupted' });
    const wrapped = wrapWithPermission(tool as never, opts);

    const pending = runWrapped(wrapped, 'toolu_06');
    await settle();
    const request = lastEmittedRequest(emit);

    // The Rust registry sends `{ type: "interrupt", id }` on cancel — no
    // synthetic `cancel` command exists on that route.
    await handleInterrupt({ type: 'interrupt', id: 'query-interrupted' });

    const result = await pending;
    expect(result.details).toMatchObject({ denied: true, reason: 'user_denied' });
    expect(execute).not.toHaveBeenCalled();

    // A late Allow for the swept prompt must do nothing.
    expect(handlePermissionResponse({ requestId: request.requestId, allowed: true, message: null })).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it('B2: interrupting one query leaves another query\'s prompt answerable', async () => {
    const a = makeExternalMcpTool('mcp__ext__a');
    const b = makeExternalMcpTool('mcp__ext__b');
    const aCtx = makeOpts({ getRequestId: () => 'query-a', conversationId: 'conv-a' });
    const bCtx = makeOpts({ getRequestId: () => 'query-b', conversationId: 'conv-b' });
    const wrappedA = wrapWithPermission(a.tool as never, aCtx.opts);
    const wrappedB = wrapWithPermission(b.tool as never, bCtx.opts);

    const pendingA = runWrapped(wrappedA, 'toolu_a');
    const pendingB = runWrapped(wrappedB, 'toolu_b');
    await settle();
    const requestB = lastEmittedRequest(bCtx.emit);

    await handleInterrupt({ type: 'interrupt', id: 'query-a' });
    expect((await pendingA).details).toMatchObject({ denied: true });
    expect(a.execute).not.toHaveBeenCalled();

    expect(handlePermissionResponse({ requestId: requestB.requestId, allowed: true, message: null })).toBe(true);
    expect(await pendingB).toEqual(EXECUTED);
    expect(b.execute).toHaveBeenCalledTimes(1);
  });
});
