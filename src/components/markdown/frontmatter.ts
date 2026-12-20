/**
 * Frontmatter splitting for rendered file views.
 *
 * Splits a markdown document into its YAML frontmatter object + body so the
 * READ view can render the frontmatter as a clean key/value table (the
 * Claude-Desktop pattern) and the body as proper markdown — instead of dumping
 * the raw `---\nname: ...\n---` block as monospace text.
 */

import { parse as parseYaml } from "yaml";

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export interface SplitDoc {
  /** Parsed frontmatter object, or null when the doc has no frontmatter block. */
  frontmatter: Record<string, unknown> | null;
  /** Body markdown after the closing `---` (or the whole doc when no frontmatter). */
  body: string;
}

/**
 * Split the RAW `---` frontmatter block from the body, verbatim — for
 * editors that round-trip the body through a markdown engine (Library
 * Tiptap) and must re-attach the untouched frontmatter on save.
 * `fmRaw` includes both `---` fences and the trailing newline, so
 * `fmRaw + body === text` always holds.
 */
export function splitRawFrontmatter(text: string): { fmRaw: string; body: string } {
  const fmRaw = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)?.[0] ?? "";
  return { fmRaw, body: text.slice(fmRaw.length) };
}

/** Split `---`-delimited YAML frontmatter from a markdown document. Tolerant. */
export function splitFrontmatter(text: string): SplitDoc {
  const match = text.match(FRONTMATTER_RE);
  if (!match) return { frontmatter: null, body: text };
  const [, fmBlock, body] = match;
  try {
    const parsed = parseYaml(fmBlock);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { frontmatter: parsed as Record<string, unknown>, body };
    }
  } catch {
    /* fall through — malformed frontmatter renders as body */
  }
  return { frontmatter: null, body: text };
}
