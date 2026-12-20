/**
 * Memory Invoke Bridge Tests
 *
 * Tests the invoke bridge that allows MCP tool handlers in the Node.js sidecar
 * to call Rust memory functions via the sidecar IPC protocol.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('Memory Invoke Bridge', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('T0A: invoke sends request and resolves on result', async () => {
    const mockEmit = vi.fn();
    const { createInvokeBridge } = await import(
      '../../../src-tauri/sidecar/memory/invoke.mjs'
    );

    const bridge = createInvokeBridge(mockEmit);
    const resultPromise = bridge.invoke('memory_search', {
      query: 'dark mode',
      maxResults: 5,
    });

    // Verify the request was emitted with correct shape
    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'invokeMemoryRequest',
        command: 'memory_search',
        args: { query: 'dark mode', maxResults: 5 },
      })
    );

    // The emitted object should include an id
    const emittedPayload = mockEmit.mock.calls[0][0];
    expect(emittedPayload.id).toBeDefined();
    expect(typeof emittedPayload.id).toBe('string');

    // Simulate Rust responding with result
    bridge.handleResult({
      id: emittedPayload.id,
      result: [{ chunkId: 'chk_001', snippet: 'User prefers dark mode', score: 0.85 }],
      error: null,
    });

    const result = await resultPromise;
    expect(result).toHaveLength(1);
    expect(result[0].snippet).toContain('dark mode');
  });

  it('T0B: invoke rejects on timeout', async () => {
    const mockEmit = vi.fn();
    const { createInvokeBridge } = await import(
      '../../../src-tauri/sidecar/memory/invoke.mjs'
    );

    // Use a very short timeout for the test
    const bridge = createInvokeBridge(mockEmit, { timeoutMs: 100 });

    await expect(
      bridge.invoke('memory_search', { query: 'test' })
    ).rejects.toThrow(/timeout/i);
  });

  it('T0C: invoke rejects on error response', async () => {
    const mockEmit = vi.fn();
    const { createInvokeBridge } = await import(
      '../../../src-tauri/sidecar/memory/invoke.mjs'
    );

    const bridge = createInvokeBridge(mockEmit);
    const resultPromise = bridge.invoke('memory_search', { query: 'test' });

    const emittedId = mockEmit.mock.calls[0][0].id;
    bridge.handleResult({
      id: emittedId,
      result: null,
      error: 'Embedding service not initialized',
    });

    await expect(resultPromise).rejects.toThrow('Embedding service not initialized');
  });
});
