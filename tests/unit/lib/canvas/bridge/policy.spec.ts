/**
 * IMPL-021 — sandbox-by-default + ask-on-escape approval policy tests.
 *
 * Covers the policy module (src/lib/canvas/bridge/policy.ts) directly AND the
 * end-to-end behavior through the live handlers (createParentEndpoint), asserting
 * the IMPL-021 convergence criteria:
 *
 *   - FIND-011 method-count: |DEFAULT_ALLOW| + |DEFAULT_DENY| === 10, no overlap,
 *     together covering ALL 10 bridge methods.
 *   - each allow-list method skips the prompt (requiresApproval -> false)
 *   - each deny-list method triggers a prompt (requiresApproval -> true)
 *   - denial throws PermissionDeniedError (through the live handler)
 *   - approval is cached (a second call skips the prompt within the session)
 *   - cross-session: an approval in session A does NOT carry to session B
 *   - FIND-007 toolName-distinguishing: a DIFFERENT tools.invoke toolName
 *     re-prompts within the same session; the SAME toolName is cached
 *   - missing-approval-dep FAILS CLOSED (deny-by-default, never silently allow)
 *
 * @see src/lib/canvas/bridge/policy.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  DEFAULT_ALLOW,
  DEFAULT_DENY,
  requiresApproval,
  cacheApproval,
  approvalCacheKey,
  enforcePolicy,
  resetApprovalsForTests,
  PermissionDeniedError,
  type ApprovalRequestFn,
} from '@/lib/canvas/bridge/policy';
import { createParentEndpoint } from '@/lib/canvas/bridge';
import type { StateStore, StateLoadResult } from '@/lib/canvas/bridge/state-store';
import { createEventEmitter } from '@/lib/canvas/bridge/event-emitter';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SESSION_A = 'session-A';
const SESSION_B = 'session-B';
const VAULT_ROOT = '/Users/test/Orion/vaults/uid-123';
const ARTIFACT = 'artifact-1';

const autoApprove: ApprovalRequestFn = async () => true;
const autoDeny: ApprovalRequestFn = async () => false;

/**
 * A trivial in-memory StateStore (no IndexedDB dependency in jsdom). These tests
 * assert APPROVAL/cache behavior, not state persistence, so a Map-backed store
 * keeps them deterministic and free of the fake-indexeddb global setup.
 */
function makeInMemoryStore(): StateStore {
  const map = new Map<string, unknown>();
  return {
    async save(scopedKey: string, value: unknown): Promise<void> {
      map.set(scopedKey, value);
    },
    async load(scopedKey: string): Promise<StateLoadResult> {
      return map.has(scopedKey)
        ? { found: true, value: map.get(scopedKey) }
        : { found: false };
    },
    async delete(scopedKey: string): Promise<void> {
      map.delete(scopedKey);
    },
    async list(prefix: string): Promise<string[]> {
      return Array.from(map.keys()).filter((k) => k.startsWith(prefix)).sort();
    },
  };
}

/** Build a fully-wired endpoint with a supplied (or absent) requestApproval. */
function makeEndpoint(opts: {
  requestApproval?: ApprovalRequestFn;
  invokeToolFn?: (args: unknown) => Promise<unknown>;
  onSelectionEvent?: (p: never) => void;
}) {
  return createParentEndpoint({
    vaultRoot: VAULT_ROOT,
    listMedia: async () => [],
    sessionId: SESSION_A,
    artifactId: ARTIFACT,
    stateStore: makeInMemoryStore(),
    eventEmitter: createEventEmitter(),
    ...(opts.requestApproval ? { requestApproval: opts.requestApproval } : {}),
    ...(opts.invokeToolFn
      ? { invokeToolFn: opts.invokeToolFn as never }
      : {}),
    ...(opts.onSelectionEvent
      ? { onSelectionEvent: opts.onSelectionEvent }
      : {}),
  });
}

beforeEach(() => resetApprovalsForTests());

// ---------------------------------------------------------------------------
// FIND-011 — method-count assertion (the lists cover ALL 10 bridge methods)
// ---------------------------------------------------------------------------

describe('FIND-011 method coverage', () => {
  it('|DEFAULT_ALLOW| + |DEFAULT_DENY| === 10 with NO overlap', () => {
    expect(DEFAULT_ALLOW.length).toBe(5);
    expect(DEFAULT_DENY.length).toBe(5);
    expect(DEFAULT_ALLOW.length + DEFAULT_DENY.length).toBe(10);

    // No method appears in both lists.
    const allowSet = new Set<string>(DEFAULT_ALLOW);
    const overlap = DEFAULT_DENY.filter((m) => allowSet.has(m));
    expect(overlap).toEqual([]);

    // The union is exactly the 10 known bridge methods.
    const union = new Set<string>([...DEFAULT_ALLOW, ...DEFAULT_DENY]);
    expect(union.size).toBe(10);
    expect(union).toEqual(
      new Set([
        'resolveMedia',
        'vault.list',
        'vault.readMedia',
        'state.load',
        'events.on',
        'tools.invoke',
        'state.save',
        'events.emit',
        'selection.select',
        'vault.proposeWrite',
      ]),
    );
  });

  it('DEFAULT_ALLOW is exactly the 5 read-only methods (exact list)', () => {
    expect([...DEFAULT_ALLOW]).toEqual([
      'resolveMedia',
      'vault.list',
      'vault.readMedia',
      'state.load',
      'events.on',
    ]);
  });

  it('DEFAULT_DENY is exactly the 5 mutating methods (exact list)', () => {
    expect([...DEFAULT_DENY]).toEqual([
      'tools.invoke',
      'state.save',
      'events.emit',
      'selection.select',
      'vault.proposeWrite',
    ]);
  });
});

// ---------------------------------------------------------------------------
// requiresApproval — allow-list skips, deny-list prompts
// ---------------------------------------------------------------------------

describe('requiresApproval — allow-list vs deny-list', () => {
  it('EVERY allow-list method skips the prompt (requiresApproval -> false)', () => {
    for (const method of DEFAULT_ALLOW) {
      expect(requiresApproval(method, SESSION_A)).toBe(false);
    }
  });

  it('EVERY deny-list method triggers a prompt (requiresApproval -> true) when un-approved', () => {
    for (const method of DEFAULT_DENY) {
      expect(requiresApproval(method, SESSION_A)).toBe(true);
    }
  });

  it('an UNKNOWN method is deny-by-default (requiresApproval -> true)', () => {
    expect(requiresApproval('totally.unknown', SESSION_A)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// cacheApproval — caching + cross-session isolation
// ---------------------------------------------------------------------------

describe('cacheApproval — per-session caching', () => {
  it('a cached approval makes the SECOND call skip the prompt', () => {
    expect(requiresApproval('state.save', SESSION_A)).toBe(true);
    cacheApproval(SESSION_A, 'state.save');
    expect(requiresApproval('state.save', SESSION_A)).toBe(false);
  });

  it('approving one deny-list method does NOT approve another (per-method)', () => {
    cacheApproval(SESSION_A, 'state.save');
    expect(requiresApproval('state.save', SESSION_A)).toBe(false);
    // events.emit was NOT approved — still prompts.
    expect(requiresApproval('events.emit', SESSION_A)).toBe(true);
  });

  it('cross-session: an approval in session A does NOT carry to session B', () => {
    cacheApproval(SESSION_A, 'state.save');
    expect(requiresApproval('state.save', SESSION_A)).toBe(false);
    // A fresh session re-prompts (the cache is keyed by sessionId).
    expect(requiresApproval('state.save', SESSION_B)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// FIND-007 — tools.invoke is distinguished by toolName
// ---------------------------------------------------------------------------

describe('FIND-007 — tools.invoke cache is keyed per-toolName', () => {
  it('approving one tools.invoke toolName does NOT approve a DIFFERENT toolName (same session)', () => {
    const toolA = 'mcp__canvas__canvas';
    const toolB = 'mcp__orion__delete_everything';

    // Both initially prompt.
    expect(requiresApproval('tools.invoke', SESSION_A, toolA)).toBe(true);
    expect(requiresApproval('tools.invoke', SESSION_A, toolB)).toBe(true);

    // Approve ONLY toolA.
    cacheApproval(SESSION_A, 'tools.invoke', toolA);

    // toolA is now cached; toolB still re-prompts within the same session.
    expect(requiresApproval('tools.invoke', SESSION_A, toolA)).toBe(false);
    expect(requiresApproval('tools.invoke', SESSION_A, toolB)).toBe(true);
  });

  it('the SAME tools.invoke toolName is cached within the session', () => {
    const tool = 'mcp__canvas__canvas';
    expect(requiresApproval('tools.invoke', SESSION_A, tool)).toBe(true);
    cacheApproval(SESSION_A, 'tools.invoke', tool);
    expect(requiresApproval('tools.invoke', SESSION_A, tool)).toBe(false);
  });

  it('toolName is IGNORED for non-tools.invoke methods (cache key collapses to the method)', () => {
    // The cache key for a non-tools.invoke method does not vary with toolName.
    expect(approvalCacheKey('state.save')).toBe('state.save:');
    cacheApproval(SESSION_A, 'state.save');
    // Even if a stray toolName is passed, state.save stays approved (suffix ignored
    // in practice because state.save handlers never pass a toolName).
    expect(requiresApproval('state.save', SESSION_A)).toBe(false);
    // Distinct keys for tools.invoke vs a non-tools.invoke method.
    expect(approvalCacheKey('tools.invoke', 'mcp__x')).toBe('tools.invoke:mcp__x');
  });
});

// ---------------------------------------------------------------------------
// enforcePolicy — fail-closed + approve/deny flow (unit level)
// ---------------------------------------------------------------------------

describe('enforcePolicy — approve / deny / fail-closed', () => {
  it('allow-list method resolves WITHOUT calling requestApproval', async () => {
    const requestApproval = vi.fn(autoApprove);
    await expect(
      enforcePolicy('vault.list', { sessionId: SESSION_A, requestApproval }),
    ).resolves.toBeUndefined();
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it('deny-list method with NO requestApproval dep FAILS CLOSED (throws, never allows)', async () => {
    await expect(
      enforcePolicy('state.save', { sessionId: SESSION_A }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
  });

  it('deny-list method with NO deps at all FAILS CLOSED', async () => {
    await expect(
      enforcePolicy('events.emit', undefined),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
  });

  it('a REFUSED approval throws PermissionDeniedError and does NOT cache', async () => {
    await expect(
      enforcePolicy('state.save', { sessionId: SESSION_A, requestApproval: autoDeny }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
    // Still requires approval (refusal is not cached).
    expect(requiresApproval('state.save', SESSION_A)).toBe(true);
  });

  it('an APPROVED escape caches so the next enforcePolicy does NOT re-prompt', async () => {
    const requestApproval = vi.fn(autoApprove);
    await enforcePolicy('state.save', { sessionId: SESSION_A, requestApproval });
    await enforcePolicy('state.save', { sessionId: SESSION_A, requestApproval });
    // Prompted exactly once — the second call hit the session cache.
    expect(requestApproval).toHaveBeenCalledTimes(1);
  });

  it('a throwing requestApproval is treated as a denial (PermissionDeniedError)', async () => {
    const requestApproval = vi.fn(async () => {
      throw new Error('prompt crashed');
    });
    await expect(
      enforcePolicy('selection.select', { sessionId: SESSION_A, requestApproval }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
  });
});

// ---------------------------------------------------------------------------
// End-to-end through live handlers (createParentEndpoint)
// ---------------------------------------------------------------------------

describe('end-to-end through live handlers', () => {
  it('allow-list method (vault.list) runs instantly with NO requestApproval wired', async () => {
    const endpoint = makeEndpoint({}); // no requestApproval at all
    const out = await endpoint.vault.list({ category: 'images' });
    expect(out.ok).toBe(true);
  });

  it('deny-list method (state.save) THROWS PermissionDeniedError when no approval mechanism is wired (fail-closed)', async () => {
    const endpoint = makeEndpoint({}); // no requestApproval
    await expect(
      endpoint.state.save({ key: 'draft', value: 1 }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
  });

  it('deny-list method (state.save) proceeds once approved, then caches (one prompt per session)', async () => {
    const requestApproval = vi.fn(autoApprove);
    const endpoint = makeEndpoint({ requestApproval });

    const first = await endpoint.state.save({ key: 'draft', value: 1 });
    expect(first.ok).toBe(true);
    const second = await endpoint.state.save({ key: 'draft2', value: 2 });
    expect(second.ok).toBe(true);
    // Prompted exactly once for state.save across both calls (session cache).
    expect(requestApproval).toHaveBeenCalledTimes(1);
  });

  it('a refused approval surfaces PermissionDeniedError from the live handler', async () => {
    const endpoint = makeEndpoint({ requestApproval: autoDeny });
    await expect(
      endpoint.events.emit({ name: 'theme.changed', payload: {} }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
  });

  it('tools.invoke prompts per-toolName: a different tool re-prompts within the session (FIND-007 e2e)', async () => {
    const requestApproval = vi.fn(autoApprove);
    const invokeToolFn = vi.fn(async () => ({ approved: true }));
    const endpoint = makeEndpoint({ requestApproval, invokeToolFn });

    // Same tool twice -> one bridge prompt (cached after first).
    await endpoint.tools.invoke({ name: 'mcp__canvas__canvas', args: {} });
    await endpoint.tools.invoke({ name: 'mcp__canvas__canvas', args: {} });
    expect(requestApproval).toHaveBeenCalledTimes(1);

    // A DIFFERENT tool -> a fresh bridge prompt (per-toolName, FIND-007).
    await endpoint.tools.invoke({ name: 'mcp__canvas__list_media', args: {} });
    expect(requestApproval).toHaveBeenCalledTimes(2);

    // The bridge gate is SEPARATE from the sidecar canUseTool IPC seam: the seam
    // was still called for every approved invocation (defense-in-depth, FIND-036).
    expect(invokeToolFn).toHaveBeenCalledTimes(3);
  });

  it('tools.invoke passes the validated toolName into the policy gate', async () => {
    const requestApproval = vi.fn(autoApprove);
    const invokeToolFn = vi.fn(async () => ({ ok: true }));
    const endpoint = makeEndpoint({ requestApproval, invokeToolFn });

    await endpoint.tools.invoke({ name: 'mcp__canvas__canvas', args: {} });

    expect(requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'tools.invoke',
        sessionId: SESSION_A,
        toolName: 'mcp__canvas__canvas',
      }),
    );
  });
});
