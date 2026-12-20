/**
 * MCP error sanitization — flatten nested error chains and redact credentials
 * before any external-MCP error message is stored in #oauthStatus, emitted on
 * the events bus, or logged.
 *
 * Ported from Hermes (NousResearch) `tools/mcp_tool.py`:
 *   - `_flatten_messages` (L295-309) → {@link flattenErrorMessages}
 *   - `_sanitize_error` / `_CREDENTIAL_PATTERN` (L173-217) → {@link redactCredentials}
 *
 * Why this exists (PLAN-mcp-production-grade-connection §P1-5): a remote MCP
 * server failure is often wrapped in a generic "fetch failed" / "An error
 * occurred" outer Error whose real cause is buried in `.cause` or an
 * AggregateError's `.errors[]`. Surfacing only the outer message hides the
 * actionable root cause (e.g. "ECONNREFUSED", "401 Unauthorized", a TLS
 * error). And the inner message can carry Authorization headers / Bearer
 * tokens / api-keys / URL userinfo that must never reach the DB, the events
 * bus, or the logs.
 *
 * All three exports are pure functions with no side effects.
 */

/**
 * Credential redaction patterns. Each entry replaces the SECRET portion with
 * "[REDACTED]" while keeping the surrounding text useful (key names, status
 * codes, hostnames, error names are preserved).
 *
 * Ordering matters: more-specific URL/header patterns run before the generic
 * `key: value` catcher so they fully consume their secrets first.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * ACCEPTED, NON-BLOCKING LIMITATIONS (intentionally out of scope):
 *   (a) An UNQUOTED multi-word bare value masks only its FIRST token. E.g.
 *       `secret: my secret phrase here` redacts `my` and leaves the rest —
 *       an unquoted run with spaces is unbounded, so swallowing the rest of
 *       the message would over-redact benign prose. Quoted JSON / header
 *       values (the dangerous shapes in practice) are fully covered.
 *   (b) In a comma-joined multi-cookie `Set-Cookie`, a SECOND cookie whose
 *       name is a non-standard credential (e.g. `auth=`) is not masked. The
 *       Set-Cookie pattern anchors on the header and masks the first cookie
 *       value; a standard credential-named second cookie (session/sid/csrf)
 *       is still caught by the bare-cookie pattern, but an arbitrary one is
 *       not.
 * ──────────────────────────────────────────────────────────────────────────
 *
 * @type {{ re: RegExp, replacement: string|((...args: string[]) => string) }[]}
 */
const CREDENTIAL_PATTERNS = [
  // URL userinfo — https://user:pass@host → https://[REDACTED]@host.
  // Keep the scheme + host so the error stays diagnosable.
  {
    re: /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/g,
    replacement: '$1[REDACTED]@',
  },

  // Query-string secrets — ?token=...&api_key=... → ?token=[REDACTED]...
  // Matches a secret-ish param name then its value up to the next & or
  // whitespace. Preserves the param name so the URL shape stays readable.
  {
    re: /([?&](?:access_token|refresh_token|api[_-]?key|client_secret|token|secret|password|pwd|sig|signature|auth|key)=)[^&\s#]+/gi,
    replacement: '$1[REDACTED]',
  },

  // `Bearer <token>` (Authorization scheme). Case-insensitive on the scheme.
  // Runs BEFORE the generic Authorization-header catcher so the scheme word is
  // preserved (e.g. "Authorization: Bearer x" → "Authorization: Bearer [REDACTED]").
  {
    re: /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
    replacement: 'Bearer [REDACTED]',
  },

  // `Basic <base64>` (Authorization scheme).
  {
    re: /\bBasic\s+[A-Za-z0-9+/=]+/gi,
    replacement: 'Basic [REDACTED]',
  },

  // Authorization header value with any OTHER scheme (e.g. "Authorization:
  // Token abc123", "Authorization: Digest ..."). QUOTE-AWARE on BOTH the key and
  // the value, so a JSON/quoted echo like {"authorization":"token ghp_..."} — a
  // server-controlled response body (e.g. a GitHub `Authorization: token ghp_...`
  // or DRF `Token ...` header reflected back) — is masked to
  // {"authorization":"[REDACTED]"} instead of leaking. The Bearer/Basic negative
  // lookahead applies to the UNQUOTED scheme form only (those already ran above);
  // a quoted "Bearer x" value is harmlessly re-masked to [REDACTED]. The key
  // name, its quotes, the separator, and the value's quotes are all preserved.
  {
    re: /(["']?)\b(authorization)\b\1(\s*[:=]\s*)("[^"]*"|'[^']*'|(?!Bearer\b|Basic\b)(?:[A-Za-z][A-Za-z0-9._-]*\s+)?[^\s,;}\])"']+)/gi,
    replacement: (_m, kq, key, sep, value) => {
      const vq = value.length > 1 && (value[0] === '"' || value[0] === "'") && value[value.length - 1] === value[0] ? value[0] : '';
      return `${kq}${key}${kq}${sep}${vq}[REDACTED]${vq}`;
    },
  },

  // Set-Cookie header — mask the cookie VALUE after `Set-Cookie: <name>=` up to
  // the cookie delimiter `;` (or end-of-string). Session cookies (e.g.
  // "Set-Cookie: session=SECRET; HttpOnly") carry a credential whose name is
  // attacker/server-chosen, so we can't rely on the generic credential-key
  // alternation below — we anchor on the Set-Cookie header itself instead.
  // The cookie name and trailing attributes (HttpOnly, Path=…, etc.) survive;
  // only the value between `=` and `;`/end is masked.
  {
    re: /\b(set-cookie)\s*:\s*([^=\s;]+)=[^;]+/gi,
    replacement: '$1: $2=[REDACTED]',
  },

  // Bare session/cookie credential in header or cookie form — `session=VALUE`,
  // `sid=VALUE`, `csrf=VALUE`, etc. — NOT prefixed by `?`/`&` (those are URL
  // query params already handled by the query-string pattern above; the
  // negative lookbehind avoids double-touching them). Masks the value up to a
  // structural delimiter (`;` cookie sep, whitespace, `,`). The key survives.
  {
    re: /(?<![?&\w])(session|sessionid|sid|csrf|xsrf)=(?!\[REDACTED\])[^;\s,&]+/gi,
    replacement: '$1=[REDACTED]',
  },

  // Generic secret-bearing `key: value` / `key=value` pairs for common
  // credential field names — QUOTE-AWARE so JSON/quoted bodies can't slip a
  // closing quote between the key word and the separator, and SPACE-AWARE so a
  // quoted value containing spaces is masked in FULL. Matches all of:
  //   "api_key":"sk-..."         'api_key':'sk-...'      api_key:"sk-..."
  //   "password":"two words"     api_key: sk-...         token=sk-...
  // Group breakdown:
  //   $1  optional opening key-quote ("|')  — preserved
  //   $2  the credential key word            — preserved
  //   \1  matching closing key-quote (backref; empty when the key is unquoted)
  //   $3  the separator (: or =) with surrounding whitespace — preserved
  //   $4  the whole VALUE — one of three alternatives, captured so the function
  //       replacement can inspect its quote shape and mask only the inner body:
  //         "[^"]*"   a DOUBLE-quoted value body (spaces allowed) + closing "
  //         '[^']*'   a SINGLE-quoted value body (spaces allowed) + closing '
  //         [^\s,;}\])"']+   an unquoted run — stops at whitespace / a structural
  //                  delimiter (, ; } ) ]) or a quote.
  // The quoted alternatives consume up to the MATCHING closing quote regardless
  // of inner spaces, so `{"password":"correct horse battery"}` is fully masked.
  // (The OLD pattern used one class `[^\s…]+` for the value: it stopped at the
  // first space, then the closing-quote backref failed and the WHOLE match
  // aborted — leaking the value. That was LEAK A.)
  // The function replacement re-emits the key (+quotes) + separator, then the
  // value's own surrounding quote (if any) wrapping a single [REDACTED]. So
  // `{"api_key":"x"}` → `{"api_key":"[REDACTED]"}` and `token=x` → `token=[REDACTED]`.
  // LIMITATION: the bare/unquoted form masks only a SINGLE token after the
  // separator — `secret: my secret phrase here` redacts `my` and leaves the
  // rest. That is the accepted trade-off: an unquoted run with spaces is
  // unbounded (we'd swallow the rest of the message), and the dangerous shapes
  // in practice are quoted JSON / header values, which are now fully covered.
  // The `(?!\[REDACTED\])` lookahead (before the unquoted body) skips values an
  // earlier pattern already masked (e.g. a query-string "token=[REDACTED]"), so
  // we don't double-mask and leave a stray "]". MUST be last so the specific
  // URL/header patterns above have already consumed their secrets.
  {
    re: /(["']?)\b(api[_-]?key|x[_-]api[_-]key|api-key|client[_-]secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret|password|passwd|pwd|token|jwt)\b\1(\s*[:=]\s*)("[^"]*"|'[^']*'|(?!\[REDACTED\])[^\s,;}\])"']+)/gi,
    replacement: (_m, kq, key, sep, value) => {
      // Detect the value's surrounding-quote shape so we re-emit it and mask
      // only the inner body. Unquoted values (already-redacted ones excluded by
      // the lookahead) re-emit with no quote.
      const vq = value.length > 1 && (value[0] === '"' || value[0] === "'") && value[value.length - 1] === value[0] ? value[0] : '';
      return `${kq}${key}${kq}${sep}${vq}[REDACTED]${vq}`;
    },
  },
];

/**
 * Redact secrets from a string. Returns the input unchanged for non-strings
 * (coerced to "") or empty strings. Never throws; never over-redacts benign
 * diagnostic text (status codes, error names, hostnames stay intact).
 *
 * Covered: "Bearer <token>", "Basic <base64>", Authorization header values,
 * api-key / x-api-key / token / secret / password / client_secret / jwt pairs
 * in bare (`key: value`, `key=value`) AND quoted/JSON (`"key":"value"`,
 * `'key':'value'`, `key:"value"`) forms — including quoted VALUES that contain
 * spaces (`"password":"two words"`) — plus URL userinfo
 * (scheme://user:pass@host), query-string secrets (?token=...&api_key=...),
 * Set-Cookie header values, and bare session/cookie credentials
 * (session=... / sid=... / csrf=...). Each secret → "[REDACTED]".
 *
 * Bare/unquoted non-cookie values are masked one token deep only — see the
 * generic pattern's LIMITATION comment.
 *
 * @param {unknown} str
 * @returns {string}
 */
export function redactCredentials(str) {
  if (typeof str !== 'string' || str.length === 0) {
    return typeof str === 'string' ? str : '';
  }
  let out = str;
  for (const { re, replacement } of CREDENTIAL_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out;
}

/**
 * Pull a human-readable message out of an arbitrary error-ish value.
 * @param {unknown} err
 * @returns {string}
 */
function messageOf(err) {
  if (err == null) return '';
  if (typeof err === 'string') return err;
  if (err instanceof Error) {
    // Prefer `${name}: ${message}` only when name adds signal beyond "Error".
    const name = typeof err.name === 'string' ? err.name : '';
    const msg = typeof err.message === 'string' ? err.message : '';
    if (name && name !== 'Error' && msg && !msg.startsWith(name)) {
      return `${name}: ${msg}`;
    }
    return msg || name || '';
  }
  if (typeof err === 'object') {
    const m = /** @type {{ message?: unknown }} */ (err).message;
    if (typeof m === 'string' && m.length > 0) return m;
  }
  try {
    return String(err);
  } catch {
    return '';
  }
}

/**
 * Walk an error's nested structure — the `.cause` chain AND any
 * AggregateError-style `.errors[]` (also `.exceptions[]` / `.suppressed[]`) —
 * collecting each DISTINCT message. Joins them into one informative string so
 * the ROOT cause surfaces rather than a generic outer wrapper.
 *
 * Cycle-safe (a `Set` of visited objects guards circular `.cause`) and
 * null/undefined-safe. Depth- and breadth-bounded so a pathological error
 * tree can't blow the stack or produce a megabyte of text.
 *
 * @param {unknown} err
 * @returns {string} flattened message ("" when nothing extractable)
 */
export function flattenErrorMessages(err) {
  if (err == null) return '';
  if (typeof err === 'string') return err;

  /** @type {string[]} */
  const messages = [];
  const seen = new Set();
  const MAX_NODES = 64;
  let nodes = 0;

  /** @param {unknown} node */
  const visit = (node) => {
    if (node == null) return;
    if (nodes >= MAX_NODES) return;
    // Guard cycles only for object-y nodes (strings/primitives can repeat).
    if (typeof node === 'object') {
      if (seen.has(node)) return;
      seen.add(node);
    }
    nodes += 1;

    const msg = messageOf(node);
    if (msg && !messages.includes(msg)) {
      messages.push(msg);
    }

    if (typeof node !== 'object') return;

    // AggregateError / ExceptionGroup-style fan-out (and common aliases).
    for (const key of ['errors', 'exceptions', 'suppressed']) {
      const arr = /** @type {Record<string, unknown>} */ (node)[key];
      if (Array.isArray(arr)) {
        for (const child of arr) visit(child);
      }
    }

    // Cause chain.
    const cause = /** @type {{ cause?: unknown }} */ (node).cause;
    if (cause != null) visit(cause);
  };

  visit(err);

  if (messages.length === 0) {
    try {
      return String(err);
    } catch {
      return '';
    }
  }
  return messages.join(' | ');
}

/**
 * Flatten an error's nested messages, then redact any credentials from the
 * result. This is the canonical "make an error safe to surface" helper —
 * `redactCredentials(flattenErrorMessages(err))`.
 *
 * @param {unknown} err
 * @returns {string}
 */
export function sanitizeError(err) {
  return redactCredentials(flattenErrorMessages(err));
}
