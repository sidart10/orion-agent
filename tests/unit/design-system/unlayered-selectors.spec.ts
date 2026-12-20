/**
 * Tailwind v4 Layer Enforcement — Unlayered Element Selector Guard
 *
 * Verifies that no bare element selectors exist outside @layer base
 * in design-system/styles/globals.css.
 *
 * WHY: In Tailwind v4, all utility classes are emitted inside @layer utilities.
 * Per the CSS spec, unlayered styles beat ALL layered styles regardless of
 * specificity. An unlayered "h3 { font-size: 48px }" will override
 * ".text-sm { font-size: 14px }" even though text-sm is more specific.
 *
 * CORRECT:  @layer base { h1 { font-size: 96px; } }
 * WRONG:    h1 { font-size: 96px; }  — clobbers all Tailwind text-* utilities
 *
 * See: docs/design/reference/tailwind-v4-conventions.md
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// Elements that require @layer base wrapping.
// Bare element selectors that could shadow Tailwind utilities.
// Excludes: :root, html, body (global foundation styles, acceptable unlayered)
const AUDITED_ELEMENTS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'button', 'input', 'textarea', 'select',
  'a', 'p', 'ul', 'ol', 'li',
  'table', 'tr', 'td', 'th',
  'img', 'video', 'audio',
  'form', 'label', 'fieldset', 'legend',
  'details', 'summary', 'dialog',
  'section', 'article', 'nav', 'aside',
  'header', 'footer', 'main',
  'div', 'span',
]);

// Elements explicitly excluded from the audit.
// :root, html, body set global variables / resets and do not compete with
// element-level Tailwind utilities.
const EXCLUDED_ELEMENTS = new Set([':root', 'html', 'body']);

interface Violation {
  line: number;
  text: string;
  element: string;
  reason: string;
}

/**
 * Parses a CSS string and returns any audited element selectors that appear
 * outside @layer base blocks.
 *
 * Rules applied:
 * 1. Elements inside "@layer base { ... }" are CORRECT — not flagged.
 * 2. Elements inside "@keyframes" are ignored (keyframe stop names, not selectors).
 * 3. Elements inside "@media" / "@supports" / "@container" are safe — conditional
 *    at-rules only apply when their condition is true and do not unconditionally
 *    override Tailwind utilities.
 * 4. Selectors that have a class/id ancestor token (e.g., ".prose h1",
 *    "html.dark h2") are class-scoped and safe.
 * 5. Selectors with a pseudo-class on the element itself (e.g., "input:focus",
 *    "button:hover") only apply in that state and do not override general
 *    Tailwind utilities applied outside that state.
 * 6. Pseudo-element selectors ("::selection", "::-webkit-scrollbar") are safe.
 * 7. The universal selector ("*") is safe.
 */
function findUnlayeredElementSelectors(css: string): Violation[] {
  const lines = css.split('\n');
  const violations: Violation[] = [];

  // Nesting state tracked as a stack of block kinds.
  type BlockKind =
    | 'layer-base'   // @layer base { ... }  — SAFE zone
    | 'keyframes'    // @keyframes name { ... } — ignore contents
    | 'media'        // @media / @supports / @container — SAFE zone
    | 'rule'         // ordinary CSS rule block { ... }
    | 'other-layer'; // @layer utilities / components etc. — not base

  const stack: BlockKind[] = [];

  const insideLayerBase = (): boolean => stack.includes('layer-base');
  const insideKeyframes = (): boolean => stack.includes('keyframes');
  const insideMediaOrConditional = (): boolean =>
    stack.some(k => k === 'media' || k === 'other-layer');

  // Count unescaped '{' and '}' on a single line.
  // Strips inline comments and quoted strings to avoid false counts.
  const countBraces = (s: string): { open: number; close: number } => {
    const stripped = s
      .replace(/\/\*.*?\*\//g, '')
      .replace(/"[^"]*"/g, '""')
      .replace(/'[^']*'/g, "''");
    const open = (stripped.match(/\{/g) || []).length;
    const close = (stripped.match(/\}/g) || []).length;
    return { open, close };
  };

  /**
   * Returns the first violating element name on a selector line, or null if
   * the line is safe.
   *
   * Safe patterns that return null:
   * - Blank lines and comment lines
   * - CSS property declarations  (e.g., "font-size: 96px;")
   * - Lines that are not selector lines
   * - Selectors preceded by a class ancestor  (e.g., ".prose h1")
   * - Selectors with a pseudo-class on the element (e.g., "input:focus")
   * - Pseudo-element selectors ("::selection")
   * - Universal selector ("*")
   * - Excluded elements (html, body, :root)
   */
  function findViolatingElement(line: string): string | null {
    const trimmed = line.trim();

    // Skip blank lines and comment lines.
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      return null;
    }

    // Skip CSS property declarations.
    // A declaration has the form "property: value;" — it contains ':' before ';'
    // in the portion before any '{'.
    const beforeBrace = trimmed.split('{')[0];
    if (beforeBrace.includes(':') && beforeBrace.includes(';')) {
      return null;
    }

    // Only examine lines that look like selectors: lines ending in '{' or ','
    // or lines that contain '{' and don't start with a CSS custom property ('--').
    const looksLikeSelector =
      trimmed.endsWith('{') ||
      trimmed.endsWith(',') ||
      (trimmed.includes('{') && !trimmed.startsWith('--'));

    if (!looksLikeSelector) {
      return null;
    }

    // Extract the selector portion (before the opening brace, trim trailing commas).
    const selectorPart = trimmed.split('{')[0].trim().replace(/,$/, '');

    // Handle comma-separated selector lists.
    const selectorParts = selectorPart
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    for (const part of selectorParts) {
      const partWithoutAttributes = part.replace(/\[[^\]]+\]/g, '');

      // Tokenise the compound selector by splitting on combinators and whitespace.
      const tokens = partWithoutAttributes.split(/[\s>~+]+/).map(t => t.trim()).filter(Boolean);

      for (const token of tokens) {
        // Strip pseudo-elements ("::before") then pseudo-classes (":focus") to
        // get the bare element name.
        const withoutPseudoElement = token.split('::')[0];
        const baseElement = withoutPseudoElement.split(':')[0];

        // Skip class selectors, id selectors, attribute selectors, empty tokens.
        if (
          !baseElement ||
          baseElement.startsWith('.') ||
          baseElement.startsWith('#') ||
          baseElement.startsWith('[')
        ) {
          continue;
        }

        const elementName = baseElement.toLowerCase();

        if (elementName === '*') continue;
        if (EXCLUDED_ELEMENTS.has(elementName)) continue;
        if (!AUDITED_ELEMENTS.has(elementName)) continue;

        // Bare audited element found. Check if it is class-scoped — meaning
        // any token in the same selector list part has a class or id ancestor.
        const isClassScoped = tokens.some(t => {
          const base = t.split('::')[0].split(':')[0];
          return base.includes('.') || base.includes('#');
        });

        if (isClassScoped) continue;

        // Check if the element token has a pseudo-class qualifier.
        // "input:focus" only applies in the focused state and will not override
        // general utility classes applied outside that state.
        const hasPseudoClass = token.includes(':') && !token.startsWith('::');
        if (hasPseudoClass) continue;

        // Bare, unqualified element selector — flag it.
        return elementName;
      }
    }

    return null;
  }

  let lineNumber = 0;
  let insideBlockComment = false;

  for (const rawLine of lines) {
    lineNumber++;
    const trimmed = rawLine.trim();

    if (insideBlockComment) {
      if (trimmed.includes('*/')) {
        insideBlockComment = false;
      }
      continue;
    }

    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) {
        insideBlockComment = true;
      }
      continue;
    }

    // Detect at-rule block openers before counting braces.
    if (trimmed.startsWith('@layer base')) {
      stack.push('layer-base');
      const { open, close } = countBraces(trimmed);
      // The push above accounts for the layer-base opening brace.
      // Any additional opens on the same line are nested rules inside.
      for (let i = 1; i < open; i++) stack.push('rule');
      for (let i = 0; i < close; i++) stack.pop();
      continue;
    }

    if (trimmed.startsWith('@keyframes')) {
      stack.push('keyframes');
      const { open, close } = countBraces(trimmed);
      for (let i = 1; i < open; i++) stack.push('rule');
      for (let i = 0; i < close; i++) stack.pop();
      continue;
    }

    if (
      trimmed.startsWith('@media') ||
      trimmed.startsWith('@supports') ||
      trimmed.startsWith('@container')
    ) {
      stack.push('media');
      const { open, close } = countBraces(trimmed);
      for (let i = 1; i < open; i++) stack.push('rule');
      for (let i = 0; i < close; i++) stack.pop();
      continue;
    }

    // @layer that is NOT @layer base (e.g., @layer components, @layer utilities)
    if (trimmed.startsWith('@layer ') && !trimmed.startsWith('@layer base')) {
      stack.push('other-layer');
      const { open, close } = countBraces(trimmed);
      for (let i = 1; i < open; i++) stack.push('rule');
      for (let i = 0; i < close; i++) stack.pop();
      continue;
    }

    // Count braces on ordinary lines to maintain stack depth.
    const { open, close } = countBraces(trimmed);
    for (let i = 0; i < open; i++) stack.push('rule');
    for (let i = 0; i < close; i++) {
      if (stack.length > 0) stack.pop();
    }

    // Only flag if we are outside any safe zone.
    if (insideLayerBase() || insideKeyframes() || insideMediaOrConditional()) {
      continue;
    }

    const violatingElement = findViolatingElement(trimmed);
    if (violatingElement) {
      violations.push({
        line: lineNumber,
        text: trimmed,
        element: violatingElement,
        reason: `<${violatingElement}> selector found outside @layer base`,
      });
    }
  }

  return violations;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('design-system/styles/globals.css — Tailwind v4 layer enforcement', () => {
  let cssContent: string;

  beforeAll(() => {
    const cssPath = resolve(__dirname, '../../../design-system/styles/globals.css');
    cssContent = readFileSync(cssPath, 'utf-8');
  });

  it('CSS file exists and is non-empty', () => {
    expect(cssContent).toBeTruthy();
    expect(cssContent.length).toBeGreaterThan(100);
  });

  it('heading selectors (h1-h6) are wrapped in @layer base', () => {
    // Positive assertion: the @layer base block must contain h1-h6.
    expect(cssContent).toMatch(/@layer base\s*\{[\s\S]*h1[\s\S]*\}/);
    expect(cssContent).toMatch(/@layer base\s*\{[\s\S]*h6[\s\S]*\}/);
  });

  it('no audited element selector exists outside @layer base', () => {
    const violations = findUnlayeredElementSelectors(cssContent);

    if (violations.length > 0) {
      const report = violations
        .map(v => `  Line ${v.line}: ${v.text}\n    → ${v.reason}`)
        .join('\n');

      throw new Error(
        `Found ${violations.length} unlayered element selector(s) in globals.css.\n` +
        `These will override ALL Tailwind utility classes (text-sm, font-bold, etc.)\n` +
        `because unlayered styles beat @layer utilities per the CSS spec.\n\n` +
        `Fix: wrap each selector in @layer base { ... }\n\n` +
        `Violations:\n${report}\n\n` +
        `See: docs/design/reference/tailwind-v4-conventions.md`,
      );
    }

    expect(violations).toHaveLength(0);
  });

  describe('parser self-checks — safe patterns must not be flagged', () => {
    it('does not flag class-scoped element selectors (.prose h1)', () => {
      const snippet = '.prose h1 { color: red; }\n.prose h2 { color: red; }';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });

    it('does not flag html.dark class-scoped selectors', () => {
      const snippet = 'html.dark .prose h1 { color: #FAF8F5; }\nhtml.dark .prose p { color: #FAF8F5; }';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });

    it('does not flag element selectors inside @layer base', () => {
      const snippet = '@layer base {\n  h1 { font-size: 96px; }\n  h2 { font-size: 72px; }\n}';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });

    it('does not flag element selectors inside @keyframes', () => {
      const snippet = '@keyframes reveal {\n  from { opacity: 0; }\n  to { opacity: 1; }\n}';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });

    it('does not flag element selectors inside @media', () => {
      const snippet = '@media print {\n  body { background: white; }\n  nav { display: none; }\n}';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });

    it('does not flag :root (CSS custom property declarations)', () => {
      const snippet = ':root {\n  --orion-gold: #D4AF37;\n  color-scheme: light dark;\n}';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });

    it('does not flag html and body element selectors', () => {
      const snippet = 'html {\n  font-family: sans-serif;\n}\nbody {\n  margin: 0;\n}';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });

    it('does not flag pseudo-element selectors (::selection, ::-webkit-scrollbar)', () => {
      const snippet = '::selection { background: gold; }\n::-webkit-scrollbar { width: 4px; }';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });

    it('does not flag universal selector (*)', () => {
      const snippet = '* { box-sizing: border-box; }\n*::before { content: ""; }';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });

    it('does not flag attribute-only selectors with ~= operators', () => {
      const snippet = '[class~="rounded-card"] { border-radius: 8px !important; }';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });

    it('does not flag element selectors qualified with pseudo-classes (input:focus)', () => {
      const snippet = 'input:focus,\ntextarea:focus,\nselect:focus,\nbutton:focus {\n  outline: none;\n}';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });

    it('does not flag class selector blocks that reference element names only in property values', () => {
      const snippet = '.btn-gold-slide {\n  cursor: pointer;\n  font-size: 10px;\n}';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });

    it('does not flag the luxury-card descendant combinator (.luxury-card img)', () => {
      const snippet = '.luxury-card img {\n  filter: grayscale(100%);\n}';
      expect(findUnlayeredElementSelectors(snippet)).toHaveLength(0);
    });
  });

  describe('parser self-checks — violating patterns must be detected', () => {
    it('flags bare h1 outside @layer base', () => {
      const snippet = 'h1 { font-size: 96px; }';
      const violations = findUnlayeredElementSelectors(snippet);
      expect(violations).toHaveLength(1);
      expect(violations[0].element).toBe('h1');
    });

    it('flags bare h3 outside @layer base', () => {
      const snippet = 'h3 { font-size: 48px; }';
      const violations = findUnlayeredElementSelectors(snippet);
      expect(violations).toHaveLength(1);
      expect(violations[0].element).toBe('h3');
    });

    it('flags bare button outside @layer base', () => {
      const snippet = 'button { cursor: pointer; }';
      const violations = findUnlayeredElementSelectors(snippet);
      expect(violations).toHaveLength(1);
      expect(violations[0].element).toBe('button');
    });

    it('flags comma-separated bare element selectors outside @layer base', () => {
      const snippet = 'h1, h2, h3 {\n  font-family: serif;\n}';
      const violations = findUnlayeredElementSelectors(snippet);
      expect(violations.length).toBeGreaterThanOrEqual(1);
      const elements = violations.map(v => v.element);
      expect(elements.some(e => ['h1', 'h2', 'h3'].includes(e))).toBe(true);
    });

    it('flags a bare element selector that precedes @layer base in the file', () => {
      const snippet = [
        'h4 { font-size: 36px; }',
        '@layer base {',
        '  h1 { font-size: 96px; }',
        '}',
      ].join('\n');
      const violations = findUnlayeredElementSelectors(snippet);
      expect(violations).toHaveLength(1);
      expect(violations[0].element).toBe('h4');
      expect(violations[0].line).toBe(1);
    });

    it('includes the line number and text in violation reports', () => {
      const snippet = [
        '/* some comment */',
        '',
        'h2 { font-weight: bold; }',
      ].join('\n');
      const violations = findUnlayeredElementSelectors(snippet);
      expect(violations).toHaveLength(1);
      expect(violations[0].line).toBe(3);
      expect(violations[0].text).toContain('h2');
    });
  });
});
