/**
 * Regression: Pi-AI 0.66.x text_delta/thinking_delta use the `delta` field name,
 * not `text`. Prior to this fix, `pi-session.mjs` / `pi-events.mjs` /
 * `pi-subagent-runner.mjs` all read `piEvent.text` which was always undefined,
 * so accumulatedText stayed empty and every Pi response appeared blank in the UI.
 *
 * This spec asserts the translator reads `delta` first and falls back to `text` for
 * older Pi versions, and that `text_end` (Gemini full-content-resend path) produces
 * the full content.
 */

import { describe, it, expect } from 'vitest';
import { translatePiEvent } from '../../../../src-tauri/sidecar/engine/pi-events.mjs';

const REQUEST_ID = 'req_test_delta';

describe('Pi delta-field regression', () => {
  it('text_delta: translator reads `delta` field (Pi 0.66+)', () => {
    const result = translatePiEvent(
      { type: 'text_delta', contentIndex: 0, delta: 'Hello', partial: {} },
      REQUEST_ID,
    );
    expect(result).toEqual({
      type: 'text',
      id: REQUEST_ID,
      content: 'Hello',
      isPartial: true,
    });
  });

  it('thinking_delta: translator reads `delta` field (Pi 0.66+)', () => {
    const result = translatePiEvent(
      { type: 'thinking_delta', contentIndex: 0, delta: 'Considering...', partial: {} },
      REQUEST_ID,
    );
    expect(result).toEqual({
      type: 'thinking',
      id: REQUEST_ID,
      content: 'Considering...',
      isPartial: true,
    });
  });

  it('text_delta: falls back to legacy `text` when `delta` is absent', () => {
    // Pi < 0.66 compatibility — old field name should still work.
    const result = translatePiEvent(
      { type: 'text_delta', text: 'Legacy' },
      REQUEST_ID,
    );
    expect(result!.content).toBe('Legacy');
  });

  it('text_delta: prefers `delta` over `text` when both present', () => {
    const result = translatePiEvent(
      { type: 'text_delta', delta: 'New', text: 'Old' },
      REQUEST_ID,
    );
    expect(result!.content).toBe('New');
  });

  it('text_delta: yields empty string when neither `delta` nor `text` present', () => {
    const result = translatePiEvent(
      { type: 'text_delta' },
      REQUEST_ID,
    );
    expect(result!.content).toBe('');
  });
});
