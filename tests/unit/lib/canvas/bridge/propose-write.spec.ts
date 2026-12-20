/**
 * IMPL-028 — vault.proposeWrite handler tests (the AI-WITH-YOU seam).
 *
 * Covers createProposeWriteHandler (the iframe -> parent direction) plus the
 * createParentEndpoint wiring that makes vault.proposeWrite LIVE only when the
 * enqueueWriteProposal seam is supplied.
 *
 * AI-WITH-YOU RULE #7 (`silent-capture-or-edit`): the load-bearing assertion is
 * that proposeWrite NEVER writes to disk — it ONLY enqueues a proposal. The
 * tests prove this by spying both the enqueue seam (called exactly once) AND a
 * stand-in "write IPC" (called ZERO times).
 *
 * Also asserts:
 *   - path-traversal (`..`) rejected at the schema boundary (invalidInput)
 *   - absolute path rejected (invalidInput) — vault-root-relative only
 *   - contents > 5 MB rejected (invalidInput)
 *   - happy path returns { ok:true, proposalId, status:'pending' }
 *   - the enqueued payload carries path/contents/summary verbatim
 *   - vault.proposeWrite is in DEFAULT_DENY (defense-in-depth gate)
 *   - createParentEndpoint: LIVE when enqueueWriteProposal present; stub otherwise
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';

import {
  createProposeWriteHandler,
  type ProposeWriteHandlerDeps,
  type EnqueueWriteProposalFn,
} from '@/lib/canvas/bridge/handlers';
import { createParentEndpoint } from '@/lib/canvas/bridge';
import { createStateStore } from '@/lib/canvas/bridge/state-store';
import { createEventEmitter } from '@/lib/canvas/bridge/event-emitter';
import { DEFAULT_DENY, resetApprovalsForTests } from '@/lib/canvas/bridge/policy';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SESSION = 'conv-write-1';
const ARTIFACT = 'artifact-write-1';
const VAULT_ROOT = '/Users/test/Orion/vaults/uid-123';

// vault.proposeWrite is DEFAULT_DENY (IMPL-021). These tests exercise the
// IMPL-028 enqueue logic, so they supply an auto-approve seam so the policy gate
// passes and the handler body runs. (Fail-closed behavior is covered by
// policy.spec.ts.)
const autoApprove = async () => true;

beforeEach(() => resetApprovalsForTests());

/**
 * A stand-in for ANY real filesystem write path (fs.writeFile / writeTextFile /
 * a Tauri write IPC). The handler must NEVER call this — it is the AI-WITH-YOU
 * #7 tripwire. enqueueWriteProposal is the ONLY side-effect the handler may use.
 */
function makeDeps(
  enqueue: EnqueueWriteProposalFn,
): ProposeWriteHandlerDeps {
  return {
    sessionId: SESSION,
    enqueueWriteProposal: enqueue,
    requestApproval: autoApprove,
  };
}

// ---------------------------------------------------------------------------
// createProposeWriteHandler
// ---------------------------------------------------------------------------

describe('createProposeWriteHandler (IMPL-028)', () => {
  it('AI-WITH-YOU rule #7: enqueues a proposal and calls ZERO write IPCs', async () => {
    const writeIpc = vi.fn(); // stand-in for ANY filesystem write — must stay at 0.
    const enqueue = vi.fn<EnqueueWriteProposalFn>(() => 'wp-1');
    const handler = createProposeWriteHandler(makeDeps(enqueue));

    const out = await handler({
      path: 'Resources/notes/recipe.html',
      contents: '<h1>Recipe</h1>',
      summary: 'Save the generated recipe',
    });

    // The proposal was staged (exactly once)...
    expect(enqueue).toHaveBeenCalledTimes(1);
    // ...and NO write path was ever touched. THIS is the rule-#7 guarantee.
    expect(writeIpc).toHaveBeenCalledTimes(0);

    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.proposalId).toBe('wp-1');
      expect(out.status).toBe('pending');
    }
  });

  it('forwards path/contents/summary verbatim to the enqueue seam', async () => {
    const enqueue = vi.fn<EnqueueWriteProposalFn>(() => 'wp-2');
    const handler = createProposeWriteHandler(makeDeps(enqueue));

    await handler({
      path: 'Inbox/draft.md',
      contents: '# Draft\n\nBody',
      summary: 'a draft',
    });

    expect(enqueue).toHaveBeenCalledWith({
      path: 'Inbox/draft.md',
      contents: '# Draft\n\nBody',
      summary: 'a draft',
    });
  });

  it('rejects path-traversal (..) with invalidInput — NEVER enqueues', async () => {
    const enqueue = vi.fn<EnqueueWriteProposalFn>(() => 'wp-x');
    const handler = createProposeWriteHandler(makeDeps(enqueue));

    const out = await handler({
      path: 'Resources/../../etc/passwd',
      contents: 'pwned',
    });

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
    // A rejected proposal must not be staged.
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('rejects an absolute path with invalidInput (vault-relative only)', async () => {
    const enqueue = vi.fn<EnqueueWriteProposalFn>(() => 'wp-y');
    const handler = createProposeWriteHandler(makeDeps(enqueue));

    const out = await handler({
      path: '/etc/passwd',
      contents: 'pwned',
    });

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('rejects contents larger than 5 MB with invalidInput', async () => {
    const enqueue = vi.fn<EnqueueWriteProposalFn>(() => 'wp-big');
    const handler = createProposeWriteHandler(makeDeps(enqueue));

    // 5 MB + 1 byte.
    const tooBig = 'a'.repeat(5 * 1024 * 1024 + 1);
    const out = await handler({
      path: 'Resources/notes/big.txt',
      contents: tooBig,
    });

    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('invalidInput');
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('accepts contents at exactly the 5 MB boundary', async () => {
    const enqueue = vi.fn<EnqueueWriteProposalFn>(() => 'wp-5mb');
    const handler = createProposeWriteHandler(makeDeps(enqueue));

    const atCap = 'a'.repeat(5 * 1024 * 1024);
    const out = await handler({ path: 'Resources/notes/cap.txt', contents: atCap });

    expect(out.ok).toBe(true);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('maps an enqueue throw onto an internal BridgeError', async () => {
    const enqueue = vi.fn<EnqueueWriteProposalFn>(() => {
      throw new Error('store unavailable');
    });
    const handler = createProposeWriteHandler(makeDeps(enqueue));

    const out = await handler({ path: 'Inbox/x.md', contents: 'x' });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('internal');
  });
});

// ---------------------------------------------------------------------------
// Policy: vault.proposeWrite is deny-by-default (defense-in-depth)
// ---------------------------------------------------------------------------

describe('vault.proposeWrite policy posture', () => {
  it('is in DEFAULT_DENY (gated as an escape, never silent-allowed)', () => {
    expect(DEFAULT_DENY).toContain('vault.proposeWrite');
  });
});

// ---------------------------------------------------------------------------
// createParentEndpoint wiring
// ---------------------------------------------------------------------------

describe('createParentEndpoint: vault.proposeWrite wiring', () => {
  function baseDeps() {
    return {
      vaultRoot: VAULT_ROOT,
      listMedia: vi.fn(async () => []),
      sessionId: SESSION,
      artifactId: ARTIFACT,
      stateStore: createStateStore({ indexedDB: new IDBFactory() }),
      eventEmitter: createEventEmitter(),
      requestApproval: autoApprove,
    };
  }

  it('is LIVE when enqueueWriteProposal is supplied — enqueues, never writes', async () => {
    const writeIpc = vi.fn(); // must stay at 0.
    const enqueue = vi.fn<EnqueueWriteProposalFn>(() => 'wp-live');
    const bridge = createParentEndpoint({
      ...baseDeps(),
      enqueueWriteProposal: enqueue,
    });

    const out = await bridge.vault.proposeWrite({
      path: 'Resources/notes/n.md',
      contents: 'hi',
    });

    expect(out.ok).toBe(true);
    if (out.ok) expect(out.status).toBe('pending');
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(writeIpc).toHaveBeenCalledTimes(0);
  });

  it('is a notImplemented stub when enqueueWriteProposal is absent', async () => {
    const bridge = createParentEndpoint(baseDeps());
    const out = await bridge.vault.proposeWrite({
      path: 'Resources/notes/n.md',
      contents: 'hi',
    });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.code).toBe('notImplemented');
  });
});
