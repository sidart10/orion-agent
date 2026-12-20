/**
 * Extra Pi model descriptors — offered models that pi-ai's BUNDLED snapshot
 * (`@earendil-works/pi-ai/dist/models.generated.js`) does not yet carry.
 *
 * WHY THIS EXISTS
 * ---------------
 * Orion offers Pi models in `src/stores/chatSettingsStore.ts::MODEL_REGISTRY`.
 * At runtime a model is resolved to a descriptor (baseUrl + api + cost +
 * contextWindow) via pi-ai's `getModel(provider, modelId)` / the registry's
 * `find()`, both of which read pi-ai's bundled models.dev snapshot. When a model
 * ships AFTER the pinned pi-ai release, those return `undefined` and the model
 * silently fails to run (and `scripts/check-offered-models.mjs` fails CI).
 *
 * The bundle's suggested remedy ("bump @earendil-works/pi-ai") only works once
 * pi-ai publishes a snapshot that carries the id. For a brand-new model it does
 * not yet, so we construct the descriptor inline here — the SAME pattern the
 * engine already uses for local Ollama models in `pi-session.mjs`, but promoted
 * to a shared single source of truth so EVERY `getModel()` call site (the run
 * path, the context-window gauge, the subagent runner) and the CI gate resolve
 * it identically. Each descriptor is byte-shaped like a real
 * `getModel('openrouter', '…')` result so it is a drop-in at every site.
 *
 * Numbers are transcribed verbatim from models.dev (the same authoritative
 * source `npm run update-models` vendors into
 * `src/lib/generated/models-catalog.json`). When a future pi-ai bump carries the
 * id natively, delete the corresponding entry here — `getModel()` will win first
 * at every site and this map becomes a no-op for it.
 *
 * @module engine/pi-extra-models
 */

/**
 * Map of `${provider}/${modelId}` → pi-ai-shaped model descriptor.
 *
 * Keep this MINIMAL — only ids that (a) are offered in MODEL_REGISTRY and
 * (b) are absent from the pinned pi-ai bundle. Mirror the exact field shape of a
 * real `getModel()` result (id, name, api, provider, baseUrl, reasoning, input,
 * cost{input,output,cacheRead,cacheWrite}, contextWindow, maxTokens).
 *
 * @type {Readonly<Record<string, Record<string, unknown>>>}
 */
export const EXTRA_PI_MODELS = Object.freeze({
  // GLM-5.2 (z.ai, released 2026-06-13) via OpenRouter — mirrors the existing
  // openrouter/z-ai/glm-5.1 wiring. 1M context / 131K output. Pricing from
  // models.dev openrouter/z-ai/glm-5.2 (input 1.2, output 4.1, cache_read 0.2).
  // pi-ai ≤0.73.1 does not carry it; remove once a bump does.
  'openrouter/z-ai/glm-5.2': {
    id: 'z-ai/glm-5.2',
    name: 'Z.ai: GLM 5.2',
    api: 'openai-completions',
    provider: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    reasoning: true,
    input: ['text'],
    cost: { input: 1.2, output: 4.1, cacheRead: 0.2, cacheWrite: 0 },
    contextWindow: 1048576,
    maxTokens: 131072,
  },
});

/**
 * Resolve an out-of-bundle Pi model descriptor by `provider` + `modelId`.
 *
 * Returns a FRESH shallow clone (with a cloned `cost`) so callers — e.g. the
 * OpenRouter BYOK guard in `pi-session.mjs`, which mutates `compat` — never
 * mutate the shared frozen template. Returns `undefined` when no extra
 * descriptor is registered for the id (the normal case — callers fall through
 * to whatever they were doing before).
 *
 * @param {string} provider
 * @param {string} modelId
 * @returns {Record<string, unknown> | undefined}
 */
export function resolveExtraPiModel(provider, modelId) {
  if (!provider || !modelId) return undefined;
  const tpl = EXTRA_PI_MODELS[`${provider}/${modelId}`];
  if (!tpl) return undefined;
  return {
    ...tpl,
    cost: { ...tpl.cost },
    input: [...tpl.input],
    ...(tpl.compat ? { compat: { ...tpl.compat } } : {}),
    ...(tpl.thinkingLevelMap ? { thinkingLevelMap: { ...tpl.thinkingLevelMap } } : {}),
  };
}
