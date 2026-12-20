/**
 * A2UI Inline Markdown — defensive rendering for model-authored strings.
 *
 * Models routinely emit inline markdown (**bold**, *emphasis*, `code`) inside
 * question prompts, option labels, and descriptions even when told not to.
 * Question-card strings are single-line UI copy, not documents — so this is
 * deliberately NOT a full markdown pipeline (no headings, lists, links,
 * blocks): just the three inline forms rendered to styled spans, everything
 * else passed through verbatim.
 *
 * Design locks honored:
 * - NO italics anywhere in UI → *em* / _em_ renders as font-medium, upright.
 * - NO mono fonts outside rendered code blocks → `code` stays Inter
 *   (font-sans) in a subtle chip.
 */
import type { ReactNode } from 'react';

// One inline token: **bold**, __bold__, *em*, _em_, `code`.
// Emphasis openers must not be followed by whitespace and the content must
// not contain the marker — so "2 * 3" and stray underscores_in_identifiers
// pass through untouched.
const INLINE_TOKEN_RE = /(\*\*[^*]+?\*\*|__[^_]+?__|\*[^*\s][^*]*?\*|_[^_\s][^_]*?_|`[^`]+?`)/g;

/**
 * Render a model-authored string with inline markdown converted to styled
 * spans. Single level only — nested markers inside a token render literally.
 */
export function renderInlineMarkdown(text: string): ReactNode {
  if (!text || !/[*_`]/.test(text)) return text;
  const parts = text.split(INLINE_TOKEN_RE);
  if (parts.length === 1) return text;

  return parts.map((part, i) => {
    if (!part) return null;
    if ((part.startsWith('**') && part.endsWith('**') && part.length > 4) ||
        (part.startsWith('__') && part.endsWith('__') && part.length > 4)) {
      return (
        <strong key={i} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={i} className="font-sans text-[0.92em] px-1 py-px rounded-4 bg-orion-bg-tertiary">
          {part.slice(1, -1)}
        </code>
      );
    }
    if ((part.length > 2 && part.startsWith('*') && part.endsWith('*')) ||
        (part.length > 2 && part.startsWith('_') && part.endsWith('_'))) {
      // Emphasis WITHOUT italics (design lock) — weight carries the emphasis.
      return (
        <span key={i} className="font-medium">
          {part.slice(1, -1)}
        </span>
      );
    }
    return part;
  });
}

/**
 * Strip inline markdown markers, returning plain text. For compact surfaces
 * (transcript lines, kicker headers) where styled spans would be noise and
 * text gets truncated — strip BEFORE truncation so a cut never orphans a
 * marker pair.
 */
export function stripInlineMarkdown(text: string): string {
  if (!text || !/[*_`#]/.test(text)) return text;
  return text
    .replace(INLINE_TOKEN_RE, (token) => {
      if (token.startsWith('**') || token.startsWith('__')) return token.slice(2, -2);
      return token.slice(1, -1);
    })
    // Leading ATX heading markers ("## Question") — models sometimes emit them.
    .replace(/^#{1,6}\s+/, '');
}
