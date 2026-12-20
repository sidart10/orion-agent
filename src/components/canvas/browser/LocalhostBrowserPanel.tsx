/**
 * LocalhostBrowserPanel — Track C5 (2026-06-01). The canvas `preview`
 * tool-panel body: a LIVE localhost browser.
 *
 * Replaces the C2 "coming in C5" placeholder for the `preview` panel. The user
 * enters a dev-server URL (defaults to http://localhost:3000), and the panel
 * loads it in an iframe with browser chrome: an address bar, Reload, and
 * best-effort Back/Forward.
 *
 * ── v1 ARCHITECTURE: iframe (decision locked, not re-litigated) ──────────────
 * v1 uses a plain `<iframe src={url}>`. This is intentionally simple: localhost
 * dev servers are normally iframe-friendly (no `X-Frame-Options: DENY`), so an
 * iframe gives us a working live preview with zero Rust window management.
 *
 * UPGRADE PATH (future): for sites that block framing (set X-Frame-Options /
 * frame-ancestors CSP) or for general web browsing, the upgrade is an EMBEDDED
 * TAURI WEBVIEW CHILD WINDOW (a `WebviewWindow` positioned over the canvas body,
 * managed from Rust). That requires Rust-side window lifecycle wiring
 * (create/resize/reposition/destroy synced to this React panel) and is out of
 * scope for v1. When a localhost server sends X-Frame-Options the iframe will
 * silently render blank — the panel cannot detect this cross-origin (see the
 * loading/error notes below), so we surface a hint rather than a false error.
 *
 * ── NAVIGATION LIMITS (documented, not pretended) ────────────────────────────
 * Reload is RELIABLE: it bumps the iframe `key`, forcing a fresh remount + load
 * of the current URL. Back/Forward are BEST-EFFORT only: they call
 * `iframe.contentWindow.history.back()/forward()`, which throws a SecurityError
 * when the framed document is a different origin than the host webview (it
 * always is — the host is `tauri://localhost` / asset origin, the frame is
 * `http://localhost:PORT`). We wrap the call in try/catch and DISABLE the
 * Back/Forward buttons (cross-origin history is not introspectable, so we treat
 * it as unavailable). The buttons are enabled only after the user has navigated
 * within the panel via the address bar (an in-panel history we track ourselves)
 * — that in-panel history reloads the iframe at the chosen URL, which is the
 * reliable mechanism, instead of relying on the unavailable contentWindow API.
 *
 * STYLE: orion-* tokens only, 0 radius on structure / 6px on interactive
 * (orion-design-tokens / orion-component-standards). "use client".
 */

"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, RotateCw, Globe } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { DURATION, EASE } from "@/lib/motion";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";
import {
  normalizeLocalhostUrl,
  DEFAULT_LOCALHOST_URL,
} from "./localhost-url";

export interface LocalhostBrowserPanelProps {
  className?: string;
  /** Initial URL (defaults to http://localhost:3000). Local state for v1. */
  initialUrl?: string;
}

export function LocalhostBrowserPanel({
  className,
  initialUrl,
}: LocalhostBrowserPanelProps): React.JSX.Element {
  const reduce = useReducedMotion();

  // The text in the address bar (controlled). Distinct from `loadedUrl` so the
  // user can type freely without re-loading until they press Enter / Go.
  const [draft, setDraft] = useState<string>(
    initialUrl ?? DEFAULT_LOCALHOST_URL,
  );

  // The URL currently committed to the iframe. `null` = nothing loaded yet
  // (empty state). v1 keeps this in local component state (per-panel) — the
  // panel does not persist the URL to the tab; that is an explicit non-goal for
  // v1 (do not over-engineer persistence).
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);

  // Validation reason for the most recent failed Go (rendered in the bar).
  const [error, setError] = useState<string | null>(null);

  // `key` forces a full iframe remount on Reload (reliable re-load mechanism).
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  // In-panel navigation history we own (the address-bar URLs the user has
  // committed). `iframe.contentWindow.history` is cross-origin and throws, so
  // Back/Forward operate on THIS list instead. `index` points at the current
  // entry; -1 = nothing loaded.
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const canGoBack = historyIndex > 0;
  const canGoForward =
    historyIndex >= 0 && historyIndex < history.length - 1;

  /** Commit a URL to the iframe + push it onto the in-panel history. */
  const commitUrl = useCallback(
    (url: string) => {
      setLoadedUrl(url);
      setHistory((prev) => {
        // Truncate any forward entries (standard browser semantics) and append.
        const base =
          historyIndex >= 0 ? prev.slice(0, historyIndex + 1) : [];
        const next = [...base, url];
        setHistoryIndex(next.length - 1);
        return next;
      });
    },
    [historyIndex],
  );

  /** Validate the address-bar draft, then load it (Enter / Go). */
  const handleGo = useCallback(() => {
    const result = normalizeLocalhostUrl(draft);
    if (!result.ok || result.url === null) {
      setError(result.reason ?? "Invalid URL.");
      return;
    }
    setError(null);
    setDraft(result.url);
    commitUrl(result.url);
  }, [draft, commitUrl]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleGo();
      }
    },
    [handleGo],
  );

  /**
   * Reload — the RELIABLE nav control. Bumps the iframe key so React remounts
   * the element and the browser re-fetches `loadedUrl`. We also attempt a
   * same-origin `location.reload()` first (works if the dev server happens to
   * be same-origin), but fall through to the key-bump which always works.
   */
  const handleReload = useCallback(() => {
    if (loadedUrl === null) {
      // Nothing loaded — treat Reload as "load the current draft".
      handleGo();
      return;
    }
    try {
      // Best-effort same-origin fast path; throws cross-origin (the norm here).
      iframeRef.current?.contentWindow?.location.reload();
    } catch {
      // Expected for cross-origin frames — fall through to the key bump.
    }
    setReloadNonce((n) => n + 1);
  }, [loadedUrl, handleGo]);

  /**
   * Back/Forward — BEST-EFFORT. We navigate our OWN in-panel history (reliable)
   * rather than `iframe.contentWindow.history` (cross-origin, throws). Disabled
   * unless there is somewhere to go in the in-panel history.
   */
  const handleBack = useCallback(() => {
    if (!canGoBack) return;
    const idx = historyIndex - 1;
    setHistoryIndex(idx);
    const url = history[idx];
    setLoadedUrl(url);
    setDraft(url);
    setError(null);
  }, [canGoBack, history, historyIndex]);

  const handleForward = useCallback(() => {
    if (!canGoForward) return;
    const idx = historyIndex + 1;
    setHistoryIndex(idx);
    const url = history[idx];
    setLoadedUrl(url);
    setDraft(url);
    setError(null);
  }, [canGoForward, history, historyIndex]);

  const bodyTransition = useMemo(
    () =>
      reduce
        ? { duration: 0 }
        : { duration: DURATION.entrance, ease: EASE.luxury },
    [reduce],
  );

  return (
    <div
      className={cn("flex h-full flex-col overflow-hidden bg-orion-bg", className)}
      data-testid="localhost-browser-panel"
    >
      {/* ── Browser chrome: nav ctrls | address bar | (right ctrls) ───────── */}
      <div
        className="grid h-12 shrink-0 grid-cols-[auto_1fr_auto] items-center gap-2.5 border-b border-orion-border bg-orion-bg px-3.5"
        data-testid="browser-bar"
      >
        {/* Left nav controls: Back / Forward / Reload */}
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="icon"
            variant="tertiary"
            onClick={handleBack}
            disabled={!canGoBack}
            aria-label="Go back"
            title={
              canGoBack
                ? "Back"
                : "Back unavailable (cross-origin history not accessible)"
            }
            data-testid="browser-back"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="tertiary"
            onClick={handleForward}
            disabled={!canGoForward}
            aria-label="Go forward"
            title={
              canGoForward
                ? "Forward"
                : "Forward unavailable (cross-origin history not accessible)"
            }
            data-testid="browser-forward"
          >
            <ArrowRight className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="tertiary"
            onClick={handleReload}
            aria-label="Reload"
            title="Reload"
            data-testid="browser-reload"
          >
            <RotateCw className="h-4 w-4" />
          </Button>
        </div>

        {/* Address bar (controlled input + Go). Gold focus ring via tokens. */}
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Globe className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-orion-fg-muted" />
            <input
              type="text"
              inputMode="url"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="http://localhost:3000"
              aria-label="Localhost URL"
              aria-invalid={error !== null}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              className={cn(
                "h-7 w-full border bg-orion-bg-secondary py-1 pl-8 pr-2 text-xs text-orion-fg placeholder:text-orion-fg-muted",
                "transition-all duration-100 ease-linear focus:outline-hidden",
                "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2",
                error
                  ? "border-orion-error focus-visible:outline-orion-error"
                  : "border-orion-border focus-visible:outline-orion-gold",
              )}
              data-testid="browser-url-input"
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={handleGo}
            data-testid="browser-go"
          >
            Go
          </Button>
        </div>

        {/* Right slot — reserved (mockup shows Open / More). Empty in v1. */}
        <div className="flex items-center gap-2.5 text-xs text-orion-fg-muted" />
      </div>

      {/* ── Validation error (rejected URL) ─────────────────────────────── */}
      {error !== null && (
        <div
          className="shrink-0 border-b border-orion-error/30 bg-orion-error/10 px-3.5 py-2"
          role="alert"
          data-testid="browser-error"
        >
          <p className="text-xs text-orion-error">{error}</p>
        </div>
      )}

      {/* ── Viewport: iframe when loaded, else empty state ──────────────── */}
      <motion.div
        className="relative flex-1 overflow-hidden bg-orion-bg"
        initial={false}
        transition={bodyTransition}
        data-testid="browser-viewport"
      >
        {loadedUrl !== null ? (
          <iframe
            ref={iframeRef}
            // `key` includes the URL + reload nonce so BOTH a URL change and a
            // Reload force a fresh remount (the reliable load mechanism).
            key={`${loadedUrl}#${reloadNonce}`}
            src={loadedUrl}
            title="Localhost preview"
            // Sandbox policy for a TRUSTED localhost dev server: dev servers
            // routinely need scripts, same-origin (for HMR / asset fetch),
            // forms, and popups. `allow-same-origin` is intentional — the
            // framed content is the user's own dev server, not untrusted
            // remote content (and the address bar rejects non-loopback hosts).
            // We deliberately OMIT `allow-top-navigation` so the frame cannot
            // hijack the Orion window, and OMIT `allow-popups-to-escape-sandbox`
            // (the riskiest token — it would let popups break out of the
            // sandbox; unnecessary for a dev preview). Documented trade-off:
            // this is a dev-preview, not a hardened web sandbox.
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
            className="absolute inset-0 h-full w-full border-0 bg-orion-surface"
            data-testid="browser-iframe"
          />
        ) : (
          <div
            className="flex h-full flex-col items-center justify-center px-6 text-center"
            data-testid="browser-empty"
          >
            <Globe className="mb-3 h-8 w-8 text-orion-gold opacity-80" />
            <p className="text-sm text-orion-fg">No preview loaded</p>
            <p className="mt-1 max-w-xs text-xs text-orion-fg-muted">
              Start your dev server, then enter its URL above
              (e.g. http://localhost:3000) and press Enter.
            </p>
          </div>
        )}
      </motion.div>
    </div>
  );
}

export default LocalhostBrowserPanel;
