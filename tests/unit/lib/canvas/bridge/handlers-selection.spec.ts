/**
 * IMPL-019c — selection.select handler tests (absorbed from IMPL-019d per
 * AMENDMENT 2026-05-03 A1).
 *
 * Covers createSelectionSelectHandler (the visual-editor iframe -> parent
 * direction, Cursor pattern). Asserts:
 *   - happy path: a valid selection invokes deps.onSelectionEvent directly
 *     (FIND-015/016 — NOT an events.on indirection) and returns { ok:true }
 *   - schema rejection on a bad payload (empty selector -> invalidInput)
 *   - missing onSelectionEvent dep is a graceful no-op (still returns ok:true)
 *   - payload round-trip: the FULL validated selection (selector + computedStyle
 *     + dataAttrs + sourceFile + textContent) reaches the callback intact
 *   - createParentEndpoint wires selection.select LIVE when state coordinates
 *     are present; stub (notImplemented) with read-only-only or no deps
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  createSelectionSelectHandler,
  type SelectionHandlerDeps,
} from '@/lib/canvas/bridge/handlers';
import { createParentEndpoint } from '@/lib/canvas/bridge';
import { createStateStore } from '@/lib/canvas/bridge/state-store';
import { createEventEmitter } from '@/lib/canvas/bridge/event-emitter';
import { resetApprovalsForTests } from '@/lib/canvas/bridge/policy';
import { IDBFactory } from 'fake-indexeddb';

const VAULT_ROOT = '/Users/test/Orion/vaults/uid-123';
const SESSION = 'conv-xyz';
const ARTIFACT = 'artifact-7';

// IMPL-021: selection.select is DEFAULT_DENY. These IMPL-019c tests supply an
// auto-approve `requestApproval` + `sessionId` so the policy gate is satisfied
// and the selection-relay logic under test runs. (Fail-closed + prompt behavior
// is covered by policy.spec.ts.) Reset the per-session cache between tests.
const autoApprove = async () => true;

beforeEach(() => resetApprovalsForTests());

/** Selection deps with the IMPL-021 approval seam pre-wired (auto-approve). */
function selDeps(onSelectionEvent?: (p: never) => void): SelectionHandlerDeps {
  return {
    sessionId: SESSION,
    requestApproval: autoApprove,
    ...(onSelectionEvent ? { onSelectionEvent } : {}),
  } as SelectionHandlerDeps;
}

// ---------------------------------------------------------------------------
// createSelectionSelectHandler
// ---------------------------------------------------------------------------

describe('createSelectionSelectHandler (IMPL-019c)', () => {
  it('happy path: invokes onSelectionEvent directly and returns { ok:true, accepted:true }', async () => {
    const onSelectionEvent = vi.fn();
    const handler = createSelectionSelectHandler(selDeps(onSelectionEvent));

    const out = await handler({ selector: '#root > p.lead' });

    expect(out.ok).toBe(true);
    if (out.ok) expect(out.accepted).toBe(true);
    expect(onSelectionEvent).toHaveBeenCalledTimes(1);
  });

  it('schema rejection on a bad payload (empty selector -> invalidInput)', async () => {
    const onSelectionEvent = vi.fn();
    const handler = createSelectionSelectHandler(selDeps(onSelectionEvent));

    const out = await handler({ selector: '' } as never);

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
    // The handler must NOT relay an invalid payload.
    expect(onSelectionEvent).not.toHaveBeenCalled();
  });

  it('missing onSelectionEvent dep is a graceful no-op (still returns ok:true)', async () => {
    const handler = createSelectionSelectHandler(selDeps());

    const out = await handler({ selector: 'div.card' });

    expect(out.ok).toBe(true);
    if (out.ok) expect(out.accepted).toBe(true);
  });

  it('round-trips the FULL selection payload (selector + computedStyle + dataAttrs + sourceFile + textContent) to the callback', async () => {
    const onSelectionEvent = vi.fn();
    const handler = createSelectionSelectHandler(selDeps(onSelectionEvent));

    const payload = {
      selector: '#root > section:nth-child(2) > h2',
      computedStyle: { color: 'rgb(212, 175, 55)', fontSize: '34px' },
      dataAttrs: { 'data-id': 'hero', 'data-variant': 'gold' },
      sourceFile: 'components/Hero.tsx',
      textContent: 'Morning Sid',
    };

    const out = await handler(payload);

    expect(out.ok).toBe(true);
    expect(onSelectionEvent).toHaveBeenCalledWith(payload);
    // Spot-check the four+ structured fields survived the Zod parse verbatim.
    const received = onSelectionEvent.mock.calls[0][0];
    expect(received.selector).toBe(payload.selector);
    expect(received.computedStyle).toEqual(payload.computedStyle);
    expect(received.dataAttrs).toEqual(payload.dataAttrs);
    expect(received.sourceFile).toBe(payload.sourceFile);
    expect(received.textContent).toBe(payload.textContent);
  });

  it('a throwing onSelectionEvent maps to an `internal` BridgeError (does not crash)', async () => {
    const onSelectionEvent = vi.fn(() => {
      throw new Error('store rejected the selection');
    });
    const handler = createSelectionSelectHandler(selDeps(onSelectionEvent));

    const out = await handler({ selector: '#x' });

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('internal');
  });
});

// ---------------------------------------------------------------------------
// createParentEndpoint wiring — selection.select
// ---------------------------------------------------------------------------

describe('createParentEndpoint selection.select wiring (IMPL-019c)', () => {
  function liveDeps(extra?: Record<string, unknown>) {
    return {
      vaultRoot: VAULT_ROOT,
      listMedia: async () => [],
      sessionId: SESSION,
      artifactId: ARTIFACT,
      stateStore: createStateStore({ indexedDB: new IDBFactory() }),
      eventEmitter: createEventEmitter(),
      // IMPL-021: auto-approve the DEFAULT_DENY selection.select policy gate.
      requestApproval: autoApprove,
      ...extra,
    };
  }

  it('makes selection.select LIVE when state coordinates are present', async () => {
    const onSelectionEvent = vi.fn();
    const endpoint = createParentEndpoint(liveDeps({ onSelectionEvent }));

    const out = await endpoint.selection.select({ selector: '#root > p' });

    expect(out.ok).toBe(true);
    expect(onSelectionEvent).toHaveBeenCalledTimes(1);
  });

  it('selection.select is a LIVE no-op (ok:true) even without onSelectionEvent', async () => {
    const endpoint = createParentEndpoint(liveDeps());

    const out = await endpoint.selection.select({ selector: '#root' });

    expect(out.ok).toBe(true);
    if (out.ok) expect(out.accepted).toBe(true);
  });

  it('KEEPS selection.select as notImplemented with read-only-only deps (no state context)', async () => {
    const endpoint = createParentEndpoint({ vaultRoot: VAULT_ROOT, listMedia: async () => [] });

    const out = await endpoint.selection.select({ selector: '#x' });

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('notImplemented');
  });

  it('KEEPS selection.select as notImplemented with NO deps (inert contract)', async () => {
    const endpoint = createParentEndpoint();

    const out = await endpoint.selection.select({ selector: '#x' });

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('notImplemented');
  });
});
