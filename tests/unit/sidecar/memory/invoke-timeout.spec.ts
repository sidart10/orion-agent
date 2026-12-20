/**
 * TASK-003 (harden-pi-mcp-proxy-para-timeout) — invoke-bridge timeout ordering.
 *
 * The memory/PARA invoke bridge (src-tauri/sidecar/memory/invoke.mjs) must keep
 * its JS timeout STRICTLY ABOVE Rust's 8s memory-invoke ceiling (routing.rs) so
 * that a Rust 8s timeout surfaces its structured error ("Memory invoke timed out
 * after 8s ...") rather than this opaque JS "Invoke timeout" firing first.
 *
 * This spec locks:
 *   (a) the default JS timeout is 15s (no rejection before 15s; rejection AT 15s)
 *   (b) options.timeoutMs override is honored
 *   (c) the timeout Error message carries elapsedMs + the 8s-Rust note
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

async function loadBridge() {
  const { createInvokeBridge } = await import(
    '../../../../src-tauri/sidecar/memory/invoke.mjs'
  );
  return createInvokeBridge;
}

describe('createInvokeBridge timeout ordering (TASK-003)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('(a) default timeout is 15000ms — no rejection before 15s, rejects AT 15s', async () => {
    const createInvokeBridge = await loadBridge();
    const emit = vi.fn();
    const { invoke } = createInvokeBridge(emit);

    const promise = invoke('memory_search', { q: 'x' });
    // Attach a rejection handler immediately so the rejection is observed and
    // does not surface as an unhandled rejection.
    let settled = false;
    const tracked = promise.catch((err) => {
      settled = true;
      return err;
    });

    // The request was emitted to Rust.
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'invokeMemoryRequest', command: 'memory_search' }),
    );

    // Just before 15s: still pending.
    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);

    // At 15s: rejects.
    await vi.advanceTimersByTimeAsync(1);
    const err = await tracked;
    expect(settled).toBe(true);
    expect(err).toBeInstanceOf(Error);
  });

  it('(b) options.timeoutMs override is honored', async () => {
    const createInvokeBridge = await loadBridge();
    const emit = vi.fn();
    const { invoke } = createInvokeBridge(emit, { timeoutMs: 5_000 });

    const promise = invoke('para_list_entities', {});
    let settled = false;
    const tracked = promise.catch((err) => {
      settled = true;
      return err;
    });

    // Before 5s: pending.
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled).toBe(false);

    // At 5s: rejects (override beat the 15s default).
    await vi.advanceTimersByTimeAsync(1);
    await tracked;
    expect(settled).toBe(true);
  });

  it('(c) timeout Error message includes elapsedMs and the 8s-Rust note', async () => {
    const createInvokeBridge = await loadBridge();
    const emit = vi.fn();
    const { invoke } = createInvokeBridge(emit);

    const tracked = invoke('task_list', {}).catch((err) => err as Error);

    await vi.advanceTimersByTimeAsync(15_000);
    const err = (await tracked) as Error;

    expect(err).toBeInstanceOf(Error);
    // Command name is present.
    expect(err.message).toContain('task_list');
    // elapsedMs is reported (15000ms under fake timers).
    expect(err.message).toContain('15000ms');
    // The note references Rust's 8s ceiling / dropped reply.
    expect(err.message).toContain('8s');
    expect(err.message.toLowerCase()).toContain('reply likely dropped');
  });

  it('handleResult resolves before the timeout and clears the timer', async () => {
    const createInvokeBridge = await loadBridge();
    const emit = vi.fn();
    const { invoke, handleResult } = createInvokeBridge(emit);

    let capturedId: string | undefined;
    emit.mockImplementation((cmd: { id: string }) => {
      capturedId = cmd.id;
    });

    const tracked = invoke('para_list_inbox', {});
    expect(capturedId).toBeDefined();

    // Rust replies well before the 15s deadline.
    handleResult({ id: capturedId, result: [{ ok: true }] });
    const value = await tracked;
    expect(value).toEqual([{ ok: true }]);

    // Advancing past the old deadline must NOT throw / double-settle.
    await vi.advanceTimersByTimeAsync(20_000);
  });

  it('passes options.log and emits round-trip timing on success', async () => {
    const createInvokeBridge = await loadBridge();
    const emit = vi.fn();
    const log = vi.fn();
    let capturedId: string | undefined;
    emit.mockImplementation((cmd: { id: string }) => {
      capturedId = cmd.id;
    });

    const { invoke, handleResult } = createInvokeBridge(emit, { log });
    const tracked = invoke('memory_search', { q: 'y' });

    // request-sent line logged.
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('request-sent'),
    );

    handleResult({ id: capturedId, result: [] });
    await tracked;

    // reply-received timing line logged.
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('reply-received'),
    );
  });
});
