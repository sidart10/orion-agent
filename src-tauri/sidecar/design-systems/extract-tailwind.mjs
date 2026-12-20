/**
 * Tailwind-config token extractor for the brand importer.
 *
 * Most modern brand codebases define their palette / type / radius in
 * `tailwind.config.{js,ts,mjs,cjs}`, NOT in raw `:root` CSS. The CSS-only
 * extractor (`extract-css.mjs`) therefore silently misses them. This module
 * statically reads the config's `theme` (and `theme.extend`) `colors`,
 * `fontFamily`, and `borderRadius` blocks and emits synthetic CSS custom
 * properties — `{name, value, source}` records in the SAME shape
 * `token-contract.mjs::bindTokens` consumes — so the existing binding
 * pipeline maps them onto the canonical contract with zero changes.
 *
 * SECURITY: the importer ingests untrusted brand repos, so this NEVER
 * evaluates the config (no require/import/vm). It is a pure static text
 * parser: brace-matched block extraction + leaf-literal capture. A value
 * it can't statically resolve (a `var()` ref, a JS expression, a
 * `colors.blue` import reference) is simply skipped — bindTokens' own
 * validators reject anything non-color/font/length anyway.
 *
 * Naming: synthetic var names are chosen to hit ROLE_HINTS needles —
 *   colors.<key>        -> --<key>        (primary->--accent, background->--bg, …)
 *   fontFamily.<key>    -> --font-<key>   (sans/mono map; display/heading map)
 *   borderRadius.DEFAULT-> --radius       (-> --radius-md by heuristic)
 *   borderRadius.<key>  -> --radius-<key>
 */

/** Strip JS block + line comments. The `[^:]` guard keeps `https://` intact. */
function stripJsComments(src) {
  return String(src || "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/**
 * Given the index of an opening `{` (or `[`) in `text`, return the inner
 * substring up to its matching close, honoring nested brackets and string
 * literals (', ", `). Returns `{ inner, end }` where `end` is the index of
 * the closing bracket, or null if unbalanced.
 * @param {string} text
 * @param {number} openIdx
 */
export function extractBracketBlock(text, openIdx) {
  const open = text[openIdx];
  const close = open === "{" ? "}" : open === "[" ? "]" : null;
  if (!close) return null;
  let depth = 0;
  let quote = null;
  for (let i = openIdx; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return { inner: text.slice(openIdx + 1, i), end: i };
    }
  }
  return null;
}

/**
 * Find every `<key>: { ... }` block in `src` (e.g. both `theme.colors` and
 * `theme.extend.colors`) and return their inner block strings, in source
 * order. Keyed on a word-boundary so `colors:` matches but `bgColors:` does
 * not.
 * @param {string} src
 * @param {string} key
 * @returns {string[]}
 */
export function findKeyBlocks(src, key) {
  const out = [];
  const re = new RegExp(`(?:^|[^\\w-])${key}\\s*:\\s*\\{`, "g");
  let m;
  while ((m = re.exec(src)) !== null) {
    // The `{` is the last char of the match.
    const openIdx = m.index + m[0].length - 1;
    const block = extractBracketBlock(src, openIdx);
    if (block) {
      out.push(block.inner);
      re.lastIndex = block.end; // resume past this block (skip its nested keys)
    }
  }
  return out;
}

/**
 * Split a brace-block body into top-level `key: valueText` entries, splitting
 * only on depth-0 commas outside strings. `valueText` is the raw text of the
 * value (a quoted string, an array literal, a nested object, or an
 * expression).
 * @param {string} block
 * @returns {Array<{key:string, value:string}>}
 */
export function splitTopLevelEntries(block) {
  const entries = [];
  let depth = 0;
  let quote = null;
  let segStart = 0;
  const segments = [];
  for (let i = 0; i < block.length; i++) {
    const c = block[i];
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
    else if (c === "," && depth === 0) {
      segments.push(block.slice(segStart, i));
      segStart = i + 1;
    }
  }
  segments.push(block.slice(segStart));

  for (const seg of segments) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    // Key is up to the first depth-0 colon. Keys may be quoted or bare.
    const colon = findTopLevelColon(trimmed);
    if (colon < 0) continue;
    let key = trimmed.slice(0, colon).trim();
    const value = trimmed.slice(colon + 1).trim();
    // Unwrap a quoted/bracketed key: '500', "primary", [computed] (skip computed).
    if (/^['"`]/.test(key)) key = key.slice(1, -1);
    else if (key.startsWith("[")) continue; // computed key — can't statically name it
    if (!key || !value) continue;
    entries.push({ key, value });
  }
  return entries;
}

function findTopLevelColon(s) {
  let quote = null;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
    else if (c === ":" && depth === 0) return i;
  }
  return -1;
}

/** A quoted string literal -> its contents; else null. */
function asStringLiteral(value) {
  const m = /^(['"`])([\s\S]*?)\1\s*$/.exec(value.trim());
  return m ? m[2].trim() : null;
}

/** Collapse whitespace in a captured value. */
function clean(v) {
  return String(v).replace(/\s+/g, " ").trim();
}

/**
 * From a color entry's value text, derive a single representative color
 * string. Handles a flat string and a nested scale object (DEFAULT > 500 >
 * first color-ish string).
 */
function representativeColor(value) {
  const str = asStringLiteral(value);
  if (str) return clean(str);
  if (value.trim().startsWith("{")) {
    const block = extractBracketBlock(value, value.indexOf("{"));
    if (!block) return null;
    const entries = splitTopLevelEntries(block.inner);
    const byKey = new Map(entries.map((e) => [e.key, e.value]));
    for (const k of ["DEFAULT", "500", "600", "400"]) {
      if (byKey.has(k)) {
        const s = asStringLiteral(byKey.get(k));
        if (s) return clean(s);
      }
    }
    // Fall back to the first string-literal value in the scale.
    for (const e of entries) {
      const s = asStringLiteral(e.value);
      if (s) return clean(s);
    }
  }
  return null;
}

/** A fontFamily entry value -> a CSS font stack string. */
function fontStack(value) {
  const str = asStringLiteral(value);
  if (str) return clean(str);
  if (value.trim().startsWith("[")) {
    const block = extractBracketBlock(value, value.indexOf("["));
    if (!block) return null;
    // Array items are string literals (drop any nested config tuples).
    const items = [];
    for (const raw of splitArrayItems(block.inner)) {
      const s = asStringLiteral(raw);
      if (s) items.push(s);
    }
    if (items.length) return clean(items.join(", "));
  }
  return null;
}

/** Split an array literal body on top-level commas. */
function splitArrayItems(inner) {
  const items = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
    else if (c === "," && depth === 0) { items.push(inner.slice(start, i)); start = i + 1; }
  }
  items.push(inner.slice(start));
  return items;
}

/**
 * Extract synthetic design tokens from a tailwind config's source text.
 * @param {string} configText
 * @param {string} [source] provenance label
 * @returns {Array<{name:string, value:string, source:string}>}
 */
export function extractTailwindTokens(configText, source = "tailwind.config") {
  const src = stripJsComments(configText);
  if (!src.trim()) return [];
  const out = [];
  const seen = new Set();
  const push = (name, value) => {
    const v = clean(value);
    if (!name || !v || seen.has(name)) return;
    seen.add(name);
    out.push({ name, value: v, source });
  };

  // Colors — both `theme.colors` and `theme.extend.colors`. Earlier blocks
  // win on a name clash (extend usually trails base; either is fine since we
  // de-dupe by name first-wins).
  for (const block of findKeyBlocks(src, "colors")) {
    for (const { key, value } of splitTopLevelEntries(block)) {
      const color = representativeColor(value);
      if (color) push(`--${key.toLowerCase()}`, color);
      // shadcn pairs e.g. `primary: { DEFAULT, foreground }` — surface the
      // paired foreground so --accent-on / --fg-2 heuristics can bind.
      if (value.trim().startsWith("{")) {
        const block2 = extractBracketBlock(value, value.indexOf("{"));
        if (block2) {
          const fg = splitTopLevelEntries(block2.inner).find((e) => /^foreground$/i.test(e.key));
          if (fg) {
            const s = asStringLiteral(fg.value);
            if (s) push(`--${key.toLowerCase()}-foreground`, s);
          }
        }
      }
    }
  }

  // Font families.
  for (const block of findKeyBlocks(src, "fontFamily")) {
    for (const { key, value } of splitTopLevelEntries(block)) {
      const stack = fontStack(value);
      if (stack) push(`--font-${key.toLowerCase()}`, stack);
    }
  }

  // Border radius.
  for (const block of findKeyBlocks(src, "borderRadius")) {
    for (const { key, value } of splitTopLevelEntries(block)) {
      const str = asStringLiteral(value);
      if (!str) continue;
      const name = /^default$/i.test(key) ? "--radius" : `--radius-${key.toLowerCase()}`;
      push(name, str);
    }
  }

  return out;
}

/** The config filenames tailwind recognizes, in preference order. */
export const TAILWIND_CONFIG_NAMES = [
  "tailwind.config.ts",
  "tailwind.config.js",
  "tailwind.config.mjs",
  "tailwind.config.cjs",
];
