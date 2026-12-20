> Last verified against code: **2026-11-11**.

# Model Metadata (single source of truth)

Model metadata — **context window, output limit, modalities, reasoning, knowledge cutoff** — comes from the vendored [models.dev](https://models.dev) catalog through `getModelInfo()`. Never hand-type these numbers. Prices are the exception: see "Prices" below.

"Model catalog" in this doc means the models.dev metadata file. The server-driven picker list (`modelCatalog` in Worker `/config`) is a separate thing, described at the end.

## Files and symbols

- **Vendored catalog:** `src/lib/generated/models-catalog.json` — the committed full `models.dev/api.json` (DO-NOT-EDIT; provenance in its `_meta` key). Refresh with `npm run update-models` (`scripts/update-models-catalog.mjs`, then `scripts/emit-slim-models-catalog.mjs`). That script is the only thing that fetches model metadata from the network; `npm run build` and `tsc` never do.
- **Slim catalog (what the app bundles):** `src/lib/generated/models-catalog.slim.json`, derived from the full file by `emit-slim-models-catalog.mjs` with no network access. It holds only the offered `provider/model` ids in `MODEL_REGISTRY` plus a few pinned test-fixture ids, because `src/lib/models.ts` sits in the chat startup chunk and imports the slim file. Bare `claude-*` ids and `MODEL_OVERRIDES` ids are deliberately absent from it.
- **Resolver:** `getModelInfo(orionId)` in `src/lib/models.ts` (a pure, Node-safe leaf). Resolution order:
  1. Bare Claude id (`claude`, `claude-*`, optional `[1m]` suffix) → the Orion routing constants `CLAUDE_BASE_CONTEXT` (200K) / `CLAUDE_1M_CONTEXT` (1M), `source: 'claude'`. The base vs `[1m]` window is an Orion routing fact, not a models.dev fact.
  2. `MODEL_OVERRIDES[id]` → `source: 'override'`.
  3. The slim catalog, keyed by `parseModelRoute(id)` → `catalog[provider].models[modelId]`, `source: 'catalog'`.
  4. Otherwise a default (`DEFAULT_CONTEXT_LIMIT`), `source: 'default'`. It never throws; the staleness guard below fails on this source.

  `getContextLimit` delegates to `getModelInfo`.
- **`parseModelRoute`** (`src/lib/models.ts`) mirrors `routeModel` in `src-tauri/sidecar/engine/model-router.mjs` with one intentional difference: it has no `PI_PROVIDERS` gate, so any `provider/model` id parses as a Pi route. `tests/unit/lib/models-catalog.spec.ts` asserts parity with `routeModel` for every offered id.
- **Curation:** `MODEL_REGISTRY` in `src/stores/chatSettingsStore.ts` holds only the hand-maintained data: which models Orion offers, provider grouping and labels. An id models.dev has not published goes in `MODEL_OVERRIDES` (`src/lib/models.ts`) with a **cited source**.
- **Runtime gauge:** the sidecar emits the real `contextWindow` on `complete` (`engine/pi-query-lifecycle.mjs`: pi-ai `getModel(provider, modelId).contextWindow`, falling back to `resolveExtraPiModel` in `engine/pi-extra-models.mjs`). The `orion-anthropic` transport uses `ORION_ANTHROPIC_BASE_CONTEXT` / `ORION_ANTHROPIC_1M_CONTEXT` (`src-tauri/sidecar/config/constants.mjs`), the same constants the descriptor clones in `engine/pi-model-registry.mjs` carry; they must agree with the frontend Claude constants.

## Guards

- **Staleness guard:** `tests/unit/lib/models-catalog.spec.ts` fails if any offered id resolves to `source: 'default'` (catalog miss and no override).
- **Offered-model gate:** `npm run check-models` (`scripts/check-offered-models.mjs`) runs in PR CI (the `pi-runtime-contract` job of `.github/workflows/test.yml`) and in `.github/workflows/release.yml` (as `node scripts/check-offered-models.mjs`). For every offered id in `MODEL_REGISTRY` (plus the runtime-only ids `DEFAULT_MODEL`, `BACKGROUND_MODEL_DEFAULTS`, `BACKGROUND_MODEL_FALLBACKS` from the sidecar constants) it checks that:
  - `routeModel` returns a Pi route with the provider/model identity intact;
  - the id resolves in the pinned Pi runtime catalog (or `pi-extra-models.mjs`), and its API family matches the expected family for its picker group (`EXPECTED_PI_API_BY_GROUP`);
  - models.dev reports `tool_call: true`, or `scripts/model-tool-call-overrides.mjs` carries a cited override;
  - every offered `claude-*` id has a rate entry in the Worker `MODEL_REGISTRY` (`orion-worker/src/credits.ts`), so Credits traffic never zero-bills.

## Prices

Prices do not come from `getModelInfo`. `getModelInfo` returns a `cost` field from the catalog, but no caller reads it (outside `models.ts` its callers are `chatSettingsStore.ts` and `CostByModelTable.tsx`, which read label and context only; inside, `getContextLimit`, `getModelLabel` and `modelSupportsAttachments` read context, label and modalities).

- **Billing rates:** `MODEL_REGISTRY` in `orion-worker/src/credits.ts` is typed in by hand. Nothing checks the values against models.dev; `check-models` checks only that offered Claude ids have an entry.
- **Picker prices:** `MODEL_PRICING` in `src/lib/model-pricing.ts` is a hand mirror of the Worker's text/token rates, read by `src/hooks/useAvailableModels.ts` through `getModelPricing`. `tests/unit/shared/model-pricing-parity.spec.ts` asserts that every mirrored key matches the Worker input/output rates, and that a short hard-coded list of user-visible ids (`claude-sonnet-4-6`, `claude-opus-4-6`, `claude-haiku-4-5`, `gemini-2.5-flash`) has a mirror. Nothing checks that other offered models have one; a model with no mirror shows no price. `getModelPricing` looks up `normalizeModelPricingKey(id)`, which strips a provider prefix only from ids with exactly one `/`, so the offered `openrouter/...` and `groq/...` ids (two slashes) never match their vendor-keyed mirror entries and show no price.

## Adding a model

The full checklist (runtime descriptor, registry, overrides, Worker rate, picker price and visibility, gates, and adding a provider) is in [adding-a-model.md](../development/adding-a-model.md).

## Server-driven picker list

`orion-worker/src/modelCatalog.ts` defines `DEFAULT_MODEL_CATALOG` (`offered`, `defaultEnabled`, `defaultModel`), overridable without a deploy through KV `app:model_catalog`, and delivered to clients as `modelCatalog` in `/config`. The client contract lives in `src/lib/model-catalog.ts`. `offered: null` (the default) means the client's built-in `MODEL_REGISTRY` stands; a list can only trim it, never add ids the client does not know. The KV flag is described in [worker-operations.md](../development/worker-operations.md#operator-flags).

## Related docs

- [adding-a-model.md](../development/adding-a-model.md) — the full procedure for a new model or provider
- [credits-and-tiers.md](credits-and-tiers.md) — the Worker pricing registry and credit maths
- [billing-pipeline-invariants.md](billing-pipeline-invariants.md) — how each usage write path treats an unpriced model
- [worker-overview.md](worker-overview.md) — Worker `/config`, which delivers `modelCatalog`
- [engine-module-map.md](engine-module-map.md) — `model-router.mjs`, `pi-model-registry.mjs` and `pi-extra-models.mjs`
- [ci-pipeline.md](../development/ci-pipeline.md) — where `check-models` runs
