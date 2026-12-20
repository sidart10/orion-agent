/**
 * Integration — orion-anthropic context-variant contract.
 *
 * For EVERY offered bare Claude family — derived from the live
 * chatSettingsStore MODEL_REGISTRY, never hand-listed — proves the five-way
 * agreement for both variants (bare / [1m]):
 *
 *   route (resolver)  ->  registry descriptor  ->  per-query clone
 *   ->  REAL createAgentSession model (the descriptor Pi SDK compaction
 *       derives from)  ->  gauge constants (the values pi-query-lifecycle
 *       emits on BOTH `complete` paths, unit-locked in
 *       pi-query-lifecycle.spec.ts)
 *
 * plus: the public `[1m]` suffix never reaches the descriptor id, and a
 * bare<->[1m] toggle can never share one live session (the wants1M cache
 * metadata + the run-pi-engine `context_variant_change` eviction, whose
 * control flow is unit-locked in run-pi-engine.spec.ts).
 */

import { describe, it, expect, afterEach } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { MODEL_REGISTRY } from '@/stores/chatSettingsStore';
import { routeModel } from '../../../src-tauri/sidecar/engine/model-router.mjs';
import {
  registerOrionAnthropicProvider,
  applyOrionAnthropicContextVariant,
  ORION_ANTHROPIC_MODEL_IDS,
  ORION_ANTHROPIC_PROVIDER,
} from '../../../src-tauri/sidecar/engine/pi-model-registry.mjs';
import {
  ORION_ANTHROPIC_BASE_CONTEXT,
  ORION_ANTHROPIC_1M_CONTEXT,
  ORION_ANTHROPIC_1M_BETA,
} from '../../../src-tauri/sidecar/config/constants.mjs';

const sidecarPackageUrl = (packageName: string, entrypoint: string) =>
  pathToFileURL(
    resolve(process.cwd(), 'src-tauri/sidecar/node_modules', packageName, 'dist', entrypoint),
  ).href;

// Derived from the store: every offered claude-* id (base + [1m] variants).
const OFFERED_CLAUDE_IDS: string[] = Object.values(MODEL_REGISTRY)
  .flatMap((group: { models: Array<{ id: string }> }) => group.models.map((model) => model.id))
  .filter((id) => id.startsWith('claude-'));

const strip1m = (id: string) => (id.endsWith('[1m]') ? id.slice(0, -'[1m]'.length) : id);

function expectedWindow(id: string): number {
  return id.endsWith('[1m]') ? ORION_ANTHROPIC_1M_CONTEXT : ORION_ANTHROPIC_BASE_CONTEXT;
}

describe('offered bare Claude families', () => {
  it('the store offers at least one bare and one [1m] claude variant (derivation sanity)', () => {
    expect(OFFERED_CLAUDE_IDS.length).toBeGreaterThan(0);
    expect(OFFERED_CLAUDE_IDS.some((id) => id.endsWith('[1m]'))).toBe(true);
    expect(OFFERED_CLAUDE_IDS.some((id) => !id.endsWith('[1m]'))).toBe(true);
  });

  it('every offered claude base id is registered on orion-anthropic (store <-> registration parity)', () => {
    const offeredBases = [...new Set(OFFERED_CLAUDE_IDS.map(strip1m))];
    for (const base of offeredBases) {
      expect(ORION_ANTHROPIC_MODEL_IDS, base).toContain(base);
    }
  });

  it('route -> descriptor -> clone -> gauge agree for EVERY offered claude id, both variants', async () => {
    const codingAgent = await import(
      /* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-coding-agent', 'index.js')
    );
    const registry = codingAgent.ModelRegistry.inMemory(codingAgent.AuthStorage.inMemory());
    registerOrionAnthropicProvider(registry, {
      ANTHROPIC_BASE_URL: 'https://worker.example.com',
      ANTHROPIC_AUTH_TOKEN: 'device-test-identity',
    });

    for (const id of OFFERED_CLAUDE_IDS) {
      const wants1M = id.endsWith('[1m]');
      const base = strip1m(id);

      // 1. Resolver: bare-claude rewrite with suffix ownership.
      const route = routeModel(id) as {
        engine: string;
        provider: string;
        modelId: string;
        wants1M: boolean;
      };
      expect(route, id).toEqual({
        engine: 'pi',
        provider: ORION_ANTHROPIC_PROVIDER,
        modelId: base,
        wants1M,
      });

      // 2. Registry descriptor: base window, suffix-free id.
      const descriptor = registry.find(route.provider, route.modelId);
      expect(descriptor, id).toBeTruthy();
      expect(descriptor.id, id).toBe(base);
      expect(descriptor.id.includes('[1m]'), id).toBe(false);
      expect(descriptor.contextWindow, id).toBe(ORION_ANTHROPIC_BASE_CONTEXT);

      // 3. Per-query clone (the descriptor pi-session feeds createAgentSession).
      const resolved = applyOrionAnthropicContextVariant(descriptor, route);
      expect(resolved.contextWindow, id).toBe(expectedWindow(id));
      expect(resolved.id, id).toBe(base);
      if (wants1M) {
        expect(resolved.headers?.['anthropic-beta'], id).toBe(ORION_ANTHROPIC_1M_BETA);
        // Clone never mutates the shared registry descriptor.
        expect(descriptor.contextWindow, id).toBe(ORION_ANTHROPIC_BASE_CONTEXT);
        expect(descriptor.headers?.['anthropic-beta'], id).toBeUndefined();
      } else {
        expect(resolved, id).toBe(descriptor);
        expect(String(resolved.headers?.['anthropic-beta'] ?? ''), id).not.toContain('context-1m');
      }

      // 4. Gauge agreement: pi-query-lifecycle resolves orion-anthropic routes
      // to exactly these constants on BOTH complete emit paths (unit-locked
      // in pi-query-lifecycle.spec.ts) — assert the descriptor the session
      // runs with equals the value the gauge/complete will report.
      expect(resolved.contextWindow, id).toBe(
        route.wants1M ? ORION_ANTHROPIC_1M_CONTEXT : ORION_ANTHROPIC_BASE_CONTEXT,
      );
    }
  });
});

describe('compaction-relevant descriptor reaches the REAL Pi session', () => {
  const createdSessions: Array<{ dispose: () => void }> = [];

  afterEach(() => {
    for (const session of createdSessions.splice(0)) session.dispose();
  });

  it('createAgentSession carries the variant window (bare 200K vs [1m] 1M) — the value compaction derives from', async () => {
    const codingAgent = await import(
      /* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-coding-agent', 'index.js')
    );
    const { createAgentSession, SessionManager, SettingsManager, ModelRegistry, AuthStorage } =
      codingAgent;
    const registry = ModelRegistry.inMemory(AuthStorage.inMemory());
    registerOrionAnthropicProvider(registry, {
      ANTHROPIC_BASE_URL: 'https://worker.example.com',
      ANTHROPIC_AUTH_TOKEN: 'device-test-identity',
    });

    const base = registry.find(ORION_ANTHROPIC_PROVIDER, 'claude-sonnet-4-6');
    const oneMillion = applyOrionAnthropicContextVariant(base, {
      engine: 'pi',
      provider: ORION_ANTHROPIC_PROVIDER,
      modelId: 'claude-sonnet-4-6',
      wants1M: true,
    });

    const bareSession = await createAgentSession({
      cwd: process.cwd(),
      model: base,
      sessionManager: SessionManager.inMemory(),
      settingsManager: SettingsManager.inMemory(),
      modelRegistry: registry,
    });
    createdSessions.push(bareSession.session);
    const oneMillionSession = await createAgentSession({
      cwd: process.cwd(),
      model: oneMillion,
      sessionManager: SessionManager.inMemory(),
      settingsManager: SettingsManager.inMemory(),
      modelRegistry: registry,
    });
    createdSessions.push(oneMillionSession.session);

    expect(bareSession.session.model.contextWindow).toBe(ORION_ANTHROPIC_BASE_CONTEXT);
    expect(oneMillionSession.session.model.contextWindow).toBe(ORION_ANTHROPIC_1M_CONTEXT);
    expect(oneMillionSession.session.model.headers['anthropic-beta']).toBe(ORION_ANTHROPIC_1M_BETA);
    // Same wire identity — the [1m] variant is a window/beta clone, never a
    // different provider model id.
    expect(bareSession.session.model.id).toBe('claude-sonnet-4-6');
    expect(oneMillionSession.session.model.id).toBe('claude-sonnet-4-6');
  });
});

describe('bare<->[1m] toggle can never share one live session', () => {
  it('cache metadata carries wants1M so the run-pi-engine variant eviction can fire', async () => {
    // Real pi-live-session-cache: the metadata pi-session writes at creation
    // must round-trip wants1M — that field is what runPiEngineCached compares
    // against route.wants1M (context_variant_change eviction, unit-locked in
    // run-pi-engine.spec.ts).
    const cache = await import('../../../src-tauri/sidecar/engine/pi-live-session-cache.mjs');
    const conversationId = `variant-toggle-${Date.now()}`;
    const fakeSession = { dispose: () => {} };
    try {
      cache.cacheSession(conversationId, fakeSession, {
        provider: ORION_ANTHROPIC_PROVIDER,
        modelId: 'claude-sonnet-4-6',
        wants1M: false,
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
        conversationId,
      });
      const cached = cache.getSession(conversationId);
      expect(cached?.metadata.wants1M).toBe(false);

      // The toggle predicate: a [1m] request against a bare-cached session
      // MUST mismatch (and vice versa) — the eviction contract's data side.
      const requested = routeModel('claude-sonnet-4-6[1m]') as { wants1M: boolean };
      expect(requested.wants1M).not.toBe(cached?.metadata.wants1M);
    } finally {
      cache.removeSession(conversationId, 'test_cleanup');
    }
  });
});
