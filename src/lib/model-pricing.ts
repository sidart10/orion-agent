/**
 * Model Pricing — Frontend copy of text-model token rates (H9)
 *
 * Hand-mirrored from orion-worker/src/credits.ts MODEL_REGISTRY.
 *
 * Scope: ONLY text-category, token-billed entries. Per-generation / per-second
 * media models are excluded — the ModelPicker is for text (chat + background
 * task) models and showing image/video pricing there would be misleading.
 *
 * WHY A LOCAL COPY: The frontend tsconfig excludes `orion-worker/` (it's a
 * Cloudflare Worker with its own build config), so a direct import is not
 * possible. Tests CAN import from the worker path, so a parity test in
 * `tests/unit/shared/model-pricing-parity.spec.ts` guards against drift
 * (modelled on H6's BACKGROUND_MODEL parity test).
 *
 * KEEP IN SYNC WITH: orion-worker/src/credits.ts `MODEL_REGISTRY` —
 * only the text/token entries. If you add a new text model to the worker,
 * add it here too. The parity test (tests/unit/shared/model-pricing-parity.spec.ts)
 * fails when a mirrored rate drifts; apart from four hard-coded ids it does not
 * catch a Worker model that has no mirror here (that model shows no price).
 *
 * See: docs/architecture/model-catalog.md (Prices).
 */

export interface ModelPricing {
  /** Cost in USD per 1 million input tokens. */
  inputPerMTok: number;
  /** Cost in USD per 1 million output tokens. */
  outputPerMTok: number;
}

// ---------------------------------------------------------------------------
// Pricing table — text/token models only (hand-mirrored from credits.ts)
// ---------------------------------------------------------------------------

export const MODEL_PRICING: Record<string, ModelPricing> = {
  // --- Anthropic ---
  "claude-opus-4-6": { inputPerMTok: 5, outputPerMTok: 25 },
  "claude-opus-4-5": { inputPerMTok: 5, outputPerMTok: 25 },
  "claude-opus-4-1": { inputPerMTok: 15, outputPerMTok: 75 },
  "claude-opus-4": { inputPerMTok: 15, outputPerMTok: 75 },
  "claude-sonnet-4-6": { inputPerMTok: 3, outputPerMTok: 15 },
  "claude-sonnet-4-5": { inputPerMTok: 3, outputPerMTok: 15 },
  "claude-sonnet-4": { inputPerMTok: 3, outputPerMTok: 15 },
  "claude-haiku-4-5": { inputPerMTok: 1, outputPerMTok: 5 },
  "claude-haiku-3-5": { inputPerMTok: 0.8, outputPerMTok: 4 },
  "claude-haiku-3": { inputPerMTok: 0.25, outputPerMTok: 1.25 },

  // --- Google ---
  "gemini-2.5-pro": { inputPerMTok: 1.25, outputPerMTok: 10 },
  "gemini-2.5-flash": { inputPerMTok: 0.3, outputPerMTok: 2.5 },
  "gemini-2.0-flash": { inputPerMTok: 0.1, outputPerMTok: 0.4 },
  "gemini-2.5-pro-preview": { inputPerMTok: 1.25, outputPerMTok: 10 },
  "gemini-3.1-pro-preview": { inputPerMTok: 2, outputPerMTok: 12 },
  "gemini-3-pro-preview": { inputPerMTok: 2, outputPerMTok: 12 },
  "gemini-3.1-flash-lite-preview": { inputPerMTok: 0.25, outputPerMTok: 1.5 },

  // --- OpenAI ---
  "gpt-5.6-sol": { inputPerMTok: 5, outputPerMTok: 30 },
  "gpt-5.6-terra": { inputPerMTok: 2.5, outputPerMTok: 15 },
  "gpt-5.6-luna": { inputPerMTok: 1, outputPerMTok: 6 },
  "gpt-5.5": { inputPerMTok: 5, outputPerMTok: 30 },
  "gpt-5.5-pro": { inputPerMTok: 30, outputPerMTok: 180 },
  "gpt-5.4": { inputPerMTok: 2.5, outputPerMTok: 15 },
  "gpt-5.4-pro": { inputPerMTok: 30, outputPerMTok: 180 },
  "gpt-5.4-mini": { inputPerMTok: 0.75, outputPerMTok: 4.5 },
  "gpt-5.4-nano": { inputPerMTok: 0.2, outputPerMTok: 1.25 },
  "gpt-4o": { inputPerMTok: 2.5, outputPerMTok: 10 },
  "gpt-4o-mini": { inputPerMTok: 0.15, outputPerMTok: 0.6 },
  o3: { inputPerMTok: 2, outputPerMTok: 8 },
  "o4-mini": { inputPerMTok: 1.1, outputPerMTok: 4.4 },

  // --- DeepSeek ---
  "deepseek-chat": { inputPerMTok: 0.14, outputPerMTok: 0.28 },
  "deepseek-reasoner": { inputPerMTok: 0.55, outputPerMTok: 2.19 },

  // --- xAI ---
  "grok-4.5": { inputPerMTok: 2, outputPerMTok: 6 },
  "grok-4.3": { inputPerMTok: 1.25, outputPerMTok: 2.5 },
  "grok-build-0.1": { inputPerMTok: 1, outputPerMTok: 2 },
  "grok-4.20-0309-reasoning": { inputPerMTok: 2, outputPerMTok: 6 },
  "grok-4-1-fast": { inputPerMTok: 0.2, outputPerMTok: 0.5 },
  "grok-4": { inputPerMTok: 3, outputPerMTok: 15 },
  "grok-3": { inputPerMTok: 3, outputPerMTok: 15 },
  "grok-3-mini": { inputPerMTok: 0.3, outputPerMTok: 0.5 },

  // --- OpenRouter (raw vendor/model ids) ---
  "z-ai/glm-5.2": { inputPerMTok: 0.95, outputPerMTok: 3.15 },
  "z-ai/glm-5.1": { inputPerMTok: 0.95, outputPerMTok: 3.15 },
  "z-ai/glm-5-turbo": { inputPerMTok: 1.2, outputPerMTok: 4 },
  "qwen/qwen3.6-plus": { inputPerMTok: 0.325, outputPerMTok: 1.95 },
  "qwen/qwen3-coder-plus": { inputPerMTok: 0.65, outputPerMTok: 3.25 },
  "qwen/qwen3-coder-flash": { inputPerMTok: 0.195, outputPerMTok: 0.975 },
  "qwen/qwen3-max": { inputPerMTok: 0.78, outputPerMTok: 3.9 },
  "meta-llama/llama-4-maverick": { inputPerMTok: 0.15, outputPerMTok: 0.6 },
  "meta-llama/llama-4-scout": { inputPerMTok: 0.08, outputPerMTok: 0.3 },

  // --- Groq (repriced from $0 — PLAN-billing-enforcement-hardening §7 2.5.2) ---
  "meta-llama/llama-4-scout-17b-16e-instruct": { inputPerMTok: 0.11, outputPerMTok: 0.34 },
  "llama-3.3-70b-versatile": { inputPerMTok: 0.59, outputPerMTok: 0.79 },
  "llama-3.1-8b-instant": { inputPerMTok: 0.05, outputPerMTok: 0.08 },
  "gemma2-9b-it": { inputPerMTok: 0.2, outputPerMTok: 0.2 },

  // --- Mistral ---
  "mistral-large-2512": { inputPerMTok: 0.5, outputPerMTok: 1.5 },
  "devstral-2512": { inputPerMTok: 0.4, outputPerMTok: 2 },
  "mistral-large-latest": { inputPerMTok: 2, outputPerMTok: 6 },
  "codestral-latest": { inputPerMTok: 0.3, outputPerMTok: 0.9 },

  // --- Cerebras (repriced from $0 — §7 2.5.2) ---
  "llama-3.3-70b": { inputPerMTok: 0.85, outputPerMTok: 1.2 },

  // --- MiniMax ---
  "MiniMax-M2.7": { inputPerMTok: 0.3, outputPerMTok: 1.2 },
  "MiniMax-M2.7-highspeed": { inputPerMTok: 0.6, outputPerMTok: 2.4 },
};

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

/**
 * Normalize a model id so it can be looked up in `MODEL_PRICING`.
 *
 * Handles these key shapes:
 *   - Pi provider-prefixed:  "google/gemini-2.5-flash" -> "gemini-2.5-flash"
 *   - Anthropic date suffix: "claude-haiku-4-5-20251001" -> "claude-haiku-4-5"
 *   - Claude [1m] context:   "claude-sonnet-4-6[1m]" -> "claude-sonnet-4-6"
 *   - Google SDK prefix:     "models/gemini-2.5-pro" -> "gemini-2.5-pro"
 *   - Google version suffix: "gemini-2.5-flash-001" -> "gemini-2.5-flash"
 *   - Google preview date:   "gemini-2.5-pro-preview-05-06" -> "gemini-2.5-pro-preview"
 *
 * Mirrors `normalizeModelId()` in `orion-worker/src/credits.ts`. Extended to
 * also strip the `provider/` prefix that Pi models carry (the worker receives
 * already-stripped ids from Pi usage reports, so it doesn't need this, but
 * the frontend does since it holds the full Pi ids).
 *
 * Multi-slash ids ("openrouter/z-ai/glm-5.1", "groq/meta-llama/...") are left
 * unchanged and miss MODEL_PRICING even when the vendor id ("z-ai/glm-5.1")
 * is mirrored. A bare vendor id with one slash has its first segment stripped
 * ("z-ai/glm-5.1" -> "glm-5.1"), so it misses too.
 */
export function normalizeModelPricingKey(id: string): string {
  let normalized = id
    .replace(/^models\//, "") // Gemini SDK prefix
    .replace(/\[1m\]$/, "") // Claude 1M context suffix
    .replace(/-\d{8}$/, ""); // Anthropic/OpenAI date suffix (YYYYMMDD)

  // Pi provider prefix: "google/foo", "openai/foo", etc. — but ONLY when the
  // id has exactly one "/". Multi-slash ids ("openrouter/z-ai/glm-5.1") are
  // left unchanged.
  const slashCount = (normalized.match(/\//g) ?? []).length;
  if (slashCount === 1) {
    normalized = normalized.split("/")[1]!;
  }

  if (MODEL_PRICING[normalized]) return normalized;

  const googleVersionStripped = normalized.replace(/-\d{3}$/, "");
  if (MODEL_PRICING[googleVersionStripped]) return googleVersionStripped;

  const previewDateStripped = normalized.replace(
    /-preview-\d{2}-\d{2}$/,
    "-preview",
  );
  if (MODEL_PRICING[previewDateStripped]) return previewDateStripped;

  return normalized;
}

/**
 * Look up pricing for a model id. Returns `undefined` when the normalized id
 * isn't in the registry (e.g. multi-slash OpenRouter models, legacy/unknown
 * models, media models). Callers must treat `undefined` as "no price shown"
 * — never substitute zero.
 */
export function getModelPricing(id: string): ModelPricing | undefined {
  return MODEL_PRICING[normalizeModelPricingKey(id)];
}
