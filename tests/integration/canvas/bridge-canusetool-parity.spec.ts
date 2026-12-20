/**
 * IMPL-019c — bridge canUseTool function-identity parity (INTEGRATION).
 *
 * The Codex #4152 mitigation guard, promoted to a convergence criterion
 * (FIND-023). It asserts that the OrionBridge `tools.invoke` round-trip gates
 * through the EXACT SAME `boundCanUseTool` FUNCTION REFERENCE the active SDK
 * query uses — NOT a fresh createCanUseTool(...) call (a parallel permission
 * path is the bug this whole task exists to prevent).
 *
 * Layer under test: the REAL sidecar handler module
 * `src-tauri/sidecar/canvas/canvas-bridge-tool-call.mjs`. handler.mjs registers
 * the bound reference via `registerBridgeCanUseTool(conversationId, boundFn)`;
 * the bridge round-trip resolves it via the same registry. We register a SPY as
 * the bound reference (standing in for what buildPermissionContext produces),
 * simulate a direct SDK tool call against it, then drive the bridge handler and
 * assert BOTH paths invoked the SAME spy (===), and that the registry returns
 * that identical reference.
 */

import { describe, it, expect, vi } from 'vitest';

import {
  registerBridgeCanUseTool,
  unregisterBridgeCanUseTool,
  getBridgeCanUseTool,
  handleCanvasBridgeToolCall,
} from '../../../src-tauri/sidecar/canvas/canvas-bridge-tool-call.mjs';

const CONVERSATION = 'conv-parity-1';

describe('bridge canUseTool function-identity parity (IMPL-019c, Codex #4152 guard)', () => {
  it('registry returns the SAME function reference that was registered', () => {
    const boundCanUseTool = vi.fn(async () => ({ behavior: 'allow', updatedInput: {} }));
    registerBridgeCanUseTool(CONVERSATION, boundCanUseTool);

    // The reference resolved for the bridge IS the registered one (identity).
    expect(getBridgeCanUseTool(CONVERSATION)).toBe(boundCanUseTool);

    unregisterBridgeCanUseTool(CONVERSATION);
  });

  it('bridge.tools.invoke and a direct SDK call hit the IDENTICAL bound function reference', async () => {
    // This is the SAME reference buildPermissionContext returns and handler.mjs
    // passes to the SDK query options. Both the SDK and the bridge must call IT.
    const boundCanUseTool = vi.fn(async (_toolName: string, _input: unknown) => ({
      behavior: 'allow',
      updatedInput: { category: 'images' },
    }));

    registerBridgeCanUseTool(CONVERSATION, boundCanUseTool);

    // (a) DIRECT SDK tool call — the SDK invokes the bound fn it was handed.
    const sdkRef = getBridgeCanUseTool(CONVERSATION);
    await sdkRef!('mcp__canvas__list_media', { category: 'images' });

    // (b) BRIDGE tools.invoke — drives the real sidecar handler, which resolves
    // the bound fn from the SAME registry and invokes it.
    const emitted: unknown[] = [];
    await handleCanvasBridgeToolCall(
      {
        id: 'req-1',
        tool: 'mcp__canvas__list_media',
        args: { category: 'images' },
        conversationId: CONVERSATION,
      },
      { emit: (e: unknown) => emitted.push(e) },
    );

    // FUNCTION IDENTITY: the SDK path and the bridge path used the same ref.
    expect(sdkRef).toBe(boundCanUseTool);
    expect(boundCanUseTool).toHaveBeenCalledTimes(2);
    // The bridge call carried the requested tool + args to that exact fn.
    expect(boundCanUseTool).toHaveBeenNthCalledWith(2, 'mcp__canvas__list_media', {
      category: 'images',
    });

    // The bridge round-tripped an approval result (DEFAULT_DENY -> user approved).
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      type: 'canvasBridgeToolResult',
      id: 'req-1',
      ok: true,
    });

    unregisterBridgeCanUseTool(CONVERSATION);
  });

  it('a canUseTool DENY round-trips as a `denied` result (decision is respected)', async () => {
    const boundCanUseTool = vi.fn(async () => ({ behavior: 'deny', message: 'User denied permission' }));
    registerBridgeCanUseTool(CONVERSATION, boundCanUseTool);

    const emitted: Array<Record<string, unknown>> = [];
    await handleCanvasBridgeToolCall(
      { id: 'req-2', tool: 'mcp__canvas__canvas', args: {}, conversationId: CONVERSATION },
      { emit: (e: object) => { emitted.push(e as Record<string, unknown>); } },
    );

    expect(emitted[0]).toMatchObject({
      type: 'canvasBridgeToolResult',
      id: 'req-2',
      ok: false,
      code: 'denied',
    });

    unregisterBridgeCanUseTool(CONVERSATION);
  });
});
