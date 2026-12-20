/**
 * IMPL-005 / F-006b R2 mitigation — default-derive path coverage for
 * `proxyInternalMcp` in `buildPiCustomTools()` (mcp-bridge.mjs:587-592).
 *
 * Coverage gap targeted by this spec:
 *   - tests/unit/sidecar/engine/model-router.spec.ts already pins
 *     `isOpenAiResponsesModel()` in isolation (25 assertions).
 *   - tests/integration/sidecar/pi-proxy-internal.spec.ts already pins the
 *     EXPLICIT override path (proxyInternalMcp: true / false).
 *   - But the DEFAULT-DERIVE surface — caller omits `proxyInternalMcp`, the
 *     bridge consults `isOpenAiResponsesModel(route)` — is NOT directly
 *     tested today. Drift in either the frozen
 *     `OPENAI_RESPONSES_API_PROVIDERS` set OR the resolver code path at
 *     mcp-bridge.mjs:587-592 would slip silently.
 *
 * Observable behavior used to assert "proxy ON vs OFF" without poking at
 * private state:
 *   - Proxy ON  -> customTools contains the `mcp` proxy AND no `mcp__*`
 *                  bridged names.
 *   - Proxy OFF -> customTools contains `mcp__*` bridged names (legacy
 *                  37-tool surface), specifically `mcp__orion-tools__context_cache`.
 *
 * Fixture coverage (8 total — per IMPL-005 convergence criteria):
 *   1-3. should-default-ON   : openai, openai-codex, azure-openai-responses
 *   4-7. should-default-OFF  : google, openrouter, anthropic, unknown-slug
 *   8.   escape-hatch        : explicit proxyInternalMcp=true beats
 *                              should-default-OFF provider (google)
 *
 * Mocking pattern: canonical Pi-runner triple-mock prelude (matches
 * mcp-bridge-schema-snapshot.spec.ts + pi-proxy-internal.spec.ts) so
 * importing pi-tools.mjs (transitive via buildPiCustomTools →
 * createOrionTools) does NOT pull `@earendil-works/pi-coding-agent` TUI deps
 * into the jsdom unit project.
 */
import { describe, it, expect, vi } from 'vitest';

// Canonical Pi-runner triple-mock prelude (4-level relative path matches
// the rest of tests/unit/sidecar/engine/*.spec.ts).
vi.mock('../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs', () => ({
  runSubagent: vi.fn().mockResolvedValue({ text: '', error: false, exitCode: 0 }),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-chain-executor.mjs', () => ({
  executeChain: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '' }] }),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs', () => ({
  executeParallel: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '' }] }),
}));

import { buildPiCustomTools } from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';

// Shared deps — every fixture varies ONLY the `route` (and, for fixture 8,
// the explicit override). Holding the rest constant pins the test to the
// default-derive code path.
const baseDeps = {
  conversationId: 'gate-conv',
  requestId: 'gate-req',
  log: () => {},
  memoryInvoke: () => Promise.resolve([]),
  cwd: process.cwd(),
  effort: 'low',
};

// Helper: read observable proxy state from the customTools envelope.
function readProxyState(tools: any[]): { proxyOn: boolean; bridgedNames: string[] } {
  const names = tools.map((t) => String(t?.name || ''));
  const hasMcpProxy = names.includes('mcp');
  const bridgedNames = names.filter((n) => n.startsWith('mcp__'));
  // Proxy ON contract (Phase 5b): `mcp` proxy registered AND no `mcp__*`
  // bridged names. Proxy OFF: bridged names present. Both conditions must
  // align — if `mcp` is missing AND bridged are missing, the test would
  // silently pass either way; we require BOTH signals to agree.
  return {
    proxyOn: hasMcpProxy && bridgedNames.length === 0,
    bridgedNames,
  };
}

describe('mcp-bridge buildPiCustomTools — default proxyInternalMcp resolver (mcp-bridge.mjs:587-592)', () => {
  // ─── Fixtures 1-3: should-default-ON (OpenAI Responses-API providers) ────
  describe('should default proxyInternalMcp=true for OpenAI Responses-API providers', () => {
    it('Fixture 1: provider=openai (omitted override) should default proxy ON', async () => {
      const result = await buildPiCustomTools({
        ...baseDeps,
        route: { engine: 'pi', provider: 'openai', modelId: 'gpt-5-mini' },
        // proxyInternalMcp intentionally omitted — exercises default-derive path
      });
      const { proxyOn, bridgedNames } = readProxyState(result.tools as any[]);
      expect(proxyOn).toBe(true);
      expect(bridgedNames).toEqual([]);
    });

    it('Fixture 2: provider=openai-codex (omitted override) should default proxy ON', async () => {
      const result = await buildPiCustomTools({
        ...baseDeps,
        route: { engine: 'pi', provider: 'openai-codex', modelId: 'gpt-5.1-codex' },
      });
      const { proxyOn, bridgedNames } = readProxyState(result.tools as any[]);
      expect(proxyOn).toBe(true);
      expect(bridgedNames).toEqual([]);
    });

    it('Fixture 3: provider=azure-openai-responses (omitted override) should default proxy ON', async () => {
      const result = await buildPiCustomTools({
        ...baseDeps,
        route: {
          engine: 'pi',
          provider: 'azure-openai-responses',
          modelId: 'gpt-4o',
        },
      });
      const { proxyOn, bridgedNames } = readProxyState(result.tools as any[]);
      expect(proxyOn).toBe(true);
      expect(bridgedNames).toEqual([]);
    });
  });

  // ─── Fixtures 4-7: should-default-OFF (lenient + unknown providers) ──────
  describe('should default proxyInternalMcp=false for lenient + unknown providers', () => {
    it('Fixture 4: provider=google (Gemini, omitted override) should default proxy OFF (legacy bridged surface)', async () => {
      const result = await buildPiCustomTools({
        ...baseDeps,
        route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      });
      const { proxyOn, bridgedNames } = readProxyState(result.tools as any[]);
      expect(proxyOn).toBe(false);
      expect(bridgedNames).toContain('mcp__orion-tools__context_cache');
    });

    it('Fixture 5: provider=openrouter (omitted override) should default proxy OFF', async () => {
      const result = await buildPiCustomTools({
        ...baseDeps,
        route: {
          engine: 'pi',
          provider: 'openrouter',
          modelId: 'anthropic/claude-3.5-sonnet',
        },
      });
      const { proxyOn, bridgedNames } = readProxyState(result.tools as any[]);
      expect(proxyOn).toBe(false);
      expect(bridgedNames).toContain('mcp__orion-tools__context_cache');
    });

    it('Fixture 6: provider=anthropic (Anthropic-via-Pi, omitted override) should default proxy OFF', async () => {
      const result = await buildPiCustomTools({
        ...baseDeps,
        route: {
          engine: 'pi',
          provider: 'anthropic',
          modelId: 'claude-sonnet-4-6',
        },
      });
      const { proxyOn, bridgedNames } = readProxyState(result.tools as any[]);
      expect(proxyOn).toBe(false);
      expect(bridgedNames).toContain('mcp__orion-tools__context_cache');
    });

    it('Fixture 7: provider=unknown-slug (conservative, omitted override) should default proxy OFF', async () => {
      const result = await buildPiCustomTools({
        ...baseDeps,
        route: {
          engine: 'pi',
          provider: 'some-future-provider-not-yet-classified',
          modelId: 'some-model',
        },
      });
      const { proxyOn, bridgedNames } = readProxyState(result.tools as any[]);
      // Unknown-slug is the conservative-default signal: until F-006/Phase
      // 5b classification adds the slug to OPENAI_RESPONSES_API_PROVIDERS,
      // the bridge MUST NOT silently flip to proxy mode.
      expect(proxyOn).toBe(false);
      expect(bridgedNames).toContain('mcp__orion-tools__context_cache');
    });
  });

  // ─── Fixture 8: escape-hatch (explicit override beats default) ──────────
  describe('escape hatch: explicit proxyInternalMcp=true beats should-default-OFF provider', () => {
    it('Fixture 8: provider=google + explicit proxyInternalMcp=true -> proxy ON (override wins)', async () => {
      const result = await buildPiCustomTools({
        ...baseDeps,
        route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
        // EXPLICIT true overrides the default-OFF that fixture 4 demonstrates.
        proxyInternalMcp: true,
      });
      const { proxyOn, bridgedNames } = readProxyState(result.tools as any[]);
      expect(proxyOn).toBe(true);
      expect(bridgedNames).toEqual([]);
    });
  });
});
