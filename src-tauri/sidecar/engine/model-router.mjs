/**
 * Model Router - Determines which engine handles a model query
 *
 * Every model string is delegated to the fail-closed Pi resolver. Bare Claude
 * ids become `orion-anthropic` routes; explicit provider/model ids retain their
 * provider identity; invalid present input throws instead of falling back.
 *
 * @module engine/model-router
 */

import { ENGINE_PI } from '../config/constants.mjs';
import { resolvePiModelRoute } from './pi-model-resolver.mjs';

/**
 * Route a model string to an engine.
 *
 * @param {string} modelString - The effective model string. The resolver owns
 *   `[1m]` stripping for every caller.
 * @returns {{ engine: 'pi', provider: string, modelId: string, wants1M: boolean }}
 * @throws {import('./pi-model-resolver.mjs').PiModelRouteError} for
 *   present-but-unroutable input
 */
export function routeModel(modelString) {
  return resolvePiModelRoute(modelString);
}

/**
 * Pi providers that route to OpenAI's Responses-API family (strict
 * discriminatedUnion validators). Source of truth for the provider→api
 * classification is `pi-ai/dist/models.generated.js`, where these three
 * providers map every model to one of `openai-responses`,
 * `openai-codex-responses`, or `azure-openai-responses` — all of which
 * reject `context_cache`'s discriminatedUnion at session start.
 *
 * Used by the Phase 5b model-aware proxy gate (lite-plan
 * `mcp-proxy-model-gate-2026-04-29`, follow-up to PEX session
 * `PEX-extend-mcp-proxy-internal-2026-04-28`). All other Pi providers
 * (google, openrouter, cerebras, deepseek, groq, mistral, …) speak
 * lenient API families (`google-generative-ai`,
 * `openai-completions`, etc.) that accept the bridged 37-tool surface
 * without proxy round-trips.
 *
 * Note: `openai-codex` is intentionally listed even though it is NOT in
 * `PI_PROVIDERS` today (constants.mjs). The set models the strict-
 * validator surface; if a future change adds `openai-codex` to
 * `PI_PROVIDERS`, no edit here is required.
 */
export const OPENAI_RESPONSES_API_PROVIDERS = new Set([
  'openai',
  'openai-codex',
  'azure-openai-responses',
]);

/**
 * Phase 5b predicate — true ONLY when a Pi route uses one of the three
 * OpenAI Responses-API providers. Returns false for non-Pi descriptors,
 * null/undefined inputs, malformed route objects, and any Pi provider not in
 * OPENAI_RESPONSES_API_PROVIDERS.
 *
 * Used by `handler.mjs` and `cron/context.mjs` to gate the
 * `proxyInternalMcp` flag on `buildPiCustomTools(...)`. When true, the
 * 37 internal MCP tools are hidden behind the unified `mcp` proxy so
 * the strict validator never sees them at session start. When false,
 * the legacy bridged surface is used (one-call tool access, no proxy
 * round-trips).
 *
 * @param {{ engine: string, provider?: string, modelId?: string } | null | undefined} route
 * @returns {boolean}
 */
export function isOpenAiResponsesModel(route) {
  if (!route || typeof route !== 'object') return false;
  if (route.engine !== ENGINE_PI) return false;
  if (typeof route.provider !== 'string') return false;
  return OPENAI_RESPONSES_API_PROVIDERS.has(route.provider);
}
