"use client";

/**
 * CredentialSourceBadge — per-provider credential-source tag (VAL-024)
 *
 * A small, editorial tag shown next to a provider/model in any model picker so
 * the user always knows which billing path a model uses:
 *
 *   • `[Your <Provider>]`  — that provider is BYOK (the user's own key bills
 *                            directly to their provider account). Gold —
 *                            this is the noteworthy state.
 *   • `[Orion Credits]`    — that provider routes through Orion's pooled
 *                            credits. Faint/subtle — the quiet default.
 *
 * Intentionally NOT a loud colored pill — just muted/uppercase text per the
 * editorial design language. No background fill, no border, no rounded corners.
 *
 * The badge reads its source from the BYOK credential status (a
 * `ProviderStatusView.credentialSource`), resolved by the caller (which already
 * holds a `useCredentials()` map). Passing `undefined` renders nothing — a
 * provider with no known status is shown without a badge rather than guessing.
 *
 * VAL-034 extends this with a `missing` flag so callers (e.g. the Background
 * Tasks credential column) can surface the misconfigured-BYOK error state —
 * `credentialSource === 'byok'` but no key configured — in `text-orion-error`
 * instead of silently implying the key works.
 */

import type { CredentialSource } from "@/lib/ipc/credentials";

/**
 * Map a `MODEL_REGISTRY` group key (chatSettingsStore) to the BYOK credential
 * provider slug used by the `credentials` IPC + AiAccountsSection.
 *
 * - `claude` → `anthropic` — the registry group key is `claude`, the credential
 *   slug is `anthropic` (matches the Rust `credentials` provider key).
 * - `zai` / `qwen` / `meta` route their models through OpenRouter
 *   (`openrouter/...` model ids), so their credential path is `openrouter`.
 * - `ollama` is a local provider — no credential, no billing path. Returns
 *   `null` so callers skip the badge entirely.
 *
 * Unknown keys return the key itself (best-effort) — a missing credential
 * status then simply renders no badge.
 */
export function modelGroupToCredentialSlug(groupKey: string): string | null {
  switch (groupKey) {
    case "claude":
      return "anthropic";
    case "zai":
    case "qwen":
    case "meta":
      return "openrouter";
    case "ollama":
      return null;
    default:
      return groupKey;
  }
}

/**
 * Map a concrete model-id STRING to the BYOK credential provider slug.
 *
 * Background-task preferences (`cron_default_model`, …)
 * store a model string, not a `MODEL_REGISTRY` group key — so the per-stage
 * credential indicator needs a string→slug resolver. This is the single
 * source of truth for that mapping; it delegates to
 * {@link modelGroupToCredentialSlug} once the group key is derived so the
 * `claude→anthropic` / OpenRouter-family aliasing is never duplicated.
 *
 * Resolution rules (matches `getModelEngine` heuristics in chatSettingsStore):
 * - `claude-*` (no slash) → group `claude` → slug `anthropic`.
 * - `openrouter/...` → group inferred as OpenRouter-backed → slug `openrouter`.
 * - `provider/model` → the segment before the first `/` IS the provider key.
 *   `google/gemini-2.5-flash` → `google`; `openai/gpt-5.4` → `openai`.
 * - `ollama` / `ollama/...` → `null` (local provider, no credential / no
 *   billing path).
 *
 * Returns `null` for a model with no credential path (Ollama) — callers then
 * render no badge. An unknown bare string (no slash, not `claude-*`) falls
 * through to the string itself, so a missing credential status simply renders
 * no badge rather than guessing.
 */
export function modelStringToCredentialSlug(
  modelId: string | null | undefined,
): string | null {
  if (!modelId) return null;
  const trimmed = modelId.trim();
  if (trimmed === "") return null;

  const slash = trimmed.indexOf("/");
  if (slash < 0) {
    // No slash — a Claude SDK model id (`claude-haiku-4-5-20251001`).
    if (trimmed.toLowerCase().startsWith("claude")) {
      return modelGroupToCredentialSlug("claude");
    }
    return modelGroupToCredentialSlug(trimmed);
  }

  const prefix = trimmed.slice(0, slash).toLowerCase();
  // `openrouter/...` ids carry their credential path in the prefix directly.
  return modelGroupToCredentialSlug(prefix);
}

/**
 * Human-readable provider label for a credential slug, used in the
 * `[Your <Provider>]` BYOK form. Keyed by the `credentials` IPC provider slug
 * (the slug `modelStringToCredentialSlug` returns), NOT the registry group
 * key. Unknown slugs fall back to the slug itself.
 */
const CREDENTIAL_SLUG_LABELS: Record<string, string> = {
  anthropic: "Anthropic",
  google: "Google",
  openai: "OpenAI",
  xai: "xAI",
  openrouter: "OpenRouter",
  groq: "Groq",
  mistral: "Mistral",
};

/**
 * Friendly provider label for a credential slug. Used by callers that only
 * have the slug (e.g. the Background Tasks credential column) and need the
 * `[Your <Provider>]` display name.
 */
export function credentialSlugToProviderLabel(slug: string): string {
  return CREDENTIAL_SLUG_LABELS[slug] ?? slug;
}

export interface CredentialSourceBadgeProps {
  /**
   * The resolved credential source for this provider, or `undefined` when no
   * status is known (renders nothing).
   */
  source: CredentialSource | undefined;
  /**
   * The human-readable provider label used in the `[Your <Provider>]` form —
   * e.g. `"Anthropic"`, `"OpenAI"`. Required only when `source === 'byok'`.
   */
  providerLabel: string;
  /**
   * Misconfigured-BYOK signal (VAL-034). When `source === 'byok'` and this is
   * `true`, the provider was opted into BYOK but has no key stored — the badge
   * renders `Your <Provider> — not set` in `text-orion-error` so the user is
   * never told a non-working key works. Ignored when `source !== 'byok'`.
   */
  missing?: boolean;
  /** Extra classes for layout (margins etc.). */
  className?: string;
}

/**
 * Render the credential-source tag. Returns `null` for an unknown source so a
 * provider with no status is shown un-badged.
 */
export function CredentialSourceBadge({
  source,
  providerLabel,
  missing = false,
  className,
}: CredentialSourceBadgeProps) {
  if (source === undefined) return null;

  const isByok = source === "byok";
  const isMisconfigured = isByok && missing;
  const text = isByok
    ? isMisconfigured
      ? `Your ${providerLabel} — not set`
      : `Your ${providerLabel}`
    : "Not set";

  // BYOK-missing → error red; BYOK-configured → gold; Orion Credits → faint.
  const toneClass = isMisconfigured
    ? "text-orion-error"
    : isByok
      ? "text-orion-gold"
      : "text-orion-fg-faint";

  return (
    <span
      data-testid="credential-source-badge"
      data-source={source}
      data-missing={isMisconfigured ? "true" : "false"}
      className={[
        "text-[10px] uppercase tracking-wider whitespace-nowrap",
        toneClass,
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {text}
    </span>
  );
}

export default CredentialSourceBadge;
