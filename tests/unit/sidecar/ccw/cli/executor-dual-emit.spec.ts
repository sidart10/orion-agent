/**
 * Executor Emit Tests (F-003 IMPL-005; legacy dual-emit removed 2026-06-11)
 *
 * Verifies the canonical emit contract wired at `executor.mjs` `throttledEmit`
 * (per-unit) and `flushEmit` (process-close flush) sites:
 *
 *   1. Emits the normalized Orion variant via
 *      `normalizeCliUnit(unit, { tool, requestId })`.
 *   2. Unknown unit.type values flow through `normalizeCliUnit` and emit
 *      the generic `orionCliOutput` fallback variant (R4 invariant).
 *   3. R6 disjoint invariant: throttledEmit and flushEmit see disjoint
 *      unit sets within a single run — no single unit double-fires.
 *
 * History: this file previously also asserted the F-003 30-day dual-emit
 * window (legacy ccw-tagged second emit gated on
 * ORION_IPC_LEGACY_CCW_OUTPUT). That window closed and the legacy emit
 * branch + flag were deleted (F-003 R3 cleanup) — only canonical-path
 * coverage remains. The file name is historical.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  throttledEmit,
  flushEmit,
  __resetThrottleStateForTests,
} from '../../../../../src-tauri/sidecar/ccw/cli/executor.mjs';

interface IpcPayload {
  type: string;
  id?: string;
  tool?: string;
  content?: string;
  meta?: unknown;
  timestamp?: string;
  unit?: unknown;
  [k: string]: unknown;
}

function captureEmits(): { emit: (p: IpcPayload) => void; emitted: IpcPayload[] } {
  const emitted: IpcPayload[] = [];
  return { emit: (p: IpcPayload) => emitted.push(p), emitted };
}

describe('executor emit (F-003 IMPL-005, canonical-only)', () => {
  beforeEach(() => {
    __resetThrottleStateForTests();
  });

  afterEach(() => {
    __resetThrottleStateForTests();
  });

  // ── throttledEmit ──────────────────────────────────────────────────────

  describe('throttledEmit — known unit.type (agent_message)', () => {
    it('emits exactly one normalized Orion variant', () => {
      const { emit, emitted } = captureEmits();
      const unit = {
        type: 'agent_message',
        content: 'hello',
        timestamp: '2026-05-21T00:00:00Z',
      };

      throttledEmit(emit, 'req-1', 'gemini', unit);

      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
        type: 'orionAgentMessage',
        id: 'req-1',
        tool: 'gemini',
        content: 'hello',
        timestamp: '2026-05-21T00:00:00Z',
      });
    });
  });

  describe('throttledEmit — unknown unit.type (generic fallback)', () => {
    it('emits orionCliOutput (not orion<X>) for an unrecognised unit.type', () => {
      const { emit, emitted } = captureEmits();
      const unit = { type: 'future_kind_xyz', content: 'x' };

      throttledEmit(emit, 'req-3', 'codex', unit);

      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toEqual({
        type: 'orionCliOutput',
        id: 'req-3',
        tool: 'codex',
        unit, // nested, not spread (F.H1 spread-bug guard)
      });
    });
  });

  describe('throttledEmit — throttle window suppression (no emit)', () => {
    it('does NOT emit a second time within the 50ms throttle window', () => {
      const { emit, emitted } = captureEmits();
      const unit1 = { type: 'agent_message', content: 'first' };
      const unit2 = { type: 'agent_message', content: 'second' };

      // First call: emits immediately.
      throttledEmit(emit, 'req-5', 'gemini', unit1);
      // Second call: within 50ms window → suppressed, kept as pending.
      throttledEmit(emit, 'req-5', 'gemini', unit2);

      // Only first call emitted = 1 event total.
      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({ type: 'orionAgentMessage', content: 'first' });
    });
  });

  // ── flushEmit ──────────────────────────────────────────────────────────

  describe('flushEmit — final emit with explicit finalUnit', () => {
    it('emits the normalized Orion variant', () => {
      const { emit, emitted } = captureEmits();
      const finalUnit = {
        type: 'tool_result',
        content: 'done',
      };

      flushEmit(emit, 'req-6', 'qwen', finalUnit);

      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
        type: 'orionToolResult',
        id: 'req-6',
        tool: 'qwen',
        content: 'done',
      });
    });

    it('emits nothing when there is no pending and no finalUnit', () => {
      const { emit, emitted } = captureEmits();

      flushEmit(emit, 'req-8', 'codex', null);

      expect(emitted).toHaveLength(0);
    });

    it('uses pending unit when finalUnit is null', () => {
      const { emit, emitted } = captureEmits();
      // Stash a pending unit via a suppressed throttledEmit call.
      throttledEmit(emit, 'req-9', 'claude', { type: 'thought', content: 'A' });
      // Second call within window — A is replaced by B as pending.
      throttledEmit(emit, 'req-9', 'claude', { type: 'thought', content: 'B' });
      // Capture state before flush: 1 emit from first throttledEmit
      // (the second was suppressed and stored as pending=B).
      expect(emitted).toHaveLength(1);

      // Now flush with finalUnit=null → must pick up pending = B.
      flushEmit(emit, 'req-9', 'claude', null);

      // flushEmit emits B → 1 more event.
      expect(emitted).toHaveLength(2);
      expect(emitted[1]).toMatchObject({ type: 'orionThought', content: 'B' });
    });
  });

  // ── R6 disjoint invariant ──────────────────────────────────────────────

  describe('R6 disjoint invariant — throttledEmit and flushEmit see disjoint units', () => {
    it('a unit emitted by throttle is NEVER re-emitted by flush (cleared from pending)', () => {
      const { emit, emitted } = captureEmits();
      const unit = { type: 'agent_message', content: 'one-shot' };

      // throttledEmit fires (lastEmit=0 → window open) → emit.
      throttledEmit(emit, 'req-10', 'gemini', unit);
      expect(emitted).toHaveLength(1);

      // flushEmit on close with no remaining buffer + no finalUnit → pending
      // was cleared by the successful throttle emit → flush emits nothing.
      flushEmit(emit, 'req-10', 'gemini', null);

      // No additional emits — same unit did not double-fire.
      expect(emitted).toHaveLength(1);
    });

    it('only the LAST pending unit reaches flushEmit (not every suppressed unit)', () => {
      const { emit, emitted } = captureEmits();

      // First emit fires; subsequent ones within window are suppressed.
      throttledEmit(emit, 'req-11', 'gemini', { type: 'progress', content: '1' });
      throttledEmit(emit, 'req-11', 'gemini', { type: 'progress', content: '2' });
      throttledEmit(emit, 'req-11', 'gemini', { type: 'progress', content: '3' });
      throttledEmit(emit, 'req-11', 'gemini', { type: 'progress', content: '4' });

      // Only the first fired (1 emit). Units 2/3/4 were suppressed; only #4
      // is retained as pending.
      expect(emitted).toHaveLength(1);

      // Flush picks up pending=#4 → 1 more emit.
      flushEmit(emit, 'req-11', 'gemini', null);

      expect(emitted).toHaveLength(2);
      // Confirm flush emitted unit #4 (last pending), not #2 or #3.
      expect(emitted[1]).toMatchObject({ type: 'orionProgress', content: '4' });
    });
  });

  // ── ctx propagation ─────────────────────────────────────────────────────

  describe('ctx propagation — id + tool carried on the emitted event', () => {
    it('the normalized emit carries the requestId and tool', () => {
      const { emit, emitted } = captureEmits();
      const unit = { type: 'stdout', content: 'raw bytes' };

      throttledEmit(emit, 'req-cross-check', 'opencode', unit);

      expect(emitted).toHaveLength(1);
      expect(emitted[0].id).toBe('req-cross-check');
      expect(emitted[0].tool).toBe('opencode');
    });
  });
});
