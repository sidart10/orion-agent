/**
 * Sidecar-side both-format-tolerant PARA manifest reader.
 *
 * Migration window primitive for `_meta.yaml` -> `index.md`:
 *
 *  - NEW format (`index.md`): a markdown document with a leading `---` YAML
 *    frontmatter fence + a markdown body. Parsed via the block-aware
 *    {@link splitFrontmatter} — so a body line that merely *looks* like
 *    frontmatter (e.g. `id: not-this`, or an `id: fake` inside a ```code
 *    fence```) is NEVER mis-parsed; only the leading fence block is fed to the
 *    YAML parser. The body is never parsed.
 *  - LEGACY format (`_meta.yaml`): whole-file YAML with NO `---` fences. Parsed
 *    as a complete document; there is no markdown body.
 *
 * This is a LEAF module: Node-ESM, no React, no `@/` aliases — so the sidecar
 * (which lives outside the Next.js `src/` build graph and CANNOT import the
 * frontend file) can use it. It is the third sibling of the existing frontend
 * reader (`src/lib/para/manifest-frontmatter.ts` + its splitter
 * `src/components/markdown/frontmatter.ts`) and the Rust reader
 * (`src-tauri/src/para/frontmatter.rs`). It reuses the sidecar's own `yaml`
 * dependency and is fully tolerant — malformed input yields `{ data: null, ...}`
 * and never throws.
 *
 * ADDITIVE ONLY: nothing routes through this yet. It ships the primitive +
 * tests; existing PARA readers are untouched. Later tasks import it.
 */

import { parse as parseYaml } from 'yaml';

// Mirrors the JS splitter regex in `src/components/markdown/frontmatter.ts`:
// `^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$`. The lazy `*?` capture matches up
// to the FIRST closing `---` fence, so only the leading block is ever parsed.
// Handles CRLF and a missing trailing newline after the closing fence.
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/**
 * @typedef {Object} SplitDoc
 * @property {Record<string, unknown> | null} frontmatter Parsed frontmatter
 *   object, or null when the doc has no `---` frontmatter block (or it is
 *   malformed / not a YAML object).
 * @property {string} body Body markdown after the closing `---` (or the whole
 *   doc when no frontmatter).
 */

/**
 * Split `---`-delimited YAML frontmatter from a markdown document. Tolerant.
 *
 * Block-aware: only the text BETWEEN the leading `---` fences is fed to the YAML
 * parser. The body (everything after the closing fence) is returned verbatim and
 * NEVER parsed — so a body line like `id: not-this` cannot contaminate the
 * surfaced frontmatter. Malformed frontmatter degrades to
 * `{ frontmatter: null, body: text }`.
 *
 * @param {string} text
 * @returns {SplitDoc}
 */
export function splitFrontmatter(text) {
  const match = text.match(FRONTMATTER_RE);
  if (!match) return { frontmatter: null, body: text };
  const [, fmBlock, body] = match;
  try {
    const parsed = parseYaml(fmBlock);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { frontmatter: parsed, body };
    }
  } catch {
    /* fall through — malformed frontmatter renders as body */
  }
  return { frontmatter: null, body: text };
}

/**
 * @typedef {"index.md" | "_meta.yaml" | "none"} ManifestFormat
 */

/**
 * @typedef {Object} ManifestRead
 * @property {Record<string, unknown> | null} data Parsed manifest metadata
 *   object, or null when the input is not a manifest.
 * @property {string} body Markdown body. For `index.md` this is the content
 *   after the closing `---`. For `_meta.yaml` (no body) it is `""`; for `none`
 *   (data null) it is the original text.
 * @property {ManifestFormat} format Resolved format.
 */

/** True when a leading `---` frontmatter fence is present. */
function hasFrontmatterFence(text) {
  return /^---\r?\n/.test(text);
}

/**
 * Read a PARA manifest from either the new `index.md` (frontmatter + body)
 * format or the legacy whole-file `_meta.yaml` format.
 *
 * Resolution order:
 *  1. Leading `---` fence -> {@link splitFrontmatter} (block-aware) -> "index.md"
 *  2. Else whole-file YAML that parses to an object -> "_meta.yaml" (body "")
 *  3. Else -> { data: null, body: <original text>, format: "none" }
 *
 * Tolerant: malformed YAML / frontmatter never throws — it degrades to "none".
 *
 * @example
 * readManifest("---\nid: x\n---\n## Body").data;  // { id: "x" }, format "index.md"
 * readManifest("id: x\nname: y").data;            // { id: "x", name: "y" }, format "_meta.yaml"
 * readManifest("# plain markdown").data;          // null, format "none"
 *
 * @param {string} text
 * @returns {ManifestRead}
 */
export function readManifest(text) {
  // 1. New format: index.md with a leading frontmatter fence.
  if (hasFrontmatterFence(text)) {
    const { frontmatter, body } = splitFrontmatter(text);
    if (frontmatter) {
      return { data: frontmatter, body, format: 'index.md' };
    }
    // Malformed fence — splitFrontmatter already fell through. Treat as "none".
    return { data: null, body: text, format: 'none' };
  }

  // 2. Legacy format: whole-file _meta.yaml (no fences).
  try {
    const parsed = parseYaml(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { data: parsed, body: '', format: '_meta.yaml' };
    }
  } catch {
    /* fall through — malformed YAML is not a manifest */
  }

  // 3. Neither format.
  return { data: null, body: text, format: 'none' };
}
