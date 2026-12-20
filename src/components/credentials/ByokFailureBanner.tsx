"use client";

/**
 * ByokFailureBanner (VAL-031, PLAN-byok-credentials phase3-cost-safety)
 *
 * In-app banner shown when a BYOK (bring-your-own-key) credential fails
 * mid-session with an auth (401/403/invalid-key) or quota (quota-exceeded/
 * rate-limit) error.
 *
 * The banner offers a single one-click action: "Use Orion Credits for now",
 * which re-routes that provider through Orion Credits for the rest of the app
 * session WITHOUT deleting the stored key or changing the persisted
 * credential source. A restart restores the user's BYOK choice.
 *
 * AI-WITH-YOU gate: the fallback is USER-initiated. Orion never auto-falls-back
 * on failure — this banner IS the user-owned seam. The banner presents the
 * option; the user decides. One gold action per view (the fallback button);
 * dismiss is a ghost control.
 *
 * Mount once at the AppShell level. Renders a fixed top banner only while a
 * failure is unacknowledged — `null` otherwise.
 *
 * Design tokens: error-banner pattern from `docs/design/reference/orion-component-
 * standards.md` Rule 5 (`bg-orion-error/10 border border-orion-error/30`). No
 * raw Tailwind colors.
 */

import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui";
import {
  credentialsSessionFallback,
  subscribeToByokCredentialFailure,
  type ByokCredentialFailurePayload,
} from "@/lib/ipc/credentials";

// =============================================================================
// Copy helpers
// =============================================================================

/** Human-readable provider name for the banner copy. */
const PROVIDER_LABELS: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  xai: "xAI",
  openrouter: "OpenRouter",
  mistral: "Mistral",
  groq: "Groq",
  deepseek: "DeepSeek",
  cerebras: "Cerebras",
};

function providerLabel(provider: string): string {
  return (
    PROVIDER_LABELS[provider] ??
    provider.charAt(0).toUpperCase() + provider.slice(1)
  );
}

/** The reason fragment of the banner sentence. */
function reasonText(reason: ByokCredentialFailurePayload["reason"]): string {
  return reason === "quota"
    ? "hit a quota or rate limit"
    : "rejected your API key";
}

// =============================================================================
// Component
// =============================================================================

/**
 * Headless-ish controller + visible banner. Subscribes to the
 * `byokCredentialFailure` IPC event, holds the most recent unacknowledged
 * failure in local state, and renders the fixed top banner while it is set.
 */
export function ByokFailureBanner() {
  const [failure, setFailure] =
    useState<ByokCredentialFailurePayload | null>(null);
  const [applying, setApplying] = useState(false);

  // Subscribe to the IPC event. Strict-Mode safe — the cleanup unsubscribes,
  // and a second mount re-subscribes with no duplicate banners (state is
  // last-write-wins on the single `failure` slot).
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    subscribeToByokCredentialFailure((payload) => {
      // Last-write-wins: the most recent failed provider owns the banner.
      setFailure(payload);
    })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        /* listener registration failure is non-fatal — no banner, no crash */
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const dismiss = useCallback(() => {
    setFailure(null);
    setApplying(false);
  }, []);

  const handleFallback = useCallback(async () => {
    if (!failure) return;
    setApplying(true);
    try {
      await credentialsSessionFallback(failure.provider);
    } catch {
      // A failed fallback IPC should not wedge the banner — dismiss anyway so
      // the user is not stuck. The query error itself already surfaced.
    } finally {
      dismiss();
    }
  }, [failure, dismiss]);

  if (!failure) return null;

  const name = providerLabel(failure.provider);

  return (
    <div
      data-testid="byok-failure-banner"
      role="alert"
      className="fixed top-0 left-0 right-0 z-50 flex items-center justify-center gap-3 bg-orion-error/10 border-b border-orion-error/30 px-4 py-3"
    >
      <p className="text-sm text-orion-error">
        {name} {reasonText(failure.reason)}. Update your API key in Settings → AI Accounts or clear the saved key for this session.
      </p>
      <Button
        variant="default"
        size="sm"
        disabled={applying}
        onClick={handleFallback}
        data-testid="byok-failure-fallback-button"
      >
        {applying ? "Resetting…" : "Clear for this session"}
      </Button>
      <Button
        variant="tertiary"
        size="sm"
        disabled={applying}
        onClick={dismiss}
        data-testid="byok-failure-dismiss-button"
      >
        Dismiss
      </Button>
    </div>
  );
}

export default ByokFailureBanner;
