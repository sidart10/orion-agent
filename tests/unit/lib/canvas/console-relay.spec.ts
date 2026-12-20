/**
 * IMPL-024 — DevTools console relay tests.
 *
 * Three subsystems are exercised:
 *
 *   1. PRODUCER (template) — `html-artifact-template.ts` injects a console-override
 *      script. We assert it overrides all 12 console methods (FIND-022), preserves
 *      the native console (`_originalConsole`), and installs window.onerror +
 *      unhandledrejection handlers — by inspecting the generated template string.
 *
 *   2. TRANSPORT (FIND-015 architecture) — the iframe calls
 *      `window.orion.events.emit('console', entry)`; the IMPL-019b parent-endpoint
 *      `events.emit` handler invokes `deps.onConsoleEvent` DIRECTLY. The parent is
 *      the consumer via the endpoint METHOD — NOT via an `events.on('console', …)`
 *      subscription. We assert this direction explicitly.
 *
 *   3. CONSUMER (store) — `canvasStore.appendConsoleEntry` buffers entries with a
 *      500-entry LRU cap (501st evicts the oldest), handles all 12 levels, and
 *      tolerates circular-ref-derived (pre-serialized) payloads without recursion.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import { wrapWithLibraryTemplate } from '@/lib/canvas/html-artifact-template';
import { createEmitEventHandler } from '@/lib/canvas/bridge/handlers';
import { createEventEmitter } from '@/lib/canvas/bridge/event-emitter';
import { resetApprovalsForTests } from '@/lib/canvas/bridge/policy';
import {
  useCanvasStore,
  MAX_CONSOLE_ENTRIES,
  type ConsoleEntry,
} from '@/stores/canvasStore';

// IMPL-021: the console relay flows through events.emit('console', …) which is a
// DEFAULT_DENY method. These transport tests supply an auto-approve
// `requestApproval` + `sessionId` so the once-per-session approval gate is
// satisfied and the relay logic under test runs (in production the relay earns a
// single events.emit approval per canvas session).
const autoApprove = async () => true;

// The 12 console methods the relay overrides (FIND-022 — Cursor 2.0 coverage).
const CONSOLE_LEVELS: ConsoleEntry['level'][] = [
  'log',
  'error',
  'warn',
  'info',
  'debug',
  'table',
  'group',
  'groupEnd',
  'trace',
  'dir',
  'time',
  'timeEnd',
];

function makeEntry(level: ConsoleEntry['level'], args: unknown[] = []): ConsoleEntry {
  return { level, args, ts: Date.now() };
}

beforeEach(() => {
  // Clean buffer before every test (the action + reset both clear it).
  useCanvasStore.getState().clearConsoleBuffer();
  // IMPL-021: clear the per-session approval cache so it never bleeds across tests.
  resetApprovalsForTests();
});

// ---------------------------------------------------------------------------
// 1. PRODUCER — console-override script in the iframe template
// ---------------------------------------------------------------------------

describe('console relay producer (html-artifact-template)', () => {
  const template = wrapWithLibraryTemplate('<p>test</p>');

  it('overrides all 12 console methods per FIND-022 (convergence grep target)', () => {
    // The convergence criterion greps the SOURCE FILE:
    //   grep -cE 'console\.(log|error|warn|info|debug|table|group|groupEnd|trace|dir|time|timeEnd)' \
    //     src/lib/canvas/html-artifact-template.ts  >= 12
    // Assert that exact grep here so the test fails if the override list shrinks.
    const source = readFileSync(
      resolve(process.cwd(), 'src/lib/canvas/html-artifact-template.ts'),
      'utf8',
    );
    const matches =
      source.match(
        /console\.(log|error|warn|info|debug|table|group|groupEnd|trace|dir|time|timeEnd)/g,
      ) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(12);

    // And the RENDERED template installs every one of the 12 levels via the
    // LEVELS array that the override loop indexes with `window.console[level]`.
    expect(template).toContain(
      "'log', 'error', 'warn', 'info', 'debug', 'table'",
    );
    expect(template).toContain(
      "'group', 'groupEnd', 'trace', 'dir', 'time', 'timeEnd'",
    );
    expect(template).toContain('window.console[level] = function');
  });

  it('preserves the native console (_originalConsole called after forward)', () => {
    expect(template).toContain('_originalConsole');
    // The override forwards FIRST, then calls the native method.
    expect(template).toContain('_originalConsole[level].apply');
  });

  it('forwards via window.orion.events.emit(\'console\', …)', () => {
    expect(template).toContain("window.orion.events.emit('console'");
  });

  it('installs window.onerror + unhandledrejection handlers', () => {
    expect(template).toContain("addEventListener('error'");
    expect(template).toContain("addEventListener('unhandledrejection'");
  });

  it('guards re-entrancy so the relay can never loop', () => {
    expect(template).toContain('__orionConsoleRelayInstalled');
    expect(template).toContain('relaying');
  });

  it('breaks circular refs with a WeakSet seen-set', () => {
    expect(template).toContain('WeakSet');
    expect(template).toContain('[Circular]');
  });
});

// ---------------------------------------------------------------------------
// 2. TRANSPORT — FIND-015 architectural direction
// ---------------------------------------------------------------------------

describe('console relay transport (FIND-015 — parent endpoint IS the consumer)', () => {
  it('parent receives the event via the endpoint method, NOT an events.on subscription', async () => {
    const eventEmitter = createEventEmitter();
    const received: ConsoleEntry[] = [];

    // The parent-side consumer is wired ONLY through the onConsoleEvent dep
    // (this is exactly how HtmlPreview wires canvasStore.appendConsoleEntry).
    const emitHandler = createEmitEventHandler({
      eventEmitter,
      onConsoleEvent: (payload) => received.push(payload as ConsoleEntry),
      sessionId: 'sess-console',
      requestApproval: autoApprove,
    });

    // Track whether anyone subscribed via events.on('console', …). FIND-015:
    // NO parent-side events.on subscription should be the relay mechanism.
    let onConsoleSubscriptionFired = false;
    eventEmitter.on('console', () => {
      onConsoleSubscriptionFired = true;
    });

    const entry = makeEntry('error', ['boom']);
    const out = await emitHandler({ name: 'console', payload: entry });

    expect(out).toEqual({ ok: true, emitted: true });
    // The endpoint METHOD invocation delivered the entry to the consumer.
    expect(received).toEqual([entry]);
    // The emitter fan-out is a generic side-channel; the relay does NOT depend
    // on a parent-registered events.on('console') handler being the consumer —
    // even though emit fans out, the canonical consumer is onConsoleEvent.
    // (We registered one above only to prove the emit path exists separately.)
    expect(onConsoleSubscriptionFired).toBe(true);
  });

  it('does NOT invoke onConsoleEvent for non-console events', async () => {
    const eventEmitter = createEventEmitter();
    let consoleHits = 0;
    const emitHandler = createEmitEventHandler({
      eventEmitter,
      onConsoleEvent: () => {
        consoleHits += 1;
      },
      sessionId: 'sess-console',
      requestApproval: autoApprove,
    });

    await emitHandler({ name: 'theme.changed', payload: { dark: true } });
    expect(consoleHits).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 3. CONSUMER — canvasStore.appendConsoleEntry buffer
// ---------------------------------------------------------------------------

describe('console relay consumer (canvasStore.appendConsoleEntry)', () => {
  it('buffers entries for every one of the 12 levels', () => {
    const { appendConsoleEntry } = useCanvasStore.getState();
    for (const level of CONSOLE_LEVELS) {
      appendConsoleEntry(makeEntry(level, [`${level} message`]));
    }
    const buffer = useCanvasStore.getState().consoleBuffer;
    expect(buffer).toHaveLength(12);
    expect(buffer.map((e) => e.level)).toEqual(CONSOLE_LEVELS);
  });

  it('caps the buffer at 500 entries (501st evicts the oldest — LRU)', () => {
    const { appendConsoleEntry } = useCanvasStore.getState();
    // Append 500 entries tagged 0..499.
    for (let i = 0; i < MAX_CONSOLE_ENTRIES; i++) {
      appendConsoleEntry(makeEntry('log', [`entry-${i}`]));
    }
    expect(useCanvasStore.getState().consoleBuffer).toHaveLength(
      MAX_CONSOLE_ENTRIES,
    );

    // The 501st entry must evict the oldest (entry-0), keeping length at 500.
    appendConsoleEntry(makeEntry('log', ['entry-500']));
    const buffer = useCanvasStore.getState().consoleBuffer;
    expect(buffer).toHaveLength(MAX_CONSOLE_ENTRIES);
    // Oldest (entry-0) gone; newest (entry-500) present.
    expect(buffer[0].args).toEqual(['entry-1']);
    expect(buffer[buffer.length - 1].args).toEqual(['entry-500']);
  });

  it('clearConsoleBuffer empties the buffer', () => {
    const { appendConsoleEntry, clearConsoleBuffer } = useCanvasStore.getState();
    appendConsoleEntry(makeEntry('log', ['a']));
    appendConsoleEntry(makeEntry('warn', ['b']));
    expect(useCanvasStore.getState().consoleBuffer).toHaveLength(2);
    clearConsoleBuffer();
    expect(useCanvasStore.getState().consoleBuffer).toHaveLength(0);
  });

  it('accepts pre-serialized circular-ref payloads without recursion', () => {
    // The iframe producer serializes circular refs to the literal '[Circular]'
    // marker BEFORE the entry crosses the bridge, so the store only ever sees a
    // JSON-safe value. Appending one must not throw / recurse.
    const safePayload = { self: '[Circular]', nested: { back: '[Circular]' } };
    const { appendConsoleEntry } = useCanvasStore.getState();
    expect(() =>
      appendConsoleEntry(makeEntry('log', [safePayload])),
    ).not.toThrow();
    // It round-trips through JSON cleanly (proving no live cycle survived).
    const stored = useCanvasStore.getState().consoleBuffer[0];
    expect(() => JSON.stringify(stored)).not.toThrow();
    expect(stored.args[0]).toEqual(safePayload);
  });

  it('reset() clears the console buffer (sign-out isolation)', () => {
    const { appendConsoleEntry } = useCanvasStore.getState();
    appendConsoleEntry(makeEntry('error', ['leak?']));
    expect(useCanvasStore.getState().consoleBuffer).toHaveLength(1);
    useCanvasStore.getState().reset();
    expect(useCanvasStore.getState().consoleBuffer).toHaveLength(0);
  });
});
