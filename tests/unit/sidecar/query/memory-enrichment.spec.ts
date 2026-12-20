import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { createInvokeBridge } from '../../../../src-tauri/sidecar/memory/invoke.mjs';
import {
  scheduleMemoryEnrichment,
  forwardMemoryEnrichmentResult,
  _resetMemoryEnrichmentStateForTests,
} from '../../../../src-tauri/sidecar/query/memory-enrichment.mjs';

describe('memory-enrichment background bridge retention', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    _resetMemoryEnrichmentStateForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    _resetMemoryEnrichmentStateForTests();
  });

  it('keeps a scheduled memory bridge alive until the invoke result returns after handler cleanup', async () => {
    const emit = vi.fn();
    const memoryBridge = createInvokeBridge(emit, { timeoutMs: 100 });
    const activeMemoryBridges = new Map([['req_1', memoryBridge]]);

    const scheduled = scheduleMemoryEnrichment({
      prompt: 'remember this detail later',
      conversationId: 'conv_1',
      memoryBridge,
      logFn: vi.fn(),
    });

    vi.runOnlyPendingTimers();

    const request = emit.mock.calls[0]?.[0];
    expect(request?.type).toBe('invokeMemoryRequest');

    activeMemoryBridges.clear();
    forwardMemoryEnrichmentResult(
      {
        id: request.id,
        result: [],
        error: null,
      },
      activeMemoryBridges,
    );

    await expect(scheduled).resolves.toBeUndefined();
  });
});
