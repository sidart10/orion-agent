/**
 * Stop aborts a running Pi turn (#665).
 *
 * The Rust registry answers the Stop button with `{ type: "interrupt", id }`
 * — the only command it sends for a dispatched query. A Pi chat turn
 * registers an active-query handle with only `close()` (wired to its
 * AbortController in `engine/pi-query-lifecycle.mjs`), so the interrupt
 * handler must fall back to `close()` or the turn runs to its natural end.
 *
 * Uses the real active-query registry and the real `handleInterrupt`; only
 * the stdout protocol (`emit`/`log`) is replaced so the test can observe it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: vi.fn(),
  log: vi.fn(),
  debugLog: vi.fn(),
}));

import { emit } from '../../../../src-tauri/sidecar/protocol/emit.mjs';
import {
  deleteActiveQuery,
  getActiveQuery,
  setActiveQuery,
} from '../../../../src-tauri/sidecar/query/active-queries.mjs';
import { handleInterrupt } from '../../../../src-tauri/sidecar/query/interrupts.mjs';

const ID = 'pi-turn-665';

afterEach(() => {
  deleteActiveQuery(ID);
  vi.mocked(emit).mockClear();
});

describe('handleInterrupt on a Pi turn handle', () => {
  it('aborts the turn when the handle only has close()', async () => {
    const controller = new AbortController();
    setActiveQuery(ID, { close: () => controller.abort() });

    await handleInterrupt({ type: 'interrupt', id: ID });

    expect(controller.signal.aborted).toBe(true);
  });

  it('leaves the terminal `cancelled` event and handle cleanup to the lifecycle', async () => {
    const controller = new AbortController();
    const handle = { close: () => controller.abort() };
    setActiveQuery(ID, handle);

    await handleInterrupt({ type: 'interrupt', id: ID });

    // pi-query-lifecycle emits `cancelled` once the abort lands and removes
    // its own handle in its finally block; the handler must not do either.
    const emitted = vi.mocked(emit).mock.calls as unknown as Array<[{ type?: string }]>;
    expect(emitted.some(([event]) => event.type === 'cancelled')).toBe(false);
    expect(getActiveQuery(ID)).toBe(handle);
  });

  it('prefers interrupt() when the handle provides one', async () => {
    const interrupt = vi.fn(async () => {});
    const close = vi.fn();
    setActiveQuery(ID, { interrupt, close });

    await handleInterrupt({ type: 'interrupt', id: ID });

    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });
});
