/**
 * IMPL-019b — State + Event handler tests.
 *
 * Covers the four handler factories (createSaveStateHandler,
 * createLoadStateHandler, createEmitEventHandler, createOnEventHandler) plus the
 * key-scoping helper (scopeStateKey) and the createParentEndpoint wiring that
 * makes state.save / state.load / events.emit / events.on LIVE while keeping
 * tools.invoke + selection.select as notImplemented stubs.
 *
 * Asserts:
 *   - key scoping: `canvas:{sessionId}:{artifactId}:{userKey}` prefix is applied
 *     before the store sees the key (artifact isolation, FIND-015/016)
 *   - state.save -> state.load round-trip through a fake StateStore
 *   - Zod input rejection on bad keys (invalidInput)
 *   - StateStoreError mapping (valueTooLarge -> invalidInput, io -> internal)
 *   - events.emit fans out to emitter subscribers AND triggers the
 *     onConsoleEvent / onSelectionEvent dep callbacks (parent-endpoint relay)
 *   - events.on subscription receives a subsequent emit; unsubscribe stops it
 *   - createParentEndpoint: 7 LIVE methods (3 read-only + 2 state + 2 events),
 *     tools.invoke + selection.select STILL notImplemented
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import * as fakeIdb from 'fake-indexeddb';
import { IDBFactory } from 'fake-indexeddb';

import {
  createSaveStateHandler,
  createLoadStateHandler,
  createEmitEventHandler,
  createOnEventHandler,
  scopeStateKey,
  type StateHandlerDeps,
  type EventHandlerDeps,
} from '@/lib/canvas/bridge/handlers';
import { resetApprovalsForTests } from '@/lib/canvas/bridge/policy';
import {
  createStateStore,
  StateStoreError,
  type StateStore,
} from '@/lib/canvas/bridge/state-store';
import { createEventEmitter } from '@/lib/canvas/bridge/event-emitter';
import { createParentEndpoint } from '@/lib/canvas/bridge';
import type { ReadOnlyHandlerDeps, RawMediaItem } from '@/lib/canvas/bridge/handlers';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * jsdom lacks IndexedDB + its companion globals (IDBRequest, IDBKeyRange, …)
 * which `idb` 8.x references internally. Install the fake-indexeddb global set
 * once; each test still passes a fresh IDBFactory for data isolation.
 */
beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  for (const name of [
    'IDBRequest',
    'IDBOpenDBRequest',
    'IDBDatabase',
    'IDBTransaction',
    'IDBObjectStore',
    'IDBIndex',
    'IDBCursor',
    'IDBCursorWithValue',
    'IDBKeyRange',
    'IDBVersionChangeEvent',
    'IDBFactory',
  ] as const) {
    if (g[name] === undefined) {
      g[name] = (fakeIdb as unknown as Record<string, unknown>)[name];
    }
  }
});

const SESSION = 'sess-1';
const ARTIFACT = 'artifact-7';

// IMPL-021: DEFAULT_DENY methods (state.save, events.emit) now require an
// approval seam. These tests focus on the IMPL-019b state/event semantics, so
// they supply an auto-approve `requestApproval` + `sessionId` so the policy gate
// is satisfied and the handler logic under test runs. (The fail-closed + prompt
// behavior is covered by policy.spec.ts.) Reset the per-session approval cache
// between tests so cached approvals never bleed across cases.
beforeEach(() => resetApprovalsForTests());

const autoApprove = async () => true;

function makeStateDeps(store?: StateStore): StateHandlerDeps {
  return {
    sessionId: SESSION,
    artifactId: ARTIFACT,
    stateStore: store ?? createStateStore({ indexedDB: new IDBFactory() }),
    requestApproval: autoApprove,
  };
}

function makeEventDeps(overrides: Partial<EventHandlerDeps> = {}): EventHandlerDeps {
  return {
    eventEmitter: createEventEmitter(),
    sessionId: SESSION,
    requestApproval: autoApprove,
    ...overrides,
  };
}

/** Read-only deps for the createParentEndpoint wiring test. */
function makeReadOnlyDeps(): ReadOnlyHandlerDeps {
  return {
    vaultRoot: '/Users/test/Orion/vaults/uid-123',
    listMedia: vi.fn(async () => [] as RawMediaItem[]),
    fs: {
      stat: vi.fn(async () => ({ size: 1024, isFile: () => true })) as never,
      readFile: vi.fn(async () => Buffer.from('x')) as never,
    },
  };
}

// ---------------------------------------------------------------------------
// scopeStateKey
// ---------------------------------------------------------------------------

describe('scopeStateKey', () => {
  it('builds the canvas:{sessionId}:{artifactId}:{userKey} prefix', () => {
    expect(scopeStateKey('s', 'a', 'foo')).toBe('canvas:s:a:foo');
    expect(scopeStateKey(SESSION, ARTIFACT, 'theme')).toBe(
      `canvas:${SESSION}:${ARTIFACT}:theme`,
    );
  });
});

// ---------------------------------------------------------------------------
// state.save / state.load handlers
// ---------------------------------------------------------------------------

describe('state handlers', () => {
  it('scopes the key before delegating to the store (artifact isolation)', async () => {
    const save = vi.fn(async () => undefined);
    const load = vi.fn(async () => ({ found: false }));
    const fakeStore: StateStore = {
      save,
      load,
      delete: vi.fn(async () => undefined),
      list: vi.fn(async () => []),
    };
    const saveHandler = createSaveStateHandler(makeStateDeps(fakeStore));
    await saveHandler({ key: 'prefs', value: { dark: true } });
    expect(save).toHaveBeenCalledWith(`canvas:${SESSION}:${ARTIFACT}:prefs`, {
      dark: true,
    });

    const loadHandler = createLoadStateHandler(makeStateDeps(fakeStore));
    await loadHandler({ key: 'prefs' });
    expect(load).toHaveBeenCalledWith(`canvas:${SESSION}:${ARTIFACT}:prefs`);
  });

  it('round-trips save -> load through a real (fake-indexeddb) store', async () => {
    const deps = makeStateDeps();
    const saveHandler = createSaveStateHandler(deps);
    const loadHandler = createLoadStateHandler(deps);

    const saved = await saveHandler({ key: 'counter', value: 42 });
    expect(saved.ok).toBe(true);
    if (saved.ok) expect(saved.saved).toBe(true);

    const loaded = await loadHandler({ key: 'counter' });
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.found).toBe(true);
      expect(loaded.value).toBe(42);
    }
  });

  it('returns found:false for an absent key', async () => {
    const loadHandler = createLoadStateHandler(makeStateDeps());
    const out = await loadHandler({ key: 'never' });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.found).toBe(false);
  });

  it('rejects an invalid key with invalidInput (Zod)', async () => {
    const saveHandler = createSaveStateHandler(makeStateDeps());
    const out = await saveHandler({ key: '../escape', value: 1 } as never);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
  });

  it('maps StateStoreError(valueTooLarge) -> invalidInput', async () => {
    const fakeStore: StateStore = {
      save: vi.fn(async () => {
        throw new StateStoreError('too big', 'valueTooLarge');
      }),
      load: vi.fn(async () => ({ found: false })),
      delete: vi.fn(async () => undefined),
      list: vi.fn(async () => []),
    };
    const saveHandler = createSaveStateHandler(makeStateDeps(fakeStore));
    const out = await saveHandler({ key: 'big', value: 'x' });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.code).toBe('invalidInput');
      expect(out.error.message).toContain('too big');
    }
  });

  it('maps StateStoreError(io) -> internal', async () => {
    const fakeStore: StateStore = {
      save: vi.fn(async () => {
        throw new StateStoreError('disk gone', 'io');
      }),
      load: vi.fn(async () => ({ found: false })),
      delete: vi.fn(async () => undefined),
      list: vi.fn(async () => []),
    };
    const saveHandler = createSaveStateHandler(makeStateDeps(fakeStore));
    const out = await saveHandler({ key: 'k', value: 1 });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('internal');
  });
});

// ---------------------------------------------------------------------------
// events.emit handler
// ---------------------------------------------------------------------------

describe('events.emit handler', () => {
  it('fans out to emitter subscribers', async () => {
    const eventEmitter = createEventEmitter();
    const subscriber = vi.fn();
    eventEmitter.on('theme.changed', subscriber);

    const emitHandler = createEmitEventHandler(makeEventDeps({ eventEmitter }));
    const out = await emitHandler({ name: 'theme.changed', payload: { dark: true } });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.emitted).toBe(true);
    expect(subscriber).toHaveBeenCalledWith({ dark: true });
  });

  it('triggers the onConsoleEvent dep callback for the console event (IMPL-024 relay)', async () => {
    const onConsoleEvent = vi.fn();
    const emitHandler = createEmitEventHandler(makeEventDeps({ onConsoleEvent }));
    const entry = { level: 'error', text: 'boom' };
    await emitHandler({ name: 'console', payload: entry });
    expect(onConsoleEvent).toHaveBeenCalledWith(entry);
  });

  it('triggers the onSelectionEvent dep callback for the selection event', async () => {
    const onSelectionEvent = vi.fn();
    const emitHandler = createEmitEventHandler(makeEventDeps({ onSelectionEvent }));
    const sel = { selector: '#hero' };
    await emitHandler({ name: 'selection', payload: sel });
    expect(onSelectionEvent).toHaveBeenCalledWith(sel);
  });

  it('does NOT trigger console callback for a non-console event', async () => {
    const onConsoleEvent = vi.fn();
    const emitHandler = createEmitEventHandler(makeEventDeps({ onConsoleEvent }));
    await emitHandler({ name: 'theme.changed', payload: {} });
    expect(onConsoleEvent).not.toHaveBeenCalled();
  });

  it('rejects an invalid event name with invalidInput (Zod)', async () => {
    const emitHandler = createEmitEventHandler(makeEventDeps());
    const out = await emitHandler({ name: '1bad name', payload: {} } as never);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
  });
});

// ---------------------------------------------------------------------------
// events.on handler (subscription + unsubscription)
// ---------------------------------------------------------------------------

describe('events.on handler', () => {
  it('subscribes a handler that receives a subsequent emit, returns a subscriptionId', async () => {
    const eventEmitter = createEventEmitter();
    const eventDeps = makeEventDeps({ eventEmitter });
    const onHandler = createOnEventHandler(eventDeps);
    const emitHandler = createEmitEventHandler(eventDeps);

    const received: unknown[] = [];
    const sub = await onHandler({ name: 'tick' }, (p) => received.push(p));
    expect(sub.ok).toBe(true);
    if (sub.ok) expect(sub.subscriptionId).toMatch(/^sub-tick-\d+$/);

    await emitHandler({ name: 'tick', payload: 1 });
    await emitHandler({ name: 'tick', payload: 2 });
    expect(received).toEqual([1, 2]);
  });

  it('rejects a missing handler with invalidInput', async () => {
    const onHandler = createOnEventHandler(makeEventDeps());
    const out = await onHandler({ name: 'tick' }, undefined as never);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
  });

  it('emitter unsubscribe stops further delivery', async () => {
    const eventEmitter = createEventEmitter();
    const received: unknown[] = [];
    const unsubscribe = eventEmitter.on('tick', (p) => received.push(p));
    eventEmitter.emit('tick', 'a');
    unsubscribe();
    eventEmitter.emit('tick', 'b');
    expect(received).toEqual(['a']); // 'b' not delivered after unsubscribe
    expect(eventEmitter.listenerCount('tick')).toBe(0);
  });

  it('a throwing subscriber does not abort fan-out to other subscribers', () => {
    const eventEmitter = createEventEmitter();
    const good = vi.fn();
    eventEmitter.on('x', () => {
      throw new Error('bad subscriber');
    });
    eventEmitter.on('x', good);
    expect(() => eventEmitter.emit('x', 1)).not.toThrow();
    expect(good).toHaveBeenCalledWith(1);
  });
});

// ---------------------------------------------------------------------------
// createParentEndpoint — 7 live, 2 still stubs
// ---------------------------------------------------------------------------

describe('createParentEndpoint (IMPL-019b wiring)', () => {
  function liveDeps() {
    return {
      ...makeReadOnlyDeps(),
      sessionId: SESSION,
      artifactId: ARTIFACT,
      stateStore: createStateStore({ indexedDB: new IDBFactory() }),
      eventEmitter: createEventEmitter(),
      // IMPL-021: auto-approve the DEFAULT_DENY methods (state.save, events.emit,
      // selection.select) so this IMPL-019b/c wiring test exercises liveness.
      requestApproval: autoApprove,
    };
  }

  it('makes state.save / state.load LIVE (round-trip)', async () => {
    const endpoint = createParentEndpoint(liveDeps());
    const saved = await endpoint.state.save({ key: 'foo', value: { bar: 1 } });
    expect(saved.ok).toBe(true);
    const loaded = await endpoint.state.load({ key: 'foo' });
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.found).toBe(true);
      expect(loaded.value).toEqual({ bar: 1 });
    }
  });

  it('makes events.emit / events.on LIVE (subscribe then emit)', async () => {
    const endpoint = createParentEndpoint(liveDeps());
    const received: unknown[] = [];
    const sub = await endpoint.events.on({ name: 'ping' }, (p) => received.push(p));
    expect(sub.ok).toBe(true);
    const emitted = await endpoint.events.emit({ name: 'ping', payload: 'pong' });
    expect(emitted.ok).toBe(true);
    expect(received).toEqual(['pong']);
  });

  it('relays a console event to the onConsoleEvent dep callback', async () => {
    const onConsoleEvent = vi.fn();
    const endpoint = createParentEndpoint({ ...liveDeps(), onConsoleEvent });
    await endpoint.events.emit({ name: 'console', payload: { text: 'hi' } });
    expect(onConsoleEvent).toHaveBeenCalledWith({ text: 'hi' });
  });

  it('KEEPS tools.invoke as notImplemented without invokeToolFn (IMPL-019c wiring)', async () => {
    // liveDeps() has state context but no invokeToolFn seam -> tools.invoke
    // stays a stub. selection.select, however, is now LIVE (shares state-context
    // gate); covered in the assertion below.
    const endpoint = createParentEndpoint(liveDeps());
    const toolOut = await endpoint.tools.invoke({ name: 'mcp__canvas__canvas' });
    expect(toolOut.ok).toBe(false);
    if (!toolOut.ok) expect(toolOut.error.code).toBe('notImplemented');
  });

  it('makes selection.select LIVE with state context (IMPL-019c, no-op without onSelectionEvent)', async () => {
    const endpoint = createParentEndpoint(liveDeps());
    const selOut = await endpoint.selection.select({ selector: '#x' });
    expect(selOut.ok).toBe(true);
    if (selOut.ok) expect(selOut.accepted).toBe(true);
  });

  it('the 3 read-only methods remain LIVE alongside the new state/event methods', async () => {
    const endpoint = createParentEndpoint(liveDeps());
    const resolved = await endpoint.resolveMedia({ path: 'images/cat.png' });
    expect(resolved.ok).toBe(true);
    const listed = await endpoint.vault.list({ category: 'images' });
    expect(listed.ok).toBe(true);
  });

  it('with NO deps, state + events fall back to notImplemented (inert)', async () => {
    const endpoint = createParentEndpoint();
    const saved = await endpoint.state.save({ key: 'k', value: 1 });
    expect(saved.ok).toBe(false);
    if (!saved.ok) expect(saved.error.code).toBe('notImplemented');
    const emitted = await endpoint.events.emit({ name: 'x' });
    expect(emitted.ok).toBe(false);
  });

  it('with ONLY read-only deps (no sessionId/artifactId), state stays notImplemented', async () => {
    const endpoint = createParentEndpoint(makeReadOnlyDeps());
    const saved = await endpoint.state.save({ key: 'k', value: 1 });
    expect(saved.ok).toBe(false);
    if (!saved.ok) expect(saved.error.code).toBe('notImplemented');
    // ...but read-only methods ARE live.
    const resolved = await endpoint.resolveMedia({ path: 'images/cat.png' });
    expect(resolved.ok).toBe(true);
  });
});
