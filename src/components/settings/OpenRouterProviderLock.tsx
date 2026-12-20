"use client";

/**
 * OpenRouterProviderLock — the OpenRouter BYOK upstream-provider lock field (VAL-033).
 *
 * OpenRouter, by default, will silently re-route a request to a DIFFERENT
 * (often pricier) upstream provider if the obvious one is unavailable — and
 * bill that to the user's OpenRouter credits with no warning. Orion's sidecar
 * guard prevents this by injecting `provider.allow_fallbacks:false` plus a
 * `provider.only:[<slug>...]` lock into every BYOK OpenRouter request body.
 *
 * `allow_fallbacks:false` is ALWAYS applied — it is the non-negotiable guard.
 * This field lets the user pick WHICH upstream provider(s) the lock targets
 * (a comma-separated list of OpenRouter upstream-provider slugs). It is stored
 * in `user_preferences` under `openrouter_provider_lock` and read live by the
 * sidecar guard at query time. When the user has not picked one, the guard
 * falls back to a safe default slug — the request is always protected.
 *
 * Shown inline in the OpenRouter card of Settings → AI Accounts.
 */

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui";
import {
  getOpenRouterProviderLock,
  setOpenRouterProviderLock,
} from "@/lib/ipc/preferences";
import { logger } from "@/lib/logger";

/**
 * The default upstream-provider slug — must mirror `DEFAULT_OPENROUTER_LOCK_SLUG`
 * in `src-tauri/sidecar/engine/openrouter-guard.mjs`. Shown as the input
 * placeholder so the user sees the value the guard uses when the field is blank.
 */
const DEFAULT_LOCK_SLUG = "openai";

type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "error"; detail: string };

/**
 * Inline editor for the OpenRouter BYOK upstream-provider lock.
 *
 * Renders nothing structural beyond a labelled text input + Save button and a
 * one-line explanation of why the lock exists. On-brand: orion tokens,
 * `<Button>`, sharp corners, no raw colors.
 */
export function OpenRouterProviderLock() {
  const [value, setValue] = useState("");
  const [initial, setInitial] = useState("");
  const [save, setSave] = useState<SaveState>({ kind: "idle" });

  // Load the stored lock on mount.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const stored = await getOpenRouterProviderLock();
        if (!cancelled && stored) {
          setValue(stored);
          setInitial(stored);
        }
      } catch (err) {
        logger.warn(
          "[OpenRouterProviderLock] Failed to load provider lock:",
          err,
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleChange = useCallback((next: string) => {
    setValue(next);
    setSave({ kind: "idle" });
  }, []);

  const handleSave = useCallback(async () => {
    setSave({ kind: "saving" });
    try {
      // Persist the trimmed value — the sidecar guard re-normalizes it anyway,
      // but a trimmed store keeps the field tidy on reload.
      const trimmed = value.trim();
      await setOpenRouterProviderLock(trimmed);
      setInitial(trimmed);
      setValue(trimmed);
      setSave({ kind: "saved" });
    } catch (err) {
      logger.warn("[OpenRouterProviderLock] Failed to save provider lock:", err);
      setSave({
        kind: "error",
        detail: "Couldn't save the provider lock — please try again.",
      });
    }
  }, [value]);

  const dirty = value.trim() !== initial.trim();

  return (
    <div
      className="space-y-2 border-t border-orion-border-muted pt-3"
      data-testid="openrouter-provider-lock"
    >
      <label
        htmlFor="openrouter-provider-lock-input"
        className="text-xs uppercase tracking-wider font-semibold text-orion-fg-faint small-caps"
      >
        Upstream provider lock
      </label>
      <p className="text-xs text-orion-fg-muted leading-relaxed">
        Orion locks every request on your OpenRouter key to the upstream
        provider(s) below and disables silent fallbacks — so OpenRouter can
        never quietly re-route to a pricier provider and bill your credits.
        Leave blank to lock to{" "}
        <span className="text-orion-fg">{DEFAULT_LOCK_SLUG}</span>. For several
        upstreams, separate slugs with commas.
      </p>
      <div className="flex items-center gap-2">
        <input
          id="openrouter-provider-lock-input"
          type="text"
          value={value}
          onChange={(e) => handleChange(e.target.value)}
          placeholder={DEFAULT_LOCK_SLUG}
          aria-label="OpenRouter upstream provider lock"
          autoComplete="off"
          spellCheck={false}
          className="flex-1 bg-orion-bg-tertiary border border-orion-border text-sm text-orion-fg placeholder:text-orion-fg-subtle px-3 py-2 outline-hidden focus:border-orion-gold transition-colors duration-100"
        />
        <Button
          variant="secondary"
          size="sm"
          onClick={handleSave}
          disabled={!dirty || save.kind === "saving"}
        >
          {save.kind === "saving" ? "Saving…" : "Save lock"}
        </Button>
      </div>
      {save.kind === "saved" && (
        <p className="text-xs text-orion-success">Provider lock saved.</p>
      )}
      {save.kind === "error" && (
        <p className="text-xs text-orion-error" role="alert">
          {save.detail}
        </p>
      )}
    </div>
  );
}
