/**
 * localhost-url — URL normalization + validation for the C5 Live localhost
 * Browser tool-panel.
 *
 * v1 SAFETY POSTURE: this is a *localhost* browser. The iframe loads a dev
 * server, NOT the open web, so we deliberately constrain what URLs are
 * accepted to `http(s)://localhost` and `http(s)://127.0.0.1` (plus IPv6
 * loopback `[::1]`). Arbitrary external origins are rejected rather than
 * silently loaded — this keeps the Tauri webview from framing untrusted
 * remote content and matches the panel's stated scope ("Live localhost
 * Browser"). The upgrade path for general web browsing is an embedded Tauri
 * webview child window (Rust-managed), documented in LocalhostBrowserPanel.tsx.
 *
 * Pure functions only — no React, no Tauri — so they can be unit-tested in
 * isolation and reused by the panel.
 */

/** Loopback hostnames accepted by the v1 localhost browser. */
const LOOPBACK_HOSTS = new Set<string>([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "::1",
]);

/** Result of {@link normalizeLocalhostUrl}. */
export interface NormalizedUrl {
  /** Whether the input resolves to an accepted loopback http(s) URL. */
  readonly ok: boolean;
  /** The canonical URL to load when `ok` (e.g. `http://localhost:3000/`). */
  readonly url: string | null;
  /** A human-facing reason when `!ok` (rendered in the panel's error state). */
  readonly reason: string | null;
}

/**
 * Returns true when `host` is a loopback host (localhost / 127.0.0.1 / ::1).
 * The host comparison is case-insensitive (`LOCALHOST` === `localhost`).
 */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.toLowerCase());
}

/**
 * Normalize + validate a user-entered URL for the localhost browser.
 *
 * Accepts a bare host:port (`localhost:3000`), a scheme-less host
 * (`127.0.0.1`), or a full URL (`http://localhost:5173/foo`). A missing
 * scheme defaults to `http://` (dev servers are http by default). Only
 * loopback hosts over http/https are accepted; everything else is rejected
 * with a reason.
 *
 * @param raw the raw input string (may be empty / whitespace)
 * @returns a {@link NormalizedUrl} — `ok:false` carries a `reason`.
 */
export function normalizeLocalhostUrl(raw: string): NormalizedUrl {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) {
    return { ok: false, url: null, reason: "Enter a localhost URL to load." };
  }

  // Default a scheme-less entry to http:// (dev servers are http by default).
  // Detect an existing scheme with a conservative `scheme://` test so we don't
  // mistake a `host:port` (e.g. `localhost:3000`) for a scheme.
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  const candidate = hasScheme ? trimmed : `http://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, url: null, reason: "That is not a valid URL." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      url: null,
      reason: "Only http(s) localhost URLs are allowed.",
    };
  }

  // `URL.hostname` strips brackets from IPv6, so `[::1]` parses to `::1`.
  if (!isLoopbackHost(parsed.hostname)) {
    return {
      ok: false,
      url: null,
      reason:
        "This is a localhost browser — only localhost / 127.0.0.1 URLs are allowed.",
    };
  }

  return { ok: true, url: parsed.href, reason: null };
}

/** The default URL the panel offers on first open. */
export const DEFAULT_LOCALHOST_URL = "http://localhost:3000";
