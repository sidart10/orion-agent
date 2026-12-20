/**
 * CSS evidence extractor — turns raw CSS/HTML text into the source-token list
 * `token-contract.mjs::bindTokens` consumes.
 *
 * Ported (pragmatically) from Open Design's `design-token-evidence.ts` +
 * `design-system-import.ts` scan. Three capture passes, in priority order:
 *
 *   1. Custom properties — every `--name: value;` declaration in any rule
 *      (not just `:root` — shadcn puts them under `.dark` / `@layer base`).
 *      First occurrence per name wins (the light/`:root` theme usually leads).
 *   2. shadcn/Tailwind bare HSL triplets — `--primary: 222 47% 11%;` used via
 *      `hsl(var(--primary))`. Normalised to `hsl(222 47% 11%)` so the colour
 *      validator accepts them.
 *   3. Font families — synthetic `--font-body` (from body/:root/html) and
 *      `--font-display` (from h1/h2/heading) tokens, so a brand that styles
 *      type with plain `font-family:` (no `--font-*` var) still yields fonts.
 *
 * Pure module: callers (the CLI verb) read the bytes; this only parses text.
 */

const COMMENT_RE = /\/\*[\s\S]*?\*\//g;
// `--name: value` up to the next `;` or block close. Value may contain ()/commas.
const DECL_RE = /(--[A-Za-z0-9_-]+)\s*:\s*([^;}]+)\s*[;}]/g;
const BARE_HSL_RE = /^\d+(?:\.\d+)?\s+\d+(?:\.\d+)?%\s+\d+(?:\.\d+)?%(?:\s*\/\s*[\d.]+%?)?$/;

/** Strip CSS comments so they never leak into captured values. */
function stripComments(css) {
  return String(css || "").replace(COMMENT_RE, "");
}

/** Normalise a captured value: collapse whitespace, wrap bare HSL triplets. */
function normalizeValue(raw) {
  const v = String(raw).trim().replace(/\s+/g, " ");
  if (BARE_HSL_RE.test(v)) return `hsl(${v})`;
  return v;
}

/**
 * Pass 1+2 — all `--name: value` declarations, first-occurrence-wins.
 * @param {string} cssText
 * @param {string} [source] label for provenance (file path / URL)
 * @returns {Array<{name:string,value:string,source:string}>}
 */
export function extractCustomProperties(cssText, source = "css") {
  const css = stripComments(cssText);
  const seen = new Map();
  let m;
  DECL_RE.lastIndex = 0;
  while ((m = DECL_RE.exec(css)) !== null) {
    const name = m[1].trim();
    const value = normalizeValue(m[2]);
    if (!value || seen.has(name)) continue;
    seen.set(name, { name, value, source });
  }
  return [...seen.values()];
}

/** First `font-family` value declared for any selector in `selectorRe`. */
function firstFontFamily(css, selectorRe) {
  const ruleRe = new RegExp(`(${selectorRe})\\s*\\{([^}]*)\\}`, "gi");
  let m;
  while ((m = ruleRe.exec(css)) !== null) {
    const decl = m[2].match(/font-family\s*:\s*([^;}]+)/i);
    if (decl) {
      const value = decl[1].trim().replace(/\s+/g, " ");
      if (value && /[A-Za-z]/.test(value)) return value;
    }
  }
  return null;
}

/**
 * Pass 3 — synthesise `--font-body` / `--font-display` from plain
 * `font-family` rules (only when present).
 * @returns {Array<{name:string,value:string,source:string}>}
 */
export function extractFontFamilies(cssText, source = "css") {
  const css = stripComments(cssText);
  const out = [];
  const body = firstFontFamily(css, "body|html|:root");
  if (body) out.push({ name: "--font-body", value: body, source });
  const display = firstFontFamily(css, "h1|h2|h3|\\.display|\\.heading|\\.hero");
  if (display) out.push({ name: "--font-display", value: display, source });
  return out;
}

/**
 * Full source-token capture for one blob of CSS (passes 1–3 combined).
 * Custom properties lead; font-family synthetics only fill names not already
 * captured (a real `--font-body` var beats the synthetic one).
 * @param {string} cssText
 * @param {string} [source]
 * @returns {Array<{name:string,value:string,source:string}>}
 */
export function extractSourceTokens(cssText, source = "css") {
  const props = extractCustomProperties(cssText, source);
  const have = new Set(props.map((p) => p.name));
  const fonts = extractFontFamilies(cssText, source).filter((f) => !have.has(f.name));
  return [...props, ...fonts];
}

/** Concatenate every `<style>…</style>` block out of an HTML document. */
export function extractStyleBlocksFromHtml(html) {
  const blocks = [...String(html || "").matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
  return blocks.join("\n\n");
}

/** Discover `<link rel="stylesheet" href="…">` URLs (for the CLI to fetch). */
export function extractStylesheetLinks(html) {
  const out = [];
  const linkRe = /<link\b[^>]*>/gi;
  let m;
  while ((m = linkRe.exec(String(html || ""))) !== null) {
    const tag = m[0];
    if (!/rel\s*=\s*["']?[^"'>]*stylesheet/i.test(tag)) continue;
    const href = tag.match(/href\s*=\s*["']([^"']+)["']/i);
    if (href) out.push(href[1]);
  }
  return out;
}
