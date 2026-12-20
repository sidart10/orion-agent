/**
 * Model Catalog — staleness guard + resolver + parity tests (TASK-005)
 *
 * The anti-drift backbone of the model-catalog single-source-of-truth refactor:
 *
 *  1. STALENESS GUARD — every OFFERED model id (chatSettingsStore.MODEL_REGISTRY)
 *     must resolve to a real contextWindow via getModelInfo, sourced from the
 *     Claude routing constant, the vendored models.dev catalog, OR a documented
 *     MODEL_OVERRIDES entry. Falling through to the DEFAULT fallback
 *     (source === 'default') FAILS the test, listing every unresolved id. Fix a
 *     failure with `npm run update-models` (refresh src/lib/generated/models-catalog.json)
 *     OR by adding a cited MODEL_OVERRIDES entry in src/lib/models.ts — NEVER by a
 *     silent default. MODEL_OVERRIDES is the documented escape valve.
 *
 *  2. Claude [1m]/base routing rule (a documented Orion constant, not a catalog fact).
 *
 *  3. Ground-truth context windows pinned from the VENDORED catalog (so a bad
 *     future catalog/override edit is caught in CI).
 *
 *  4. parseModelRoute <-> routeModel parity for every offered id.
 *
 * @see src/lib/models.ts, src/lib/generated/models-catalog.json
 * @see docs/architecture/model-catalog.md
 */

import { describe, it, expect } from 'vitest';
import { getModelInfo, getContextLimit, parseModelRoute } from '@/lib/models';
import { MODEL_REGISTRY } from '@/stores/chatSettingsStore';
// Parity target: the live sidecar route resolver getModelInfo's parser mirrors.
import { routeModel } from '../../../src-tauri/sidecar/engine/model-router.mjs';

const OFFERED_IDS: string[] = Object.values(MODEL_REGISTRY).flatMap((g) =>
  g.models.map((m) => m.id),
);

describe('model catalog — staleness guard (fail-loud)', () => {
  it('every OFFERED model id resolves to a real contextWindow (never the DEFAULT fallback)', () => {
    const unresolved: string[] = [];
    for (const id of OFFERED_IDS) {
      const info = getModelInfo(id);
      const ok =
        info.source !== 'default' && Number.isFinite(info.contextWindow) && info.contextWindow > 0;
      if (!ok) {
        unresolved.push(`${id}  (source=${info.source}, contextWindow=${info.contextWindow})`);
      }
    }
    expect(
      unresolved,
      `\n${unresolved.length} offered model id(s) do NOT resolve in the vendored catalog.\n` +
        `Fix EACH by either:\n` +
        `  • \`npm run update-models\`  (refresh src/lib/generated/models-catalog.json from models.dev), OR\n` +
        `  • add a cited MODEL_OVERRIDES entry in src/lib/models.ts.\n` +
        `An offered id must NEVER fall back to DEFAULT silently.\n\nUnresolved:\n  ${unresolved.join('\n  ')}\n`,
    ).toEqual([]);
  });

  it('getContextLimit returns a finite, positive window for every offered id', () => {
    for (const id of OFFERED_IDS) {
      const ctx = getContextLimit(id);
      expect(Number.isFinite(ctx) && ctx > 0, `${id} → ${ctx}`).toBe(true);
    }
  });
});

describe('Claude [1m]/base routing rule (documented Orion constant)', () => {
  it('metadata parsing mirrors the bare-Claude Pi transport', () => {
    expect(parseModelRoute('claude-sonnet-4-6')).toEqual({
      engine: 'pi',
      provider: 'orion-anthropic',
      modelId: 'claude-sonnet-4-6',
      wants1M: false,
    });
    expect(parseModelRoute('claude-opus-4-6[1m]')).toEqual({
      engine: 'pi',
      provider: 'orion-anthropic',
      modelId: 'claude-opus-4-6',
      wants1M: true,
    });
  });

  it('base claude-* window is 200K', () => {
    expect(getModelInfo('claude-sonnet-4-6').contextWindow).toBe(200_000);
    expect(getModelInfo('claude-opus-4-6').contextWindow).toBe(200_000);
  });

  it('the [1m] suffix routes to 1M (Orion context-1m beta)', () => {
    expect(getModelInfo('claude-sonnet-4-6[1m]').contextWindow).toBe(1_000_000);
    expect(getModelInfo('claude-opus-4-6[1m]').contextWindow).toBe(1_000_000);
  });

  it('Claude resolves from the documented constant, not the catalog', () => {
    expect(getModelInfo('claude-sonnet-4-6').source).toBe('claude');
  });
});

describe('ground-truth context windows (vendored models.dev catalog)', () => {
  // Pinned from the VENDORED catalog (src/lib/generated/models-catalog.json) —
  // the source of truth this refactor adopts. Locks the real numbers so a bad
  // future catalog/override edit is caught in CI.
  //
  const GROUND_TRUTH: Record<string, number> = {
    'openai/gpt-5.6-sol': 1_050_000,
    'openai/gpt-5.6-terra': 1_050_000,
    'openai/gpt-5.6-luna': 1_050_000,
    'openai/gpt-5.5': 1_050_000,
    'google/gemini-3.1-pro-preview': 1_048_576,
    'openrouter/qwen/qwen3-max': 262_144,
    'openrouter/meta-llama/llama-4-scout': 10_000_000,
    'mistral/mistral-large-2512': 262_144,
    'xai/grok-4.5': 500_000,
    'xai/grok-4.3': 1_000_000,
    'xai/grok-build-0.1': 256_000,
  };

  for (const [id, ctx] of Object.entries(GROUND_TRUTH)) {
    it(`${id} => ${ctx.toLocaleString()}`, () => {
      expect(getModelInfo(id).contextWindow).toBe(ctx);
    });
  }
});

describe('OpenAI Codex (ChatGPT-subscription OAuth) group — VAL-005', () => {
  // The `openai-codex` provider is NOT in the vendored models.dev snapshot, so
  // these offered ids resolve via MODEL_OVERRIDES (cited: exact pinned pi-ai bundled
  // catalog). Lock the curated set + its metadata so a registry/override edit that
  // drops or breaks one is caught in CI.
  const CODEX_IDS = MODEL_REGISTRY.openaiCodex.models.map((m) => m.id);

  it('offers exactly the curated live-proven model set under the "OpenAI (Codex subscription)" group', () => {
    expect(MODEL_REGISTRY.openaiCodex.label).toBe('OpenAI (Codex subscription)');
    expect(MODEL_REGISTRY.openaiCodex.engine).toBe('pi');
    expect(CODEX_IDS).toEqual([
      'openai-codex/gpt-5.4',
      'openai-codex/gpt-5.4-mini',
      'openai-codex/gpt-5.3-codex-spark',
    ]);
  });

  it('every Codex id resolves via the cited override (source=override, reasoning=true)', () => {
    for (const id of CODEX_IDS) {
      const info = getModelInfo(id);
      expect(info.source, `${id} source`).toBe('override');
      expect(info.reasoning, `${id} reasoning`).toBe(true);
      expect(Number.isFinite(info.contextWindow) && info.contextWindow > 0, `${id} ctx`).toBe(true);
    }
  });

  const CODEX_GROUND_TRUTH: Record<string, { ctx: number; out: number }> = {
    'openai-codex/gpt-5.4': { ctx: 272_000, out: 128_000 },
    'openai-codex/gpt-5.4-mini': { ctx: 272_000, out: 128_000 },
    'openai-codex/gpt-5.3-codex-spark': { ctx: 128_000, out: 128_000 },
  };
  for (const [id, { ctx, out }] of Object.entries(CODEX_GROUND_TRUTH)) {
    it(`${id} => ctx ${ctx.toLocaleString()}, maxOutput ${out.toLocaleString()}`, () => {
      const info = getModelInfo(id);
      expect(info.contextWindow).toBe(ctx);
      expect(info.maxOutput).toBe(out);
    });
  }
});

describe('Claude Pro/Max (Anthropic OAuth) group', () => {
  const ANTHROPIC_OAUTH_IDS = MODEL_REGISTRY.anthropicOAuth.models.map((m) => m.id);

  it('offers the curated Pi-routed Claude subscription model set', () => {
    expect(MODEL_REGISTRY.anthropicOAuth.label).toBe('Claude Pro/Max');
    expect(MODEL_REGISTRY.anthropicOAuth.engine).toBe('pi');
    expect(ANTHROPIC_OAUTH_IDS).toEqual([
      'anthropic/claude-fable-5',
      'anthropic/claude-sonnet-5',
      'anthropic/claude-sonnet-4-6',
      'anthropic/claude-opus-4-8',
      'anthropic/claude-opus-4-7',
      'anthropic/claude-opus-4-6',
      'anthropic/claude-haiku-4-5-20251001',
    ]);
  });

  it('every Claude Pro/Max id resolves from the catalog and routes through provider anthropic', () => {
    for (const id of ANTHROPIC_OAUTH_IDS) {
      const info = getModelInfo(id);
      const route = routeModel(id) as { engine: string; provider?: string };
      expect(info.source, `${id} source`).toBe('catalog');
      expect(route.engine, `${id} engine`).toBe('pi');
      expect(route.provider, `${id} provider`).toBe('anthropic');
      expect(Number.isFinite(info.contextWindow) && info.contextWindow > 0, `${id} ctx`).toBe(true);
    }
  });
});

describe('parseModelRoute <-> routeModel parity', () => {
  it('matches the sidecar routeModel (engine/provider/modelId) for every offered id', () => {
    const mismatches: string[] = [];
    for (const id of OFFERED_IDS) {
      const a = parseModelRoute(id) as { engine: string; provider?: string; modelId?: string };
      const b = routeModel(id) as { engine: string; provider?: string; modelId?: string };
      if (a.engine !== b.engine || a.provider !== b.provider || a.modelId !== b.modelId) {
        mismatches.push(
          `${id}: parseModelRoute=${JSON.stringify(a)} routeModel=${JSON.stringify(b)}`,
        );
      }
    }
    expect(
      mismatches,
      `parseModelRoute diverged from the sidecar routeModel:\n  ${mismatches.join('\n  ')}\n`,
    ).toEqual([]);
  });
});
