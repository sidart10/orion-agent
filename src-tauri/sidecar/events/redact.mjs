/**
 * Redact — scrub secrets and local-user info from strings before persisting
 * to the DB or broadcasting on the events bus.
 *
 * Ported from Multica's server/pkg/redact/redact.go (2026-04-22, IMPL-001).
 *
 * Design:
 *   • Pattern-based: regex + replacement text. First match per position wins.
 *   • Preserves non-string values in object masks (InputMap analog).
 *   • Redacts the current user's home directory path so usernames don't leak.
 *
 * Patterns handled:
 *   - AWS access key IDs (AKIA...)
 *   - AWS secret access keys (40-char value after aws_secret_access_key=)
 *   - PEM private keys (multi-line)
 *   - GitHub tokens (ghp_ / gho_ / ghu_ / ghs_ / ghr_)
 *   - OpenAI/Anthropic API keys (sk-*)
 *   - Slack tokens (xox[bporas]-)
 *   - GitLab personal access tokens (glpat-)
 *   - JWTs (three base64url segments)
 *   - Generic `Bearer <token>` headers
 *   - Connection strings with embedded passwords (postgres://user:pass@)
 *   - Generic KEY=value for common secret env var names
 *   - /Users/<name>/ or /home/<name>/ path masking
 *
 * Invariants:
 *   • Pure function — no side effects.
 *   • Never throws (returns input unchanged if somehow unredactable).
 *   • Safe to call on redacted strings (idempotent).
 */

import { homedir } from "os";
import { userInfo } from "os";

/**
 * @typedef {{
 *   re: RegExp,
 *   replacement: string | ((match: string, ...groups: string[]) => string),
 * }} SecretPattern
 */

/** Placeholder the generic KEY=value rule writes. */
const GENERIC_PLACEHOLDER = "[REDACTED CREDENTIAL]";

/**
 * Exact placeholders this file writes as a whole value. Built from the rules'
 * replacement strings after PATTERNS is defined (see below), so the generic
 * rule only skips a value that is one of these, never any `[REDACTED…]` shape.
 * @type {Set<string>}
 */
let PLACEHOLDERS = new Set();

/**
 * Patterns are checked in order; later patterns may still match what earlier
 * ones left behind. The `g` flag ensures replaceAll semantics via replace().
 *
 * Ordering notes:
 *   - PEM block match MUST come before Bearer (PEM bodies can look like base64).
 *   - Specific providers (GitHub/GitLab/Slack/JWT) before the generic sk-star
 *     and Bearer catchers.
 *   - Generic KEY=value MUST come last so more-specific patterns (sk-star,
 *     AKIA...) have already masked their values.
 *
 * @type {SecretPattern[]}
 */
const PATTERNS = [
  // AWS access key IDs — always start with AKIA and are exactly 20 chars.
  {
    re: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: "[REDACTED AWS KEY]",
  },

  // AWS secret access keys (40 char base64-ish after a common separator).
  {
    re: /(aws_secret_access_key|secret_?access_?key)\s*[=:]\s*[A-Za-z0-9/+=]{40}/gi,
    replacement: "[REDACTED AWS SECRET]",
  },

  // PEM private keys (multi-line). The `[\s\S]` class is JS's `(?s)` analog.
  {
    re: /-----BEGIN[A-Z\s]*PRIVATE KEY-----[\s\S]*?-----END[A-Z\s]*PRIVATE KEY-----/g,
    replacement: "[REDACTED PRIVATE KEY]",
  },

  // GitHub tokens (classic PAT, fine-grained, OAuth, server-to-server).
  {
    re: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36,255}\b/g,
    replacement: "[REDACTED GITHUB TOKEN]",
  },

  // OpenAI / Anthropic API keys.
  {
    re: /\bsk-[A-Za-z0-9_-]{20,}\b/g,
    replacement: "[REDACTED API KEY]",
  },

  // Slack tokens (bot/user/legacy-user/app-refresh/app-session).
  {
    re: /\bxox[bporas]-[A-Za-z0-9-]{10,}\b/g,
    replacement: "[REDACTED SLACK TOKEN]",
  },

  // GitLab personal access tokens.
  {
    re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
    replacement: "[REDACTED GITLAB TOKEN]",
  },

  // JWT tokens — three base64url segments separated by dots.
  {
    re: /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: "[REDACTED JWT]",
  },

  // Generic `Bearer <token>` in output (must come after PEM/JWT).
  {
    re: /\bBearer\s+[A-Za-z0-9._~+/-]+=*\b/gi,
    replacement: "Bearer [REDACTED]",
  },

  // Connection strings with embedded passwords.
  // Matches postgres://, postgresql://, mysql://, mongodb://, redis://, amqp://.
  {
    re: /(postgres|postgresql|mysql|mongodb|redis|amqp):\/\/[^:\s]+:[^@\s]+@/gi,
    replacement: "[REDACTED CONNECTION STRING]@",
  },

  // Generic key=value / key:value for common secret env var names.
  // MUST be last so specific patterns above have already masked values.
  // Keeps the key and separator and replaces only the value (#634). A value
  // that is exactly one of PLACEHOLDERS written by an earlier rule (e.g.
  // `token=[REDACTED GITHUB TOKEN]`) is left alone, so the rules don't
  // re-match each other's output; a placeholder followed by leftover text
  // (e.g. the connection-string rule's `[REDACTED CONNECTION STRING]@host/db`)
  // is masked whole.
  {
    re: /(API_KEY|API_SECRET|SECRET_KEY|SECRET|ACCESS_TOKEN|AUTH_TOKEN|PRIVATE_KEY|DATABASE_URL|DB_PASSWORD|DB_URL|REDIS_URL|PASSWORD|TOKEN)(\s*[=:]\s*)(\[REDACTED[^\]\n]*\]\S*|\S+)/gi,
    replacement: (_match, key, sep, value) =>
      `${key}${sep}${PLACEHOLDERS.has(value) ? value : GENERIC_PLACEHOLDER}`,
  },
];

// Only standalone `[REDACTED …]` replacements count; `Bearer [REDACTED]` and
// `[REDACTED CONNECTION STRING]@` are never a whole value on their own.
PLACEHOLDERS = new Set([
  GENERIC_PLACEHOLDER,
  ...PATTERNS.map((p) => p.replacement).filter(
    (r) => typeof r === "string" && /^\[REDACTED [A-Z ]+\]$/.test(r),
  ),
]);

// Resolved once at module import for path masking.
// Safe if homedir() or userInfo() fails — `_username` stays empty and the
// home-dir masking step is skipped.
let _homeDir = "";
let _username = "";
try {
  _homeDir = homedir() || "";
} catch {
  _homeDir = "";
}
try {
  _username = userInfo()?.username || "";
} catch {
  _username = "";
}

/**
 * Scan `text` for known secret patterns and replace matches with safe
 * placeholders. Also masks the current user's home directory path to avoid
 * leaking the local username.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function scrub(text) {
  if (typeof text !== "string" || text.length === 0) {
    return typeof text === "string" ? text : "";
  }

  let out = text;
  for (const { re, replacement } of PATTERNS) {
    out = out.replace(re, /** @type {any} */ (replacement));
  }

  // Redact home directory paths (e.g. /Users/john/ → /Users/****/).
  if (_homeDir && _username) {
    const masked = _homeDir.replace(_username, "****");
    if (masked !== _homeDir) {
      out = out.split(_homeDir).join(masked);
    }
  }

  return out;
}

/**
 * Backwards-compat alias matching Multica's Text() name.
 * @param {unknown} text
 */
export function redact(text) {
  return scrub(text);
}

/**
 * Return a shallow copy of `m` with every string value passed through scrub().
 * Non-string values are preserved as-is. Returns `null` when given `null`.
 *
 * @param {Record<string, unknown> | null | undefined} m
 * @returns {Record<string, unknown> | null | undefined}
 */
export function scrubMap(m) {
  if (m == null) return m;
  if (typeof m !== "object") return m;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(m)) {
    out[k] = typeof v === "string" ? scrub(v) : v;
  }
  return out;
}

/**
 * Scrub a value that might be a JSON-ish tree (objects/arrays/primitives).
 * Recursive. Strings are scrubbed; other leaves are preserved.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
export function scrubDeep(value) {
  if (typeof value === "string") return scrub(value);
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v));
  if (value && typeof value === "object") {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = scrubDeep(v);
    }
    return out;
  }
  return value;
}

/**
 * Serialise `value` to JSON after scrubbing. Null/undefined → null.
 * Used by message-log to produce the canonical input_json/output_json fields.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
export function scrubToJson(value) {
  if (value == null) return null;
  try {
    return JSON.stringify(scrubDeep(value));
  } catch {
    // Fallback: stringify the top-level then scrub the serialised form.
    try {
      return scrub(String(value));
    } catch {
      return null;
    }
  }
}

/**
 * Test-only hook: override home-directory masking. Returns a restore function.
 * @param {string} homeDir
 * @param {string} username
 */
export function _setHomeForTesting(homeDir, username) {
  const prevHome = _homeDir;
  const prevUser = _username;
  _homeDir = homeDir || "";
  _username = username || "";
  return () => {
    _homeDir = prevHome;
    _username = prevUser;
  };
}
