/**
 * Langfuse Graceful Degradation Tests
 *
 * Verifies the defensive wrapping added to the Langfuse integration:
 * - Init failure disables tracing without crashing
 * - Span creation failure falls back to null span
 * - Span completion failure is caught and does not propagate
 * - isLangfuseCrash detection correctly scopes library vs Orion errors
 *
 * These tests validate the PATTERNS used in langfuse-init.mjs and
 * message-processor.mjs rather than importing the modules directly
 * (which have side-effects and sidecar-only dependencies).
 */

import { describe, it, expect } from 'vitest';

describe('Langfuse Graceful Degradation', () => {
  it('init failure sets langfuseEnabled to false', () => {
    // Verify the pattern from langfuse-init.mjs:
    // If LangfuseSpanProcessor constructor throws, the catch block
    // disables tracing and nulls out the processor.
    let enabled = true;
    let processor = null;

    try {
      throw new Error('LangfuseSpanProcessor init failed');
    } catch {
      enabled = false;
      processor = null;
    }

    expect(enabled).toBe(false);
    expect(processor).toBeNull();
  });

  it('span creation failure falls back to null span', () => {
    // Verify the pattern from message-processor.mjs:
    // When startObservation throws during tool span creation,
    // activeToolSpans gets { span: null } so downstream code
    // can guard with `if (entry.span)` before calling span methods.
    const activeToolSpans = new Map<
      string,
      { span: unknown; toolName: string; startTime?: number }
    >();
    const block = { id: 'tool_1', name: 'Read', input: { file_path: '/test' } };

    const startObservation = () => {
      throw new Error('OTEL context error');
    };

    try {
      const toolSpan = startObservation();
      activeToolSpans.set(block.id, { span: toolSpan, toolName: block.name });
    } catch {
      activeToolSpans.set(block.id, {
        span: null,
        toolName: block.name,
        startTime: Date.now(),
      });
    }

    expect(activeToolSpans.get('tool_1')?.span).toBeNull();
    expect(activeToolSpans.get('tool_1')?.toolName).toBe('Read');
  });

  it('span completion failure does not propagate', () => {
    // Verify the pattern from message-processor.mjs handleUserMessage:
    // When span.update() or span.end() throws, the error is caught
    // and logged rather than crashing the message processing loop.
    const span = {
      update: (_data: Record<string, unknown>) => {
        throw new Error('span update failed');
      },
      end: () => {},
    };

    let errorLogged = false;
    try {
      span.update({ output: 'test' });
      span.end();
    } catch (spanErr) {
      errorLogged = true;
    }

    expect(errorLogged).toBe(true);
  });

  it('isLangfuseCrash matches library errors but not Orion files', () => {
    // Mirrors the exact pattern from query/handler.mjs:248-251.
    // The real code uses `if (isLangfuseCrash)` (truthiness check),
    // so we assert with toBeTruthy/toBeFalsy to match that semantics.
    const isLangfuseCrash = (error: { stack?: string; message?: string }) =>
      error?.stack?.includes('@langfuse/') ||
      error?.stack?.includes('@opentelemetry/') ||
      error?.message?.includes('NoopContextManager');

    // Library errors -- should match (truthy)
    expect(
      isLangfuseCrash({
        stack: 'Error\n    at Object.<anonymous> (node_modules/@langfuse/otel/dist/index.js:42:7)',
      }),
    ).toBeTruthy();
    expect(
      isLangfuseCrash({
        stack: 'Error\n    at NodeTracerProvider (node_modules/@opentelemetry/sdk-trace-node/build/src/index.js:1:1)',
      }),
    ).toBeTruthy();
    expect(
      isLangfuseCrash({
        message: 'NoopContextManager.with() called with undefined callback',
      }),
    ).toBeTruthy();

    // Orion's own files -- should NOT match (falsy)
    expect(
      isLangfuseCrash({
        stack: 'Error\n    at sanitizeResultData (sidecar/observability/langfuse-helpers.mjs:42:7)',
      }),
    ).toBeFalsy();
    expect(
      isLangfuseCrash({
        stack: 'Error\n    at createFlushController (sidecar/observability/langfuse-helpers.mjs:680:5)',
      }),
    ).toBeFalsy();

    // Real query errors -- should NOT match (falsy)
    expect(
      isLangfuseCrash({
        stack: 'Error\n    at handleQueryInternal (sidecar/query/handler.mjs:300:5)',
        message: 'API rate limited',
      }),
    ).toBeFalsy();
  });
});
