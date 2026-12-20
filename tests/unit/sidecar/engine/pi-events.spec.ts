/**
 * Pi AI Event Translation Tests
 *
 * Tests that translatePiEvent() correctly maps Pi stream event types
 * to the Orion IPC contract defined by Rust's `SidecarEvent` enum
 * (src-tauri/src/sidecar/events.rs). All Text/Thinking/ToolStart/ToolComplete
 * shapes are verified against the Rust enum's required fields.
 *
 * Pi events: text_delta, thinking_delta, toolcall_start, toolcall_end, done, error
 * Orion events: text, thinking, toolStart, toolComplete, error  (done returns null —
 *   the lifecycle wrapper owns canonical complete emission)
 */

import { describe, it, expect } from 'vitest';

import { translatePiEvent } from '../../../../src-tauri/sidecar/engine/pi-events.mjs';

const REQUEST_ID = 'req_test_001';

describe('translatePiEvent', () => {
  // =========================================================================
  // Translated events (Pi -> Orion) — Rust SidecarEvent contract
  // =========================================================================

  describe('text_delta -> text { content, isPartial }', () => {
    it('emits content (NOT text) and isPartial:true', () => {
      const result = translatePiEvent(
        { type: 'text_delta', text: 'Hello world' },
        REQUEST_ID
      );
      expect(result).toEqual({
        type: 'text',
        id: REQUEST_ID,
        content: 'Hello world',
        isPartial: true,
      });
      // Negative assertion: legacy field name MUST NOT leak back in
      expect(result).not.toHaveProperty('text');
    });

    it('uses empty string when text is undefined', () => {
      const result = translatePiEvent(
        { type: 'text_delta' },
        REQUEST_ID
      );
      expect(result).toEqual({
        type: 'text',
        id: REQUEST_ID,
        content: '',
        isPartial: true,
      });
    });

    it('preserves empty string content', () => {
      const result = translatePiEvent(
        { type: 'text_delta', text: '' },
        REQUEST_ID
      );
      expect(result!.content).toBe('');
      expect(result!.isPartial).toBe(true);
    });
  });

  describe('thinking_delta -> thinking { content, isPartial }', () => {
    it('emits content (NOT thinking) and isPartial:true', () => {
      const result = translatePiEvent(
        { type: 'thinking_delta', text: 'Let me think...' },
        REQUEST_ID
      );
      expect(result).toEqual({
        type: 'thinking',
        id: REQUEST_ID,
        content: 'Let me think...',
        isPartial: true,
      });
      expect(result).not.toHaveProperty('thinking');
    });

    it('uses empty string when text is undefined', () => {
      const result = translatePiEvent(
        { type: 'thinking_delta' },
        REQUEST_ID
      );
      expect(result).toEqual({
        type: 'thinking',
        id: REQUEST_ID,
        content: '',
        isPartial: true,
      });
    });
  });

  describe('toolcall_start / toolcall_end -> null (agent path owns tool events)', () => {
    // Pi's lower-level `AssistantMessageEvent.toolcall_start`/`toolcall_end` events
    // do NOT carry flat `toolCallId`/`input`/`result` fields (they carry
    // `contentIndex` + partial `AssistantMessage`). The Pi agent path (pi-session.mjs)
    // handles tool events via the higher-level `tool_execution_start`/`tool_execution_end`
    // AgentSessionEvent types which have the canonical fields. translatePiEvent
    // intentionally returns null to avoid emitting malformed IPC.
    it('toolcall_start returns null (agent path owns tool events)', () => {
      const result = translatePiEvent(
        { type: 'toolcall_start', name: 'Read', input: { file_path: '/tmp/test' }, toolCallId: 'tc_42' },
        REQUEST_ID
      );
      expect(result).toBeNull();
    });

    it('toolcall_end returns null (agent path owns tool events)', () => {
      const result = translatePiEvent(
        { type: 'toolcall_end', name: 'Read', isError: false, result: { ok: true }, toolCallId: 'tc_42' },
        REQUEST_ID
      );
      expect(result).toBeNull();
    });
  });

  describe('done -> null (lifecycle owns canonical complete)', () => {
    it('returns null for done — lifecycle wrapper emits the canonical complete event', () => {
      const result = translatePiEvent({ type: 'done' }, REQUEST_ID);
      // Rust SidecarEvent::Complete requires sessionId/costUsd/tokenCount/durationMs
      // which translatePiEvent cannot supply. Lifecycle (runPiAgentQuery)
      // emits the proper complete with all required fields.
      expect(result).toBeNull();
    });
  });

  describe('error -> error { code, message, recoverable } (Rust ::Error shape)', () => {
    it('translates error with Error object', () => {
      const result = translatePiEvent(
        { type: 'error', error: new Error('API rate limit exceeded') },
        REQUEST_ID
      );
      expect(result).toEqual({
        type: 'error',
        id: REQUEST_ID,
        code: 'PI_STREAM_ERROR',
        message: 'API rate limit exceeded',
        recoverable: false,
      });
      // Negative assertion: legacy `error` field MUST NOT leak back in (Rust drops events without `message`)
      expect(result).not.toHaveProperty('error');
    });

    it('translates error with message property', () => {
      const result = translatePiEvent(
        { type: 'error', message: 'Connection failed' },
        REQUEST_ID
      );
      expect(result).toEqual({
        type: 'error',
        id: REQUEST_ID,
        code: 'PI_STREAM_ERROR',
        message: 'Connection failed',
        recoverable: false,
      });
    });

    it('translates error with string error', () => {
      const result = translatePiEvent(
        { type: 'error', error: 'Something broke' },
        REQUEST_ID
      );
      expect(result).toEqual({
        type: 'error',
        id: REQUEST_ID,
        code: 'PI_STREAM_ERROR',
        message: 'Something broke',
        recoverable: false,
      });
    });

    it('falls back to default message when no details', () => {
      const result = translatePiEvent(
        { type: 'error' },
        REQUEST_ID
      );
      expect(result!.message).toBe('Unknown Pi AI error');
      expect(result!.code).toBe('PI_STREAM_ERROR');
      expect(result!.recoverable).toBe(false);
    });
  });

  // =========================================================================
  // Skipped events (return null)
  // =========================================================================

  describe('skipped events', () => {
    const skippedTypes = [
      'start',
      'text_start',
      'text_end',
      'thinking_start',
      'thinking_end',
      'toolcall_delta',
    ];

    for (const type of skippedTypes) {
      it(`returns null for ${type}`, () => {
        const result = translatePiEvent({ type }, REQUEST_ID);
        expect(result).toBeNull();
      });
    }
  });

  // =========================================================================
  // Edge cases
  // =========================================================================

  describe('edge cases', () => {
    it('returns null for null input', () => {
      expect(translatePiEvent(null, REQUEST_ID)).toBeNull();
    });

    it('returns null for undefined input', () => {
      expect(translatePiEvent(undefined, REQUEST_ID)).toBeNull();
    });

    it('returns null for event without type', () => {
      expect(translatePiEvent({}, REQUEST_ID)).toBeNull();
    });

    it('returns null for unknown event type', () => {
      expect(translatePiEvent({ type: 'unknown_future_event' }, REQUEST_ID)).toBeNull();
    });

    it('passes through the requestId correctly', () => {
      const customId = 'req_custom_42';
      const result = translatePiEvent({ type: 'text_delta', text: 'hi' }, customId);
      expect(result!.id).toBe(customId);
    });
  });

  // =========================================================================
  // IPC contract — Rust SidecarEvent shape verification
  // =========================================================================

  describe('Rust SidecarEvent contract', () => {
    it('all translated event types use camelCase (no underscores)', () => {
      // Note: toolcall_start / toolcall_end intentionally return null; the Pi agent
      // path (pi-session.mjs) emits toolStart / toolComplete via tool_execution_* events.
      const events = [
        { type: 'text_delta', text: 'a' },
        { type: 'thinking_delta', text: 'b' },
        { type: 'error', error: 'e' },
      ];

      const orionTypes = events
        .map(e => translatePiEvent(e, REQUEST_ID))
        .filter(Boolean)
        .map(e => e!.type);

      for (const t of orionTypes) {
        expect(t).not.toContain('_');
      }

      expect(orionTypes).toEqual([
        'text',
        'thinking',
        'error',
      ]);
    });

    it('text event matches Rust SidecarEvent::Text required fields', () => {
      // Rust expects: { id: String, content: String, isPartial: bool }
      const result = translatePiEvent({ type: 'text_delta', text: 'x' }, REQUEST_ID)!;
      expect(result).toHaveProperty('id');
      expect(result).toHaveProperty('content');
      expect(result).toHaveProperty('isPartial');
      expect(typeof result.content).toBe('string');
      expect(typeof result.isPartial).toBe('boolean');
    });

    it('thinking event matches Rust SidecarEvent::Thinking required fields', () => {
      const result = translatePiEvent({ type: 'thinking_delta', text: 'x' }, REQUEST_ID)!;
      expect(result).toHaveProperty('id');
      expect(result).toHaveProperty('content');
      expect(result).toHaveProperty('isPartial');
    });

    it('agent-path tool events (tool_execution_*) are emitted by pi-session.mjs, NOT translatePiEvent', () => {
      // Sanity: lower-level toolcall_* events from AssistantMessageEvent do not expose
      // the flat toolId/input/result fields Rust requires. The agent path uses
      // AgentSessionEvent.tool_execution_start / tool_execution_end instead. That
      // emission is tested in tests/unit/sidecar/engine/pi-session.spec.ts.
      expect(translatePiEvent({ type: 'toolcall_start', name: 'Read' }, REQUEST_ID)).toBeNull();
      expect(translatePiEvent({ type: 'toolcall_end', name: 'Read' }, REQUEST_ID)).toBeNull();
    });
  });
});
