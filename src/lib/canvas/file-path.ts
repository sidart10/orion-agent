/**
 * file-path — tiny cross-platform path helpers for file-list rendering.
 *
 * `basename` returns the leaf file/dir name, splitting on BOTH `/` and `\` per
 * `docs/architecture/cross-platform-development.md` (NEVER `split('/').pop()`,
 * which mis-handles Windows separators). Pure / Node-safe; used by the chat-rail
 * and project Files surfaces to guarantee titles are clean basenames, never a
 * directory path or path fragment.
 */

/** Leaf file/dir name, cross-platform (splits on both `/` and `\`). */
export function basename(p: string): string {
  if (!p) return ''
  const parts = p.split(/[/\\]/).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : p
}
