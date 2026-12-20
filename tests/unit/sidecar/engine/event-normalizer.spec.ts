/**
 * event-normalizer tests (F-003 IMPL-003).
 *
 * Asserts the CliOutputUnit → Orion SidecarEvent payload contract:
 *
 *   - Each of the 7 actually-emitted unit.type values maps to the
 *     correct camelCase Orion variant tag.
 *   - Unknown unit.type falls through to the generic `orionCliOutput`
 *     fallback (R4 invariant) and NEVER throws.
 *   - Optional ctx fields (source / transactionId / subagentSessionId)
 *     propagate ONLY when truthy — absent fields are omitted from the
 *     payload so Rust serde sees `Option::None` (not `Some(null)`).
 *   - F.H1 spread-bug guard: outer payload `type` is never overwritten
 *     by the inner `unit.type` (no `...unit` spread anywhere).
 */

import { describe, it, expect } from 'vitest';

import { normalizeCliUnit } from '../../../../src-tauri/sidecar/engine/event-normalizer.mjs';

interface NormalizedPayload {
  type: string;
  id: string;
  tool: string;
  content?: string;
  meta?: unknown;
  timestamp?: string;
  source?: string;
  transactionId?: string;
  subagentSessionId?: string;
  unit?: { type: string; content?: string; meta?: unknown; timestamp?: string };
}

const callNormalize = (
  unit: unknown,
  ctx: Record<string, unknown>,
): NormalizedPayload =>
  (normalizeCliUnit as unknown as (u: unknown, c: unknown) => NormalizedPayload)(
    unit,
    ctx,
  );

describe('event-normalizer', () => {
  describe('exports', () => {
    it('exports normalizeCliUnit as a function', () => {
      expect(typeof normalizeCliUnit).toBe('function');
    });
  });

  describe('typed paths — 7 emitted unit types map to Orion variants', () => {
    const cases: Array<{ unitType: string; eventTag: string }> = [
      { unitType: 'agent_message', eventTag: 'orionAgentMessage' },
      { unitType: 'thought', eventTag: 'orionThought' },
      { unitType: 'tool_call', eventTag: 'orionToolCall' },
      { unitType: 'tool_result', eventTag: 'orionToolResult' },
      { unitType: 'progress', eventTag: 'orionProgress' },
      { unitType: 'metadata', eventTag: 'orionMetadata' },
      { unitType: 'stdout', eventTag: 'orionStdout' },
    ];

    for (const { unitType, eventTag } of cases) {
      it(`maps unit.type='${unitType}' → type='${eventTag}'`, () => {
        const out = callNormalize(
          {
            type: unitType,
            content: 'hello',
            timestamp: '2026-05-21T00:00:00.000Z',
            meta: { extra: 1 },
          },
          { tool: 'gemini', requestId: 'req-1' },
        );

        expect(out.type).toBe(eventTag);
        expect(out.id).toBe('req-1');
        expect(out.tool).toBe('gemini');
        expect(out.content).toBe('hello');
        expect(out.timestamp).toBe('2026-05-21T00:00:00.000Z');
        expect(out.meta).toEqual({ extra: 1 });
        // Typed paths must NOT nest the unit (that's the fallback shape)
        expect(out.unit).toBeUndefined();
      });
    }

    it('preserves undefined content/meta/timestamp without crashing', () => {
      const out = callNormalize(
        { type: 'progress' },
        { tool: 'codex', requestId: 'req-x' },
      );
      expect(out.type).toBe('orionProgress');
      expect(out.id).toBe('req-x');
      expect(out.tool).toBe('codex');
      expect(out.content).toBeUndefined();
      expect(out.meta).toBeUndefined();
      expect(out.timestamp).toBeUndefined();
    });
  });

  describe('generic fallback — unknown unit.type → orionCliOutput', () => {
    it('falls back to orionCliOutput for unknown unit.type and nests unit (R4)', () => {
      const unit = {
        type: 'future_kind_xyz',
        content: 'raw',
        timestamp: '2026-05-21T00:00:00.000Z',
      };

      const out = callNormalize(unit, { tool: 'claude', requestId: 'req-9' });

      expect(out.type).toBe('orionCliOutput');
      expect(out.id).toBe('req-9');
      expect(out.tool).toBe('claude');
      // Critical: unit is NESTED, not spread (F.H1 guard)
      expect(out.unit).toEqual(unit);
      // The inner unit.type must NOT have overwritten the outer type
      expect(out.type).not.toBe('future_kind_xyz');
    });

    it('falls back for documented-but-unemitted unit types (stderr, code, file_diff, system, streaming_content, error)', () => {
      // Per C4 deferral: these are documented in output-converter.mjs but
      // not in the 7-emitted mapping — they must take the fallback path.
      const unemittedTypes = [
        'stderr',
        'code',
        'file_diff',
        'system',
        'streaming_content',
        'error',
      ];

      for (const t of unemittedTypes) {
        const out = callNormalize(
          { type: t, content: 'x' },
          { tool: 'gemini', requestId: 'r' },
        );
        expect(out.type).toBe('orionCliOutput');
        expect(out.unit).toEqual({ type: t, content: 'x' });
      }
    });

    it('NEVER throws on a completely malformed unit (R4)', () => {
      expect(() =>
        callNormalize(
          { /* no type field */ content: 'x' },
          { tool: 'gemini', requestId: 'r' },
        ),
      ).not.toThrow();

      // No type → no map hit → fallback path
      const out = callNormalize(
        { content: 'x' },
        { tool: 'gemini', requestId: 'r' },
      );
      expect(out.type).toBe('orionCliOutput');
    });

    it('NEVER throws when unit is null / undefined (R4 defensive)', () => {
      expect(() =>
        callNormalize(null, { tool: 'gemini', requestId: 'r' }),
      ).not.toThrow();
      expect(() =>
        callNormalize(undefined, { tool: 'gemini', requestId: 'r' }),
      ).not.toThrow();

      const out = callNormalize(null, { tool: 'gemini', requestId: 'r' });
      expect(out.type).toBe('orionCliOutput');
    });
  });

  describe('optional ctx fields — propagate only when truthy', () => {
    it('omits source / transactionId / subagentSessionId when ctx has none', () => {
      const out = callNormalize(
        { type: 'agent_message', content: 'hi' },
        { tool: 'gemini', requestId: 'r' },
      );

      // Strictly: the KEY must be absent, not just undefined
      expect(Object.prototype.hasOwnProperty.call(out, 'source')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(out, 'transactionId')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(out, 'subagentSessionId')).toBe(false);
    });

    it('propagates source when truthy', () => {
      const out = callNormalize(
        { type: 'tool_call', content: '{}', meta: { tool: 'shell' } },
        { tool: 'codex', requestId: 'r', source: 'codex' },
      );
      expect(out.source).toBe('codex');
    });

    it('propagates transactionId when truthy', () => {
      const out = callNormalize(
        { type: 'metadata', content: '{}' },
        { tool: 'claude', requestId: 'r', transactionId: 'txn-42' },
      );
      expect(out.transactionId).toBe('txn-42');
    });

    it('propagates subagentSessionId when truthy', () => {
      const out = callNormalize(
        { type: 'thought', content: 'hmm' },
        { tool: 'claude', requestId: 'r', subagentSessionId: 'sub-123' },
      );
      expect(out.subagentSessionId).toBe('sub-123');
    });

    it('propagates all three optional fields together', () => {
      const out = callNormalize(
        { type: 'stdout', content: 'raw output' },
        {
          tool: 'qwen',
          requestId: 'r',
          source: 'qwen',
          transactionId: 'txn-1',
          subagentSessionId: 'sub-2',
        },
      );
      expect(out.source).toBe('qwen');
      expect(out.transactionId).toBe('txn-1');
      expect(out.subagentSessionId).toBe('sub-2');
    });

    it('omits empty-string optional fields (falsy guard)', () => {
      // Empty string is falsy in JS — treat as "absent" so serde sees None
      const out = callNormalize(
        { type: 'agent_message', content: 'x' },
        {
          tool: 'gemini',
          requestId: 'r',
          source: '',
          transactionId: '',
          subagentSessionId: '',
        },
      );
      expect(Object.prototype.hasOwnProperty.call(out, 'source')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(out, 'transactionId')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(out, 'subagentSessionId')).toBe(false);
    });

    it('omits null optional fields', () => {
      const out = callNormalize(
        { type: 'agent_message', content: 'x' },
        {
          tool: 'gemini',
          requestId: 'r',
          source: null,
          transactionId: null,
          subagentSessionId: null,
        },
      );
      expect(Object.prototype.hasOwnProperty.call(out, 'source')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(out, 'transactionId')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(out, 'subagentSessionId')).toBe(false);
    });

    it('forwards optional fields on the generic fallback path too', () => {
      const out = callNormalize(
        { type: 'future_kind', content: 'x' },
        {
          tool: 'gemini',
          requestId: 'r',
          source: 'gemini',
          transactionId: 'txn-9',
        },
      );
      expect(out.type).toBe('orionCliOutput');
      expect(out.source).toBe('gemini');
      expect(out.transactionId).toBe('txn-9');
      expect(out.unit).toEqual({ type: 'future_kind', content: 'x' });
    });

    it('all 5 documented CLI sources are valid values', () => {
      const sources: Array<'gemini' | 'codex' | 'claude' | 'qwen' | 'opencode'> = [
        'gemini',
        'codex',
        'claude',
        'qwen',
        'opencode',
      ];
      for (const source of sources) {
        const out = callNormalize(
          { type: 'agent_message', content: 'hi' },
          { tool: source, requestId: 'r', source },
        );
        expect(out.source).toBe(source);
      }
    });
  });

  describe('F.H1 spread-bug regression guard', () => {
    it('outer payload.type is never overwritten by unit.type (typed path)', () => {
      // Pathological: a unit whose `type` happens to look like an outer
      // event tag MUST still produce the correct outer tag.
      const out = callNormalize(
        { type: 'agent_message', content: 'hi' },
        { tool: 'gemini', requestId: 'r' },
      );
      expect(out.type).toBe('orionAgentMessage');
      expect(out.type).not.toBe('agent_message');
    });

    it('outer payload.type is never overwritten by unit.type (fallback path)', () => {
      // The unit.type value itself must NEVER appear as the outer tag.
      const out = callNormalize(
        { type: 'orionAgentMessage', content: 'spoofed' }, // adversarial
        { tool: 'gemini', requestId: 'r' },
      );
      // 'orionAgentMessage' is not in TYPE_TO_EVENT_TAG, so this is fallback
      expect(out.type).toBe('orionCliOutput');
      expect(out.unit).toEqual({ type: 'orionAgentMessage', content: 'spoofed' });
    });

    it('top-level payload has exactly the expected keys (typed path)', () => {
      const out = callNormalize(
        {
          type: 'agent_message',
          content: 'hi',
          meta: { x: 1 },
          timestamp: '2026-05-21T00:00:00.000Z',
        },
        { tool: 'gemini', requestId: 'r' },
      );
      // No unexpected leakage of inner unit fields onto the outer payload
      const keys = Object.keys(out).sort();
      expect(keys).toEqual(['content', 'id', 'meta', 'timestamp', 'tool', 'type']);
    });

    it('top-level payload has exactly the expected keys (fallback path)', () => {
      const out = callNormalize(
        { type: 'unknown_kind', content: 'x', meta: { x: 1 } },
        { tool: 'gemini', requestId: 'r' },
      );
      const keys = Object.keys(out).sort();
      expect(keys).toEqual(['id', 'tool', 'type', 'unit']);
    });
  });
});
