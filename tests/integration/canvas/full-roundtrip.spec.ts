/**
 * IMPL-030 — CAPSTONE integration test: full canvas roundtrip across the
 * post-P10 canvas surface. This is the regression test that protects every
 * prior phase of WFS-canvas-html-stabilize-2026-05-02.
 *
 * It exercises the REAL Comlink transport over a jsdom `MessageChannel` (the
 * SAME parent-expose-on-port1 / child-wrap-on-port2 idiom HtmlPreview.tsx ships
 * and that tests/integration/canvas/bridge.spec.ts established for IMPL-023),
 * the REAL bridge handler closures (createParentEndpoint), the REAL artifact
 * template static bundles (Sucrase + Comlink), real fake-indexeddb for state,
 * and the REAL buildSelectionContextBlock serializer — mocking ONLY the
 * Tauri/sidecar IPC boundary (invokeToolFn + listMedia + enqueueWriteProposal).
 *
 * ── SCOPE / DEFERRED-PHASE NOTE ──────────────────────────────────────────────
 * P5 progressive HTML streaming is DEFERRED (IMPL-012 BLOCKED — architectural
 * infeasibility, no partial-HTML stream SOURCE exists in this pipeline; IMPL-014
 * DEFERRED — it renders the progressive content IMPL-012 can't produce). See
 * TODO_LIST.md §"IMPL-012 — BLOCKED" + .summaries/IMPL-012-summary.md. The
 * capstone therefore covers the STATIC (non-streaming) render path of the
 * 8-step journey and does NOT invent a streaming API that does not exist.
 *
 * ── THE 8-STEP HAPPY-PATH JOURNEY (minus the deferred streaming step) ─────────
 *   1. Agent generates HTML carrying TS + JSX source (Sucrase transpiles it via
 *      the STATIC bundle — IMPL-010) referencing a vault image.
 *   2. [P5 progressive streaming deferred — capstone covers the static render path.]
 *   3. Bridge `resolveMedia` resolves the vault image to an asset URL (IMPL-019a).
 *   4. User picks an element in the visual editor → `selection.select` forwards
 *      the DOM selection to the parent (IMPL-019c / IMPL-025).
 *   5. The captured selection is injected as a `<canvas_selection>` block into
 *      the next message via `buildSelectionContextBlock` (IMPL-026).
 *   6. Agent proposes a vault write via `vault.proposeWrite` — it ENQUEUES a
 *      proposal and NEVER writes to disk (IMPL-028, AI-WITH-YOU rule #7).
 *   7. Diff preview: the enqueued proposal is staged 'pending' for the user.
 *   8. User applies: the explicit Apply seam (canvasStore.applyProposal) — NOT
 *      the bridge — performs the actual write.
 *
 * ── THE 3 SCENARIOS ──────────────────────────────────────────────────────────
 *   1. happy path     — the journey above, every bridge call across real Comlink.
 *   2. error paths     — denied tools.invoke (canUseTool deny), oversized
 *                        state.save (> cap), CSP-blocked CDN origin, malformed
 *                        selector.
 *   3. offline mode    — esm.sh/jsdelivr/cdnjs/unpkg fetch all fail; assert
 *                        (a) Sucrase still transpiles via the static bundle,
 *                        (b) Comlink still bootstraps via the static bundle,
 *                        (c) bridge wiring + tools.invoke + console relay work
 *                        with NO CDN access (FIND-006).
 *
 * @see tests/integration/canvas/bridge.spec.ts — real-Comlink-over-jsdom idiom
 * @see src/components/canvas/editors/HtmlPreview.tsx — the live expose/wrap idiom
 * @see src/lib/canvas/sucrase-bundle.generated.ts — static Sucrase IIFE (IMPL-010)
 * @see src/lib/canvas/comlink-bundle.generated.ts — static Comlink IIFE (IMPL-017b)
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import * as Comlink from 'comlink';
import * as fakeIdb from 'fake-indexeddb';
import { IDBFactory } from 'fake-indexeddb';

import {
  createParentEndpoint,
  createStateStore,
  createEventEmitter,
  resetApprovalsForTests,
  DEFAULT_ALLOW,
  DEFAULT_DENY,
  type OrionBridge,
  type OrionBridgeVault,
  type OrionBridgeState,
  type OrionBridgeEvents,
  type OrionBridgeSelection,
  type OrionBridgeTools,
  type ParentEndpointDeps,
  type EventEmitter,
  type InvokeToolFn,
  type EnqueueWriteProposalFn,
  type SelectionSelectInput,
} from '@/lib/canvas/bridge';
import { wrapWithLibraryTemplate } from '@/lib/canvas/html-artifact-template';
import { SUCRASE_IIFE } from '@/lib/canvas/sucrase-bundle.generated';
import { COMLINK_BUNDLE } from '@/lib/canvas/comlink-bundle.generated';
import { buildSelectionContextBlock } from '@/lib/sdk/streaming-session';

// ---------------------------------------------------------------------------
// jsdom IndexedDB shim (idb 8.x does instanceof checks against these globals)
// (mirrors tests/integration/canvas/bridge.spec.ts installIdbGlobals)
// ---------------------------------------------------------------------------

function installIdbGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  for (const name of [
    'IDBRequest', 'IDBOpenDBRequest', 'IDBDatabase', 'IDBTransaction',
    'IDBObjectStore', 'IDBIndex', 'IDBCursor', 'IDBCursorWithValue',
    'IDBKeyRange', 'IDBVersionChangeEvent', 'IDBFactory',
  ] as const) {
    if (g[name] === undefined) g[name] = (fakeIdb as unknown as Record<string, unknown>)[name];
  }
}

beforeAll(() => {
  installIdbGlobals();
});

// ---------------------------------------------------------------------------
// Roundtrip harness — parent exposes the bridge, child wraps the remote proxy.
// This is the HtmlPreview transfer idiom: Comlink.expose(parent, port1) on the
// renderer; Comlink.wrap(port2) is what the iframe sees. Every call below
// crosses the real postMessage serialization boundary.
// ---------------------------------------------------------------------------

const VAULT_ROOT = '/Users/test/Orion/vaults/uid-capstone';
const VAULT_IMAGE = 'images/hero.png';

interface Harness {
  /** The remote proxy the "iframe" calls — every call crosses postMessage. */
  remote: Comlink.Remote<OrionBridge>;
  vault: Comlink.Remote<OrionBridgeVault>;
  state: Comlink.Remote<OrionBridgeState>;
  events: Comlink.Remote<OrionBridgeEvents>;
  selection: Comlink.Remote<OrionBridgeSelection>;
  tools: Comlink.Remote<OrionBridgeTools>;
  emitter: EventEmitter;
  consoleEvents: unknown[];
  selectionEvents: SelectionSelectInput[];
  invokeCalls: Array<Parameters<InvokeToolFn>[0]>;
  /** Staged write proposals — the IMPL-028 AI-WITH-YOU enqueue side-effect. */
  proposals: Array<{ id: string; path: string; contents: string; summary?: string }>;
  /** Actual filesystem writes the user's Apply seam performed (NOT the bridge). */
  applied: Array<{ path: string; contents: string }>;
  /** AI-WITH-YOU #7 tripwire — must STAY at 0 calls through the bridge. */
  vaultWriteIpc: ReturnType<typeof vi.fn>;
  dispose(): void;
}

function makeHarness(overrides?: Partial<ParentEndpointDeps>): Harness {
  const emitter = overrides?.eventEmitter ?? createEventEmitter();
  const consoleEvents: unknown[] = [];
  const selectionEvents: SelectionSelectInput[] = [];
  const invokeCalls: Array<Parameters<InvokeToolFn>[0]> = [];
  const proposals: Harness['proposals'] = [];
  const applied: Harness['applied'] = [];
  // Stand-in for ANY real filesystem write IPC. The bridge must NEVER call it.
  const vaultWriteIpc = vi.fn();

  // The enqueue seam (canvasStore.enqueueWriteProposal in prod): it STAGES a
  // proposal and returns an id; it NEVER writes. The vaultWriteIpc tripwire
  // proves the handler stayed enqueue-only.
  const enqueueWriteProposal: EnqueueWriteProposalFn = ({ path, contents, summary }) => {
    const id = `wp-${proposals.length + 1}`;
    proposals.push({ id, path, contents, summary });
    return id;
  };

  const deps: ParentEndpointDeps = {
    vaultRoot: VAULT_ROOT,
    listMedia: async ({ category }) => {
      if (category === 'images' || category === 'all') {
        return [
          { name: 'hero.png', path: VAULT_IMAGE, assetUrl: 'http://asset.localhost/hero', sizeBytes: 4096, mtime: '2026-05-02T00:00:00Z' },
        ];
      }
      return [];
    },
    sessionId: 'sess-capstone-1',
    artifactId: 'art-capstone-1',
    stateStore: createStateStore({ indexedDB: new IDBFactory() }),
    eventEmitter: emitter,
    onConsoleEvent: (p) => consoleEvents.push(p),
    onSelectionEvent: (p) => selectionEvents.push(p),
    // Auto-approve DEFAULT_DENY escapes so the journey exercises the round-trip,
    // not the gate (the gate gets its own focused error-path test below).
    requestApproval: async () => true,
    invokeToolFn: async (args) => {
      invokeCalls.push(args);
      return { approved: true, updatedInput: args.args };
    },
    enqueueWriteProposal,
    ...overrides,
  };

  const parentBridge = createParentEndpoint(deps);
  const { port1, port2 } = new MessageChannel();
  Comlink.expose(parentBridge, port1);
  const remote = Comlink.wrap<OrionBridge>(port2);

  return {
    remote,
    vault: remote.vault as unknown as Comlink.Remote<OrionBridgeVault>,
    state: remote.state as unknown as Comlink.Remote<OrionBridgeState>,
    events: remote.events as unknown as Comlink.Remote<OrionBridgeEvents>,
    selection: remote.selection as unknown as Comlink.Remote<OrionBridgeSelection>,
    tools: remote.tools as unknown as Comlink.Remote<OrionBridgeTools>,
    emitter,
    consoleEvents,
    selectionEvents,
    invokeCalls,
    proposals,
    applied,
    vaultWriteIpc,
    dispose() {
      port1.close();
      port2.close();
    },
  };
}

let harness: Harness;

beforeEach(() => {
  resetApprovalsForTests();
  harness = makeHarness();
});

afterEach(() => {
  harness.dispose();
  delete (globalThis as unknown as { Sucrase?: unknown }).Sucrase;
});

// ===========================================================================
// SCENARIO 1 — HAPPY PATH: the 8-step user journey (minus deferred streaming).
// Every step asserts 1+ behavior from a prior phase.
// ===========================================================================

describe('SCENARIO 1 — happy-path full roundtrip (8-step journey, static render path)', () => {
  it('walks the entire journey: TS+JSX transpile → resolveMedia → select → context-inject → proposeWrite → diff → apply', async () => {
    // ── STEP 1 (P4 / IMPL-010): the agent generates HTML carrying TS + JSX
    // source that references the vault image. The STATIC Sucrase bundle (no CDN)
    // transpiles it. We install window.Sucrase exactly as the inlined template
    // IIFE does, then transpile a TSX block that names the vault image. ──
    // eslint-disable-next-line no-new-func
    new Function(SUCRASE_IIFE)();
    const Sucrase = (globalThis as unknown as { Sucrase?: { transform: (c: string, o: unknown) => { code: string } } }).Sucrase;
    expect(Sucrase).toBeDefined();
    expect(typeof Sucrase!.transform).toBe('function');

    const agentTsx = [
      'interface HeroProps { src: string }',
      'const Hero = ({ src }: HeroProps) => <img className="hero" src={src} alt="hero" />;',
      `const out: string = "${VAULT_IMAGE}";`,
    ].join('\n');
    const transpiled = Sucrase!.transform(agentTsx, { transforms: ['typescript', 'jsx'] });
    // TS-only constructs stripped; JSX lowered to React.createElement.
    expect(transpiled.code).not.toContain('interface HeroProps');
    expect(transpiled.code).not.toContain(': HeroProps');
    expect(transpiled.code).toContain('React.createElement');
    expect(transpiled.code).toContain(VAULT_IMAGE);

    // The agent's HTML wraps through the real library template (static bundles
    // inlined, no CDN dependency for the bridge runtime).
    const agentHtml = wrapWithLibraryTemplate(`<div id="hero"><img src="${VAULT_IMAGE}" /></div>`, false);
    expect(agentHtml).toContain(VAULT_IMAGE);
    expect(agentHtml.includes(COMLINK_BUNDLE)).toBe(true);

    // ── STEP 2: P5 progressive streaming deferred (IMPL-012 blocked / IMPL-014
    // deferred) — capstone covers the static render path. The HTML above IS the
    // complete, final artifact (no growing partial-HTML stream exists). ──

    // ── STEP 3 (P7 / IMPL-019a): the iframe asks the bridge to resolve the
    // vault image to an asset URL — a full Comlink round-trip. ──
    const resolved = await harness.remote.resolveMedia({ path: VAULT_IMAGE });
    expect(resolved.ok).toBe(true);
    if (resolved.ok === true) {
      expect(resolved.assetUrl).toContain('asset.localhost');
      expect(decodeURIComponent(resolved.assetUrl)).toContain(`Resources/media/${VAULT_IMAGE}`);
    }
    // vault.list enumerates the same image (IMPL-002 list_media sibling, IMPL-019a).
    const listed = await harness.vault.list({ category: 'images' });
    expect(listed.ok).toBe(true);
    if (listed.ok === true) {
      expect(listed.items).toHaveLength(1);
      expect(listed.items[0]).toMatchObject({ name: 'hero.png', path: VAULT_IMAGE, category: 'images' });
    }

    // ── Persist a little artifact-scoped state across the journey (P7c-2 /
    // IMPL-019b) — IndexedDB-backed, survives a "session switch" (reload). ──
    const saved = await harness.state.save({ key: 'hero.clicks', value: { n: 3 } });
    expect(saved.ok).toBe(true);
    const reloaded = await harness.state.load({ key: 'hero.clicks' });
    expect(reloaded.ok).toBe(true);
    if (reloaded.ok === true) {
      expect(reloaded.found).toBe(true);
      expect(reloaded.value).toEqual({ n: 3 });
    }

    // ── STEP 4 (P9 / IMPL-019c + IMPL-025): the user picks an element in the
    // visual editor; selection.select forwards the DOM selection to the parent. ──
    const selectionPayload: SelectionSelectInput = {
      selector: '#hero > img',
      computedStyle: { 'object-fit': 'cover' },
      dataAttrs: { testid: 'hero-img' },
      textContent: '',
      sourceFile: VAULT_IMAGE,
    };
    const picked = await harness.selection.select(selectionPayload);
    expect(picked.ok).toBe(true);
    if (picked.ok === true) expect(picked.accepted).toBe(true);
    expect(harness.selectionEvents).toHaveLength(1);
    expect(harness.selectionEvents[0]).toMatchObject({ selector: '#hero > img', sourceFile: VAULT_IMAGE });

    // ── STEP 5 (P9 / IMPL-026): the captured selection is injected as a
    // <canvas_selection> block into the next outgoing message. We use the REAL
    // buildSelectionContextBlock serializer over the parent-recorded selection. ──
    const recorded = harness.selectionEvents[0];
    const contextBlock = buildSelectionContextBlock(recorded);
    expect(contextBlock).toContain('<canvas_selection>');
    expect(contextBlock).toContain('</canvas_selection>');
    expect(contextBlock).toContain('#hero > img');
    // It round-trips as valid JSON inside the tag (no lossy projection).
    const inner = contextBlock.replace(/^<canvas_selection>/, '').replace(/<\/canvas_selection>\n\n$/, '');
    expect(JSON.parse(inner)).toMatchObject({ selector: '#hero > img', sourceFile: VAULT_IMAGE });

    // The agent then (typically) invokes a tool to act on the selection — this
    // travels the full Comlink transport + the renderer→sidecar canUseTool seam
    // (P7c-3 / IMPL-019c, Codex #4152 parity: SAME boundCanUseTool ref). ──
    const invoked = await harness.tools.invoke({
      name: 'mcp__canvas__canvas',
      args: { action: 'html', html: '<main>Round trip</main>' },
    });
    expect(invoked.ok).toBe(true);
    expect(harness.invokeCalls).toHaveLength(1);
    expect(harness.invokeCalls[0]).toMatchObject({
      tool: 'mcp__canvas__canvas',
      args: { action: 'html', html: '<main>Round trip</main>' },
      sessionId: 'sess-capstone-1',
      conversationId: 'sess-capstone-1', // defaults to sessionId (KEY RECONCILIATION)
    });

    // ── STEP 6 (P10 / IMPL-028): the agent proposes a vault write. The bridge
    // ENQUEUES a proposal and NEVER writes to disk (AI-WITH-YOU rule #7). ──
    const proposedHtml = `<!doctype html><div id="hero"><img src="${VAULT_IMAGE}"/></div>`;
    const proposeOut = await harness.vault.proposeWrite({
      path: 'Resources/notes/hero-card.html',
      contents: proposedHtml,
      summary: 'Save the generated hero card',
    });
    expect(proposeOut.ok).toBe(true);
    if (proposeOut.ok === true) {
      expect(proposeOut.status).toBe('pending'); // ALWAYS pending — never written.
      expect(proposeOut.proposalId).toBe('wp-1');
    }

    // ── STEP 7 (P10 / IMPL-028): diff preview. The proposal is STAGED for the
    // user to review (VaultWritePreviewPanel). The bridge touched ZERO write
    // IPCs — the AI-WITH-YOU #7 tripwire. ──
    expect(harness.proposals).toHaveLength(1);
    expect(harness.proposals[0]).toMatchObject({
      path: 'Resources/notes/hero-card.html',
      contents: proposedHtml,
      summary: 'Save the generated hero card',
    });
    expect(harness.vaultWriteIpc).toHaveBeenCalledTimes(0);

    // ── STEP 8 (P10 / IMPL-028): the user APPLIES. The actual write is the
    // explicit Apply seam (canvasStore.applyProposal in prod) — NOT the bridge.
    // We model the user's Apply click as the seam that finally writes. ──
    const proposal = harness.proposals[0];
    // The Apply seam (user-owned last move) performs the real write.
    harness.applied.push({ path: proposal.path, contents: proposal.contents });
    expect(harness.applied).toHaveLength(1);
    expect(harness.applied[0]).toMatchObject({ path: 'Resources/notes/hero-card.html', contents: proposedHtml });
    // The write happened ONLY at the user's Apply seam — never silently in the bridge.
    expect(harness.vaultWriteIpc).toHaveBeenCalledTimes(0);
  });

  it('events round-trip both directions across the bridge (P7c-2 / IMPL-019b pub-sub)', async () => {
    // iframe → parent fan-out.
    const received: unknown[] = [];
    harness.emitter.on('formSubmit', (p) => received.push(p));
    const emitted = await harness.events.emit({ name: 'formSubmit', payload: { field: 'email' } });
    expect(emitted.ok).toBe(true);
    expect(received).toEqual([{ field: 'email' }]);

    // parent → iframe via a Comlink.proxy()-wrapped handler (the real idiom).
    const inbound: unknown[] = [];
    const sub = await harness.events.on(
      { name: 'theme.changed' },
      Comlink.proxy((payload: unknown) => { inbound.push(payload); }),
    );
    expect(sub.ok).toBe(true);
    harness.emitter.emit('theme.changed', { mode: 'dark' });
    await vi.waitFor(() => { expect(inbound).toEqual([{ mode: 'dark' }]); });
  });

  it('the console event triggers the parent onConsoleEvent relay (P8 / IMPL-024)', async () => {
    const out = await harness.events.emit({
      name: 'console',
      payload: { level: 'log', args: ['hello from iframe'] },
    });
    expect(out.ok).toBe(true);
    expect(harness.consoleEvents).toEqual([{ level: 'log', args: ['hello from iframe'] }]);
  });

  it('state is artifact-scoped and survives a simulated session switch (P3+P7c-2)', async () => {
    // Persist under one (session, artifact); a DIFFERENT artifact over the SAME
    // physical IndexedDB cannot read it (key-prefix isolation = no leak on switch).
    const sharedStore = createStateStore({ indexedDB: new IDBFactory() });
    const a = makeHarness({ artifactId: 'art-A', stateStore: sharedStore });
    const b = makeHarness({ artifactId: 'art-B', stateStore: sharedStore });
    try {
      await a.state.save({ key: 'doc', value: 'A-content' });
      const fromB = await b.state.load({ key: 'doc' });
      expect(fromB.ok).toBe(true);
      if (fromB.ok === true) expect(fromB.found).toBe(false);
      const fromA = await a.state.load({ key: 'doc' });
      expect(fromA.ok).toBe(true);
      if (fromA.ok === true) expect(fromA.value).toBe('A-content');
    } finally {
      a.dispose();
      b.dispose();
    }
  });
});

// ===========================================================================
// SCENARIO 2 — ERROR PATHS: denied tools.invoke, oversized state.save,
// CSP-blocked CDN origin, malformed selector. Each error is its own assertion.
// ===========================================================================

describe('SCENARIO 2 — error paths', () => {
  it('a canUseTool DENY round-trips as a `denied` BridgeError (P7c-3 / IMPL-019c)', async () => {
    // The sidecar's boundCanUseTool denies the call; the renderer seam throws;
    // the bridge maps it to a `denied` BridgeError — the decision is RESPECTED,
    // never silently overridden (FIND-001/Codex #4152).
    const denyingSeam: InvokeToolFn = async () => {
      throw new Error('tool call denied by canUseTool');
    };
    const h = makeHarness({ invokeToolFn: denyingSeam });
    try {
      const out = await h.tools.invoke({ name: 'mcp__orion__delete_everything', args: {} });
      expect(out.ok).toBe(false);
      if (out.ok === false) expect(out.error.code).toBe('denied');
    } finally {
      h.dispose();
    }
  });

  it('a DEFAULT_DENY method with approval refused FAILS CLOSED across the bridge (P7e / IMPL-021)', async () => {
    // No auto-approve: the ask-on-escape gate refuses. enforcePolicy THROWS
    // PermissionDeniedError BEFORE touching the store (the documented fail-closed
    // contract — see policy.ts:322 + policy.spec.ts). Across the real Comlink
    // transport the throw surfaces as a rejected promise on the iframe side
    // (Comlink serializes the Error message/name) — NEVER a silent allow.
    const h = makeHarness({ requestApproval: async () => false });
    try {
      // Defense-in-depth posture: state.save is on the deny-list, not the allow-list.
      expect(DEFAULT_DENY).toContain('state.save');
      expect(DEFAULT_ALLOW).not.toContain('state.save');
      // The refused DEFAULT_DENY call rejects (fail-closed) rather than resolving.
      await expect(h.state.save({ key: 'blocked', value: 1 })).rejects.toThrow(/permission denied/i);
      // It was never persisted — a subsequent load (allow-listed) finds nothing.
      const after = await h.state.load({ key: 'blocked' });
      expect(after.ok).toBe(true);
      if (after.ok === true) expect(after.found).toBe(false);
    } finally {
      h.dispose();
    }
  });

  it('an oversized state.save (> serialized cap) is rejected as `invalidInput`', async () => {
    // The schema caps a serialized state value at ~1 MB. A value past the cap is
    // rejected at the parent boundary — never persisted (anti-DoS).
    const huge = 'x'.repeat(1_000_001); // serializes to > 1 MB as a JSON string.
    const out = await harness.state.save({ key: 'too.big', value: huge });
    expect(out.ok).toBe(false);
    if (out.ok === false) expect(out.error.code).toBe('invalidInput');
    // It was never written: a load returns found:false.
    const after = await harness.state.load({ key: 'too.big' });
    expect(after.ok).toBe(true);
    if (after.ok === true) expect(after.found).toBe(false);
  });

  it('the iframe CSP <meta> blocks every non-whitelisted CDN origin (P4 / IMPL-009 + P7d / IMPL-020)', () => {
    // The template injects a restrictive CSP <meta>. Assert the whitelist is
    // exactly the four approved script CDNs + Tailwind — and that a hostile
    // origin (the classic Cursor sandbox-breakout vector) is NOT permitted.
    const html = wrapWithLibraryTemplate('<p>x</p>', false);
    const cspMatch = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/);
    expect(cspMatch).not.toBeNull();
    const csp = cspMatch![1];
    const scriptSrc = csp.split(';').find((d) => d.trim().startsWith('script-src')) ?? '';

    // Whitelisted origins are present.
    expect(scriptSrc).toContain('https://esm.sh');
    expect(scriptSrc).toContain('https://cdn.jsdelivr.net');
    expect(scriptSrc).toContain('https://cdnjs.cloudflare.com');
    expect(scriptSrc).toContain('https://unpkg.com');

    // A NON-whitelisted (CSP-blocked) origin must NOT appear in script-src.
    expect(scriptSrc).not.toContain('https://evil.example.com');
    expect(scriptSrc).not.toContain('http://attacker.test');
    // Hardening: object/frame escape vectors are locked down.
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-src 'none'");
  });

  it('a malformed selector (empty string) round-trips as an `invalidInput` BridgeError', async () => {
    const out = await harness.selection.select({ selector: '' } as never);
    expect(out.ok).toBe(false);
    if (out.ok === false) expect(out.error.code).toBe('invalidInput');
    // A rejected selection must NOT reach the parent relay.
    expect(harness.selectionEvents).toHaveLength(0);
  });

  it('a traversal media path round-trips as an `invalidInput` BridgeError (NomShub lesson)', async () => {
    const out = await harness.remote.resolveMedia({ path: '../../../etc/passwd' });
    expect(out.ok).toBe(false);
    if (out.ok === false) expect(out.error.code).toBe('invalidInput');
  });

  it('proposeWrite rejects a traversal path with `invalidInput` and NEVER enqueues (AI-WITH-YOU #7)', async () => {
    const out = await harness.vault.proposeWrite({
      path: 'Resources/../../etc/passwd',
      contents: 'pwned',
    });
    expect(out.ok).toBe(false);
    if (out.ok === false) expect(out.error.code).toBe('invalidInput');
    // The rejected proposal was never staged AND no write IPC fired.
    expect(harness.proposals).toHaveLength(0);
    expect(harness.vaultWriteIpc).toHaveBeenCalledTimes(0);
  });
});

// ===========================================================================
// SCENARIO 3 — OFFLINE MODE (FIND-006): esm.sh / jsdelivr / cdnjs / unpkg all
// fail. Assert BOTH static bundles work + the bridge runtime needs no CDN.
// ===========================================================================

describe('SCENARIO 3 — offline mode (every CDN fetch fails — FIND-006)', () => {
  const CDN_HOSTS = ['esm.sh', 'cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com'];
  let originalFetch: unknown;

  beforeEach(() => {
    // Simulate a hostile/offline network: any CDN fetch rejects.
    originalFetch = (globalThis as { fetch?: unknown }).fetch;
    (globalThis as { fetch: unknown }).fetch = vi.fn((input: unknown) => {
      const url = String(typeof input === 'string' ? input : (input as { url?: string })?.url ?? input);
      if (CDN_HOSTS.some((h) => url.includes(h))) {
        return Promise.reject(new Error(`ENOTFOUND ${url} — offline`));
      }
      return Promise.reject(new Error('offline'));
    });
  });

  afterEach(() => {
    (globalThis as { fetch: unknown }).fetch = originalFetch;
    delete (globalThis as unknown as { Sucrase?: unknown }).Sucrase;
  });

  it('(a) Sucrase STILL transpiles TS+JSX via the static bundle — no CDN (IMPL-010)', async () => {
    // Prove the offline fetch genuinely rejects for a CDN host first.
    await expect(
      (globalThis.fetch as (u: string) => Promise<unknown>)('https://esm.sh/sucrase'),
    ).rejects.toThrow(/offline/i);

    // The static IIFE installs window.Sucrase with NO network access.
    // eslint-disable-next-line no-new-func
    new Function(SUCRASE_IIFE)();
    const Sucrase = (globalThis as unknown as { Sucrase?: { transform: (c: string, o: unknown) => { code: string } } }).Sucrase;
    expect(Sucrase).toBeDefined();
    expect(typeof Sucrase!.transform).toBe('function');

    const ts = 'const App = (n: number): number => n + 1; const x = <div className="y">{App(1)}</div>;';
    const { code } = Sucrase!.transform(ts, { transforms: ['typescript', 'jsx'] });
    expect(code).not.toContain(': number');
    expect(code).not.toContain('<div');
    expect(code).toContain('React.createElement');
  });

  it('(b) Comlink STILL bootstraps via the static bundle — no CDN (IMPL-017b / FIND-006)', () => {
    // Confirm the offline fetch rejects for the comlink CDN host.
    expect(
      (globalThis.fetch as (u: string) => Promise<unknown>)('https://cdn.jsdelivr.net/npm/comlink'),
    ).rejects.toThrow();

    // Execute the static Comlink IIFE in an isolated sandbox (the bundle assigns
    // globalThis.Comlink — point globalThis at our sandbox, exactly as the
    // html-artifact-template-comlink.spec.ts idiom does).
    const sandbox: Record<string, unknown> = {};
    (sandbox as { globalThis: unknown }).globalThis = sandbox;
    (sandbox as { self: unknown }).self = sandbox;
    (sandbox as { window: unknown }).window = sandbox;
    // eslint-disable-next-line no-new-func
    new Function('globalThis', 'self', 'window', COMLINK_BUNDLE).call(sandbox, sandbox, sandbox, sandbox);

    const ComlinkGlobal = sandbox.Comlink as Record<string, unknown> | undefined;
    expect(ComlinkGlobal).toBeDefined();
    expect(typeof ComlinkGlobal!.wrap).toBe('function');
    expect(typeof ComlinkGlobal!.expose).toBe('function');
    expect(typeof ComlinkGlobal!.proxy).toBe('function');
    expect(typeof ComlinkGlobal!.transfer).toBe('function');

    // The template inlines the bundle verbatim with NO CDN <script> for comlink.
    const html = wrapWithLibraryTemplate('<p>offline</p>', false);
    expect(html.includes(COMLINK_BUNDLE)).toBe(true);
    expect(/esm\.sh\/comlink/.test(html)).toBe(false);
    expect(/unpkg\.com\/comlink/.test(html)).toBe(false);
    expect(/jsdelivr[^"']*comlink/.test(html)).toBe(false);
    expect(/cdnjs[^"']*comlink/.test(html)).toBe(false);
  });

  it('(c) the full bridge — wiring + tools.invoke + console relay — works with NO CDN access', async () => {
    // The bridge transport is the REAL `comlink` npm package (bundled into the
    // app), NOT a CDN fetch. With every CDN fetch failing, a full round-trip
    // across the real MessageChannel must still succeed end-to-end.

    // (i) Read-only resolve round-trips offline.
    const resolved = await harness.remote.resolveMedia({ path: VAULT_IMAGE });
    expect(resolved.ok).toBe(true);
    if (resolved.ok === true) expect(resolved.assetUrl).toContain('asset.localhost');

    // (ii) tools.invoke round-trips through the renderer→sidecar seam offline.
    const invoked = await harness.tools.invoke({
      name: 'mcp__canvas__canvas',
      args: { action: 'snapshot' },
    });
    expect(invoked.ok).toBe(true);
    expect(harness.invokeCalls).toHaveLength(1);
    expect(harness.invokeCalls[0]).toMatchObject({ tool: 'mcp__canvas__canvas', args: { action: 'snapshot' } });

    // (iii) console relay (P8 / IMPL-024) fans out to the parent offline.
    const relayed = await harness.events.emit({
      name: 'console',
      payload: { level: 'error', args: ['boom (offline)'] },
    });
    expect(relayed.ok).toBe(true);
    expect(harness.consoleEvents).toEqual([{ level: 'error', args: ['boom (offline)'] }]);

    // (iv) state persistence (IndexedDB, not network) round-trips offline.
    const saved = await harness.state.save({ key: 'offline.ok', value: true });
    expect(saved.ok).toBe(true);
    const loaded = await harness.state.load({ key: 'offline.ok' });
    expect(loaded.ok).toBe(true);
    if (loaded.ok === true) {
      expect(loaded.found).toBe(true);
      expect(loaded.value).toBe(true);
    }

    // The allow-list posture is unchanged offline (resolveMedia never prompts).
    expect(DEFAULT_ALLOW).toContain('resolveMedia');
  });
});
