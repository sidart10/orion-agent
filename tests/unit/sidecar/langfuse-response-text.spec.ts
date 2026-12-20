/**
 * Langfuse Response Text Accumulator Tests
 *
 * Tests for the responseTextAccumulator pattern that captures
 * assistant response text for Langfuse trace output.
 *
 * The accumulator is created in iterateQuery(), passed through
 * processSdkMessage() → handleAssistantMessage(), and the accumulated
 * text is attached to resultData after the query loop.
 */

import { describe, it, expect } from 'vitest';

describe('Response Text Accumulator', () => {
  /**
   * Simulate the accumulation logic from handleAssistantMessage.
   * This mirrors the production code at message-processor.mjs.
   */
  function accumulateText(
    accumulator: { text: string } | null | undefined,
    textContent: string
  ) {
    if (textContent && accumulator) {
      if (accumulator.text) {
        accumulator.text += '\n\n';
      }
      accumulator.text += textContent;
    }
  }

  it('captures text from a single assistant message', () => {
    const accumulator = { text: '' };
    accumulateText(accumulator, 'Hello, I can help with that!');
    expect(accumulator.text).toBe('Hello, I can help with that!');
  });

  it('concatenates text from multiple assistant messages with double newline', () => {
    const accumulator = { text: '' };
    accumulateText(accumulator, 'First response');
    accumulateText(accumulator, 'Second response after tool use');
    expect(accumulator.text).toBe('First response\n\nSecond response after tool use');
  });

  it('ignores null/undefined text content', () => {
    const accumulator = { text: '' };
    accumulateText(accumulator, '');
    accumulateText(accumulator, 'Valid text');
    expect(accumulator.text).toBe('Valid text');
  });

  it('handles null accumulator gracefully', () => {
    // Should not throw when accumulator is null
    expect(() => accumulateText(null, 'some text')).not.toThrow();
    expect(() => accumulateText(undefined, 'some text')).not.toThrow();
  });

  it('attaches responseText to resultData when present', () => {
    const accumulator = { text: 'The capital of France is Paris.' };
    const resultData: Record<string, unknown> = {
      sessionId: 'sess_123',
      costUsd: 0.01,
      inputTokens: 100,
      outputTokens: 50,
    };

    // Mirrors iterateQuery logic after the for-await loop
    if (resultData && accumulator.text) {
      resultData.responseText = accumulator.text;
    }

    expect(resultData.responseText).toBe('The capital of France is Paris.');
  });

  it('does not attach responseText when accumulator is empty', () => {
    const accumulator = { text: '' };
    const resultData: Record<string, unknown> = {
      sessionId: 'sess_123',
    };

    if (resultData && accumulator.text) {
      resultData.responseText = accumulator.text;
    }

    expect(resultData.responseText).toBeUndefined();
  });

  it('caps response text at 5000 characters in trace output', () => {
    const longText = 'x'.repeat(6000);
    const accumulator = { text: longText };

    // Mirrors handler.mjs trace output logic
    const sliced = accumulator.text.slice(0, 5000);
    expect(sliced.length).toBe(5000);
    expect(sliced).not.toEqual(longText);
  });

  describe('trace output construction', () => {
    it('includes response field when responseText is present', () => {
      const queryResult = {
        sessionId: 'sess_123',
        costUsd: 0.01,
        inputTokens: 100,
        outputTokens: 50,
        responseText: 'The answer is 42.',
      };

      // Mirrors handler.mjs trace output construction
      const { responseText: _rt, ...resultMeta } = queryResult;
      const traceOutput = queryResult.responseText
        ? { ...resultMeta, response: queryResult.responseText.slice(0, 5000) }
        : queryResult;

      expect(traceOutput).toHaveProperty('response', 'The answer is 42.');
      expect(traceOutput).toHaveProperty('sessionId', 'sess_123');
      expect(traceOutput).not.toHaveProperty('responseText');
    });

    it('falls back to metadata-only when responseText is empty', () => {
      const queryResult = {
        sessionId: 'sess_123',
        costUsd: 0.01,
      };

      const traceOutput = (queryResult as { responseText?: string }).responseText
        ? { response: (queryResult as { responseText?: string }).responseText }
        : queryResult;

      expect(traceOutput).not.toHaveProperty('response');
      expect(traceOutput).toEqual({ sessionId: 'sess_123', costUsd: 0.01 });
    });
  });
});
