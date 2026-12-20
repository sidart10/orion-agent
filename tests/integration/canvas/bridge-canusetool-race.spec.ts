/**
 * IMPL-019c — bridge canUseTool race-window during query teardown (INTEGRATION).
 *
 * Per AMENDMENT 2026-05-03 A6. Asserts that when a concurrent
 * bridge.tools.invoke races the query-end cleanup (handler.mjs's finally calling
 * `unregisterBridgeCanUseTool(conversationId)`), the call resolves to EXACTLY
 * ONE of two safe outcomes — and NEVER silently default-allows (the regression
 * that would re-introduce the Codex #4152 anti-pattern):
 *
 *   (a) it succeeds against the STILL-registered bound ref, OR
 *   (b) it fails with the explicit error 'no active canUseTool for conversation'.
 *
 * Outcome (c) — a silent default-allow on a lookup miss — must NEVER happen.
 *
 * Determinism: we control the interleaving explicitly. The bound canUseTool is a
 * gated async fn whose resolution we release manually, so we can position the
 * unregister BEFORE the lookup (miss path) or AFTER the lookup (hit path) with
 * no reliance on wall-clock timing or fake timers.
 */

import { describe, it, expect, vi } from 'vitest';

import {
  registerBridgeCanUseTool,
  unregisterBridgeCanUseTool,
  handleCanvasBridgeToolCall,
} from '../../../src-tauri/sidecar/canvas/canvas-bridge-tool-call.mjs';

const CONVERSATION = 'conv-race-1';

type ToolResult = {
  type: string;
  id: string;
  ok: boolean;
  code?: string;
  message?: string;
  result?: unknown;
};

describe('bridge canUseTool race-window during teardown (IMPL-019c, A6)', () => {
  it('CASE (a): unregister fires AFTER the lookup -> succeeds against the still-registered ref', async () => {
    // A gated bound fn: it resolves only when we release it, so the lookup has
    // definitely happened (the handler captured the ref) before teardown runs.
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const boundCanUseTool = vi.fn(async () => {
      await gate; // hold the in-flight call open across the teardown
      return { behavior: 'allow', updatedInput: {} };
    });
    registerBridgeCanUseTool(CONVERSATION, boundCanUseTool);

    const emitted: ToolResult[] = [];
    // Start the bridge call. The handler resolves+captures the ref synchronously
    // (Map.get) BEFORE awaiting boundCanUseTool, so it is already holding the ref.
    const inFlight = handleCanvasBridgeToolCall(
      { id: 'race-a', tool: 'mcp__canvas__list_media', args: {}, conversationId: CONVERSATION },
      { emit: (e: object) => { emitted.push(e as ToolResult); } },
    );

    // Now the query ends — teardown deletes the registry entry. The in-flight
    // call already captured the ref, so it must still resolve against it.
    unregisterBridgeCanUseTool(CONVERSATION);

    // Release the gated decision and let the in-flight call finish.
    release();
    await inFlight;

    expect(emitted).toHaveLength(1);
    // Outcome (a): success against the captured ref.
    expect(emitted[0].ok).toBe(true);
    expect(emitted[0].code).toBeUndefined();
    expect(boundCanUseTool).toHaveBeenCalledTimes(1);
  });

  it('CASE (b): unregister fires BEFORE the lookup -> explicit miss error, NEVER a silent allow', async () => {
    const boundCanUseTool = vi.fn(async () => ({ behavior: 'allow', updatedInput: {} }));
    registerBridgeCanUseTool(CONVERSATION, boundCanUseTool);

    // Teardown wins the race: the registry entry is gone before the bridge call
    // performs its lookup.
    unregisterBridgeCanUseTool(CONVERSATION);

    const emitted: ToolResult[] = [];
    await handleCanvasBridgeToolCall(
      { id: 'race-b', tool: 'mcp__canvas__list_media', args: {}, conversationId: CONVERSATION },
      { emit: (e: object) => { emitted.push(e as ToolResult); } },
    );

    expect(emitted).toHaveLength(1);
    const out = emitted[0];
    // Outcome (b): explicit miss. NEVER (c) a silent default-allow.
    expect(out.ok).toBe(false);
    expect(out.code).toBe('no_active_canusetool');
    expect(out.message).toBe('no active canUseTool for conversation');
    // The bound fn was never reached — there was nothing registered to call.
    expect(boundCanUseTool).not.toHaveBeenCalled();
  });

  it('NEVER outcome (c): a lookup miss is always an explicit error, never an approval', async () => {
    // No registration at all for this conversation — the purest miss.
    const emitted: ToolResult[] = [];
    await handleCanvasBridgeToolCall(
      { id: 'race-c', tool: 'mcp__canvas__canvas', args: {}, conversationId: 'conv-never-registered' },
      { emit: (e: object) => { emitted.push(e as ToolResult); } },
    );

    const out = emitted[0];
    // The result is non-ok AND carries the explicit miss code — it is impossible
    // for a miss to be reported as ok:true (which would be the #4152 regression).
    expect(out.ok).toBe(false);
    expect(out.code).toBe('no_active_canusetool');
    expect(out).not.toMatchObject({ ok: true });
  });

  it('deterministic interleave: cleanup between two concurrent calls splits hit vs miss', async () => {
    // Two concurrent bridge calls. The first captures the ref (gated), then
    // teardown fires, then a SECOND call arrives and must miss explicitly.
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const boundCanUseTool = vi.fn(async () => {
      await gate;
      return { behavior: 'allow', updatedInput: {} };
    });
    registerBridgeCanUseTool(CONVERSATION, boundCanUseTool);

    const first: ToolResult[] = [];
    const inFlight = handleCanvasBridgeToolCall(
      { id: 'race-d1', tool: 'mcp__canvas__list_media', args: {}, conversationId: CONVERSATION },
      { emit: (e: object) => { first.push(e as ToolResult); } },
    );

    // Teardown between the two calls.
    unregisterBridgeCanUseTool(CONVERSATION);

    const second: ToolResult[] = [];
    await handleCanvasBridgeToolCall(
      { id: 'race-d2', tool: 'mcp__canvas__list_media', args: {}, conversationId: CONVERSATION },
      { emit: (e: object) => { second.push(e as ToolResult); } },
    );

    release();
    await inFlight;

    // First (captured the ref before teardown) -> hit/allow.
    expect(first[0].ok).toBe(true);
    // Second (arrived after teardown) -> explicit miss, never silent allow.
    expect(second[0].ok).toBe(false);
    expect(second[0].code).toBe('no_active_canusetool');
  });
});
