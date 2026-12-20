/**
 * Mentions Parser — extract @user and @agent:slug references from markdown.
 *
 * Part of Multica backend port (IMPL-003, plan §5 Phase 3).
 *
 * Output shape:
 *   Mention = {
 *     kind: 'user' | 'agent',
 *     handle: string,           // the @name segment (without the leading @)
 *     agentSlug: string | null, // only populated when kind === 'agent'
 *     offset: number,           // character index of the '@' in the ORIGINAL body
 *   }
 *
 * Recognition rules (pre-mortem #6: email-lookalikes):
 *   • @name            → kind='user', handle=name
 *   • @agent:slug      → kind='agent', handle='agent', agentSlug=slug
 *   • Must be preceded by start-of-string OR whitespace (or punctuation like
 *     `(`, `[`, `{`, `,` — anything that isn't word-class).
 *   • NEVER matches inside fenced code blocks ```...``` (stripped first).
 *   • NEVER matches inside inline backtick code spans `...`.
 *   • NEVER matches inside URLs (`https://`, `http://`, or `www.` prefixes).
 *   • Escaped `\@name` is skipped.
 *   • Email-looking `foo@bar.com` is skipped (char before @ is word-class).
 *
 * Invariants:
 *   • Pure function, no side effects.
 *   • Order of results is left-to-right by offset in the original body.
 *   • Duplicate offsets are impossible (regex does not overlap on a single @).
 *   • Never throws — bad inputs return [].
 */

/**
 * @typedef {{kind: 'user' | 'agent', handle: string, agentSlug: string | null, offset: number}} Mention
 */

// Character classes we require BEFORE the '@' to count as a mention boundary.
// Empty string (start-of-input) is also accepted. Anything that's a "word
// character" (letters/digits/underscore/hyphen/dot) is rejected so that
// email-looking fragments do not match.
const ALLOWED_PREV_CHARS = new Set([
  " ",
  "\t",
  "\n",
  "\r",
  "(",
  "[",
  "{",
  "<",
  ",",
  ";",
  ":",
  "!",
  "?",
  '"',
  "'",
  "`",
  "/",
  "|",
  "*",
  "~",
]);

/**
 * Strip fenced code blocks (```...```) by replacing their interior
 * with spaces of the SAME LENGTH so that character offsets in the
 * stripped body still match the original body. The fence markers
 * themselves are also blanked so opening / closing backticks can
 * never be confused with the inline-code pass that follows.
 *
 * @param {string} body
 * @returns {string}
 */
function maskFencedCode(body) {
  // Non-greedy match across newlines. Allow an optional language tag.
  const re = /```[\s\S]*?```/g;
  return body.replace(re, (match) => " ".repeat(match.length));
}

/**
 * Strip inline backtick code spans by replacing interiors with
 * same-length spaces. Matches `...` pairs that do not cross newlines.
 *
 * @param {string} body
 * @returns {string}
 */
function maskInlineCode(body) {
  const re = /`[^`\n]+`/g;
  return body.replace(re, (match) => " ".repeat(match.length));
}

/**
 * Mask URLs (http / https / www.) with same-length spaces. This prevents
 * `https://foo.com/@handle` and `www.x.com/@user` from producing mentions.
 *
 * @param {string} body
 * @returns {string}
 */
function maskUrls(body) {
  const re = /\b(?:https?:\/\/|www\.)\S+/gi;
  return body.replace(re, (match) => " ".repeat(match.length));
}

/**
 * Parse `body` and return every mention found, left-to-right.
 *
 * @param {unknown} body
 * @returns {Mention[]}
 */
export function parseMentions(body) {
  if (typeof body !== "string" || body.length === 0) {
    return [];
  }

  // Masking passes happen on a copy; offsets line up with the original.
  let masked = maskFencedCode(body);
  masked = maskInlineCode(masked);
  masked = maskUrls(masked);

  // Core pattern:
  //   @(handle)(:subSlug)?
  //
  //   handle    = [a-zA-Z0-9_-]+
  //   subSlug   = [a-zA-Z0-9_-]+   (present only for @agent:slug)
  //
  // We deliberately do NOT use a look-behind — Node 18 supports it but we
  // need to read the prev char anyway so we can reject escaped `\@`.
  const re = /@([a-zA-Z0-9_-]+)(?::([a-zA-Z0-9_-]+))?/g;

  /** @type {Mention[]} */
  const out = [];
  let m;
  while ((m = re.exec(masked)) !== null) {
    const atOffset = m.index;
    const prevChar = atOffset === 0 ? "" : masked[atOffset - 1];

    // Reject if the preceding char is a word-class character (email lookalikes,
    // inner-word @ signs, etc).
    if (prevChar !== "" && !ALLOWED_PREV_CHARS.has(prevChar)) {
      continue;
    }

    // Reject escaped `\@name` (backslash check uses the ORIGINAL body so a
    // masked-away code fence can't accidentally hide the backslash).
    if (atOffset > 0 && body[atOffset - 1] === "\\") {
      continue;
    }

    const handle = m[1];
    const subSlug = m[2] || null;

    // Distinguish @agent:slug from plain @handle. Per spec:
    //   • handle === 'agent' AND subSlug present ⇒ kind='agent'
    //   • otherwise ⇒ kind='user' (subSlug, if any, is dropped — a bare
    //     @foo:bar is treated as a user 'foo' mention; the :bar portion
    //     is ambiguous and not schema-addressable in v1).
    if (handle === "agent" && subSlug) {
      out.push({
        kind: "agent",
        handle: "agent",
        agentSlug: subSlug,
        offset: atOffset,
      });
    } else {
      out.push({
        kind: "user",
        handle,
        agentSlug: null,
        offset: atOffset,
      });
    }
  }

  return out;
}

/**
 * Resolve a parsed mention to a (recipientType, recipientId) pair using the
 * provided DB handle. Returns null when no matching entity exists.
 *
 * For user mentions: recipientId = handle as-is (single-user vault has no
 * user table — the handle IS the id).
 *
 * For agent mentions: look up agents.id by agents.slug = agentSlug. If the
 * agent does not exist, return null.
 *
 * @param {Mention} mention
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{recipientType: 'user' | 'agent', recipientId: string} | null}
 */
export function resolveMention(mention, db) {
  if (!mention || !mention.kind) return null;

  if (mention.kind === "user") {
    if (!mention.handle) return null;
    return { recipientType: "user", recipientId: mention.handle };
  }

  if (mention.kind === "agent") {
    if (!mention.agentSlug || !db) return null;
    try {
      const row = db
        .prepare("SELECT id FROM agents WHERE slug = ? LIMIT 1")
        .get(mention.agentSlug);
      if (!row || !row.id) return null;
      return { recipientType: "agent", recipientId: String(row.id) };
    } catch {
      return null;
    }
  }

  return null;
}

// Test-only named exports (internals used by parser.spec.ts)
export const _internals = {
  maskFencedCode,
  maskInlineCode,
  maskUrls,
  ALLOWED_PREV_CHARS,
};
