> Last verified against code: **2026-11-11**.

# Adding a model or provider

This is the procedure for offering a new model in Orion, and separately for wiring a new provider. It is for engineers changing the model picker, the Pi routing, or the Worker price table. The metadata contract (models.dev catalog, `getModelInfo`, resolution order) is in [model-catalog.md](../architecture/model-catalog.md); credit maths and the five billing types are in [credits-and-tiers.md](../architecture/credits-and-tiers.md); billing write paths and request-id prefixes are in [billing-pipeline-invariants.md](../architecture/billing-pipeline-invariants.md); the Worker's routes and `/config` are in [worker-overview.md](../architecture/worker-overview.md); CI jobs are in [ci-pipeline.md](ci-pipeline.md).

## Where a model id is listed

One offered model touches several hand-maintained lists. Each row is a separate list with its own owner and guard.

| List | File and symbol | What it decides | Guard that fails when it drifts |
| --- | --- | --- | --- |
| Offered ids | `src/stores/chatSettingsStore.ts` `MODEL_REGISTRY` | Which models Orion offers, their picker group and label | `npm run check-models`, `tests/unit/lib/models-catalog.spec.ts` |
| Metadata | `src/lib/generated/models-catalog.json` (full) and `models-catalog.slim.json` (bundled) | Context window, output limit, modalities, `tool_call` | Staleness guard in `models-catalog.spec.ts` |
| Metadata escape valve | `src/lib/models.ts` `MODEL_OVERRIDES` | Metadata for an id models.dev has not published | Same staleness guard |
| Tool-call evidence | `scripts/model-tool-call-overrides.mjs` `TOOL_CALL_CAPABILITY_OVERRIDES` | Tool support for an offered id absent from models.dev | `check-models` |
| Pi descriptor | pinned `@earendil-works/pi-ai` catalog, or `src-tauri/sidecar/engine/pi-extra-models.mjs` `EXTRA_PI_MODELS` | Whether the runtime can build a request for the id | `check-models` |
| Bare Claude ids | `src-tauri/sidecar/engine/pi-model-registry.mjs` `ORION_ANTHROPIC_MODEL_IDS` | Which `claude-*` ids the `orion-anthropic` transport registers | `tests/integration/sidecar/pi-claude-context-variants.spec.ts` (non-blocking in CI; see "What fails when a step is skipped") |
| 1M Claude ids | `src-tauri/sidecar/config/constants.mjs` `ORION_ANTHROPIC_1M_CAPABLE_IDS` | Which `claude-*` ids accept the `[1m]` suffix | `tests/unit/sidecar/engine/pi-model-registry.spec.ts` |
| Billing rate | `orion-worker/src/credits.ts` `MODEL_REGISTRY` | What the Worker charges | `check-models` (bare `claude-*` ids only) |
| Picker price | `src/lib/model-pricing.ts` `MODEL_PRICING` | The price shown in the picker | `tests/unit/shared/model-pricing-parity.spec.ts` |
| Default-enabled set | `src/lib/model-catalog.ts` `BUILTIN_DEFAULT_ENABLED_MODELS` and `orion-worker/src/modelCatalog.ts` `DEFAULT_MODEL_CATALOG.defaultEnabled` | Which offered models are switched on in the composer picker | `tests/unit/lib/model-catalog.spec.ts` (built-in list only) |

The Worker `MODEL_REGISTRY` in `credits.ts` and the client `MODEL_REGISTRY` in `chatSettingsStore.ts` share a name but are different tables: the first is a price table keyed by the provider's bare model id, the second is the picker keyed by the Orion id.

## The three id shapes

`routeModel` (`src-tauri/sidecar/engine/model-router.mjs`) delegates to `resolvePiModelRoute` (`engine/pi-model-resolver.mjs`). Every offered id must take one of these shapes:

| Shape | Example group | Route | Credential and billing |
| --- | --- | --- | --- |
| `claude-<id>`, optional `[1m]` | `claude` | provider `orion-anthropic`, modelId without the suffix | Credits through the Worker Anthropic proxy, or the user's own Anthropic key (`classifyOrionAnthropicTransport` in `engine/pi-model-registry.mjs`) |
| `anthropic/<id>` | `anthropicOAuth` | Pi's built-in `anthropic` provider | The user's Claude subscription OAuth; `reportPiUsage` skips it |
| `<provider>/<model>` | `google`, `openai`, `xai`, `zai`, `openaiCodex`, ... | provider = text before the first `/`, modelId = the full remainder | Pooled key, Worker `/pi/:provider` proxy, or BYOK; `openai-codex/<id>` uses the ChatGPT subscription OAuth, and `reportPiUsage` skips it |

The resolver throws `PiModelRouteError` (code `PI_MODEL_ROUTE_INVALID`) for a `provider/model` id whose provider is not in `PI_PROVIDERS` (`src-tauri/sidecar/config/constants.mjs`), and for `[1m]` on a `claude-*` id outside `ORION_ANTHROPIC_1M_CAPABLE_IDS`. A `pi:provider/model` string skips the `PI_PROVIDERS` check; offered ids do not use that prefix. OpenRouter-hosted models keep the vendor slug in the modelId: `openrouter/z-ai/glm-5.1` routes to provider `openrouter`, modelId `z-ai/glm-5.1`. The group key is not the provider slug: the `zai`, `qwen` and `meta` groups hold `openrouter/...` ids, and `zai` is not in `PI_PROVIDERS`, so a `zai/<model>` id throws.

## Adding a model to an existing provider

1. **Make sure the runtime can resolve it.** For a `provider/model` id, the pinned pi-ai catalog (`getModel(provider, modelId)`) must carry it. If the pinned release predates the model, add a descriptor to `EXTRA_PI_MODELS` in `engine/pi-extra-models.mjs`, shaped like a real `getModel()` result (`id`, `name`, `api`, `provider`, `baseUrl`, `reasoning`, `input`, `cost`, `contextWindow`, `maxTokens`) with numbers copied from models.dev. `pi-session.mjs` and `check-models` both fall back to `resolveExtraPiModel`. `pi-session.mjs` uses the extras descriptor as-is, including its `baseUrl`: the proxied-provider `baseUrl` rewrite in `getOrCreateModelRegistry` (`engine/pi-model-registry.mjs`) applies only to models the registry knows, so an extras model does not go through the Worker `/pi/:provider` proxy. A bare `claude-*` id has no extras path: it must be in the pinned pi-ai `anthropic` catalog, because `registerOrionAnthropicProvider` clones each descriptor from `getModel('anthropic', id)` and throws `ORION_ANTHROPIC_MODEL_UNKNOWN` when one is missing.
2. **Refresh the metadata.** Run `npm run update-models`. It runs `scripts/update-models-catalog.mjs` (fetches `https://models.dev/api.json`) and then `scripts/emit-slim-models-catalog.mjs` (no network). If the full catalog on disk already has the id, `node scripts/emit-slim-models-catalog.mjs` alone rebuilds the slim file. If models.dev does not publish the id, add a cited entry to `MODEL_OVERRIDES` in `src/lib/models.ts` and a `TOOL_CALL_CAPABILITY_OVERRIDES` entry in `scripts/model-tool-call-overrides.mjs` (see "Tool-call overrides" below).
3. **Offer it.** Add `{ id: '<id>', label: '<label>' }` to the right group in `MODEL_REGISTRY`. Write the id as a single-quoted string literal: `emit-slim-models-catalog.mjs` finds offered ids with the regex `id:\s*'([^']*\/[^']*)'` over the whole file, so a double-quoted id is left out of the slim catalog and resolves to `source: 'default'`. `check-models` parses the same object with the TypeScript AST and rejects computed property names and non-literal ids.
4. **Bare Claude only.**
   - Add the id to `ORION_ANTHROPIC_MODEL_IDS` in `engine/pi-model-registry.mjs`. Every id in that list must exist in the pinned pi-ai `anthropic` catalog: when one is missing, `registerOrionAnthropicProvider` throws `ORION_ANTHROPIC_MODEL_UNKNOWN` out of `getOrCreateModelRegistry`, so the registry build fails for every model whenever a Credits or BYOK Anthropic transport is staged. `check-models` does not check this list. The store-to-registration parity test in `tests/integration/sidecar/pi-claude-context-variants.spec.ts` does, but it runs in the `integration-tests` CI job, which is `continue-on-error: true`, so run it locally.
   - For a `[1m]` variant, add the base id to `ORION_ANTHROPIC_1M_CAPABLE_IDS` in `config/constants.mjs`. The spec in `tests/unit/sidecar/engine/pi-model-registry.spec.ts` requires every listed id to have a pinned-catalog `contextWindow` of at least 1,000,000, `compat.forceAdaptiveThinking === true`, and membership in `ORION_ANTHROPIC_MODEL_IDS`.
   - `CLAUDE_LABELS` in `src/lib/models.ts` is optional; without an entry `getModelInfo` labels a bare Claude id with the id itself. The picker label comes from `MODEL_REGISTRY`.
5. **Price it for billing.** Add an entry to `MODEL_REGISTRY` in `orion-worker/src/credits.ts`: `{ displayName, category: 'text', provider, billing: { type: 'token', inputPerMTok, outputPerMTok, cacheReadPerMTok?, cacheWritePerMTok? } }`. The key is the model string the Worker meters after `normalizeModelId`. That function strips `models/`, `[1m]` and an eight-digit date, then tries, in order, removing a dashed `YYYY-MM-DD` date, removing a three-digit version, replacing a `-preview-MM-DD` date with `-preview`, and appending `-preview`, until one of them names an entry. The `/pi/:provider` route meters the model string echoed in the provider response (the request body's `model`, or the Google path segment, when no echo arrives), so key OpenRouter models by the vendor id (`z-ai/glm-5.2`), not the Orion id. Deploy the Worker afterwards ([worker-operations.md](worker-operations.md)).
6. **Show a price in the picker (optional).** Add the same input and output rates to `MODEL_PRICING` in `src/lib/model-pricing.ts`, under the exact key used in the Worker `MODEL_REGISTRY`: `model-pricing-parity.spec.ts` fails on a `MODEL_PRICING` key the Worker table does not have. `getModelPricing` looks up `normalizeModelPricingKey(id)`, which drops a `provider/` prefix only when the id has exactly one `/`. Ids with two slashes (`openrouter/...`, `groq/meta-llama/...`) therefore never match a mirror entry and show no price.
7. **Decide its picker visibility.** A newly offered model is off by default in the composer picker; users switch it on in Settings → AI Models. Models in the `anthropicOAuth` and `openaiCodex` groups, and the `ollama` group, are the exception: `isModelEnabledByDefault` turns them on. To switch another model on by default, add it to `BUILTIN_DEFAULT_ENABLED_MODELS` (`src/lib/model-catalog.ts`) **and** to `DEFAULT_MODEL_CATALOG.defaultEnabled` (`orion-worker/src/modelCatalog.ts`). When the client receives a non-empty `defaultEnabled` from `/config`, `setServerModelCatalog` replaces the built-in set with it, and the Worker's default list is non-empty. If the KV key `app:model_catalog` carries a `defaultEnabled` list, `resolveModelCatalog` serves that list instead of the Worker default, so add the id there too. If it carries an `offered` list, add the id there as well, or the client hides it.
8. **Update locked-set specs.** `tests/unit/lib/models-catalog.spec.ts` asserts the exact id lists of the `openaiCodex` and `anthropicOAuth` groups, and pins context windows for some catalog ids (`GROUND_TRUTH`). Adding to those groups means updating the spec.
9. **Run the gates** (see "Checks to run").

## Adding a provider

A provider is a Pi provider slug (`deepseek`, `cerebras`, ...). The fastest way to find every site is to search for an existing pooled provider that also has offered models:

```bash
rg -l -i -w groq src src-tauri/src src-tauri/sidecar orion-worker/src scripts -g '!**/node_modules/**' -g '!**/generated/**'
```

Some hits are comments only. The sites group as follows.

### Sidecar routing and credentials

1. Add the slug to `PI_PROVIDERS` in `src-tauri/sidecar/config/constants.mjs`. Without it `routeModel` throws for every id of that provider.
2. Add `slug: 'ENV_VAR_NAME'` to `PROVIDER_ENV_MAP` in `src-tauri/sidecar/engine/pi-providers.mjs`. `getOrCreateModelRegistry` registers a provider only when that env var is set (or the provider is proxied).
3. Add the env var name to `ORION_INTERNAL_STRIP` in `src-tauri/sidecar/config/env-strip.mjs`. `validateHostEnv` (`engine/pi-sandbox/env-hardening.mjs`) deletes only the names in `ENV_STRIP_LIST` (built from this list) and the `ORION_CONNECTOR_` prefix, so a key that is not listed stays in that environment. See [child-process-environment.md](../architecture/child-process-environment.md).
4. When a native provider has no auth, `pi-session.mjs` retries the model on OpenRouter as `<prefix>/<modelId>`, where the prefix comes from its local `OR_PREFIX` map (`xai` to `x-ai`, `mistral` to `mistralai`, `zai` to `z-ai`) and otherwise equals the provider slug. Add an entry there if OpenRouter names the vendor differently.
5. If the provider speaks an OpenAI Responses API family, add it to `OPENAI_RESPONSES_API_PROVIDERS` in `engine/model-router.mjs`. `isOpenAiResponsesModel` then hides the internal MCP tools behind the single `mcp` proxy tool, and `check-models` expects the `proxy` tool surface for the `openai-responses` and `openai-codex-responses` families.

### Rust: keys reach the sidecar

6. `src-tauri/src/sidecar/config.rs`: add the env var to `SECRET_HOST_FIELDS`, to `PI_PROVIDER_ENV` (the Rust mirror of `PROVIDER_ENV_MAP`), and to the key-injection loop in `populate_sidecar_env_candidate` that picks a BYOK key, then the pooled key from `/config`, then the developer's own environment. A forwarded name that is in neither `SECRET_HOST_FIELDS` nor `NONSECRET_HOST_FIELDS` makes `configure_sidecar_env` fail the host launch with "trusted host environment field is not in frozen manifest". See [env-var-forwarding.md](../architecture/env-var-forwarding.md).
7. For a pooled key served by the Worker: add a field to `PiProviderKeys` in `src-tauri/src/sidecar/types.rs`, and a line to `extract_configured_providers` in `src-tauri/src/commands/config.rs`. That function builds the `configuredProviders` list the picker uses for availability. `types.rs` is listed in `EXPECTED_ACTIVE_DATABASE_BOUNDARIES` in `src-tauri/sidecar/scripts/verify-active-db-authority-dormancy.mjs`, a gate that compares file SHA-256 values against `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json`, so editing it needs that pin updated in the same change.
8. For BYOK (a user-supplied key): add the slug to `KNOWN_PROVIDERS` in `src-tauri/src/credentials/mod.rs` (`validate_provider` rejects others), and a probe endpoint to `probe_for` in `src-tauri/src/commands/credentials.rs`. The Settings list is `MAIN_PROVIDERS` / `MORE_PROVIDERS` in `src/components/settings/AiAccountsSection.tsx`. See [credentials-and-auth.md](../architecture/credentials-and-auth.md).

### Worker: pooled key and proxy (only for a pooled provider)

9. Add the secret to the `Bindings` type in `orion-worker/src/index.ts`, set it with `npx wrangler secret put <NAME>` ([cloudflare-secrets-pattern.md](../architecture/cloudflare-secrets-pattern.md)), and add it to `piKeys` and `SLUG_TO_KEY_FIELD` in the `/config` handler.
10. Add the provider to `PI_PROXY_PROVIDERS` in `orion-worker/src/piProxy.ts`: `origin`, `keyBinding`, `authStyle` (`bearer`, `x-api-key` or `x-goog-api-key`), `basePath`, and `allowedPaths` or `allowedPathPattern`. `isAllowedPiPath` permits only `POST` to those inference paths; anything else returns 403. Check that `applyUsageFromEvent` recognises the provider's usage shape; when no usage payload arrives, `finalizePiUsage` estimates tokens from byte counts and logs a warning.
11. Mirror the `basePath` in `PROVIDER_PROXY_BASE_PATHS` (`src-tauri/sidecar/engine/pi-proxy-config.mjs`) and add the slug to `POOLED_PI_PROVIDERS` (`src-tauri/sidecar/query/pi-billing-gate.mjs`). `tests/unit/sidecar/query/pi-billing-gate.spec.ts` asserts the size of `POOLED_PI_PROVIDERS`, and `tests/unit/sidecar/engine/pi-proxy-config.spec.ts` checks each base path against the pi-ai catalog default `baseUrl`. The only comparison with the Worker's `basePath` is check H7 of `npm run billing:health` (run from `orion-worker/`; no CI job runs it), which fails when a Worker `basePath` is missing from `PROVIDER_PROXY_BASE_PATHS` but not the other way round.
12. Rollout is a KV change, not a deploy: `pi_proxy_v1` and `pi_key_handout_v1` decide which providers are proxied and which pooled keys `/config` still hands out. See [billing-pipeline-invariants.md](../architecture/billing-pipeline-invariants.md) and [worker-operations.md](worker-operations.md).

### Frontend and the gate

13. Add a group to `MODEL_REGISTRY` with `engine: 'pi'`. The group key is load-bearing: it must equal the provider name in `configuredProviders` for the picker to mark its models available (`useAvailableModels`), unless the group routes through OpenRouter and is added to `OPENROUTER_BACKED` in `src/hooks/useAvailableModels.ts`.
14. In `useAvailableModels.ts`, add the group to `CREDENTIAL_LABELS` (the "configure key" hint falls back to the raw key otherwise). Optional display sites: `GROUP_ORDER` in `src/components/chat/ChatInput.tsx` (unlisted groups render after the listed ones), `modelGroupToCredentialSlug` and `CREDENTIAL_SLUG_LABELS` in `src/components/settings/CredentialSourceBadge.tsx`, and `PROVIDER_VARIANTS` / `inferProvider` in `src/lib/model-display.ts`.
15. In `scripts/check-offered-models.mjs`, add the group to `EXPECTED_PI_API_BY_GROUP` with the pi-ai API family its models use. For a provider that needs cited tool-call overrides, also add its official domain to `OFFICIAL_SOURCE_DOMAINS`.
16. Then add its models with the model procedure above.

## Tool-call overrides

`check-models` requires every offered id that does not route to `orion-anthropic` (so `anthropic/<id>` too) to support structured tools. For an id in the full models.dev catalog it reads `tool_call` and fails unless it is `true`. For an id absent from models.dev it requires a `TOOL_CALL_CAPABILITY_OVERRIDES` entry with `toolCall: true`, `apiFamily` equal to the runtime descriptor's `api`, a non-empty `runtimeSource` and `evidence`, a `reviewedAt` date in `YYYY-MM-DD` form, and a `source` URL on `https` whose host is one of the provider's `OFFICIAL_SOURCE_DOMAINS`.

## Capability data that changes the UI

| Data | Source | Effect |
| --- | --- | --- |
| Input modalities | `getModelInfo(id).modalities` | `modelSupportsAttachments` blocks image or PDF attachments the model cannot read. A non-Claude model with no modalities is treated as text-only; bare Claude ids always pass. |
| Context window | `getModelInfo(id).contextWindow` | The picker description (`getModelDescription` in `chatSettingsStore.ts`) and `getContextLimit`. The sidecar's own runtime window is described in [model-catalog.md](../architecture/model-catalog.md). |
| Tool support | models.dev `tool_call` or a cited override | A model without it fails `check-models`, so it cannot ship. |
| API family | runtime descriptor `api` | Must match `EXPECTED_PI_API_BY_GROUP`; Responses families get the `mcp` proxy tool surface. |
| Tier | `classifyTier` in `useAvailableModels.ts` | Label keywords `flash`, `mini`, `nano`, `haiku`, `lite` (id: the same minus `lite`) give `cheap`; then label keywords `opus`, `pro`, `max`, `plus` (id: `opus`, `-pro`, `max`) give `premium`; anything else is `balanced`. |
| Subscription group | `SUBSCRIPTION_GROUP_KEYS` in `src/lib/model-catalog.ts` | Models in `anthropicOAuth` and `openaiCodex` are enabled by default. |

## What fails when a step is skipped

| Skipped step | What happens | Caught by |
| --- | --- | --- |
| Provider not in `PI_PROVIDERS` | `routeModel` throws `PiModelRouteError` | `check-models`; `models-catalog.spec.ts` parity test |
| No pi-ai descriptor and no `EXTRA_PI_MODELS` entry | The id is unresolved in the runtime. For a non-`orion-anthropic` route `pi-session.mjs` raises no typed error and calls `createAgentSession` with `model` undefined | `check-models` |
| No metadata (catalog miss, no override) | `getModelInfo` returns `source: 'default'` with a 200K window | `models-catalog.spec.ts` staleness guard |
| Double-quoted id in `MODEL_REGISTRY` | Absent from the slim catalog, so `source: 'default'` | `models-catalog.spec.ts` staleness guard |
| `models.dev` `tool_call` is not `true` and no override | Offered model without structured tools | `check-models` |
| New group missing from `EXPECTED_PI_API_BY_GROUP` | "no API family contract for MODEL_REGISTRY group" | `check-models` |
| Bare Claude id missing from `ORION_ANTHROPIC_MODEL_IDS` | `pi-session.mjs` throws `PiModelUnresolvedError` (`PI_MODEL_UNRESOLVED`) when it sets up the session | `pi-claude-context-variants.spec.ts`, in the non-blocking `integration-tests` job; no blocking gate |
| `[1m]` on an id outside `ORION_ANTHROPIC_1M_CAPABLE_IDS` | `routeModel` throws | `check-models`; parity test |
| No Worker rate for a Claude id | The Anthropic text proxy gets 0 credits and $0 from `calculateCredits` and writes no usage row; see Invariant 4a in [billing-pipeline-invariants.md](../architecture/billing-pipeline-invariants.md) | `check-models` |
| No Worker rate for a non-Claude id | `calculateCredits` falls back to the report's `costUsd`. On the client-reported path that is the cost the sidecar sends from Pi's usage. The `/pi/:provider` route passes no `costUsd`, so unless the provider reports a cost (OpenRouter usage accounting) it records a $0 row and logs "Unpriced model metered" | Not caught by a gate |
| No `MODEL_PRICING` mirror | The picker shows no price | Only for the ids hard-coded in `model-pricing-parity.spec.ts` |
| Mirror rate differs from the Worker | The picker shows a price the Worker does not charge | `model-pricing-parity.spec.ts` |
| Id missing from a KV `offered` list | The client hides the model | Not caught by a gate |

## Changing a default model

| Default | Where | Paired with |
| --- | --- | --- |
| Chat default | `DEFAULT_MODEL_ID` in `src/stores/chatSettingsStore.ts` and in `src/lib/models.ts` | `DEFAULT_MODEL_CATALOG.defaultModel` in the Worker (no client code reads it today) |
| Sidecar default when no model is passed | `DEFAULT_MODEL` in `src-tauri/sidecar/config/constants.mjs` | Must be in `ORION_ANTHROPIC_MODEL_IDS` |
| Cron default and fallback | `BACKGROUND_MODEL_DEFAULTS` / `BACKGROUND_MODEL_FALLBACKS` in `config/constants.mjs` | `BACKGROUND_TASK_DEFAULTS` / `BACKGROUND_TASK_FALLBACKS` in `src/lib/ipc/preferences.ts`, checked by `tests/unit/shared/background-model-parity.spec.ts`. A background model that is not in `MODEL_REGISTRY` only shows in the picker through `BACKGROUND_EXTRAS` in `src/hooks/useAvailableModels.ts`, and `model-pricing-parity.spec.ts` hard-codes those ids for its price check; see [cron-engine-routing.md](../architecture/cron-engine-routing.md) |

`check-models` also audits `DEFAULT_MODEL`, `BACKGROUND_MODEL_DEFAULTS`, `BACKGROUND_MODEL_FALLBACKS` and the `model:` literals in `cron/cron-service.mjs` as runtime-only ids: each must route on Pi and, for `claude-*`, resolve in the pinned pi-ai `anthropic` catalog and have a Worker rate; a `provider/model` runtime-only id must resolve in pi-ai or `EXTRA_PI_MODELS` and pass the tool-call check, but has no group API-family contract.

## Retiring a model

Remove the id from `MODEL_REGISTRY`, the default-enabled lists, any KV `offered` list, and its override, extras or `ORION_ANTHROPIC_*` entries, then run `npm run update-models` or `node scripts/emit-slim-models-catalog.mjs` so the slim catalog drops it. The persisted chat setting is not rewritten: `useChatSettingsStore`'s `migrate` checks `selectedModel` against the registry only on the v3 to v4 step. Removing the Worker rate entry makes any request that still names the model fall back as in the table above.

## Checks to run

| Command | What it checks |
| --- | --- |
| `npm run check-models` | Every offered and runtime-only id routes on Pi, resolves in the pinned pi-ai catalog or `EXTRA_PI_MODELS`, matches its group's API family and tool surface, supports tools, and (for `claude-*`) has a Worker rate. It imports pi-ai from `src-tauri/sidecar/node_modules`, so the sidecar dependencies must be installed. CI runs it in the `pi-runtime-contract` job of `.github/workflows/test.yml` and in `.github/workflows/release.yml`. |
| `npx vitest run tests/unit/lib/models-catalog.spec.ts tests/unit/lib/model-catalog.spec.ts tests/unit/shared/model-pricing-parity.spec.ts tests/unit/shared/background-model-parity.spec.ts` | Metadata staleness, routing parity, locked groups, built-in defaults exist in the registry, price mirror, background defaults |
| `npx vitest run tests/unit/sidecar/engine/pi-model-registry.spec.ts tests/unit/sidecar/engine/pi-proxy-config.spec.ts tests/unit/sidecar/query/pi-billing-gate.spec.ts` | `orion-anthropic` registration and 1M allowlist; proxy base paths and pooled-provider set (after a provider change) |
| `npx vitest run tests/integration/sidecar/pi-claude-context-variants.spec.ts` | Every offered bare Claude id is in `ORION_ANTHROPIC_MODEL_IDS`, and route, descriptor and context window agree for both variants (needs sidecar dependencies installed) |
| `npx tsc -p tsconfig.src.json --noEmit` | The `src/` type gate |

## Key files

| Path | Owns |
| --- | --- |
| `src/stores/chatSettingsStore.ts` | `MODEL_REGISTRY` (offered ids, groups, labels), `DEFAULT_MODEL_ID` |
| `src/lib/models.ts` | `getModelInfo`, `parseModelRoute`, `MODEL_OVERRIDES`, `modelSupportsAttachments` |
| `src/lib/model-catalog.ts` | Picker visibility: `BUILTIN_DEFAULT_ENABLED_MODELS`, `setServerModelCatalog`, `isModelEnabled` |
| `src/hooks/useAvailableModels.ts` | Availability, enabled state, price and tier per model |
| `src/lib/model-pricing.ts` | `MODEL_PRICING` picker price mirror |
| `scripts/update-models-catalog.mjs`, `scripts/emit-slim-models-catalog.mjs` | Full and slim models.dev catalog |
| `scripts/check-offered-models.mjs` | The offered-model gate |
| `scripts/model-tool-call-overrides.mjs` | Cited tool-call evidence |
| `src-tauri/sidecar/engine/pi-model-resolver.mjs`, `engine/model-router.mjs` | Routing and `OPENAI_RESPONSES_API_PROVIDERS` |
| `src-tauri/sidecar/engine/pi-model-registry.mjs` | Provider registration, `orion-anthropic`, `ORION_ANTHROPIC_MODEL_IDS` |
| `src-tauri/sidecar/engine/pi-extra-models.mjs` | Descriptors for models newer than the pinned pi-ai |
| `src-tauri/sidecar/engine/pi-providers.mjs` | `PROVIDER_ENV_MAP` |
| `src-tauri/sidecar/engine/pi-proxy-config.mjs` | `PROVIDER_PROXY_BASE_PATHS`, proxied-provider checks |
| `src-tauri/sidecar/config/constants.mjs` | `PI_PROVIDERS`, `DEFAULT_MODEL`, `ORION_ANTHROPIC_1M_CAPABLE_IDS`, background defaults |
| `src-tauri/src/sidecar/config.rs`, `src-tauri/src/sidecar/types.rs`, `src-tauri/src/commands/config.rs` | Key forwarding to the sidecar, `/config` parsing, `configuredProviders` |
| `orion-worker/src/credits.ts` | Worker price table, `normalizeModelId`, `calculateCredits` |
| `orion-worker/src/piProxy.ts` | `PI_PROXY_PROVIDERS`, path allowlist, usage parsing |
| `orion-worker/src/modelCatalog.ts` | `DEFAULT_MODEL_CATALOG`, KV `app:model_catalog` override |

## Related docs

- [model-catalog.md](../architecture/model-catalog.md) — metadata contract and resolution order
- [credits-and-tiers.md](../architecture/credits-and-tiers.md) — billing types and credit maths
- [billing-pipeline-invariants.md](../architecture/billing-pipeline-invariants.md) — write paths, prefixes, KV flags
- [worker-overview.md](../architecture/worker-overview.md) — Worker routes and `/config`
- [credentials-and-auth.md](../architecture/credentials-and-auth.md) — BYOK keys and OAuth accounts
- [env-var-forwarding.md](../architecture/env-var-forwarding.md) — how keys reach the sidecar
- [ci-pipeline.md](ci-pipeline.md) — where the gates run
- [worker-operations.md](worker-operations.md) — Worker deploys, secrets and KV
